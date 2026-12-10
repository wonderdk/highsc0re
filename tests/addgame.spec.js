// M4 acceptance 11-19: catalog search, the admin gate, the add-game modal, icons and layout.
// api.github.com and the Worker are mocked with page.route; the real catalog JSON is served
// by the static server, because loading it lazily from a relative URL is part of what we test.
const { test, expect } = require("@playwright/test");
const fs = require("fs");
const path = require("path");
const { mockWorker, seedLocalStorage, stubFonts, newState, trackConsole, read, WORKER_ORIGIN, bootFront, current } = require("./helpers");

test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });
test.beforeEach(async ({ page }) => { await stubFonts(page); });

const catalog = (id) => JSON.parse(fs.readFileSync(path.join(__dirname, "..", "data", "catalog", id + ".json"), "utf8"));
const html = fs.readFileSync(path.join(__dirname, "..", "index.html"), "utf8");
const KEY = html.match(/const WRITE_KEY = "([^"]*)"/)[1];
const PW = "secret";
const TOKEN = "1893456000.abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQ";   // what /admin/check returns; the page keeps only this
const ICON_KEYS = ["brick", "three", "lblock", "pill", "cart", "ball", "car", "ship", "sword", "gem", "flag"];
const settle = (page) => page.waitForTimeout(400);
const fireVisibility = (page) => page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
const EVIL_IMG = "<img src=x onerror=window.__xss=1>";

const slugOf = (t) => t.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40);
const CORS = { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "POST, OPTIONS" };

/** Mock /admin/check (password "secret") and /game. a = { checks, games, checkQueue, gameQueue } */
async function mockAdmin(page, a = {}) {
  a.checks = []; a.games = []; a.checkQueue = a.checkQueue || []; a.gameQueue = a.gameQueue || []; a.nextSort = a.nextSort || 50;
  await page.route(WORKER_ORIGIN + "/admin/check", async (route) => {
    const req = route.request();
    if (req.method() === "OPTIONS") return route.fulfill({ status: 204, headers: CORS });
    const pw = req.headers()["x-highscore-admin"];
    a.checks.push({ headers: req.headers(), pw });
    let next = a.checkQueue.shift();
    if (next && next.abort) return route.abort("failed");
    if (!next) next = pw === PW ? { status: 200, json: { ok: true, token: TOKEN } } : { status: 403, json: { ok: false, error: "forbidden", message: "Wrong password" } };
    return route.fulfill({ status: next.status, headers: { ...CORS, "content-type": "application/json" }, body: JSON.stringify(next.json) });
  });
  await page.route(WORKER_ORIGIN + "/game", async (route) => {
    const req = route.request();
    if (req.method() === "OPTIONS") return route.fulfill({ status: 204, headers: CORS });
    const body = JSON.parse(req.postData() || "null");
    a.games.push({ headers: req.headers(), body, url: req.url() });
    let next = a.gameQueue.shift();
    if (typeof next === "function") next = next(body);
    if (next && next.abort) return route.abort("failed");
    if (!next) {
      const game = { id: `${slugOf(body.title)}-${body.platform_id}`, platform_id: body.platform_id, title: body.title, score_type: "points", theme: body.theme, icon: body.icon, sort: String(a.nextSort), notes: body.notes || "", created_at: new Date().toISOString() };
      a.nextSort += 10;
      next = { status: 200, json: { ok: true, game, commit: "c0ffee" } };
    }
    return route.fulfill({ status: next.status, headers: { ...CORS, "content-type": "application/json" }, body: JSON.stringify(next.json) });
  });
  return a;
}
async function seedAdmin(page) {
  await page.addInitScript((pw) => { if (!sessionStorage.getItem("__adm")) { sessionStorage.setItem("__adm", "1"); sessionStorage.setItem("hs_admin", pw); } }, TOKEN);
}
async function boot(page, { admin = false, hash = "#/boards/super-mario-bros-nes", state, wait = ".bezel", clock = false } = {}) {
  if (admin) await seedAdmin(page);
  const ctx = await bootFront(page, { hash, state, wait, clock });
  const a = await mockAdmin(page, {});
  return { ...ctx, a };
}
const modal = (page) => page.locator("#modal .sheet");
async function openGame(page) {
  await page.locator(".addtab").click();
  await expect(modal(page)).toBeVisible();
  await expect(page.locator("#gm-q")).toBeVisible();
}
const search = async (page, q) => { await page.locator("#gm-q").fill(q); await settle(page); };
const results = (page) => page.locator(".gm-res");
const titlesInTabs = (page) => page.locator(".tab .lbl").evaluateAll((els) => els.map((e) => e.textContent.trim()));

/* ------------------------------------------------------------------ 11 search */
test.describe("11 catalogSearch (real catalogs, called through page.evaluate)", () => {
  test.beforeEach(async ({ page }) => { await bootFront(page, { hash: "#/" }); });
  const run = (page, pid, q, existing = []) => page.evaluate(async ([pid, q, existing]) => {
    const d = await (await fetch(`data/catalog/${pid}.json`)).json();
    return catalogSearch(d.games, q, existing).map((r) => ({ t: r.t, exists: r.exists }));
  }, [pid, q, existing]);
  const titles = async (page, pid, q, ex) => (await run(page, pid, q, ex)).map((r) => r.t);

  test("super mario 3 and smb3 give Super Mario Bros. 3 first", async ({ page }) => {
    expect((await titles(page, "nes", "super mario 3"))[0]).toBe("Super Mario Bros. 3");
    expect((await titles(page, "nes", "smb3"))[0]).toBe("Super Mario Bros. 3");
  });
  test("dr mario, DR. MARIO and Dr Mario all give Dr. Mario first (GB and NES)", async ({ page }) => {
    for (const pid of ["gb", "nes"]) for (const q of ["dr mario", "DR. MARIO", "Dr Mario", "  dr   mario  "]) expect((await titles(page, pid, q))[0], pid + " " + q).toBe("Dr. Mario");
  });
  test("pokemon and pokémon give the same results on GB, including Pokémon Red Version", async ({ page }) => {
    const a = await titles(page, "gb", "pokemon"), b = await titles(page, "gb", "pokémon");
    expect(a).toEqual(b);
    expect(a).toContain("Pokémon Red Version");
    expect((await titles(page, "gb", "POKEMON RED"))[0]).toBe("Pokémon Red Version");
  });
  test("the legend of zelda and legend zelda match the same entries (GB and NES)", async ({ page }) => {
    for (const pid of ["gb", "nes"]) {
      const a = await titles(page, pid, "the legend of zelda"), b = await titles(page, pid, "legend zelda");
      expect(a.length, pid).toBeGreaterThan(0);
      expect([...a].sort()).toEqual([...b].sort());
    }
  });
  test("zzzz gives no results", async ({ page }) => {
    expect(await titles(page, "nes", "zzzz")).toEqual([]);
    expect(await titles(page, "gb", "zzzz")).toEqual([]);
  });
  test("an empty query gives 30 results, alphabetical; no query ever gives more than 30", async ({ page }) => {
    for (const pid of ["gb", "nes"]) {
      const r = await titles(page, pid, "");
      expect(r).toHaveLength(30);
      const keys = await page.evaluate((r) => r.map(normTitle), r);
      expect(keys).toEqual([...keys].sort());
      expect(await titles(page, pid, "   ")).toHaveLength(30);
      for (const q of ["a", "e", "s", "m", "the", "super", "mario", "game", "0", "1", "o", "i", "adventure"]) {
        expect((await titles(page, pid, q)).length, pid + " " + q).toBeLessThanOrEqual(30);
      }
    }
  });
  test("token order does not matter, a leading 'The' and '&' are handled, prefixes match", async ({ page }) => {
    expect(await titles(page, "nes", "mario super")).toContain("Super Mario Bros.");
    expect(await titles(page, "nes", "guardian legend")).toContain("The Guardian Legend");
    expect(await titles(page, "gb", "game and watch")).toContain("Game & Watch Gallery 2");
    expect(await titles(page, "gb", "game & watch")).toContain("Game & Watch Gallery 2");
    expect(await titles(page, "nes", "exc")).toContain("Excitebike");
    expect(await titles(page, "nes", "xcite")).not.toContain("Excitebike"); // prefix of a token, not any substring
  });
  test("ranking: exact, starts-with, same order, shorter, alphabetical (synthetic entries)", async ({ page }) => {
    const out = await page.evaluate(() => {
      const E = (t, aka) => ({ t, aka });
      const entries = [E("Zed Mario Land"), E("Land of Mario"), E("Mario Land Deluxe Edition"), E("Mario Land"), E("Mario"), E("Super Mario", ["mario"]), E("Alpha Mario Land")];
      return {
        exact: catalogSearch(entries, "mario", []).map((r) => r.t),
        two: catalogSearch(entries, "mario land", []).map((r) => r.t),
      };
    });
    // exact title or alias first (Mario, then the alias hit Super Mario), then starts-with by length
    expect(out.exact.slice(0, 2)).toEqual(["Mario", "Super Mario"]);
    expect(out.exact.indexOf("Mario Land")).toBeLessThan(out.exact.indexOf("Alpha Mario Land"));
    expect(out.two[0]).toBe("Mario Land");                                      // exact
    expect(out.two[1]).toBe("Mario Land Deluxe Edition");                       // starts with the query
    expect(out.two.indexOf("Alpha Mario Land")).toBeLessThan(out.two.indexOf("Land of Mario")); // in the same order beats other order
    expect(out.two.slice(-1)[0]).toBe("Land of Mario");
  });
  test("entries equal to an existing game title come back with exists: true (case/space insensitive)", async ({ page }) => {
    const r = await run(page, "gb", "tetris", ["TETRIS ", "Dr. Mario"]);
    expect(r.find((x) => x.t === "Tetris")).toMatchObject({ exists: true });
    expect((await run(page, "gb", "dr mario", ["Dr. Mario"]))[0]).toMatchObject({ t: "Dr. Mario", exists: true });
    expect((await run(page, "gb", "kirby", ["Tetris"])).every((x) => !x.exists)).toBe(true);
  });
});

/* ------------------------------------------------------------------ 12 on the list */
test("12 searching tetris on GB shows Tetris disabled with ON THE LIST; tapping it sends no request", async ({ page }) => {
  const { a, w } = await boot(page, { admin: true, hash: "#/boards/tetris-gb" });
  await openGame(page);
  await expect(page.locator("#modal .chip.on")).toHaveText(/^GB$/);
  await search(page, "tetris");
  const row = results(page).filter({ hasText: /^\s*Tetris/i }).first();
  await expect(row).toBeDisabled();
  await expect(row).toContainText(/on the list/i);
  await row.click({ force: true });
  await settle(page);
  expect(a.games).toHaveLength(0);
  await expect(page.locator(".gm-prev")).toHaveCount(0); // no preview opened
  expect(w.posts).toHaveLength(0);
  // Dr. Mario too, and a not-yet-added game is enabled
  await search(page, "dr mario");
  await expect(results(page).first()).toBeDisabled();
  await search(page, "super mario land");
  await expect(results(page).first()).toBeEnabled();
});

/* ------------------------------------------------------------------ 13 gate */
test.describe("13 admin gate", () => {
  test("+ GAME with no session asks; 403 shows WRONG PASSWORD; 200 opens the modal and stores a token, not the password", async ({ page }) => {
    const { a } = await boot(page, { hash: "#/boards" , wait: ".adminrow" });
    await expect(page.locator(".badge")).toHaveCount(0);
    await page.locator(".adminrow [data-act=addGame]").click();
    await expect(page.locator("#admin-pw")).toBeVisible();
    await expect(page.locator("#admin-pw")).toHaveAttribute("type", "password");
    await page.locator("#admin-pw").fill("nope");
    await page.locator("[data-act=adminOk]").click();
    await expect(page.locator("#modal [role=alert]")).toHaveText(/wrong password/i);
    await expect(page.locator("#admin-pw")).toHaveClass(/\bbad\b/);
    await expect(page.locator("#admin-pw")).toHaveAttribute("aria-invalid", "true");
    expect(await page.evaluate(() => sessionStorage.getItem("hs_admin"))).toBeNull();
    expect(a.checks.at(-1).pw).toBe("nope");
    await page.locator("#admin-pw").fill(PW);
    await page.locator("[data-act=adminOk]").click();
    await expect(page.locator("#gm-q")).toBeVisible(); // the original action continued
    expect(await page.evaluate(() => sessionStorage.getItem("hs_admin"))).toBe(TOKEN);
    expect(a.checks.at(-1).headers["x-highscore-key"]).toBe(KEY);
    expect(a.checks.at(-1).pw).toBe(PW);
    await page.locator("#modal [data-act=mCancel]").last().click();
    await expect(page.locator(".badge")).toHaveText(/admin/i);
    // a second + GAME in the same session does not ask again
    const before = a.checks.length;
    await page.locator(".adminrow [data-act=addGame]").click();
    await expect(page.locator("#gm-q")).toBeVisible();
    await expect(page.locator("#admin-pw")).toHaveCount(0);
    expect(a.checks).toHaveLength(before);
  });

  test("a new browser context asks again", async ({ page, browser }) => {
    await boot(page, { admin: true, hash: "#/boards", wait: ".adminrow" });
    await page.locator(".adminrow [data-act=addGame]").click();
    await expect(page.locator("#gm-q")).toBeVisible();
    const ctx2 = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true });
    const p2 = await ctx2.newPage();
    await stubFonts(p2);
    await bootFront(p2, { hash: "#/boards", wait: ".adminrow" });
    await mockAdmin(p2, {});
    expect(await p2.evaluate(() => sessionStorage.getItem("hs_admin"))).toBeNull();
    await p2.locator(".adminrow [data-act=addGame]").click();
    await expect(p2.locator("#admin-pw")).toBeVisible();
    await ctx2.close();
  });

  test("the + tab is absent without admin and present with it; the badge follows", async ({ page }) => {
    await boot(page, { hash: "#/boards/super-mario-bros-nes" });
    await expect(page.locator(".addtab")).toHaveCount(0);
    await expect(page.locator(".badge")).toHaveCount(0);
    const page2 = page;
    await page2.evaluate((tok) => sessionStorage.setItem("hs_admin", tok), TOKEN);
    await page2.reload();
    await page2.locator(".bezel").waitFor();
    await expect(page.locator(".addtab")).toBeVisible();
    await expect(page.locator(".addtab")).toHaveText("+");
    await expect(page.locator(".badge")).toHaveText(/admin/i);
    const box = await page.locator(".addtab").boundingBox();
    expect(box.width).toBeGreaterThanOrEqual(43.99);
    expect(box.height).toBeGreaterThanOrEqual(43.99);
  });

  test("the + tab opens the modal without a prompt when admin", async ({ page }) => {
    const { a } = await boot(page, { admin: true });
    await openGame(page);
    expect(a.checks).toHaveLength(0);
  });

  test("ALL footer: + GAME and ADMIN are visible to everyone; ADMIN logs in, and logs out when already admin", async ({ page }) => {
    const { a } = await boot(page, { hash: "#/boards", wait: ".adminrow" });
    await expect(page.locator(".adminrow [data-act=addGame]")).toBeVisible();
    await expect(page.locator(".adminrow [data-act=adminOpen]")).toBeVisible();
    await page.locator(".adminrow [data-act=adminOpen]").click();
    await expect(page.locator("#admin-pw")).toBeVisible();
    await page.locator("#admin-pw").fill(PW);
    await page.keyboard.press("Enter"); // Enter submits
    await expect(page.locator("#admin-pw")).toHaveCount(0);
    await expect(page.locator(".badge")).toBeVisible();
    expect(await page.evaluate(() => sessionStorage.getItem("hs_admin"))).toBe(TOKEN);
    expect(a.checks).toHaveLength(1);
    await expect(page.locator("#gm-q")).toHaveCount(0); // plain login does not open the game modal
    await page.locator(".adminrow [data-act=adminOpen]").click(); // already admin: logs out
    await expect(page.locator(".badge")).toHaveCount(0);
    expect(await page.evaluate(() => sessionStorage.getItem("hs_admin"))).toBeNull();
    expect(a.checks).toHaveLength(1);
    await expect(page.locator("#admin-pw")).toHaveCount(0);
  });

  test("an empty password says WRONG PASSWORD without a request; Cancel, Esc and the shade close the prompt and the action does not continue", async ({ page }) => {
    const { a } = await boot(page, { hash: "#/boards", wait: ".adminrow" });
    await page.locator(".adminrow [data-act=addGame]").click();
    await page.locator("[data-act=adminOk]").click();
    await expect(page.locator("#modal [role=alert]")).toHaveText(/wrong password/i);
    expect(a.checks).toHaveLength(0);
    await page.locator("#modal [data-act=mCancel]").last().click();
    await expect(page.locator("#modal .sheet")).toHaveCount(0);
    await page.locator(".adminrow [data-act=addGame]").click();
    await page.keyboard.press("Escape");
    await expect(page.locator("#modal .sheet")).toHaveCount(0);
    await page.locator(".adminrow [data-act=addGame]").click();
    await page.locator("#modal .shade").click({ position: { x: 100, y: 40 } });
    await expect(page.locator("#modal .sheet")).toHaveCount(0);
    expect(await page.evaluate(() => sessionStorage.getItem("hs_admin"))).toBeNull();
    await expect(page.locator("#gm-q")).toHaveCount(0);
  });

  test("a check that fails to reach the Worker shows the offline message; other statuses show CHECK FAILED", async ({ page }) => {
    const { a } = await boot(page, { hash: "#/boards", wait: ".adminrow" });
    a.checkQueue.push({ abort: true }, { status: 502, json: { ok: false, error: "github_error" } });
    await page.locator(".adminrow [data-act=adminOpen]").click();
    await page.locator("#admin-pw").fill(PW);
    await page.locator("[data-act=adminOk]").click();
    await expect(page.locator("#modal [role=alert]")).toContainText(/no connection/i);
    await page.locator("#admin-pw").fill(PW);
    await page.locator("[data-act=adminOk]").click();
    await expect(page.locator("#modal [role=alert]")).toContainText("CHECK FAILED (502)");
    expect(await page.evaluate(() => sessionStorage.getItem("hs_admin"))).toBeNull();
  });
});

/* ------------------------------------------------------------------ token, log out, not set up */
test.describe("admin token", () => {
  test("sessionStorage holds the token and never the password; /game carries the token; no password in any DOM attribute", async ({ page }) => {
    const { a } = await boot(page, { hash: "#/boards", wait: ".adminrow" });
    await page.locator(".adminrow [data-act=addGame]").click();
    await page.locator("#admin-pw").fill("nope");
    await page.locator("[data-act=adminOk]").click();            // a re-render with the typed text still in the field
    await expect(page.locator("#modal [role=alert]")).toHaveText(/wrong password/i);
    await expect(page.locator("#admin-pw")).toHaveValue("nope");   // restored through the DOM property
    const attrs = () => page.evaluate((words) => [...document.querySelectorAll("*")].flatMap((e) => [...e.attributes].map((x) => x.name + "=" + x.value)).filter((v) => words.some((w) => v.includes(w))), ["nope", "secret"]);
    expect(await attrs()).toEqual([]);
    await page.locator("#admin-pw").fill(PW);
    expect(await attrs()).toEqual([]);                           // typing sets no attribute either
    await page.locator("[data-act=adminOk]").click();
    await expect(page.locator("#gm-q")).toBeVisible();
    const stored = await page.evaluate(() => JSON.stringify([sessionStorage, localStorage]));
    expect(stored).not.toContain(PW);
    expect(await page.evaluate(() => sessionStorage.getItem("hs_admin"))).toBe(TOKEN);
    expect(a.checks.at(-1).pw).toBe(PW);                         // only /admin/check ever gets the password
    await search(page, "excite");
    await results(page).first().click();
    await page.locator("#gm-add").click();
    await expect.poll(() => a.games.length).toBe(1);
    expect(a.games[0].headers["x-highscore-admin"]).toBe(TOKEN);
    expect(a.games[0].headers["x-highscore-admin"]).not.toBe(PW);
  });

  test("the footer button reads LOG OUT while admin, and ADMIN again after", async ({ page }) => {
    await boot(page, { admin: true, hash: "#/boards", wait: ".adminrow" });
    const btn = page.locator(".adminrow [data-act=adminOpen]");
    await expect(btn).toHaveText("LOG OUT");
    await btn.click();
    await expect(btn).toHaveText("ADMIN");
    await expect(page.locator(".badge")).toHaveCount(0);
    expect(await page.evaluate(() => sessionStorage.getItem("hs_admin"))).toBeNull();
  });

  test("the badge is 10px", async ({ page }) => {
    await boot(page, { admin: true, hash: "#/boards", wait: ".adminrow" });
    expect(await page.locator(".badge").evaluate((e) => getComputedStyle(e).fontSize)).toBe("10px");
  });

  for (const [label, reply] of [["404", { status: 404, json: { ok: false, error: "not_found" } }], ["500 not_configured", { status: 500, json: { ok: false, error: "not_configured" } }]]) {
    test(`a ${label} from /admin/check says ADMIN NOT SET UP YET`, async ({ page }) => {
      const { a } = await boot(page, { hash: "#/boards", wait: ".adminrow" });
      a.checkQueue.push(reply);
      await page.locator(".adminrow [data-act=adminOpen]").click();
      await page.locator("#admin-pw").fill(PW);
      await page.locator("[data-act=adminOk]").click();
      await expect(page.locator("#modal [role=alert]")).toHaveText("ADMIN NOT SET UP YET");
      expect(await page.evaluate(() => sessionStorage.getItem("hs_admin"))).toBeNull();
    });
  }
});

/* ------------------------------------------------------------------ platform choice */
test.describe("the modal's initial platform", () => {
  test("follows the ALL filter, else the current board", async ({ page }) => {
    await boot(page, { admin: true, hash: "#/boards?platform=gb", wait: ".adminrow" });
    await page.locator(".adminrow [data-act=addGame]").click();
    await expect(page.locator("#modal .chip.on")).toHaveText(/^GB$/);
    await page.keyboard.press("Escape");
    await page.goto("./#/boards");
    await page.locator(".adminrow").waitFor();
    await page.locator(".adminrow [data-act=addGame]").click();
    // no filter: the current board (Tetris is the newest fixture score, a GB game)
    await expect(page.locator("#modal .chip.on")).toHaveText(/^GB$/);
    await page.keyboard.press("Escape");
    await page.goto("./#/boards/super-mario-bros-3-nes");
    await page.locator(".bezel").waitFor();
    await page.locator(".addtab").click();
    await expect(page.locator("#modal .chip.on")).toHaveText(/^NES$/);
    await expect(page.locator("#modal .chip")).toHaveText(["GB", "NES"]); // active platforms only
  });
});

/* ------------------------------------------------------------------ 14 add from the catalog */
test.describe("14 add from the catalog", () => {
  const entry = () => catalog("nes").games.find((g) => g.t === "Excitebike");

  test("excite -> Excitebike -> ADD sends one POST with the entry's theme and icon; it becomes the last tab", async ({ page }) => {
    const { a, errors } = await boot(page, { admin: true });
    const e = entry();
    expect(e).toBeTruthy();
    await openGame(page);
    await expect(page.locator("#modal .chip.on")).toHaveText(/^NES$/);
    await search(page, "excite");
    await expect(results(page).first()).toContainText(/excitebike/i);
    await expect(results(page).first().locator("svg use")).toHaveAttribute("href", "#i-" + e.icon);
    await results(page).first().click();
    const prev = page.locator(".gm-prev");
    await expect(prev).toContainText(/excitebike/i);
    await expect(prev.locator("svg use")).toHaveAttribute("href", "#i-" + e.icon);
    await expect(page.locator(".sw")).toHaveCount(8);
    await expect(page.locator(".sw.on")).toHaveCount(1);
    expect(await prev.evaluate((el) => getComputedStyle(el).getPropertyValue("--game").trim())).toBe(THEME_HEX[e.theme]);
    expect(await page.locator(".sw.on").getAttribute("data-id")).toBe(e.theme);
    await expect(page.locator("#gm-add")).toBeFocused(); // focus moves to ADD after a pick
    await page.locator("#gm-add").click();
    await expect.poll(() => a.games.length).toBe(1);
    await settle(page);
    expect(a.games).toHaveLength(1);
    expect(a.games[0].body).toEqual({ platform_id: "nes", title: "Excitebike", theme: e.theme, icon: e.icon, from_catalog: true, notes: "" });
    expect(a.games[0].headers["x-highscore-key"]).toBe(KEY);
    expect(a.games[0].headers["x-highscore-admin"]).toBe(TOKEN);
    // the modal closes, the toast says ADDED, and the new game is the last tab and current board
    await expect(page.locator("#modal .sheet")).toHaveCount(0);
    await expect(page.locator("#toast.show")).toHaveText(/ADDED · EXCITEBIKE/i, { useInnerText: true });
    expect(await titlesInTabs(page)).toEqual(["Super Mario Bros.", "Super Mario Bros. 3", "Tetris", "Dr. Mario", "Excitebike"]);
    expect(await current(page)).toMatchObject({ title: "Excitebike", dot: 4 });
    await expect(page.locator(".tab.on svg use")).toHaveAttribute("href", "#i-" + e.icon);
    await expect(page.locator(".scroll")).toContainText(/no scores yet/i);
    expect(await page.locator(".dot").count()).toBe(5);
    expect(await page.locator(".bezel").evaluate((el) => getComputedStyle(el).getPropertyValue("--game").trim())).toBe(THEME_HEX[e.theme]);
    expect(errors).toEqual([]);
    // wraps: next from the new last game goes to the first
    await page.locator("[data-act=next]").click();
    expect((await current(page)).title).toBe("Super Mario Bros.");
    // and the add-score sheet works for the new board (no scores yet)
    await page.locator("[data-act=prev]").click();
    await page.locator("[data-act=openSheet]").click();
    await expect(page.locator(".sheet .ttl")).toHaveText(/add score · excitebike/i, { useInnerText: true });
  });

  test("tapping another swatch first changes the preview's --game and the body's theme", async ({ page }) => {
    const { a } = await boot(page, { admin: true });
    await openGame(page);
    await search(page, "excite");
    await results(page).first().click();
    const before = await page.locator(".gm-prev").evaluate((el) => getComputedStyle(el).getPropertyValue("--game").trim());
    await page.locator('.sw[data-id="mint"]').click();
    await expect(page.locator('.sw[data-id="mint"]')).toHaveClass(/\bon\b/);
    await expect(page.locator(".sw.on")).toHaveCount(1);
    const after = await page.locator(".gm-prev").evaluate((el) => getComputedStyle(el).getPropertyValue("--game").trim());
    expect(after).toBe(THEME_HEX.mint);
    expect(after).not.toBe(before);
    await page.locator("#gm-add").click();
    await expect.poll(() => a.games.length).toBe(1);
    expect(a.games[0].body.theme).toBe("mint");
    expect(a.games[0].body.from_catalog).toBe(true);
    await expect(page.locator(".tab.on .lbl")).toContainText(/excitebike/i);
    expect(await page.locator(".bezel").evaluate((el) => getComputedStyle(el).getPropertyValue("--game").trim())).toBe(THEME_HEX.mint);
  });

  test("the swatches are labelled with theme names and exactly the 8 themes", async ({ page }) => {
    await boot(page, { admin: true });
    await openGame(page);
    await search(page, "excite");
    await results(page).first().click();
    const labels = await page.locator(".sw").evaluateAll((els) => els.map((e) => e.getAttribute("aria-label")));
    expect(labels).toEqual(["DMG GREEN", "ARCADE RED", "COIN GOLD", "SKY BLUE", "NEON PINK", "ULTRA VIOLET", "LAVA ORANGE", "ICE MINT"]);
  });

  test("the new game survives a refetch of the old games.csv, and leaves hs_pending once games.csv has it", async ({ page }) => {
    const { s, a } = await boot(page, { admin: true, clock: true });
    await openGame(page);
    await search(page, "excite");
    await results(page).first().click();
    await page.locator("#gm-add").click();
    await expect.poll(() => a.games.length).toBe(1);
    await expect(page.locator(".tab")).toHaveCount(5);
    const pend = async () => JSON.parse((await page.evaluate(() => localStorage.getItem("hs_pending"))) || "[]").filter((p) => p.file === "games");
    expect(await pend()).toHaveLength(1);
    // a refetch that returns the OLD games.csv (new sha, stale text)
    s.calls.length = 0;
    s.shas.games = "sha-g2";
    await page.clock.fastForward(16000);
    await fireVisibility(page);
    await expect.poll(() => s.calls.filter((c) => c.kind === "file").length).toBe(1);
    await settle(page);
    await expect(page.locator(".tab")).toHaveCount(5);
    expect((await current(page)).title).toBe("Excitebike");
    expect(await pend()).toHaveLength(1);
    await page.reload();
    await page.locator(".bezel").waitFor();
    expect(await titlesInTabs(page)).toContain("Excitebike");
    // now the CSV has it
    const row = a.games[0].body;
    s.shas.games = "sha-g3";
    s.texts.games = read("games") + `excitebike-nes,nes,Excitebike,points,${row.theme},${row.icon},50,,2026-12-10T00:00:00Z\n`;
    await page.clock.fastForward(16000);
    await fireVisibility(page);
    await expect.poll(async () => (await pend()).length).toBe(0);
    await expect(page.locator(".tab")).toHaveCount(5);
  });
});

const THEME_HEX = { dmg: "#9bdc3a", red: "#ff3b5c", gold: "#ffd84a", sky: "#6ad0ff", pink: "#ff5fd2", violet: "#b58cff", lava: "#ff8a3d", mint: "#5fffd0" };

/* ------------------------------------------------------------------ 15 free text */
test.describe("15 free text", () => {
  test("Homebrew Thing shows USE \"HOMEBREW THING\"; the request sends the title as typed, icon cart, gold on NES", async ({ page }) => {
    const { a } = await boot(page, { admin: true });
    await openGame(page);
    await search(page, "Homebrew Thing");
    const use = page.locator(".gm-res.free");
    await expect(use).toHaveText('USE "HOMEBREW THING"', { useInnerText: true });
    await use.click();
    await expect(page.locator(".gm-prev")).toContainText(/homebrew thing/i);
    await expect(page.locator(".gm-prev svg use")).toHaveAttribute("href", "#i-cart");
    await expect(page.locator(".sw.on")).toHaveAttribute("data-id", "gold"); // red is taken by SMB3, sky by SMB
    await page.locator("#gm-add").click();
    await expect.poll(() => a.games.length).toBe(1);
    expect(a.games[0].body).toEqual({ platform_id: "nes", title: "Homebrew Thing", theme: "gold", icon: "cart", from_catalog: false, notes: "" });
    expect(await titlesInTabs(page)).toContain("Homebrew Thing");
    expect(await page.locator(".tab.on svg use").getAttribute("href")).toBe("#i-cart");
  });

  test("on GB the platform-rule theme is the next unused one (dmg and pink taken, so red)", async ({ page }) => {
    const { a } = await boot(page, { admin: true, hash: "#/boards/tetris-gb" });
    await openGame(page);
    await search(page, "My GB Thing");
    await page.locator(".gm-res.free").click();
    await expect(page.locator(".sw.on")).toHaveAttribute("data-id", "red");
    await page.locator("#gm-add").click();
    await expect.poll(() => a.games.length).toBe(1);
    expect(a.games[0].body).toMatchObject({ platform_id: "gb", theme: "red", icon: "cart", from_catalog: false });
  });

  test("the USE row is last, only when nothing matches exactly; an exact catalog title has no USE row", async ({ page }) => {
    await boot(page, { admin: true });
    await openGame(page);
    await search(page, "excite");
    await expect(results(page).last()).toHaveClass(/\bfree\b/);
    await expect(results(page).first()).not.toHaveClass(/\bfree\b/);
    await search(page, "Excitebike");
    await expect(page.locator(".gm-res.free")).toHaveCount(0);
    await search(page, "");
    await expect(page.locator(".gm-res.free")).toHaveCount(0);
    expect(await results(page).count()).toBeLessThanOrEqual(30);
    await search(page, "zzzz");
    await expect(page.locator(".gm-res.free")).toHaveText('USE "ZZZZ"', { useInnerText: true });
    await search(page, "!!!");
    await expect(page.locator(".gm-res.free")).toHaveCount(0); // nothing to slug
  });

  test("changing the query while previewing goes back to the results; the title is sent trimmed", async ({ page }) => {
    const { a } = await boot(page, { admin: true });
    await openGame(page);
    await search(page, "  Spaced Out  ");
    await page.locator(".gm-res.free").click();
    await expect(page.locator(".gm-prev")).toBeVisible();
    await page.locator("#gm-q").fill("Other Name");
    await expect(page.locator(".gm-prev")).toHaveCount(0);
    await page.locator(".gm-res.free").click();
    await page.locator("#gm-add").click();
    await expect.poll(() => a.games.length).toBe(1);
    expect(a.games[0].body.title).toBe("Other Name");
  });
});

/* ------------------------------------------------------------------ 16 catalog loading */
test.describe("16 catalog loading", () => {
  test("requested only after the modal opens, only for the chosen platform, relative URL, never the GitHub API; the other file once", async ({ page }) => {
    const reqs = [];
    page.on("request", (r) => { if (r.url().includes("/data/catalog/") || (r.url().includes("api.github.com") && r.url().includes("catalog"))) reqs.push(r.url()); });
    const { s } = await boot(page, { admin: true });
    await settle(page);
    expect(reqs).toEqual([]); // nothing before the modal opens
    await openGame(page);
    await expect(results(page).first()).toBeVisible();
    expect(reqs).toHaveLength(1);
    expect(reqs[0]).toMatch(/^http:\/\/localhost:\d+\/highsc0re\/data\/catalog\/nes\.json(\?.*)?$/);
    await page.locator('#modal .chip[data-id=gb]').click();
    await expect(results(page).first()).toBeVisible();
    await expect.poll(() => reqs.length).toBe(2);
    expect(reqs[1]).toMatch(/\/highsc0re\/data\/catalog\/gb\.json/);
    await page.locator('#modal .chip[data-id=nes]').click();
    await page.locator('#modal .chip[data-id=gb]').click();
    await settle(page);
    expect(reqs).toHaveLength(2); // kept in memory
    expect(s.calls.some((c) => c.url && c.url.includes("catalog"))).toBe(false);
    // closing and reopening in the same session does not fetch again
    await page.keyboard.press("Escape");
    await page.locator(".addtab").click();
    await expect(results(page).first()).toBeVisible();
    expect(reqs).toHaveLength(2);
  });

  test("a platform change resets the search results to that platform's catalog", async ({ page }) => {
    await boot(page, { admin: true });
    await openGame(page);
    await search(page, "excite");
    await expect(results(page).first()).toContainText(/excitebike/i);
    await page.locator('#modal .chip[data-id=gb]').click();
    await expect(page.locator("#gm-q")).toHaveValue("excite");
    await expect(results(page).first()).not.toContainText(/excitebike/i);
    await expect(page.locator("#modal .chip.on")).toHaveText(/^GB$/);
  });

  test("a 404 shows CATALOG OFFLINE - TYPE THE NAME and free text still works; the other platform is unaffected", async ({ page }) => {
    await page.route(/\/data\/catalog\/nes\.json/, (r) => r.fulfill({ status: 404, body: "nope" }));
    const { a } = await boot(page, { admin: true });
    await openGame(page);
    await expect(page.locator(".gm-note")).toHaveText(/catalog offline - type the name/i, { useInnerText: true });
    await search(page, "Homebrew Thing");
    await expect(page.locator(".gm-res.free")).toHaveText('USE "HOMEBREW THING"', { useInnerText: true });
    await page.locator(".gm-res.free").click();
    await page.locator("#gm-add").click();
    await expect.poll(() => a.games.length).toBe(1);
    expect(a.games[0].body).toMatchObject({ title: "Homebrew Thing", from_catalog: false, platform_id: "nes" });
    // GB still has its catalog
    await page.locator(".addtab").click();
    await page.locator('#modal .chip[data-id=gb]').click();
    await search(page, "kirby");
    await expect(results(page).first()).toContainText(/kirby/i);
  });

  test("a network failure and a malformed catalog are handled the same way", async ({ page }) => {
    await page.route(/\/data\/catalog\/nes\.json/, (r) => r.abort("failed"));
    await page.route(/\/data\/catalog\/gb\.json/, (r) => r.fulfill({ status: 200, contentType: "application/json", body: '{"games":"x"}' }));
    await boot(page, { admin: true });
    await openGame(page);
    await expect(page.locator(".gm-note")).toContainText(/catalog offline/i);
    await page.locator('#modal .chip[data-id=gb]').click();
    await expect(page.locator(".gm-note")).toContainText(/catalog offline/i);
  });

  test("while loading, LOADING CATALOG... shows and typing is possible", async ({ page }) => {
    let release;
    const gate = new Promise((r) => { release = r; });
    await page.route(/\/data\/catalog\/nes\.json/, async (route) => { await gate; await route.continue(); });
    await boot(page, { admin: true });
    await page.locator(".addtab").click();
    await expect(page.locator(".gm-note")).toContainText(/loading catalog/i);
    await page.locator("#gm-q").fill("excite");
    release();
    await expect(results(page).first()).toContainText(/excitebike/i);
    await expect(page.locator("#gm-q")).toHaveValue("excite");
  });
});

/* ------------------------------------------------------------------ 17 errors */
test.describe("17 errors", () => {
  const pickExcite = async (page) => { await openGame(page); await search(page, "excite"); await results(page).first().click(); };

  test("409 game_exists shows ALREADY ON THE LIST and keeps the preview", async ({ page }) => {
    const { a } = await boot(page, { admin: true });
    a.gameQueue.push({ status: 409, json: { ok: false, error: "game_exists", field: "title", message: "x" } });
    await pickExcite(page);
    await page.locator("#gm-add").click();
    await expect.poll(() => a.games.length).toBe(1);
    await expect(page.locator("#modal [role=alert]")).toHaveText(/already on the list/i);
    await expect(page.locator(".gm-prev")).toBeVisible();
    await expect(page.locator("#gm-add")).toBeEnabled();
    expect(await titlesInTabs(page)).not.toContain("Excitebike");
  });

  test("503 shows BUSY - TAP TO RETRY, keeps the modal state, and the retry sends the identical body", async ({ page }) => {
    const { a } = await boot(page, { admin: true });
    a.gameQueue.push({ status: 503, json: { ok: false, error: "busy", message: "busy" } });
    await openGame(page);
    await search(page, "excite");
    await results(page).first().click();
    await page.locator('.sw[data-id="mint"]').click();
    await page.locator("#gm-add").click();
    await expect.poll(() => a.games.length).toBe(1);
    await expect(page.locator("#gm-add")).toContainText("BUSY - TAP TO RETRY");
    await expect(page.locator(".sw.on")).toHaveAttribute("data-id", "mint");
    await expect(page.locator(".gm-prev")).toContainText(/excitebike/i);
    await expect(page.locator("#gm-q")).toHaveValue("excite");
    await page.locator("#gm-add").click();
    await expect.poll(() => a.games.length).toBe(2);
    expect(a.games[1].body).toEqual(a.games[0].body);
    await expect(page.locator("#modal .sheet")).toHaveCount(0);
    expect(await titlesInTabs(page)).toContain("Excitebike");
  });

  test("a changed swatch after a 503 sends a new body", async ({ page }) => {
    const { a } = await boot(page, { admin: true });
    a.gameQueue.push({ status: 503, json: { ok: false, error: "busy" } });
    await pickExcite(page);
    await page.locator("#gm-add").click();
    await expect.poll(() => a.games.length).toBe(1);
    await page.locator('.sw[data-id="pink"]').click();
    await page.locator("#gm-add").click();
    await expect.poll(() => a.games.length).toBe(2);
    expect(a.games[1].body.theme).toBe("pink");
  });

  test("403 on /game clears hs_admin and asks again; the form is kept; the retry uses the new password", async ({ page }) => {
    const { a } = await boot(page, { admin: true });
    a.gameQueue.push({ status: 403, json: { ok: false, error: "forbidden", message: "Wrong password" } });
    await openGame(page);
    await search(page, "excite");
    await results(page).first().click();
    await page.locator('.sw[data-id="violet"]').click();
    await page.locator("#gm-add").click();
    await expect.poll(() => a.games.length).toBe(1);
    await expect(page.locator("#admin-pw")).toBeVisible();
    expect(await page.evaluate(() => sessionStorage.getItem("hs_admin"))).toBeNull();
    await expect(page.locator(".badge")).toHaveCount(0);
    await page.locator("#admin-pw").fill(PW);
    await page.locator("[data-act=adminOk]").click();
    await expect(page.locator("#admin-pw")).toHaveCount(0);
    await expect(page.locator(".gm-prev")).toContainText(/excitebike/i); // the half-finished form is still there
    await expect(page.locator(".sw.on")).toHaveAttribute("data-id", "violet");
    await expect(page.locator("#gm-q")).toHaveValue("excite");
    await page.locator("#gm-add").click();
    await expect.poll(() => a.games.length).toBe(2);
    expect(a.games[1].body).toEqual(a.games[0].body);
    expect(a.games[1].headers["x-highscore-admin"]).toBe(TOKEN);
  });

  test("400 invalid_field shows the STRINGS text, not the Worker's", async ({ page }) => {
    const { a } = await boot(page, { admin: true });
    a.gameQueue.push({ status: 400, json: { ok: false, error: "invalid_field", field: "title", message: "WORKER SAYS NO" } });
    await pickExcite(page);
    await page.locator("#gm-add").click();
    await expect(page.locator("#modal [role=alert]")).toContainText("CHECK THE TITLE");
    await expect(page.locator("body")).not.toContainText("WORKER SAYS NO");
  });

  test("a server error shows SAVE FAILED", async ({ page }) => {
    const { a } = await boot(page, { admin: true });
    a.gameQueue.push({ status: 502, json: { ok: false, error: "github_error" } });
    await pickExcite(page);
    await page.locator("#gm-add").click();
    await expect(page.locator("#modal [role=alert]")).toContainText("SAVE FAILED (502)");
  });

  test("offline: the existing offline message, the modal state is kept", async ({ page }) => {
    const { a } = await boot(page, { admin: true });
    a.gameQueue.push({ abort: true });
    await pickExcite(page);
    await page.locator("#gm-add").click();
    await expect.poll(() => a.games.length).toBe(1);
    await expect(page.locator("#gm-add")).toContainText("NO CONNECTION - TAP TO RETRY");
    await expect(page.locator(".gm-prev")).toContainText(/excitebike/i);
    await page.locator("#gm-add").click(); // reconnect: succeeds with the same body
    await expect.poll(() => a.games.length).toBe(2);
    expect(a.games[1].body).toEqual(a.games[0].body);
    await expect(page.locator("#modal .sheet")).toHaveCount(0);
  });

  test("after an offline attempt, a later 409 refetches and counts as success if the game exists", async ({ page }) => {
    const { a, s } = await boot(page, { admin: true });
    a.gameQueue.push({ abort: true }, { status: 409, json: { ok: false, error: "game_exists", field: "title" } });
    await pickExcite(page);
    await page.locator("#gm-add").click();
    await expect.poll(() => a.games.length).toBe(1);
    await expect(page.locator("#gm-add")).toContainText("NO CONNECTION");
    // the first request did reach GitHub: games.csv now has the row
    s.shas.games = "sha-g2";
    s.texts.games = read("games") + "excitebike-nes,nes,Excitebike,points,lava,car,50,,2026-12-10T00:00:00Z\n";
    await page.locator("#gm-add").click();
    await expect.poll(() => a.games.length).toBe(2);
    await expect(page.locator("#modal .sheet")).toHaveCount(0);
    await expect(page.locator("#toast.show")).toHaveText(/ADDED · EXCITEBIKE/i, { useInnerText: true });
    expect((await current(page)).title).toBe("Excitebike");
  });

  test("after an offline attempt, a 409 with the game still missing shows ALREADY ON THE LIST", async ({ page }) => {
    const { a } = await boot(page, { admin: true });
    a.gameQueue.push({ abort: true }, { status: 409, json: { ok: false, error: "game_exists", field: "title" } });
    await pickExcite(page);
    await page.locator("#gm-add").click();
    await expect(page.locator("#gm-add")).toContainText("NO CONNECTION");
    await page.locator("#gm-add").click();
    await expect.poll(() => a.games.length).toBe(2);
    await expect(page.locator("#modal [role=alert]")).toHaveText(/already on the list/i);
    await expect(page.locator(".gm-prev")).toBeVisible();
  });
});

/* ------------------------------------------------------------------ 18 icons */
test.describe("18 icons", () => {
  test("all 11 ICONS keys have a 16x16 symbol that renders a non-empty box", async ({ page }) => {
    await bootFront(page, { hash: "#/" });
    const out = await page.evaluate((keys) => keys.map((k) => {
      const sym = document.getElementById("i-" + k);
      const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      svg.setAttribute("viewBox", "0 0 16 16"); svg.setAttribute("width", "32"); svg.setAttribute("height", "32");
      const use = document.createElementNS("http://www.w3.org/2000/svg", "use");
      use.setAttribute("href", "#i-" + k);
      svg.appendChild(use); document.body.appendChild(svg);
      const b = use.getBBox();
      svg.remove();
      return { k, exists: !!sym, tag: sym && sym.tagName.toLowerCase(), vb: sym && sym.getAttribute("viewBox"), w: b.width, h: b.height };
    }), ICON_KEYS);
    for (const o of out) {
      expect(o.exists, o.k).toBe(true);
      expect(o.tag).toBe("symbol");
      expect(o.vb).toBe("0 0 16 16");
      expect(o.w, o.k + " width").toBeGreaterThan(0);
      expect(o.h, o.k + " height").toBeGreaterThan(0);
    }
    expect(await page.evaluate(() => ICONS)).toEqual(ICON_KEYS);
  });

  test("a mocked games.csv using a genre icon (ship) renders #i-ship in the strip; every key renders; unknown keys render cart", async ({ page }) => {
    const s = newState();
    const rows = [...ICON_KEYS, "banana", ""].map((k, i) => `g${i}-nes,nes,Game ${i},points,red,${k},${(i + 1) * 10},,2026-12-09T00:00:00Z`);
    s.texts.games = "id,platform_id,title,score_type,theme,icon,sort,notes,created_at\n" + rows.join("\n") + "\n";
    s.texts.scores = "id,game_id,player_id,value,display,played_at,note,device,created_at\n";
    await bootFront(page, { state: s });
    const hrefs = await page.locator(".tab svg use").evaluateAll((els) => els.map((e) => e.getAttribute("href")));
    expect(hrefs).toEqual([...ICON_KEYS, "cart", "cart"].map((k) => "#i-" + k));
    await page.locator("[data-act=next]").click();
    expect(hrefs[4]).toBe("#i-cart");
    await expect(page.locator(".tab.on svg")).toBeVisible();
    // the 7th game (index 7) is "ship"
    expect(hrefs[7]).toBe("#i-ship");
  });

  test("the genre icons show in the catalog results", async ({ page }) => {
    await boot(page, { admin: true, hash: "#/boards/tetris-gb" });
    await openGame(page);
    await search(page, "");
    const hrefs = new Set(await page.locator(".gm-res svg use").evaluateAll((els) => els.map((e) => e.getAttribute("href"))));
    expect(hrefs.size).toBeGreaterThanOrEqual(3);
    for (const h of hrefs) expect(ICON_KEYS.map((k) => "#i-" + k)).toContain(h);
  });
});

/* ------------------------------------------------------------------ 19 layout, focus, motion */
test.describe("19 layout, focus and motion", () => {
  const smallTargets = (page) => page.evaluate(() => {
    const out = [];
    document.querySelectorAll("#modal button, #modal input, #modal a, .addtab, .adminrow button").forEach((el) => {
      const r = el.getBoundingClientRect(), cs = getComputedStyle(el);
      if ((!r.width && !r.height) || cs.visibility === "hidden") return;
      if (r.height < 43.99) out.push((el.className || el.tagName) + " h=" + r.height);
    });
    return out;
  });
  const radius = (page) => page.evaluate(() => {
    const out = [];
    document.querySelectorAll("body *").forEach((el) => {
      const cs = getComputedStyle(el), r = el.getBoundingClientRect();
      if ((!r.width && !r.height) || cs.visibility === "hidden" || cs.display === "none" || cs.opacity === "0") return;
      const hasBorder = ["Top", "Right", "Bottom", "Left"].some((s) => parseFloat(cs["border" + s + "Width"]) > 0 && cs["border" + s + "Style"] !== "none");
      if (!hasBorder) return;
      const got = ["TopLeft", "TopRight", "BottomRight", "BottomLeft"].map((c) => cs["border" + c + "Radius"]);
      const want = el.classList.contains("sheet") ? ["10px", "10px", "0px", "0px"] : ["10px", "10px", "10px", "10px"];
      if (got.join() !== want.join()) out.push((el.className || el.tagName) + " " + got.join("/"));
    });
    return out;
  });
  const hscroll = (page) => page.evaluate(() => document.documentElement.scrollWidth);

  test("390px: no horizontal scroll, 44px targets and the 10px radius on the prompt, the list, the preview and the ALL footer", async ({ page }) => {
    await boot(page, { hash: "#/boards", wait: ".adminrow" });
    expect(await smallTargets(page)).toEqual([]);
    expect(await radius(page)).toEqual([]);
    await page.locator(".adminrow [data-act=addGame]").click();
    expect(await hscroll(page)).toBeLessThanOrEqual(390);
    expect(await smallTargets(page)).toEqual([]);
    expect(await radius(page)).toEqual([]);
    await page.locator("#admin-pw").fill(PW);
    await page.keyboard.press("Enter");
    await expect(page.locator("#gm-q")).toBeVisible();
    await search(page, "excite");
    expect(await hscroll(page)).toBeLessThanOrEqual(390);
    expect(await smallTargets(page)).toEqual([]);
    expect(await radius(page)).toEqual([]);
    await search(page, "");
    expect(await smallTargets(page)).toEqual([]);
    await search(page, "excite");
    await results(page).first().click();
    expect(await hscroll(page)).toBeLessThanOrEqual(390);
    expect(await smallTargets(page)).toEqual([]);
    expect(await radius(page)).toEqual([]);
    const sw = await page.locator(".sw").evaluateAll((els) => els.map((e) => { const r = e.getBoundingClientRect(); return [r.width, r.height]; }));
    sw.forEach(([w, h]) => { expect(w).toBeGreaterThanOrEqual(43.99); expect(h).toBeGreaterThanOrEqual(43.99); });
    await page.locator('.sw[data-id="mint"]').click();
    // the sheet is inside the viewport (nothing is cut off at the bottom)
    const b = await modal(page).boundingBox();
    expect(b.y).toBeGreaterThanOrEqual(0);
    expect(b.y + b.height).toBeLessThanOrEqual(844 + 0.5);
    expect(b.x).toBeGreaterThanOrEqual(-0.5);
    expect(b.x + b.width).toBeLessThanOrEqual(390.5);
  });

  test("the + tab on the front page: 10px radius and no horizontal scroll with the modal open", async ({ page }) => {
    await boot(page, { admin: true });
    expect(await radius(page)).toEqual([]);
    expect(await hscroll(page)).toBeLessThanOrEqual(390);
    await openGame(page);
    expect(await hscroll(page)).toBeLessThanOrEqual(390);
  });

  test("a long hostile title does not overflow results or preview", async ({ page }) => {
    await boot(page, { admin: true });
    await openGame(page);
    const long = "W".repeat(70);
    await search(page, long);
    await page.locator(".gm-res.free").click();
    expect(await hscroll(page)).toBeLessThanOrEqual(390);
    const fits = await page.evaluate(() => { const r = document.querySelector("#modal .sheet").getBoundingClientRect(); const p = document.querySelector(".gm-prev").getBoundingClientRect(); return p.right <= r.right + 0.5; });
    expect(fits).toBe(true);
  });

  test("reduced motion: no animations anywhere in the modals", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await boot(page, { hash: "#/boards", wait: ".adminrow" });
    const names = () => page.evaluate(() => [...document.querySelectorAll("body, body *")].flatMap((el) => [null, "::before", "::after"].map((p) => [el, p]))
      .filter(([el, p]) => getComputedStyle(el, p).animationName !== "none").map(([el, p]) => (el.className || el.tagName) + (p || "")));
    await page.locator(".adminrow [data-act=addGame]").click();
    expect(await names()).toEqual([]);
    await page.locator("#admin-pw").fill(PW);
    await page.keyboard.press("Enter");
    await search(page, "excite");
    expect(await names()).toEqual([]);
    await results(page).first().click();
    expect(await names()).toEqual([]);
    const td = await page.evaluate(() => [...document.querySelectorAll("#modal *")].map((e) => getComputedStyle(e).transitionDuration));
    td.forEach((d) => d.split(",").forEach((x) => expect(parseFloat(x)).toBe(0)));
  });

  for (const which of ["admin", "game"]) {
    test(`${which} dialog: focus goes inside, #app is inert, Tab never reaches the page, Esc closes and focus returns to the opener`, async ({ page }) => {
      await boot(page, { admin: which === "game", hash: "#/boards/super-mario-bros-nes" , wait: ".bezel" });
      if (which === "admin") {
        // the + tab is admin-only; use the ALL page footer for the prompt
        await page.goto("./#/boards");
        await page.locator(".adminrow").waitFor();
      }
      const opener = which === "admin" ? page.locator(".adminrow [data-act=adminOpen]") : page.locator(".addtab");
      await opener.focus();
      await opener.press("Enter");
      await expect(modal(page)).toBeVisible();
      await expect(modal(page)).toHaveAttribute("role", "dialog");
      await expect(modal(page)).toHaveAttribute("aria-modal", "true");
      await expect(modal(page)).toHaveAttribute("aria-label", /.+/);
      expect(await page.evaluate(() => document.getElementById("app").inert)).toBe(true);
      const inside = () => page.evaluate(() => document.getElementById("modal").contains(document.activeElement));
      expect(await inside(), "initial focus").toBe(true);
      for (let i = 0; i < 14; i++) {
        await page.keyboard.press("Tab");
        const where = await page.evaluate(() => ({ inApp: document.getElementById("app").contains(document.activeElement), tag: document.activeElement.tagName }));
        expect(where.inApp, "Tab " + i + " landed in the inert page").toBe(false);
      }
      // taps on the covered page do nothing
      const hit = await page.evaluate(() => { const r = document.querySelector(".top a, [data-act=openSheet], .adminrow").getBoundingClientRect(); return document.elementFromPoint(r.x + 5, r.y + 5).closest("#modal") !== null; });
      expect(hit).toBe(true);
      await page.keyboard.press("Escape");
      await expect(modal(page)).toHaveCount(0);
      expect(await page.evaluate(() => document.getElementById("app").inert)).toBe(false);
      const refocused = await page.evaluate(() => document.activeElement && document.activeElement.dataset && document.activeElement.dataset.act);
      expect(refocused).toBe(which === "admin" ? "adminOpen" : "addGame");
    });
  }

  test("the game dialog: after picking, focus is on ADD; Esc and the shade close it; the sheet title names it", async ({ page }) => {
    await boot(page, { admin: true });
    await openGame(page);
    await expect(modal(page)).toHaveAttribute("aria-label", /add game/i);
    await search(page, "excite");
    await results(page).first().click();
    await expect(page.locator("#gm-add")).toBeFocused();
    await page.locator("#modal .shade").click({ position: { x: 100, y: 40 } });
    await expect(modal(page)).toHaveCount(0);
    expect(await page.evaluate(() => document.getElementById("app").inert)).toBe(false);
  });

  test("a refetch while the dialog is open keeps the typed query and the focus", async ({ page }) => {
    const { s } = await boot(page, { admin: true, clock: true });
    await openGame(page);
    await page.locator("#gm-q").click();
    await page.locator("#gm-q").pressSequentially("exc");
    s.shas.scores = "sha-s2";
    s.texts.scores = read("scores") + "s_newest0002,super-mario-bros-nes,ass,5,5,2026-12-09,,d_x,2026-12-09T12:00:00Z\n";
    await page.clock.fastForward(16000);
    await fireVisibility(page);
    await settle(page);
    await expect(page.locator("#gm-q")).toHaveValue("exc");
    await expect(page.locator("#gm-q")).toBeFocused();
    await page.keyboard.type("ite");
    await expect(page.locator("#gm-q")).toHaveValue("excite");
  });
});

/* ------------------------------------------------------------------ hostile data */
test("XSS: a hostile free-text title and a hostile response render as text everywhere", async ({ page }) => {
  const errors = trackConsole(page);
  const { a } = await boot(page, { admin: true });
  a.gameQueue.push((body) => ({ status: 200, json: { ok: true, commit: "x", game: { id: "evil-nes", platform_id: "nes", title: EVIL_IMG, score_type: "points", theme: "red", icon: "cart", sort: "50", notes: "", created_at: "2026-12-10T00:00:00Z" } } }));
  await openGame(page);
  await search(page, EVIL_IMG);
  await expect(page.locator(".gm-res.free")).toContainText(/<img src=x onerror=window\.__xss=1>/i);
  await page.locator(".gm-res.free").click();
  await expect(page.locator(".gm-prev")).toContainText(/<img/i);
  expect(await page.locator("#modal img").count()).toBe(0);
  await page.locator("#gm-add").click();
  await expect.poll(() => a.games.length).toBe(1);
  expect(a.games[0].body.title).toBe(EVIL_IMG);
  await expect(page.locator(".tab.on .lbl")).toContainText(/<img/i);
  await expect(page.locator("#toast.show")).toContainText(/<img/i);
  expect(await page.evaluate(() => window.__xss)).toBeUndefined();
  expect(await page.locator("#app img, #toast img, #modal img").count()).toBe(0);
  await page.goto("./#/boards");
  await page.locator("a.game").first().waitFor();
  await expect(page.locator("a.game", { hasText: /<img/i })).toHaveCount(1);
  expect(await page.evaluate(() => window.__xss)).toBeUndefined();
  expect(await page.locator("#app img").count()).toBe(0);
  expect(errors).toEqual([]);
});

/* ------------------------------------------------------------------ regression of earlier layouts */
test("the ALL page keeps its M1 content and the front page its M3 structure with the new controls", async ({ page }) => {
  await boot(page, { admin: true, hash: "#/boards", wait: ".adminrow" });
  await expect(page.locator("a.game")).toHaveCount(4);
  await expect(page.locator(".chips[role=group] .chip")).toHaveText(["ALL", "GB", "NES"]);
  await page.goto("./#/");
  await page.locator(".bezel").waitFor();
  await expect(page.locator(".dotsrow .dots .dot")).toHaveCount(4);
  await expect(page.locator(".tabs .strip .tab")).toHaveCount(4); // the + is not a strip tab
  await expect(page.locator(".addtab")).toHaveCount(1);
  expect(await page.evaluate(() => document.documentElement.scrollHeight <= window.innerHeight)).toBe(true);
});
