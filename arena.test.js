import test from "node:test";
import assert from "node:assert/strict";
import { ArenaHub } from "../src/arena.js";

globalThis.WebSocket = { OPEN: 1 };

class FakeStorage {
  constructor() { this.data = new Map(); this.alarmAt = null; }
  async get(key) { const value = this.data.get(key); return value === undefined ? undefined : structuredClone(value); }
  async put(key, value) { this.data.set(key, structuredClone(value)); }
  async list({ prefix = "" } = {}) { return new Map([...this.data.entries()].filter(([key]) => key.startsWith(prefix)).map(([key, value]) => [key, structuredClone(value)])); }
  async setAlarm(timestamp) { this.alarmAt = timestamp; }
  async deleteAlarm() { this.alarmAt = null; }
}

class FakeSocket {
  constructor() { this.readyState = 1; this.attachment = {}; this.messages = []; }
  serializeAttachment(value) { this.attachment = structuredClone(value); }
  deserializeAttachment() { return structuredClone(this.attachment); }
  send(value) { this.messages.push(JSON.parse(value)); }
  close() { this.readyState = 3; }
  latest(type) { return [...this.messages].reverse().find((message) => message.type === type); }
}

function makeHub() {
  const storage = new FakeStorage();
  const sockets = [];
  const ctx = {
    storage,
    getWebSockets: () => sockets,
    acceptWebSocket: (socket) => sockets.push(socket)
  };
  return { hub: new ArenaHub(ctx, {}), storage, sockets };
}

test("cross-state quick match starts a server-verified five-round duel and updates rankings", async () => {
  const { hub, storage, sockets } = makeHub();
  const haryana = new FakeSocket();
  const kerala = new FakeSocket();
  sockets.push(haryana, kerala);

  await hub.joinQueue(haryana, { id: "player_haryana_01", name: "NorthStar", state: "HR" });
  assert.equal(haryana.latest("queueStatus").status, "searching");
  await hub.joinQueue(kerala, { id: "player_kerala_01", name: "Coastline", state: "KL" });

  const found = haryana.latest("matchFound");
  assert.ok(found, "first player should receive a matchFound event");
  assert.equal(found.matchId, kerala.latest("matchFound").matchId);
  assert.equal(haryana.latest("question").round, 1);

  const matchId = found.matchId;
  for (let round = 0; round < 5; round += 1) {
    const match = await storage.get(`match:${matchId}`);
    const question = match.questions[match.roundIndex];
    await hub.submitAnswer(haryana, { questionId: question.id, optionId: String(question.answer) });
    await hub.submitAnswer(kerala, { questionId: question.id, optionId: String(question.answer) });

    const resolving = await storage.get(`match:${matchId}`);
    assert.equal(resolving.status, "resolving");
    assert.equal(haryana.latest("roundResult").correctOptionId, String(question.answer));
    resolving.nextAt = Date.now() - 10;
    await storage.put(`match:${matchId}`, resolving);
    await hub.alarm();
  }

  const completed = await storage.get(`match:${matchId}`);
  assert.equal(completed.status, "complete");
  assert.equal(completed.scores["player_haryana_01"] > 0, true);
  assert.equal(haryana.latest("matchComplete").result.players.length, 2);

  const leaderboardResponse = await hub.getLeaderboard();
  const leaderboard = await leaderboardResponse.json();
  assert.equal(leaderboard.totals.matches, 1);
  assert.equal(leaderboard.states.length, 2);
  assert.equal(leaderboard.players.length, 2);
  assert.ok(leaderboard.states.every((state) => state.matches === 1));
  assert.ok(leaderboard.states.every((state) => state.correct === 5));
  assert.ok(leaderboard.states.every((state) => state.accuracy === 100));
});

test("same-state queue entries are not paired", async () => {
  const { hub, sockets } = makeHub();
  const first = new FakeSocket();
  const second = new FakeSocket();
  sockets.push(first, second);
  await hub.joinQueue(first, { id: "player_one_0001", name: "One", state: "HR" });
  await hub.joinQueue(second, { id: "player_two_0002", name: "Two", state: "HR" });
  assert.equal(first.latest("matchFound"), undefined);
  assert.equal(second.latest("matchFound"), undefined);
  assert.equal(second.latest("queueStatus").status, "searching");
});

test("an active duel cannot be replaced by another queue action", async () => {
  const { hub, sockets } = makeHub();
  const first = new FakeSocket();
  const second = new FakeSocket();
  sockets.push(first, second);
  await hub.identifyPlayer(first, { id: "player_haryana_01", name: "NorthStar", state: "HR" });
  await hub.identifyPlayer(second, { id: "player_kerala_01", name: "Coastline", state: "KL" });
  await hub.startMatch([
    { id: "player_haryana_01", name: "NorthStar", state: "HR", stateName: "Haryana" },
    { id: "player_kerala_01", name: "Coastline", state: "KL", stateName: "Kerala" }
  ], "ranked", [first, second]);
  const activeMatchId = first.deserializeAttachment().matchId;
  await hub.joinQueue(first, { id: "player_haryana_01", name: "NorthStar", state: "HR" });
  await hub.cancelQueue(first);
  assert.equal(first.deserializeAttachment().status, "playing");
  assert.equal(first.deserializeAttachment().matchId, activeMatchId);
  assert.equal(first.latest("error")?.message, "A live duel cannot be cancelled without leaving the match.");
});
