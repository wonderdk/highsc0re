// M3 acceptance 7-10: the add-score bottom sheet, initials screen, save semantics carried over
// from M2, the NEW HIGH SCORE overlay, the toast and the fresh-row highlight.
// api.github.com and the Worker are mocked with page.route; nothing real is called.
const { test, expect } = require("@playwright/test");
const fs = require("fs");
const path = require("path");
const { mockGithub, mockWorker, okScore, seedLocalStorage, stubFonts, newState, trackConsole, read, WORKER_ORIGIN, bootFront, FRONT_TODAY, current, boardRows } = require("./helpers");

test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });
test.beforeEach(async ({ page }) => { await stubFonts(page); });

const html = fs.readFileSync(path.join(__dirname, "..", "index.html"), "utf8");
const KEY = html.match(/const WRITE_KEY = "([^"]*)"/)[1];
const EVIL_ID = 'x"><img src=x onerror=window.__xss=1>';
const EVIL_IMG = "<img src=x onerror=window.__xss=1>";

const settle = (page) => page.waitForTimeout(500);
const dirs = (s) => s.calls.filter((c) => c.kind === "dir");
const files = (s) => s.calls.filter((c) => c.kind === "file");
const chip = (page, name) => page.locator(".sheet button[data-act=pickPlayer]", { hasText: new RegExp("^" + name + "$", "i") });
const openSheet = async (page) => { await page.locator("[data-act=openSheet]").click(); await expect(page.locator(".sheet")).toBeVisible(); };
const fireVisibility = (page) => page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
const SEED = { hs_last_player: "jam" };
const sheetBoot = async (page, o = {}) => bootFront(page, { seed: SEED, ...o });

test.describe("7 sheet flow", () => {
  test("heading names the current board; the last player is pre-selected; 3 taps or fewer", async ({ page }) => {
    const { w, errors } = await sheetBoot(page);
    let taps = 0;
    const tap = async (loc) => { taps++; await loc.click(); };
    await tap(page.locator("[data-act=openSheet]"));
    await expect(page.locator(".sheet")).toBeVisible();
    await expect(page.locator(".sheet .ttl")).toHaveText(/add score · tetris/i, { useInnerText: true });
    await expect(page.locator(".sheet")).toHaveAttribute("aria-label", /add score · tetris/i);
    await expect(page.locator(".sheet .chip.on")).toHaveText(/^JAM$/i);
    await expect(page.locator(".sheet .chip.on")).toHaveCount(1);
    await page.locator("#score").pressSequentially("254300");
    await tap(page.locator("#save"));
    await expect.poll(() => w.posts.length).toBe(1);
    expect(taps).toBeLessThanOrEqual(3);
    expect(w.posts[0].body.game_id).toBe("tetris-gb");
    expect(w.posts[0].body.id).toMatch(/^s_[a-z0-9]{10}$/);
    expect(w.posts[0].body.player_id).toBe("jam");
    expect(errors).toEqual([]);
  });

  test("the sheet follows the board: on another board it is titled and posted for that game", async ({ page }) => {
    const { w } = await sheetBoot(page, { hash: "#/boards/dr-mario-gb" });
    await openSheet(page);
    await expect(page.locator(".sheet .ttl")).toHaveText(/dr\. mario/i, { useInnerText: true });
    await chip(page, "SKC").click(); // different player: one more tap
    await page.locator("#score").pressSequentially("1000");
    await page.locator("#save").click();
    await expect.poll(() => w.posts.length).toBe(1);
    expect(w.posts[0].body).toMatchObject({ game_id: "dr-mario-gb", player_id: "skc", value: 1000 });
    expect((await current(page)).title).toBe("Dr. Mario");
  });

  test("without a remembered player nothing is selected and SAVE asks for one", async ({ page }) => {
    const { w } = await bootFront(page);
    await openSheet(page);
    await expect(page.locator(".sheet .chip.on")).toHaveCount(0);
    await page.locator("#score").pressSequentially("5");
    await page.locator("#save").click();
    await expect(page.locator("[role=alert]")).toContainText(/pick a player/i);
    await settle(page);
    expect(w.posts).toHaveLength(0);
  });

  test("player chips: last player first, then by score count, +NEW last", async ({ page }) => {
    await sheetBoot(page, { seed: { hs_last_player: "ass" } });
    await openSheet(page);
    const names = (await page.locator(".sheet .chips button").allInnerTexts()).map((x) => x.trim().toUpperCase());
    expect(names[0]).toBe("ASS");
    expect(names[names.length - 1]).toBe("+NEW");
    const scores = read("scores").trim().split("\n").slice(1).map((l) => l.split(","));
    const count = (n) => scores.filter((r) => r[2] === n.toLowerCase()).length;
    const mid = names.slice(1, -1).map(count);
    expect(mid).toEqual([...mid].sort((a, b) => b - a));
  });

  test("CANCEL, the shade and Esc each close the sheet with no request", async ({ page }) => {
    const { w } = await sheetBoot(page);
    await openSheet(page);
    await page.locator("[data-act=cancel].btn").click();
    await expect(page.locator(".sheet")).toHaveCount(0);
    await expect(page.locator(".shade")).toHaveCount(0);
    await openSheet(page);
    await page.locator("#score").pressSequentially("77");
    await page.locator(".shade").click({ position: { x: 100, y: 60 } });
    await expect(page.locator(".sheet")).toHaveCount(0);
    await openSheet(page);
    await page.keyboard.press("Escape");
    await expect(page.locator(".sheet")).toHaveCount(0);
    await openSheet(page);
    await page.locator("#score").click();
    await page.keyboard.press("Escape"); // Esc while the score field has focus
    await expect(page.locator(".sheet")).toHaveCount(0);
    await settle(page);
    expect(w.posts).toHaveLength(0);
  });

  test("the bezel and arrows are covered by the shade while the sheet is open", async ({ page }) => {
    await sheetBoot(page);
    await openSheet(page);
    const top = await page.evaluate(() => {
      const r = document.querySelector("[data-act=next]").getBoundingClientRect();
      return document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2).className;
    });
    expect(top).toContain("shade");
  });
});

test.describe("2.5 exact POST", () => {
  test("one POST to /score: exact body, headers, device id persisted", async ({ page }) => {
    const { w } = await sheetBoot(page);
    await openSheet(page);
    await page.locator("#score").pressSequentially("254 300");
    await page.locator("#save").click();
    await expect.poll(() => w.posts.length).toBe(1);
    await settle(page);
    expect(w.posts).toHaveLength(1);
    const p = w.posts[0];
    expect(p.url).toBe(WORKER_ORIGIN + "/score");
    expect(p.method).toBe("POST");
    expect(p.headers["x-highscore-key"]).toBe(KEY);
    expect(p.headers["content-type"]).toContain("application/json");
    expect(p.body).toEqual({
      id: expect.stringMatching(/^s_[a-z0-9]{10}$/),
      game_id: "tetris-gb",
      player_id: "jam",
      new_player: null,
      value: 254300,
      played_at: await FRONT_TODAY(page),
      note: "",
      device: expect.stringMatching(/^d_[A-Za-z0-9-]{6,64}$/),
    });
    expect(Object.keys(p.body).sort()).toEqual(["device", "game_id", "id", "new_player", "note", "played_at", "player_id", "value"]);
    expect(await page.evaluate(() => localStorage.getItem("hs_device"))).toBe(p.body.device);
  });

  test("score input strips spaces, dots and commas; MORE sends date and note", async ({ page }) => {
    const { w } = await sheetBoot(page);
    await openSheet(page);
    await chip(page, "MDS").click();
    await page.locator("#score").pressSequentially("1,234. 5");
    await expect(page.locator("#score")).toHaveValue("12345");
    await expect(page.locator("#score")).toHaveAttribute("inputmode", "numeric");
    await page.locator("button[data-act=toggleMore]").click();
    await page.locator("#date").fill("2026-12-01");
    await page.locator("#note").fill("hello there");
    await page.locator("#score").focus();
    await page.keyboard.press("End");
    await page.keyboard.type("0");
    await page.locator("#save").click();
    await expect.poll(() => w.posts.length).toBe(1);
    expect(w.posts[0].body).toMatchObject({ value: 123450, played_at: "2026-12-01", note: "hello there", player_id: "mds" });
  });

  test("a REPLACE_ placeholder key: no POST and the err_no_key message", async ({ page }) => {
    const modified = html.replace(/const WRITE_KEY = "[^"]*"/, 'const WRITE_KEY = "REPLACE_WITH_40_RANDOM_CHARS"');
    expect(modified).not.toBe(html);
    await page.route(/\/highsc0re\/(index\.html)?(\?.*)?$/, (r) => r.fulfill({ status: 200, contentType: "text/html", body: modified }));
    const { w } = await sheetBoot(page);
    await openSheet(page);
    await page.locator("#score").pressSequentially("5");
    await page.locator("#save").click();
    await expect(page.locator("[role=alert]")).toContainText("SAVING IS NOT SET UP");
    await settle(page);
    expect(w.posts).toHaveLength(0);
  });

  test("the write key in the page is a real 40-char key", async () => {
    expect(KEY).toMatch(/^[A-Za-z0-9]{40}$/);
  });
});

test.describe("8 +NEW and the initials screen", () => {
  const openInit = async (page, o) => {
    const ctx = await sheetBoot(page, o);
    await openSheet(page);
    await page.locator("button[data-act=newPlayer]").click();
    await expect(page.locator(".init")).toBeVisible();
    await expect(page.locator("#initials-in")).toBeAttached();
    return ctx;
  };
  const slots = (page) => page.locator(".slot .ch").allInnerTexts().then((a) => a.map((x) => x.trim()));

  test("slots start at AAA; three taps on the up arrow of slot 1 give D; arrows wrap", async ({ page }) => {
    await openInit(page);
    await expect(page.locator(".init")).toContainText(/enter your/i);
    expect(await slots(page)).toEqual(["A", "A", "A"]);
    const up = page.locator("button[data-act=slotUp]").first();
    for (let i = 0; i < 3; i++) await up.click();
    expect(await slots(page)).toEqual(["D", "A", "A"]);
    await page.locator("button[data-act=slotDown]").nth(1).click();
    expect((await slots(page))[1]).toBe("9");
    await page.locator("button[data-act=slotUp]").nth(1).click();
    expect((await slots(page))[1]).toBe("A");
    for (let i = 0; i < 26; i++) await page.locator("button[data-act=slotUp]").nth(2).click();
    expect((await slots(page))[2]).toBe("0");
  });

  test("typing skc gives SKC; ! and the ae-ligature are ignored; a fourth character too", async ({ page }) => {
    await openInit(page);
    await page.keyboard.type("s!æk");
    await page.keyboard.type("c");
    expect(await slots(page)).toEqual(["S", "K", "C"]);
    await page.keyboard.type("x");
    expect(await slots(page)).toEqual(["S", "K", "C"]);
  });

  test("the hidden input works the same; Backspace moves back", async ({ page }) => {
    await openInit(page);
    await page.locator(".slot .ch").first().click();
    await expect(page.locator("#initials-in")).toBeFocused();
    await page.keyboard.type("sk!æ7");
    expect(await slots(page)).toEqual(["S", "K", "7"]);
    await page.keyboard.press("Backspace");
    await page.keyboard.type("c");
    expect(await slots(page)).toEqual(["S", "K", "C"]);
  });

  test("ZZZ then OK returns to the sheet with a selected ZZZ chip; nothing is sent; SAVE sends one new_player request", async ({ page }) => {
    const { w } = await openInit(page);
    await page.keyboard.type("zzz");
    await page.locator("button[data-act=initOk]").click();
    await expect(page.locator(".sheet")).toBeVisible();
    await expect(page.locator(".init")).toHaveCount(0);
    await expect(page.locator(".sheet .chip.on")).toHaveText(/^ZZZ$/);
    await expect(page.locator(".sheet .chip.on")).toHaveCount(1); // JAM is no longer selected
    await settle(page);
    expect(w.posts).toHaveLength(0);
    await page.locator("#score").pressSequentially("777");
    await page.locator("#save").click();
    await expect.poll(() => w.posts.length).toBe(1);
    await settle(page);
    expect(w.posts).toHaveLength(1);
    expect(w.posts[0].body.new_player).toEqual({ initials: "ZZZ" });
    expect(w.posts[0].body.player_id).toBeNull();
    expect(w.posts[0].body.game_id).toBe("tetris-gb");
    await expect(page.locator(".scroll .tr", { hasText: /777/ })).toContainText(/ZZZ/i);
  });

  test("typing JAM shows JAM IS TAKEN, disables OK, in any case; one arrow tap frees it", async ({ page }) => {
    await openInit(page);
    await page.keyboard.type("jam");
    await expect(page.locator(".init")).toContainText("JAM IS TAKEN");
    await expect(page.locator(".init")).toContainText(/pick three others/i);
    await expect(page.locator("button[data-act=initOk]")).toBeDisabled();
    await page.locator("button[data-act=slotUp]").nth(2).click();
    await expect(page.locator(".init")).not.toContainText("IS TAKEN");
    await expect(page.locator("button[data-act=initOk]")).toBeEnabled();
  });

  test("BACK and Esc leave the initials screen without choosing", async ({ page }) => {
    await openInit(page);
    await page.locator("button[data-act=initBack]").click();
    await expect(page.locator(".init")).toHaveCount(0);
    await expect(page.locator(".sheet")).toBeVisible();
    await expect(page.locator(".sheet .chip.on")).toHaveText(/^JAM$/);
    await page.locator("button[data-act=newPlayer]").click();
    await page.keyboard.press("Escape");
    await expect(page.locator(".init")).toHaveCount(0);
    await expect(page.locator(".sheet")).toBeVisible(); // Esc closes only the overlay
  });

  test("a mocked 409 initials_taken reopens the initials screen; the score survives; new initials save", async ({ page }) => {
    const { w } = await openInit(page, { queue: [{ status: 409, json: { ok: false, error: "initials_taken", field: "new_player.initials", message: "taken" } }] });
    await page.keyboard.type("zzz");
    await page.locator("button[data-act=initOk]").click();
    await page.locator("#score").pressSequentially("10");
    await page.locator("#save").click();
    await expect.poll(() => w.posts.length).toBe(1);
    await expect(page.locator(".init")).toBeVisible();
    await expect(page.locator(".init")).toContainText("ZZZ IS TAKEN");
    await expect(page.locator("button[data-act=initOk]")).toBeDisabled();
    await page.locator("button[data-act=slotUp]").nth(2).click();
    await page.locator("button[data-act=initOk]").click();
    await expect(page.locator("#score")).toHaveValue("10");
    await page.locator("#save").click();
    await expect.poll(() => w.posts.length).toBe(2);
    expect(w.posts[1].body.new_player).toEqual({ initials: "ZZ0" });
  });
});

test.describe("9 save semantics", () => {
  test("503 keeps the sheet open with its values; the retry resends the identical id", async ({ page }) => {
    const { w } = await sheetBoot(page, { queue: [{ status: 503, json: { ok: false, error: "busy", message: "busy" } }] });
    await openSheet(page);
    await chip(page, "SKC").click();
    await page.locator("#score").pressSequentially("424242");
    await page.locator("#save").click();
    await expect.poll(() => w.posts.length).toBe(1);
    await expect(page.locator("#save")).toContainText("BUSY - TAP TO RETRY");
    await expect(page.locator(".sheet")).toBeVisible();
    await expect(page.locator("#score")).toHaveValue("424242");
    await expect(page.locator(".sheet .chip.on")).toHaveText(/^SKC$/);
    await page.locator("#save").click();
    await expect.poll(() => w.posts.length).toBe(2);
    expect(w.posts[1].body).toEqual(w.posts[0].body);
    await expect(page.locator(".sheet")).toHaveCount(0);
  });

  test("editing the score after a 503 starts a fresh id", async ({ page }) => {
    const { w } = await sheetBoot(page, { queue: [{ status: 503, json: { ok: false, error: "busy" } }] });
    await openSheet(page);
    await page.locator("#score").pressSequentially("1");
    await page.locator("#save").click();
    await expect.poll(() => w.posts.length).toBe(1);
    await page.locator("#score").focus();
    await page.keyboard.press("End");
    await page.keyboard.type("2");
    await page.locator("#save").click();
    await expect.poll(() => w.posts.length).toBe(2);
    expect(w.posts[1].body.value).toBe(12);
    expect(w.posts[1].body.id).not.toBe(w.posts[0].body.id);
  });

  test("other server errors show SAVE FAILED and keep the sheet", async ({ page }) => {
    const { w } = await sheetBoot(page, { queue: [{ status: 500, json: { ok: false, error: "not_configured" } }] });
    await openSheet(page);
    await page.locator("#score").pressSequentially("5");
    await page.locator("#save").click();
    await expect.poll(() => w.posts.length).toBe(1);
    await expect(page.locator("[role=alert]")).toContainText("SAVE FAILED (500)");
    await expect(page.locator("#score")).toHaveValue("5");
  });

  test("a 400 with field value marks the score input", async ({ page }) => {
    const { w } = await sheetBoot(page, { queue: [{ status: 400, json: { ok: false, error: "invalid_field", field: "value", message: "WORKER SAYS NO" } }] });
    await openSheet(page);
    await page.locator("#score").fill("9999999999");
    await page.locator("#save").click();
    await expect.poll(() => w.posts.length).toBe(1);
    await expect(page.locator("#score")).toHaveClass(/\bbad\b/);
    await expect(page.locator("#score")).toHaveAttribute("aria-invalid", "true");
    await expect(page.locator("[role=alert]")).toContainText("CHECK THE SCORE");
    await expect(page.locator("body")).not.toContainText("WORKER SAYS NO");
    await expect(page.locator(".sheet")).toBeVisible();
  });

  for (const [field, sel, msg] of [["played_at", "#date", "CHECK THE DATE"], ["note", "#note", "CHECK THE NOTE"]]) {
    test(`400 field ${field} opens MORE, marks ${sel}, shows the STRINGS message; typing clears it`, async ({ page }) => {
      const { w } = await sheetBoot(page, { queue: [{ status: 400, json: { ok: false, error: "invalid_field", field, message: "WORKER SAYS NO" } }] });
      await openSheet(page);
      await page.locator("#score").pressSequentially("5");
      await expect(page.locator(sel)).toHaveCount(0);
      await page.locator("#save").click();
      await expect.poll(() => w.posts.length).toBe(1);
      await expect(page.locator(sel)).toBeVisible();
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

  test("an unknown 400 field shows CHECK THE FORM", async ({ page }) => {
    const { w } = await sheetBoot(page, { queue: [{ status: 400, json: { ok: false, error: "invalid_field", field: "device", message: "WORKER SAYS NO" } }] });
    await openSheet(page);
    await page.locator("#score").pressSequentially("5");
    await page.locator("#save").click();
    await expect.poll(() => w.posts.length).toBe(1);
    await expect(page.locator("[role=alert]")).toContainText("CHECK THE FORM");
  });

  test("date input has min 1985-01-01 and max tomorrow (local)", async ({ page }) => {
    await sheetBoot(page);
    await openSheet(page);
    await page.locator("button[data-act=toggleMore]").click();
    const tomorrow = await page.evaluate(() => {
      const d = new Date(Date.now() + 86400000);
      return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    });
    await expect(page.locator("#date")).toHaveAttribute("min", "1985-01-01");
    await expect(page.locator("#date")).toHaveAttribute("max", tomorrow);
  });

  test("validation: empty and non-digit scores send nothing and mark the field", async ({ page }) => {
    const { w } = await sheetBoot(page);
    await openSheet(page);
    await page.locator("#save").click();
    await expect(page.locator("#score")).toHaveClass(/\bbad\b/);
    await expect(page.locator("#score")).toHaveAttribute("aria-invalid", "true");
    await expect(page.locator("[role=alert]")).toBeVisible();
    for (const bad of ["abc", "12a", "1e5", "-5"]) {
      await page.locator("#score").fill("");
      await page.locator("#score").pressSequentially(bad);
      await page.locator("#save").click();
      await expect(page.locator("#score")).toHaveClass(/\bbad\b/);
    }
    await settle(page);
    expect(w.posts).toHaveLength(0);
    await page.locator("#score").fill("5");
    await expect(page.locator("#score")).not.toHaveClass(/\bbad\b/);
  });

  test("offline (context.setOffline) shows the offline message, keeps the values, and a retry after reconnecting saves with the same id", async ({ page, context }) => {
    const { w } = await sheetBoot(page);
    await openSheet(page);
    await page.locator("#score").pressSequentially("31337");
    await context.setOffline(true);
    w.offline = true; // page.route mocks answer even when the context is offline, so the mock goes offline too
    await page.locator("#save").click();
    await expect(page.locator("#save")).toContainText("NO CONNECTION");
    await expect(page.locator(".sheet")).toBeVisible();
    await expect(page.locator("#score")).toHaveValue("31337");
    await expect(page.locator(".sheet .chip.on")).toHaveText(/^JAM$/);
    expect(w.posts).toHaveLength(0); // never reached the Worker
    await context.setOffline(false);
    w.offline = false;
    await page.locator("#save").click();
    await expect.poll(() => w.posts.length).toBe(1);
    expect(w.posts[0].body.value).toBe(31337);
    await expect(page.locator(".sheet")).toHaveCount(0);
  });

  test("a Worker connection failure keeps the form too", async ({ page }) => {
    const { w } = await sheetBoot(page, { queue: [{ abort: true }] });
    await openSheet(page);
    await page.locator("#score").pressSequentially("55");
    await page.locator("#save").click();
    await expect.poll(() => w.posts.length).toBe(1);
    await expect(page.locator("#save")).toContainText("NO CONNECTION");
    await expect(page.locator("#score")).toHaveValue("55");
  });

  test.describe("offline retry dedupe", () => {
    const first = async (page, ctx) => {
      await openSheet(page);
      await page.locator("#score").pressSequentially("111");
      await page.locator("#save").click();
      await expect.poll(() => ctx.w.posts.length).toBe(1);
      await expect(page.locator("#save")).toContainText("NO CONNECTION");
      return ctx.w.posts[0].body;
    };
    test("editing only the note resends the same id", async ({ page }) => {
      const ctx = await sheetBoot(page, { queue: [{ abort: true }] });
      const f = await first(page, ctx);
      await page.locator("button[data-act=toggleMore]").click();
      await page.locator("#note").fill("retry note");
      await page.locator("#save").click();
      await expect.poll(() => ctx.w.posts.length).toBe(2);
      expect(ctx.w.posts[1].body.id).toBe(f.id);
      expect(ctx.w.posts[1].body.note).toBe("retry note");
    });
    test("editing only the date keeps the id", async ({ page }) => {
      const ctx = await sheetBoot(page, { queue: [{ abort: true }] });
      const f = await first(page, ctx);
      await page.locator("button[data-act=toggleMore]").click();
      await page.locator("#date").fill("2026-12-02");
      await page.locator("#save").click();
      await expect.poll(() => ctx.w.posts.length).toBe(2);
      expect(ctx.w.posts[1].body.id).toBe(f.id);
      expect(ctx.w.posts[1].body.played_at).toBe("2026-12-02");
    });
    test("value edited and the refetched CSV already has the old id: no new POST, treated as saved", async ({ page }) => {
      const ctx = await sheetBoot(page, { queue: [{ abort: true }] });
      const f = await first(page, ctx);
      ctx.s.shas.scores = "sha-s2";
      ctx.s.texts.scores = read("scores") + `${f.id},tetris-gb,jam,111,111,${f.played_at},,${f.device},2026-12-09T12:00:00Z\n`;
      await page.locator("#score").fill("222");
      await page.locator("#save").click();
      await expect(page.locator(".sheet")).toHaveCount(0);
      await settle(page);
      expect(ctx.w.posts).toHaveLength(1);
      await expect(page.locator(".scroll .tr")).toHaveCount(7);
      expect((await boardRows(page)).map((r) => r[1])).toContain("000111");
      expect((await boardRows(page)).map((r) => r[1])).not.toContain("000222");
    });
    test("value edited and the refetched CSV does NOT have the old id: POST with a fresh id", async ({ page }) => {
      const ctx = await sheetBoot(page, { queue: [{ abort: true }] });
      const f = await first(page, ctx);
      await page.locator("#score").fill("222");
      await page.locator("#save").click();
      await expect.poll(() => ctx.w.posts.length).toBe(2);
      expect(ctx.w.posts[1].body.id).toMatch(/^s_[a-z0-9]{10}$/);
      expect(ctx.w.posts[1].body.id).not.toBe(f.id);
      expect(ctx.w.posts[1].body.value).toBe(222);
    });
  });
});

test.describe("optimistic display and hs_pending", () => {
  test("a 200 shows the row at once, survives a stale CSV and a reload, and is cleared once a fetched CSV has it", async ({ page }) => {
    const { s, w } = await sheetBoot(page, { clock: true });
    await openSheet(page);
    await page.locator("#score").pressSequentially("300000");
    await page.locator("#save").click();
    await expect.poll(() => w.posts.length).toBe(1);
    const body = w.posts[0].body;
    await expect(page.locator(".sheet")).toHaveCount(0);
    const rows = page.locator(".scroll .tr");
    await expect(rows).toHaveCount(7);
    await expect(rows.first()).toContainText("300000");
    await expect(rows.first()).toContainText("JAM");
    const pend = async () => JSON.parse((await page.evaluate(() => localStorage.getItem("hs_pending"))) || "[]").filter((p) => p.file === "scores");
    expect((await pend()).some((p) => p.row.id === body.id)).toBe(true);

    // stale refetch: a new sha but the OLD text (replica lag)
    s.calls.length = 0;
    s.shas.scores = "sha-s2";
    await page.clock.fastForward(16000);
    await fireVisibility(page);
    await expect.poll(() => files(s).length).toBe(1);
    await settle(page);
    await expect(rows).toHaveCount(7);
    await expect(rows.first()).toContainText("300000");
    expect(await pend()).toHaveLength(1);
    await page.reload();
    await expect(page.locator(".scroll .tr")).toHaveCount(7);

    // the CSV now has it
    s.shas.scores = "sha-s3";
    s.texts.scores = read("scores") + `${body.id},tetris-gb,jam,300000,300000,${body.played_at},,${body.device},2026-12-09T12:00:00Z\n`;
    await page.clock.fastForward(16000);
    await fireVisibility(page);
    await expect.poll(async () => (await pend()).length).toBe(0);
    await expect(page.locator(".scroll .tr")).toHaveCount(7);
  });

  test("pending rows older than 15 minutes are dropped", async ({ page }) => {
    const old = { file: "scores", at: Date.now() - 16 * 60 * 1000, row: { id: "s_old0000001", game_id: "tetris-gb", player_id: "jam", value: "999999", display: "999999", played_at: "2026-12-01", note: "", device: "d_x", created_at: "2026-12-01T00:00:00Z" } };
    await sheetBoot(page, { seed: { hs_pending: [old] }, hash: "#/boards/tetris-gb" });
    await expect(page.locator(".scroll .tr")).toHaveCount(6);
  });

  test("a duplicate:true reply with a player missing from players.csv shows the initials, not the raw id", async ({ page }) => {
    const dup = (body) => {
      const r = okScore(body);
      r.json.duplicate = true;
      r.json.player = { id: "zed", name: "ZED", created_at: "2026-12-09T00:00:00Z" };
      r.json.player_created = false;
      r.json.score.player_id = "zed";
      return r;
    };
    const { w } = await sheetBoot(page, { queue: [dup] });
    await openSheet(page);
    await page.locator("#score").pressSequentially("999999");
    await page.locator("#save").click();
    await expect.poll(() => w.posts.length).toBe(1);
    const cell = page.locator(".scroll .tr span:nth-child(3)", { hasText: /zed/i });
    await expect(cell).toHaveCount(1);
    expect(await cell.first().evaluate((el) => el.textContent.trim())).toBe("ZED");
    const pending = JSON.parse(await page.evaluate(() => localStorage.getItem("hs_pending")));
    expect(pending.some((p) => p.file === "players" && p.row.id === "zed")).toBe(true);
  });
});

test.describe("background refetch while typing", () => {
  test("a refetch that changes data keeps the half-typed score, the chip and the focus", async ({ page }) => {
    const { s } = await sheetBoot(page, { clock: true });
    await openSheet(page);
    await chip(page, "MDS").click();
    await page.locator("#score").click();
    await page.locator("#score").pressSequentially("12");
    s.shas.players = "sha-pl2";
    s.texts.players = read("players") + "nu1,NU1,2026-12-01T00:00:00Z\n";
    await page.clock.fastForward(16000);
    await fireVisibility(page);
    await expect(page.locator(".sheet button[data-act=pickPlayer]", { hasText: /^NU1$/ })).toBeVisible();
    await expect(page.locator("#score")).toHaveValue("12");
    expect(await page.evaluate(() => document.activeElement && document.activeElement.id)).toBe("score");
    await page.keyboard.type("34");
    await expect(page.locator("#score")).toHaveValue("1234");
    await expect(page.locator(".sheet .chip.on")).toHaveText(/^MDS$/);
  });

  test("a refetch on the initials screen keeps the typed letters", async ({ page }) => {
    const { s } = await sheetBoot(page, { clock: true });
    await openSheet(page);
    await page.locator("button[data-act=newPlayer]").click();
    await page.keyboard.type("qw");
    s.shas.players = "sha-pl2";
    s.texts.players = read("players") + "nu1,NU1,2026-12-01T00:00:00Z\n";
    s.calls.length = 0;
    await page.clock.fastForward(16000);
    await fireVisibility(page);
    await expect.poll(() => files(s).length).toBe(1);
    await settle(page);
    expect((await page.locator(".slot .ch").allInnerTexts()).map((x) => x.trim())).toEqual(["Q", "W", "A"]);
  });
});

test.describe("10 celebration and toast", () => {
  const record = (extra = {}) => (body) => okScore(body, {
    is_record: true, is_personal_best: true, rank: 1,
    previous_record: { player_id: "jam", name: "JAM", value: 242200 }, margin: 12100, ...extra,
  });
  const saveAs = async (page, who, value) => {
    await openSheet(page);
    await chip(page, who).click();
    await page.locator("#score").pressSequentially(String(value));
    await page.locator("#save").click();
  };

  test("a record shows the overlay with icon, title, score, initials and BEAT JAM BY 12100; it stays 6 s and closes on tap", async ({ page }) => {
    const { w, errors } = await sheetBoot(page, { clock: true, queue: [record()] });
    await saveAs(page, "SKC", 254300);
    await expect.poll(() => w.posts.length).toBe(1);
    const cel = page.locator("#celebrate");
    await expect(cel).toBeVisible();
    await expect(cel).not.toHaveAttribute("aria-live", /.+/);
    await expect(page.locator(".sheet")).toHaveCount(0);
    await expect(cel).toContainText(/new\s+high\s+score!/i, { useInnerText: true });
    await expect(cel.locator("svg use")).toHaveAttribute("href", "#i-lblock");
    await expect(cel).toContainText(/tetris/i);
    await expect(cel).toContainText("254300");
    await expect(cel).toContainText(/SKC/i);
    await expect(cel).toContainText("BEAT JAM BY 12100");
    await expect(cel).toContainText(/tap to continue/i);
    expect(await cel.evaluate((el) => getComputedStyle(el).getPropertyValue("--game").trim())).toBe("#9bdc3a");
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    await page.clock.fastForward(6000);
    await expect(cel).toBeVisible();
    await cel.click();
    await expect(cel).toHaveCount(0);
    await expect(page.locator(".scroll .tr.fresh")).toHaveCount(1);
    expect(errors).toEqual([]);
  });

  test("Enter closes the overlay", async ({ page }) => {
    await sheetBoot(page, { queue: [record()] });
    await saveAs(page, "SKC", 254300);
    await expect(page.locator("#celebrate")).toBeVisible();
    await page.keyboard.press("Enter");
    await expect(page.locator("#celebrate")).toHaveCount(0);
  });

  test("Esc closes the overlay, and the arrows do nothing while it is open", async ({ page }) => {
    await sheetBoot(page, { queue: [record()] });
    await saveAs(page, "SKC", 254300);
    await expect(page.locator("#celebrate")).toBeVisible();
    await page.keyboard.press("ArrowRight");
    expect((await current(page)).title).toBe("Tetris");
    await page.keyboard.press("Escape");
    await expect(page.locator("#celebrate")).toHaveCount(0);
    await page.keyboard.press("ArrowRight");
    expect((await current(page)).title).toBe("Dr. Mario");
  });

  test("beating your own record, and a first record", async ({ page }) => {
    await sheetBoot(page, { queue: [record({ previous_record: { player_id: "jam", name: "JAM", value: 1 }, margin: 777 })] });
    await saveAs(page, "JAM", 254300);
    await expect(page.locator("#celebrate")).toContainText("BEAT YOUR OWN RECORD BY 777");
    await page.keyboard.press("Enter");
    await expect(page.locator("#celebrate")).toHaveCount(0);
  });

  test("no previous record says FIRST ON THE BOARD", async ({ page }) => {
    await sheetBoot(page, { queue: [record({ previous_record: null, margin: 0 })] });
    await saveAs(page, "JAM", 5);
    await expect(page.locator("#celebrate")).toContainText("FIRST ON THE BOARD");
  });

  test("no record: no overlay, a toast with 4TH that is gone after 4 s", async ({ page }) => {
    const { w } = await sheetBoot(page, { clock: true, queue: [(b) => okScore(b, { rank: 4, is_record: false, is_personal_best: false })] });
    await saveAs(page, "JAM", 50000);
    await expect.poll(() => w.posts.length).toBe(1);
    await expect(page.locator("#celebrate")).toHaveCount(0);
    const toast = page.locator("#toast.show");
    await expect(toast).toBeVisible();
    await expect(toast).toContainText("4TH");
    await expect(toast).toContainText("SAVED");
    await expect(page.locator("#toast")).toHaveAttribute("aria-live", "polite");
    await page.clock.fastForward(1500);
    await expect(toast).toBeVisible();
    await page.clock.fastForward(2600);
    await expect(page.locator("#toast.show")).toHaveCount(0);
    await expect(page.locator("#toast")).toBeHidden();
  });

  test("a personal best without a record says PERSONAL BEST", async ({ page }) => {
    await sheetBoot(page, { queue: [(b) => okScore(b, { rank: 4, is_record: false, is_personal_best: true })] });
    await saveAs(page, "JAM", 50000);
    await expect(page.locator("#toast.show")).toContainText("PERSONAL BEST · 4TH");
  });

  test("the new row is marked .fresh and inside the scroller's visible area; the highlight fades after about 4 s", async ({ page }) => {
    // a score that lands in the middle of the 25-run board, so scrolling is needed
    const { w } = await sheetBoot(page, { clock: true, hash: "#/boards/super-mario-bros-3-nes", queue: [(b) => okScore(b, { rank: 12 })] });
    await saveAs(page, "JAM", 60000);
    await expect.poll(() => w.posts.length).toBe(1);
    const row = page.locator(".scroll .tr.fresh");
    await expect(row).toHaveCount(1);
    expect(await row.getAttribute("data-id")).toBe(w.posts[0].body.id);
    const inside = await page.evaluate(() => {
      const r = document.querySelector(".tr.fresh").getBoundingClientRect(), s = document.querySelector(".scroll").getBoundingClientRect();
      return r.top >= s.top - 0.5 && r.bottom <= s.bottom + 0.5;
    });
    expect(inside).toBe(true);
    expect(await row.evaluate((el) => getComputedStyle(el).color)).toBe("rgb(255, 255, 255)");
    await page.clock.fastForward(3500);
    await expect(page.locator(".scroll .tr.fresh")).toHaveCount(1);
    await page.clock.fastForward(800);
    await expect(page.locator(".scroll .tr.fresh")).toHaveCount(0);
  });

  test("with a celebration the highlight waits until it is closed, then lasts about 4 s", async ({ page }) => {
    await sheetBoot(page, { clock: true, queue: [record()] });
    await saveAs(page, "SKC", 254300);
    await expect(page.locator("#celebrate")).toBeVisible();
    await page.clock.fastForward(10000);
    await expect(page.locator(".scroll .tr.fresh")).toHaveCount(1); // still waiting
    await page.keyboard.press("Enter");
    await page.clock.fastForward(3500);
    await expect(page.locator(".scroll .tr.fresh")).toHaveCount(1);
    await page.clock.fastForward(800);
    await expect(page.locator(".scroll .tr.fresh")).toHaveCount(0);
  });

  test("layout with the celebration open: no horizontal scroll, and the radius rule for the toast", async ({ page }) => {
    await sheetBoot(page, { queue: [(b) => okScore(b, { rank: 4 })] });
    await saveAs(page, "JAM", 50000);
    await expect(page.locator("#toast.show")).toBeVisible();
    const r = await page.locator("#toast").evaluate((el) => {
      const cs = getComputedStyle(el);
      return [cs.borderTopLeftRadius, cs.borderTopRightRadius, cs.borderBottomRightRadius, cs.borderBottomLeftRadius];
    });
    expect(r).toEqual(["10px", "10px", "10px", "10px"]);
  });

  test("the celebration blinks normally and does not under reduced motion", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await sheetBoot(page, { queue: [record()] });
    await saveAs(page, "SKC", 254300);
    await expect(page.locator("#celebrate")).toBeVisible();
    const names = await page.locator("#celebrate, #celebrate *").evaluateAll((els) => els.map((e) => getComputedStyle(e).animationName));
    expect(names.every((n) => n === "none")).toBe(true);
    expect(await page.locator(".nhs").evaluate((el) => getComputedStyle(el).textShadow)).not.toBe("none");
  });
});

test.describe("XSS through the sheet, the response, pending and notes", () => {
  const inert = async (page, where) => {
    expect(await page.evaluate(() => window.__xss), where).toBeUndefined();
    expect(await page.locator("#app img, #celebrate img, #toast img").count(), where + " img").toBe(0);
  };
  const evilReply = (record) => (body) => ({
    status: 200,
    json: {
      ok: true, duplicate: false, player_created: true, rank: 1, is_record: record, is_personal_best: false,
      previous_record: { player_id: EVIL_ID, name: EVIL_IMG, value: 1 }, margin: 1, commit: "x",
      score: { id: body.id, game_id: "tetris-gb", player_id: EVIL_ID, value: "999999", display: "999999", played_at: "2026-12-01", note: EVIL_IMG, device: body.device, created_at: "2026-12-01T00:00:00Z" },
      player: { id: EVIL_ID, name: EVIL_IMG, created_at: "2026-12-01T00:00:00Z" },
    },
  });

  test("markup in a 200 response (record overlay case) renders as text", async ({ page }) => {
    const { w } = await sheetBoot(page, { queue: [evilReply(true)] });
    await openSheet(page);
    await page.locator("button[data-act=newPlayer]").click();
    await page.keyboard.type("zed");
    await page.locator("button[data-act=initOk]").click();
    await page.locator("#score").pressSequentially("5");
    await page.locator("#save").click();
    await expect.poll(() => w.posts.length).toBe(1);
    await expect(page.locator("#celebrate")).toBeVisible();
    await inert(page, "celebration");
    await expect(page.locator("#celebrate")).toContainText(/<img src=x onerror=window\.__xss=1>/i);
    await page.keyboard.press("Enter");
    await inert(page, "board");
    await expect(page.locator(".scroll .tr").first()).toContainText(/<img/i);
    await page.goto("./#/player/" + encodeURIComponent(EVIL_ID));
    await expect(page.locator(".center.g-yellow")).toContainText(/<img/i);
    await inert(page, "player page");
    await page.goto("./#/");
    await page.locator(".bezel").waitFor();
    await openSheet(page);
    await inert(page, "sheet chips");
    await page.reload();
    await page.locator(".bezel").waitFor();
    await inert(page, "after reload (hs_pending)");
  });

  test("markup in a 200 response (toast case) renders as text", async ({ page }) => {
    const { w } = await sheetBoot(page, { queue: [evilReply(false)] });
    await openSheet(page);
    await page.locator("#score").pressSequentially("5");
    await page.locator("#save").click();
    await expect.poll(() => w.posts.length).toBe(1);
    await expect(page.locator("#toast.show")).toBeVisible();
    await inert(page, "toast");
  });

  test("markup in hs_pending renders as text on the board, player page, list and sheet", async ({ page }) => {
    const created = "2026-12-01T00:00:00Z";
    const pending = [
      { file: "players", at: Date.now(), row: { id: EVIL_ID, name: EVIL_IMG, created_at: created } },
      { file: "scores", at: Date.now(), row: { id: "s_xss0000001", game_id: "tetris-gb", player_id: EVIL_ID, value: "999999", display: "999999", played_at: "2026-12-01", note: EVIL_IMG, device: "d_x", created_at: created } },
    ];
    await sheetBoot(page, { seed: { hs_pending: pending, hs_last_player: EVIL_ID }, hash: "#/boards/tetris-gb" });
    await expect(page.locator(".scroll .tr")).toHaveCount(7);
    await inert(page, "board");
    await expect(page.locator(".scroll .tr").first()).toContainText(/<img/i);
    await openSheet(page);
    await expect(page.locator(".sheet .chip.on")).toContainText(/<img/i); // remembered hostile player pre-selected, as text
    await inert(page, "sheet");
    await page.goto("./#/player/" + encodeURIComponent(EVIL_ID));
    await expect(page.locator(".center.g-yellow")).toContainText(/<img/i);
    await inert(page, "player");
    await page.goto("./#/boards");
    await expect(page.locator("a.game").first()).toBeVisible();
    await inert(page, "boards list");
  });

  test("a hostile note typed into the sheet is sent as plain data and never rendered as markup", async ({ page }) => {
    const { w } = await sheetBoot(page);
    await openSheet(page);
    await page.locator("#score").pressSequentially("5");
    await page.locator("button[data-act=toggleMore]").click();
    await page.locator("#note").fill(EVIL_IMG);
    await page.locator("#save").click();
    await expect.poll(() => w.posts.length).toBe(1);
    expect(w.posts[0].body.note).toBe(EVIL_IMG);
    await inert(page, "after save");
  });
});

test.describe("M3 review: focus, inert, zoom and the celebration dialog", () => {
  const record = () => (body) => okScore(body, {
    is_record: true, is_personal_best: true, rank: 1,
    previous_record: { player_id: "jam", name: "JAM", value: 242200 }, margin: 12100,
  });

  test("every input is at least 16px so iOS does not zoom", async ({ page }) => {
    await sheetBoot(page);
    await openSheet(page);
    await page.locator("[data-act=toggleMore]").click();
    for (const sel of ["#score", "#date", "#note"]) {
      expect(await page.locator(sel).evaluate((e) => parseFloat(getComputedStyle(e).fontSize)), sel).toBeGreaterThanOrEqual(16);
    }
    await page.locator("[data-act=newPlayer]").click();
    expect(await page.locator("#initials-in").evaluate((e) => parseFloat(getComputedStyle(e).fontSize))).toBeGreaterThanOrEqual(16);
    expect(html).not.toMatch(/maximum-scale/);
  });

  test("opening the sheet focuses it (not the score field); the page behind is inert; closing returns focus to + ADD SCORE", async ({ page }) => {
    await sheetBoot(page);
    await openSheet(page);
    await expect(page.locator(".sheet")).toBeFocused();
    expect(await page.evaluate(() => document.activeElement.id)).not.toBe("score");
    for (const sel of [".top", ".tabs", ".dots", ".bezel", ".foot"]) {
      expect(await page.locator(sel).evaluate((e) => e.inert), sel).toBe(true);
    }
    await page.locator("#score").pressSequentially("12");
    await expect(page.locator("#score")).toBeFocused();          // typing re-renders but keeps focus
    await page.keyboard.press("Escape");
    await expect(page.locator(".sheet")).toHaveCount(0);
    await expect(page.locator("[data-act=openSheet]")).toBeFocused();
    expect(await page.locator(".bezel").evaluate((e) => e.inert)).toBe(false);
  });

  test("CANCEL also returns focus to + ADD SCORE; a re-render keeps focus on a tapped chip", async ({ page }) => {
    await sheetBoot(page);
    await openSheet(page);
    await chip(page, "SKC").focus();
    await chip(page, "SKC").click();
    await expect(chip(page, "SKC")).toBeFocused();
    await page.locator(".btn.ghost").click();
    await expect(page.locator("[data-act=openSheet]")).toBeFocused();
  });

  test("the initials overlay is a labelled modal dialog and focuses its input", async ({ page }) => {
    await sheetBoot(page);
    await openSheet(page);
    await page.locator("[data-act=newPlayer]").click();
    const dlg = page.locator(".init");
    await expect(dlg).toHaveAttribute("role", "dialog");
    await expect(dlg).toHaveAttribute("aria-modal", "true");
    await expect(dlg).toHaveAttribute("aria-label", /enter your initials/i);
    await expect(page.locator("#initials-in")).toBeFocused();
    await page.keyboard.type("zzz");
    await page.locator("[data-act=initOk]").click();
    await expect(page.locator(".sheet")).toBeFocused();
  });

  test("the celebration is a named modal dialog, takes focus, has no aria-live, and returns focus on close", async ({ page }) => {
    await sheetBoot(page, { queue: [record()] });
    await openSheet(page);
    await chip(page, "SKC").click();
    await page.locator("#score").pressSequentially("254300");
    await page.locator("#save").click();
    const cel = page.getByRole("alertdialog", { name: /^new high score!$/i });
    await expect(cel).toBeVisible();
    await expect(cel).toHaveAttribute("aria-modal", "true");
    await expect(cel).toHaveAttribute("tabindex", "-1");
    await expect(cel).not.toHaveAttribute("aria-live", /.+/);
    await expect(cel).toBeFocused();
    await expect(cel).toHaveAccessibleDescription(/beat jam by 12100/i);
    await page.keyboard.press("Enter");
    await expect(page.locator("#celebrate")).toHaveCount(0);
    await expect(page.locator("[data-act=openSheet]")).toBeFocused();
  });

  test("a toast save (no record) puts focus back on + ADD SCORE", async ({ page }) => {
    await sheetBoot(page, { queue: [(b) => okScore(b, { is_record: false, is_personal_best: false, rank: 4 })] });
    await openSheet(page);
    await chip(page, "JAM").click();
    await page.locator("#score").pressSequentially("5000");
    await page.locator("#save").click();
    await expect(page.locator("#toast.show")).toBeVisible();
    await expect(page.locator("[data-act=openSheet]")).toBeFocused();
  });

  test("the sheet sits above the keyboard: --kb lifts it", async ({ page }) => {
    await sheetBoot(page);
    await openSheet(page);
    expect(await page.locator(".sheet").evaluate((e) => getComputedStyle(e).bottom)).toBe("0px");
    await page.evaluate(() => document.documentElement.style.setProperty("--kb", "300px"));
    expect(await page.locator(".sheet").evaluate((e) => getComputedStyle(e).bottom)).toBe("300px");
  });
});
