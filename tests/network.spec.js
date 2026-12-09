// M1 acceptance 7-10: reads via the (mocked) GitHub Contents API, rate-limit fallback,
// refocus debounce, total failure. Never touches the real api.github.com.
const { test, expect } = require("@playwright/test");
const { mockGithub, mockRelativeCsv, stubFonts, newState, trackConsole, read } = require("./helpers");

test.beforeEach(async ({ page }) => { await stubFonts(page); });

const dirs = (s) => s.calls.filter((c) => c.kind === "dir");
const files = (s) => s.calls.filter((c) => c.kind === "file");
const settle = (page) => page.waitForTimeout(600);

test("AC7a first load: 1 directory call + 4 file calls, cached in hs_cache", async ({ page }) => {
  const s = newState();
  await mockGithub(page, s);
  const errors = trackConsole(page);
  await page.goto("./#/boards");
  await expect(page.locator("a.game")).toHaveCount(4);
  await settle(page);
  expect(dirs(s)).toHaveLength(1);
  expect(files(s).map((c) => c.name).sort()).toEqual(["games", "platforms", "players", "scores"]);
  expect(s.calls.filter((c) => c.kind === "other")).toEqual([]);
  expect(dirs(s)[0].url).toBe("https://api.github.com/repos/wonderdk/highsc0re/contents/data?ref=main");
  for (const f of files(s)) {
    expect(f.url).toBe(`https://api.github.com/repos/wonderdk/highsc0re/contents/data/${f.name}.csv?ref=main`);
    expect(f.accept).toContain("application/vnd.github.raw");
  }
  const cache = JSON.parse(await page.evaluate(() => localStorage.getItem("hs_cache")));
  expect(Object.keys(cache).sort()).toEqual(["games", "platforms", "players", "scores"]);
  expect(cache.scores.sha).toBe("sha-s1");
  expect(cache.scores.text).toBe(read("scores"));
  expect(errors).toEqual([]);
});

test("AC7b reload with only scores.csv sha changed: 1 directory call + 1 file call", async ({ page }) => {
  const s = newState();
  await mockGithub(page, s);
  await page.goto("./#/boards");
  await expect(page.locator("a.game")).toHaveCount(4);
  await settle(page);
  s.calls.length = 0;
  s.shas.scores = "sha-s2";
  s.texts.scores = read("scores") + "s_new0000001,tetris-gb,ass,300000,300000,2026-12-01,,d_x,2026-12-01T12:00:00Z\n";
  await page.reload();
  await expect(page.locator("a.game", { hasText: "TETRIS" })).toContainText("300000");
  await settle(page);
  expect(dirs(s)).toHaveLength(1);
  expect(files(s).map((c) => c.name)).toEqual(["scores"]);
});

test("AC7c reload with nothing changed: 1 directory call, 0 file calls", async ({ page }) => {
  const s = newState();
  await mockGithub(page, s);
  await page.goto("./#/boards");
  await expect(page.locator("a.game")).toHaveCount(4);
  await settle(page);
  s.calls.length = 0;
  await page.reload();
  await expect(page.locator("a.game")).toHaveCount(4); // rendered from cache
  await settle(page);
  expect(dirs(s)).toHaveLength(1);
  expect(files(s)).toHaveLength(0);
});

test("AC7d ?data= test hook makes no api.github.com calls and writes no cache", async ({ page }) => {
  const s = newState();
  await mockGithub(page, s);
  await page.goto("./?data=tests/fixtures#/boards");
  await expect(page.locator("a.game")).toHaveCount(4);
  await settle(page);
  expect(s.calls).toEqual([]);
  expect(await page.evaluate(() => localStorage.getItem("hs_cache"))).toBeNull();
});

test("AC8 directory 403 + X-RateLimit-Remaining 0: falls back to data/*.csv, renders, next refresh skips API", async ({ page }) => {
  const s = newState();
  const reset = Math.floor(Date.now() / 1000) + 3600;
  s.dirStatus = 403;
  s.dirHeaders = { "x-ratelimit-remaining": "0", "x-ratelimit-reset": String(reset) };
  await mockGithub(page, s);
  await mockRelativeCsv(page, s);
  await page.goto("./#/boards");
  await expect(page.locator("a.game")).toHaveCount(4);
  await expect(page.locator("a.game", { hasText: "TETRIS" })).toContainText("254300"); // fixture data came through the fallback
  await settle(page);
  expect(dirs(s)).toHaveLength(1);
  expect(files(s)).toHaveLength(0);
  expect([...s.rel].sort()).toEqual(["games", "platforms", "players", "scores"]);
  expect(await page.evaluate(() => localStorage.getItem("hs_ratelimit_until"))).toBe(String(reset * 1000));
  // Next refresh (reload): no api.github.com call at all, still renders.
  s.calls.length = 0;
  s.rel.length = 0;
  await page.reload();
  await expect(page.locator("a.game")).toHaveCount(4);
  await settle(page);
  expect(s.calls).toEqual([]);
  expect(s.rel.length).toBeGreaterThan(0); // used relative files instead
});

test("AC8b 429 on the directory call behaves the same", async ({ page }) => {
  const s = newState();
  s.dirStatus = 429;
  s.dirHeaders = { "x-ratelimit-remaining": "0", "x-ratelimit-reset": String(Math.floor(Date.now() / 1000) + 600) };
  await mockGithub(page, s);
  await mockRelativeCsv(page, s);
  await page.goto("./#/boards");
  await expect(page.locator("a.game")).toHaveCount(4);
  await page.reload();
  await expect(page.locator("a.game")).toHaveCount(4);
  await settle(page);
  expect(dirs(s)).toHaveLength(1); // only the first load hit the API
});

test("AC9 visibilitychange: 16s after last fetch refetches, 5s does not (also focus)", async ({ page }) => {
  const s = newState();
  await page.clock.install();
  await mockGithub(page, s);
  await page.goto("./#/boards");
  await expect(page.locator("a.game")).toHaveCount(4);
  await settle(page);
  expect(dirs(s)).toHaveLength(1);

  const fireVisibility = () => page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await page.clock.fastForward(5000);
  await fireVisibility();
  await settle(page);
  expect(dirs(s), "5s: no refetch").toHaveLength(1);

  await page.clock.fastForward(11000); // 16s since the load fetch
  await fireVisibility();
  await expect.poll(() => dirs(s).length).toBe(2);

  // the debounce restarts from that refetch: focus 5s later does nothing, 16s later refetches
  await settle(page);
  await page.clock.fastForward(5000);
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await settle(page);
  expect(dirs(s)).toHaveLength(2);
  await page.clock.fastForward(11000);
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect.poll(() => dirs(s).length).toBe(3);
});

test("AC10 every network call failing with no cache: readable error, not blank; retry works", async ({ page }) => {
  let up = false;
  await page.route("https://api.github.com/**", (r) => (up
    ? r.fulfill({ status: 500, body: "{}", headers: { "access-control-allow-origin": "*" } })
    : r.abort("failed")));
  await page.route(/\/data\/(platforms|games|players|scores)\.csv/, (r) => (up
    ? r.fulfill({ status: 200, body: read(r.request().url().match(/data\/([a-z]+)\.csv/)[1]) })
    : r.abort("failed")));
  await page.goto("./#/boards");
  await expect(page.locator("body")).toContainText("CAN'T LOAD SCORES");
  expect((await page.locator("body").innerText()).trim().length).toBeGreaterThan(10);
  await expect(page.locator("#retry")).toBeVisible();
  // also on a player deep link
  await page.goto("./#/player/jam");
  await page.reload();
  await expect(page.locator("body")).toContainText("CAN'T LOAD SCORES");
  // recovery: network back, tap TRY AGAIN
  up = true;
  await page.locator("#retry").click();
  await expect(page.locator("body")).not.toContainText("CAN'T LOAD SCORES");
  await expect(page.locator(".center.g-yellow")).toHaveText("JAM");
});

test("AC10b API errors (500) with no cache fall back to relative files", async ({ page }) => {
  const s = newState();
  s.dirStatus = 500;
  await mockGithub(page, s);
  await mockRelativeCsv(page, s);
  await page.goto("./#/boards");
  await expect(page.locator("a.game")).toHaveCount(4);
});

test("offline with a cache: page still renders from hs_cache", async ({ page }) => {
  const s = newState();
  await mockGithub(page, s);
  await page.goto("./#/boards");
  await expect(page.locator("a.game")).toHaveCount(4);
  await settle(page);
  await page.unroute("https://api.github.com/**");
  await page.route("https://api.github.com/**", (r) => r.abort("failed"));
  await page.route(/\/data\/.*\.csv/, (r) => r.abort("failed"));
  await page.reload();
  await expect(page.locator("a.game")).toHaveCount(4);
  await expect(page.locator("a.game", { hasText: "TETRIS" })).toContainText("254300");
});
