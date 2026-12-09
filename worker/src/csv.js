/* CSV dialect shared with ../../index.html: RFC 4180, LF line endings, trailing newline, no BOM. */

export const COLUMNS = {
  platforms: ["id","name","short","color","sort","active"],
  games:     ["id","platform_id","title","score_type","theme","icon","sort","notes","created_at"],
  players:   ["id","name","created_at"],
  scores:    ["id","game_id","player_id","value","display","played_at","note","device","created_at"],
};

export function parseCSV(text, columns) {
  const records = [];
  let row = [], cur = "", inQ = false;
  const t = (text || "").replace(/^﻿/, "");
  for (let i = 0; i < t.length; i++) {
    const c = t[i];
    if (inQ) {
      if (c === '"') { if (t[i+1] === '"') { cur += '"'; i++; } else inQ = false; }
      else cur += c;
    } else if (c === '"') inQ = true;
    else if (c === ",") { row.push(cur); cur = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && t[i+1] === "\n") i++;
      row.push(cur); cur = "";
      if (row.some(v => v !== "")) records.push(row);
      row = [];
    } else cur += c;
  }
  row.push(cur);
  if (row.some(v => v !== "")) records.push(row);
  if (!records.length) return [];
  const headers = records[0].map(h => h.trim());
  return records.slice(1).map(vals => {
    const obj = {};
    headers.forEach((h, i) => obj[h] = (vals[i] != null ? vals[i] : "").trim());
    columns.forEach(c => { if (!(c in obj)) obj[c] = ""; });
    return obj;
  });
}
function csvCell(v) {
  v = (v == null ? "" : String(v));
  return /[",\n\r]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v;
}
export function buildCsv(name, rows) {
  const cols = COLUMNS[name];
  const body = rows.map(r => cols.map(c => csvCell(r[c])).join(",")).join("\n");
  return cols.join(",") + "\n" + body + (body ? "\n" : "");
}

