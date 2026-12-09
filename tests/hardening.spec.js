// Review-fix coverage: XSS, ?data= hook restrictions, no re-render on unchanged data,
// prototype-key routes, malformed score values. All network is mocked.
const { test, expect } = require("@playwright/test");
const { mockGithub, mockRelativeCsv, stubFonts, newState, trackConsole, read } = require("./helpers");

test.beforeEach(async ({ page }) => { await stubFonts(page); });

const settle = (page) => page.waitForTimeout(600);
const dirs = (s) => s.calls.filter((c) => c.kind === "dir");
const files = (s) => s.calls.filter((c) => c.kind === "file");

test("XSS: hostile ids and titles are rendered as literal text, never as markup", async ({ page }) => {
  const errors = trackConsole(page);
  await page.goto("./?data=tests/fixtures-xss#/boards");
  const game = page.locator("a.game");
  await expect(game).toHaveCount(1);
  const check = async (where) => {
    expect(await page.evaluate(() => window.__xss), where + ": onerror must not run").toBeUndefined();
    expect(await page.locator("#app img").count(), where + ": no injected <img>").toBe(0);
    expect(await page.locator("#app b").count(), where + ": no injected <b>").toBe(0);
  };
  await check("boards list");
  await expect(game).toContainText(/<b>BOLD<\/b> GAME/i); // literal text
  // board
  await game.click();
  await expect(page.locator("table.board")).toBeVisible();
  await check("board");
  await expect(page.locator(".head .g-game")).toContainText(/<b>BOLD<\/b> GAME/i);
  await expect(page.locator("table.board tbody tr")).toHaveCount(1);
  await expect(page.locator("table.board tbody tr")).toContainText(/<b>JAM<\/b>/i);
  // player page via the link on the board
  await page.locator("table.board tbody tr a").click();
  await expect(page.locator(".center.g-yellow")).toContainText(/<b>JAM<\/b>/i);
  await check("player page");
  await expect(page.locator("a.run")).toHaveCount(2); // best + all runs
  // board with the hostile player highlighted, and a direct deep link to the hostile ids
  await page.locator("a.run").first().click();
  await check("board via player link");
  await page.waitForTimeout(300);
  expect(errors).toEqual([]);
});

for (const evil of ["https://evil.example/x", "//evil.example/x", "http://evil.example/x"]) {
  test(`?data=${evil} is ignored and makes no request to evil.example`, async ({ page }) => {
    const hits = [];
    page.on("request", (r) => { if (new URL(r.url()).hostname === "evil.example") hits.push(r.url()); });
    await page.route((u) => u.hostname === "evil.example", (r) => r.abort("failed"));
    const s = newState();
    await mockGithub(page, s);
    await mockRelativeCsv(page, s);
    await page.goto(`./?data=${encodeURIComponent(evil)}#/boards`);
    await expect(page.locator("a.game")).toHaveCount(4);
    await settle(page);
    expect(hits).toEqual([]);
    // override ignored => normal API path was used
    expect(dirs(s)).toHaveLength(1);
    expect(await page.evaluate(() => localStorage.getItem("hs_cache"))).not.toBeNull();
  });
  test(`?data=${evil} (raw, unencoded) is ignored`, async ({ page }) => {
    const hits = [];
    page.on("request", (r) => { if (new URL(r.url()).hostname === "evil.example") hits.push(r.url()); });
    await page.route((u) => u.hostname === "evil.example", (r) => r.abort("failed"));
    const s = newState();
    await mockGithub(page, s);
    await page.goto(`./?data=${evil}#/boards`);
    await expect(page.locator("a.game")).toHaveCount(4);
    await settle(page);
    expect(hits).toEqual([]);
  });
}

test("?data=../x style traversal is ignored (strict relative pattern)", async ({ page }) => {
  const s = newState();
  await mockGithub(page, s);
  await page.goto("./?data=..%2F..%2Fetc#/boards");
  await expect(page.locator("a.game")).toHaveCount(4);
  expect(dirs(s)).toHaveLength(1);
});

test.describe("refetch with unchanged data", () => {
  test("keeps scroll position and does not re-render", async ({ page }) => {
    const s = newState();
    await page.clock.install();
    await mockGithub(page, s);
    await page.goto("./#/boards/super-mario-bros-3-nes");
    await expect(page.locator("table.board tbody tr")).toHaveCount(25);
    await settle(page);
    expect(dirs(s)).toHaveLength(1);
    const main = page.locator(".fixed .main");
    await main.evaluate((el) => { el.scrollTop = 300; window.__tbl = document.querySelector("table.board"); });
    const before = await main.evaluate((el) => el.scrollTop);
    expect(before).toBeGreaterThan(100);
    s.calls.length = 0;
    await page.clock.fastForward(16000);
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    await expect.poll(() => dirs(s).length).toBe(1);
    await settle(page);
    expect(files(s)).toHaveLength(0);
    expect(await main.evaluate((el) => el.scrollTop)).toBe(before);
    expect(await page.evaluate(() => window.__tbl === document.querySelector("table.board") && window.__tbl.isConnected)).toBe(true);
  });

  test("changed data re-renders but keeps scroll position", async ({ page }) => {
    const s = newState();
    await page.clock.install();
    await mockGithub(page, s);
    await page.goto("./#/boards/super-mario-bros-3-nes");
    await expect(page.locator("table.board tbody tr")).toHaveCount(25);
    await settle(page);
    const main = page.locator(".fixed .main");
    await main.evaluate((el) => { el.scrollTop = 300; });
    const before = await main.evaluate((el) => el.scrollTop);
    s.shas.scores = "sha-s2";
    s.texts.scores = read("scores") + "s_new0000002,super-mario-bros-3-nes,ass,1000,1000,2026-12-01,,d_x,2026-12-01T12:00:00Z\n";
    await page.clock.fastForward(16000);
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    await expect(page.locator("table.board tbody tr")).toHaveCount(26);
    expect(await main.evaluate((el) => el.scrollTop)).toBe(before);
  });
});

test.describe("unknown / prototype-key routes", () => {
  for (const hash of ["#/player/constructor", "#/player/__proto__", "#/player/toString", "#/boards/constructor", "#/boards/__proto__"]) {
    test(`${hash} shows NOT FOUND`, async ({ page }) => {
      const errors = trackConsole(page);
      await page.goto("./?data=tests/fixtures" + hash);
      await expect(page.locator("body")).toContainText("NOT FOUND");
      await expect(page.locator("a.btn", { hasText: /back to boards/i })).toBeVisible();
      expect(errors).toEqual([]);
    });
  }
});

test("scores with an empty or non-numeric value are not shown", async ({ page }) => {
  const s = newState();
  s.texts.scores = read("scores").trimEnd() + "\n" + [
    "s_empty00001,tetris-gb,jam,,,2026-12-01,,d_x,2026-12-01T12:00:00Z",
    "s_nan0000001,tetris-gb,jam,12abc,12abc,2026-12-02,,d_x,2026-12-02T12:00:00Z",
    "s_neg0000001,tetris-gb,jam,-5,-5,2026-12-03,,d_x,2026-12-03T12:00:00Z",
    "s_dec0000001,tetris-gb,jam,1.5,1.5,2026-12-04,,d_x,2026-12-04T12:00:00Z",
    "s_huge000001,tetris-gb,jam,12345678901,12345678901,2026-12-05,,d_x,2026-12-05T12:00:00Z",
  ].join("\n") + "\n";
  await mockGithub(page, s);
  await page.goto("./#/boards/tetris-gb");
  await expect(page.locator("table.board tbody tr")).toHaveCount(6); // only the 6 valid fixture runs
  const scores = (await page.locator("table.board tbody tr td:nth-child(2)").allInnerTexts()).map((x) => x.trim());
  expect(scores).not.toContain("000000");
  expect(scores.join(" ")).not.toMatch(/12345678901|000005|000001/);
  expect(scores[0]).toBe("254300");
  // player page too: JAM has 2 valid Tetris runs, plus Dr. Mario/SMB/SMB3 runs
  await page.goto("./#/player/jam");
  const jamValid = read("scores").split("\n").filter((l) => l.includes(",jam,")).length;
  const games = 4; // JAM has runs in all 4 games: 4 bests + every valid run
  await expect(page.locator("a.run")).toHaveCount(games + jamValid);
  expect(await page.locator("a.run small", { hasText: /^2026-12-0[1-5]$/ }).count()).toBe(0);
});
