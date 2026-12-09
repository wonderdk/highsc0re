// Run: node --test worker/test/worker.test.mjs   (no network: GitHub is faked)
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import worker from "../src/index.js";
import { parseCSV, buildCsv, COLUMNS } from "../src/csv.js";

const DATA = new URL("../../data/", import.meta.url);
// Live players and scores change with every real save, so the fake starts from empty tables.
const EMPTY = { players: "id,name,created_at\n", scores: "id,game_id,player_id,value,display,played_at,note,device,created_at\n" };
const seed = n => fs.readFileSync(new URL(n + ".csv", DATA), "utf8");
const ENV = { GITHUB_TOKEN: "t", HIGHSCORE_KEY: "key", RETRY_BASE_MS: 0 };
const DEVICE = "d_test-device-1";

/* ---------- fake GitHub (Git Data API, one branch) ---------- */
function fakeGithub(files = {}, opts = {}) {
  const gh = { calls: [], commits: {}, trees: {}, head: "c0", patches: 0, onPatch: null, patchStatuses: [], ...opts };
  gh.commits.c0 = { tree: "t0", files: { platforms: seed("platforms"), games: seed("games"), players: EMPTY.players, scores: EMPTY.scores, ...files } };
  gh.trees.t0 = gh.commits.c0.files;
  let n = 0;
  const reply = (obj, status = 200) => new Response(typeof obj === "string" ? obj : JSON.stringify(obj), { status });
  gh.fetch = async (url, init = {}) => {
    const u = new URL(url), method = init.method || "GET", path = u.pathname.replace("/repos/wonderdk/highsc0re/", "");
    gh.calls.push(`${method} ${path}`);
    let m;
    if (path === "git/ref/heads/main") return reply({ object: { sha: gh.head } });
    if ((m = path.match(/^git\/commits\/(\w+)$/))) return reply({ tree: { sha: gh.commits[m[1]].tree } });
    if ((m = path.match(/^contents\/data\/(\w+)\.csv$/))) return reply(gh.commits[u.searchParams.get("ref")].files[m[1]]);
    if (path === "git/trees") {
      const b = JSON.parse(init.body), files = { ...gh.trees[b.base_tree] };
      b.tree.forEach(e => { files[e.path.replace(/^data\/|\.csv$/g, "")] = e.content; });
      const sha = "t" + ++n; gh.trees[sha] = files; gh.lastTree = b; return reply({ sha });
    }
    if (path === "git/commits") {
      const b = JSON.parse(init.body), sha = "c" + ++n;
      gh.commits[sha] = { tree: b.tree, files: gh.trees[b.tree], parents: b.parents, message: b.message }; return reply({ sha });
    }
    if (path === "git/refs/heads/main") {
      const b = JSON.parse(init.body); gh.patches++;
      if (gh.onPatch) gh.onPatch(gh.patches);
      const forced = gh.patchStatuses.shift();
      if (forced) return reply({ message: "Update is not a fast forward" }, forced);
      if (gh.commits[b.sha].parents[0] !== gh.head) return reply({ message: "Update is not a fast forward" }, 422);
      gh.head = b.sha; return reply({});
    }
    return reply({}, 404);
  };
  gh.file = name => gh.commits[gh.head].files[name];
  gh.rows = name => parseCSV(gh.file(name), COLUMNS[name]);
  return gh;
}

async function call(gh, body, { key = "key", method = "POST", path = "/score" } = {}) {
  globalThis.fetch = gh.fetch;
  const headers = { "Content-Type": "application/json", ...(key ? { "X-Highscore-Key": key } : {}) };
  const res = await worker.fetch(new Request("https://w.example" + path, { method, headers, body: method === "POST" ? JSON.stringify(body) : undefined }), ENV);
  return { status: res.status, body: res.status === 204 ? null : await res.json(), headers: res.headers };
}
let seq = 0;
const score = (over = {}) => ({
  id: "s_test" + String(++seq).padStart(6, "0"), game_id: "tetris-gb", player_id: null, new_player: { initials: "SKC" },
  value: 1000, played_at: "2026-12-09", note: "", device: DEVICE, ...over,
});

/* ---------- 10: gate and CORS ---------- */
test("key, method and CORS", async () => {
  const gh = fakeGithub();
  assert.equal((await call(gh, score(), { key: "" })).status, 401);
  assert.equal((await call(gh, score(), { key: "nope" })).status, 401);
  assert.equal((await call(gh, null, { method: "GET" })).status, 405);
  const pre = await call(gh, null, { method: "OPTIONS" });
  assert.equal(pre.status, 204);
  assert.equal(pre.headers.get("Access-Control-Allow-Origin"), "https://wonderdk.github.io");
  assert.equal((await call(gh, score(), { path: "/nope" })).status, 404);
  assert.equal(gh.calls.length, 0);
});

test("body must be a JSON object under 4 KB", async () => {
  const gh = fakeGithub();
  globalThis.fetch = gh.fetch;
  const send = body => worker.fetch(new Request("https://w.example/score", { method: "POST", headers: { "X-Highscore-Key": "key" }, body }), ENV);
  assert.equal((await (await send("nope")).json()).error, "bad_json");
  assert.equal((await (await send("[1]")).json()).error, "bad_json");
  assert.equal((await send(JSON.stringify(score({ note: "x".repeat(5000) })))).status, 413);
});

/* ---------- 11: validation ---------- */
test("every 2.2 rule gives invalid_field with the field", async () => {
  const cases = [
    [{ id: "bad" }, "id"], [{ game_id: "" }, "game_id"], [{ value: "12" }, "value"], [{ value: 1.5 }, "value"],
    [{ value: -1 }, "value"], [{ value: 10000000000 }, "value"], [{ played_at: "2026-13-40" }, "played_at"],
    [{ played_at: "1984-12-31" }, "played_at"], [{ played_at: "2099-01-01" }, "played_at"],
    [{ note: "x".repeat(141) }, "note"], [{ note: "=SUM(A1)" }, "note"], [{ note: "a\u0007b" }, "note"],
    [{ device: "x" }, "device"], [{ player_id: "jam" }, "player_id"], [{ new_player: null }, "player_id"],
    [{ player_id: "J!M", new_player: null }, "player_id"],
  ];
  for (const [over, field] of cases) {
    const gh = fakeGithub();
    const r = await call(gh, score(over));
    assert.equal(r.status, 400, JSON.stringify(over));
    assert.equal(r.body.error, "invalid_field");
    assert.equal(r.body.field, field, JSON.stringify(over));
  }
});

test("initials rules and storage", async () => {
  for (const bad of ["sk", "skcx", "sk!", "ÆØÅ", "  "]) {
    const r = await call(fakeGithub(), score({ new_player: { initials: bad } }));
    assert.equal(r.body.error, "invalid_field", bad);
    assert.equal(r.body.field, "new_player.initials");
  }
  const gh = fakeGithub();
  const r = await call(gh, score({ new_player: { initials: "skc" } }));
  assert.equal(r.status, 200);
  assert.deepEqual([r.body.player.id, r.body.player.name], ["skc", "SKC"]);
  assert.equal(gh.rows("players")[0].name, "SKC");
});

test("unknown game, unknown player, unsupported score type", async () => {
  assert.equal((await call(fakeGithub(), score({ game_id: "nope-gb" }))).status, 404);
  assert.equal((await call(fakeGithub(), score({ player_id: "zzz", new_player: null }))).status, 404);
  const games = seed("games") + "race-gb,gb,Race,time,sky,cart,50,,2026-12-09T00:00:00Z\n";
  const r = await call(fakeGithub({ games }), score({ game_id: "race-gb" }));
  assert.equal(r.status, 400);
  assert.equal(r.body.error, "unsupported_score_type");
});

/* ---------- 12: one tree, one commit ---------- */
test("new player + score is one tree and one commit", async () => {
  const gh = fakeGithub();
  const r = await call(gh, score());
  assert.equal(r.status, 200);
  assert.deepEqual(gh.lastTree.tree.map(e => e.path).sort(), ["data/players.csv", "data/scores.csv"]);
  assert.equal(gh.calls.filter(c => c === "POST git/trees").length, 1);
  assert.equal(gh.calls.filter(c => c === "POST git/commits").length, 1);
  assert.equal(gh.commits[gh.head].message, "Score: skc tetris-gb 1000 (+player skc)");
  assert.equal(gh.rows("scores").length, 1);
  assert.equal(gh.rows("players").length, 1);
});

test("existing player writes scores.csv only", async () => {
  const gh = fakeGithub({ players: "id,name,created_at\njam,JAM,2026-12-01T00:00:00.000Z\n" });
  const r = await call(gh, score({ player_id: "jam", new_player: null }));
  assert.equal(r.status, 200);
  assert.deepEqual(gh.lastTree.tree.map(e => e.path), ["data/scores.csv"]);
  assert.equal(gh.commits[gh.head].message, "Score: jam tetris-gb 1000");
});

/* ---------- 13-15: concurrency ---------- */
test("422, 422, then 200: three full re-reads, one score", async () => {
  const gh = fakeGithub({}, { patchStatuses: [422, 422] });
  const r = await call(gh, score());
  assert.equal(r.status, 200);
  assert.equal(gh.calls.filter(c => c === "GET git/ref/heads/main").length, 3);
  assert.equal(gh.calls.filter(c => c.startsWith("GET contents/")).length, 9);
  assert.equal(gh.rows("scores").length, 1);
});

test("422 five times gives 503 busy within 45 fetches", async () => {
  const gh = fakeGithub({}, { patchStatuses: [422, 422, 422, 422, 422] });
  const r = await call(gh, score());
  assert.equal(r.status, 503);
  assert.equal(r.body.error, "busy");
  assert.ok(gh.calls.length <= 45, "fetches: " + gh.calls.length);
  assert.equal(gh.rows("scores").length, 0);
});

test("interleaved writes: both scores end up in the CSV", async () => {
  const gh = fakeGithub();
  const other = score({ id: "s_other00001", new_player: { initials: "JAM" }, value: 5 });
  let injected = false;
  // While A is between its read and its PATCH, B's whole request commits.
  gh.onPatch = () => { };
  const a = score({ value: 7 });
  const origFetch = gh.fetch;
  gh.fetch = async (url, init) => {
    if (!injected && String(url).includes("git/refs/heads/main") && init && init.method === "PATCH") {
      injected = true;
      globalThis.fetch = origFetch;
      const b = await call(gh, other);
      assert.equal(b.status, 200);
      globalThis.fetch = gh.fetch;
    }
    return origFetch(url, init);
  };
  const r = await call(gh, a);
  assert.equal(r.status, 200);
  assert.deepEqual(gh.rows("scores").map(s => s.id).sort(), ["s_other00001", a.id].sort());
  assert.deepEqual(gh.rows("players").map(p => p.id).sort(), ["jam", "skc"]);
});

/* ---------- 16: idempotency ---------- */
test("same body twice: duplicate, no second commit, even with new_player", async () => {
  const gh = fakeGithub();
  const body = score();
  const first = await call(gh, body);
  const head = gh.head;
  const again = await call(gh, body);
  assert.equal(again.status, 200);
  assert.equal(again.body.duplicate, true);
  assert.equal(again.body.commit, null);
  assert.equal(gh.head, head);
  assert.equal(gh.rows("scores").length, 1);
  assert.equal(first.body.duplicate, false);
});

test("same id with different content is id_conflict", async () => {
  const gh = fakeGithub();
  const body = score();
  await call(gh, body);
  const r = await call(gh, { ...body, value: 999 });
  assert.equal(r.status, 409);
  assert.equal(r.body.error, "id_conflict");
});

test("a taken set of initials is initials_taken, never suffixed", async () => {
  const gh = fakeGithub();
  await call(gh, score());
  const r = await call(gh, score({ new_player: { initials: "skc" } }));
  assert.equal(r.status, 409);
  assert.equal(r.body.error, "initials_taken");
  assert.equal(gh.rows("players").length, 1);
});

/* ---------- 17: record, rank, personal best ---------- */
test("record, rank, personal best, previous record and margin", async () => {
  const gh = fakeGithub();
  const first = await call(gh, score({ value: 100 }));
  assert.deepEqual([first.body.rank, first.body.is_record, first.body.is_personal_best, first.body.previous_record, first.body.margin],
    [1, true, true, null, null]);
  const jam = await call(gh, score({ new_player: { initials: "JAM" }, value: 50 }));
  assert.deepEqual([jam.body.rank, jam.body.is_record, jam.body.is_personal_best], [2, false, true]);
  assert.deepEqual(jam.body.previous_record, { player_id: "skc", name: "SKC", value: 100 });
  const beat = await call(gh, score({ player_id: "jam", new_player: null, value: 250 }));
  assert.deepEqual([beat.body.rank, beat.body.is_record, beat.body.is_personal_best, beat.body.margin], [1, true, true, 150]);
  assert.deepEqual(beat.body.previous_record, { player_id: "skc", name: "SKC", value: 100 });
  const worse = await call(gh, score({ player_id: "skc", new_player: null, value: 90 }));
  assert.deepEqual([worse.body.rank, worse.body.is_record, worse.body.is_personal_best], [3, false, false]);
  const tie = await call(gh, score({ player_id: "skc", new_player: null, value: 250, played_at: "2026-12-10" }));
  assert.equal(tie.body.is_record, false);       // equal is not strictly higher
  assert.equal(tie.body.rank, 2);                 // later played_at ranks below
});

/* ---------- 18: CSV round trip ---------- */
test("parsing and serialising the seed CSVs returns the same bytes", () => {
  for (const name of Object.keys(COLUMNS)) {
    assert.equal(buildCsv(name, parseCSV(seed(name), COLUMNS[name])), seed(name), name);
  }
});

test("existing rows survive a write byte-for-byte", async () => {
  const scores = seed("scores") + 's_old0000001,tetris-gb,jam,500,500,2026-11-01,"hi, ""there""",d_x-device-9,2026-11-01T12:00:00.000Z\n';
  const gh = fakeGithub({ scores, players: "id,name,created_at\njam,JAM,2026-12-01T00:00:00.000Z\n" });
  await call(gh, score({ player_id: "jam", new_player: null }));
  assert.ok(gh.file("scores").startsWith(scores));
});

test("created_at is an ISO timestamp from the Worker", async () => {
  const r = await call(fakeGithub(), score());
  assert.equal(r.body.score.created_at, new Date(r.body.score.created_at).toISOString());
});

/* ---------- review fixes ---------- */
test("a 422 that is not a fast-forward error is a 502, not a retry", async () => {
  const gh = fakeGithub();
  const origFetch = gh.fetch;
  gh.fetch = async (url, init = {}) => (init.method === "PATCH"
    ? new Response(JSON.stringify({ message: "Validation Failed" }), { status: 422 })
    : origFetch(url, init));
  const r = await call(gh, score());
  assert.equal(r.status, 502);
  assert.equal(r.body.error, "github_error");
});

test("a fetch that throws is a 502 github_error", async () => {
  const gh = fakeGithub();
  gh.fetch = async () => { throw new TypeError("network down"); };
  const r = await call(gh, score());
  assert.equal(r.status, 502);
  assert.equal(r.body.error, "github_error");
});

test("Content-Length over 4 KB is rejected with 413 before the body is read", async () => {
  globalThis.fetch = fakeGithub().fetch;
  const req = new Request("https://w.example/score", { method: "POST", headers: { "X-Highscore-Key": "key", "Content-Length": "5000" }, body: "{}" });
  const res = await worker.fetch(req, ENV);
  assert.equal(res.status, 413);
});

test("blank secrets mean not_configured", async () => {
  globalThis.fetch = fakeGithub().fetch;
  for (const env of [{ ...ENV, HIGHSCORE_KEY: "  " }, { ...ENV, GITHUB_TOKEN: "\n" }]) {
    const res = await worker.fetch(new Request("https://w.example/score", { method: "POST", headers: { "X-Highscore-Key": "  " }, body: "{}" }), env);
    assert.equal(res.status, 500);
    assert.equal((await res.json()).error, "not_configured");
  }
});

/* ---------- M3: games.csv gained icon and sort ---------- */
const OLD_GAMES = "id,platform_id,title,score_type,theme,notes,created_at\ntetris-gb,gb,Tetris,points,dmg,,2026-12-09T00:00:00Z\n";

test("the games parser reads both the old and the new header", () => {
  const old = parseCSV(OLD_GAMES, COLUMNS.games);
  assert.equal(old.length, 1);
  assert.deepEqual([old[0].id, old[0].theme, old[0].icon, old[0].sort, old[0].created_at], ["tetris-gb", "dmg", "", "", "2026-12-09T00:00:00Z"]);
  const now = parseCSV(seed("games"), COLUMNS.games);
  assert.deepEqual(now.slice(0, 4).map(g => [g.id, g.icon, g.sort]),
    [["super-mario-bros-nes", "brick", "10"], ["super-mario-bros-3-nes", "three", "20"], ["tetris-gb", "lblock", "30"], ["dr-mario-gb", "pill", "40"]]);
});

test("writing games.csv with the new columns keeps old rows and gains empty icon and sort", () => {
  assert.equal(buildCsv("games", parseCSV(OLD_GAMES, COLUMNS.games)),
    "id,platform_id,title,score_type,theme,icon,sort,notes,created_at\ntetris-gb,gb,Tetris,points,dmg,,,,2026-12-09T00:00:00Z\n");
  assert.equal(buildCsv("games", parseCSV(seed("games"), COLUMNS.games)), seed("games"));
});

test("a score is accepted against an old-header or a new-header games.csv", async () => {
  for (const games of [OLD_GAMES, seed("games")]) {
    const r = await call(fakeGithub({ games }), score());
    assert.equal(r.status, 200);
  }
});

test("COLUMNS in index.html and worker/src/csv.js are identical", () => {
  const html = fs.readFileSync(new URL("../../index.html", import.meta.url), "utf8");
  const block = html.match(/const COLUMNS = (\{[\s\S]*?\n\});/)[1];
  assert.deepEqual(new Function("return " + block)(), COLUMNS);
});
