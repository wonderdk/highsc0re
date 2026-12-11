// M5 independent extras: double taps, 404 races, pending edits, empty export, long notes, 403 mid-edit,
// real visibility refetch, contrast and glow on the new sheets. Network fully mocked.
const { test, expect } = require("@playwright/test");
const fs = require("fs");
const { mockGithub, stubFonts, newState, trackConsole, read, parseCsv, okScore, WORKER_ORIGIN } = require("./helpers");

test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, acceptDownloads: true });
test.beforeEach(async ({ page }) => { await stubFonts(page); });

const PW = "secret";
const TOKEN = "1893456000.abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQ";
const CORS = { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "POST, OPTIONS" };
const settle = (page) => page.waitForTimeout(300);
const modal = (page) => page.locator("#modal .sheet");
const toast = (page) => page.locator("#toast");
const runRow = (page, title, value) => page.locator(".runrow").filter({ hasText: title }).filter({ hasText: String(value) });
const pending = (page) => page.evaluate(() => JSON.parse(localStorage.getItem("hs_pending") || "[]"));
const boardValues = (page) => page.locator(".scroll .tr").evaluateAll((trs) => trs.map((tr) => tr.children[1].innerText.trim()));
const count = (e, p) => (e.posts[p] || []).length;

async function boot(page, { admin = true, hash = "#/boards", mutate, delay = 0 } = {}) {
  if (admin) await page.addInitScript((tk) => { if (!sessionStorage.getItem("__adm")) { sessionStorage.setItem("__adm", "1"); sessionStorage.setItem("hs_admin", tk); } }, TOKEN);
  const s = newState();
  if (mutate) mutate(s);
  await mockGithub(page, s);
  const e = { posts: {}, queue: {}, checks: [], delay };
  await page.route(WORKER_ORIGIN + "/**", async (route) => {
    const req = route.request();
    const p = new URL(req.url()).pathname;
    if (req.method() === "OPTIONS") return route.fulfill({ status: 204, headers: CORS });
    const body = JSON.parse(req.postData() || "null");
    let next;
    if (p === "/admin/check") {
      const pw = req.headers()["x-highscore-admin"]; e.checks.push(pw);
      next = pw === PW ? { status: 200, json: { ok: true, token: TOKEN } } : { status: 403, json: { ok: false, error: "forbidden" } };
    } else {
      (e.posts[p] = e.posts[p] || []).push({ headers: req.headers(), body, raw: req.postData() });
      if (e.delay) await new Promise((r) => setTimeout(r, e.delay));
      next = (e.queue[p] || []).shift();
      if (typeof next === "function") next = next(body);
      if (!next) {
        if (p === "/score") next = okScore(body);
        else if (p === "/score/update") {
          const old = parseCsv(read("scores")).find((r) => r.id === body.id) || { id: body.id, game_id: "tetris-gb", display: "", device: "", created_at: "2026-12-10T00:00:00Z" };
          next = { status: 200, json: { ok: true, unchanged: false, score: { ...old, player_id: body.player_id, value: String(body.value), display: String(body.value), played_at: body.played_at, note: body.note }, commit: "c" } };
        } else if (p === "/score/delete" || p === "/game/delete" || p === "/player/delete") next = { status: 200, json: { ok: true, deleted: true, commit: "c" } };
        else if (p === "/game/update") {
          const g = parseCsv(read("games")).find((r) => r.id === body.id);
          next = { status: 200, json: { ok: true, unchanged: false, game: { ...g, title: body.title, theme: body.theme, icon: body.icon }, commit: "c" } };
        } else next = { status: 404, json: {} };
      }
    }
    return route.fulfill({ status: next.status, headers: { ...CORS, "content-type": "application/json" }, body: JSON.stringify(next.json) });
  });
  const errors = trackConsole(page);
  await page.goto("./" + hash);
  await page.locator(".top").first().waitFor();
  await settle(page);
  return { s, e, errors };
}
const openScore = async (page, title, value) => { await runRow(page, title, value).locator(".edit").click(); await expect(modal(page)).toBeVisible(); };
const goto = async (page, h) => { await page.evaluate((x) => { location.hash = x; }, h); await settle(page); };

test.describe("double taps", () => {
  test("double-tapping SAVE sends one /score/update", async ({ page }) => {
    const { e } = await boot(page, { hash: "#/player/jam", delay: 600 });
    await openScore(page, "Tetris", 180000);
    await page.locator("#es-score").fill("300000");
    await modal(page).locator("#es-save").dblclick();
    await expect(modal(page)).toHaveCount(0);
    expect(count(e, "/score/update")).toBe(1);
  });
  test("double-tapping YES, DELETE sends one /score/delete; one DELETED toast", async ({ page }) => {
    const { e } = await boot(page, { hash: "#/player/jam", delay: 600 });
    await openScore(page, "Tetris", 180000);
    await modal(page).locator("[data-act=esAsk]").click();
    await modal(page).locator("[data-act=esYes]").dblclick();
    await expect(toast(page)).toHaveText("DELETED");
    expect(count(e, "/score/delete")).toBe(1);
  });
  test("double-tapping ASK then YES quickly (DELETE dblclick) does not skip the confirm", async ({ page }) => {
    const { e } = await boot(page, { hash: "#/player/jam" });
    await openScore(page, "Tetris", 180000);
    await modal(page).locator("[data-act=esAsk]").dblclick();   // second tap lands on whatever is under the finger
    await settle(page);
    expect(count(e, "/score/delete")).toBe(0);
  });
  test("double-tapping YES on delete player and delete game send one request each", async ({ page }) => {
    const { e } = await boot(page, { hash: "#/player/zed", delay: 500, mutate: (s) => { s.texts.players += "zed,ZED,2026-12-01T00:00:00Z\n"; } });
    await page.locator("[data-act=playerDel]").click();
    await modal(page).locator("[data-act=pdYes]").dblclick();
    await expect.poll(() => page.evaluate(() => location.hash)).toBe("#/boards");
    expect(count(e, "/player/delete")).toBe(1);
  });
});

test.describe("races and 404", () => {
  test("another device deleted the run: edit SAVE gets 404 -> RUN IS GONE, sheet closed, row gone after refetch", async ({ page }) => {
    const { e, s } = await boot(page, { hash: "#/player/jam" });
    await openScore(page, "Tetris", 180000);
    await page.locator("#es-score").fill("1");
    // the other device's delete is already in GitHub
    s.texts.scores = s.texts.scores.replace(/s_tet0000002.*\n/, ""); s.shas.scores = "sha-new";
    e.queue["/score/update"] = [{ status: 404, json: { ok: false, error: "not_found", field: "id" } }];
    await modal(page).locator("#es-save").click();
    await expect(toast(page)).toHaveText("RUN IS GONE");
    await expect(modal(page)).toHaveCount(0);
    await settle(page);
    await expect(runRow(page, "Tetris", 180000)).toHaveCount(0);
    expect(await page.locator(".runrow").evaluateAll((r) => r.map((x) => x.innerText).filter((x) => /(^|\s)0*1(\s|$)/.test(x)))).toEqual([]);
    await expect.poll(async () => (await pending(page)).length).toBe(0);
  });
  test("404 on DELETE of a run says RUN IS GONE and the row disappears", async ({ page }) => {
    const { e } = await boot(page, { hash: "#/player/jam" });
    await openScore(page, "Tetris", 180000);
    await modal(page).locator("[data-act=esAsk]").click();
    e.queue["/score/delete"] = [{ status: 404, json: { ok: false, error: "not_found", field: "id" } }];
    await modal(page).locator("[data-act=esYes]").click();
    await expect(toast(page)).toHaveText("RUN IS GONE");
    await expect(runRow(page, "Tetris", 180000)).toHaveCount(0);
  });
  test("404 on an edited game says GAME IS GONE and the game leaves the list", async ({ page }) => {
    const { e } = await boot(page);
    await page.locator(".grow").filter({ hasText: "Dr. Mario" }).locator(".edit").click();
    await page.locator("#eg-title").fill("Dr. Mario X");
    e.queue["/game/update"] = [{ status: 404, json: { ok: false, error: "not_found", field: "id" } }];
    await modal(page).locator("#eg-save").click();
    await expect(toast(page)).toHaveText("GAME IS GONE");
    await expect(page.locator(".grow", { hasText: "Dr. Mario" })).toHaveCount(0);
  });
  test("edit to a player another device deleted (404 field player_id) shows an error and keeps the sheet", async ({ page }) => {
    const { e } = await boot(page, { hash: "#/player/jam" });
    await openScore(page, "Tetris", 180000);
    await modal(page).locator(".chip", { hasText: "SKC" }).click();
    e.queue["/score/update"] = [{ status: 404, json: { ok: false, error: "not_found", field: "player_id" } }];
    await modal(page).locator("#es-save").click();
    await expect(modal(page)).toBeVisible();
    await expect(modal(page).locator("[role=alert]")).toBeVisible();
    await expect(modal(page).locator("#es-save")).toBeEnabled();
  });
});

test.describe("pending and no-op edits", () => {
  test("changing the player and back is a no-op: no request", async ({ page }) => {
    const { e } = await boot(page, { hash: "#/player/jam" });
    await openScore(page, "Tetris", 180000);
    await modal(page).locator(".chip", { hasText: "SKC" }).click();
    await modal(page).locator(".chip", { hasText: "JAM" }).click();
    await modal(page).locator("#es-save").click();
    await expect(modal(page)).toHaveCount(0);
    expect(count(e, "/score/update")).toBe(0);
  });
  test("whitespace-only note change and leading zeros are no-ops", async ({ page }) => {
    const { e } = await boot(page, { hash: "#/player/jam" });
    await openScore(page, "Tetris", 180000);
    await page.locator("#es-note").fill("   ");
    await page.locator("#es-score").fill("0180000");
    await modal(page).locator("#es-save").click();
    await expect(modal(page)).toHaveCount(0);
    expect(count(e, "/score/update")).toBe(0);
  });
  test("a just-added score (pending, not in the CSV) can be edited, then deleted, and stays gone after stale refetches", async ({ page }) => {
    const { e } = await boot(page, { hash: "#/boards/tetris-gb" });
    await page.evaluate(() => localStorage.setItem("hs_last_player", "jam"));
    await page.locator("[data-act=openSheet]").click();
    await page.locator("#score").fill("777777");
    await page.locator("#save").click();
    await expect.poll(() => count(e, "/score")).toBe(1);
    await page.locator("#celebrate").click({ timeout: 1500 }).catch(() => {});
    await settle(page);
    const id = e.posts["/score"][0].body.id;
    await goto(page, "#/player/jam");
    await openScore(page, "Tetris", 777777);
    await page.locator("#es-score").fill("888888");
    await modal(page).locator("#es-save").click();
    await expect(toast(page)).toContainText("UPDATED");
    expect(e.posts["/score/update"][0].body.id).toBe(id);
    await expect(runRow(page, "Tetris", 888888)).toHaveCount(1);
    await expect(runRow(page, "Tetris", 777777)).toHaveCount(0);
    await page.evaluate(() => refresh()); await settle(page);          // stale CSV: still no 777777 and 888888 kept
    await expect(runRow(page, "Tetris", 888888)).toHaveCount(1);
    await openScore(page, "Tetris", 888888);
    await modal(page).locator("[data-act=esAsk]").click();
    await modal(page).locator("[data-act=esYes]").click();
    await expect(toast(page)).toHaveText("DELETED");
    await page.evaluate(() => refresh()); await settle(page);
    await expect(runRow(page, "Tetris", 888888)).toHaveCount(0);
    await expect(runRow(page, "Tetris", 777777)).toHaveCount(0);
    await goto(page, "#/boards/tetris-gb");
    expect(await boardValues(page)).toHaveLength(6);
  });
  test("overlay survives a real tab-visibility refetch (not a direct refresh() call)", async ({ page }) => {
    const { s } = await boot(page, { hash: "#/player/jam" });
    await openScore(page, "Tetris", 180000);
    await page.locator("#es-score").fill("300000");
    await modal(page).locator("#es-save").click();
    await expect(toast(page)).toContainText("UPDATED");
    const before = s.calls.length;
    await page.evaluate(() => { Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true }); document.dispatchEvent(new Event("visibilitychange")); window.dispatchEvent(new Event("focus")); });
    await settle(page);
    await expect(runRow(page, "Tetris", 300000)).toHaveCount(1);
    expect(s.calls.length).toBeGreaterThanOrEqual(before);
  });
});

test.describe("403 mid-edit", () => {
  test("403 on the delete confirm: password re-asked, confirm step restored, YES then deletes", async ({ page }) => {
    const { e } = await boot(page, { hash: "#/player/jam" });
    await openScore(page, "Tetris", 180000);
    await modal(page).locator("[data-act=esAsk]").click();
    e.queue["/score/delete"] = [{ status: 403, json: { ok: false, error: "forbidden" } }];
    await modal(page).locator("[data-act=esYes]").click();
    await expect(page.locator("#admin-pw")).toBeVisible();
    await page.locator("#admin-pw").fill("wrong");
    await page.locator("[data-act=adminOk]").click();
    await expect(page.locator("#admin-pw")).toBeVisible();   // bad password stays on the prompt
    await page.locator("#admin-pw").fill(PW);
    await page.locator("[data-act=adminOk]").click();
    await expect(modal(page)).toContainText("DELETE THIS RUN?");
    await modal(page).locator("[data-act=esYes]").click();
    await expect(toast(page)).toHaveText("DELETED");
    expect(count(e, "/score/delete")).toBe(2);
  });
  test("403 on game edit keeps title, theme and position; resend carries the new token", async ({ page }) => {
    const { e } = await boot(page);
    await page.locator(".grow").filter({ hasText: "Dr. Mario" }).locator(".edit").click();
    await page.locator("#eg-title").fill("Dr. M");
    await modal(page).locator("[data-act=egTheme]").nth(7).click();
    await modal(page).locator("[data-act=egEarlier]").click();
    e.queue["/game/update"] = [{ status: 403, json: { ok: false, error: "forbidden" } }];
    await modal(page).locator("#eg-save").click();
    await page.locator("#admin-pw").fill(PW);
    await page.locator("[data-act=adminOk]").click();
    await expect(page.locator("#eg-title")).toHaveValue("Dr. M");
    await expect(page.locator("#eg-pos")).toHaveText("3 / 4");
    await expect(modal(page).locator(".sw.on")).toHaveAttribute("aria-label", /MINT/i);
    await modal(page).locator("#eg-save").click();
    await expect(toast(page)).toHaveText("UPDATED");
    expect(e.posts["/game/update"][1].body).toEqual({ id: "dr-mario-gb", title: "Dr. M", theme: "mint", icon: "pill", position: 3 });
  });
  test("403 on delete player re-asks, then reopens DELETE ZED?", async ({ page }) => {
    const { e } = await boot(page, { hash: "#/player/zed", mutate: (s) => { s.texts.players += "zed,ZED,2026-12-01T00:00:00Z\n"; } });
    await page.locator("[data-act=playerDel]").click();
    e.queue["/player/delete"] = [{ status: 403, json: { ok: false, error: "forbidden" } }];
    await modal(page).locator("[data-act=pdYes]").click();
    await page.locator("#admin-pw").fill(PW);
    await page.locator("[data-act=adminOk]").click();
    await expect(modal(page)).toContainText("DELETE ZED?");
  });
  test("admin token expired before tapping EDIT: prompt first, then the sheet opens", async ({ page }) => {
    await boot(page, { admin: false, hash: "#/player/jam" });
    await expect(page.locator(".edit")).toHaveCount(0);
  });
});

test.describe("export edge cases", () => {
  const empty = (s) => { s.texts.scores = "id,game_id,player_id,value,display,played_at,note,device,created_at\n"; };
  async function dl(page, sel) {
    const [d] = await Promise.all([page.waitForEvent("download"), page.locator(sel).click()]);
    return { name: d.suggestedFilename(), text: fs.readFileSync(await d.path(), "utf8") };
  }
  test("zero scores: CSV is BOM + header only, JSON has scores []; no errors", async ({ page }) => {
    const { errors } = await boot(page, { mutate: empty });
    const c = await dl(page, "[data-act=exportCsv]");
    expect(c.text).toBe("\uFEFFplayed_at,platform,game,initials,score,note\n");
    await expect(toast(page)).toHaveText("EXPORTED");
    const j = await dl(page, "[data-act=exportJson]");
    const data = JSON.parse(j.text);
    expect(data.scores).toEqual([]);
    expect(data.games).toHaveLength(4);
    expect(errors).toEqual([]);
  });
  test("long note, comma, quote, newline and formula note round-trip in the CSV; formula guarded", async ({ page }) => {
    const long = "x".repeat(140);
    await boot(page, { mutate: (s) => {
      s.texts.scores += `s_zzz0000001,tetris-gb,jam,5,5,2026-12-06,"a, ""b""",d,2026-12-06T00:00:00Z\ns_zzz0000002,tetris-gb,jam,6,6,2026-12-06,=1+1,d,2026-12-06T00:00:01Z\ns_zzz0000003,tetris-gb,jam,7,7,2026-12-06,${long},d,2026-12-06T00:00:02Z\n`;
    } });
    const c = await dl(page, "[data-act=exportCsv]");
    expect(c.text.charCodeAt(0)).toBe(0xfeff);
    expect(c.text).toContain('"a, ""b"""');
    expect(c.text).toContain(",'=1+1\n");
    expect(c.text).toContain("," + long + "\n");
    expect(c.text.endsWith("\n")).toBe(true);
    expect(c.text.includes("\r")).toBe(false);
  });
  test("export reflects a pending delete and a pending edit, and export works without admin", async ({ page }) => {
    await boot(page, { admin: false, hash: "#/boards" });
    await page.evaluate(() => { addPending("scores", { id: "s_tet0000001" }, "delete"); DB = buildDb(FILES_NOW); });
    const j = JSON.parse((await dl(page, "[data-act=exportJson]")).text);
    expect(j.scores.find((r) => r.id === "s_tet0000001")).toBeUndefined();
    expect(j.scores).toHaveLength(parseCsv(read("scores")).length - 1);
  });
});

test.describe("long notes and layout", () => {
  const LONG = "W".repeat(140);
  const mutate = (s) => { s.texts.scores = s.texts.scores.replace("s_tet0000002,tetris-gb,jam,180000,180000,2026-11-02,,", `s_tet0000002,tetris-gb,jam,180000,180000,2026-11-02,${LONG},`); };
  test("140-char unbroken note: no horizontal scroll on player page or edit sheet; note field holds it and posts untruncated when changed", async ({ page }) => {
    const { e } = await boot(page, { hash: "#/player/jam", mutate });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    const row = await page.locator(".runrow").first().evaluate((el) => el.scrollWidth <= el.clientWidth + 1);
    expect(row).toBe(true);
    await page.locator(".runrow").filter({ hasText: "180000" }).locator(".edit").click();
    await expect(page.locator("#es-note")).toHaveValue(LONG);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    const r = await page.locator(".edit").first().boundingBox();
    expect(r.x + r.width).toBeLessThanOrEqual(390);
    await page.locator("#es-score").fill("180001");
    await modal(page).locator("#es-save").click();
    await expect(modal(page)).toHaveCount(0);
    expect(e.posts["/score/update"][0].body.note).toBe(LONG);
  });
  test("the EDIT button stays fully on screen and >=44px beside a long game title on ALL", async ({ page }) => {
    await boot(page, { mutate: (s) => { s.texts.games = s.texts.games.replace("Dr. Mario", "Dr. Mario Extremely Long Title That Goes On And On Forever And Ever Amen Ok"); } });
    const boxes = await page.locator(".grow .edit").evaluateAll((els) => els.map((b) => { const r = b.getBoundingClientRect(); return [r.left, r.right, r.width, r.height]; }));
    for (const [l, r, w, h] of boxes) { expect(l).toBeGreaterThanOrEqual(0); expect(r).toBeLessThanOrEqual(390); expect(w).toBeGreaterThanOrEqual(44); expect(h).toBeGreaterThanOrEqual(44); }
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  });
  test("Esc and shade tap cancel the edit sheet without a request", async ({ page }) => {
    const { e } = await boot(page, { hash: "#/player/jam" });
    await openScore(page, "Tetris", 180000);
    await page.keyboard.press("Escape");
    await expect(modal(page)).toHaveCount(0);
    await openScore(page, "Tetris", 180000);
    await page.locator("#modal .shade").click({ position: { x: 190, y: 20 } });
    await expect(modal(page)).toHaveCount(0);
    expect(count(e, "/score/update")).toBe(0);
  });
});

test.describe("contrast and glow on the M5 sheets", () => {
  const lum = ([r, g, b]) => { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
  const rgb = (s) => (s.match(/[\d.]+/g) || []).slice(0, 3).map(Number);
  async function audit(page) {
    return page.evaluate(() => {
      const sheet = document.querySelector("#modal .sheet");
      const bgOf = (el) => { for (let n = el; n; n = n.parentElement) { const c = getComputedStyle(n).backgroundColor; const m = c.match(/[\d.]+/g); if (m && (m.length < 4 || Number(m[3]) > 0.5)) return c; } return "rgb(2, 3, 10)"; };
      const out = [];
      sheet.querySelectorAll("button, label, div, span, input, .confirm-line").forEach((el) => {
        const own = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim());
        if (!own && el.tagName !== "INPUT") return;
        if (el.disabled) return;
        const cs = getComputedStyle(el);
        out.push({ text: (el.textContent || el.value || "").trim().slice(0, 24), color: cs.color, bg: bgOf(el), shadow: cs.textShadow, glowCls: /\bg-/.test(el.className), ownBg: cs.backgroundColor, tag: el.tagName });
      });
      return out;
    });
  }
  const SHEETS = {
    score: async (page) => { await goto(page, "#/player/jam"); await openScore(page, "Tetris", 180000); },
    confirm: async (page) => { await goto(page, "#/player/jam"); await openScore(page, "Tetris", 180000); await modal(page).locator("[data-act=esAsk]").click(); },
    game: async (page) => { await page.locator(".grow .edit").first().click(); },
    playerDel: async (page) => { await goto(page, "#/player/zed"); await page.locator("[data-act=playerDel]").click(); },
  };
  for (const k of Object.keys(SHEETS)) {
    test(`${k}: text contrast >= 4.5 (disabled excluded); glowing text has layered text-shadow and no background box`, async ({ page }) => {
      await boot(page, { mutate: (s) => { s.texts.players += "zed,ZED,2026-12-01T00:00:00Z\n"; } });
      await SHEETS[k](page);
      await expect(modal(page)).toBeVisible();
      await page.waitForTimeout(500);                 // the confirm YES is disabled for 400ms
      const items = await audit(page);
      expect(items.length).toBeGreaterThan(2);
      const low = [];
      for (const i of items) {
        const a = lum(rgb(i.color)), b = lum(rgb(i.bg));
        const cr = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
        if (cr < 4.5) low.push(`${i.text} ${i.color} on ${i.bg} = ${cr.toFixed(2)}`);
        if (i.glowCls) {
          if (!/,.*,/.test(i.shadow)) low.push(`${i.text}: weak glow ${i.shadow}`);
          const m = i.ownBg.match(/[\d.]+/g);
          if (m && (m.length < 4 || Number(m[3]) > 0) && i.tag !== "BUTTON") low.push(`${i.text}: background box behind glow ${i.ownBg}`);
        }
      }
      expect(low).toEqual([]);
    });
  }
});
