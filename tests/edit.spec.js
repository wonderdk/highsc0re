// M5 acceptance 1-15 and 18-19: admin gate and placement, edit/delete a score, edit/delete a game,
// delete a player. api.github.com and the Worker are mocked with page.route.
const { test, expect } = require("@playwright/test");
const fs = require("fs");
const path = require("path");
const { mockWorker, stubFonts, newState, trackConsole, mockGithub, read, parseCsv, WORKER_ORIGIN } = require("./helpers");

test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });
test.beforeEach(async ({ page }) => { await stubFonts(page); });

const html = fs.readFileSync(path.join(__dirname, "..", "index.html"), "utf8");
const KEY = html.match(/const WRITE_KEY = "([^"]*)"/)[1];
const PW = "secret";
const TOKEN = "1893456000.abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQ";
const CORS = { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "POST, OPTIONS" };
const ROUTES = ["/admin/check", "/score/update", "/score/delete", "/game/update", "/game/delete", "/player/delete"];
const settle = (page) => page.waitForTimeout(300);
const modal = (page) => page.locator("#modal .sheet");

/** Mock the admin Worker routes. e.posts[path] lists the bodies; e.queue[path] holds scripted replies. */
function defaultReply(path, body, e) {
  if (path === "/score/update") {
    const old = parseCsv(read("scores")).find((r) => r.id === body.id);
    return { status: 200, json: { ok: true, unchanged: false, score: { ...old, player_id: body.player_id, value: String(body.value), display: String(body.value), played_at: body.played_at, note: body.note }, commit: "c0ffee" } };
  }
  if (path === "/score/delete") return { status: 200, json: { ok: true, deleted: true, commit: "c0ffee" } };
  if (path === "/game/update") {
    let games = e.games.map((g) => ({ ...g }));
    const g = games.find((x) => x.id === body.id);
    Object.assign(g, { title: body.title, theme: body.theme, icon: body.icon });
    if (body.position) {
      games = games.filter((x) => x !== g);
      games.splice(body.position - 1, 0, g);
      games.forEach((x, i) => { x.sort = String((i + 1) * 10); });
    }
    return { status: 200, json: { ok: true, unchanged: false, game: games.find((x) => x.id === body.id), games, commit: "c0ffee" } };
  }
  return { status: 200, json: { ok: true, deleted: true, commit: "c0ffee" } };
}
async function mockEdit(page, e) {
  e.posts = {}; e.queue = {}; e.checks = []; e.offline = false;
  e.games = parseCsv(read("games"));
  await page.route(WORKER_ORIGIN + "/**", async (route) => {
    const req = route.request();
    const p = new URL(req.url()).pathname;
    if (req.method() === "OPTIONS") return route.fulfill({ status: 204, headers: CORS });
    if (!ROUTES.includes(p)) return route.fulfill({ status: 404, headers: CORS, body: "{}" });
    if (e.offline && p !== "/admin/check") return route.abort("internetdisconnected");
    const raw = req.postData() || "null", body = JSON.parse(raw);
    let next;
    if (p === "/admin/check") {
      const pw = req.headers()["x-highscore-admin"];
      e.checks.push(pw);
      next = pw === PW ? { status: 200, json: { ok: true, token: TOKEN } } : { status: 403, json: { ok: false, error: "forbidden" } };
    } else {
      (e.posts[p] = e.posts[p] || []).push({ headers: req.headers(), body, raw });
      next = (e.queue[p] || []).shift();
      if (typeof next === "function") next = next(body);
      if (!next) next = defaultReply(p, body, e);
    }
    return route.fulfill({ status: next.status, headers: { ...CORS, "content-type": "application/json" }, body: JSON.stringify(next.json) });
  });
}
const count = (e, p) => (e.posts[p] || []).length;

async function boot(page, { admin = true, hash = "#/boards", mutate, wait = ".top" } = {}) {
  if (admin) await page.addInitScript((tk) => { if (!sessionStorage.getItem("__adm")) { sessionStorage.setItem("__adm", "1"); sessionStorage.setItem("hs_admin", tk); } }, TOKEN);
  const s = newState();
  if (mutate) mutate(s);
  await mockGithub(page, s);
  await mockWorker(page, { queue: [] });
  const e = {};
  await mockEdit(page, e);
  const errors = trackConsole(page);
  await page.goto("./" + hash);
  await page.locator(wait).first().waitFor();
  await settle(page);
  return { s, e, errors };
}
const runRow = (page, title, value) => page.locator(".runrow").filter({ hasText: title }).filter({ hasText: String(value) });
const openScore = async (page, title, value) => {
  await runRow(page, title, value).locator(".edit").click();
  await expect(modal(page)).toBeVisible();
};
const toast = (page) => page.locator("#toast");
const boardValues = (page) => page.locator(".scroll .tr").evaluateAll((trs) => trs.map((tr) => tr.children[1].innerText.trim()));
const pending = (page) => page.evaluate(() => JSON.parse(localStorage.getItem("hs_pending") || "[]"));

/* ------------------------------------------------------------------ 1-3 gate and placement */
test.describe("gate and placement", () => {
  test("1 outside admin mode there is no EDIT and no DELETE PLAYER; the export buttons are on ALL", async ({ page }) => {
    const { errors } = await boot(page, { admin: false, hash: "#/boards", mutate: (s) => { s.texts.players += "zed,ZED,2026-12-01T00:00:00Z\n"; } });
    for (const hash of ["#/", "#/boards", "#/player/jam", "#/player/zed"]) {
      await page.evaluate((h) => { location.hash = h; }, hash);
      await settle(page);
      await expect(page.locator(".edit")).toHaveCount(0);
      await expect(page.getByText("DELETE PLAYER")).toHaveCount(0);
    }
    await page.evaluate(() => { location.hash = "#/boards"; });
    await expect(page.locator("[data-act=exportJson]")).toBeVisible();
    await expect(page.locator("[data-act=exportCsv]")).toBeVisible();
    expect(errors).toEqual([]);
  });

  test("2 admin: EDIT is a sibling of the run link on ALL RUNS (>=44px), none on BEST PER GAME or the front bezel; one per game on ALL", async ({ page }) => {
    await boot(page, { hash: "#/player/jam" });
    const runs = page.locator(".runrow");
    const jamRuns = parseCsv(read("scores")).filter((r) => r.player_id === "jam").length;
    expect(await runs.count()).toBe(jamRuns);
    await expect(page.locator(".edit")).toHaveCount(jamRuns);
    const info = await page.locator(".edit").evaluateAll((els) => els.map((b) => {
      const r = b.getBoundingClientRect();
      return { w: r.width, h: r.height, inAnchor: !!b.closest("a"), siblingLink: !!b.parentElement.querySelector(":scope > a.run") };
    }));
    for (const i of info) { expect(i.inAnchor).toBe(false); expect(i.siblingLink).toBe(true); expect(i.w).toBeGreaterThanOrEqual(44); expect(i.h).toBeGreaterThanOrEqual(44); }
    expect(await page.locator(".best .edit, .bestrow .edit").count()).toBe(0);
    await page.evaluate(() => { location.hash = "#/boards"; }); await settle(page);
    await expect(page.locator(".grow .edit")).toHaveCount(4);
    await page.evaluate(() => { location.hash = "#/boards/tetris-gb"; }); await settle(page);
    await expect(page.locator(".bezel .edit, .bezel [data-act=editScore]")).toHaveCount(0);
    await expect(page.locator(".edit")).toHaveCount(0);
  });

  test("3 logging in through ADMIN shows EDIT without a reload; LOG OUT removes it", async ({ page }) => {
    const { e } = await boot(page, { admin: false });
    await expect(page.locator(".edit")).toHaveCount(0);
    await page.locator("[data-act=adminOpen]").click();
    await page.locator("#admin-pw").fill(PW);
    await page.locator("[data-act=adminOk]").click();
    await expect(page.locator(".grow .edit")).toHaveCount(4);
    expect(e.checks).toEqual([PW]);
    await page.locator("[data-act=adminOpen]").click();
    await expect(page.locator(".edit")).toHaveCount(0);
  });
});

/* ------------------------------------------------------------------ 4-9 edit a score */
test.describe("edit a score", () => {
  test("4 EDIT opens the sheet pre-filled with the player selected and no +NEW", async ({ page }) => {
    await boot(page, { hash: "#/player/jam" });
    await openScore(page, "Tetris", 180000);
    await expect(modal(page)).toContainText("EDIT SCORE · TETRIS");
    await expect(modal(page).locator(".chip.on")).toHaveText("JAM");
    await expect(modal(page).locator(".chip", { hasText: /\+NEW/ })).toHaveCount(0);
    await expect(modal(page).locator(".chip")).toHaveCount(4);
    await expect(page.locator("#es-score")).toHaveValue("180000");
    await expect(page.locator("#es-date")).toHaveValue("2026-11-02");
    await expect(page.locator("#es-note")).toHaveValue("");
  });

  test("5 SAVE sends exactly one /score/update with the admin token; SAVE unchanged sends nothing", async ({ page }) => {
    const { e } = await boot(page, { hash: "#/player/jam" });
    await openScore(page, "Tetris", 180000);
    await modal(page).locator("#es-save").click();
    await expect(modal(page)).toHaveCount(0);
    expect(count(e, "/score/update")).toBe(0);
    await openScore(page, "Tetris", 180000);
    await page.locator("#es-score").fill("300000");
    await modal(page).locator("#es-save").click();
    await expect(modal(page)).toHaveCount(0);
    expect(count(e, "/score/update")).toBe(1);
    const post = e.posts["/score/update"][0];
    expect(post.body).toEqual({ id: "s_tet0000002", player_id: "jam", value: 300000, played_at: "2026-11-02", note: "" });
    expect(post.headers["x-highscore-admin"]).toBe(TOKEN);
    expect(post.headers["x-highscore-key"]).toBe(KEY);
  });

  test("6 after a 200 the board, player page and toast show it, no NEW HIGH SCORE, and the overlay survives an old refetch", async ({ page }) => {
    const { s } = await boot(page, { hash: "#/player/jam" });
    await openScore(page, "Tetris", 180000);
    await page.locator("#es-score").fill("300000");
    await modal(page).locator("#es-save").click();
    await expect(toast(page)).toContainText("UPDATED");
    await expect(toast(page)).toContainText("1ST");
    await expect(page.locator("#celebrate")).toHaveCount(0);
    await expect(runRow(page, "Tetris", 300000)).toHaveCount(1);
    await expect(runRow(page, "Tetris", 180000)).toHaveCount(0);
    await page.evaluate(() => { location.hash = "#/boards/tetris-gb"; }); await settle(page);
    expect((await boardValues(page))[0]).toContain("300000");
    // an old CSV does not undo it
    await page.evaluate(() => refresh()); await settle(page);
    expect((await boardValues(page))[0]).toContain("300000");
    expect((await pending(page)).filter((p) => p.op === "update")).toHaveLength(1);
    // a CSV with the edited row clears the entry
    s.texts.scores = s.texts.scores.replace("s_tet0000002,tetris-gb,jam,180000,180000", "s_tet0000002,tetris-gb,jam,300000,300000");
    s.shas.scores = "sha-s2";
    await page.evaluate(() => refresh()); await settle(page);
    expect(await pending(page)).toEqual([]);
    expect((await boardValues(page))[0]).toContain("300000");
  });

  test("7 changing the player moves the run to the other player's page", async ({ page }) => {
    const { e } = await boot(page, { hash: "#/player/jam" });
    await openScore(page, "Tetris", 180000);
    await modal(page).locator(".chip", { hasText: "SKC" }).click();
    await modal(page).locator("#es-save").click();
    await expect(modal(page)).toHaveCount(0);
    expect(e.posts["/score/update"][0].body.player_id).toBe("skc");
    await expect(runRow(page, "Tetris", 180000)).toHaveCount(0);
    await page.evaluate(() => { location.hash = "#/player/skc"; }); await settle(page);
    await expect(runRow(page, "Tetris", 180000)).toHaveCount(1);
  });

  test("8 503 and offline keep the sheet and retry byte-identically; 400 marks the field; 404 says RUN IS GONE", async ({ page }) => {
    const { e } = await boot(page, { hash: "#/player/jam" });
    await openScore(page, "Tetris", 180000);
    await page.locator("#es-score").fill("300001");
    e.queue["/score/update"] = [{ status: 503, json: { ok: false, error: "busy" } }];
    await modal(page).locator("#es-save").click();
    await expect(modal(page).locator("#es-save")).toHaveText("BUSY - TAP TO RETRY");
    await expect(page.locator("#es-score")).toHaveValue("300001");
    e.offline = true;
    await modal(page).locator("#es-save").click();
    await expect(modal(page).locator("#es-save")).toHaveText("NO CONNECTION - TAP TO RETRY");
    e.offline = false;
    await modal(page).locator("#es-save").click();
    await expect(modal(page)).toHaveCount(0);
    const raws = e.posts["/score/update"].map((p) => p.raw);
    expect(raws.length).toBe(2);
    expect(raws[1]).toBe(raws[0]);

    await openScore(page, "Tetris", 300001);
    await page.locator("#es-date").fill("2026-11-03");
    e.queue["/score/update"] = [{ status: 400, json: { ok: false, error: "invalid_field", field: "played_at" } }];
    await modal(page).locator("#es-save").click();
    await expect(page.locator("#es-date")).toHaveClass(/\bbad\b/);
    await expect(modal(page).locator("[role=alert]")).toHaveText("CHECK THE DATE");
    e.queue["/score/update"] = [{ status: 404, json: { ok: false, error: "not_found", field: "id" } }];
    await modal(page).locator("#es-save").click();
    await expect(modal(page)).toHaveCount(0);
    await expect(toast(page)).toHaveText("RUN IS GONE");
  });

  test("9 403 clears hs_admin, asks for the password and reopens the sheet with the typed value", async ({ page }) => {
    const { e } = await boot(page, { hash: "#/player/jam" });
    await openScore(page, "Tetris", 180000);
    await page.locator("#es-score").fill("222222");
    e.queue["/score/update"] = [{ status: 403, json: { ok: false, error: "forbidden" } }];
    await modal(page).locator("#es-save").click();
    await expect(page.locator("#admin-pw")).toBeVisible();
    expect(await page.evaluate(() => sessionStorage.getItem("hs_admin"))).toBeNull();
    await page.locator("#admin-pw").fill(PW);
    await page.locator("[data-act=adminOk]").click();
    await expect(page.locator("#es-score")).toHaveValue("222222");
    expect(await page.evaluate(() => sessionStorage.getItem("hs_admin"))).toBe(TOKEN);
  });
});

/* ------------------------------------------------------------------ 10-11 delete a score */
test.describe("delete a score", () => {
  test("10 DELETE asks first and sends nothing; NO returns to the form with values intact", async ({ page }) => {
    const { e } = await boot(page, { hash: "#/player/jam" });
    await openScore(page, "Tetris", 180000);
    await page.locator("#es-score").fill("181000");
    await modal(page).locator("[data-act=esAsk]").click();
    await expect(modal(page)).toContainText("DELETE THIS RUN?");
    await expect(modal(page)).toContainText("180000 · JAM · TETRIS");
    expect(count(e, "/score/delete")).toBe(0);
    await modal(page).locator("[data-act=esNo]").click();
    await expect(page.locator("#es-score")).toHaveValue("181000");
    expect(count(e, "/score/delete")).toBe(0);
  });

  for (const deleted of [true, false]) {
    test(`11 YES, DELETE sends one /score/delete and the run stays gone (deleted: ${deleted})`, async ({ page }) => {
      const { e } = await boot(page, { hash: "#/player/jam" });
      if (!deleted) e.queue["/score/delete"] = [{ status: 200, json: { ok: true, deleted: false, commit: null } }];
      await openScore(page, "Tetris", 180000);
      await modal(page).locator("[data-act=esAsk]").click();
      await modal(page).locator("[data-act=esYes]").click();
      await expect(toast(page)).toHaveText("DELETED");
      expect(e.posts["/score/delete"]).toHaveLength(1);
      expect(e.posts["/score/delete"][0].body).toEqual({ id: "s_tet0000002" });
      await expect(runRow(page, "Tetris", 180000)).toHaveCount(0);
      await page.evaluate(() => { location.hash = "#/boards/tetris-gb"; }); await settle(page);
      expect(await boardValues(page)).toEqual(["254300", "150500", "99000", "42000", "12300"].map((v) => expect.stringContaining(v)));
      await page.evaluate(() => refresh()); await settle(page);   // old CSV refetch
      expect(await boardValues(page)).toHaveLength(5);
    });
  }
});

/* ------------------------------------------------------------------ 12-14 games */
const noRunsGame = (s) => { s.texts.games += "kirby-gb,gb,Kirby,points,mint,cart,50,,2026-12-09T00:00:00Z\n"; };
test.describe("edit and delete a game", () => {
  const openGame = async (page, title) => {
    await page.locator(".grow").filter({ hasText: title }).locator(".edit").click();
    await expect(modal(page)).toBeVisible();
  };
  test("12 EDIT on Dr. Mario shows title, pink swatch and pill icon; 8 icon buttons (7 on a cart game)", async ({ page }) => {
    await boot(page, { mutate: noRunsGame });
    await openGame(page, "Dr. Mario");
    await expect(modal(page)).toContainText("EDIT GAME");
    await expect(page.locator("#eg-title")).toHaveValue("Dr. Mario");
    await expect(modal(page).locator(".sw")).toHaveCount(8);
    await expect(modal(page).locator(".sw.on")).toHaveAttribute("aria-label", /PINK/i);
    await expect(modal(page).locator(".icb")).toHaveCount(8);
    await expect(modal(page).locator(".icb.on use")).toHaveAttribute("href", "#i-pill");
    await modal(page).locator("[data-act=mCancel]").last().click();
    await openGame(page, "Kirby");
    await expect(modal(page).locator(".icb")).toHaveCount(7);
  });

  test("13 order arrows are local until SAVE; SAVE sends theme and position; strip and colour update", async ({ page }) => {
    const { e } = await boot(page);
    await openGame(page, "Dr. Mario");
    await expect(page.locator("#eg-pos")).toHaveText("4 / 4");
    await expect(modal(page).locator("[data-act=egLater]")).toBeDisabled();
    await modal(page).locator("[data-act=egTheme]").nth(7).click();   // mint is the 8th key
    await modal(page).locator("[data-act=egEarlier]").click();
    await expect(page.locator("#eg-pos")).toHaveText("3 / 4");
    expect(count(e, "/game/update")).toBe(0);
    await modal(page).locator("#eg-save").click();
    await expect(toast(page)).toHaveText("UPDATED");
    expect(e.posts["/game/update"]).toHaveLength(1);
    expect(e.posts["/game/update"][0].body).toEqual({ id: "dr-mario-gb", title: "Dr. Mario", theme: "mint", icon: "pill", position: 3 });
    await page.evaluate(() => { location.hash = "#/boards/dr-mario-gb"; }); await settle(page);
    expect(await page.locator(".tab .lbl").evaluateAll((els) => els.map((x) => x.textContent.trim()))).toEqual(
      ["Super Mario Bros.", "Super Mario Bros. 3", "Dr. Mario", "Tetris"].map((x) => expect.stringMatching(new RegExp(x.replace(/\./g, "\\."), "i"))));
    expect(await page.evaluate(() => getComputedStyle(document.querySelector(".bezel")).getPropertyValue("--game").trim())).toBe("#5fffd0");
  });

  test("14 DELETE is blocked while runs exist; on an empty game it asks, sends /game/delete and the game is gone", async ({ page }) => {
    const { e } = await boot(page, { mutate: noRunsGame });
    await openGame(page, "Tetris");
    await expect(modal(page).locator("[data-act=egAsk]")).toBeDisabled();
    await expect(modal(page)).toContainText("HAS 6 RUNS - DELETE THEM FIRST");
    await modal(page).locator("[data-act=mCancel]").last().click();
    await openGame(page, "Kirby");
    await expect(modal(page)).not.toContainText("HAS");
    await modal(page).locator("[data-act=egAsk]").click();
    await expect(modal(page)).toContainText("DELETE THIS GAME?");
    await expect(modal(page)).toContainText("KIRBY");
    expect(count(e, "/game/delete")).toBe(0);
    await modal(page).locator("[data-act=egYes]").click();
    await expect(toast(page)).toHaveText("DELETED");
    expect(e.posts["/game/delete"]).toHaveLength(1);
    expect(e.posts["/game/delete"][0].body).toEqual({ id: "kirby-gb" });
    await expect(page.locator(".grow")).toHaveCount(4);
    await expect(page.locator(".grow", { hasText: "Kirby" })).toHaveCount(0);
  });
});

/* ------------------------------------------------------------------ 15 players */
test.describe("delete a player", () => {
  const withZed = (s) => { s.texts.players += "zed,ZED,2026-12-01T00:00:00Z\n"; };
  test("15 DELETE PLAYER shows only without runs; confirming sends /player/delete and lands on ALL; 409 shows DELETE THE RUNS FIRST", async ({ page }) => {
    const { e } = await boot(page, { hash: "#/player/jam", mutate: withZed });
    await expect(page.locator("[data-act=playerDel]")).toHaveCount(0);
    await page.evaluate(() => { location.hash = "#/player/zed"; }); await settle(page);
    await page.locator("[data-act=playerDel]").click();
    await expect(modal(page)).toContainText("DELETE ZED?");
    e.queue["/player/delete"] = [{ status: 409, json: { ok: false, error: "player_has_scores", field: "id" } }];
    await modal(page).locator("[data-act=pdYes]").click();
    await expect(modal(page).locator("[role=alert]")).toHaveText("DELETE THE RUNS FIRST");
    await modal(page).locator("[data-act=pdYes]").click();
    await expect.poll(() => page.evaluate(() => location.hash)).toBe("#/boards");
    expect(e.posts["/player/delete"]).toHaveLength(2);
    expect(e.posts["/player/delete"][1].body).toEqual({ id: "zed" });
    await expect(toast(page)).toHaveText("DELETED");
    await expect(page.locator(".chips .chip", { hasText: "ZED" })).toHaveCount(0);
  });
});

/* ------------------------------------------------------------------ 18-19 look and strings */
test.describe("look", () => {
  const SHEETS = {
    score: async (page) => { await page.evaluate(() => { location.hash = "#/player/jam"; }); await settle(page); await openScore(page, "Tetris", 180000); },
    scoreConfirm: async (page) => { await SHEETS.score(page); await modal(page).locator("[data-act=esAsk]").click(); },
    game: async (page) => { await page.locator(".grow .edit").nth(3).click(); await expect(modal(page)).toBeVisible(); },
    gameConfirm: async (page) => { await page.locator(".grow .edit").nth(4).click(); await modal(page).locator("[data-act=egAsk]").click(); },
  };
  for (const name of Object.keys(SHEETS)) {
    test(`18 ${name}: no horizontal scroll, targets >=44px, radius 10px, no animation under reduced motion`, async ({ page }) => {
      await page.emulateMedia({ reducedMotion: "reduce" });
      await boot(page, { mutate: noRunsGame });
      await SHEETS[name](page);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      const bad = await page.evaluate(() => {
        const out = [];
        document.querySelectorAll("#modal button, #modal input").forEach((b) => {
          const r = b.getBoundingClientRect();
          if (r.height < 43.5 || (b.tagName === "BUTTON" && r.width < 43.5)) out.push(b.outerHTML.slice(0, 60) + " " + r.width + "x" + r.height);
        });
        return out;
      });
      expect(bad).toEqual([]);
      const radii = await page.evaluate(() => [...document.querySelectorAll("#modal button, #modal input")]
        .filter((b) => parseFloat(getComputedStyle(b).borderTopWidth) > 0 && !b.classList.contains("arr"))
        .map((b) => getComputedStyle(b).borderTopLeftRadius));
      for (const r of radii) expect(r).toBe("10px");
      const sheet = await page.evaluate(() => { const s = getComputedStyle(document.querySelector("#modal .sheet")); return [s.borderTopLeftRadius, s.borderBottomLeftRadius]; });
      expect(sheet).toEqual(["10px", "0px"]);
      const anim = await page.evaluate(() => [...document.querySelectorAll("#modal *")].filter((x) => { const c = getComputedStyle(x); return c.animationName !== "none" && parseFloat(c.animationDuration) > 0; }).length);
      expect(anim).toBe(0);
    });
  }
});

/* ------------------------------------------------------------------ review fixes: pending, stale shared state, vanished rows */
test.describe("review fixes (H1, H2, M1, M2)", () => {
  test("H1 two edits of one run: one pending entry, cleared once the CSV shows the last one", async ({ page }) => {
    await boot(page, { hash: "#/player/jam" });
    const r = await page.evaluate(() => {
      const row = { ...DB.scores.find(s => s.value === 180000) };
      addPending("scores", { ...row, value: "300000" }, "update");
      addPending("scores", { ...row, value: "310000" }, "update");
      const entries = loadPending().filter(p => p.file === "scores").length;
      const fetched = [{ ...row, value: "310000" }];
      const shown = overlayRows("scores", fetched).map(x => x.value);
      return { entries, shown, left: loadPending().length };
    });
    expect(r).toEqual({ entries: 1, shown: ["310000"], left: 0 });
  });
  test("H1 an update over a pending add stays an add; a delete over an add hides the row", async ({ page }) => {
    await boot(page);
    const r = await page.evaluate(() => {
      const row = normRow("scores", { id: "s_zzzzzzzzzz", game_id: "tetris-gb", player_id: "jam", value: "5", display: "5", played_at: "2026-12-01" });
      addPending("scores", row, "add");
      addPending("scores", { ...row, value: "6" }, "update");
      const p = loadPending().filter(x => x.row.id === row.id);
      const shown = overlayRows("scores", []).map(x => x.value);
      addPending("scores", { id: row.id }, "delete");
      return { ops: p.map(x => x.op), shown, after: overlayRows("scores", []).length };
    });
    expect(r).toEqual({ ops: ["add"], shown: ["6"], after: 0 });
  });
  test("H1 moving a game twice: the second order wins", async ({ page }) => {
    await boot(page);
    const r = await page.evaluate(() => {
      const g = { ...DB.games[0] };
      addPending("games", { ...g, sort: "10" }, "update");
      addPending("games", { ...g, sort: "90" }, "update");
      const fetched = [{ ...g, sort: "40" }];
      return { sort: overlayRows("games", fetched)[0].sort, n: loadPending().length };
    });
    expect(r).toEqual({ sort: "90", n: 1 });
  });
  test("H2 delete a player then create the same initials: the chip shows; same for a game", async ({ page }) => {
    await boot(page);
    const r = await page.evaluate(() => {
      const pl = { id: "sck", name: "SCK", created_at: "2026-12-01T00:00:00Z" };
      addPending("players", { id: "sck" }, "delete");
      addPending("players", pl, "add");
      const players2 = overlayRows("players", []).map(x => x.id);     // fetched without it
      const players = overlayRows("players", [pl]).map(x => x.id);   // stale CSV still has the old SCK (this read consumes the entries)
      const g = { ...DB.games[0] };
      addPending("games", { id: g.id }, "delete");
      addPending("games", g, "add");
      return { players, players2, game: overlayRows("games", []).map(x => x.id).includes(g.id) };
    });
    expect(r).toEqual({ players: ["sck"], players2: ["sck"], game: true });
  });
  test("M1 a late delete reply affects only the run it was sent for", async ({ page }) => {
    await boot(page, { hash: "#/boards" });
    const r = await page.evaluate(async () => {
      const [x, y] = [DB.scores[0].id, DB.scores[1].id];
      let answer;
      window.fetch = () => new Promise(res => { answer = () => res(new Response(JSON.stringify({ ok: true, deleted: true }), { status: 200 })); });
      openEditScore(x); ES.confirm = true; confirmShownAt = 0;
      deleteScore();
      closeModal(); openEditScore(y);
      ES.busy = false;                                        // the second sheet is a fresh one
      answer();
      await new Promise(res => setTimeout(res, 50));
      return { x, y, pend: loadPending().filter(p => p.op === "delete").map(p => p.row.id) };
    });
    expect(r.pend).toEqual([r.x]);
  });
  test("M2 a game or run that vanishes under an open sheet closes it with a toast, no error", async ({ page }) => {
    const { errors } = await boot(page);
    const crashes = [];
    page.on("pageerror", (e) => crashes.push(String(e)));
    await page.evaluate(() => { openEditGame(DB.games[0].id); });
    await expect(modal(page)).toBeVisible();
    await page.evaluate(() => { addPending("games", { id: EG.id }, "delete"); rebuildDb(); renderModal(); });
    await expect(modal(page)).toHaveCount(0);
    await expect(toast(page)).toHaveText(/GONE|REMOVED|ALREADY/i);
    expect(await page.evaluate(() => app.inert)).toBe(false);
    await page.evaluate(() => { openEditScore(DB.scores[0].id); });
    await expect(modal(page)).toBeVisible();
    await page.evaluate(() => { addPending("scores", { id: ES.id }, "delete"); rebuildDb(); renderModal(); });
    await expect(modal(page)).toHaveCount(0);
    expect(crashes).toEqual([]);
  });
});
