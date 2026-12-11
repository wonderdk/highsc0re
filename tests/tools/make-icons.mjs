// Dev-only: renders the PNG icons from the coin in icon.svg. Run from tests/: node tools/make-icons.mjs
// Re-run only when the coin changes. Uses the tests/ Playwright, so the page needs no npm.
import { createRequire } from "module";
import { readFileSync, writeFileSync } from "fs";
import { fileURLToPath } from "url";
import path from "path";

const require = createRequire(import.meta.url);
const { chromium } = require("@playwright/test");
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

const BG = "#02030a";
const coin = readFileSync(path.join(root, "icon.svg"), "utf8").match(/<svg[^>]*>([\s\S]*)<\/svg>/)[1];

// canvas px, integer cell px, output file (PLAN M6 icon table)
const ICONS = [
  [192, 10, "icon-192.png"],
  [512, 28, "icon-512.png"],
  [512, 18, "icon-maskable-512.png"],
  [180, 9, "apple-touch-icon.png"],
];

function svgFor(size, cell) {
  const box = cell * 16, off = (size - box) / 2;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}" shape-rendering="crispEdges">
<rect width="${size}" height="${size}" fill="${BG}"/><g transform="translate(${off} ${off}) scale(${cell})">${coin}</g></svg>`;
}

const browser = await chromium.launch();
for (const [size, cell, file] of ICONS) {
  const page = await browser.newPage({ viewport: { width: size, height: size }, deviceScaleFactor: 1 });
  await page.setContent(`<style>html,body{margin:0;background:${BG}}svg{display:block}</style>${svgFor(size, cell)}`);
  writeFileSync(path.join(root, file), await page.screenshot({ type: "png", clip: { x: 0, y: 0, width: size, height: size } }));
  await page.close();
  console.log("wrote", file);
}
await browser.close();
