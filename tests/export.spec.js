// M5 acceptance 16-17: client-side JSON and CSV export. No Worker or GitHub write is involved.
const { test, expect } = require("@playwright/test");
const fs = require("fs");
const { stubFonts, newState, bootFront, read, parseCsv } = require("./helpers");

test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, acceptDownloads: true });
test.beforeEach(async ({ page }) => { await stubFonts(page); });

const COLUMNS = {
  platforms: ["id", "name", "short", "color", "sort", "active"],
  games: ["id", "platform_id", "title", "score_type", "theme", "icon", "sort", "notes", "created_at"],
  players: ["id", "name", "created_at"],
  scores: ["id", "game_id", "player_id", "value", "display", "played_at", "note", "device", "created_at"],
};
const localToday = (page) => page.evaluate(() => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; });
const fixtureScores = parseCsv(read("scores")).length;

async function download(page, selector) {
  const [dl] = await Promise.all([page.waitForEvent("download"), page.locator(selector).click()]);
  const file = await dl.path();
  return { name: dl.suggestedFilename(), buf: fs.readFileSync(file) };
}
async function boot(page, mutate) {
  const state = newState();
  if (mutate) mutate(state);
  const ctx = await bootFront(page, { hash: "#/boards", state, wait: ".exportrow" });
  const requests = [];
  page.on("request", (r) => { if (!r.url().startsWith("data:") && !r.url().startsWith("blob:")) requests.push(r.url()); });
  return { ...ctx, requests };
}
// Same quote-aware reader as the page's CSV dialect, for the round-trip check.
const parseCsvText = (text) => page_parse(text);
function page_parse(text) {
  const rows = []; let row = [], cell = "", q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; } else if (c === '"') q = false; else cell += c; }
    else if (c === '"') q = true;
    else if (c === ",") { row.push(cell); cell = ""; }
    else if (c === "\n") { row.push(cell); rows.push(row); row = []; cell = ""; }
    else cell += c;
  }
  return rows;
}

test("16 EXPORT JSON: named by date, parses, has the 4 arrays with COLUMNS keys, pending rows included, no network", async ({ page }) => {
  const { requests } = await boot(page);
  await page.evaluate(() => addPending("scores", { id: "s_pend000001", game_id: "tetris-gb", player_id: "jam", value: "5", display: "5", played_at: "2026-12-10", note: "", device: "d_x", created_at: "2026-12-10T10:00:00Z" }));
  await page.evaluate(() => { DB = buildDb(FILES_NOW); });
  requests.length = 0;
  const { name, buf } = await download(page, "[data-act=exportJson]");
  expect(name).toBe(`highsc0re-${await localToday(page)}.json`);
  const data = JSON.parse(buf.toString("utf8"));
  expect(data.app).toBe("highsc0re");
  expect(Number.isNaN(Date.parse(data.exported_at))).toBe(false);
  for (const n of Object.keys(COLUMNS)) {
    expect(Array.isArray(data[n])).toBe(true);
    for (const r of data[n]) expect(Object.keys(r)).toEqual(COLUMNS[n]);
  }
  expect(data.scores).toHaveLength(fixtureScores + 1);
  expect(data.games).toHaveLength(4);
  expect(typeof data.scores[0].value).toBe("string");
  expect(buf.toString("utf8")).toContain('\n  "app"');   // 2-space indent
  expect(requests).toEqual([]);
  await expect(page.locator("#toast")).toHaveText("EXPORTED");
});

test("17 EXPORT CSV: BOM, header, one line per score newest first, formula guard, quote round-trip", async ({ page }) => {
  const nasty = 'say "hi", ok';
  await boot(page, (s) => {
    s.texts.scores = s.texts.scores
      .replace("s_drm0000004,dr-mario-gb,ass,12000,12000,2026-11-21,first try", "s_drm0000004,dr-mario-gb,ass,12000,12000,2026-11-21,=SUM(A1)")
      .replace("s_tet0000006,tetris-gb,skc,12300,12300,2026-12-05,", `s_tet0000006,tetris-gb,skc,12300,12300,2026-12-05,"${nasty.replace(/"/g, '""')}"`);
  });
  const { name, buf } = await download(page, "[data-act=exportCsv]");
  expect(name).toBe(`highsc0re-scores-${await localToday(page)}.csv`);
  expect(buf.slice(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf]))).toBe(true);
  const text = buf.toString("utf8").slice(1);
  expect(text.endsWith("\n")).toBe(true);
  expect(text.includes("\r")).toBe(false);
  const rows = parseCsvText(text);
  expect(rows[0]).toEqual(["played_at", "platform", "game", "initials", "score", "note"]);
  expect(rows).toHaveLength(fixtureScores + 1);
  const dates = rows.slice(1).map((r) => r[0]);
  expect(dates).toEqual([...dates].sort().reverse());
  expect(rows[1]).toEqual(["2026-12-05", "GB", "Tetris", "SKC", "12300", nasty]);
  const guarded = rows.find((r) => r[2] === "Dr. Mario" && r[3] === "ASS");
  expect(guarded[5]).toBe("'=SUM(A1)");
});
