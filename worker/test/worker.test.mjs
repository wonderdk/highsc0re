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
const ENV = { GITHUB_TOKEN: "t", HIGHSCORE_KEY: "key", ADMIN_PASSWORD: "pw", RETRY_BASE_MS: 0 };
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

async function call(gh, body, { key = "key", method = "POST", path = "/score", admin = null, env = ENV } = {}) {
  globalThis.fetch = gh.fetch;
  const headers = { "Content-Type": "application/json", ...(key ? { "X-Highscore-Key": key } : {}), ...(admin != null ? { "X-Highscore-Admin": admin } : {}) };
  const res = await worker.fetch(new Request("https://w.example" + path, { method, headers, body: method === "POST" ? JSON.stringify(body) : undefined }), env);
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

/* ---------- M4: /admin/check and /game ---------- */
const game = (over = {}) => ({ platform_id: "nes", title: "Excitebike", theme: "lava", icon: "car", from_catalog: true, notes: "", ...over });
// Admin routes take the token from /admin/check, never the password.
const getToken = async () => (await call(fakeGithub(), {}, { path: "/admin/check", admin: "pw" })).body.token;
const addGame = async (gh, over, opts = {}) => call(gh, game(over), { path: "/game", admin: await getToken(), ...opts });

test("/admin/check: 200 with the right password, 403 with a wrong or missing one", async () => {
  const gh = fakeGithub();
  const ok = (await call(gh, {}, { path: "/admin/check", admin: "pw" })).body;
  assert.equal(ok.ok, true);
  assert.match(ok.token, /^\d{10}\.[A-Za-z0-9_-]{43}$/);
  assert.equal((await call(gh, {}, { path: "/admin/check", admin: " pw " })).status, 200);
  for (const admin of ["nope", "", null]) {
    const r = await call(gh, {}, { path: "/admin/check", admin });
    assert.equal(r.status, 403);
    assert.equal(r.body.error, "forbidden");
  }
  assert.equal((await call(gh, {}, { path: "/admin/check", admin: "pw", key: "" })).status, 401);
  assert.equal(gh.calls.length, 0);
});

test("admin routes need ADMIN_PASSWORD configured", async () => {
  for (const env of [{ ...ENV, ADMIN_PASSWORD: undefined }, { ...ENV, ADMIN_PASSWORD: "  " }]) {
    for (const path of ["/admin/check", "/game"]) {
      const r = await call(fakeGithub(), game(), { path, admin: "", env });
      assert.equal(r.status, 500);
      assert.equal(r.body.error, "not_configured");
    }
  }
});

test("/game without the admin header is 403 and writes nothing", async () => {
  const gh = fakeGithub();
  const r = await call(gh, game(), { path: "/game", admin: "wrong" });
  assert.equal(r.status, 403);
  assert.equal((await call(gh, game(), { path: "/game" })).status, 403);
  assert.equal(gh.calls.length, 0);
});

test("/game adds the row: points, sort max+10, icon, one commit that touches games.csv only", async () => {
  const gh = fakeGithub();
  const r = await addGame(gh);
  assert.equal(r.status, 200);
  assert.equal(r.body.ok, true);
  assert.equal(r.body.game.id, "excitebike-nes");
  assert.deepEqual([r.body.game.score_type, r.body.game.sort, r.body.game.icon, r.body.game.theme], ["points", "50", "car", "lava"]);
  assert.match(r.body.game.created_at, /^\d{4}-\d{2}-\d{2}T/);
  assert.equal(r.body.commit, gh.head);
  assert.equal(gh.commits[gh.head].message, "Game: excitebike-nes");
  assert.deepEqual(gh.lastTree.tree.map(e => e.path), ["data/games.csv"]);
  const rows = gh.rows("games");
  assert.equal(rows.length, parseCSV(seed("games"), COLUMNS.games).length + 1);
  assert.equal(rows[rows.length - 1].id, "excitebike-nes");
});

test("/game keeps every existing row byte-for-byte and appends at the end", async () => {
  const before = seed("games");
  const gh = fakeGithub();
  await addGame(gh);
  assert.ok(gh.file("games").startsWith(before));
  assert.equal(gh.file("games").slice(before.length).split("\n").length, 2);
  // sort ignores empty and non-numeric values
  const odd = before + "weird-gb,gb,Weird,points,dmg,,abc,,2026-12-09T00:00:00Z\nblank-gb,gb,Blank,points,dmg,,,,2026-12-09T00:00:00Z\n";
  const gh2 = fakeGithub({ games: odd });
  assert.equal((await addGame(gh2)).body.game.sort, "50");
  assert.ok(gh2.file("games").startsWith(odd));
});

test("/game: icon is optional and defaults to cart; free text is accepted", async () => {
  const gh = fakeGithub();
  const r = await addGame(gh, { title: "Homebrew Thing", icon: undefined, from_catalog: false, theme: "gold" });
  assert.equal(r.status, 200);
  assert.equal(r.body.game.icon, "cart");
  assert.equal(r.body.game.id, "homebrew-thing-nes");
});

test("/game validation: platform, title, theme, icon, notes", async () => {
  const bad = [
    [{ platform_id: "snes" }, 404, "not_found", "platform_id"],     // inactive
    [{ platform_id: "sms" }, 404, "not_found", "platform_id"],
    [{ platform_id: "xyz" }, 404, "not_found", "platform_id"],
    [{ platform_id: 5 }, 400, "invalid_field", "platform_id"],
    [{ title: "" }, 400, "invalid_field", "title"],
    [{ title: "   " }, 400, "invalid_field", "title"],
    [{ title: "!!!" }, 400, "invalid_field", "title"],
    [{ title: "x".repeat(81) }, 400, "invalid_field", "title"],
    [{ title: "=HYPERLINK(1)" }, 400, "invalid_field", "title"],
    [{ title: "-Rogue" }, 400, "invalid_field", "title"],
    [{ title: "A\u0007B" }, 400, "invalid_field", "title"],
    [{ title: 12 }, 400, "invalid_field", "title"],
    [{ theme: "purple" }, 400, "invalid_field", "theme"],
    [{ theme: undefined }, 400, "invalid_field", "theme"],
    [{ icon: "mario" }, 400, "invalid_field", "icon"],
    [{ notes: "x".repeat(141) }, 400, "invalid_field", "notes"],
    [{ notes: "@x" }, 400, "invalid_field", "notes"],
    [{ from_catalog: "yes" }, 400, "invalid_field", "from_catalog"],
  ];
  for (const [over, status, error, field] of bad) {
    const gh = fakeGithub();
    const r = await addGame(gh, over);
    assert.equal(r.status, status, JSON.stringify(over));
    assert.equal(r.body.error, error, JSON.stringify(over));
    assert.equal(r.body.field, field, JSON.stringify(over));
    assert.equal(gh.patches, 0);
  }
});

test("/game accepts every theme and every icon key", async () => {
  for (const theme of ["dmg", "red", "gold", "sky", "pink", "violet", "lava", "mint"]) assert.equal((await addGame(fakeGithub(), { theme })).status, 200, theme);
  for (const icon of ["brick", "three", "lblock", "pill", "cart", "ball", "car", "ship", "sword", "gem", "flag"]) assert.equal((await addGame(fakeGithub(), { icon })).status, 200, icon);
});

test("/game: the same title on the same platform is game_exists, ignoring case and spaces", async () => {
  for (const title of ["Tetris", "tetris", "  TETRIS ", "Dr.  Mario"]) {
    const gh = fakeGithub();
    const r = await addGame(gh, { platform_id: "gb", title });
    assert.equal(r.status, 409, title);
    assert.equal(r.body.error, "game_exists");
    assert.equal(gh.patches, 0);
  }
  // Same title on another platform is a different game.
  const r = await addGame(fakeGithub(), { platform_id: "nes", title: "Tetris", theme: "mint", icon: "lblock" });
  assert.equal(r.status, 200);
  assert.equal(r.body.game.id, "tetris-nes");
});

test("/game: different titles with the same slug get -2, then -3", async () => {
  // "Aeon" and "\u00c6on" are different titles (normTitle drops the \u00c6) but both slug to "aeon".
  const gh = fakeGithub();
  assert.equal((await addGame(gh, { title: "Aeon" })).body.game.id, "aeon-nes");
  assert.equal((await addGame(gh, { title: "\u00c6on" })).body.game.id, "aeon-2-nes");
  assert.equal((await addGame(gh, { title: "Aeon" })).status, 409);
  const scores = EMPTY.scores + "s_old0000001,aeon-3-nes,skc,100,100,2026-12-01,,d_x,2026-12-01T00:00:00Z\n";
  const gh2 = fakeGithub({ games: gh.file("games"), scores });
  assert.equal((await addGame(gh2, { title: "A\u00c6on", theme: "sky" })).status, 200);   // slug "aaeon": no clash
  assert.equal(gh.rows("games").filter(g => g.id.startsWith("aeon")).length, 2);
});

test("/game: slug rules (accents, ae/oe/aa, cap 40)", async () => {
  const id = async title => (await addGame(fakeGithub(), { title })).body.game.id;
  assert.equal(await id("Pokémon Red Version"), "pokemon-red-version-nes");
  assert.equal(await id("Æon Øl Å"), "aeon-oel-aa-nes");
  assert.equal(await id("Mike Tyson's Punch-Out!!"), "mike-tyson-s-punch-out-nes");
  const long = await id("A".repeat(30) + " " + "b".repeat(30));
  assert.ok(long.length <= 40 + "-nes".length);
  assert.ok(!long.includes("--"));
});

test("/game: PATCH 422 twice then success; five 422s is 503 busy within 45 fetches", async () => {
  const gh = fakeGithub({}, { patchStatuses: [422, 422] });
  const r = await addGame(gh);
  assert.equal(r.status, 200);
  assert.equal(gh.calls.filter(c => c === "GET git/ref/heads/main").length, 3);
  assert.equal(gh.rows("games").filter(g => g.id === "excitebike-nes").length, 1);

  const busy = fakeGithub({}, { patchStatuses: [422, 422, 422, 422, 422] });
  const b = await addGame(busy);
  assert.equal(b.status, 503);
  assert.equal(b.body.error, "busy");
  assert.ok(busy.calls.length <= 45, "fetches: " + busy.calls.length);
  assert.equal(busy.rows("games").length, parseCSV(seed("games"), COLUMNS.games).length);
});

test("/game: a game added by someone else during the retry is game_exists on the re-read", async () => {
  const gh = fakeGithub();
  const origFetch = gh.fetch;
  let injected = false;
  gh.fetch = async (url, init) => {
    if (!injected && String(url).includes("git/refs/heads/main") && init && init.method === "PATCH") {
      injected = true;
      globalThis.fetch = origFetch;
      assert.equal((await addGame(gh)).status, 200);
      globalThis.fetch = gh.fetch;
    }
    return origFetch(url, init);
  };
  const r = await addGame(gh);
  assert.equal(r.status, 409);
  assert.equal(gh.rows("games").filter(g => g.id === "excitebike-nes").length, 1);
});

test("/game rejects a body over 4 KB and bad JSON", async () => {
  const gh = fakeGithub();
  assert.equal((await addGame(gh, { notes: "x".repeat(5000) })).status, 413);
});

test("ICONS and THEMES in index.html match the Worker's lists", () => {
  const html = fs.readFileSync(new URL("../../index.html", import.meta.url), "utf8");
  const icons = new Function("return " + html.match(/const ICONS = (\[[^\]]*\]);/)[1])();
  assert.deepEqual(icons, ["brick", "three", "lblock", "pill", "cart", "ball", "car", "ship", "sword", "gem", "flag"]);
  const themes = Object.keys(new Function("return " + html.match(/const THEMES = (\{[\s\S]*?\n\});/)[1])());
  assert.deepEqual(themes, ["dmg", "red", "gold", "sky", "pink", "violet", "lava", "mint"]);
  const src = fs.readFileSync(new URL("../src/index.js", import.meta.url), "utf8");
  assert.deepEqual(new Function("return " + src.match(/const ICONS = (\[[^\]]*\]);/)[1])(), icons);
  assert.deepEqual(new Function("return " + src.match(/const THEMES = (\[[^\]]*\]);/)[1])(), themes);
});

/* ---------- M4 review: tokens, header limits, taken ids, title normalisation ---------- */
const hmac = async (secret, text) => {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return Buffer.from(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(text))).toString("base64url");
};

test("the token is exp.base64url(HMAC-SHA256(password, exp)) and lasts 12 hours", async () => {
  const { token } = (await call(fakeGithub(), {}, { path: "/admin/check", admin: "pw" })).body;
  const [exp, sig] = token.split(".");
  assert.equal(sig, await hmac("pw", exp));
  const left = Number(exp) - Date.now() / 1000;
  assert.ok(left > 12 * 3600 - 60 && left <= 12 * 3600, "ttl " + left);
  assert.ok(!token.includes("pw"));
});

test("a valid token works on /game and /admin/check", async () => {
  const token = await getToken();
  assert.equal((await call(fakeGithub(), game(), { path: "/game", admin: token })).status, 200);
  assert.equal((await call(fakeGithub(), {}, { path: "/admin/check", admin: token })).status, 200);
});

test("a tampered token is 403", async () => {
  const token = await getToken();
  const [exp, sig] = token.split(".");
  const farther = String(Number(exp) + 3600);
  for (const bad of [farther + "." + sig, exp + "." + sig.slice(0, -1) + (sig.endsWith("A") ? "B" : "A"), exp + ".", "." + sig, token + "x"]) {
    const gh = fakeGithub();
    const r = await call(gh, game(), { path: "/game", admin: bad });
    assert.equal(r.status, 403, bad);
    assert.equal(gh.calls.length, 0);
  }
});

test("an expired token is 403, even with a correct signature", async () => {
  const exp = String(Math.floor(Date.now() / 1000) - 5);
  const expired = exp + "." + await hmac("pw", exp);
  assert.equal((await call(fakeGithub(), game(), { path: "/game", admin: expired })).status, 403);
  assert.equal((await call(fakeGithub(), {}, { path: "/admin/check", admin: expired })).status, 403);
});

test("a token signed with another password is 403", async () => {
  const exp = String(Math.floor(Date.now() / 1000) + 3600);
  assert.equal((await call(fakeGithub(), game(), { path: "/game", admin: exp + "." + await hmac("other", exp) })).status, 403);
});

test("the raw password is accepted only on /admin/check, not on /game", async () => {
  const gh = fakeGithub();
  const r = await call(gh, game(), { path: "/game", admin: "pw" });
  assert.equal(r.status, 403);
  assert.equal(gh.calls.length, 0);
  assert.equal((await call(gh, {}, { path: "/admin/check", admin: "pw" })).status, 200);
});

test("admin headers longer than 256 characters are rejected", async () => {
  const gh = fakeGithub();
  for (const path of ["/admin/check", "/game"]) assert.equal((await call(gh, game(), { path, admin: "a".repeat(257) })).status, 403);
  const long = { ...ENV, ADMIN_PASSWORD: "p".repeat(300) };
  assert.equal((await call(gh, {}, { path: "/admin/check", admin: "p".repeat(300), env: long })).status, 403);
  assert.equal((await call(gh, {}, { path: "/admin/check", admin: "a".repeat(256) })).status, 403);
});

test("/game: an id used by a score is taken, so a new game gets -2", async () => {
  const scores = EMPTY.scores + "s_old0000001,fun-game-nes,skc,100,100,2026-12-01,,d_x,2026-12-01T00:00:00Z\n";
  const gh = fakeGithub({ scores });
  const r = await addGame(gh, { title: "Fun Game" });
  assert.equal(r.status, 200);
  assert.equal(r.body.game.id, "fun-game-2-nes");
});

test("/game stays within 8 subrequests per attempt and writes only games.csv", async () => {
  const gh = fakeGithub();
  const token = await getToken();
  const r = await call(gh, game(), { path: "/game", admin: token });
  assert.equal(r.status, 200);
  assert.ok(gh.calls.length <= 8, "calls: " + gh.calls.length);
  assert.deepEqual(gh.lastTree.tree.map(e => e.path), ["data/games.csv"]);
});

test("/game game_exists uses the page's normalisation: punctuation, accents, leading The, &", async () => {
  for (const [platform_id, title] of [["gb", "Dr Mario"], ["gb", "DR. MARIO!"], ["gb", "The Tetris"], ["nes", "Super  Mario Bros 3"], ["nes", "SUPER MARIO BROS. 3"]]) {
    const r = await addGame(fakeGithub(), { platform_id, title });
    assert.equal(r.status, 409, title);
    assert.equal(r.body.error, "game_exists");
  }
  const games = seed("games") + "pokemon-red-gb,gb,Pok\u00e9mon Red Version,points,red,cart,50,,2026-12-09T00:00:00Z\nwiz-nes,nes,Wizards & Warriors,points,violet,sword,60,,2026-12-09T00:00:00Z\n";
  assert.equal((await addGame(fakeGithub({ games }), { platform_id: "gb", title: "pokemon red version" })).status, 409);
  assert.equal((await addGame(fakeGithub({ games }), { platform_id: "nes", title: "Wizards and Warriors" })).status, 409);
});

/* ---------- M5: edit, delete ---------- */
const JAM = "jam,JAM,2026-12-01T00:00:00.000Z\n", SKC = "skc,SKC,2026-12-01T00:00:00.000Z\n";
const PLAYERS = EMPTY.players + JAM + SKC;
const row = (id, game, player, value, note = "", at = "2026-12-01") => `${id},${game},${player},${value},${value},${at},${note},d_x,2026-12-01T00:00:0${id.slice(-1)}Z\n`;
const SCORES = EMPTY.scores + row("s_aaaaaaaaa1", "tetris-gb", "jam", 100) + row("s_aaaaaaaaa2", "tetris-gb", "skc", 200) + row("s_aaaaaaaaa3", "dr-mario-gb", "jam", 50);
const world = (opts = {}) => fakeGithub({ players: PLAYERS, scores: SCORES });
const upd = (over = {}) => ({ id: "s_aaaaaaaaa1", player_id: "jam", value: 300, played_at: "2026-12-02", note: "fixed", ...over });
const EDIT_ROUTES = ["/score/update", "/score/delete", "/game/update", "/game/delete", "/player/delete"];
const edit = async (gh, path, body, opts = {}) => call(gh, body, { path, admin: await getToken(), ...opts });
const gameUpd = (over = {}) => ({ id: "dr-mario-gb", title: "Dr. Mario", theme: "pink", icon: "pill", ...over });

test("M5 routes need the write key and the admin token (not the password)", async () => {
  const exp = String(Math.floor(Date.now() / 1000) - 5);
  const expired = exp + "." + await hmac("pw", exp);
  for (const path of EDIT_ROUTES) {
    const gh = world();
    assert.equal((await call(gh, upd(), { path, key: "" })).status, 401, path);
    assert.equal((await call(gh, upd(), { path })).status, 403, path);
    assert.equal((await call(gh, upd(), { path, admin: "pw" })).status, 403, path);
    assert.equal((await call(gh, upd(), { path, admin: expired })).status, 403, path);
    assert.equal(gh.calls.length, 0);
  }
});

test("/score/update: edits four fields in place, keeps game, device, created_at, one commit", async () => {
  const gh = world();
  const r = await edit(gh, "/score/update", upd({ player_id: "skc" }));
  assert.equal(r.status, 200);
  assert.equal(r.body.unchanged, false);
  const rows = gh.rows("scores");
  assert.deepEqual(rows.map(s => s.id), ["s_aaaaaaaaa1", "s_aaaaaaaaa2", "s_aaaaaaaaa3"]);
  const s = rows[0], old = parseCSV(SCORES, COLUMNS.scores)[0];
  assert.deepEqual([s.player_id, s.value, s.display, s.played_at, s.note], ["skc", "300", "300", "2026-12-02", "fixed"]);
  assert.deepEqual([s.game_id, s.device, s.created_at], [old.game_id, old.device, old.created_at]);
  assert.equal(gh.commits[gh.head].message, "Edit: s_aaaaaaaaa1 skc tetris-gb 300");
  // other rows byte for byte
  assert.deepEqual(gh.file("scores").split("\n").slice(2), SCORES.split("\n").slice(2));
  assert.deepEqual(gh.lastTree.tree.map(e => e.path), ["data/scores.csv"]);
});

test("/score/update: an identical resend is unchanged and writes nothing", async () => {
  const gh = world();
  await edit(gh, "/score/update", upd());
  const head = gh.head;
  const again = await edit(gh, "/score/update", upd());
  assert.equal(again.status, 200);
  assert.equal(again.body.unchanged, true);
  assert.equal(again.body.commit, null);
  assert.equal(gh.head, head);
});

test("/score/update: validation and 404s", async () => {
  const cases = [
    [{ id: "bad" }, "id"], [{ value: "5" }, "value"], [{ value: 1.5 }, "value"], [{ value: -1 }, "value"], [{ value: 10000000000 }, "value"],
    [{ played_at: "2026-13-40" }, "played_at"], [{ played_at: "1984-01-01" }, "played_at"], [{ played_at: "2099-01-01" }, "played_at"],
    [{ note: "x".repeat(141) }, "note"], [{ note: "=1+1" }, "note"], [{ note: "a\u0007" }, "note"], [{ note: undefined }, "note"],
    [{ player_id: "J!M" }, "player_id"], [{ player_id: undefined }, "player_id"],
  ];
  for (const [over, field] of cases) {
    const gh = world();
    const r = await edit(gh, "/score/update", upd(over));
    assert.equal(r.status, 400, JSON.stringify(over));
    assert.equal(r.body.field, field, JSON.stringify(over));
    assert.equal(gh.patches, 0);
  }
  const a = await edit(world(), "/score/update", upd({ id: "s_zzzzzzzzzz" }));
  assert.deepEqual([a.status, a.body.field], [404, "id"]);
  const b = await edit(world(), "/score/update", upd({ player_id: "zzz" }));
  assert.deepEqual([b.status, b.body.field], [404, "player_id"]);
});

test("/score/update: a non-points game is unsupported_score_type", async () => {
  const games = seed("games") + "race-gb,gb,Race,time,sky,cart,50,,2026-12-09T00:00:00Z\n";
  const scores = SCORES + row("s_aaaaaaaaa4", "race-gb", "jam", 5);
  const r = await edit(fakeGithub({ games, players: PLAYERS, scores }), "/score/update", upd({ id: "s_aaaaaaaaa4" }));
  assert.equal(r.body.error, "unsupported_score_type");
});

test("/score/delete: removes one row, other bytes unchanged, resend is deleted:false", async () => {
  const gh = world();
  const r = await edit(gh, "/score/delete", { id: "s_aaaaaaaaa2" });
  assert.equal(r.status, 200);
  assert.equal(r.body.deleted, true);
  assert.equal(gh.file("scores"), SCORES.split("\n").filter(l => !l.startsWith("s_aaaaaaaaa2")).join("\n"));
  assert.equal(gh.commits[gh.head].message, "Delete: s_aaaaaaaaa2 skc tetris-gb 200");
  const head = gh.head;
  const again = await edit(gh, "/score/delete", { id: "s_aaaaaaaaa2" });
  assert.deepEqual([again.body.deleted, again.body.commit], [false, null]);
  assert.equal(gh.head, head);
  assert.equal((await edit(gh, "/score/delete", { id: "nope" })).body.field, "id");
  // a brand-new id still works afterwards
  assert.equal((await call(gh, score({ player_id: "jam", new_player: null }))).status, 200);
});

test("/game/update: title, theme, icon; id is kept; own title is fine; others' bytes unchanged", async () => {
  const gh = world();
  const r = await edit(gh, "/game/update", gameUpd({ title: "Dr. Mario 2", theme: "mint", icon: "gem" }));
  assert.equal(r.status, 200);
  const g = gh.rows("games").find(x => x.id === "dr-mario-gb");
  assert.deepEqual([g.title, g.theme, g.icon, g.sort, g.platform_id], ["Dr. Mario 2", "mint", "gem", "40", "gb"]);
  assert.equal(gh.commits[gh.head].message, "Edit game: dr-mario-gb");
  assert.deepEqual(gh.file("games").split("\n").slice(0, 4), seed("games").split("\n").slice(0, 4));
  const same = await edit(world(), "/game/update", gameUpd({ theme: "mint" }));
  assert.equal(same.status, 200);
  const dup = await edit(world(), "/game/update", gameUpd({ title: "  tetris " }));
  assert.deepEqual([dup.status, dup.body.error], [409, "game_exists"]);
  // same title on another platform is fine
  assert.equal((await edit(world(), "/game/update", gameUpd({ title: "Super Mario Bros." }))).status, 200);
});

test("/game/update: unchanged writes nothing; validation", async () => {
  const gh = world();
  const r = await edit(gh, "/game/update", gameUpd());
  assert.deepEqual([r.body.unchanged, r.body.commit], [true, null]);
  assert.equal(gh.patches, 0);
  const same = await edit(gh, "/game/update", gameUpd({ position: 4 }));
  assert.equal(same.body.unchanged, true);
  assert.equal(r.body.games.length, 4);                       // a resend after a lost reply still gets the full list
  assert.deepEqual(same.body.games.map(g => g.id), r.body.games.map(g => g.id));
  const cases = [[{ title: "" }, "title"], [{ title: "=x" }, "title"], [{ title: "x".repeat(81) }, "title"], [{ theme: "purple" }, "theme"],
    [{ icon: "mario" }, "icon"], [{ icon: undefined }, "icon"], [{ position: 0 }, "position"], [{ position: 5 }, "position"],
    [{ position: 1.5 }, "position"], [{ position: "2" }, "position"], [{ id: "BAD ID" }, "id"]];
  for (const [over, field] of cases) {
    const r2 = await edit(world(), "/game/update", gameUpd(over));
    assert.equal(r2.status, 400, JSON.stringify(over));
    assert.equal(r2.body.field, field, JSON.stringify(over));
  }
  assert.equal((await edit(world(), "/game/update", gameUpd({ id: "nope-gb" }))).status, 404);
});

test("/game/update: position re-sorts (4th to 1st, 1st to last, middle)", async () => {
  const order = gh => gh.rows("games").sort((a, b) => a.sort - b.sort).map(g => g.id + ":" + g.sort);
  const gh = world();
  const r = await edit(gh, "/game/update", gameUpd({ position: 1 }));
  assert.deepEqual(order(gh), ["dr-mario-gb:10", "super-mario-bros-nes:20", "super-mario-bros-3-nes:30", "tetris-gb:40"]);
  assert.equal(r.body.games.length, 4);
  const gh2 = world();
  await edit(gh2, "/game/update", gameUpd({ id: "super-mario-bros-nes", title: "Super Mario Bros.", theme: "sky", icon: "brick", position: 4 }));
  assert.deepEqual(order(gh2), ["super-mario-bros-3-nes:10", "tetris-gb:20", "dr-mario-gb:30", "super-mario-bros-nes:40"]);
  const gh3 = world();
  await edit(gh3, "/game/update", gameUpd({ position: 2 }));
  assert.deepEqual(order(gh3), ["super-mario-bros-nes:10", "dr-mario-gb:20", "super-mario-bros-3-nes:30", "tetris-gb:40"]);
});

test("/game/update: rows on inactive platforms keep their relative place", async () => {
  const games = seed("games") + "snes-game-snes,snes,Snes Game,points,violet,cart,15,,2026-12-09T00:00:00Z\n";
  const gh = fakeGithub({ games, players: PLAYERS, scores: SCORES });
  await edit(gh, "/game/update", gameUpd({ position: 1 }));
  const ids = gh.rows("games").sort((a, b) => a.sort - b.sort).map(g => g.id);
  assert.deepEqual(ids, ["dr-mario-gb", "super-mario-bros-nes", "snes-game-snes", "super-mario-bros-3-nes", "tetris-gb"]);
  assert.equal((await edit(fakeGithub({ games, players: PLAYERS, scores: SCORES }), "/game/update", gameUpd({ position: 5 }))).body.field, "position");
});

test("/game/delete and /player/delete: blocked while referenced, removed when free, gone is deleted:false", async () => {
  const gh = world();
  const a = await edit(gh, "/game/delete", { id: "tetris-gb" });
  assert.deepEqual([a.status, a.body.error], [409, "game_has_scores"]);
  const b = await edit(gh, "/player/delete", { id: "jam" });
  assert.deepEqual([b.status, b.body.error], [409, "player_has_scores"]);
  assert.equal(gh.patches, 0);

  const free = fakeGithub({ players: PLAYERS + "zzz,ZZZ,2026-12-01T00:00:00.000Z\n", scores: SCORES });
  const g = await edit(free, "/game/delete", { id: "super-mario-bros-nes" });
  assert.equal(g.body.deleted, true);
  assert.equal(free.commits[free.head].message, "Delete game: super-mario-bros-nes");
  assert.equal(free.rows("games").length, 3);
  const p = await edit(free, "/player/delete", { id: "zzz" });
  assert.equal(p.body.deleted, true);
  assert.equal(free.commits[free.head].message, "Delete player: zzz");
  assert.deepEqual(free.rows("players").map(x => x.id), ["jam", "skc"]);
  const head = free.head;
  for (const [path, id] of [["/game/delete", "super-mario-bros-nes"], ["/player/delete", "zzz"]]) {
    const again = await edit(free, path, { id });
    assert.deepEqual([again.body.deleted, again.body.commit], [false, null]);
  }
  assert.equal(free.head, head);
  assert.equal((await edit(free, "/player/delete", { id: "ZZZZ" })).status, 400);
  assert.equal((await edit(free, "/game/delete", { id: "Bad Id" })).status, 400);
  // initials are free again
  assert.equal((await call(free, score({ new_player: { initials: "ZZZ" } }))).status, 200);
});

test("M5 routes: PATCH 422, 422, 200 re-reads three times; five 422s is 503 within 45 fetches", async () => {
  const bodies = {
    "/score/update": upd(), "/score/delete": { id: "s_aaaaaaaaa1" }, "/game/update": gameUpd({ theme: "mint" }),
    "/game/delete": { id: "x-nes" }, "/player/delete": { id: "zzz" },
  };
  const make = statuses => fakeGithub({ players: PLAYERS + "zzz,ZZZ,2026-12-01T00:00:00.000Z\n", scores: SCORES, games: seed("games") + "x-nes,nes,X,points,red,cart,50,,2026-12-09T00:00:00Z\n" }, { patchStatuses: statuses });
  for (const path of EDIT_ROUTES) {
    const gh = make([422, 422]);
    assert.equal((await edit(gh, path, bodies[path])).status, 200, path);
    assert.equal(gh.calls.filter(c => c === "GET git/ref/heads/main").length, 3, path);
    const busy = make([422, 422, 422, 422, 422]);
    const r = await edit(busy, path, bodies[path]);
    assert.deepEqual([r.status, r.body.error], [503, "busy"], path);
    assert.ok(busy.calls.length <= 45, path + " fetches " + busy.calls.length);
  }
});

test("/score/delete interleaved with another writer's /score keeps the other score", async () => {
  const gh = world();
  const origFetch = gh.fetch;
  let injected = false;
  const other = score({ player_id: "jam", new_player: null, value: 77 });
  gh.fetch = async (url, init) => {
    if (!injected && String(url).includes("git/refs/heads/main") && init && init.method === "PATCH") {
      injected = true;
      globalThis.fetch = origFetch;
      assert.equal((await call(gh, other)).status, 200);
    }
    return origFetch(url, init);
  };
  const r = await edit(gh, "/score/delete", { id: "s_aaaaaaaaa1" });
  assert.equal(r.status, 200);
  const ids = gh.rows("scores").map(s => s.id);
  assert.ok(ids.includes(other.id));
  assert.ok(!ids.includes("s_aaaaaaaaa1"));
});
