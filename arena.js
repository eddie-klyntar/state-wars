import { CATEGORIES, buildQuestionSet } from "./questions.js";

const STATES = [
  ["AP", "Andhra Pradesh"], ["AR", "Arunachal Pradesh"], ["AS", "Assam"], ["BR", "Bihar"],
  ["CT", "Chhattisgarh"], ["GA", "Goa"], ["GJ", "Gujarat"], ["HR", "Haryana"],
  ["HP", "Himachal Pradesh"], ["JH", "Jharkhand"], ["KA", "Karnataka"], ["KL", "Kerala"],
  ["MP", "Madhya Pradesh"], ["MH", "Maharashtra"], ["MN", "Manipur"], ["ML", "Meghalaya"],
  ["MZ", "Mizoram"], ["NL", "Nagaland"], ["OD", "Odisha"], ["PB", "Punjab"],
  ["RJ", "Rajasthan"], ["SK", "Sikkim"], ["TN", "Tamil Nadu"], ["TG", "Telangana"],
  ["TR", "Tripura"], ["UP", "Uttar Pradesh"], ["UK", "Uttarakhand"], ["WB", "West Bengal"],
  ["AN", "Andaman and Nicobar Islands"], ["CH", "Chandigarh"], ["DH", "Dadra and Nagar Haveli and Daman and Diu"],
  ["DL", "Delhi"], ["JK", "Jammu and Kashmir"], ["LA", "Ladakh"], ["LD", "Lakshadweep"], ["PY", "Puducherry"]
];
const STATE_LOOKUP = new Map(STATES.map(([code, name]) => [code, name]));
const MAX_RECENT = 30;
const MAX_PLAYERS = 100;
const ROUND_MS = 8000;
const LETTERS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" }
  });
}

function safeText(value, maxLength = 24) {
  return String(value ?? "").replace(/[<>\u0000-\u001F]/g, "").trim().slice(0, maxLength);
}

function makeRoomCode() {
  let value = "";
  for (let index = 0; index < 6; index += 1) value += LETTERS[Math.floor(Math.random() * LETTERS.length)];
  return value;
}

function publicQuestion(question) {
  return {
    id: question.id,
    category: question.category,
    difficulty: question.difficulty,
    prompt: question.prompt,
    options: question.options.map((label, index) => ({ id: String(index), label }))
  };
}

export class ArenaHub {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
  }

  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === "/leaderboard") return this.getLeaderboard();
    if (url.pathname === "/recent") return this.getRecent();
    if (url.pathname === "/health") return json({ ok: true, service: "state-wars-arena", now: Date.now() });
    if (url.pathname === "/ws") return this.openSocket(request);
    return json({ error: "Not found" }, 404);
  }

  async openSocket(request) {
    if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
      return json({ error: "WebSocket upgrade required" }, 426);
    }
    const pair = new WebSocketPair();
    const client = pair[0];
    const server = pair[1];
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment({ status: "connected", playerId: null, connectedAt: Date.now() });
    server.send(JSON.stringify({ type: "connected", serverTime: Date.now() }));
    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws, rawMessage) {
    let message;
    try {
      message = JSON.parse(typeof rawMessage === "string" ? rawMessage : new TextDecoder().decode(rawMessage));
    } catch {
      this.send(ws, { type: "error", message: "That message could not be read." });
      return;
    }

    const handlers = {
      queue: () => this.joinQueue(ws, message.player),
      createRoom: () => this.createRoom(ws, message.player),
      joinRoom: () => this.joinRoom(ws, message.player, message.code),
      practice: () => this.startPractice(ws, message.player),
      answer: () => this.submitAnswer(ws, message),
      cancelQueue: () => this.cancelQueue(ws),
      ping: () => this.send(ws, { type: "pong", now: Date.now() })
    };

    const handler = handlers[message?.type];
    if (handler) {
      try { await handler(); }
      catch (error) {
        this.send(ws, { type: "error", message: "The arena hit a snag. Please reconnect and try again." });
        console.error("Arena message error", error);
      }
    } else {
      this.send(ws, { type: "error", message: "Unknown arena action." });
    }
  }

  async webSocketClose(ws) {
    await this.handleDisconnect(ws);
  }

  async webSocketError(ws) {
    await this.handleDisconnect(ws);
  }

  send(ws, payload) {
    try {
      if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(payload));
    } catch { /* The socket may have closed between the readyState check and send. */ }
  }

  sendToMatch(match, payload) {
    const sockets = this.ctx.getWebSockets();
    for (const ws of sockets) {
      const attachment = ws.deserializeAttachment();
      if (attachment?.matchId === match.id && match.players.some((player) => player.id === attachment.playerId)) {
        this.send(ws, payload);
      }
    }
  }

  async identifyPlayer(ws, rawPlayer) {
    const id = safeText(rawPlayer?.id, 48);
    const stateCode = safeText(rawPlayer?.state, 2).toUpperCase();
    const name = safeText(rawPlayer?.name, 20) || "Guest";
    if (!/^[a-zA-Z0-9_-]{8,48}$/.test(id) || !STATE_LOOKUP.has(stateCode)) {
      this.send(ws, { type: "error", message: "Choose a valid state and player name first." });
      return null;
    }
    const attachment = ws.deserializeAttachment() || {};
    const player = {
      id,
      name,
      state: stateCode,
      stateName: STATE_LOOKUP.get(stateCode),
      connectionId: attachment.connectionId || crypto.randomUUID()
    };
    ws.serializeAttachment({ ...attachment, ...player, playerId: id, status: "ready", connectedAt: Date.now(), matchId: null, roomCode: null });
    return player;
  }

  async joinQueue(ws, rawPlayer) {
    if (ws.deserializeAttachment()?.status === "playing") {
      this.send(ws, { type: "error", message: "Finish your current duel before queueing again." });
      return;
    }
    const player = await this.identifyPlayer(ws, rawPlayer);
    if (!player) return;
    const attachment = ws.deserializeAttachment();

    const waiting = this.ctx.getWebSockets()
      .filter((candidate) => candidate !== ws && candidate.readyState === WebSocket.OPEN)
      .map((candidate) => ({ ws: candidate, attachment: candidate.deserializeAttachment() }))
      .filter((entry) => entry.attachment?.status === "queued" && entry.attachment.state !== player.state)
      .sort((a, b) => (a.attachment.connectedAt || 0) - (b.attachment.connectedAt || 0));

    if (!waiting.length) {
      ws.serializeAttachment({ ...attachment, status: "queued", connectedAt: Date.now() });
      this.send(ws, { type: "queueStatus", status: "searching", message: "Looking for a rival from another state…" });
      return;
    }

    const rival = waiting[0];
    const rivalPlayer = {
      id: rival.attachment.playerId,
      name: rival.attachment.name,
      state: rival.attachment.state,
      stateName: STATE_LOOKUP.get(rival.attachment.state)
    };
    const rivalAttachment = rival.ws.deserializeAttachment();
    rival.ws.serializeAttachment({ ...rivalAttachment, status: "ready" });
    await this.startMatch([rivalPlayer, player], "ranked", [rival.ws, ws]);
  }

  async createRoom(ws, rawPlayer) {
    if (ws.deserializeAttachment()?.status === "playing") {
      this.send(ws, { type: "error", message: "Finish your current duel before creating a room." });
      return;
    }
    const player = await this.identifyPlayer(ws, rawPlayer);
    if (!player) return;
    let code = makeRoomCode();
    const waitingCodes = new Set(this.ctx.getWebSockets().map((socket) => socket.deserializeAttachment()?.roomCode).filter(Boolean));
    while (waitingCodes.has(code)) code = makeRoomCode();
    const attachment = ws.deserializeAttachment();
    ws.serializeAttachment({ ...attachment, status: "room_waiting", roomCode: code, roomCreatedAt: Date.now(), connectedAt: Date.now() });
    this.send(ws, { type: "roomCreated", code, expiresInMinutes: 10 });
  }

  async joinRoom(ws, rawPlayer, rawCode) {
    if (ws.deserializeAttachment()?.status === "playing") {
      this.send(ws, { type: "error", message: "Finish your current duel before joining another room." });
      return;
    }
    const player = await this.identifyPlayer(ws, rawPlayer);
    if (!player) return;
    const code = safeText(rawCode, 6).toUpperCase();
    if (!/^[A-HJ-NP-Z2-9]{6}$/.test(code)) {
      this.send(ws, { type: "error", message: "Enter a six-character room code." });
      return;
    }
    const host = this.ctx.getWebSockets().find((candidate) => {
      if (candidate === ws || candidate.readyState !== WebSocket.OPEN) return false;
      const attachment = candidate.deserializeAttachment();
      return attachment?.status === "room_waiting" && attachment.roomCode === code && Date.now() - (attachment.roomCreatedAt || 0) < 10 * 60 * 1000;
    });
    if (!host) {
      this.send(ws, { type: "error", message: "That room is no longer waiting. Check the code or create a new room." });
      return;
    }
    const hostAttachment = host.deserializeAttachment();
    if (hostAttachment.state === player.state) {
      this.send(ws, { type: "error", message: "Pick a different state from your rival for a State Wars duel." });
      return;
    }
    const hostPlayer = {
      id: hostAttachment.playerId,
      name: hostAttachment.name,
      state: hostAttachment.state,
      stateName: STATE_LOOKUP.get(hostAttachment.state)
    };
    host.serializeAttachment({ ...hostAttachment, status: "ready", roomCode: null });
    await this.startMatch([hostPlayer, player], "private", [host, ws]);
  }

  async startPractice(ws, rawPlayer) {
    if (ws.deserializeAttachment()?.status === "playing") {
      this.send(ws, { type: "error", message: "Finish your current duel before starting practice." });
      return;
    }
    const player = await this.identifyPlayer(ws, rawPlayer);
    if (!player) return;
    await this.startMatch([player], "practice", [ws]);
  }

  async cancelQueue(ws) {
    const attachment = ws.deserializeAttachment() || {};
    if (attachment.status === "playing") {
      this.send(ws, { type: "error", message: "A live duel cannot be cancelled without leaving the match." });
      return;
    }
    ws.serializeAttachment({ ...attachment, status: "ready", roomCode: null, matchId: null });
    this.send(ws, { type: "queueCancelled" });
  }

  async startMatch(players, mode, sockets) {
    const id = crypto.randomUUID();
    const match = {
      id,
      mode,
      status: "active",
      players,
      questions: buildQuestionSet(),
      roundIndex: 0,
      answers: {},
      scores: Object.fromEntries(players.map((player) => [player.id, 0])),
      correct: Object.fromEntries(players.map((player) => [player.id, 0])),
      answered: Object.fromEntries(players.map((player) => [player.id, 0])),
      startedAt: Date.now(),
      deadline: 0,
      nextAt: 0
    };
    for (const ws of sockets) {
      const attachment = ws.deserializeAttachment() || {};
      ws.serializeAttachment({ ...attachment, status: "playing", matchId: id, roomCode: null });
    }
    await this.ctx.storage.put(`match:${id}`, match);
    this.sendToMatch(match, {
      type: "matchFound",
      mode,
      matchId: id,
      players: players.map((player) => ({ id: player.id, name: player.name, state: player.state, stateName: player.stateName }))
    });
    await this.startRound(match);
  }

  async startRound(match) {
    match.status = "active";
    match.answers = {};
    match.startedAt = Date.now();
    match.deadline = match.startedAt + ROUND_MS;
    match.nextAt = 0;
    await this.ctx.storage.put(`match:${match.id}`, match);
    const question = match.questions[match.roundIndex];
    this.sendToMatch(match, {
      type: "question",
      round: match.roundIndex + 1,
      totalRounds: match.questions.length,
      deadline: match.deadline,
      serverTime: Date.now(),
      question: publicQuestion(question)
    });
    await this.scheduleAlarm();
  }

  async submitAnswer(ws, message) {
    const attachment = ws.deserializeAttachment() || {};
    if (attachment.status !== "playing" || !attachment.matchId) return;
    const match = await this.ctx.storage.get(`match:${attachment.matchId}`);
    if (!match || match.status !== "active" || Date.now() > match.deadline) return;
    const player = match.players.find((entry) => entry.id === attachment.playerId);
    const question = match.questions[match.roundIndex];
    if (!player || message.questionId !== question.id || match.answers[player.id]) return;
    const optionId = String(message.optionId ?? "");
    const selected = /^[0-3]$/.test(optionId) ? Number(optionId) : -1;
    const correct = selected === question.answer;
    const elapsed = Math.max(0, Date.now() - match.startedAt);
    const speedBonus = correct ? Math.max(0, Math.round(40 * (1 - Math.min(elapsed, ROUND_MS) / ROUND_MS))) : 0;
    const points = correct ? 100 + speedBonus : 0;
    match.answers[player.id] = { optionId: selected, correct, points, elapsed };
    match.answered[player.id] = (match.answered[player.id] || 0) + 1;
    match.scores[player.id] += points;
    if (correct) match.correct[player.id] += 1;
    await this.ctx.storage.put(`match:${match.id}`, match);
    this.send(ws, { type: "answerLocked", round: match.roundIndex + 1 });
    if (match.players.every((entry) => match.answers[entry.id])) await this.resolveRound(match);
  }

  async resolveRound(match) {
    if (match.status !== "active") return;
    const question = match.questions[match.roundIndex];
    const results = match.players.map((player) => {
      const answer = match.answers[player.id] || { optionId: -1, correct: false, points: 0, elapsed: ROUND_MS };
      match.answers[player.id] = answer;
      return {
        id: player.id,
        name: player.name,
        state: player.state,
        stateName: player.stateName,
        optionId: answer.optionId,
        correct: answer.correct,
        pointsAwarded: answer.points,
        totalPoints: match.scores[player.id]
      };
    });
    match.status = "resolving";
    match.nextAt = Date.now() + 1900;
    await this.ctx.storage.put(`match:${match.id}`, match);
    this.sendToMatch(match, {
      type: "roundResult",
      round: match.roundIndex + 1,
      correctOptionId: String(question.answer),
      explanation: question.explanation,
      results
    });
    await this.scheduleAlarm();
  }

  async alarm() {
    const entries = await this.ctx.storage.list({ prefix: "match:" });
    const now = Date.now();
    for (const [key, match] of entries) {
      if (match.status === "active" && match.deadline <= now) {
        await this.resolveRound(match);
      } else if (match.status === "resolving" && match.nextAt <= now) {
        if (match.roundIndex + 1 >= match.questions.length) {
          await this.finishMatch(match);
        } else {
          match.roundIndex += 1;
          await this.startRound(match);
        }
      }
    }
    await this.scheduleAlarm();
  }

  async scheduleAlarm() {
    const entries = await this.ctx.storage.list({ prefix: "match:" });
    let next = Infinity;
    for (const match of entries.values()) {
      if (match.status === "active") next = Math.min(next, match.deadline);
      if (match.status === "resolving") next = Math.min(next, match.nextAt);
    }
    if (Number.isFinite(next)) await this.ctx.storage.setAlarm(Math.max(Date.now() + 50, next));
    else await this.ctx.storage.deleteAlarm();
  }

  async finishMatch(match, { forfeitedPlayerId = null } = {}) {
    if (match.status === "complete") return;
    match.status = "complete";
    match.completedAt = Date.now();
    const [first, second] = match.players;
    const firstScore = match.scores[first.id] || 0;
    const secondScore = second ? match.scores[second.id] || 0 : 0;
    let winnerId = null;
    if (forfeitedPlayerId) winnerId = match.players.find((player) => player.id !== forfeitedPlayerId)?.id || null;
    else if (firstScore > secondScore) winnerId = first.id;
    else if (second && secondScore > firstScore) winnerId = second.id;
    match.winnerId = winnerId;
    match.isDraw = !winnerId && Boolean(second);
    await this.ctx.storage.put(`match:${match.id}`, match);

    if (match.mode !== "practice") await this.updateRankings(match);

    const players = match.players.map((player) => ({
      id: player.id,
      name: player.name,
      state: player.state,
      stateName: player.stateName,
      points: match.scores[player.id] || 0,
      correct: match.correct[player.id] || 0,
      winner: player.id === winnerId
    }));
    const result = {
      matchId: match.id,
      mode: match.mode,
      completedAt: match.completedAt,
      players,
      winnerId,
      isDraw: match.isDraw,
      forfeitedPlayerId
    };
    if (match.mode !== "practice") {
      const recent = (await this.ctx.storage.get("recentMatches")) || [];
      recent.unshift(result);
      await this.ctx.storage.put("recentMatches", recent.slice(0, MAX_RECENT));
    }
    this.sendToMatch(match, { type: "matchComplete", result });
    for (const ws of this.ctx.getWebSockets()) {
      const attachment = ws.deserializeAttachment() || {};
      if (attachment.matchId === match.id) {
        ws.serializeAttachment({ ...attachment, status: "complete", matchId: null, roomCode: null });
      }
    }
    await this.scheduleAlarm();
  }

  async updateRankings(match) {
    const states = (await this.ctx.storage.get("stateStats")) || {};
    const players = (await this.ctx.storage.get("playerStats")) || {};
    for (const player of match.players) {
      const state = states[player.state] || {
        code: player.state,
        name: player.stateName,
        points: 0,
        matches: 0,
        wins: 0,
        draws: 0,
        correct: 0,
        answered: 0,
        participants: 0
      };
      const playerPoints = match.scores[player.id] || 0;
      const playerCorrect = match.correct[player.id] || 0;
      state.points += playerPoints;
      state.matches += 1;
      state.correct += playerCorrect;
      state.answered += match.answered?.[player.id] || 0;
      if (match.winnerId === player.id) state.wins += 1;
      if (match.isDraw) state.draws += 1;
      const seenKey = `seen:${player.id}`;
      if (!(await this.ctx.storage.get(seenKey))) {
        state.participants += 1;
        await this.ctx.storage.put(seenKey, true);
      }
      states[player.state] = state;

      const stat = players[player.id] || {
        id: player.id,
        name: player.name,
        state: player.state,
        stateName: player.stateName,
        points: 0,
        matches: 0,
        wins: 0,
        draws: 0,
        correct: 0,
        answered: 0,
        lastSeen: 0
      };
      stat.name = player.name;
      stat.state = player.state;
      stat.stateName = player.stateName;
      stat.points += playerPoints;
      stat.matches += 1;
      stat.correct += playerCorrect;
      stat.answered += match.answered?.[player.id] || 0;
      stat.lastSeen = match.completedAt;
      if (match.winnerId === player.id) stat.wins += 1;
      if (match.isDraw) stat.draws += 1;
      players[player.id] = stat;
    }
    await this.ctx.storage.put("stateStats", states);
    const topPlayers = Object.values(players).sort((a, b) => b.points - a.points || b.correct - a.correct).slice(0, MAX_PLAYERS);
    const compactPlayers = Object.fromEntries(topPlayers.map((player) => [player.id, player]));
    await this.ctx.storage.put("playerStats", compactPlayers);
  }

  async handleDisconnect(ws) {
    const attachment = ws.deserializeAttachment() || {};
    if (attachment.matchId) {
      const match = await this.ctx.storage.get(`match:${attachment.matchId}`);
      if (match && match.status !== "complete" && match.mode !== "practice") {
        await this.finishMatch(match, { forfeitedPlayerId: attachment.playerId });
      }
    }
    try { ws.close(1000, "Connection closed"); } catch { /* already closed */ }
  }

  async getLeaderboard() {
    const stateStats = (await this.ctx.storage.get("stateStats")) || {};
    const playerStats = (await this.ctx.storage.get("playerStats")) || {};
    const states = Object.values(stateStats).map((state) => ({
      ...state,
      averagePoints: state.matches ? Math.round(state.points / state.matches) : 0,
      accuracy: state.answered ? Math.round((state.correct / state.answered) * 100) : 0,
      winRate: state.matches ? Math.round((state.wins / state.matches) * 100) : 0
    })).sort((a, b) => b.points - a.points || b.averagePoints - a.averagePoints);
    const players = Object.values(playerStats).map((player) => ({
      ...player,
      accuracy: player.answered ? Math.round((player.correct / player.answered) * 100) : 0,
      winRate: player.matches ? Math.round((player.wins / player.matches) * 100) : 0
    })).sort((a, b) => b.points - a.points || b.correct - a.correct).slice(0, 50);
    const totalMatches = states.reduce((sum, state) => sum + state.matches, 0) / 2;
    const totalPoints = states.reduce((sum, state) => sum + state.points, 0);
    return json({
      states,
      players,
      totals: {
        stateTeams: STATES.length,
        matches: Math.floor(totalMatches),
        points: totalPoints,
        activeStates: states.length
      },
      categories: CATEGORIES.map(({ id, label }) => ({ id, label }))
    });
  }

  async getRecent() {
    return json({ matches: (await this.ctx.storage.get("recentMatches")) || [] });
  }
}
