// M1 acceptance 1-6, 11 (UI behaviour). Data comes from tests/fixtures via the ?data= hook.
const { test, expect } = require("@playwright/test");
const { board, ordinal, pad, parseCsv, read, stubFonts, trackConsole } = require("./helpers");

const URL_BASE = "./?data=tests/fixtures";
const GAMES_ORDER = ["dr-mario-gb", "tetris-gb", "super-mario-bros-nes", "super-mario-bros-3-nes"];

test.beforeEach(async ({ page }) => { await stubFonts(page); });

async function open(page, hash) {
  await page.goto(URL_BASE + hash);
  await expect(page.locator("#app .top")).toBeVisible();
  await page.waitForFunction(() => !document.querySelector(".status.g-cyan")); // past LOADING...
}

test.describe("AC1 boards list", () => {
  test("lists active-platform games with tag, title, #1 score and initials; default route is boards", async ({ page }) => {
    const errors = trackConsole(page);
    await page.goto(URL_BASE); // no hash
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
      const [tag, title, score, name] = expectTop[GAMES_ORDER[i]];
      for (const part of [tag, title, score, name]) expect(text).toContain(part);
      await expect(games.nth(i)).toHaveAttribute("href", new RegExp("#/boards/" + GAMES_ORDER[i]));
    }
    expect(errors).toEqual([]);
  });

  test("SMS and SNES do not appear anywhere (filter chips or list)", async ({ page }) => {
    await open(page, "#/boards");
    const chips = (await page.locator(".chips[role=group] .chip").allInnerTexts()).map((s) => s.trim());
    expect(chips).toEqual(["ALL", "GB", "NES"]);
    const body = await page.locator("body").innerText();
    expect(body).not.toMatch(/\bSMS\b|\bSNES\b/);
  });
});

test.describe("AC2 chips filter, board table", () => {
  test("platform chips filter the list; tapping a game opens #/boards/<id>", async ({ page }) => {
    await open(page, "#/boards");
    await page.locator(".chip", { hasText: /^NES$/ }).click();
    await expect(page.locator("a.game")).toHaveCount(2);
    await expect(page.locator("a.game")).toContainText([/Super Mario Bros\.\s/i, /Super Mario Bros\. 3/i]);
    await page.locator(".chip", { hasText: /^GB$/ }).click();
    await expect(page.locator("a.game")).toHaveCount(2);
    await expect(page.locator("a.game").first()).toContainText(/dr\. mario/i);
    await page.locator(".chip", { hasText: /^ALL$/ }).click();
    await expect(page.locator("a.game")).toHaveCount(4);
    await page.locator("a.game", { hasText: /tetris/i }).click();
    await expect.poll(() => page.evaluate(() => location.hash)).toMatch(/^#\/boards\/tetris-gb/);
    await expect(page.locator("table.board")).toBeVisible();
  });

  test("25-run board: headers SCORE/NAME only, all runs, ordinals, sorted, repeated initials", async ({ page }) => {
    await open(page, "#/boards/super-mario-bros-3-nes");
    const headers = (await page.locator("table.board th").allInnerTexts()).map((s) => s.trim());
    expect(headers).toEqual(["", "SCORE", "NAME"]); // rank column has no header
    const rows = page.locator("table.board tbody tr");
    await expect(rows).toHaveCount(25);
    const cells = await rows.evaluateAll((trs) => trs.map((tr) => [...tr.children].map((td) => td.innerText.trim())));
    const expected = board("super-mario-bros-3-nes");
    expect(expected).toHaveLength(25);
    const players = Object.fromEntries(parseCsv(read("players")).map((p) => [p.id, p.name]));
    cells.forEach((c, i) => {
      expect(c[0]).toBe(ordinal(i + 1));
      expect(c[1]).toBe(pad(expected[i].value));
      expect(c[2]).toBe(players[expected[i].player_id]);
    });
    const ranks = cells.map((c) => c[0]);
    for (const r of ["1ST", "2ND", "3RD", "4TH", "11TH", "12TH", "13TH", "21ST", "22ND", "23RD"]) expect(ranks).toContain(r);
    const values = cells.map((c) => Number(c[1]));
    expect(values).toEqual([...values].sort((a, b) => b - a));
    // Same initials appear more than once (JAM is 1ST and 3RD)
    expect(cells[0][2]).toBe("JAM");
    expect(cells[2][2]).toBe("JAM");
    expect(cells.filter((c) => c[2] === "JAM").length).toBeGreaterThan(1);
  });
});

test("AC2b 25-run board scrolls; title, header and INSERT COIN stay visible; no horizontal scroll", async ({ page }) => {
  await open(page, "#/boards/super-mario-bros-3-nes");
  const main = page.locator(".fixed .main");
  const m = await main.evaluate((el) => ({ sh: el.scrollHeight, ch: el.clientHeight }));
  expect(m.sh).toBeGreaterThan(m.ch); // it scrolls
  await main.evaluate((el) => { el.scrollTop = el.scrollHeight; });
  await expect.poll(() => main.evaluate((el) => el.scrollTop)).toBeGreaterThan(100);
  const vh = page.viewportSize().height;
  const inView = async (loc) => {
    const b = await loc.boundingBox();
    expect(b, "element has a box").not.toBeNull();
    expect(b.y).toBeGreaterThanOrEqual(-0.5);
    expect(b.y + b.height).toBeLessThanOrEqual(vh + 0.5);
  };
  await inView(page.locator(".head .g-game"));
  await inView(page.locator("table.board th", { hasText: "SCORE" }));
  await inView(page.locator("table.board th", { hasText: "NAME" }));
  await inView(page.locator("a.btn", { hasText: "INSERT COIN" }));
  await expect(page.locator("table.board tbody tr").last()).toContainText("25TH");
  await inView(page.locator("table.board tbody tr").last());
  const hb = await page.locator("table.board th", { hasText: "SCORE" }).boundingBox();
  const lb = await page.locator("table.board tbody tr").last().boundingBox();
  expect(hb.y).toBeLessThan(lb.y);
  const noHScroll = await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth && document.body.scrollWidth <= window.innerWidth);
  expect(noHScroll).toBe(true);
});

test("AC3 tie: earlier played_at ranks higher (Dr. Mario 88000)", async ({ page }) => {
  await open(page, "#/boards/dr-mario-gb");
  const rows = await page.locator("table.board tbody tr").evaluateAll((trs) => trs.map((tr) => [...tr.children].map((td) => td.innerText.trim())));
  expect(rows.slice(0, 3)).toEqual([
    ["1ST", "099000", "JAM"],
    ["2ND", "088000", "SKC"], // played 2026-11-20
    ["3RD", "088000", "MDS"], // played 2026-11-25
  ]);
});

test("AC4 zero-padding: 460290 and 51440 shows 051440", async ({ page }) => {
  await open(page, "#/boards/super-mario-bros-3-nes");
  const scores = (await page.locator("table.board tbody tr td:nth-child(2)").allInnerTexts()).map((s) => s.trim());
  expect(scores).toContain("460290");
  expect(scores).toContain("051440");
  await expect(page.locator("table.board tbody tr", { hasText: "051440" })).toContainText("16TH");
  expect(new Set(scores.map((s) => s.length)).size).toBe(1);
});

test.describe("AC5 GAME n/N control", () => {
  test("cycles through all games, updates the hash, wraps", async ({ page }) => {
    await open(page, "#/boards/tetris-gb");
    const counter = page.locator(".ctrl span");
    await expect(counter).toHaveText("GAME 2/4");
    await page.locator('a[aria-label="NEXT GAME"]').click();
    await expect.poll(() => page.evaluate(() => location.hash)).toMatch(/^#\/boards\/super-mario-bros-nes/);
    await expect(counter).toHaveText("GAME 3/4");
    await expect(page.locator(".head .g-game")).toHaveText("SUPER MARIO BROS.", { useInnerText: true });
    await page.locator('a[aria-label="NEXT GAME"]').click();
    await expect(counter).toHaveText("GAME 4/4");
    await page.locator('a[aria-label="NEXT GAME"]').click(); // wraps
    await expect.poll(() => page.evaluate(() => location.hash)).toMatch(/^#\/boards\/dr-mario-gb/);
    await expect(counter).toHaveText("GAME 1/4");
    await page.locator('a[aria-label="PREVIOUS GAME"]').click(); // wraps back
    await expect.poll(() => page.evaluate(() => location.hash)).toMatch(/^#\/boards\/super-mario-bros-3-nes/);
    await expect(counter).toHaveText("GAME 4/4");
  });

  test("cycles only through the filtered games when a platform filter is active", async ({ page }) => {
    await open(page, "#/boards");
    await page.locator(".chip", { hasText: /^NES$/ }).click();
    await page.locator('a.game[href*="/boards/super-mario-bros-nes"]').click();
    const counter = page.locator(".ctrl span");
    await expect(counter).toHaveText("GAME 1/2");
    await page.locator('a[aria-label="NEXT GAME"]').click();
    await expect(counter).toHaveText("GAME 2/2");
    await expect.poll(() => page.evaluate(() => location.hash)).toMatch(/^#\/boards\/super-mario-bros-3-nes/);
    await page.locator('a[aria-label="NEXT GAME"]').click();
    await expect.poll(() => page.evaluate(() => location.hash)).toMatch(/^#\/boards\/super-mario-bros-nes/);
    expect(await page.evaluate(() => location.hash)).not.toMatch(/tetris|dr-mario/);
  });
});

test.describe("AC6 player filter and player page", () => {
  test("player chip highlights that player's rows only", async ({ page }) => {
    await open(page, "#/boards/super-mario-bros-3-nes");
    const jamRuns = board("super-mario-bros-3-nes").filter((s) => s.player_id === "jam").length;
    expect(jamRuns).toBeGreaterThan(1);
    await page.locator(".head .chip", { hasText: /^JAM$/ }).click();
    await expect.poll(() => page.evaluate(() => location.hash)).toContain("player=jam");
    const hl = page.locator("table.board tbody tr.hl");
    await expect(hl).toHaveCount(jamRuns);
    for (const t of await hl.locator("td:nth-child(3)").allInnerTexts()) expect(t.trim()).toBe("JAM");
    await expect(page.locator("table.board tbody tr")).toHaveCount(25);
    await page.locator(".head .chip", { hasText: /^SKC$/ }).click();
    const skcRuns = board("super-mario-bros-3-nes").filter((s) => s.player_id === "skc").length;
    await expect(page.locator("table.board tbody tr.hl")).toHaveCount(skcRuns);
    await page.locator(".head .chip", { hasText: /^SKC$/ }).click();
    await expect(page.locator("table.board tbody tr.hl")).toHaveCount(0);
  });

  for (const pid of ["jam", "skc", "mds", "ass"]) {
    test(`#/player/${pid}: best per game with board rank, then all runs newest first`, async ({ page }) => {
      await open(page, "#/player/" + pid);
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
      const gotBests = runs.slice(0, bests.length);
      for (const b of bests) {
        const hit = gotBests.find((r) => r.title.toUpperCase() === b.title);
        expect(hit, "best row for " + b.title).toBeTruthy();
        expect(hit.v).toBe(pad(b.value, b.w));
        expect(hit.rank).toBe(b.rank);
      }
      const all = runs.slice(bests.length);
      const dates = all.map((r) => r.sub);
      expect(dates).toEqual([...dates].sort().reverse());
      expect(all.map((r) => Number(r.v)).sort((a, b) => a - b)).toEqual(mine.map((s) => Number(s.value)).sort((a, b) => a - b));
    });
  }
});

test.describe("AC11 uppercase, no horizontal scroll, 44px targets", () => {
  for (const hash of ["#/boards", "#/boards/super-mario-bros-3-nes", "#/boards/dr-mario-gb", "#/player/jam", "#/play", "#/boards/nope"]) {
    test(`route ${hash}`, async ({ page }) => {
      await open(page, hash);
      const text = await page.locator("body").innerText();
      expect(text.trim().length).toBeGreaterThan(0);
      expect(text).toBe(text.toUpperCase());
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
      const small = await page.evaluate(() => {
        const out = [];
        document.querySelectorAll("a, button, input, select, textarea, [role=button], [tabindex]").forEach((el) => {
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

test("empty state: games with no scores show NO SCORES YET (shipped seed data)", async ({ page }) => {
  await page.goto("./?data=data#/boards");
  await expect(page.locator("a.game")).toHaveCount(4);
  await expect(page.locator("a.game").first()).toContainText("NO SCORES YET");
  await page.goto("./?data=data#/boards/tetris-gb");
  await expect(page.locator("body")).toContainText("NO SCORES YET");
  await expect(page.locator("a.btn", { hasText: "INSERT COIN" })).toBeVisible();
});
