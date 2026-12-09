// The all-games list (#/boards) and the player page: still read-only pages around the front page.
// Data comes from tests/fixtures via the ?data= hook (honoured only on localhost).
const { test, expect } = require("@playwright/test");
const { board, ordinal, pad, parseCsv, read, stubFonts, trackConsole } = require("./helpers");

const URL_BASE = "./?data=tests/fixtures";
const GAMES_ORDER = ["super-mario-bros-nes", "super-mario-bros-3-nes", "tetris-gb", "dr-mario-gb"]; // by `sort`

test.beforeEach(async ({ page }) => { await stubFonts(page); });

async function open(page, hash, wait = ".top") {
  await page.goto(URL_BASE + hash);
  await expect(page.locator(wait).first()).toBeVisible();
  await page.waitForFunction(() => !document.querySelector(".status.g-cyan")); // past LOADING...
}

test.describe("#/boards list", () => {
  test("lists active-platform games in sort order with tag, title, #1 score and initials", async ({ page }) => {
    const errors = trackConsole(page);
    await open(page, "#/boards", "a.game");
    const games = page.locator("a.game");
    await expect(games).toHaveCount(4);
    const expectTop = {
      "dr-mario-gb": ["GB", "DR. MARIO", "099000", "JAM"],
      "tetris-gb": ["GB", "TETRIS", "254300", "SKC"],
      "super-mario-bros-nes": ["NES", "SUPER MARIO BROS.", "120000", "JAM"],
      "super-mario-bros-3-nes": ["NES", "SUPER MARIO BROS. 3", "460290", "JAM"],
    };
    for (let i = 0; i < 4; i++) {
      const text = (await games.nth(i).innerText()).replace(/\s+/g, " ");
      for (const part of expectTop[GAMES_ORDER[i]]) expect(text).toContain(part);
      await expect(games.nth(i)).toHaveAttribute("href", "#/boards/" + GAMES_ORDER[i]);
    }
    expect(errors).toEqual([]);
  });

  test("SMS and SNES do not appear (chips or list); there is no player filter on the board any more", async ({ page }) => {
    await open(page, "#/boards", "a.game");
    const chips = (await page.locator(".chips[role=group] .chip").allInnerTexts()).map((s) => s.trim());
    expect(chips).toEqual(["ALL", "GB", "NES"]);
    expect(await page.locator("body").innerText()).not.toMatch(/\bSMS\b|\bSNES\b/);
  });

  test("platform chips filter the list; tapping a game opens it on the front page", async ({ page }) => {
    await open(page, "#/boards", "a.game");
    await page.locator(".chip", { hasText: /^NES$/ }).click();
    await expect(page.locator("a.game")).toHaveCount(2);
    await page.locator(".chip", { hasText: /^GB$/ }).click();
    await expect(page.locator("a.game")).toHaveCount(2);
    await expect(page.locator("a.game").first()).toContainText(/tetris/i);
    await page.locator(".chip", { hasText: /^ALL$/ }).click();
    await expect(page.locator("a.game")).toHaveCount(4);
    await page.locator("a.game", { hasText: /tetris/i }).click();
    await expect.poll(() => page.evaluate(() => location.hash)).toBe("#/boards/tetris-gb");
    await expect(page.locator(".bezel")).toBeVisible();
    await expect(page.locator(".tab.on .lbl")).toHaveText(/tetris/i);
  });

  test("player chips link to the player pages", async ({ page }) => {
    await open(page, "#/boards", "a.game");
    await page.locator(".chips a.chip", { hasText: /^SKC$/ }).click();
    await expect.poll(() => page.evaluate(() => location.hash)).toBe("#/player/skc");
  });
});

test.describe("player page", () => {
  for (const pid of ["jam", "skc", "mds", "ass"]) {
    test(`#/player/${pid}: best per game with board rank, then all runs newest first`, async ({ page }) => {
      await open(page, "#/player/" + pid, ".run");
      const games = parseCsv(read("games"));
      const mine = parseCsv(read("scores")).filter((s) => s.player_id === pid);
      const bests = [];
      for (const g of games) {
        const b = board(g.id);
        const idx = b.findIndex((r) => r.player_id === pid);
        if (idx >= 0) bests.push({ title: g.title.toUpperCase(), value: b[idx].value, rank: ordinal(idx + 1), w: Math.max(6, ...b.map((r) => String(r.value).length)) });
      }
      await expect(page.locator(".center.g-yellow")).toHaveText(pid.toUpperCase());
      const runs = await page.locator("a.run").evaluateAll((els) => els.map((e) => ({
        title: e.querySelector(".t").childNodes[0].textContent.trim(),
        sub: (e.querySelector(".t small") || {}).textContent || "",
        v: e.querySelector(".v").childNodes[0].textContent.trim(),
        rank: (e.querySelector(".v small") || {}).textContent || "",
      })));
      expect(runs).toHaveLength(bests.length + mine.length);
      for (const b of bests) {
        const hit = runs.slice(0, bests.length).find((r) => r.title.toUpperCase() === b.title);
        expect(hit, "best row for " + b.title).toBeTruthy();
        expect(hit.v).toBe(pad(b.value, b.w));
        expect(hit.rank).toBe(b.rank);
      }
      const dates = runs.slice(bests.length).map((r) => r.sub);
      expect(dates).toEqual([...dates].sort().reverse());
    });
  }

  test("every run links to its game on the front page", async ({ page }) => {
    await open(page, "#/player/jam", ".run");
    const hrefs = await page.locator("a.run").evaluateAll((els) => els.map((e) => e.getAttribute("href")));
    for (const h of hrefs) expect(h).toMatch(/^#\/boards\/[a-z0-9-]+$/);
  });
});

test.describe("uppercase, no horizontal scroll, 44px targets on the list pages", () => {
  for (const hash of ["#/boards", "#/player/jam", "#/boards/nope", "#/player/constructor"]) {
    test(`route ${hash}`, async ({ page }) => {
      await open(page, hash);
      const text = await page.locator("body").innerText();
      expect(text.trim().length).toBeGreaterThan(0);
      expect(text).toBe(text.toUpperCase());
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
      const small = await page.evaluate(() => {
        const out = [];
        document.querySelectorAll("a, button, input, select, textarea").forEach((el) => {
          const r = el.getBoundingClientRect();
          if (r.width === 0 && r.height === 0) return;
          if (r.height < 43.99) out.push(el.outerHTML.slice(0, 80) + " h=" + r.height);
        });
        return out;
      });
      expect(small).toEqual([]);
    });
  }
});

test("empty state: a data set with games but no scores shows NO SCORES YET on the board; the list shows no #1", async ({ page }) => {
  const { mockGithub, newState } = require("./helpers");
  const st = newState();
  st.texts.scores = "id,game_id,player_id,value,display,played_at,note,device,created_at\n";
  await mockGithub(page, st);
  await page.goto("./#/boards");
  await expect(page.locator("a.game")).toHaveCount(4);
  await expect(page.locator("a.game").first()).toContainText(/no scores yet/i);
  await page.goto("./#/boards/tetris-gb");
  await expect(page.locator(".bezel")).toBeVisible();
  await expect(page.locator(".scroll")).toContainText(/no scores yet/i);
  await expect(page.locator("[data-act=openSheet]")).toBeVisible();
});
