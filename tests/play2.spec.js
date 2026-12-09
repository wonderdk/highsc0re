// M2 review-fix coverage: write key, offline retry dedupe, 400 field mapping, duplicate replies.
const { test, expect } = require("@playwright/test");
const fs = require("fs");
const path = require("path");
const { mockGithub, mockWorker, okScore, seedLocalStorage, stubFonts, newState, trackConsole, read } = require("./helpers");

const indexHtml = fs.readFileSync(path.join(__dirname, "..", "index.html"), "utf8");
const KEY = indexHtml.match(/const WRITE_KEY = "([^"]*)"/)[1];

test.beforeEach(async ({ page }) => { await stubFonts(page); });

const settle = (page) => page.waitForTimeout(500);
const playerChip = (page, name) => page.locator("button[data-act=pickPlayer]", { hasText: new RegExp("^" + name + "$", "i") });

async function boot(page, { queue = [], hash = "#/play" } = {}) {
  const s = newState();
  const w = { queue: [...queue] };
  await seedLocalStorage(page, { hs_recent_games: ["tetris-gb"] });
  await mockGithub(page, s);
  await mockWorker(page, w);
  const errors = trackConsole(page);
  await page.goto("./" + hash);
  await expect(page.locator("#save")).toBeVisible();
  await settle(page);
  return { s, w, errors };
}

test.describe("WRITE_KEY", () => {
  test("is a real 40-char alphanumeric key and the POST carries it", async ({ page }) => {
    expect(KEY).toMatch(/^[A-Za-z0-9]{40}$/);
    expect(KEY.startsWith("REPLACE_")).toBe(false);
    const { w } = await boot(page);
    await playerChip(page, "JAM").click();
    await page.locator("#score").pressSequentially("5");
    await page.locator("#save").click();
    await expect.poll(() => w.posts.length).toBe(1);
    expect(w.posts[0].headers["x-highscore-key"]).toBe(KEY);
  });

  test("a REPLACE_ placeholder key: no POST, and the err_no_key message shows", async ({ page }) => {
    const modified = indexHtml.replace(/const WRITE_KEY = "[^"]*"/, 'const WRITE_KEY = "REPLACE_WITH_40_RANDOM_CHARS"');
    expect(modified).not.toBe(indexHtml);
    await page.route(/\/highsc0re\/(index\.html)?(\?.*)?$/, (r) => r.fulfill({ status: 200, contentType: "text/html", body: modified }));
    const { w } = await boot(page);
    expect(await page.evaluate(() => WRITE_KEY)).toMatch(/^REPLACE_/); // proves the modified copy is what runs
    await playerChip(page, "JAM").click();
    await page.locator("#score").pressSequentially("5");
    await page.locator("#save").click();
    await expect(page.locator("[role=alert]")).toContainText("SAVING IS NOT SET UP");
    await settle(page);
    expect(w.posts).toHaveLength(0);
  });
});

test.describe("offline retry dedupe", () => {
  const firstAttempt = async (page, ctx) => {
    await playerChip(page, "JAM").click();
    await page.locator("#score").pressSequentially("111");
    await page.locator("#save").click();
    await expect.poll(() => ctx.w.posts.length).toBe(1);
    await expect(page.locator("#save")).toContainText("NO CONNECTION");
    return ctx.w.posts[0].body;
  };

  test("editing only the note resends the same id", async ({ page }) => {
    const ctx = await boot(page, { queue: [{ abort: true }] });
    const first = await firstAttempt(page, ctx);
    await page.locator("button[data-act=toggleMore]").click();
    await page.locator("#note").fill("retry note");
    await page.locator("#save").click();
    await expect.poll(() => ctx.w.posts.length).toBe(2);
    expect(ctx.w.posts[1].body.id).toBe(first.id);
    expect(ctx.w.posts[1].body.note).toBe("retry note");
    expect(ctx.w.posts[1].body.value).toBe(111);
  });

  test("editing the date only also keeps the id", async ({ page }) => {
    const ctx = await boot(page, { queue: [{ abort: true }] });
    const first = await firstAttempt(page, ctx);
    await page.locator("button[data-act=toggleMore]").click();
    await page.locator("#date").fill("2026-12-02");
    await page.locator("#save").click();
    await expect.poll(() => ctx.w.posts.length).toBe(2);
    expect(ctx.w.posts[1].body.id).toBe(first.id);
    expect(ctx.w.posts[1].body.played_at).toBe("2026-12-02");
  });

  test("editing the value when the refetched CSV already has the old id: no new POST, treated as saved", async ({ page }) => {
    const ctx = await boot(page, { queue: [{ abort: true }] });
    const first = await firstAttempt(page, ctx);
    ctx.s.shas.scores = "sha-s2";
    ctx.s.texts.scores = read("scores") + `${first.id},tetris-gb,jam,111,111,${first.played_at},,${first.device},2026-12-09T12:00:00Z\n`;
    await page.locator("#score").fill("222");
    await page.locator("#save").click();
    await expect.poll(() => page.evaluate(() => location.hash)).toMatch(/^#\/boards\/tetris-gb/);
    await settle(page);
    expect(ctx.w.posts).toHaveLength(1); // nothing new sent
    await expect(page.locator("table.board tbody tr")).toHaveCount(7);
    await expect(page.locator("table.board tbody tr td:nth-child(2)", { hasText: /^000111$/ })).toBeVisible();
    await expect(page.locator("table.board tbody tr td:nth-child(2)", { hasText: /^000222$/ })).toHaveCount(0);
  });

  test("editing the value when the refetched CSV does NOT have the old id: POST with a fresh id", async ({ page }) => {
    const ctx = await boot(page, { queue: [{ abort: true }] });
    const first = await firstAttempt(page, ctx);
    await page.locator("#score").fill("222");
    await page.locator("#save").click();
    await expect.poll(() => ctx.w.posts.length).toBe(2);
    expect(ctx.w.posts[1].body.id).toMatch(/^s_[a-z0-9]{10}$/);
    expect(ctx.w.posts[1].body.id).not.toBe(first.id);
    expect(ctx.w.posts[1].body.value).toBe(222);
    await expect.poll(() => page.evaluate(() => location.hash)).toMatch(/^#\/boards\/tetris-gb/);
  });
});

test.describe("400 field mapping", () => {
  const bad = (field) => ({ status: 400, json: { ok: false, error: "invalid_field", field, message: "WORKER SAYS NO " + field } });

  for (const [field, sel, msg] of [["played_at", "#date", "CHECK THE DATE"], ["note", "#note", "CHECK THE NOTE"]]) {
    test(`field ${field} opens MORE, marks ${sel}, shows the STRINGS message; typing clears it`, async ({ page }) => {
      const { w } = await boot(page, { queue: [bad(field)] });
      await playerChip(page, "JAM").click();
      await page.locator("#score").pressSequentially("5");
      await expect(page.locator(sel)).toHaveCount(0); // MORE is collapsed
      await page.locator("#save").click();
      await expect.poll(() => w.posts.length).toBe(1);
      await expect(page.locator(sel)).toBeVisible(); // opened
      await expect(page.locator(sel)).toHaveClass(/\bbad\b/);
      await expect(page.locator(sel)).toHaveAttribute("aria-invalid", "true");
      await expect(page.locator("[role=alert]")).toContainText(msg);
      await expect(page.locator("body")).not.toContainText("WORKER SAYS NO");
      await expect(page.locator("#score")).not.toHaveClass(/\bbad\b/);
      await page.locator(sel).fill(field === "note" ? "ok" : "2026-12-03");
      await expect(page.locator(sel)).not.toHaveClass(/\bbad\b/);
      await expect(page.locator(sel)).not.toHaveAttribute("aria-invalid", "true");
    });
  }

  test("an unknown field shows the generic STRINGS message, not the Worker text", async ({ page }) => {
    const { w } = await boot(page, { queue: [bad("device")] });
    await playerChip(page, "JAM").click();
    await page.locator("#score").pressSequentially("5");
    await page.locator("#save").click();
    await expect.poll(() => w.posts.length).toBe(1);
    await expect(page.locator("[role=alert]")).toContainText("CHECK THE FORM");
    await expect(page.locator("body")).not.toContainText("WORKER SAYS NO");
  });

  test("typing in the score clears its .bad immediately", async ({ page }) => {
    await boot(page);
    await playerChip(page, "JAM").click();
    await page.locator("#save").click();
    await expect(page.locator("#score")).toHaveClass(/\bbad\b/);
    await page.locator("#score").pressSequentially("5");
    await expect(page.locator("#score")).not.toHaveClass(/\bbad\b/);
    await expect(page.locator("#score")).not.toHaveAttribute("aria-invalid", "true");
  });

  test("date input has min 1985-01-01 and max tomorrow (local)", async ({ page }) => {
    await boot(page);
    await page.locator("button[data-act=toggleMore]").click();
    const tomorrow = await page.evaluate(() => {
      const d = new Date(Date.now() + 86400000);
      return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    });
    await expect(page.locator("#date")).toHaveAttribute("min", "1985-01-01");
    await expect(page.locator("#date")).toHaveAttribute("max", tomorrow);
  });
});

test.describe("duplicate reply", () => {
  test("duplicate:true with a player not in players.csv shows the initials, not the raw id", async ({ page }) => {
    const dup = (body) => {
      const r = okScore(body);
      r.json.duplicate = true;
      r.json.player = { id: "zed", name: "ZED", created_at: "2026-12-09T00:00:00Z" };
      r.json.player_created = false;
      r.json.score.player_id = "zed";
      return r;
    };
    const { w } = await boot(page, { queue: [dup] });
    await playerChip(page, "JAM").click();
    await page.locator("#score").pressSequentially("999999");
    await page.locator("#save").click();
    await expect.poll(() => w.posts.length).toBe(1);
    const cell = page.locator("table.board tbody tr td:nth-child(3)", { hasText: /zed/i });
    await expect(cell).toHaveCount(1);
    expect(await cell.first().evaluate((el) => el.textContent.trim())).toBe("ZED"); // textContent keeps case
    const pending = JSON.parse(await page.evaluate(() => localStorage.getItem("hs_pending")));
    expect(pending.some((p) => p.file === "players" && p.row.id === "zed")).toBe(true);
  });
});
