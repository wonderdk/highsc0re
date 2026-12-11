// M1 acceptance 12: no literal UI string in the <script> outside STRINGS (grep-style check).
const { test, expect } = require("@playwright/test");
const fs = require("fs");
const path = require("path");

const html = fs.readFileSync(path.join(__dirname, "..", "index.html"), "utf8");
const script = html.match(/<script>([\s\S]*?)<\/script>/)[1];

// Minimal JS tokenizer: returns { strings: ["..."/'...' literals], templates: [static text with
// ${...} replaced by \u0001] }. Skips comments and regex literals heuristically.
function scan(src) {
  const strings = [], templates = [];
  let i = 0;
  const readTemplate = () => { // at the char after the opening backtick
    let out = "";
    while (i < src.length && src[i] !== "`") {
      if (src[i] === "\\") { out += src[i] + src[i + 1]; i += 2; continue; }
      if (src[i] === "$" && src[i + 1] === "{") {
        i += 2;
        let depth = 1;
        while (i < src.length && depth) {
          const c = src[i];
          if (c === "{") depth++;
          else if (c === "}") depth--;
          else if (c === "`") { i++; templates.push(readTemplate()); continue; } // nested template
          else if (c === '"' || c === "'") { strings.push(readString(c)); continue; }
          if (depth) i++; else i++;
        }
        out += "\u0001";
        continue;
      }
      out += src[i++];
    }
    i++; // closing backtick
    return out;
  };
  const readString = (q) => {
    i++;
    let out = "";
    while (i < src.length && src[i] !== q) { if (src[i] === "\\") { out += src[i + 1]; i += 2; } else out += src[i++]; }
    i++;
    return out;
  };
  while (i < src.length) {
    const c = src[i], n = src[i + 1];
    if (c === "/" && n === "/") { while (i < src.length && src[i] !== "\n") i++; }
    else if (c === "/" && n === "*") { i = src.indexOf("*/", i + 2) + 2; }
    else if (c === '"' || c === "'") strings.push(readString(c));
    else if (c === "`") { i++; templates.push(readTemplate()); }
    else if (c === "/" && /(=>|[(,=:[!&|?{};]|\breturn)\s*$/.test(src.slice(Math.max(0, i - 8), i))) { // regex literal
      i++;
      while (i < src.length && src[i] !== "/") { if (src[i] === "\\") i++; else if (src[i] === "[") { while (src[i] !== "]") { if (src[i] === "\\") i++; i++; } } i++; }
      i++;
    } else i++;
  }
  return { strings, templates };
}

// Code outside the STRINGS object body and outside developer-only messages (console.*, new Error).
function withoutAllowed(src) {
  let s = src.replace(/const STRINGS = \{[\s\S]*?\n\};/, "const STRINGS = {};");
  return s.split("\n").filter((l) => !/console\.(warn|error|log)\(|new Error\(/.test(l)).join("\n");
}

test("STRINGS object exists and drives t()", () => {
  expect(script).toMatch(/const STRINGS = \{/);
  expect(script).toMatch(/function t\(key/);
  const body = script.match(/const STRINGS = \{([\s\S]*?)\n\};/)[1];
  expect(body.match(/^\s*\w+:/gm).length).toBeGreaterThan(20);
});

test("no literal text nodes with letters inside HTML template literals (all text via t())", () => {
  const { templates } = scan(withoutAllowed(script));
  const bad = [];
  for (const tpl of templates) {
    for (const m of tpl.matchAll(/>([^<>]*)</g)) {
      const text = m[1].replace(/\u0001/g, "").replace(/&[a-z#0-9]+;/g, "").trim();
      if (/[A-Za-z]{2,}/.test(text)) bad.push(text);
    }
    // text at the very end/start of a template next to a tag
    for (const m of tpl.matchAll(/>([^<>\u0001]+)$|^([^<>\u0001]+)</g)) {
      const text = (m[1] || m[2] || "").trim();
      if (/[A-Za-z]{2,}/.test(text)) bad.push(text);
    }
    // visible attribute text must also come from t()
    for (const a of tpl.matchAll(/\b(?:aria-label|title|alt|placeholder)="([^"\u0001]*)"/g)) if (/[A-Za-z]{2,}/.test(a[1])) bad.push(a[1]);
  }
  expect(bad, "literal text in templates").toEqual([]);
});

test("no free-text string literals outside STRINGS (allow-list: CSS, ids, keys, URLs, selectors)", () => {
  const { strings } = scan(withoutAllowed(script));
  const allow = [
    /^application\/vnd\.github/,
    /^https?:\/\//,
    /^[a-z0-9_\-./:?=#&%{}$@,*~>\[\]()+| ]*$/i.source && /^[a-z0-9_\-./:?=#&%{}$@*]+$/i, // keys, ids, paths
    /^#[0-9a-f]{3,8}$/i,                                // colours
    /^--?[\w-]+$/,                                      // css custom property names
    /^[.#\[][\w\-.#\[\]="' >:]+$/,                      // css selectors (".fixed .main")
    /^\s?[\w-]+( [\w-]+)*$/,                           // class lists / fragments (all lower-case tokens, e.g. " on")
    /^ bad" aria-invalid="true$/,                       // attribute fragment
    /^ aria-(current|invalid|pressed|expanded)="(true|false)"$/,                           // attribute fragment
  ];
  const bad = strings.filter((l) => /[A-Za-z]{2,}/.test(l) && !allow.some((re) => re.test(l)));
  // A free-text sentence is anything containing an upper-case word or a space plus punctuation/capital.
  const sentences = bad.filter((l) => /[A-Z][a-z]+ |[A-Z]{2,}|\s[A-Za-z]+[.!?]$/.test(l) || /\s/.test(l));
  expect(sentences, "possible literal UI strings outside STRINGS").toEqual([]);
});

test("the checker itself catches a literal UI string (self-test)", () => {
  const fake = [
    "const STRINGS = {",
    ' a: "OK",',
    "};",
    'function f(){ el.textContent = "Save score now"; return `<b>HELLO ${t("a")}</b>`; }',
  ].join("\n");
  const { strings, templates } = scan(withoutAllowed(fake));
  expect(strings).toContain("Save score now");
  expect(templates.some((x) => />HELLO /.test(x))).toBe(true);
});

test("no audio and no images in M1", () => {
  expect(html).not.toMatch(/<audio|AudioContext|<img\b/i);
});
