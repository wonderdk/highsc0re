const fs = require("fs");
const path = require("path");

const FIXTURES = path.join(__dirname, "fixtures");
const FILES = ["platforms", "games", "players", "scores"];
const read = (n) => fs.readFileSync(path.join(FIXTURES, n + ".csv"), "utf8");

function parseCsv(text) {
  const [head, ...lines] = text.trim().split("\n");
  const cols = head.split(",");
  return lines.map((l) => Object.fromEntries(l.split(",").map((v, i) => [cols[i], v])));
}

// Independent model of the plan's ranking rules: value desc, then earlier played_at, then earlier created_at.
function board(gameId, scoresText = read("scores")) {
  return parseCsv(scoresText)
    .filter((s) => s.game_id === gameId)
    .map((s) => ({ ...s, value: Number(s.value) }))
    .sort((a, b) => b.value - a.value || a.played_at.localeCompare(b.played_at) || a.created_at.localeCompare(b.created_at));
}
function ordinal(n) {
  const m = n % 100;
  if (m >= 11 && m <= 13) return n + "TH";
  return n + ({ 1: "ST", 2: "ND", 3: "RD" }[n % 10] || "TH");
}
const pad = (v, w = 6) => String(v).padStart(w, "0");

const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-headers": "*",
  "access-control-expose-headers": "X-RateLimit-Remaining, X-RateLimit-Reset",
};

/**
 * Mock api.github.com. Never reaches the real network.
 * state: { shas: {name: sha}, texts: {name: csv}, dirStatus, dirHeaders, calls: [] }
 */
async function mockGithub(page, state) {
  state.calls = state.calls || [];
  await page.route("https://api.github.com/**", async (route) => {
    const req = route.request();
    if (req.method() === "OPTIONS") return route.fulfill({ status: 204, headers: CORS });
    const url = new URL(req.url());
    const m = url.pathname.match(/^\/repos\/wonderdk\/highsc0re\/contents\/data(?:\/([a-z]+)\.csv)?$/);
    if (!m) {
      state.calls.push({ kind: "other", url: req.url() });
      return route.fulfill({ status: 404, headers: CORS, body: "{}" });
    }
    if (!m[1]) {
      state.calls.push({ kind: "dir", url: req.url() });
      if (state.dirStatus && state.dirStatus !== 200) {
        return route.fulfill({ status: state.dirStatus, headers: { ...CORS, ...(state.dirHeaders || {}) }, body: JSON.stringify({ message: "rate limit" }) });
      }
      const list = FILES.map((n) => ({ name: n + ".csv", path: "data/" + n + ".csv", sha: state.shas[n], type: "file" }));
      return route.fulfill({ status: 200, headers: { ...CORS, "content-type": "application/json" }, body: JSON.stringify(list) });
    }
    state.calls.push({ kind: "file", name: m[1], url: req.url(), accept: req.headers()["accept"] });
    return route.fulfill({ status: 200, headers: { ...CORS, "content-type": "text/plain" }, body: state.texts[m[1]] });
  });
}

/** Serve the relative data/*.csv from fixtures (used for the rate-limit fallback test). */
async function mockRelativeCsv(page, state) {
  state.rel = state.rel || [];
  await page.route(/\/data\/(platforms|games|players|scores)\.csv/, async (route) => {
    const n = route.request().url().match(/\/data\/([a-z]+)\.csv/)[1];
    state.rel.push(n);
    await route.fulfill({ status: 200, headers: { "content-type": "text/csv" }, body: read(n) });
  });
}

/** Block Google Fonts so tests never touch the network. */
async function stubFonts(page) {
  await page.route(/fonts\.(googleapis|gstatic)\.com/, (r) =>
    r.fulfill({ status: 200, headers: { "content-type": "text/css" }, body: "" }));
}

function newState() {
  return {
    shas: { platforms: "sha-p1", games: "sha-g1", players: "sha-pl1", scores: "sha-s1" },
    texts: Object.fromEntries(FILES.map((n) => [n, read(n)])),
    calls: [],
  };
}

function trackConsole(page) {
  const errors = [];
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  page.on("pageerror", (e) => errors.push("pageerror: " + e.message));
  return errors;
}

module.exports = { read, parseCsv, board, ordinal, pad, mockGithub, mockRelativeCsv, stubFonts, newState, trackConsole, FILES };

/**
 * Mock the Worker. worker = { posts: [{url, headers, body}], queue: [ {status, json} | fn(body) ] }.
 * With an empty queue every /score POST succeeds via okScore(). Never reaches the real Worker.
 */
const WORKER_ORIGIN = "https://highsc0re.wonderdk.workers.dev";
function okScore(body, extra = {}) {
  const pid = body.new_player ? body.new_player.initials.toLowerCase() : body.player_id;
  const score = {
    id: body.id, game_id: body.game_id, player_id: pid, value: String(body.value), display: String(body.value),
    played_at: body.played_at, note: body.note, device: body.device, created_at: new Date().toISOString(),
  };
  const out = { ok: true, duplicate: false, score, rank: 1, is_record: false, is_personal_best: false, previous_record: null, margin: 0, commit: "c0ffee", player_created: !!body.new_player };
  if (body.new_player) out.player = { id: pid, name: body.new_player.initials.toUpperCase(), created_at: score.created_at };
  return { status: 200, json: { ...out, ...extra } };
}
async function mockWorker(page, worker) {
  worker.posts = worker.posts || [];
  worker.queue = worker.queue || [];
  const cors = { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "POST, OPTIONS" };
  await page.route(WORKER_ORIGIN + "/**", async (route) => {
    const req = route.request();
    if (req.method() === "OPTIONS") return route.fulfill({ status: 204, headers: cors });
    if (worker.offline) return route.abort("internetdisconnected");
    const body = JSON.parse(req.postData() || "null");
    worker.posts.push({ url: req.url(), method: req.method(), headers: req.headers(), body });
    let next = worker.queue.shift();
    if (typeof next === "function") next = next(body);
    if (next && next.abort) return route.abort("failed"); // simulate a lost connection / lost reply
    if (!next) next = okScore(body);
    return route.fulfill({ status: next.status, headers: { ...cors, "content-type": "application/json" }, body: JSON.stringify(next.json) });
  });
}

/** Seed localStorage once (not on reloads) before the page's scripts run. */
async function seedLocalStorage(page, obj) {
  await page.addInitScript((o) => {
    if (sessionStorage.getItem("__seeded")) return;
    sessionStorage.setItem("__seeded", "1");
    for (const [k, v] of Object.entries(o)) localStorage.setItem(k, typeof v === "string" ? v : JSON.stringify(v));
  }, obj);
}

Object.assign(module.exports, { mockWorker, okScore, seedLocalStorage, WORKER_ORIGIN });

const FRONT_TODAY = (page) => page.evaluate(() => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; });

/** Boot the front page with mocked GitHub + Worker. Returns { s, w, errors }. */
async function bootFront(page, { seed, queue = [], hash = "#/", clock = false, state, wait = ".bezel" } = {}) {
  const s = state || newState();
  const w = { queue: [...queue] };
  if (clock) await page.clock.install();
  if (seed) await seedLocalStorage(page, seed);
  await mockGithub(page, s);
  await mockWorker(page, w);
  const errors = trackConsole(page);
  await page.goto("./" + hash);
  if (wait) await page.locator(wait).first().waitFor();
  await page.waitForTimeout(400);
  return { s, w, errors };
}

/** Real touch events through CDP (works in Chromium only). */
async function swipe(page, from, to, steps = 6) {
  const c = await page.context().newCDPSession(page);
  await c.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: from.x, y: from.y }] });
  for (let i = 1; i <= steps; i++) {
    await c.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: from.x + ((to.x - from.x) * i) / steps, y: from.y + ((to.y - from.y) * i) / steps }] });
  }
  await c.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await c.detach();
  await page.waitForTimeout(350); // back-to-back gestures are flaky without a pause
}

/** Current board as the page shows it. */
const current = (page) => page.evaluate(() => ({
  title: (document.querySelector(".tab.on .lbl") || {}).textContent,
  dot: [...document.querySelectorAll(".dot")].findIndex((d) => d.classList.contains("on")),
  game: getComputedStyle(document.querySelector(".bezel")).getPropertyValue("--game").trim(),
}));
const boardRows = (page) => page.locator(".scroll .tr").evaluateAll((trs) => trs.map((tr) => [...tr.children].map((s) => s.innerText.trim())));

Object.assign(module.exports, { FRONT_TODAY, bootFront, swipe, current, boardRows });
