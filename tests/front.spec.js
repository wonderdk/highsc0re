// M3 acceptance 1-6 and 11-18: the front page is the scoreboard.
// Fixtures are mocked through page.route; the newest fixture score is on tetris-gb.
const { test, expect } = require("@playwright/test");
const fs = require("fs");
const path = require("path");
const { board, ordinal, pad, read, parseCsv, mockGithub, stubFonts, newState, trackConsole, bootFront, swipe, current, boardRows } = require("./helpers");

test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });
test.beforeEach(async ({ page }) => { await stubFonts(page); });

const ORDER = ["Super Mario Bros.", "Super Mario Bros. 3", "Tetris", "Dr. Mario"];
const html = fs.readFileSync(path.join(__dirname, "..", "index.html"), "utf8");
const titleOf = async (page) => (await current(page)).title;

test.describe("1 initial board", () => {
  test("#/ opens on Tetris (centred tab and dot agree); also with an empty hash", async ({ page }) => {
    const { errors } = await bootFront(page, { hash: "#/" });
    expect(await current(page)).toMatchObject({ title: "Tetris", dot: 2, game: "#9bdc3a" });
    await expect(page.locator(".tab.on")).toHaveAttribute("aria-current", "true");
    await page.goto("./");
    await page.locator(".bezel").waitFor();
    expect((await current(page)).title).toBe("Tetris");
    expect(errors).toEqual([]);
  });

  test("with the newest score on SMB3, #/ opens on SMB3", async ({ page }) => {
    const s = newState();
    s.texts.scores = read("scores") + "s_newest0001,super-mario-bros-3-nes,ass,1000,1000,2026-12-08,,d_x,2026-12-08T12:00:00Z\n";
    await bootFront(page, { state: s });
    expect(await current(page)).toMatchObject({ title: "Super Mario Bros. 3", dot: 1 });
  });

  test("a pending row counts as the newest score", async ({ page }) => {
    const row = { id: "s_pend000001", game_id: "dr-mario-gb", player_id: "jam", value: "5", display: "5", played_at: "2026-12-08", note: "", device: "d_x", created_at: new Date().toISOString() };
    const { seedLocalStorage } = require("./helpers");
    await seedLocalStorage(page, { hs_pending: [{ file: "scores", at: Date.now(), row }] });
    await bootFront(page);
    expect((await current(page)).title).toBe("Dr. Mario");
  });

  test("with no scores at all it opens on the first game by sort (SMB)", async ({ page }) => {
    const s = newState();
    s.texts.scores = "id,game_id,player_id,value,display,played_at,note,device,created_at\n";
    await bootFront(page, { state: s });
    expect(await current(page)).toMatchObject({ title: "Super Mario Bros.", dot: 0 });
    await expect(page.locator(".scroll")).toContainText(/no scores yet/i);
    await expect(page.locator("[data-act=openSheet]")).toBeVisible();
  });

  test("the first game by sort wins even when sort order differs from row order", async ({ page }) => {
    const s = newState();
    s.texts.scores = "id,game_id,player_id,value,display,played_at,note,device,created_at\n";
    s.texts.games = [
      "id,platform_id,title,score_type,theme,icon,sort,notes,created_at",
      "tetris-gb,gb,Tetris,points,dmg,lblock,30,,2026-12-09T00:00:00Z",
      "super-mario-bros-nes,nes,Super Mario Bros.,points,sky,brick,10,,2026-12-09T00:00:00Z",
      "dr-mario-gb,gb,Dr. Mario,points,pink,pill,5,,2026-12-09T00:00:00Z",
    ].join("\n") + "\n";
    await bootFront(page, { state: s });
    expect((await current(page)).title).toBe("Dr. Mario");
  });

  test("#/boards/dr-mario-gb opens on Dr. Mario", async ({ page }) => {
    await bootFront(page, { hash: "#/boards/dr-mario-gb" });
    expect(await current(page)).toMatchObject({ title: "Dr. Mario", dot: 3, game: "#ff5fd2" });
  });

  test("#/boards/<inactive or unknown> shows NOT FOUND", async ({ page }) => {
    await bootFront(page, { hash: "#/boards/nope-sms", wait: ".status" });
    await expect(page.locator("body")).toContainText("NOT FOUND");
  });
});

test.describe("2 order and wrap", () => {
  test("next from SMB visits SMB, SMB3, Tetris, Dr. Mario, SMB; prev goes the other way", async ({ page }) => {
    await bootFront(page, { hash: "#/boards/super-mario-bros-nes" });
    const seen = [await titleOf(page)];
    for (let i = 0; i < 4; i++) { await page.locator("[data-act=next]").click(); seen.push(await titleOf(page)); }
    expect(seen).toEqual([...ORDER, ORDER[0]]);
    const back = [];
    for (let i = 0; i < 4; i++) { await page.locator("[data-act=prev]").click(); back.push(await titleOf(page)); }
    expect(back).toEqual([ORDER[3], ORDER[2], ORDER[1], ORDER[0]]);
    // the hash is not changed by the arrows
    expect(await page.evaluate(() => location.hash)).toBe("#/boards/super-mario-bros-nes");
  });

  test("a games.csv without icon/sort columns loads, keeps row order and shows the cart icon", async ({ page }) => {
    const s = newState();
    s.texts.games = [
      "id,platform_id,title,score_type,theme,notes,created_at",
      "tetris-gb,gb,Tetris,points,dmg,,2026-12-09T00:00:00Z",
      "super-mario-bros-nes,nes,Super Mario Bros.,points,sky,,2026-12-09T00:00:00Z",
      "dr-mario-gb,gb,Dr. Mario,points,pink,,2026-12-09T00:00:00Z",
    ].join("\n") + "\n";
    const { errors } = await bootFront(page, { state: s });
    const seen = [await titleOf(page)];
    for (let i = 0; i < 3; i++) { await page.locator("[data-act=next]").click(); seen.push(await titleOf(page)); }
    expect(seen).toEqual(["Tetris", "Super Mario Bros.", "Dr. Mario", "Tetris"]);
    const hrefs = await page.locator(".tab svg use").evaluateAll((els) => els.map((e) => e.getAttribute("href")));
    expect(hrefs).toEqual(["#i-cart", "#i-cart", "#i-cart"]);
    expect(errors).toEqual([]);
  });

  test("an unknown icon key falls back to cart; one game disables the arrows; two games show only the next", async ({ page }) => {
    const s = newState();
    s.texts.games = [
      "id,platform_id,title,score_type,theme,icon,sort,notes,created_at",
      "tetris-gb,gb,Tetris,points,dmg,banana,30,,2026-12-09T00:00:00Z",
    ].join("\n") + "\n";
    await bootFront(page, { state: s });
    expect(await page.locator(".tab svg use").getAttribute("href")).toBe("#i-cart");
    await expect(page.locator("[data-act=prev]")).toBeDisabled();
    await expect(page.locator("[data-act=next]")).toBeDisabled();
    expect(await page.locator(".dot").count()).toBe(1);
  });

  test("with 2 games the other tab is shown as a neighbour", async ({ page }) => {
    const s = newState();
    s.texts.games = read("games").split("\n").slice(0, 3).join("\n") + "\n"; // header + SMB + SMB3
    await bootFront(page, { state: s });
    const vis = await page.evaluate(() => [...document.querySelectorAll(".tab")].map((t) => ({ on: t.classList.contains("on"), far: t.classList.contains("far") })));
    expect(vis.filter((v) => v.on)).toHaveLength(1);
    expect(vis.filter((v) => v.far)).toHaveLength(0);
    await page.locator("[data-act=next]").click();
    await page.locator("[data-act=next]").click();
    expect((await current(page)).dot).toBe(0); // two steps round a 2-game strip: back where we started (SMB, the newest of the two)
  });
});

test.describe("3 swipe (real touch events)", () => {
  const bezelBox = async (page) => (await page.locator(".bezel").boundingBox());
  const startAt = async (page, dx) => { const b = await bezelBox(page); return { x: b.x + b.width / 2 - dx / 2, y: b.y + 24 }; };

  test("dx -120 dy 10 goes to the next game; dx +120 goes to the previous", async ({ page }) => {
    await bootFront(page, { hash: "#/boards/super-mario-bros-nes" });
    let from = await startAt(page, -120);
    await swipe(page, from, { x: from.x - 120, y: from.y + 10 });
    expect(await titleOf(page)).toBe("Super Mario Bros. 3");
    from = await startAt(page, 120);
    await swipe(page, from, { x: from.x + 120, y: from.y + 10 });
    expect(await titleOf(page)).toBe("Super Mario Bros.");
    from = await startAt(page, 120);
    await page.waitForTimeout(400);
    from = await startAt(page, 120);
    await swipe(page, from, { x: from.x + 120, y: from.y }); // wraps backwards
    expect(await titleOf(page)).toBe("Dr. Mario");
  });

  test("swiping on the score rows works too", async ({ page }) => {
    await bootFront(page, { hash: "#/boards/super-mario-bros-nes" });
    const r = await page.locator(".scroll").boundingBox();
    await swipe(page, { x: r.x + r.width / 2 + 60, y: r.y + 100 }, { x: r.x + r.width / 2 - 60, y: r.y + 105 });
    expect(await titleOf(page)).toBe("Super Mario Bros. 3");
  });

  test("dx -30 does nothing (too short)", async ({ page }) => {
    await bootFront(page, { hash: "#/boards/super-mario-bros-nes" });
    const from = await startAt(page, -30);
    await swipe(page, from, { x: from.x - 30, y: from.y });
    expect(await titleOf(page)).toBe("Super Mario Bros.");
    await swipe(page, from, { x: from.x - 49, y: from.y }); // just under the threshold
    expect(await titleOf(page)).toBe("Super Mario Bros.");
  });

  test("dx -60 dy -100 does nothing (vertical); the scroller scrolls instead", async ({ page }) => {
    await bootFront(page, { hash: "#/boards/super-mario-bros-3-nes" });
    const r = await page.locator(".scroll").boundingBox();
    const from = { x: r.x + r.width / 2 + 30, y: r.y + r.height - 40 };
    await swipe(page, from, { x: from.x - 60, y: from.y - 100 });
    expect(await titleOf(page)).toBe("Super Mario Bros. 3");
    await expect.poll(() => page.locator(".scroll").evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
    // dx just above 1.5 * dy is still not enough when dy is large
    await swipe(page, from, { x: from.x - 100, y: from.y - 80 });
    expect(await titleOf(page)).toBe("Super Mario Bros. 3");
  });

  test("a swipe never changes the hash, and is ignored while the sheet is open", async ({ page }) => {
    await bootFront(page, { hash: "#/boards/super-mario-bros-nes" });
    await page.locator("[data-act=openSheet]").click();
    await expect(page.locator(".sheet")).toBeVisible();
    const b = await bezelBox(page);
    const from = { x: b.x + b.width / 2 + 60, y: b.y + 24 };
    await swipe(page, from, { x: from.x - 120, y: from.y });
    expect(await titleOf(page)).toBe("Super Mario Bros.");
    expect(await page.evaluate(() => location.hash)).toBe("#/boards/super-mario-bros-nes");
  });
});

test.describe("3b swipe hardening", () => {
  const raw = async (page, points) => {
    const c = await page.context().newCDPSession(page);
    const [first, ...rest] = points;
    await c.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [first] });
    for (const p of rest) await c.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [p] });
    return c;
  };

  test("a swipe that starts within 24px of the screen edge is ignored (iOS back-swipe)", async ({ page }) => {
    await bootFront(page, { hash: "#/boards/super-mario-bros-nes" });
    const b = await page.locator(".bezel").boundingBox();
    const y = b.y + 24;
    for (const [x0, x1] of [[10, 160], [380, 230]]) {
      const c = await raw(page, [{ x: x0, y }, { x: (x0 + x1) / 2, y }, { x: x1, y }]);
      await c.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      await c.detach();
      await page.waitForTimeout(300);
      expect(await titleOf(page)).toBe("Super Mario Bros.");
    }
  });

  test("touchcancel drops the gesture", async ({ page }) => {
    await bootFront(page, { hash: "#/boards/super-mario-bros-nes" });
    const b = await page.locator(".bezel").boundingBox();
    const y = b.y + 24, x = b.x + b.width / 2 + 60;
    const c = await raw(page, [{ x, y }, { x: x - 60, y }, { x: x - 120, y }]);
    await c.send("Input.dispatchTouchEvent", { type: "touchCancel", touchPoints: [] });
    // a stray touchend afterwards (or the next gesture's end) must not reuse the cancelled start
    await c.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: 10, y }] });
    await c.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await c.detach();
    await page.waitForTimeout(300);
    expect(await titleOf(page)).toBe("Super Mario Bros.");
  });

  test(".bezel declares touch-action: pan-y", async ({ page }) => {
    await bootFront(page);
    expect(await page.locator(".bezel").evaluate((e) => getComputedStyle(e).touchAction)).toBe("pan-y");
  });
});

test.describe("5b strip accessibility", () => {
  test("only the current tab is focusable; neighbours are aria-hidden but still tappable", async ({ page }) => {
    await bootFront(page, { hash: "#/boards/super-mario-bros-3-nes" });
    const tabs = await page.locator(".tab").evaluateAll((els) => els.map((e) => ({ on: e.classList.contains("on"), idx: e.tabIndex, hidden: e.getAttribute("aria-hidden") })));
    for (const t of tabs) {
      expect(t.idx).toBe(t.on ? 0 : -1);
      expect(t.hidden).toBe(t.on ? "false" : "true");
    }
    await page.locator(".tab:not(.far):not(.on)").first().click();
    expect(await titleOf(page)).not.toBe("Super Mario Bros. 3");
  });

  test("the arrows name the game they go to, and the labels follow the board", async ({ page }) => {
    await bootFront(page, { hash: "#/boards/super-mario-bros-nes" });
    await expect(page.locator("[data-act=prev]")).toHaveAttribute("aria-label", "PREVIOUS GAME: Dr. Mario");
    await expect(page.locator("[data-act=next]")).toHaveAttribute("aria-label", "NEXT GAME: Super Mario Bros. 3");
    await page.locator("[data-act=next]").click();
    await expect(page.locator("[data-act=prev]")).toHaveAttribute("aria-label", "PREVIOUS GAME: Super Mario Bros.");
    await expect(page.locator("[data-act=next]")).toHaveAttribute("aria-label", "NEXT GAME: Tetris");
  });
});

test.describe("4 keyboard", () => {
  test("arrow keys change the board", async ({ page }) => {
    await bootFront(page, { hash: "#/boards/super-mario-bros-nes" });
    await page.keyboard.press("ArrowRight");
    expect(await titleOf(page)).toBe("Super Mario Bros. 3");
    await page.keyboard.press("ArrowLeft");
    await page.keyboard.press("ArrowLeft");
    expect(await titleOf(page)).toBe("Dr. Mario");
  });

  test("in the sheet's score field the arrows do not change the board (nor does the sheet at all)", async ({ page }) => {
    await bootFront(page, { hash: "#/boards/super-mario-bros-nes" });
    await page.locator("[data-act=openSheet]").click();
    await page.locator("#score").click();
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("ArrowLeft");
    expect(await titleOf(page)).toBe("Super Mario Bros.");
    await page.locator(".sheet .ttl").click(); // focus elsewhere in the sheet
    await page.keyboard.press("ArrowRight");
    expect(await titleOf(page)).toBe("Super Mario Bros.");
  });
});

test.describe("5 strip", () => {
  test("centred tab is bigger, neighbours dim, icons right, dots right, arrows 44px, --game follows", async ({ page }) => {
    await bootFront(page, { hash: "#/boards/super-mario-bros-3-nes" });
    const info = await page.evaluate(() => {
      const tabs = [...document.querySelectorAll(".tab")].map((t) => ({
        on: t.classList.contains("on"), far: t.classList.contains("far"),
        w: t.getBoundingClientRect().width, op: Number(getComputedStyle(t).opacity),
        icon: t.querySelector("svg use").getAttribute("href"), inlineSvg: !!t.querySelector("svg"),
        icW: t.querySelector("svg").getBoundingClientRect().width, title: t.querySelector(".lbl").textContent.trim(),
      }));
      return tabs;
    });
    expect(info.map((t) => t.icon)).toEqual(["#i-brick", "#i-three", "#i-lblock", "#i-pill"]);
    expect(info.every((t) => t.inlineSvg)).toBe(true);
    const on = info.find((t) => t.on);
    expect(on.title).toBe("Super Mario Bros. 3");
    expect(on.icW).toBeCloseTo(46, 0);
    const neighbours = info.filter((t) => !t.on && !t.far);
    expect(neighbours.length).toBe(2);
    for (const n of neighbours) {
      expect(n.op).toBeLessThanOrEqual(0.5);
      expect(n.w).toBeLessThan(on.w);
      expect(n.icW).toBeCloseTo(30, 0);
    }
    expect(await page.locator(".dot").count()).toBe(4);
    expect(await page.locator(".dot.on").count()).toBe(1);
    expect(await page.locator(".dot.on").evaluate((el) => [...el.parentNode.children].indexOf(el))).toBe(1);
    for (const sel of ["[data-act=prev]", "[data-act=next]"]) {
      const b = await page.locator(sel).boundingBox();
      expect(b.width).toBeGreaterThanOrEqual(43.99);
      expect(b.height).toBeGreaterThanOrEqual(43.99);
    }
  });

  test("--game on the bezel follows the theme of each game", async ({ page }) => {
    await bootFront(page, { hash: "#/boards/super-mario-bros-nes" });
    const seen = [];
    for (let i = 0; i < 4; i++) { seen.push((await current(page)).game); await page.locator("[data-act=next]").click(); }
    expect(seen).toEqual(["#6ad0ff", "#ff3b5c", "#9bdc3a", "#ff5fd2"]); // sky, red, dmg (Tetris), pink
    expect((await current(page)).game).toBe("#6ad0ff"); // wrapped back to SMB
    const glow = await page.locator(".bezel").evaluate((el) => getComputedStyle(el).getPropertyValue("--game-glow").trim());
    expect(glow).toBe("#1a8cff");
  });

  test("the tab strip slides (transform transition ~200 ms) and tapping a neighbour tab goes there", async ({ page }) => {
    await bootFront(page, { hash: "#/boards/super-mario-bros-nes" });
    const dur = await page.locator(".tab").first().evaluate((el) => getComputedStyle(el).transitionDuration);
    expect(dur.split(",").some((d) => Math.abs(parseFloat(d) - 0.2) < 0.01)).toBe(true);
    await page.locator(".tab:not(.on):not(.far)").first().click();
    expect(await titleOf(page)).toBe("Super Mario Bros. 3");
  });

  test("the centred tab label has at least 12px of padding inside the strip on every side", async ({ page }) => {
    await bootFront(page, { hash: "#/boards/super-mario-bros-nes" });
    await page.waitForTimeout(300);
    for (const hash of ["#/boards/super-mario-bros-nes", "#/boards/super-mario-bros-3-nes", "#/boards/dr-mario-gb", "#/boards/tetris-gb"]) {
      await page.evaluate((h) => { location.hash = h; }, hash);
      await page.waitForTimeout(350);
      const m = await page.evaluate(() => {
        const strip = document.querySelector(".strip").getBoundingClientRect();
        const l = document.querySelector(".tab.on .lbl").getBoundingClientRect();
        return { left: l.left - strip.left, right: strip.right - l.right, top: l.top - strip.top, bottom: strip.bottom - l.bottom };
      });
      for (const [side, v] of Object.entries(m)) expect(v, hash + " " + side).toBeGreaterThanOrEqual(12);
    }
  });
});

test.describe("6 navigation", () => {
  test("tapping a row opens the player page; back returns to the same board (not the newest)", async ({ page }) => {
    await bootFront(page, { hash: "#/" });
    await page.locator("[data-act=next]").click(); // Tetris -> Dr. Mario
    expect(await titleOf(page)).toBe("Dr. Mario");
    const first = page.locator(".scroll .tr").first();
    const id = await first.getAttribute("data-id");
    expect(id).toBe("s_drm0000002");
    await first.click();
    await expect.poll(() => page.evaluate(() => location.hash)).toBe("#/player/jam");
    await expect(page.locator(".center.g-yellow")).toHaveText(/jam/i);
    await page.goBack();
    await page.locator(".bezel").waitFor();
    expect(await titleOf(page)).toBe("Dr. Mario");
  });

  test("ALL opens #/boards; a game there opens #/boards/<id> on the front page; the logo goes to #/", async ({ page }) => {
    await bootFront(page, { hash: "#/boards/dr-mario-gb" });
    await page.locator("a.all").click();
    await expect.poll(() => page.evaluate(() => location.hash)).toBe("#/boards");
    await expect(page.locator("a.game")).toHaveCount(4);
    await page.locator("a.game", { hasText: /super mario bros\. 3/i }).click();
    await page.locator(".bezel").waitFor();
    await expect.poll(() => page.evaluate(() => location.hash)).toBe("#/boards/super-mario-bros-3-nes");
    expect(await titleOf(page)).toBe("Super Mario Bros. 3");
    await page.getByRole("link", { name: "HIGHSC0RE" }).click();
    await expect.poll(() => page.evaluate(() => location.hash)).toBe("#/");
    await page.locator(".bezel").waitFor();
  });

  test("#/play ends at #/", async ({ page }) => {
    await bootFront(page, { hash: "#/play" });
    expect(await page.evaluate(() => location.hash)).toBe("#/");
    expect((await current(page)).title).toBe("Tetris");
  });

  test("a player page link to a game opens that game on the front page", async ({ page }) => {
    await bootFront(page, { hash: "#/player/skc", wait: ".run" });
    await page.locator("a.run", { hasText: /dr\. mario/i }).first().click();
    await page.locator(".bezel").waitFor();
    expect((await current(page)).title).toBe("Dr. Mario");
  });
});

test.describe("board content (M1 checks on the new board)", () => {
  test("25-run board: all runs, ordinals, sorted, repeated initials, padding, tie order", async ({ page }) => {
    await bootFront(page, { hash: "#/boards/super-mario-bros-3-nes" });
    const rows = await boardRows(page);
    expect(rows).toHaveLength(25);
    const expected = board("super-mario-bros-3-nes");
    const players = Object.fromEntries(parseCsv(read("players")).map((p) => [p.id, p.name]));
    rows.forEach((c, i) => {
      expect(c[0]).toBe(ordinal(i + 1));
      expect(c[1]).toBe(pad(expected[i].value));
      expect(c[2]).toBe(players[expected[i].player_id]);
    });
    const ranks = rows.map((r) => r[0]);
    for (const r of ["1ST", "2ND", "3RD", "11TH", "12TH", "13TH", "21ST", "22ND", "23RD"]) expect(ranks).toContain(r);
    expect(rows.map((r) => r[2]).filter((n) => n === "JAM").length).toBeGreaterThan(1);
    expect(rows.find((r) => r[1] === "051440")[0]).toBe("16TH");
    const headers = (await page.locator(".thead span").allInnerTexts()).map((s) => s.trim());
    expect(headers).toEqual(["", "SCORE", "NAME"]);
    await expect(page.locator(".bezel h3")).toContainText(/high scores/i);
  });

  test("tie: earlier played_at ranks higher (Dr. Mario 88000)", async ({ page }) => {
    await bootFront(page, { hash: "#/boards/dr-mario-gb" });
    expect((await boardRows(page)).slice(0, 3)).toEqual([["1ST", "099000", "JAM"], ["2ND", "088000", "SKC"], ["3RD", "088000", "MDS"]]);
  });

  test("the 25-run board scrolls inside the bezel; the page does not; title, header and button stay visible", async ({ page }) => {
    await bootFront(page, { hash: "#/boards/super-mario-bros-3-nes" });
    const sc = page.locator(".scroll");
    const m = await sc.evaluate((el) => ({ sh: el.scrollHeight, ch: el.clientHeight }));
    expect(m.sh).toBeGreaterThan(m.ch);
    await sc.evaluate((el) => { el.scrollTop = el.scrollHeight; });
    await expect.poll(() => sc.evaluate((el) => el.scrollTop)).toBeGreaterThan(100);
    const vh = 844;
    for (const loc of [page.locator(".tab.on"), page.locator(".thead"), page.locator(".bezel h3"), page.locator("[data-act=openSheet]"), page.locator(".scroll .tr").last()]) {
      const b = await loc.boundingBox();
      expect(b.y).toBeGreaterThanOrEqual(-0.5);
      expect(b.y + b.height).toBeLessThanOrEqual(vh + 0.5);
    }
    expect(await page.evaluate(() => [window.scrollY, document.documentElement.scrollHeight <= window.innerHeight])).toEqual([0, true]);
  });

  test("score column widens for scores of more than 7 digits so nothing overflows", async ({ page }) => {
    const s = newState();
    s.texts.scores = read("scores") + "s_big00000001,tetris-gb,ass,9999999999,9999999999,2026-12-06,,d_x,2026-12-06T12:00:00Z\n";
    await bootFront(page, { state: s });
    const m = await page.evaluate(() => {
      const row = document.querySelector(".scroll .tr").getBoundingClientRect();
      const sc = document.querySelector(".scroll").getBoundingClientRect();
      return { l: row.left - sc.left, r: sc.right - row.right, txt: document.querySelector(".scroll .tr span:nth-child(2)").innerText, sw: document.documentElement.scrollWidth };
    });
    expect(m.txt.trim()).toBe("9999999999");
    expect(m.l).toBeGreaterThanOrEqual(12);
    expect(m.r).toBeGreaterThanOrEqual(12);
    expect(m.sw).toBeLessThanOrEqual(390);
    const cells = await page.locator(".scroll .tr").first().locator("span").evaluateAll((els) => els.map((e) => e.scrollWidth <= e.clientWidth + 1));
    expect(cells).toEqual([true, true, true]);
  });
});

test.describe("11 no clipped glow", () => {
  test("rows are 12px inside the scroller; no overflow between; sizes and colours by rank", async ({ page }) => {
    await bootFront(page, { hash: "#/boards/super-mario-bros-3-nes" });
    const r = await page.evaluate(() => {
      const sc = document.querySelector(".scroll"), scb = sc.getBoundingClientRect();
      const rows = [...sc.querySelectorAll(".tr")];
      const out = { margins: [], overflow: [], sizes: new Set(), colors: [] };
      rows.forEach((row, i) => {
        const b = row.getBoundingClientRect();
        out.margins.push(Math.min(b.left - scb.left, scb.right - b.right));
        for (let p = row.parentElement; p && p !== sc; p = p.parentElement) {
          const cs = getComputedStyle(p);
          if (cs.overflowX !== "visible" || cs.overflowY !== "visible") out.overflow.push(p.className);
        }
        out.sizes.add(getComputedStyle(row).fontSize);
        out.colors.push(getComputedStyle(row).color);
      });
      out.sizes = [...out.sizes];
      return out;
    });
    expect(Math.min(...r.margins)).toBeGreaterThanOrEqual(12);
    expect(r.overflow).toEqual([]);
    expect(r.sizes).toHaveLength(1);
    expect(r.colors[0]).toBe("rgb(255, 240, 74)");
    r.colors.slice(1, 10).forEach((c) => expect(c).toBe("rgb(79, 216, 255)"));
    r.colors.slice(10).forEach((c) => expect(c).toBe("rgb(111, 159, 191)"));
    expect(r.colors).toHaveLength(25);
  });

  test("every element with a visible text-shadow has a transparent background (front, sheet, initials)", async ({ page }) => {
    await bootFront(page, { hash: "#/boards/super-mario-bros-3-nes" });
    const scan = () => page.evaluate(() => {
      const bad = [];
      document.querySelectorAll("body *").forEach((el) => {
        const cs = getComputedStyle(el);
        if (cs.textShadow === "none") return;
        const r = el.getBoundingClientRect();
        if (!r.width || !r.height) return;
        if (!el.childNodes.length) return;
        const bg = cs.backgroundColor;
        if (bg !== "rgba(0, 0, 0, 0)" && bg !== "transparent") bad.push((el.className || el.tagName) + " " + bg);
      });
      return bad;
    });
    expect(await scan(), "front").toEqual([]);
    await page.locator("[data-act=openSheet]").click();
    expect(await scan(), "sheet").toEqual([]);
    await page.locator("button[data-act=newPlayer]").click();
    expect(await scan(), "initials").toEqual([]);
  });
});

test.describe("12 scrollbar", () => {
  test("hidden at rest, game coloured while scrolling, hidden again after about 1.2 s", async ({ page }) => {
    await bootFront(page, { hash: "#/boards/super-mario-bros-3-nes" });
    const sc = page.locator(".scroll");
    const style = () => sc.evaluate((el) => { const cs = getComputedStyle(el); return { c: cs.scrollbarColor, w: cs.scrollbarWidth }; });
    const transparent = (c) => /^(transparent|rgba\(0, 0, 0, 0\)) (transparent|rgba\(0, 0, 0, 0\))$/.test(c);
    let s = await style();
    expect(transparent(s.c), s.c).toBe(true);
    expect(s.w).toBe("thin");
    await sc.evaluate((el) => { el.scrollTop += 100; });
    await expect.poll(async () => (await style()).c).toContain("rgb(255, 59, 92)"); // SMB3 red
    await page.waitForTimeout(1200);
    s = await style();
    expect(transparent(s.c), s.c).toBe(true);
  });
});

test.describe("13 radius", () => {
  const violations = (page) => page.evaluate(() => {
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
  test("front page, sheet with MORE, initials screen: every bordered box has a 10px radius (sheet: top corners only)", async ({ page }) => {
    await bootFront(page, { hash: "#/boards/super-mario-bros-3-nes" });
    expect(await violations(page), "front").toEqual([]);
    expect(await page.locator(".bezel").evaluate((el) => getComputedStyle(el).borderTopLeftRadius)).toBe("10px");
    await page.locator("[data-act=openSheet]").click();
    await page.locator("button[data-act=toggleMore]").click();
    expect(await violations(page), "sheet").toEqual([]);
    await page.locator("button[data-act=newPlayer]").click();
    expect(await violations(page), "initials").toEqual([]);
  });
  test("#/boards and the player page", async ({ page }) => {
    await bootFront(page, { hash: "#/boards", wait: "a.game" });
    expect(await violations(page), "boards").toEqual([]);
    await page.goto("./#/player/jam");
    await page.locator("a.run").first().waitFor();
    expect(await violations(page), "player").toEqual([]);
  });
});

test.describe("14 favicon and logo", () => {
  test("coin favicon and an accessible logo with a .coin element", async ({ page }) => {
    await bootFront(page);
    const href = await page.locator('link[rel="icon"][type="image/svg+xml"]').getAttribute("href");
    expect(href.startsWith("data:image/svg+xml")).toBe(true);
    expect(href).toContain("ffcc33");
    const logo = page.getByRole("link", { name: "HIGHSC0RE" });
    await expect(logo).toHaveCount(1);
    await expect(logo.locator(".coin")).toHaveCount(1);
    await expect(logo).toHaveAttribute("href", "#/");
  });
});

test.describe("15 reduced motion", () => {
  const animated = (page) => page.evaluate(() => {
    const out = [];
    document.querySelectorAll("body, body *").forEach((el) => {
      for (const pseudo of [null, "::before", "::after"]) {
        const cs = getComputedStyle(el, pseudo);
        if (cs.animationName !== "none") out.push((el.className || el.tagName) + (pseudo || "") + ":" + cs.animationName);
      }
    });
    return out;
  });
  test("reduce: no animation anywhere, no transitions on strip and board, glow stays", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await bootFront(page, { hash: "#/boards/super-mario-bros-3-nes" });
    expect(await animated(page)).toEqual([]);
    const td = await page.evaluate(() => [...document.querySelectorAll(".tab, .bezel")].map((e) => getComputedStyle(e).transitionDuration));
    expect(td.length).toBeGreaterThan(4);
    td.forEach((d) => d.split(",").forEach((x) => expect(parseFloat(x)).toBe(0)));
    const shadow = await page.locator(".g-yellow").first().evaluate((el) => getComputedStyle(el).textShadow);
    expect(shadow).not.toBe("none");
    expect(shadow.length).toBeGreaterThan(10);
    // also with the sheet and the initials screen open
    await page.locator("[data-act=openSheet]").click();
    await page.locator("button[data-act=newPlayer]").click();
    expect(await animated(page)).toEqual([]);
  });

  test("reduce: switching boards still works with no slide", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await bootFront(page, { hash: "#/boards/super-mario-bros-nes" });
    await page.locator("[data-act=next]").click();
    expect(await titleOf(page)).toBe("Super Mario Bros. 3");
    expect(await page.locator(".bezel").evaluate((el) => getComputedStyle(el).animationName)).toBe("none");
  });

  test("no reduce: the coin spins and the page flickers; the glow is there too", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await bootFront(page);
    expect(await page.locator(".coin").first().evaluate((el) => getComputedStyle(el).animationName)).toBe("spin");
    expect(await page.locator("#app").evaluate((el) => getComputedStyle(el).animationName)).toBe("flicker");
    expect(await page.locator(".g-yellow").first().evaluate((el) => getComputedStyle(el).textShadow)).not.toBe("none");
    const tds = await page.locator(".tab").first().evaluate((el) => getComputedStyle(el).transitionDuration);
    expect(parseFloat(tds)).toBeGreaterThan(0);
  });
});

test.describe("16 layout", () => {
  const hscroll = (page) => page.evaluate(() => document.documentElement.scrollWidth);
  const smallTargets = (page) => page.evaluate(() => {
    const out = [];
    document.querySelectorAll("a, button, input, select, textarea, .tr").forEach((el) => {
      if (el.id === "initials-in") return;
      const r = el.getBoundingClientRect(), cs = getComputedStyle(el);
      if ((!r.width && !r.height) || cs.visibility === "hidden" || cs.display === "none") return;
      if (el.classList.contains("far")) return;
      if (r.height < 43.99) out.push((el.className || el.tagName) + " h=" + r.height);
    });
    return out;
  });
  test("front page: no horizontal scroll, 44px targets, page itself does not scroll", async ({ page }) => {
    await bootFront(page, { hash: "#/boards/super-mario-bros-3-nes" });
    expect(await hscroll(page)).toBeLessThanOrEqual(390);
    expect(await smallTargets(page)).toEqual([]);
    expect(await page.evaluate(() => document.documentElement.scrollHeight <= window.innerHeight)).toBe(true);
  });
  test("with the sheet and MORE open", async ({ page }) => {
    await bootFront(page);
    await page.locator("[data-act=openSheet]").click();
    await page.locator("button[data-act=toggleMore]").click();
    expect(await hscroll(page)).toBeLessThanOrEqual(390);
    expect(await smallTargets(page)).toEqual([]);
    await page.locator("button[data-act=newPlayer]").click();
    expect(await hscroll(page)).toBeLessThanOrEqual(390);
    expect(await smallTargets(page)).toEqual([]);
  });
  for (const hash of ["#/boards", "#/player/jam", "#/player/ass"]) {
    test(`${hash}: no horizontal scroll, 44px targets, uppercase`, async ({ page }) => {
      await bootFront(page, { hash, wait: ".top" });
      await page.waitForTimeout(300);
      expect(await hscroll(page)).toBeLessThanOrEqual(390);
      expect(await smallTargets(page)).toEqual([]);
      const text = await page.locator("body").innerText();
      expect(text).toBe(text.toUpperCase());
    });
  }
  test("front page text is all uppercase and there are no console errors", async ({ page }) => {
    const { errors } = await bootFront(page, { hash: "#/boards/dr-mario-gb" });
    const text = await page.locator("body").innerText();
    expect(text).toBe(text.toUpperCase());
    expect(errors).toEqual([]);
  });
});

test.describe("17 contrast (computed WCAG ratios; axe-core is not installed here)", () => {
  // Approximation of axe's color-contrast rule: text colour (with alpha and ancestor opacity)
  // against the nearest non-transparent ancestor background, over --bg.
  const contrast = (page, skipNeighbours = true) => page.evaluate((skipNeighbours) => {
    const parse = (c) => { const m = c.match(/[\d.]+/g).map(Number); return { r: m[0], g: m[1], b: m[2], a: m[3] == null ? 1 : m[3] }; };
    const lin = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
    const lum = (c) => 0.2126 * lin(c.r) + 0.7152 * lin(c.g) + 0.0722 * lin(c.b);
    const over = (fg, bg) => ({ r: fg.r * fg.a + bg.r * (1 - fg.a), g: fg.g * fg.a + bg.g * (1 - fg.a), b: fg.b * fg.a + bg.b * (1 - fg.a), a: 1 });
    const page0 = { r: 2, g: 3, b: 10, a: 1 };
    const fails = [];
    document.querySelectorAll("body *").forEach((el) => {
      const has = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim());
      if (!has) return;
      const r = el.getBoundingClientRect(), cs = getComputedStyle(el);
      if (!r.width || !r.height || cs.visibility === "hidden") return;
      let opacity = 1, bg = null;
      for (let p = el; p && p !== document.documentElement; p = p.parentElement) {
        opacity *= Number(getComputedStyle(p).opacity);
        const b = parse(getComputedStyle(p).backgroundColor);
        if (!bg && b.a > 0) bg = b.a < 1 ? over(b, page0) : b;
      }
      if (opacity < 0.05) return;
      if (skipNeighbours && el.closest(".tab:not(.on)")) return;
      bg = bg || page0;
      const fg0 = parse(cs.color);
      const fg = over({ ...fg0, a: fg0.a * opacity }, bg);
      const L1 = lum(fg), L2 = lum(bg);
      const ratio = (Math.max(L1, L2) + 0.05) / (Math.min(L1, L2) + 0.05);
      const size = parseFloat(cs.fontSize);
      const need = size >= 24 ? 3 : 4.5;
      if (ratio < need) fails.push(`${el.className || el.tagName} "${el.textContent.trim().slice(0, 18)}" ${ratio.toFixed(2)} < ${need} (opacity ${opacity.toFixed(2)})`);
    });
    return fails;
  }, skipNeighbours);
  test("front page", async ({ page }) => {
    await bootFront(page, { hash: "#/boards/super-mario-bros-3-nes" });
    await page.waitForTimeout(400);
    expect(await contrast(page)).toEqual([]);
  });
  test("front page on every game's theme", async ({ page }) => {
    await bootFront(page, { hash: "#/boards/super-mario-bros-nes" });
    for (let i = 0; i < 4; i++) {
      await page.waitForTimeout(350);
      expect(await contrast(page), "game " + i).toEqual([]);
      await page.locator("[data-act=next]").click();
    }
  });
  test("dimmed neighbour tabs are decoration: exempt from contrast because they are aria-hidden and not focusable", async ({ page }) => {
    await bootFront(page, { hash: "#/boards/super-mario-bros-3-nes" });
    const info = await page.locator(".tab:not(.on)").evaluateAll((els) => els.map((e) => [e.getAttribute("aria-hidden"), e.tabIndex]));
    expect(info.length).toBe(3);
    for (const [hidden, tab] of info) { expect(hidden).toBe("true"); expect(tab).toBe(-1); }
  });
  test("open sheet and initials screen", async ({ page }) => {
    await bootFront(page, { hash: "#/boards/dr-mario-gb" });
    await page.locator("[data-act=openSheet]").click();
    await page.locator("button[data-act=toggleMore]").click();
    expect(await contrast(page), "sheet").toEqual([]);
    await page.locator("button[data-act=newPlayer]").click();
    expect(await contrast(page), "initials").toEqual([]);
    await page.keyboard.type("jam");
    expect(await contrast(page), "initials taken").toEqual([]);
  });
  test("--dim is only used for borders, never as a text colour", async () => {
    const css = html.match(/<style>([\s\S]*?)<\/style>/)[1];
    const bad = [];
    for (const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      for (const d of m[2].split(";")) {
        const [prop, val] = d.split(/:(.*)/s).map((x) => (x || "").trim());
        if (/^(color|text-shadow|fill|stroke)$/.test(prop) && val.includes("var(--dim)")) bad.push(m[1].trim() + " { " + d.trim() + " }");
      }
    }
    expect(bad).toEqual([]);
  });
});

test("18 no audio", async ({ page }) => {
  await bootFront(page);
  expect(html).not.toMatch(/<audio|AudioContext|new Audio\(/i);
  expect(await page.locator("audio").count()).toBe(0);
  expect(await page.evaluate(() => typeof window.__ac)).toBe("undefined");
});

test.describe("XSS and hostile data on the front page", () => {
  const EVIL = 'x"><img src=x onerror=window.__xss=1>';
  const inert = async (page, where) => {
    expect(await page.evaluate(() => window.__xss), where).toBeUndefined();
    expect(await page.locator("#app img, #app b").count(), where + " injected markup").toBe(0);
  };
  test("old-header games.csv (no icon/sort) with hostile ids and titles renders as text on every route", async ({ page }) => {
    const errors = trackConsole(page);
    await page.goto("./?data=tests/fixtures-xss#/");
    await page.locator(".bezel").waitFor();
    await inert(page, "front");
    await expect(page.locator(".tab.on .lbl")).toContainText(/<b>BOLD<\/b> GAME/i);
    expect(await page.locator(".tab svg use").first().getAttribute("href")).toBe("#i-cart");
    await expect(page.locator(".scroll .tr")).toHaveCount(1);
    await expect(page.locator(".scroll .tr")).toContainText(/<b>JAM<\/b>/i);
    await page.goto("./?data=tests/fixtures-xss#/boards");
    await page.locator("a.game").waitFor();
    await inert(page, "boards");
    await page.locator("a.game").click();
    await page.locator(".bezel").waitFor();
    await inert(page, "board via list");
    await page.locator(".scroll .tr").click();
    await expect(page.locator(".center.g-yellow")).toContainText(/<b>JAM<\/b>/i);
    await inert(page, "player");
    await page.locator("a.run").first().click();
    await page.locator(".bezel").waitFor();
    await inert(page, "board via player");
    await page.goto("./?data=tests/fixtures-xss#/boards/" + encodeURIComponent(EVIL));
    await page.locator(".bezel").waitFor();
    await inert(page, "deep link");
    expect(errors).toEqual([]);
  });
});
