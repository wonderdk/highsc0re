/**
 * HIGHSC0RE Worker
 * ----------------
 * The public page never holds a GitHub token. It POSTs JSON here with an
 * "X-Highscore-Key" header; this Worker validates it, edits the CSVs in data/ and
 * makes ONE atomic commit per request through the Git Data API
 * (tree -> commit -> non-force ref update). If another write lands first the ref
 * update is rejected, so everything is re-read and retried.
 *
 * Secrets (Cloudflare dashboard or `wrangler secret put`, never in wrangler.toml):
 *   GITHUB_TOKEN   fine-grained PAT, Contents: Read and write on wonderdk/highsc0re
 *   HIGHSCORE_KEY  must match WRITE_KEY in ../index.html
 *   ADMIN_PASSWORD used by the admin routes (X-Highscore-Admin header)
 *
 * Routes: POST /score, /admin/check, /game, and (M5) /score/update, /score/delete,
 * /game/update, /game/delete, /player/delete.
 */

import { COLUMNS, parseCSV, buildCsv } from "./csv.js";

const REPO = "wonderdk/highsc0re";
const BRANCH = "main";
const DATA_DIR = "data";
const GH = "https://api.github.com";
const ALLOW_ORIGIN = "https://wonderdk.github.io";
const MAX_BODY_BYTES = 4096;
const MAX_ATTEMPTS = 5;
const MAX_VALUE = 9999999999;
const MIN_PLAYED_AT = "1985-01-01";
// Keep identical to THEMES and ICONS in ../../index.html (a test compares them).
const THEMES = ["dmg", "red", "gold", "sky", "pink", "violet", "lava", "mint"];
const ICONS = ["brick", "three", "lblock", "pill", "cart", "ball", "car", "ship", "sword", "gem", "flag"];
const ADMIN_ROUTES = ["/admin/check", "/game", "/score/update", "/score/delete", "/game/update", "/game/delete", "/player/delete"];


export default {
  async fetch(request, env) {
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: corsHeaders() });
    if (request.method !== "POST") return fail(405, "method_not_allowed", "Use POST");
    if (!(env.GITHUB_TOKEN || "").trim() || !(env.HIGHSCORE_KEY || "").trim()) return fail(500, "not_configured", "Server not configured");
    if ((request.headers.get("X-Highscore-Key") || "").trim() !== env.HIGHSCORE_KEY.trim()) {
      return fail(401, "unauthorized", "Wrong or missing key");
    }
    try {
      const path = new URL(request.url).pathname.replace(/\/+$/, "");
      if (path !== "/score" && !ADMIN_ROUTES.includes(path)) return fail(404, "not_found", "Unknown route");
      if (ADMIN_ROUTES.includes(path)) await checkAdmin(request, env, path);
      const body = await readBody(request);
      if (path === "/admin/check") return json({ ok: true, token: await mintToken(env.ADMIN_PASSWORD.trim()) });
      if (path === "/game") return json(await addGame(env, validateGame(body)));
      if (path === "/score/update") return json(await updateScore(env, validateScoreUpdate(body)));
      if (path === "/score/delete") return json(await deleteScore(env, validateId(body.id, SCORE_ID)));
      if (path === "/game/update") return json(await updateGame(env, validateGameUpdate(body)));
      if (path === "/game/delete") return json(await deleteGame(env, validateId(body.id, GAME_ID)));
      if (path === "/player/delete") return json(await deletePlayer(env, validateId(body.id, PLAYER_ID)));
      return json(await addScore(env, validateScore(body)));
    } catch (e) {
      if (e instanceof ApiError) return fail(e.status, e.code, e.message, e.field);
      return fail(500, "server_error", "Server error");
    }
  },
};

/* ---------- errors ---------- */
class ApiError extends Error {
  constructor(status, code, message, field) { super(message); this.status = status; this.code = code; this.field = field; }
}
const invalid = (field, message) => new ApiError(400, "invalid_field", message || `Invalid ${field}`, field);

async function readBody(request) {
  if (Number(request.headers.get("Content-Length")) > MAX_BODY_BYTES) throw new ApiError(413, "too_large", "Body too large");
  const text = await request.text();
  if (new TextEncoder().encode(text).length > MAX_BODY_BYTES) throw new ApiError(413, "too_large", "Body too large");
  let body;
  try { body = JSON.parse(text); } catch (_) { throw new ApiError(400, "bad_json", "Body is not JSON"); }
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new ApiError(400, "bad_json", "Body must be a JSON object");
  return body;
}

/* ---------- validation (PLAN 2.2) ---------- */
// Trimmed, no control characters, and no leading = + - @ (spreadsheet formula guard).
function cleanText(value, field, max) {
  if (value == null) value = "";
  if (typeof value !== "string") throw invalid(field);
  const v = value.trim();
  if (v.length > max || /[\u0000-\u001f\u007f]/.test(v) || /^[=+\-@]/.test(v)) throw invalid(field);
  return v;
}
function cleanInitials(value, field) {
  const v = typeof value === "string" ? value.trim() : "";
  if (!/^[A-Za-z0-9]{3}$/.test(v)) throw invalid(field, "Initials must be 3 letters or digits");
  return v.toUpperCase();
}
function cleanDate(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value) || Number.isNaN(Date.parse(value + "T00:00:00Z"))
      || new Date(value + "T00:00:00Z").toISOString().slice(0, 10) !== value) throw invalid("played_at");
  const tomorrow = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
  if (value < MIN_PLAYED_AT || value > tomorrow) throw invalid("played_at", "Date out of range");
  return value;
}

function validateScore(body) {
  if (typeof body.id !== "string" || !/^s_[a-z0-9]{10}$/.test(body.id)) throw invalid("id");
  const gameId = cleanText(body.game_id, "game_id", 80);
  if (!gameId) throw invalid("game_id");
  const hasPlayer = body.player_id != null;
  const hasNew = body.new_player != null;
  if (hasPlayer === hasNew) throw invalid("player_id", "Send exactly one of player_id or new_player");
  let playerId = null, newInitials = null;
  if (hasPlayer) {
    if (typeof body.player_id !== "string" || !/^[a-z0-9]{3}$/.test(body.player_id)) throw invalid("player_id");
    playerId = body.player_id;
  } else {
    if (typeof body.new_player !== "object" || Array.isArray(body.new_player)) throw invalid("new_player");
    newInitials = cleanInitials(body.new_player.initials, "new_player.initials");
    playerId = newInitials.toLowerCase();
  }
  if (!Number.isInteger(body.value) || body.value < 0 || body.value > MAX_VALUE) throw invalid("value");
  if (typeof body.device !== "string" || !/^d_[A-Za-z0-9-]{6,64}$/.test(body.device)) throw invalid("device");
  return {
    id: body.id, game_id: gameId, player_id: playerId, new_initials: newInitials,
    value: body.value, played_at: cleanDate(body.played_at),
    note: cleanText(body.note, "note", 140), device: body.device,
  };
}

/* ---------- the write ---------- */
// Read everything at one commit, plan the change, commit it. `plan(tables)` returns
// { files, message, respond(sha) } or { done: response } to write nothing.
async function writeWithRetry(env, names, plan) {
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    const snap = await readSnapshot(env, names);
    const step = plan(snap.tables);
    if (step.done) return step.done;
    const result = await commitFiles(env, snap, step.files, step.message);
    if (result.sha) return step.respond(result.sha);
    // Ref update rejected: someone else committed first. Back off with jitter, re-read, retry.
    if (attempt < MAX_ATTEMPTS) {
      const base = Number(env.RETRY_BASE_MS == null ? 100 : env.RETRY_BASE_MS);
      await sleep(attempt * (base + Math.random() * 2 * base));
    }
  }
  throw new ApiError(503, "busy", "Busy, try again");
}

function addScore(env, input) {
  return writeWithRetry(env, ["games", "players", "scores"], tables => {
    const plan = planScore(tables, input);
    if (plan.duplicate) return { done: scoreResponse(plan, null, true) };
    const files = { scores: plan.tables.scores };
    if (plan.playerCreated) files.players = plan.tables.players;
    const message = `Score: ${plan.score.player_id} ${plan.score.game_id} ${plan.score.value}` +
      (plan.playerCreated ? ` (+player ${plan.score.player_id})` : "");
    return { files, message, respond: sha => scoreResponse(plan, sha, false) };
  });
}

/* ---------- admin + games (PLAN 2.5) ---------- */
// /admin/check trades the password for a 12-hour token: exp + "." + base64url(HMAC-SHA256(password, exp)).
// Every other admin route accepts only that token, so the page never has to keep the password.
const TOKEN_TTL_S = 12 * 3600;
const MAX_ADMIN_HEADER = 256;
const b64url = bytes => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
async function sign(secret, text) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return b64url(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(text)));
}
async function mintToken(secret) {
  const exp = String(Math.floor(Date.now() / 1000) + TOKEN_TTL_S);
  return exp + "." + await sign(secret, exp);
}
// Hash both sides first so the compare never depends on length, then compare the digests in constant time.
async function safeEqual(a, b) {
  const enc = new TextEncoder();
  const [x, y] = await Promise.all([a, b].map(v => crypto.subtle.digest("SHA-256", enc.encode(v))));
  if (crypto.subtle.timingSafeEqual) return crypto.subtle.timingSafeEqual(x, y);
  const u = new Uint8Array(x), v = new Uint8Array(y);
  let diff = 0;
  for (let i = 0; i < u.length; i++) diff |= u[i] ^ v[i];
  return diff === 0;
}
async function validToken(secret, token) {
  const m = /^(\d{1,12})\.([A-Za-z0-9_-]{20,64})$/.exec(token);
  if (!m || Number(m[1]) <= Date.now() / 1000) return false;
  return safeEqual(token, m[1] + "." + await sign(secret, m[1]));
}
async function checkAdmin(request, env, path) {
  const secret = (env.ADMIN_PASSWORD || "").trim();
  if (!secret) throw new ApiError(500, "not_configured", "Server not configured");
  const header = (request.headers.get("X-Highscore-Admin") || "").trim();
  const forbidden = new ApiError(403, "forbidden", "Wrong password");
  if (!header || header.length > MAX_ADMIN_HEADER) throw forbidden;
  if (await validToken(secret, header)) return;
  if (path === "/admin/check" && await safeEqual(header, secret)) return;      // the raw password works only here
  throw forbidden;
}

function validateGame(body) {
  if (typeof body.platform_id !== "string" || !/^[a-z0-9]{1,12}$/.test(body.platform_id)) throw invalid("platform_id");
  const title = cleanText(body.title, "title", 80);
  if (!title || !slug(title)) throw invalid("title");
  if (!THEMES.includes(body.theme)) throw invalid("theme");
  if (body.icon != null && !ICONS.includes(body.icon)) throw invalid("icon");
  if (body.from_catalog != null && typeof body.from_catalog !== "boolean") throw invalid("from_catalog");
  return { platform_id: body.platform_id, title, theme: body.theme, icon: body.icon || "cart", notes: cleanText(body.notes, "notes", 140) };
}

// lowercase, ae/oe/aa, strip accents, non-alphanumerics to "-", trim, cap 40 (PLAN 2.2)
function slug(title) {
  return title.toLowerCase().replace(/æ/g, "ae").replace(/ø/g, "oe").replace(/å/g, "aa")
    .normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40).replace(/-+$/, "");
}
// Same normalisation as normTitle() in ../../index.html: accents, case, punctuation, leading "The".
function normTitle(s) {
  return String(s).normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, " ").trim().replace(/^the /, "");
}
const sameTitle = (a, b) => normTitle(a) === normTitle(b);

function planGame(tables, input) {
  const platform = tables.platforms.find(p => p.id === input.platform_id);
  if (!platform || platform.active !== "1") throw new ApiError(404, "not_found", "Unknown or inactive platform", "platform_id");
  const onPlatform = tables.games.filter(g => g.platform_id === input.platform_id);
  if (onPlatform.some(g => sameTitle(g.title, input.title))) throw new ApiError(409, "game_exists", "Already on the list", "title");

  // Different titles can share a slug: add -2, -3 ... to the slug part.
  const base = slug(input.title);
  // Ids already used by scores count as taken too, so an old score can never attach to a new game.
  const taken = new Set(tables.games.map(g => g.id).concat(tables.scores.map(r => r.game_id)));
  let id = `${base}-${input.platform_id}`;
  for (let n = 2; taken.has(id); n++) id = `${base}-${n}-${input.platform_id}`;

  const maxSort = tables.games.reduce((m, g) => /^-?\d+$/.test(g.sort) ? Math.max(m, Number(g.sort)) : m, 0);
  const game = {
    id, platform_id: input.platform_id, title: input.title, score_type: "points", theme: input.theme,
    icon: input.icon, sort: String(maxSort + 10), notes: input.notes, created_at: new Date().toISOString(),
  };
  return game;
}

function addGame(env, input) {
  return writeWithRetry(env, ["platforms", "games", "scores"], tables => {
    const game = planGame(tables, input);
    return { files: { games: tables.games.concat(game) }, message: `Game: ${game.id}`, respond: sha => ({ ok: true, game, commit: sha }) };
  });
}

// Idempotency first, then the rest of the checks. Returns the new tables, or { duplicate }.
function planScore(tables, input) {
  const existing = tables.scores.find(r => r.id === input.id);
  if (existing) {
    const same = existing.game_id === input.game_id && existing.player_id === input.player_id && existing.value === String(input.value);
    if (!same) throw new ApiError(409, "id_conflict", "That score id is already used");
    return { duplicate: true, tables, score: existing };
  }
  const game = tables.games.find(g => g.id === input.game_id);
  if (!game) throw new ApiError(404, "not_found", "Unknown game", "game_id");
  if (game.score_type !== "points") throw new ApiError(400, "unsupported_score_type", "Only points games are supported", "game_id");

  const playerExists = tables.players.some(p => p.id === input.player_id);
  const now = new Date().toISOString();
  let players = tables.players, playerRow = tables.players.find(p => p.id === input.player_id) || null;
  const playerCreated = !!input.new_initials;
  if (playerCreated) {
    if (playerExists) throw new ApiError(409, "initials_taken", `${input.new_initials} is taken`, "new_player.initials");
    playerRow = { id: input.player_id, name: input.new_initials, created_at: now };
    players = tables.players.concat(playerRow);
  } else if (!playerExists) throw new ApiError(404, "not_found", "Unknown player", "player_id");

  const score = {
    id: input.id, game_id: input.game_id, player_id: input.player_id, value: String(input.value),
    display: String(input.value), played_at: input.played_at, note: input.note, device: input.device, created_at: now,
  };
  return { duplicate: false, playerCreated, player: playerRow, score, tables: { ...tables, players, scores: tables.scores.concat(score) } };
}

/* ---------- edit and delete (PLAN 2.5, M5) ---------- */
// All naturally idempotent: resending the same body never does anything twice.
const SCORE_ID = /^s_[a-z0-9]{10}$/, GAME_ID = /^[a-z0-9-]{1,60}$/, PLAYER_ID = /^[a-z0-9]{3}$/;
function validateId(id, re, field = "id") {
  if (typeof id !== "string" || !re.test(id)) throw invalid(field);
  return id;
}

function validateScoreUpdate(body) {
  const id = validateId(body.id, SCORE_ID);
  const player_id = validateId(body.player_id, PLAYER_ID, "player_id");
  if (!Number.isInteger(body.value) || body.value < 0 || body.value > MAX_VALUE) throw invalid("value");
  if (typeof body.note !== "string") throw invalid("note");
  return { id, player_id, value: body.value, played_at: cleanDate(body.played_at), note: cleanText(body.note, "note", 140) };
}

function updateScore(env, input) {
  return writeWithRetry(env, ["games", "players", "scores"], tables => {
    const old = tables.scores.find(r => r.id === input.id);
    if (!old) throw new ApiError(404, "not_found", "Unknown score", "id");
    if (!tables.players.some(p => p.id === input.player_id)) throw new ApiError(404, "not_found", "Unknown player", "player_id");
    const game = tables.games.find(g => g.id === old.game_id);
    if (game && game.score_type !== "points") throw new ApiError(400, "unsupported_score_type", "Only points games are supported", "game_id");
    const score = { ...old, player_id: input.player_id, value: String(input.value), display: String(input.value), played_at: input.played_at, note: input.note };
    if (COLUMNS.scores.every(c => score[c] === old[c])) return { done: { ok: true, unchanged: true, score: old, commit: null } };
    const scores = tables.scores.map(r => r.id === input.id ? score : r);
    return {
      files: { scores }, message: `Edit: ${score.id} ${score.player_id} ${score.game_id} ${score.value}`,
      respond: sha => ({ ok: true, unchanged: false, score, commit: sha }),
    };
  });
}

function deleteScore(env, id) {
  return writeWithRetry(env, ["scores"], tables => {
    const old = tables.scores.find(r => r.id === id);
    if (!old) return { done: { ok: true, deleted: false, commit: null } };
    return {
      files: { scores: tables.scores.filter(r => r.id !== id) },
      message: `Delete: ${old.id} ${old.player_id} ${old.game_id} ${old.value}`,
      respond: sha => ({ ok: true, deleted: true, score: old, commit: sha }),
    };
  });
}

function validateGameUpdate(body) {
  const id = validateId(body.id, GAME_ID);
  const title = cleanText(body.title, "title", 80);
  if (!title || !slug(title)) throw invalid("title");
  if (!THEMES.includes(body.theme)) throw invalid("theme");
  if (!ICONS.includes(body.icon)) throw invalid("icon");
  if (body.position != null && !Number.isInteger(body.position)) throw invalid("position");
  return { id, title, theme: body.theme, icon: body.icon, position: body.position == null ? null : body.position };
}

// Numeric sort first, rows without one last, CSV order as the tie-break (PLAN 2.2).
function inStripOrder(games) {
  const num = g => /^-?\d+$/.test(g.sort) ? Number(g.sort) : Infinity;
  return games.map((g, i) => ({ g, i })).sort((a, b) => (num(a.g) === num(b.g) ? 0 : num(a.g) < num(b.g) ? -1 : 1) || a.i - b.i).map(x => x.g);
}

// Move `game` to 1-based `position` among the games on active platforms, then renumber every sort 10, 20, ...
function moveGame(games, platforms, game, position) {
  const isActive = g => (platforms.find(p => p.id === g.platform_id) || {}).active === "1";
  const ordered = inStripOrder(games);
  const activeCount = ordered.filter(isActive).length;
  if (!isActive(game) || position < 1 || position > activeCount) throw invalid("position");
  if (ordered.filter(isActive).indexOf(game) + 1 === position) return null;
  const rest = ordered.filter(g => g !== game);
  const restActive = rest.filter(isActive);
  const at = position === activeCount ? rest.indexOf(restActive[restActive.length - 1]) + 1 : rest.indexOf(restActive[position - 1]);
  rest.splice(at, 0, game);
  return rest.map((g, i) => ({ ...g, sort: String((i + 1) * 10) }));
}

function updateGame(env, input) {
  return writeWithRetry(env, ["platforms", "games"], tables => {
    const old = tables.games.find(g => g.id === input.id);
    if (!old) throw new ApiError(404, "not_found", "Unknown game", "id");
    if (tables.games.some(g => g.id !== old.id && g.platform_id === old.platform_id && sameTitle(g.title, input.title))) {
      throw new ApiError(409, "game_exists", "Already on the list", "title");
    }
    const edited = { ...old, title: input.title, theme: input.theme, icon: input.icon };
    const base = tables.games.map(g => g === old ? edited : g);
    const moved = input.position == null ? null : moveGame(base, tables.platforms, edited, input.position);
    const games = moved || base;
    if (!moved && COLUMNS.games.every(c => edited[c] === old[c])) return { done: { ok: true, unchanged: true, game: old, games, commit: null } };
    return {
      files: { games }, message: `Edit game: ${old.id}`,
      respond: sha => ({ ok: true, unchanged: false, game: games.find(g => g.id === old.id), games, commit: sha }),
    };
  });
}

function deleteGame(env, id) {
  return writeWithRetry(env, ["games", "scores"], tables => {
    if (!tables.games.some(g => g.id === id)) return { done: { ok: true, deleted: false, commit: null } };
    const runs = tables.scores.filter(r => r.game_id === id).length;
    if (runs) throw new ApiError(409, "game_has_scores", `Game still has ${runs} runs`, "id");
    return { files: { games: tables.games.filter(g => g.id !== id) }, message: `Delete game: ${id}`, respond: sha => ({ ok: true, deleted: true, commit: sha }) };
  });
}

function deletePlayer(env, id) {
  return writeWithRetry(env, ["players", "scores"], tables => {
    if (!tables.players.some(p => p.id === id)) return { done: { ok: true, deleted: false, commit: null } };
    const runs = tables.scores.filter(r => r.player_id === id).length;
    if (runs) throw new ApiError(409, "player_has_scores", `Player still has ${runs} runs`, "id");
    return { files: { players: tables.players.filter(p => p.id !== id) }, message: `Delete player: ${id}`, respond: sha => ({ ok: true, deleted: true, commit: sha }) };
  });
}

/* ---------- response stats ---------- */
function compareRuns(a, b) {
  return Number(b.value) - Number(a.value)
    || a.played_at.localeCompare(b.played_at)
    || (Date.parse(a.created_at) || 0) - (Date.parse(b.created_at) || 0)
    || a.id.localeCompare(b.id);
}

function scoreResponse(plan, commit, duplicate) {
  const { score, tables } = plan;
  const value = Number(score.value);
  const board = tables.scores.filter(r => r.game_id === score.game_id).sort(compareRuns);
  const others = board.filter(r => r.id !== score.id);
  const best = others[0] || null;                          // best run by anyone else
  const mine = others.filter(r => r.player_id === score.player_id);
  const nameOf = id => (tables.players.find(p => p.id === id) || { name: id.toUpperCase() }).name;
  const isRecord = !best || value > Number(best.value);
  return {
    ok: true,
    duplicate,
    score,
    player: tables.players.find(p => p.id === score.player_id) || null,
    player_created: !!plan.playerCreated,
    rank: board.findIndex(r => r.id === score.id) + 1,
    is_record: isRecord,
    is_personal_best: !mine.length || value > Number(mine[0].value),
    previous_record: best ? { player_id: best.player_id, name: nameOf(best.player_id), value: Number(best.value) } : null,
    margin: isRecord && best ? value - Number(best.value) : null,
    commit,
  };
}

/* ---------- GitHub (Git Data API) ---------- */
function ghHeaders(env, accept = "application/vnd.github+json") {
  return { Authorization: `token ${env.GITHUB_TOKEN}`, Accept: accept, "User-Agent": "highsc0re-worker" };
}
async function ghFetch(env, path, init = {}, accept) {
  try {
    return await fetch(`${GH}/repos/${REPO}/${path}`, {
      ...init, headers: { ...ghHeaders(env, accept), ...(init.body ? { "Content-Type": "application/json" } : {}) },
    });
  } catch (_) { throw new ApiError(502, "github_error", "Could not reach GitHub"); }
}
async function ghOk(env, path, init, accept) {
  const res = await ghFetch(env, path, init, accept);
  if (!res.ok) throw new ApiError(502, "github_error", `GitHub returned ${res.status}`);
  return res;
}

// Reads head -> tree -> files, all at ONE commit so the snapshot is consistent.
async function readSnapshot(env, names) {
  const ref = await (await ghOk(env, `git/ref/heads/${BRANCH}`)).json();
  const headSha = ref.object.sha;
  const commit = await (await ghOk(env, `git/commits/${headSha}`)).json();
  const tables = {};
  const texts = await Promise.all(names.map(async n =>
    (await ghOk(env, `contents/${DATA_DIR}/${n}.csv?ref=${headSha}`, {}, "application/vnd.github.raw")).text()));
  names.forEach((n, i) => { tables[n] = parseCSV(texts[i], COLUMNS[n]); });
  return { headSha, treeSha: commit.tree.sha, tables };
}

// Returns { sha } on success, or { conflict: true } if the ref moved under us.
async function commitFiles(env, snap, files, message) {
  const tree = Object.entries(files).map(([name, rows]) =>
    ({ path: `${DATA_DIR}/${name}.csv`, mode: "100644", type: "blob", content: buildCsv(name, rows) }));
  const newTree = await (await ghOk(env, "git/trees", { method: "POST", body: JSON.stringify({ base_tree: snap.treeSha, tree }) })).json();
  const commit = await (await ghOk(env, "git/commits", {
    method: "POST", body: JSON.stringify({ message, tree: newTree.sha, parents: [snap.headSha] }),
  })).json();
  const patch = await ghFetch(env, `git/refs/heads/${BRANCH}`, { method: "PATCH", body: JSON.stringify({ sha: commit.sha, force: false }) });
  // 409, or 422 "not a fast forward", means another write landed first. Other 422s are real errors.
  if (patch.status === 409) return { conflict: true };
  if (patch.status === 422 && /fast.forward/i.test(await patch.text())) return { conflict: true };
  if (!patch.ok) throw new ApiError(502, "github_error", `GitHub returned ${patch.status}`);
  return { sha: commit.sha };
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

/* ---------- HTTP ---------- */
function corsHeaders() {
  return {
    "Access-Control-Allow-Origin": ALLOW_ORIGIN,
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, X-Highscore-Key, X-Highscore-Admin",
    "Access-Control-Max-Age": "86400",
    "Vary": "Origin",
  };
}
function json(obj, status = 200) {
  return new Response(JSON.stringify(obj), { status, headers: { "Content-Type": "application/json", ...corsHeaders() } });
}
function fail(status, error, message, field) {
  return json({ ok: false, error, ...(field ? { field } : {}), message }, status);
}
