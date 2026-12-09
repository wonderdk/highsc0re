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
