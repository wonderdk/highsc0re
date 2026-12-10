// M4 acceptance 1-10 (node --test tests/catalog.test.mjs): format rules for the hand-written
// title catalogs, the key lists staying in step with index.html and the Worker, the seed games,
// and a fixed-seed print of 20 entries per platform for the reviewer to fact-check.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, "..");
const catDir = path.join(root, "data", "catalog");
const html = fs.readFileSync(path.join(root, "index.html"), "utf8");
const workerSrc = fs.readFileSync(path.join(root, "worker", "src", "index.js"), "utf8");

// Key lists are read from index.html with a regex, so the catalog cannot drift from the page.
const listFrom = (src, name) => {
  const m = src.match(new RegExp("const " + name + " = \\[([^\\]]*)\\]"));
  assert.ok(m, name + " list not found");
  return [...m[1].matchAll(/"([a-z]+)"/g)].map((x) => x[1]);
};
const themesFrom = (src) => {
  const block = src.match(/const THEMES = \{([\s\S]*?)\n\};/);
  assert.ok(block, "THEMES not found in index.html");
  return [...block[1].matchAll(/^\s*([a-z]+):\s*\{/gm)].map((x) => x[1]);
};
const THEMES = themesFrom(html);
const ICONS = listFrom(html, "ICONS");

const RANGES = { nes: [1985, 1999], gb: [1989, 2001] };
const SPOT = {
  gb: ["Tetris", "Dr. Mario", "Super Mario Land", "Kirby's Dream Land", "Pokémon Red Version", "The Legend of Zelda: Link's Awakening"],
  nes: ["Super Mario Bros.", "Super Mario Bros. 2", "Super Mario Bros. 3", "Duck Hunt", "Mike Tyson's Punch-Out!!", "Mega Man 2", "Tetris", "Dr. Mario"],
};

// The 2.7 normalisation, the same as normTitle() in index.html.
const norm = (s) => String(s).normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/&/g, " and ")
  .replace(/[^a-z0-9]+/g, " ").trim().replace(/^the /, "");
const sortKey = (t) => t.toLowerCase().replace(/^the /, "");

const files = fs.readdirSync(catDir).sort();
const load = (id) => JSON.parse(fs.readFileSync(path.join(catDir, id + ".json"), "utf8"));

test("2 only the GB and NES catalog files exist", () => {
  assert.deepEqual(files, ["gb.json", "nes.json"]);
});

for (const id of ["gb", "nes"]) {
  const raw = fs.readFileSync(path.join(catDir, id + ".json"), "utf8");
  const cat = JSON.parse(raw);
  const games = cat.games;

  test(`${id}: 1 parses as JSON and platform equals the file name`, () => {
    assert.equal(cat.platform, id);
    assert.ok(Array.isArray(games));
  });

  test(`${id}: 2 has 100-150 entries and is at most 20 KB`, () => {
    assert.ok(games.length >= 100 && games.length <= 150, "entries: " + games.length);
    assert.ok(Buffer.byteLength(raw) <= 20 * 1024, "bytes: " + Buffer.byteLength(raw));
  });

  test(`${id}: 3 titles are 1-60 chars, no leading = + - @, no control characters or markup`, () => {
    for (const g of games) {
      assert.equal(typeof g.t, "string", JSON.stringify(g));
      assert.ok(g.t.length >= 1 && g.t.length <= 60, "length: " + g.t);
      assert.ok(!/^[=+\-@]/.test(g.t), "leading char: " + g.t);
      assert.ok(!/[\u0000-\u001f\u007f]/.test(g.t), "control char: " + g.t);
      assert.ok(!/[<]|\[\[|\{\{|\|/.test(g.t), "markup: " + g.t);
      assert.equal(g.t, g.t.trim(), "untrimmed: " + g.t);
    }
  });

  test(`${id}: 4 titles and aliases are unique after normalisation; no alias equals another entry's title`, () => {
    const seen = new Map();
    for (const g of games) {
      const k = norm(g.t);
      assert.ok(k, "empty key for " + g.t);
      assert.ok(!seen.has(k), `duplicate title: ${g.t} / ${seen.get(k)}`);
      seen.set(k, g.t);
    }
    const aliases = new Map();
    for (const g of games) {
      for (const a of g.aka || []) {
        const k = norm(a);
        assert.ok(!aliases.has(k), `duplicate alias "${a}" on ${g.t} and ${aliases.get(k)}`);
        aliases.set(k, g.t);
        if (seen.has(k)) assert.equal(seen.get(k), g.t, `alias "${a}" on ${g.t} equals the title of ${seen.get(k)}`);
      }
    }
  });

  test(`${id}: 5 themes and icons are real keys; at least 5 distinct themes; series icon rule`, () => {
    for (const g of games) {
      assert.ok(THEMES.includes(g.theme), `${g.t}: theme ${g.theme}`);
      assert.ok(ICONS.includes(g.icon), `${g.t}: icon ${g.icon}`);
    }
    assert.ok(new Set(games.map((g) => g.theme)).size >= 5, "distinct themes");
    const bad = [];
    for (const g of games) {
      const withIcon = (k) => g.icon === k;
      if (withIcon("brick") && !["Super Mario Bros.", "Super Mario Bros. 2"].includes(g.t)) bad.push(g.t + " brick");
      if (withIcon("three") && g.t !== "Super Mario Bros. 3") bad.push(g.t + " three");
      if (withIcon("lblock") && !/Tetris/.test(g.t)) bad.push(g.t + " lblock");
      if (withIcon("pill") && !/Dr\. Mario/.test(g.t)) bad.push(g.t + " pill");
    }
    assert.deepEqual(bad, []);
    // and the reverse: the series titles that exist do use their icon
    for (const g of games) {
      if (g.t === "Super Mario Bros.") assert.equal(g.icon, "brick");
      if (g.t === "Super Mario Bros. 3") assert.equal(g.icon, "three");
      if (/Tetris/.test(g.t)) assert.equal(g.icon, "lblock", g.t);
      if (/Dr\. Mario/.test(g.t)) assert.equal(g.icon, "pill", g.t);
    }
  });

  test(`${id}: 6 y is an integer in range; aka is 1-3 strings matching ^[a-z0-9 ]{2,20}$`, () => {
    const [lo, hi] = RANGES[id];
    for (const g of games) {
      if ("y" in g) assert.ok(Number.isInteger(g.y) && g.y >= lo && g.y <= hi, `${g.t}: y ${g.y}`);
      if ("aka" in g) {
        assert.ok(Array.isArray(g.aka) && g.aka.length >= 1 && g.aka.length <= 3, `${g.t}: aka count`);
        for (const a of g.aka) assert.match(a, /^[a-z0-9 ]{2,20}$/, `${g.t}: alias ${a}`);
      }
    }
  });

  test(`${id}: 7 entries are sorted by title, case-insensitive, ignoring a leading "The "`, () => {
    const keys = games.map((g) => sortKey(g.t));
    const byCode = [...keys].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    const byLocale = [...keys].sort((a, b) => a.localeCompare(b, "en"));
    const okCode = keys.every((k, i) => k === byCode[i]);
    const okLocale = keys.every((k, i) => k === byLocale[i]);
    if (!okCode && !okLocale) {
      const i = keys.findIndex((k, j) => k !== byLocale[j]);
      assert.fail(`not sorted near ${games[i].t} (expected ${byLocale[i]})`);
    }
    if (!okCode) console.log(`# note: ${id}.json is sorted by locale order, not by code-point order`);
  });

  test(`${id}: 8 the spot-check titles are present`, () => {
    const titles = new Set(games.map((g) => g.t));
    for (const t of SPOT[id]) assert.ok(titles.has(t), "missing " + t);
  });

  test(`${id}: 10 prints 20 entries chosen with a fixed seed for the reviewer`, () => {
    // mulberry32, seed 20261209: the same 20 entries every run
    let s = 20261209;
    const rnd = () => { s |= 0; s = (s + 0x6d2b79f5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
    const idx = new Set();
    while (idx.size < 20) idx.add(Math.floor(rnd() * games.length));
    const lines = [...idx].sort((a, b) => a - b).map((i) => {
      const g = games[i];
      return `  ${String(i).padStart(3)}  ${g.t}  | year ${g.y ?? "-"} | ${g.theme} | ${g.icon}${g.aka ? " | aka " + g.aka.join(", ") : ""}`;
    });
    console.log(`\n# --- ${id}.json: 20 entries, seed 20261209 (of ${games.length}) ---\n` + lines.map((l) => "# " + l.trim()).join("\n"));
    assert.equal(lines.length, 20);
  });
}

test("9 every games.csv row on a platform with a catalog matches exactly one catalog entry (title, theme, icon)", () => {
  const csv = fs.readFileSync(path.join(root, "data", "games.csv"), "utf8").trim().split("\n");
  const cols = csv[0].split(",");
  const rows = csv.slice(1).map((l) => Object.fromEntries(l.split(",").map((v, i) => [cols[i], v])));
  assert.ok(rows.length >= 4);
  for (const r of rows) {
    const id = r.platform_id;
    if (!files.includes(id + ".json")) continue;
    const hits = load(id).games.filter((g) => norm(g.t) === norm(r.title));
    assert.equal(hits.length, 1, `${r.title} on ${id}: ${hits.length} catalog matches`);
    assert.equal(hits[0].t, r.title, "exact title");
    assert.equal(hits[0].theme, r.theme, r.title + " theme");
    assert.equal(hits[0].icon, r.icon, r.title + " icon");
  }
});

test("18 key lists stay in step: the Worker's ICONS and THEMES equal the page's; every icon has a 16x16 symbol", () => {
  assert.deepEqual(listFrom(workerSrc, "ICONS"), ICONS);
  assert.deepEqual(listFrom(workerSrc, "THEMES"), THEMES);
  assert.equal(ICONS.length, 11);
  assert.deepEqual([...ICONS].sort(), ["ball", "brick", "car", "cart", "flag", "gem", "lblock", "pill", "ship", "sword", "three"]);
  assert.equal(THEMES.length, 8);
  for (const k of ICONS) assert.match(html, new RegExp(`<symbol id="i-${k}" viewBox="0 0 16 16"`), "symbol " + k);
  // every THEMES key has a label string
  for (const k of THEMES) assert.match(html, new RegExp(`theme_${k}:`), "label for " + k);
});

test("catalog files contain no scraped text: only the documented fields", () => {
  for (const id of ["gb", "nes"]) {
    const cat = load(id);
    assert.deepEqual(Object.keys(cat).sort(), ["games", "note", "platform"]);
    for (const g of cat.games) {
      for (const k of Object.keys(g)) assert.ok(["t", "y", "theme", "icon", "aka"].includes(k), `${g.t}: unexpected field ${k}`);
    }
  }
});
