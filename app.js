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
const CATEGORY_META = {
  geography: { label: "GEOGRAPHY", tone: "#286a63" },
  history: { label: "HISTORY", tone: "#a84b35" },
  culture: { label: "CULTURE", tone: "#a36b1d" },
  science: { label: "SCIENCE", tone: "#365f9a" },
  general: { label: "GENERAL KNOWLEDGE", tone: "#65568d" }
};
const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
const esc = (value) => String(value ?? "").replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[char]));
const getStoredProfile = () => {
  try { return JSON.parse(localStorage.getItem("state-wars-profile") || "{}"); } catch { return {}; }
};
const makeId = () => {
  try { return crypto.randomUUID(); } catch { return `sw_${Math.random().toString(36).slice(2)}_${Date.now().toString(36)}`; }
};

let profile = getStoredProfile();
if (!profile.id) profile.id = makeId();
let selectedState = STATES.some(([code]) => code === profile.state) ? profile.state : "";
let selectedMode = "quick";
let socket = null;
let socketPromise = null;
let socketIntent = null;
let currentMatch = null;
let currentQuestion = null;
let timerInterval = null;
let queueInterval = null;
let queueStartedAt = 0;
let clockOffset = 0;
let answered = false;
let currentRoundResult = null;
let overlayMode = "";
let playerStatsCache = null;

function saveProfile() {
  profile = {
    id: profile.id || makeId(),
    name: ($('#playerName')?.value || profile.name || "Guest").trim().slice(0, 20) || "Guest",
    state: selectedState
  };
  localStorage.setItem("state-wars-profile", JSON.stringify(profile));
}

function drawStates(filter = "") {
  const grid = $("#stateGrid");
  if (!grid) return;
  const term = filter.trim().toLowerCase();
  const visible = STATES.filter(([code, name]) => !term || name.toLowerCase().includes(term) || code.toLowerCase().includes(term));
  grid.innerHTML = visible.map(([code, name]) => `
    <button class="state-option ${selectedState === code ? "selected" : ""}" data-state="${code}" role="option" aria-selected="${selectedState === code}" title="${esc(name)}">
      <span class="state-code">${code}</span><span class="state-option-name">${esc(name)}</span>
    </button>`).join("") || `<div class="empty-mini">No matching state. Try another spelling.</div>`;
  $("#stateCount").textContent = term ? `${visible.length} FOUND` : "36 TEAMS";
  const chosen = STATES.find(([code]) => code === selectedState);
  $("#selectionStatus").textContent = chosen ? `REPRESENTING ${chosen[1].toUpperCase()}` : "NO TEAM SELECTED";
  const launch = $("#launchGame");
  if (launch) {
    if (selectedMode === "private") {
      launch.innerHTML = `USE THE ROOM CONTROLS ABOVE <span class="button-arrow">↗</span>`;
      launch.disabled = true;
    } else {
      launch.innerHTML = `${selectedMode === "practice" ? "START PRACTICE RUN" : "FIND A RIVAL"} <span class="button-arrow">↗</span>`;
      launch.disabled = !chosen;
    }
  }
}

function setMode(mode) {
  selectedMode = mode;
  $$(".mode-card").forEach((button) => {
    const active = button.dataset.mode === mode;
    button.classList.toggle("selected", active);
    button.setAttribute("aria-pressed", String(active));
    $(".mode-check", button).textContent = active ? "●" : "○";
  });
  $("#privateControls").hidden = mode !== "private";
  drawStates($("#stateSearch").value);
}

function toast(message) {
  const region = $("#toastRegion");
  const node = document.createElement("div");
  node.className = "toast";
  node.textContent = message;
  region.append(node);
  setTimeout(() => node.remove(), 3600);
}

function openOverlay(content = "") {
  $("#gameOverlay").hidden = false;
  if (content) $("#gameContent").innerHTML = content;
  document.body.style.overflow = "hidden";
}
function closeOverlay() {
  stopTimer();
  clearInterval(queueInterval);
  const previousMode = overlayMode;
  overlayMode = "";
  if (socket && socket.readyState === WebSocket.OPEN && ["queue", "room", "join"].includes(previousMode)) {
    socket.send(JSON.stringify({ type: "cancelQueue" }));
  } else if (socket && socket.readyState === WebSocket.OPEN && ["match", "practice"].includes(previousMode)) {
    // Leaving an active live duel closes the connection; the server records a forfeit.
    socket.close(1000, "Player left the duel");
    toast("You left the duel. A live match counts as a forfeit.");
  }
  $("#gameOverlay").hidden = true;
  document.body.style.overflow = "";
}

function ensureSocket() {
  if (socket && socket.readyState === WebSocket.OPEN) return Promise.resolve(socket);
  if (socketPromise) return socketPromise;
  socketPromise = new Promise((resolve, reject) => {
    const scheme = location.protocol === "https:" ? "wss:" : "ws:";
    const next = new WebSocket(`${scheme}//${location.host}/ws`);
    const timeout = setTimeout(() => {
      try { next.close(); } catch {}
      reject(new Error("The arena did not respond. Please try again."));
    }, 8500);
    next.addEventListener("open", () => {
      clearTimeout(timeout);
      socket = next;
      socketPromise = null;
      resolve(next);
    }, { once: true });
    next.addEventListener("error", () => {
      clearTimeout(timeout);
      socketPromise = null;
      reject(new Error("Could not connect to the arena. Check your connection and try again."));
    }, { once: true });
    next.addEventListener("message", (event) => {
      try { handleServerMessage(JSON.parse(event.data)); } catch (error) { console.error("Bad arena message", error); }
    });
    next.addEventListener("close", () => {
      socket = null;
      socketPromise = null;
      stopTimer();
      clearInterval(queueInterval);
      if (!["", "result"].includes(overlayMode) && !$("#gameOverlay").hidden) {
        showConnectionLost();
      }
    });
  });
  return socketPromise;
}

function send(message) {
  if (!socket || socket.readyState !== WebSocket.OPEN) {
    toast("The arena connection is closed. Re-enter the game.");
    return false;
  }
  socket.send(JSON.stringify(message));
  return true;
}

function playerPayload() {
  saveProfile();
  return { id: profile.id, name: profile.name, state: selectedState };
}

async function launchSelectedGame() {
  if (!selectedState) return toast("Choose a state first.");
  saveProfile();
  try {
    await ensureSocket();
    if (selectedMode === "practice") {
      overlayMode = "practice";
      renderQueueScreen("PRACTICE RUN", "A quiet five-question warm-up. No leaderboard points are at stake.", false);
      send({ type: "practice", player: playerPayload() });
    } else {
      overlayMode = "queue";
      queueStartedAt = Date.now();
      renderQueueScreen("FINDING A RIVAL", "Looking for a live player representing a different state.", true);
      send({ type: "queue", player: playerPayload() });
      startQueueClock();
    }
  } catch (error) { toast(error.message); }
}

function renderQueueScreen(title, description, waiting) {
  const mine = STATES.find(([code]) => code === selectedState);
  openOverlay(`
    <div class="game-eyebrow"><span class="live-dot"></span> STATE WARS / ${waiting ? "MATCHMAKING" : "PRACTICE"}</div>
    <h2 class="game-title">${esc(title)}</h2><p class="game-subtitle">${esc(description)}</p>
    <div class="queue-visual">
      <div class="queue-side"><span class="team-code">${mine?.[0] || "—"}</span><small>${esc(mine?.[1] || "YOUR STATE")}</small></div>
      <div class="queue-vs">${waiting ? "VS" : "✳"}</div>
      <div class="queue-side"><span class="team-code">${waiting ? "?" : "05"}</span><small>${waiting ? "RIVAL STATE" : "QUESTIONS"}</small></div>
    </div>
    <div class="queue-status" id="queueStatus">${waiting ? "<span class='queue-pulse'></span> WAITING FOR A CROSS-STATE RIVAL" : "FIVE QUESTIONS · EIGHT SECONDS EACH · UNRANKED"}</div>
    <div class="queue-actions"><button class="game-btn-quiet" id="cancelGame">← CANCEL</button><span class="room-code-hint" id="queueClock">${waiting ? "00:00" : "PRACTICE MODE"}</span></div>
  `);
  $("#cancelGame")?.addEventListener("click", closeOverlay);
}

function startQueueClock() {
  clearInterval(queueInterval);
  queueInterval = setInterval(() => {
    const elapsed = Math.floor((Date.now() - queueStartedAt) / 1000);
    const label = $("#queueClock");
    if (label) label.textContent = `${String(Math.floor(elapsed / 60)).padStart(2, "0")}:${String(elapsed % 60).padStart(2, "0")}`;
  }, 1000);
}

async function createPrivateRoom() {
  if (!selectedState) return toast("Choose a state first.");
  try {
    await ensureSocket();
    overlayMode = "room";
    openOverlay(`
      <div class="game-eyebrow"><span class="live-dot"></span> STATE WARS / PRIVATE DUEL</div>
      <h2 class="game-title">YOUR ROOM.<br />YOUR RIVAL.</h2>
      <p class="game-subtitle">A private code is being prepared. Share it with a friend who will represent a different state.</p>
      <div class="queue-visual"><div class="queue-side"><span class="team-code">${selectedState}</span><small>${esc(STATES.find(([code]) => code === selectedState)?.[1])}</small></div><div class="queue-vs">VS</div><div class="queue-side"><span class="team-code">?</span><small>FRIEND'S STATE</small></div></div>
      <div class="queue-status" id="roomStatus">PREPARING YOUR ROOM…</div>
      <div class="room-code-display" id="roomCodeDisplay" title="Copy room code">······</div>
      <div class="room-code-hint" id="roomCodeHint">THE ROOM CODE WILL APPEAR HERE</div>
      <div class="queue-actions"><button class="game-btn-quiet" id="cancelGame">← CANCEL ROOM</button><span class="room-code-hint">WAITING FOR ONE PLAYER</span></div>
    `);
    $("#cancelGame")?.addEventListener("click", closeOverlay);
    send({ type: "createRoom", player: playerPayload() });
  } catch (error) { toast(error.message); }
}

async function joinPrivateRoom() {
  if (!selectedState) return toast("Choose your state before joining.");
  const code = $("#roomCode").value.trim().toUpperCase();
  if (!/^[A-HJ-NP-Z2-9]{6}$/.test(code)) return toast("Enter the six-character room code.");
  try {
    await ensureSocket();
    overlayMode = "join";
    renderQueueScreen("JOINING THE ROOM", `Connecting to room ${code}. The host must still be waiting.`, true);
    send({ type: "joinRoom", player: playerPayload(), code });
  } catch (error) { toast(error.message); }
}

function handleServerMessage(message) {
  switch (message.type) {
    case "connected": clockOffset = message.serverTime - Date.now(); break;
    case "queueStatus": {
      const status = $("#queueStatus");
      if (status) status.innerHTML = `<span class="queue-pulse"></span> ${esc(message.message || "SEARCHING")}`;
      break;
    }
    case "queueCancelled": clearInterval(queueInterval); break;
    case "roomCreated": {
      const code = $("#roomCodeDisplay");
      const hint = $("#roomCodeHint");
      const status = $("#roomStatus");
      if (code) { code.textContent = message.code; code.dataset.code = message.code; code.addEventListener("click", () => copyText(message.code)); }
      if (hint) hint.textContent = `CLICK THE CODE TO COPY · EXPIRES IN ${message.expiresInMinutes} MINUTES`;
      if (status) status.innerHTML = `<span class="queue-pulse"></span> ROOM OPEN · WAITING FOR A RIVAL FROM ANOTHER STATE`;
      const actions = $(".queue-actions");
      if (actions && !$("#shareRoom")) {
        const share = document.createElement("button");
        share.className = "game-btn-quiet"; share.id = "shareRoom"; share.textContent = "COPY INVITE LINK ↗";
        share.addEventListener("click", () => copyText(`${location.origin}/?room=${message.code}`));
        actions.insertBefore(share, actions.lastElementChild);
      }
      break;
    }
    case "matchFound": {
      clearInterval(queueInterval);
      currentMatch = { id: message.matchId, mode: message.mode, players: message.players };
      overlayMode = "match";
      renderMatchFound();
      break;
    }
    case "question": {
      clockOffset = (message.serverTime || Date.now()) - Date.now();
      currentQuestion = message.question;
      answered = false;
      currentRoundResult = null;
      overlayMode = "match";
      renderQuestion(message);
      break;
    }
    case "answerLocked": {
      const feedback = $("#answerFeedback");
      if (feedback) feedback.textContent = "ANSWER LOCKED · WAITING FOR THE OTHER PLAYER";
      break;
    }
    case "roundResult": {
      currentRoundResult = message;
      renderRoundResult(message);
      break;
    }
    case "matchComplete": {
      overlayMode = "result";
      currentMatch = { ...currentMatch, result: message.result };
      renderMatchComplete(message.result);
      refreshLeaderboards();
      break;
    }
    case "error": toast(message.message || "Something went wrong."); break;
    case "pong": break;
    default: console.debug("Unrecognised arena message", message);
  }
}

function renderMatchFound() {
  const players = currentMatch.players || [];
  const mine = players.find((player) => player.id === profile.id) || players[0];
  const rival = players.find((player) => player.id !== mine.id);
  const isPractice = currentMatch.mode === "practice";
  const modeName = isPractice ? "PRACTICE" : currentMatch.mode === "private" ? "PRIVATE DUEL" : "RANKED DUEL";
  openOverlay(`
    <div class="game-eyebrow"><span class="live-dot"></span> STATE WARS / ${modeName}</div>
    <h2 class="game-title">${isPractice ? "NO RIVAL." : "RIVAL FOUND."}<br /><span style="color:var(--red)">${isPractice ? "JUST YOU." : "LET'S PLAY."}</span></h2>
    <p class="game-subtitle">${isPractice ? "Five unranked questions. Use this run to get your timing right." : "A common question set. Same clock. May the quicker mind have the day."}</p>
    <div class="queue-visual">
      <div class="queue-side"><span class="team-code">${esc(mine?.state || "—")}</span><small>${esc(mine?.name || "YOU")} · ${esc(mine?.stateName || "")}</small></div>
      <div class="queue-vs">VS</div>
      <div class="queue-side"><span class="team-code">${esc(rival?.state || "—")}</span><small>${esc(rival?.name || "PRACTICE")} · ${esc(rival?.stateName || "")}</small></div>
    </div>
    <div class="queue-status"><span class="queue-pulse"></span> FIVE ROUNDS · EIGHT SECONDS PER QUESTION</div>
  `);
}

function getMyPlayer() {
  return currentMatch?.players?.find((player) => player.id === profile.id) || currentMatch?.players?.[0];
}
function getRivalPlayer() {
  const mine = getMyPlayer();
  return currentMatch?.players?.find((player) => player.id !== mine?.id) || null;
}

function renderQuestion(payload) {
  stopTimer();
  const mine = getMyPlayer();
  const rival = getRivalPlayer();
  const category = CATEGORY_META[payload.question.category] || CATEGORY_META.general;
  const isPractice = currentMatch?.mode === "practice";
  openOverlay(`
    <div class="match-header"><div class="match-brand">STATE<span>/</span>WARS</div><div class="match-round">${isPractice ? "PRACTICE" : "LIVE DUEL"} &nbsp; / &nbsp; ROUND ${payload.round} OF ${payload.totalRounds}</div></div>
    <div class="match-scores">
      <div class="match-player current"><div><div class="match-player-name">${esc(mine?.name || "YOU")}</div><div class="match-player-state">${esc(mine?.stateName || "YOUR TEAM")}</div></div><div class="match-player-score" id="myScore">—</div></div>
      <div class="match-player"><div><div class="match-player-name">${esc(rival?.name || (isPractice ? "PRACTICE RUN" : "RIVAL"))}</div><div class="match-player-state">${esc(rival?.stateName || (isPractice ? "UNRANKED" : "OPPONENT STATE"))}</div></div><div class="match-player-score" id="rivalScore">—</div></div>
    </div>
    <div class="question-meta"><span class="question-category" style="background:${category.tone}">${category.label}</span><span class="question-difficulty">${esc(payload.question.difficulty || "MIXED")} LEVEL</span></div>
    <div class="timer-wrap"><div class="timer-track"><div class="timer-fill" id="timerFill"></div></div><div class="timer-number" id="timerNumber">08</div></div>
    <h2 class="question-prompt">${esc(payload.question.prompt)}</h2>
    <div class="answer-grid" id="answerGrid">${payload.question.options.map((option, index) => `
      <button class="answer-option" data-answer="${option.id}"><span class="answer-letter">${String.fromCharCode(65 + index)}</span><span class="answer-label">${esc(option.label)}</span></button>`).join("")}</div>
    <div class="answer-feedback" id="answerFeedback">PICK ONE ANSWER · THE CLOCK IS RUNNING</div>
  `);
  $("#gameContent").dataset.questionId = payload.question.id;
  currentQuestion = payload.question;
  $$(".answer-option").forEach((button) => button.addEventListener("click", () => chooseAnswer(button.dataset.answer)));
  const deadline = payload.deadline;
  const updateClock = () => {
    const remaining = Math.max(0, deadline - (Date.now() + clockOffset));
    const seconds = Math.ceil(remaining / 1000);
    const fraction = Math.max(0, Math.min(1, remaining / 8000));
    const fill = $("#timerFill");
    const number = $("#timerNumber");
    if (fill) fill.style.width = `${fraction * 100}%`;
    if (number) number.textContent = String(seconds).padStart(2, "0");
    if (remaining <= 0) {
      stopTimer();
      if (!answered) {
        answered = true;
        $$(".answer-option").forEach((button) => button.disabled = true);
        const feedback = $("#answerFeedback");
        if (feedback) feedback.textContent = "TIME IS UP · WAITING FOR ROUND RESULTS";
      }
    }
  };
  updateClock();
  timerInterval = setInterval(updateClock, 80);
}

function chooseAnswer(optionId) {
  if (answered || !currentQuestion && !$("#answerGrid")) return;
  answered = true;
  $$(".answer-option").forEach((button) => {
    button.disabled = true;
    if (button.dataset.answer === optionId) button.classList.add("chosen");
  });
  const feedback = $("#answerFeedback");
  if (feedback) feedback.textContent = "ANSWER LOCKED · WAITING FOR THE OTHER PLAYER";
  stopTimer();
  send({ type: "answer", questionId: currentQuestion?.id || getCurrentQuestionId(), optionId });
}

function getCurrentQuestionId() {
  // The prompt screen is rebuilt for every round; the active id is stored on the
  // overlay as a non-visible attribute immediately after the server message.
  return $("#gameContent")?.dataset.questionId || "";
}
function stopTimer() { if (timerInterval) clearInterval(timerInterval); timerInterval = null; }

function renderRoundResult(message) {
  stopTimer();
  const mine = getMyPlayer();
  const rival = getRivalPlayer();
  const myResult = message.results.find((result) => result.id === mine?.id) || message.results[0];
  const rivalResult = message.results.find((result) => result.id !== myResult.id);
  const myCorrect = Boolean(myResult?.correct);
  const question = currentQuestion;
  const selectedLabel = question?.options?.find((option) => option.id === String(myResult.optionId))?.label;
  const correctLabel = question?.options?.find((option) => option.id === message.correctOptionId)?.label;
  openOverlay(`
    <div class="match-header"><div class="match-brand">STATE<span>/</span>WARS</div><div class="match-round">ROUND ${message.round} RESULT</div></div>
    <div class="round-result-top"><span>${myCorrect ? "✳ POINTS ON THE BOARD" : "THE ROUND IS OVER"}</span><span>${myCorrect ? "+" + myResult.pointsAwarded + " PTS" : "0 PTS"}</span></div>
    <h2 class="round-result-title">${myCorrect ? "GOOD HIT." : "NOT THIS ONE."}</h2>
    <p class="game-subtitle">${selectedLabel ? `You chose: ${esc(selectedLabel)}.` : "You ran out of time."} ${rivalResult ? `${esc(rival?.name || "Your rival")} ${rivalResult.correct ? "got it right" : "missed this one"}.` : "Keep the momentum."}</p>
    <div class="round-score-grid">
      <div class="round-score-card"><small>${esc(mine?.name || "YOUR SCORE")}</small><b>${myResult.totalPoints}</b><span>+${myResult.pointsAwarded} THIS ROUND</span></div>
      <div class="round-score-card alt"><small>${esc(rival?.name || "PRACTICE")}</small><b>${rivalResult?.totalPoints ?? "—"}</b><span>${rivalResult ? `+${rivalResult.pointsAwarded} THIS ROUND` : "UNRANKED"}</span></div>
    </div>
    <div class="answer-explanation"><strong>ANSWER: ${esc(correctLabel || "—")}</strong><br />${esc(message.explanation || "")}</div>
    <div class="queue-actions"><span class="queue-status">ROUND ${message.round} / 5 COMPLETE</span><span class="room-code-hint">NEXT ROUND IN A MOMENT…</span></div>
  `);
}

function renderMatchComplete(result) {
  stopTimer();
  const players = result.players || [];
  const mine = players.find((player) => player.id === profile.id) || players[0];
  const rival = players.find((player) => player.id !== mine?.id);
  const isPractice = result.mode === "practice";
  const isDraw = result.isDraw;
  const won = mine?.winner;
  const title = isPractice ? "RUN COMPLETE." : isDraw ? "DEAD EVEN." : won ? "YOUR STATE. YOUR WIN." : "RUN IT BACK.";
  const subtitle = isPractice ? "That's your five-question practice run. Your result is unranked and won't change the state table." : isDraw ? "Five rounds and no separation. That's a proper rivalry." : `${won ? "You took the duel." : `${esc(rival?.stateName || "Your rival")} took this one.`} The season table has been updated with the points earned.`;
  const cards = players.map((player) => `
    <div class="final-player ${player.id === mine?.id ? "" : "runner-up"} ${player.winner ? "winner" : ""}">
      <div class="final-player-name">${esc(player.name)}</div><div class="final-player-state">${esc(player.stateName)}</div>
      <div class="final-player-points">${player.points}</div><div class="final-player-correct">${player.correct}/5 CORRECT · ${player.points} PTS</div>
    </div>`).join("");
  openOverlay(`
    <div class="result-wrap">
      <div class="game-eyebrow" style="justify-content:center"><span class="live-dot"></span> STATE WARS / ${isPractice ? "PRACTICE" : "FINAL SCORE"}</div>
      <div class="result-stamp">${isPractice ? "✳" : won ? "↗" : isDraw ? "=" : "↻"}</div>
      <h2 class="result-title">${title}</h2><p class="result-subtitle">${subtitle}</p>
      <div class="final-scoreboard">${cards}</div>
      <div class="result-actions">
        <button class="button button-primary" id="playAgain">PLAY AGAIN <span>↗</span></button>
        <button class="button button-dark" id="shareResult">SHARE RESULT <span>↗</span></button>
        <button class="button button-text" id="viewTable">VIEW TABLE <span>↓</span></button>
      </div>
      <div class="result-footnote">${isPractice ? "UNRANKED PRACTICE · NO POINTS ADDED" : "RANKED RESULT SAVED · STATE TABLE UPDATED"}</div>
    </div>
  `);
  $("#playAgain")?.addEventListener("click", () => {
    closeOverlay();
    selectedMode = isPractice ? "practice" : "quick";
    setMode(selectedMode);
    launchSelectedGame();
  });
  $("#shareResult")?.addEventListener("click", () => shareResult(result, mine, rival));
  $("#viewTable")?.addEventListener("click", () => { closeOverlay(); document.querySelector("#rankings").scrollIntoView({ behavior: "smooth" }); });
}

async function shareResult(result, mine, rival) {
  const text = result.mode === "practice"
    ? `I scored ${mine?.points || 0} in a State Wars practice run. Five questions. Eight seconds each. Play: ${location.origin}`
    : `State Wars duel: ${mine?.stateName} scored ${mine?.points} vs ${rival?.stateName} with ${rival?.points}. Can you beat my score? ${location.origin}`;
  if (navigator.share) {
    try { await navigator.share({ title: "State Wars result", text, url: location.origin }); return; } catch (error) { if (error.name === "AbortError") return; }
  }
  await copyText(text);
}

async function copyText(value) {
  try {
    await navigator.clipboard.writeText(value);
    toast("Copied. Send it to your rival.");
  } catch {
    const field = document.createElement("textarea");
    field.value = value; document.body.append(field); field.select();
    try { document.execCommand("copy"); toast("Copied. Send it to your rival."); }
    catch { toast("Copy failed. Select and copy the text manually."); }
    field.remove();
  }
}

function showConnectionLost() {
  stopTimer(); clearInterval(queueInterval);
  openOverlay(`
    <div class="game-eyebrow">STATE WARS / CONNECTION</div>
    <h2 class="game-title">WE LOST<br />THE LINE.</h2>
    <p class="game-subtitle">Your connection to the arena closed. A live duel may have been recorded as a forfeit if it had already started.</p>
    <div class="queue-actions"><button class="button button-primary" id="reconnectGame">RECONNECT <span>↗</span></button><button class="game-btn-quiet" id="dismissGame">CLOSE</button></div>
  `);
  $("#reconnectGame")?.addEventListener("click", async () => {
    try { await ensureSocket(); closeOverlay(); toast("Reconnected to the arena."); }
    catch (error) { toast(error.message); }
  });
  $("#dismissGame")?.addEventListener("click", closeOverlay);
}

async function refreshLeaderboards() {
  try {
    const [leaderResponse, recentResponse] = await Promise.all([
      fetch("/api/leaderboard", { cache: "no-store" }),
      fetch("/api/recent", { cache: "no-store" })
    ]);
    if (!leaderResponse.ok || !recentResponse.ok) throw new Error("Leaderboard unavailable");
    const leaderboard = await leaderResponse.json();
    const recent = await recentResponse.json();
    renderStateLeaderboard(leaderboard);
    renderPlayerLeaderboard(leaderboard);
    renderRecent(recent.matches || []);
    playerStatsCache = leaderboard;
    $("#leaderboardUpdated").textContent = `UPDATED ${new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`;
  } catch (error) {
    console.warn("Leaderboard refresh failed", error);
    $("#leaderboardUpdated").textContent = "COULD NOT REACH THE SCOREBOARD";
  }
}

function renderStateLeaderboard(data) {
  const entries = data.states || [];
  $("#rankedStateCount").textContent = `${entries.length} / 36`;
  if (!entries.length) {
    $("#stateLeaderboard").innerHTML = `<div class="empty-board"><span class="empty-symbol">✳</span><b>THE BOARD IS OPEN.</b><p>Play the first duel and put a state on the table.</p></div>`;
    return;
  }
  $("#stateLeaderboard").innerHTML = entries.slice(0, 14).map((state, index) => `
    <div class="state-row">
      <div class="state-rank-info"><span class="rank-number ${index < 3 ? "top" : ""}">${String(index + 1).padStart(2, "0")}</span><span class="state-medal">${esc(state.code)}</span><div style="min-width:0"><div class="state-rank-name">${esc(state.name)}</div><div class="state-rank-meta">${state.participants} PLAYER${state.participants === 1 ? "" : "S"} · ${state.wins} WIN${state.wins === 1 ? "" : "S"}</div></div></div>
      <div class="rank-numeric">${state.matches}</div><div class="rank-points">${Number(state.points).toLocaleString("en-IN")}</div>
    </div>`).join("");
}
function renderPlayerLeaderboard(data) {
  const entries = (data.players || []).slice(0, 10);
  $("#playerLeaderboard").innerHTML = entries.length ? entries.map((player, index) => `
    <div class="player-row"><span class="player-rank">${String(index + 1).padStart(2, "0")}</span><div><span class="player-name">${esc(player.name)}</span><span class="player-sub">${esc(player.state)} · ${player.matches} DUEL${player.matches === 1 ? "" : "S"}</span></div><span class="player-points">${Number(player.points).toLocaleString("en-IN")}</span></div>`).join("") : `<div class="empty-mini">No players on the board yet.</div>`;
}
function renderRecent(matches) {
  $("#recentMatches").innerHTML = matches.length ? matches.slice(0, 5).map((match) => {
    const [a, b] = match.players || [];
    if (!a || !b) return "";
    const winner = match.players.find((player) => player.winner);
    return `<div class="recent-row"><div><span class="recent-pair">${esc(a.state)} <span style="color:#a09a8e">vs</span> ${esc(b.state)}</span><span class="recent-meta">${esc(a.name)} vs ${esc(b.name)} · ${new Date(match.completedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</span></div><span class="recent-result">${winner ? `${esc(winner.state)} WON` : "DRAW"}</span></div>`;
  }).join("") : `<div class="empty-mini">The arena is quiet. For now.</div>`;
}

function scrollToSection(name) {
  const section = document.getElementById(name);
  if (section) section.scrollIntoView({ behavior: "smooth" });
  $(".topnav")?.classList.remove("open");
}

// Initial state
$("#playerName").value = profile.name || "";
drawStates();
setMode("quick");
$("#stateGrid").addEventListener("click", (event) => {
  const button = event.target.closest("[data-state]");
  if (!button) return;
  selectedState = button.dataset.state;
  saveProfile();
  drawStates($("#stateSearch").value);
});
$("#stateSearch").addEventListener("input", (event) => drawStates(event.target.value));
$("#playerName").addEventListener("change", saveProfile);
$("#playerName").addEventListener("keydown", (event) => { if (event.key === "Enter") { event.preventDefault(); $("#stateSearch").focus(); } });
$$(".mode-card").forEach((button) => button.addEventListener("click", () => setMode(button.dataset.mode)));
$("#launchGame").addEventListener("click", launchSelectedGame);
$("#createRoom").addEventListener("click", createPrivateRoom);
$("#joinRoom").addEventListener("click", joinPrivateRoom);
$("#roomCode").addEventListener("input", (event) => { event.target.value = event.target.value.toUpperCase().replace(/[^A-HJ-NP-Z2-9]/g, "").slice(0, 6); });
$("#roomCode").addEventListener("keydown", (event) => { if (event.key === "Enter") joinPrivateRoom(); });
$("#closeGame").addEventListener("click", closeOverlay);
$("#gameOverlay").addEventListener("click", (event) => { if (event.target.id === "gameOverlay") closeOverlay(); });
$("#mobileMenu").addEventListener("click", () => $(".topnav").classList.toggle("open"));
$$('[data-scroll]').forEach((button) => button.addEventListener("click", () => scrollToSection(button.dataset.scroll)));
document.addEventListener("keydown", (event) => {
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
    event.preventDefault(); scrollToSection("play"); $("#stateSearch").focus();
  }
  if (event.key === "Escape" && !$("#gameOverlay").hidden) closeOverlay();
});

const invitedRoom = new URLSearchParams(location.search).get("room");
if (invitedRoom && /^[A-HJ-NP-Z2-9]{6}$/i.test(invitedRoom)) {
  setMode("private");
  $("#roomCode").value = invitedRoom.toUpperCase();
  toast("You have a room invite. Pick your state, then join the duel.");
}
refreshLeaderboards();
setInterval(refreshLeaderboards, 30000);
