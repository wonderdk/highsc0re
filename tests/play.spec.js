// M2 acceptance 1-9: PLAY screen, initials entry, Worker POST, optimistic display.
// api.github.com and the Worker are both mocked with page.route; nothing real is called.
const { test, expect } = require("@playwright/test");
const fs = require("fs");
const path = require("path");
const { mockGithub, mockWorker, okScore, seedLocalStorage, stubFonts, newState, trackConsole, read, parseCsv, WORKER_ORIGIN } = require("./helpers");

const html = fs.readFileSync(path.join(__dirname, "..", "index.html"), "utf8");
const WRITE_KEY = html.match(/const WRITE_KEY = "([^"]*)"/)[1];

const EVIL_ID = 'x"><img src=x onerror=window.__xss=1>';
const EVIL_IMG = "<img src=x onerror=window.__xss=1>";

test.beforeEach(async ({ page }) => { await stubFonts(page); });

const settle = (page) => page.waitForTimeout(500);
const dirs = (s) => s.calls.filter((c) => c.kind === "dir");
const files = (s) => s.calls.filter((c) => c.kind === "file");
const playerChip = (page, name) => page.locator("button[data-act=pickPlayer]", { hasText: new RegExp("^" + name + "$", "i") });
const todayLocal = (page) => page.evaluate(() => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; });

/** Boot the PLAY screen with mocked GitHub + Worker. */
async function boot(page, { seed = { hs_recent_games: ["tetris-gb"] }, queue = [], hash = "#/play", clock = false } = {}) {
  const s = newState();
  const w = { queue: [...queue] };
  if (clock) await page.clock.install();
  if (seed) await seedLocalStorage(page, seed);
  await mockGithub(page, s);
  await mockWorker(page, w);
  const errors = trackConsole(page);
  await page.goto("./" + hash);
  await expect(page.locator("#save, a.game, table.board").first()).toBeVisible();
  await settle(page);
  return { s, w, errors };
}
async function tapper(page) {
  const st = { taps: 0 };
  st.tap = async (loc) => { st.taps++; await loc.click(); };
  return st;
}
const fireVisibility = (page) => page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));

test.describe("AC1 tap count", () => {
  test("default route is PLAY; last game preselected; player + type + SAVE is 2 taps", async ({ page }) => {
    const { w, errors } = await boot(page, { hash: "" });
    await expect(page.locator("#save")).toBeVisible(); // default route renders PLAY
    await expect(page.locator(".box.g-game")).toContainText(/tetris/i);
    const t = await tapper(page);
    await t.tap(playerChip(page, "JAM"));
    await page.locator("#score").pressSequentially("254300");
    await t.tap(page.locator("#save"));
    await expect.poll(() => w.posts.length).toBe(1);
    expect(t.taps).toBeLessThanOrEqual(3);
    expect(w.posts[0].body.game_id).toBe("tetris-gb");
    expect(errors).toEqual([]);
  });

  test("a different game costs one more tap: 3 taps total", async ({ page }) => {
    const { w } = await boot(page);
    const t = await tapper(page);
    await t.tap(page.locator("button.pick[data-act=pickGame][data-id=super-mario-bros-3-nes]"));
    await t.tap(playerChip(page, "SKC"));
    await page.locator("#score").pressSequentially("500000");
    await t.tap(page.locator("#save"));
    await expect.poll(() => w.posts.length).toBe(1);
    expect(t.taps).toBe(3);
    expect(w.posts[0].body.game_id).toBe("super-mario-bros-3-nes");
    expect(w.posts[0].body.player_id).toBe("skc");
  });

  test("RECENT row, ordered players (last player first, then by score count) and + GAME placeholder", async ({ page }) => {
    await boot(page, { seed: { hs_recent_games: ["dr-mario-gb", "tetris-gb"], hs_last_player: "ass" } });
    await expect(page.locator("body")).toContainText(/recent:/i);
    await expect(page.locator(".chips button.chip[data-act=pickGame]")).toHaveText([/dr\. mario/i, /tetris/i]);
    const names = (await page.locator("button[data-act=pickPlayer]").allInnerTexts()).map((x) => x.trim().toUpperCase());
    const scores = parseCsv(read("scores"));
    const count = (id) => scores.filter((r) => r.player_id === id).length;
    expect(names[0]).toBe("ASS");
    const rest = names.slice(1);
    const counts = rest.map((n) => count(n.toLowerCase()));
    expect(counts).toEqual([...counts].sort((a, b) => b - a));
    expect((await page.locator(".chips").last().locator("button").last().innerText()).trim()).toBe("+NEW");
    await page.locator("button[data-act=addGame]").click();
    await expect(page.locator("body")).toContainText("COMING SOON");
  });

  test("INSERT COIN on a board opens PLAY with that game selected", async ({ page }) => {
    await boot(page, { hash: "#/boards/super-mario-bros-nes", seed: { hs_recent_games: ["tetris-gb"] } });
    await page.locator("a.btn", { hasText: /insert coin/i }).click();
    await expect(page.locator("#save")).toBeVisible();
    await expect(page.locator(".box.g-game")).toContainText(/super mario bros\./i);
    await expect(page.locator(".box.g-game")).not.toContainText(/tetris/i);
  });
});

test.describe("AC2 exact POST", () => {
  test("one POST to /score with the 2.5 body and the write key header", async ({ page }) => {
    const { w } = await boot(page);
    await playerChip(page, "JAM").click();
    await page.locator("#score").pressSequentially("254 300");
    await page.locator("#save").click();
    await expect.poll(() => w.posts.length).toBe(1);
    await settle(page);
    expect(w.posts).toHaveLength(1);
    const p = w.posts[0];
    expect(p.url).toBe(WORKER_ORIGIN + "/score");
    expect(p.method).toBe("POST");
    expect(p.headers["x-highscore-key"]).toBe(WRITE_KEY);
    expect(p.headers["content-type"]).toContain("application/json");
    expect(p.body).toEqual({
      id: expect.stringMatching(/^s_[a-z0-9]{10}$/),
      game_id: "tetris-gb",
      player_id: "jam",
      new_player: null,
      value: 254300,
      played_at: await todayLocal(page),
      note: "",
      device: expect.stringMatching(/^d_[A-Za-z0-9-]{6,64}$/),
    });
    expect(Object.keys(p.body).sort()).toEqual(["device", "game_id", "id", "new_player", "note", "played_at", "player_id", "value"]);
    // device id persisted
    expect(await page.evaluate(() => localStorage.getItem("hs_device"))).toBe(p.body.device);
  });

  test("score input strips spaces, dots and commas; MORE sends date and note", async ({ page }) => {
    const { w } = await boot(page);
    await playerChip(page, "MDS").click();
    await page.locator("#score").pressSequentially("1,234. 5");
    await expect(page.locator("#score")).toHaveValue("12345");
    await expect(page.locator("#score")).toHaveAttribute("inputmode", "numeric");
    await page.locator("button[data-act=toggleMore]").click();
    await page.locator("#date").fill("2026-12-01");
    await page.locator("#note").fill("hello there");
    await page.locator("#score").focus();
    await page.keyboard.press("End");
    await page.keyboard.type("0"); // typing after MORE still works
    await page.locator("#save").click();
    await expect.poll(() => w.posts.length).toBe(1);
    expect(w.posts[0].body).toMatchObject({ value: 123450, played_at: "2026-12-01", note: "hello there", player_id: "mds" });
  });
});

test.describe("AC3 initials entry", () => {
  const open = async (page) => {
    const ctx = await boot(page);
    await page.locator("button[data-act=newPlayer]").click();
    await expect(page.locator("#initials-in")).toBeAttached();
    return ctx;
  };
  const slots = (page) => page.locator(".slot .ch").allInnerTexts().then((a) => a.map((x) => x.trim()));

  test("three slots start at AAA; tapping the up arrow of slot 1 three times gives D", async ({ page }) => {
    await open(page);
    await expect(page.locator("body")).toContainText(/enter your/i);
    expect(await slots(page)).toEqual(["A", "A", "A"]);
    const up = page.locator("button[data-act=slotUp]").first();
    for (let i = 0; i < 3; i++) await up.click();
    expect(await slots(page)).toEqual(["D", "A", "A"]);
    // down arrow wraps A -> 9, up from Z -> 0
    const down2 = page.locator("button[data-act=slotDown]").nth(1);
    await down2.click();
    expect((await slots(page))[1]).toBe("9");
    await page.locator("button[data-act=slotUp]").nth(1).click();
    expect((await slots(page))[1]).toBe("A");
    for (let i = 0; i < 26; i++) await page.locator("button[data-act=slotUp]").nth(2).click();
    expect((await slots(page))[2]).toBe("0");
  });

  test("typing skc gives SKC (keyboard); ! and ae-ligature are ignored", async ({ page }) => {
    await open(page);
    await page.keyboard.type("s!æk");
    await page.keyboard.type("c");
    expect(await slots(page)).toEqual(["S", "K", "C"]);
    // a fourth character is ignored
    await page.keyboard.type("x");
    expect(await slots(page)).toEqual(["S", "K", "C"]);
  });

  test("typing into the hidden input works the same; Backspace moves back", async ({ page }) => {
    await open(page);
    await page.locator(".slot .ch").first().click(); // focuses the hidden input
    await expect(page.locator("#initials-in")).toBeFocused();
    await page.keyboard.type("sk!æ7");
    expect(await slots(page)).toEqual(["S", "K", "7"]);
    await page.keyboard.press("Backspace");
    await page.keyboard.type("c");
    expect(await slots(page)).toEqual(["S", "K", "C"]);
  });

  test("OK returns to PLAY with the new initials as a selected chip; nothing is sent until SAVE", async ({ page }) => {
    const { w } = await open(page);
    await page.keyboard.type("qrs");
    await page.locator("button[data-act=initOk]").click();
    await expect(page.locator("#save")).toBeVisible();
    const chip = page.locator("button.chip.on", { hasText: /^QRS$/ });
    await expect(chip).toBeVisible();
    await settle(page);
    expect(w.posts).toHaveLength(0);
  });

  test("BACK leaves the initials screen without choosing", async ({ page }) => {
    await open(page);
    await page.locator("button[data-act=initBack]").click();
    await expect(page.locator("#save")).toBeVisible();
    await expect(page.locator("button.chip.on", { hasText: /^AAA$/ })).toHaveCount(0);
  });
});

test.describe("AC4 taken initials", () => {
  test("typing JAM shows JAM IS TAKEN and disables OK; any case; arrows too", async ({ page }) => {
    await boot(page);
    await page.locator("button[data-act=newPlayer]").click();
    await page.keyboard.type("jam");
    await expect(page.locator("body")).toContainText("JAM IS TAKEN");
    await expect(page.locator("body")).toContainText(/pick three others/i);
    await expect(page.locator("button[data-act=initOk]")).toBeDisabled();
    // change one letter via the arrow: no longer taken
    await page.locator("button[data-act=slotUp]").nth(2).click();
    await expect(page.locator("body")).not.toContainText("IS TAKEN");
    await expect(page.locator("button[data-act=initOk]")).toBeEnabled();
  });
});

test.describe("AC5 new player in one request", () => {
  test("SAVE with new initials sends one request with new_player and no player_id", async ({ page }) => {
    const { w } = await boot(page);
    await page.locator("button[data-act=newPlayer]").click();
    await page.keyboard.type("zed");
    await page.locator("button[data-act=initOk]").click();
    await page.locator("#score").pressSequentially("777");
    await page.locator("#save").click();
    await expect.poll(() => w.posts.length).toBe(1);
    await settle(page);
    expect(w.posts).toHaveLength(1);
    expect(w.posts[0].body.new_player).toEqual({ initials: "ZED" });
    expect(w.posts[0].body.player_id).toBeNull();
    expect(w.posts[0].body.value).toBe(777);
    // the new player row is visible straight away on the board
    await expect(page.locator("table.board tbody tr td:nth-child(3)", { hasText: /^ZED$/ })).toBeVisible();
  });
});

test.describe("AC6 409 initials_taken", () => {
  test("reopens the initials screen with the taken message", async ({ page }) => {
    const { w } = await boot(page, { queue: [{ status: 409, json: { ok: false, error: "initials_taken", field: "new_player.initials", message: "taken" } }] });
    await page.locator("button[data-act=newPlayer]").click();
    await page.keyboard.type("zzz");
    await page.locator("button[data-act=initOk]").click();
    await page.locator("#score").pressSequentially("10");
    await page.locator("#save").click();
    await expect.poll(() => w.posts.length).toBe(1);
    await expect(page.locator("body")).toContainText("ZZZ IS TAKEN");
    await expect(page.locator("#initials-in")).toBeAttached();
    await expect(page.locator("button[data-act=initOk]")).toBeDisabled();
    // pick other initials and save again: works, and the typed score survived
    await page.keyboard.type("");
    await page.locator("button[data-act=slotUp]").nth(2).click();
    await page.locator("button[data-act=initOk]").click();
    await expect(page.locator("#score")).toHaveValue("10");
    await page.locator("#save").click();
    await expect.poll(() => w.posts.length).toBe(2);
    expect(w.posts[1].body.new_player).toEqual({ initials: "ZZ0" });
  });
});

test.describe("AC7 optimistic display, stale refetch, pending cleanup", () => {
  test("after a 200 the score shows on the board at once and survives a stale CSV; pending clears when the CSV has it", async ({ page }) => {
    const { s, w } = await boot(page, { clock: true });
    await playerChip(page, "JAM").click();
    await page.locator("#score").pressSequentially("300000");
    await page.locator("#save").click();
    await expect.poll(() => w.posts.length).toBe(1);
    const body = w.posts[0].body;
    await expect.poll(() => page.evaluate(() => location.hash)).toMatch(/^#\/boards\/tetris-gb/);
    const rows = page.locator("table.board tbody tr");
    await expect(rows).toHaveCount(7);
    await expect(rows.first()).toContainText("300000");
    await expect(rows.first()).toContainText("JAM");
    expect(JSON.parse(await page.evaluate(() => localStorage.getItem("hs_pending"))).some((p) => p.file === "scores" && p.row.id === body.id)).toBe(true);

    // Stale refetch: a new sha but the OLD csv text (replica lag). The score must stay.
    s.calls.length = 0;
    s.shas.scores = "sha-s2";
    await page.clock.fastForward(16000);
    await fireVisibility(page);
    await expect.poll(() => files(s).length).toBe(1);
    await settle(page);
    await expect(rows).toHaveCount(7);
    await expect(rows.first()).toContainText("300000");
    expect(JSON.parse(await page.evaluate(() => localStorage.getItem("hs_pending"))).filter((p) => p.file === "scores")).toHaveLength(1);

    // A page reload with the stale CSV also keeps it (pending is in localStorage)
    await page.reload();
    await expect(page.locator("table.board tbody tr")).toHaveCount(7);

    // Now the CSV contains it: pending is cleared and there is no duplicate row.
    s.shas.scores = "sha-s3";
    s.texts.scores = read("scores") + `${body.id},tetris-gb,jam,300000,300000,${body.played_at},,${body.device},2026-12-09T12:00:00Z\n`;
    await page.clock.fastForward(16000);
    await fireVisibility(page);
    await expect.poll(async () => JSON.parse((await page.evaluate(() => localStorage.getItem("hs_pending"))) || "[]").filter((p) => p.file === "scores").length).toBe(0);
    await expect(page.locator("table.board tbody tr")).toHaveCount(7);
  });

  test("pending rows older than 15 minutes are dropped", async ({ page }) => {
    const old = { file: "scores", at: Date.now() - 16 * 60 * 1000, row: { id: "s_old0000001", game_id: "tetris-gb", player_id: "jam", value: "999999", display: "999999", played_at: "2026-12-01", note: "", device: "d_x", created_at: "2026-12-01T00:00:00Z" } };
    await boot(page, { seed: { hs_pending: [old] }, hash: "#/boards/tetris-gb" });
    await expect(page.locator("table.board tbody tr")).toHaveCount(6);
  });
});

test.describe("AC8 503 busy keeps the form; retry sends the identical id", () => {
  test("503 then 200", async ({ page }) => {
    const { w } = await boot(page, { queue: [{ status: 503, json: { ok: false, error: "busy", message: "busy" } }] });
    await playerChip(page, "SKC").click();
    await page.locator("#score").pressSequentially("424242");
    await page.locator("#save").click();
    await expect.poll(() => w.posts.length).toBe(1);
    await expect(page.locator("#save")).toContainText("BUSY - TAP TO RETRY");
    await expect(page.locator("#score")).toHaveValue("424242");
    await expect(page.locator("button.chip.on", { hasText: /^SKC$/ })).toBeVisible();
    await page.locator("#save").click();
    await expect.poll(() => w.posts.length).toBe(2);
    expect(w.posts[1].body).toEqual(w.posts[0].body);
    expect(w.posts[1].body.id).toBe(w.posts[0].body.id);
    await expect.poll(() => page.evaluate(() => location.hash)).toMatch(/^#\/boards\/tetris-gb/);
  });

  test("editing the score after a failure starts a fresh id", async ({ page }) => {
    const { w } = await boot(page, { queue: [{ status: 503, json: { ok: false, error: "busy" } }] });
    await playerChip(page, "SKC").click();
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

  test("network failure to the Worker keeps the form and offers retry", async ({ page }) => {
    const s = newState();
    await seedLocalStorage(page, { hs_recent_games: ["tetris-gb"] });
    await mockGithub(page, s);
    await page.route(WORKER_ORIGIN + "/**", (r) => (r.request().method() === "OPTIONS"
      ? r.fulfill({ status: 204, headers: { "access-control-allow-origin": "*", "access-control-allow-headers": "*" } })
      : r.abort("failed")));
    await page.goto("./#/play");
    await playerChip(page, "SKC").click();
    await page.locator("#score").pressSequentially("55");
    await page.locator("#save").click();
    await expect(page.locator("#save")).toContainText("NO CONNECTION");
    await expect(page.locator("#score")).toHaveValue("55");
  });
});

test.describe("AC9 validation", () => {
  test("empty score: no request, input marked bad and aria-invalid", async ({ page }) => {
    const { w } = await boot(page);
    await playerChip(page, "JAM").click();
    await page.locator("#save").click();
    await expect(page.locator("#score")).toHaveClass(/\bbad\b/);
    await expect(page.locator("#score")).toHaveAttribute("aria-invalid", "true");
    await expect(page.locator("[role=alert]")).toBeVisible();
    await settle(page);
    expect(w.posts).toHaveLength(0);
    // typing then saving works (the red mark itself is only dropped at the next render)
    await page.locator("#score").pressSequentially("5");
    await page.locator("#save").click();
    await expect.poll(() => w.posts.length).toBe(1);
  });

  for (const bad of ["abc", "12a", "1e5", "-5"]) {
    test(`score "${bad}": no request, marked bad`, async ({ page }) => {
      const { w } = await boot(page);
      await playerChip(page, "JAM").click();
      await page.locator("#score").pressSequentially(bad);
      await page.locator("#save").click();
      await expect(page.locator("#score")).toHaveClass(/\bbad\b/);
      await expect(page.locator("#score")).toHaveAttribute("aria-invalid", "true");
      await settle(page);
      expect(w.posts).toHaveLength(0);
    });
  }

  test("no player picked: no request and a visible message", async ({ page }) => {
    const { w } = await boot(page);
    await page.locator("#score").pressSequentially("100");
    await page.locator("#save").click();
    await expect(page.locator("[role=alert]")).toContainText(/pick a player/i);
    await settle(page);
    expect(w.posts).toHaveLength(0);
  });

  test("a 400 with field value marks the score input", async ({ page }) => {
    const { w } = await boot(page, { queue: [{ status: 400, json: { ok: false, error: "invalid_field", field: "value", message: "VALUE TOO BIG" } }] });
    await playerChip(page, "JAM").click();
    await page.locator("#score").pressSequentially("99999999999");
    // 11 digits fails the client rule first; use a 10-digit number for the server-side 400
    await page.locator("#score").fill("9999999999");
    await page.locator("#save").click();
    await expect.poll(() => w.posts.length).toBe(1);
    await expect(page.locator("#score")).toHaveClass(/\bbad\b/);
    await expect(page.locator("#score")).toHaveAttribute("aria-invalid", "true");
    await expect(page.locator("[role=alert]")).toContainText("CHECK THE SCORE");
  });
});

test.describe("background refetch while typing", () => {
  test("a refetch that changes data keeps the half-typed score and focus", async ({ page }) => {
    const { s } = await boot(page, { clock: true });
    await playerChip(page, "JAM").click();
    await page.locator("#score").click();
    await page.locator("#score").pressSequentially("12");
    s.calls.length = 0;
    s.shas.players = "sha-pl2";
    s.texts.players = read("players") + "nu1,NU1,2026-12-01T00:00:00Z\n";
    await page.clock.fastForward(16000);
    await fireVisibility(page);
    await expect(page.locator("button[data-act=pickPlayer]", { hasText: /^NU1$/ })).toBeVisible(); // proves a re-render happened
    await expect(page.locator("#score")).toHaveValue("12");
    expect(await page.evaluate(() => document.activeElement && document.activeElement.id)).toBe("score");
    await page.keyboard.type("34");
    await expect(page.locator("#score")).toHaveValue("1234");
    await expect(page.locator("button.chip.on", { hasText: /^JAM$/ })).toBeVisible(); // selection kept too
  });

  test("a refetch on the initials screen keeps the typed letters", async ({ page }) => {
    const { s } = await boot(page, { clock: true });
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

test.describe("XSS in saved data", () => {
  const assertInert = async (page, where) => {
    expect(await page.evaluate(() => window.__xss), where).toBeUndefined();
    expect(await page.locator("#app img").count(), where + " img").toBe(0);
  };

  test("a 200 response carrying markup in player, id and note renders as text", async ({ page }) => {
    const evil = (body) => ({
      status: 200,
      json: {
        ok: true, duplicate: false, player_created: true, rank: 1, is_record: false, is_personal_best: false, previous_record: null, margin: 0, commit: "x",
        score: { id: body.id, game_id: "tetris-gb", player_id: EVIL_ID, value: "999999", display: "999999", played_at: "2026-12-01", note: EVIL_IMG, device: body.device, created_at: "2026-12-01T00:00:00Z" },
        player: { id: EVIL_ID, name: EVIL_IMG, created_at: "2026-12-01T00:00:00Z" },
      },
    });
    const { w } = await boot(page, { queue: [evil] });
    await page.locator("button[data-act=newPlayer]").click();
    await page.keyboard.type("zed");
    await page.locator("button[data-act=initOk]").click();
    await page.locator("#score").pressSequentially("5");
    await page.locator("#save").click();
    await expect.poll(() => w.posts.length).toBe(1);
    await expect(page.locator("table.board")).toBeVisible();
    await assertInert(page, "board");
    await expect(page.locator("table.board tbody tr").first()).toContainText(/<img src=x onerror=window\.__xss=1>/i);
    await page.goto("./#/player/" + encodeURIComponent(EVIL_ID));
    await expect(page.locator(".center.g-yellow")).toContainText(/<img/i);
    await assertInert(page, "player page");
    await page.goto("./#/play");
    await expect(page.locator("#save")).toBeVisible();
    await assertInert(page, "play chips");
    await page.reload();
    await expect(page.locator("#save")).toBeVisible();
    await assertInert(page, "after reload (hs_pending)");
  });

  test("markup in hs_pending renders as text on boards, player page and PLAY", async ({ page }) => {
    const created = "2026-12-01T00:00:00Z";
    const pending = [
      { file: "players", at: Date.now(), row: { id: EVIL_ID, name: EVIL_IMG, created_at: created } },
      { file: "scores", at: Date.now(), row: { id: "s_xss0000001", game_id: "tetris-gb", player_id: EVIL_ID, value: "999999", display: "999999", played_at: "2026-12-01", note: EVIL_IMG, device: "d_x", created_at: created } },
    ];
    await boot(page, { seed: { hs_pending: pending, hs_recent_games: ["tetris-gb"] }, hash: "#/boards/tetris-gb" });
    await expect(page.locator("table.board tbody tr")).toHaveCount(7);
    await assertInert(page, "board");
    await expect(page.locator("table.board tbody tr").first()).toContainText(/<img/i);
    await page.goto("./#/player/" + encodeURIComponent(EVIL_ID));
    await expect(page.locator(".center.g-yellow")).toContainText(/<img/i);
    await assertInert(page, "player");
    await page.goto("./#/boards");
    await expect(page.locator("a.game").first()).toBeVisible();
    await assertInert(page, "boards list");
    await page.goto("./#/play");
    await expect(page.locator("#save")).toBeVisible();
    await assertInert(page, "play");
    await page.goto("./#/boards/tetris-gb?player=" + encodeURIComponent(EVIL_ID));
    await assertInert(page, "board with player filter");
  });
});

test.describe("PLAY screen basics", () => {
  test("no console errors, 44px targets and no horizontal scroll on PLAY and the initials screen", async ({ page }) => {
    const { errors } = await boot(page);
    const check = async (where) => {
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), where + " h-scroll").toBe(true);
      const small = await page.evaluate(() => {
        const out = [];
        document.querySelectorAll("a, button, input, select, textarea").forEach((el) => {
          const r = el.getBoundingClientRect();
          if (r.width === 0 && r.height === 0) return;
          if (el.id === "initials-in") return; // hidden helper input
          if (r.height < 43.99) out.push(el.outerHTML.slice(0, 90) + " h=" + r.height);
        });
        return out;
      });
      expect(small, where + " touch targets").toEqual([]);
      const text = await page.locator("body").innerText();
      expect(text, where + " uppercase").toBe(text.toUpperCase());
    };
    await check("play");
    await page.locator("button[data-act=toggleMore]").click();
    await check("play + more");
    await page.locator("button[data-act=newPlayer]").click();
    await check("initials");
    expect(errors).toEqual([]);
  });
});
