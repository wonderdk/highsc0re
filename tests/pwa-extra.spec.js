// M6 independent probes (tester). Service workers are ON for this file only.
// Mocks sit on the browser context so they also catch requests the service worker makes.
// Nothing here reaches the real network. The deploy tests run a private copy of the repo on their own port.
const { test, expect } = require("@playwright/test");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawn } = require("child_process");
const { mockGithub, mockWorker, newState, trackConsole, seedLocalStorage, okScore } = require("./helpers");

test.use({ serviceWorkers: "allow", hasTouch: true });

const ROOT = path.join(__dirname, "..");
const FONT_CSS = `@font-face{font-family:"Press Start 2P";font-style:normal;font-weight:400;src:url(https://fonts.gstatic.com/x.woff2) format("woff2")}`;
const TOKEN = "1893456000.abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQ";
const NEVER = /\.csv|api\.github\.com|workers\.dev|data\/catalog\//;

async function setup(context, { admin = false, html = null } = {}) {
  const net = { down: false };
  const state = newState();
  const worker = {};
  await context.route(/fonts\.googleapis\.com/, (r) => r.fulfill({ status: 200, headers: { "content-type": "text/css", "access-control-allow-origin": "*" }, body: FONT_CSS }));
  await context.route(/fonts\.gstatic\.com/, (r) => r.fulfill({ status: 200, headers: { "content-type": "font/woff2", "access-control-allow-origin": "*" }, body: "x" }));
  await mockGithub(context, state);
  await mockWorker(context, worker);
  if (admin) await context.addInitScript((tok) => { if (!sessionStorage.getItem("__adm")) { sessionStorage.setItem("__adm", "1"); sessionStorage.setItem("hs_admin", tok); } }, TOKEN);
  if (html) {
    await context.route(/\/highsc0re\/(index\.html)?(\?.*)?$/, async (route) => {
      const res = await route.fetch();
      await route.fulfill({ response: res, body: html(await res.text()) });
    });
  }
  await context.route("**/*", (route) => (net.down ? route.abort("internetdisconnected") : route.fallback()));
  return { net, state, worker };
}

async function bootControlled(page, hash = "#/", base = "./") {
  await page.goto(base + hash);
  await page.locator(".bezel").first().waitFor();
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.reload();
  await page.locator(".bezel").first().waitFor();
  await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true);
  await page.waitForTimeout(300);
}
const cacheUrls = (page) => page.evaluate(async () => {
  const out = [];
  for (const k of await caches.keys()) { const c = await caches.open(k); for (const r of await c.keys()) out.push(r.url); }
  return out;
});
const goOffline = async (context, net) => { net.down = true; await context.setOffline(true); };
const goOnline = async (context, net, page) => { net.down = false; await context.setOffline(false); await page.evaluate(() => window.dispatchEvent(new Event("online"))); };

/* ================================================================== never cached, never served by the SW */
test("A no csv / api.github.com / Worker / catalog response is ever served by the SW or stored (all phases)", async ({ page, context }) => {
  test.setTimeout(60000);
  const { net, worker } = await setup(context, { admin: true });
  const errors = trackConsole(page);
  const seen = [];
  context.on("response", (r) => { if (NEVER.test(r.url())) seen.push({ url: r.url(), sw: r.fromServiceWorker(), phase }); });
  let phase = "cold";
  const clean = async (label) => {
    const urls = await cacheUrls(page);
    expect(urls.filter((u) => NEVER.test(u)), "cache after " + label).toEqual([]);
    // also nothing under the page's own data paths
    const hit = await page.evaluate(async () => (await Promise.all(["data/games.csv", "data/scores.csv", "data/catalog/gb.json", "tests/fixtures/scores.csv"].map((u) => caches.match(u)))).filter(Boolean).length);
    expect(hit, "caches.match after " + label).toBe(0);
  };

  // cold load (no SW yet), then wait for install
  await page.goto("./#/boards/tetris-gb");
  await page.locator(".bezel").first().waitFor();
  await page.evaluate(() => navigator.serviceWorker.ready);
  await clean("cold");

  phase = "warm";
  await page.reload();
  await page.locator(".bezel").first().waitFor();
  await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true);
  await page.waitForTimeout(300);
  await clean("warm reload");

  phase = "hash";
  await page.evaluate(() => { location.hash = "#/boards"; });
  await page.waitForTimeout(200);
  await page.evaluate(() => { location.hash = "#/boards/super-mario-bros-nes"; });
  await page.locator(".bezel").first().waitFor();
  await clean("hash route change");

  phase = "focus";
  const api = page.waitForResponse(/api\.github\.com/);
  await page.evaluate(() => { lastFetch = 0; window.dispatchEvent(new Event("focus")); });
  await api;
  await clean("focus refetch");

  phase = "offline";
  await goOffline(context, net);
  await page.reload();
  await page.locator(".bezel").first().waitFor();
  await clean("offline reload");
  phase = "online";
  await goOnline(context, net, page);
  await expect(page.locator(".badge")).toHaveText("ADMIN");   // admin session: OFFLINE replaced ADMIN and ADMIN returns
  await clean("back online");

  phase = "catalog";
  await page.evaluate(() => { location.hash = "#/boards/tetris-gb"; });
  await page.locator(".bezel").first().waitFor();
  const cat = page.waitForResponse(/data\/catalog\/gb\.json/);
  await page.locator(".addtab").click();
  await cat;
  await page.locator("#gm-q").fill("tetris");
  await page.waitForTimeout(300);
  await page.keyboard.press("Escape");
  await clean("catalog search");

  phase = "post";
  await page.locator("[data-act=openSheet]").click();
  await page.locator(".sheet .chips button").first().click();
  await page.locator("#score").pressSequentially("4321");
  await page.locator("#save").click();
  await expect.poll(() => worker.posts.length).toBe(1);
  await page.waitForTimeout(500);
  await clean("POST /score");

  for (const p of ["cold", "warm", "focus", "offline", "online", "catalog"]) {
    if (p === "offline") continue; // aborted requests never produce a response
    expect(seen.filter((s) => s.phase === p).length, "phase " + p + " produced data responses").toBeGreaterThan(0);
  }
  expect(seen.filter((s) => s.sw), "responses served by the SW: " + JSON.stringify(seen.filter((s) => s.sw))).toEqual([]);
  expect(worker.posts).toHaveLength(1);
  const sw = (await page.evaluate(async () => (await navigator.serviceWorker.getRegistration()).active.scriptURL));
  expect(sw).toMatch(/sw\.js$/);
  // the only console noise allowed is the browser's own "failed to load" for the deliberately offline phase
  expect(errors.filter((e) => !/ERR_INTERNET_DISCONNECTED/.test(e))).toEqual([]);
});

/* ================================================================== SAVE right after coming back online */
test("B save right after reconnecting works and the new score shows (no stale cache)", async ({ page, context }) => {
  test.setTimeout(60000);
  const { net, state, worker } = await setup(context);
  await seedLocalStorage(page, { hs_last_player: "jam" });
  await bootControlled(page, "#/boards/tetris-gb");
  const baseline = await page.locator(".scroll .tr").count();

  await goOffline(context, net);
  await page.reload();
  await page.locator(".bezel").first().waitFor();
  await expect(page.locator(".badge")).toHaveText("OFFLINE");
  await page.locator("[data-act=openSheet]").click();
  await page.locator("#score").pressSequentially("9876543");
  await page.locator("#save").click();
  await expect(page.locator("#save")).toHaveText(/NO CONNECTION - TAP TO RETRY/);
  expect(worker.posts.length).toBe(0);

  // The Worker "commits": the CSV the page will refetch now contains the score.
  worker.queue.push((body) => {
    const r = okScore(body, { is_record: true, rank: 1 });
    const s = r.json.score;
    state.texts.scores = state.texts.scores.replace(/\n?$/, "\n") + [s.id, s.game_id, s.player_id, s.value, s.display, s.played_at, "", s.device, s.created_at].join(",") + "\n";
    state.shas.scores = "sha-s2";
    return r;
  });
  await goOnline(context, net, page);
  await expect(page.locator(".badge")).toHaveCount(0);
  await page.locator("#save").click();
  await expect.poll(() => worker.posts.length).toBe(1);
  expect(worker.posts[0].body.value).toBe(9876543);
  expect(worker.posts[0].body.game_id).toBe("tetris-gb");
  await page.keyboard.press("Enter").catch(() => {});
  await page.locator("#celebrate").click({ timeout: 2000 }).catch(() => {});
  await expect(page.locator(".scroll")).toContainText("9876543");
  // reload under the SW: the data comes from the (mocked) network, not a cache
  await page.reload();
  await page.locator(".bezel").first().waitFor();
  await expect(page.locator(".scroll")).toContainText("9876543");
  expect(await page.locator(".scroll .tr").count()).toBe(baseline + 1);
  expect((await cacheUrls(page)).filter((u) => NEVER.test(u))).toEqual([]);
});

/* ================================================================== deploy + kill switch on a private copy (real update path) */
function copyRepo(dest) {
  const skip = new Set(["node_modules", ".git", "tests", "worker", ".claude", "design"]);
  const walk = (from, to) => {
    fs.mkdirSync(to, { recursive: true });
    for (const e of fs.readdirSync(from, { withFileTypes: true })) {
      if (skip.has(e.name) && from === ROOT) continue;
      const a = path.join(from, e.name), b = path.join(to, e.name);
      if (e.isDirectory()) walk(a, b); else fs.copyFileSync(a, b);
    }
  };
  walk(ROOT, path.join(dest, "highsc0re"));
}
async function startCopyServer(testInfo, cache, slot = 0) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hs-deploy-"));
  copyRepo(dir);
  const port = (testInfo.project.name === "mobile" ? 8110 : 8120) + slot;
  const bin = path.join(__dirname, "node_modules", "http-server", "bin", "http-server");
  const child = spawn(process.execPath, [bin, dir, "-p", String(port), `-c${cache}`, "-s"], { stdio: "ignore" });
  const base = `http://localhost:${port}/highsc0re/`;
  for (let i = 0; i < 50; i++) { try { if ((await fetch(base + "index.html")).ok) break; } catch (e) {} await new Promise((r) => setTimeout(r, 100)); }
  return { dir, base, file: (n) => path.join(dir, "highsc0re", n), stop: () => { child.kill(); try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) {} } };
}

test("C a deploy is picked up: changed index.html on next reload, changed sw.js via the real update path (server says max-age=600)", async ({ page, context }, testInfo) => {
  test.setTimeout(90000);
  const srv = await startCopyServer(testInfo, 600);
  try {
    await setup(context);
    await bootControlled(page, "#/", srv.base);
    // the server really advertises 10 minutes
    const cc = await page.evaluate(async () => (await fetch("index.html", { cache: "force-cache" })).headers.get("cache-control"));
    expect(cc).toMatch(/max-age=600/);
    expect(await page.evaluate(() => caches.keys())).toEqual(["hs-v1"]);

    // 1. index.html-only deploy
    fs.writeFileSync(srv.file("index.html"), fs.readFileSync(srv.file("index.html"), "utf8").replace("<head>", '<head><meta name="hs-deploy" content="2">'));
    await page.reload();
    await page.locator(".bezel").first().waitFor();
    await expect(page.locator('meta[name="hs-deploy"]')).toHaveCount(1);
    // and the cached shell is the new one: offline it still has the marker
    const shell = await page.evaluate(async () => (await (await caches.match("./index.html")).text()).includes("hs-deploy"));
    expect(shell).toBe(true);

    // 2. sw.js deploy: VERSION bump, picked up by registration.update() despite max-age=600
    fs.writeFileSync(srv.file("sw.js"), fs.readFileSync(srv.file("sw.js"), "utf8").replace('"hs-v1"', '"hs-v2"'));
    await page.evaluate(() => navigator.serviceWorker.getRegistration().then((r) => r.update()));
    await expect.poll(() => page.evaluate(() => caches.keys()), { timeout: 15000 }).toEqual(["hs-v2"]);
    await expect.poll(() => page.evaluate(() => navigator.serviceWorker.getRegistration().then((r) => r.active && r.active.state))).toBe("activated");
    await page.reload();
    await page.locator(".bezel").first().waitFor();
    expect(await page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true);
  } finally { srv.stop(); }
});

test("D README kill-switch sw.js: caches deleted, SW unregistered, and the page does not reload-loop", async ({ page, context }, testInfo) => {
  test.setTimeout(90000);
  const readme = fs.readFileSync(path.join(ROOT, "README.md"), "utf8");
  const kill = (readme.split("## Kill switch")[1] || "").match(/```js\n([\s\S]*?)```/)[1];
  expect(kill).toMatch(/caches\.delete/);
  const srv = await startCopyServer(testInfo, 600, 2);
  try {
    await setup(context);
    await bootControlled(page, "#/", srv.base);
    expect(await page.evaluate(() => caches.keys())).toEqual(["hs-v1"]);
    let navs = 0;
    page.on("framenavigated", (f) => { if (f === page.mainFrame()) navs++; });
    // deploy the kill switch as sw.js (the README procedure), then let the browser find it
    fs.writeFileSync(srv.file("sw.js"), kill);
    await page.evaluate(() => navigator.serviceWorker.getRegistration().then((r) => r.update()));
    await expect.poll(() => page.evaluate(() => caches.keys()).catch(() => ["navigating"]), { timeout: 15000 }).toEqual([]);
    await page.waitForTimeout(6000);
    const navsBefore = navs;
    await page.reload();                      // a normal later visit, kill switch still deployed
    await page.waitForTimeout(5000);
    console.log("navigations during a manual reload + 5 s:", navs - navsBefore);
    expect(navs - navsBefore, "loop after a manual reload").toBeLessThanOrEqual(2);
    const state = await page.evaluate(async () => ({ regs: (await navigator.serviceWorker.getRegistrations()).map((r) => (r.active || r.installing || r.waiting || {}).scriptURL), keys: await caches.keys(), ctl: !!navigator.serviceWorker.controller }));
    console.log("kill-switch result:", JSON.stringify(state), "main-frame navigations after swap:", navs);
    // what the user needs: the app still shows (boards render) and the SW is gone
    await expect(page.locator(".bezel").first()).toBeVisible();
    expect(state.keys).toEqual([]);
    // the page re-registers sw.js on every load; with the kill switch deployed that must settle, not loop
    expect(navs, "page was reloaded " + navs + " times in ~6 s after the kill switch went live").toBeLessThanOrEqual(2);
    expect(state.regs.filter(Boolean), "registrations still present: " + JSON.stringify(state.regs)).toEqual([]);
  } finally { srv.stop(); }
});

test("D2 kill-switch text on its own (routed sw.js?kill in the same scope): caches deleted, SW unregisters", async ({ page, context }) => {
  test.setTimeout(60000);
  const readme = fs.readFileSync(path.join(ROOT, "README.md"), "utf8");
  const kill = readme.split("## Kill switch")[1].match(/```js\n([\s\S]*?)```/)[1];
  await setup(context);
  await context.route(/\/highsc0re\/sw\.js\?kill/, (r) => r.fulfill({ status: 200, headers: { "content-type": "text/javascript" }, body: kill }));
  await bootControlled(page);
  expect(await page.evaluate(() => caches.keys())).toEqual(["hs-v1"]);
  // stop the page from re-registering sw.js so only the kill switch is observed
  await context.addInitScript(() => { const r = navigator.serviceWorker.register.bind(navigator.serviceWorker); navigator.serviceWorker.register = (u, o) => (String(u).includes("kill") ? r(u, o) : new Promise(() => {})); });
  await page.evaluate(() => navigator.serviceWorker.register("sw.js?kill", { scope: "./", updateViaCache: "none" }));
  await expect.poll(() => page.evaluate(() => caches.keys()).catch(() => ["nav"]), { timeout: 15000 }).toEqual([]);
  await expect.poll(() => page.evaluate(() => navigator.serviceWorker.getRegistrations().then((r) => r.length)).catch(() => -1), { timeout: 15000 }).toBe(0);
});

/* ================================================================== OFFLINE badge layout */
for (const width of [375, 320]) {
  test(`E OFFLINE and ADMIN badges at ${width}px do not collide with the logo or ALL`, async ({ page, context }) => {
    test.setTimeout(60000);
    await page.setViewportSize({ width, height: 700 });
    const { net } = await setup(context, { admin: true });
    await bootControlled(page);
    const boxes = async () => page.evaluate(() => {
      const b = (s) => { const e = document.querySelector(s); if (!e) return null; const r = e.getBoundingClientRect(); return { l: r.left, r: r.right, t: r.top, b: r.bottom, w: r.width, h: r.height }; };
      return { badge: b(".badge"), logo: b(".logo"), all: b(".all"), txt: (document.querySelector(".badge") || {}).textContent, sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth };
    });
    const overlap = (a, c) => a.l < c.r && c.l < a.r && a.t < c.b && c.t < a.b;
    const check = (bx, label) => {
      expect(bx.badge, label + " badge present").not.toBeNull();
      expect(overlap(bx.badge, bx.logo), label + " badge/logo overlap " + JSON.stringify(bx)).toBe(false);
      expect(overlap(bx.badge, bx.all), label + " badge/ALL overlap").toBe(false);
      expect(bx.badge.l).toBeGreaterThanOrEqual(0);
      expect(bx.sw, label + " horizontal scroll").toBeLessThanOrEqual(bx.cw);
    };
    const adminBox = await boxes();
    expect(adminBox.txt).toBe("ADMIN");
    check(adminBox, "admin");

    await goOffline(context, net);
    await page.reload();
    await page.locator(".bezel").first().waitFor();
    const off = await boxes();
    expect(off.txt).toBe("OFFLINE");
    check(off, "offline");
    // appears and disappears
    await goOnline(context, net, page);
    await expect.poll(async () => (await boxes()).txt).toBe("ADMIN");
    await page.screenshot({ path: testInfo_path(`badge-${width}.png`) }).catch(() => {});
  });
}
function testInfo_path(n) { return path.join(os.tmpdir(), "hs-" + n); }

/* ================================================================== safe-area */
const INSETS = { top: 47, bottom: 34, left: 16, right: 16 };
const withInsets = (h) => h.replace(/env\(safe-area-inset-(top|bottom|left|right)\)/g, (_, s) => INSETS[s] + "px");

test("F the page's CSS really uses env(safe-area-inset-*) on the top bar, sheet, foot, toast and celebrate", async () => {
  const html = fs.readFileSync(path.join(ROOT, "index.html"), "utf8");
  for (const s of ["top", "bottom", "left", "right"]) expect(html).toContain(`env(safe-area-inset-${s})`);
  expect(html).toMatch(/\.top\{[^}]*env\(safe-area-inset-top\)/);
  expect(html).toMatch(/\.foot\{[^}]*env\(safe-area-inset-bottom\)/);
  expect(html).toMatch(/\.sheet\{[^}]*env\(safe-area-inset-bottom\)/);
  expect(html).toMatch(/\.celebrate\{[^}]*env\(safe-area-inset-top\)[^}]*env\(safe-area-inset-left\)/);
  expect(html).toMatch(/#app\{[^}]*env\(safe-area-inset-left\)/);
});

for (const width of [390, 320]) {
  test(`G with simulated insets (47/34/16/16) at ${width}px: sheet, top bar, celebrate keep 44px targets and do not scroll sideways`, async ({ page, context }) => {
    test.setTimeout(60000);
    await page.setViewportSize({ width, height: 800 });
    const { worker } = await setup(context, { html: withInsets });
    await seedLocalStorage(page, { hs_last_player: "jam" });
    await page.addInitScript(() => sessionStorage.setItem("hs_admin", "1893456000.abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQ"));
    const errors = trackConsole(page);
    await page.goto("./#/boards/tetris-gb");
    await page.locator(".bezel").first().waitFor();
    const noSideScroll = async (l) => expect(await page.evaluate(() => document.documentElement.scrollWidth), l).toBeLessThanOrEqual(width);
    const small = (sel) => page.locator(sel).evaluateAll((els) => els.filter((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && (r.height < 44 || (r.width < 44 && !e.classList.contains("more"))); }).map((e) => (e.className || e.id || e.tagName) + ":" + Math.round(e.getBoundingClientRect().width) + "x" + Math.round(e.getBoundingClientRect().height)));

    // top bar
    expect(await page.locator(".top").evaluate((e) => parseFloat(getComputedStyle(e).paddingTop))).toBe(8 + INSETS.top);
    expect(await page.locator("#app").evaluate((e) => [getComputedStyle(e).paddingLeft, getComputedStyle(e).paddingRight])).toEqual(["16px", "16px"]);
    const logo = await page.locator(".logo-link").boundingBox();
    expect(logo.y).toBeGreaterThanOrEqual(INSETS.top);
    expect(await small(".top a, .top button, .foot .btn, .foot button, .arrow, [data-act=prev], [data-act=next]")).toEqual([]);
    await noSideScroll("front");

    // sheet
    await page.locator("[data-act=openSheet]").click();
    await expect(page.locator(".sheet")).toBeVisible();
    expect(await small(".sheet .chip, .sheet .btn, .sheet button")).toEqual([]);
    const sb = await page.locator(".sheet").boundingBox();
    expect(sb.y).toBeGreaterThanOrEqual(0);
    expect(sb.y + sb.height).toBeLessThanOrEqual(800 + 1);
    const pb = await page.locator(".sheet").evaluate((e) => parseFloat(getComputedStyle(e).paddingBottom));
    expect(pb).toBeGreaterThanOrEqual(18 + INSETS.bottom);
    const cancel = await page.locator(".sheet .btn").last().boundingBox();
    expect(cancel.y + cancel.height).toBeLessThanOrEqual(800 - INSETS.bottom + 1);
    await noSideScroll("sheet");
    // MORE open: the sheet's top edge stays below the notch
    await page.locator(".sheet .more").click();
    const sb2 = await page.locator(".sheet").boundingBox();
    expect(sb2.y).toBeGreaterThanOrEqual(INSETS.top);
    await noSideScroll("sheet+more");
    // ENTER YOUR INITIALS screen
    await page.locator(".sheet [data-act=newPlayer].new").click();
    await expect(page.locator(".init")).toBeVisible();
    const ini = await page.locator(".init").evaluate((e) => { const c = getComputedStyle(e); return [c.paddingTop, c.paddingBottom, c.paddingLeft, c.paddingRight]; });
    expect(ini).toEqual([INSETS.top + "px", INSETS.bottom + "px", 18 + INSETS.left + "px", 18 + INSETS.right + "px"]);
    expect(await small(".init .btn, .init button")).toEqual([]);
    await noSideScroll("initials");
    await page.locator(".init [data-act=initBack]").click();
    await expect(page.locator(".sheet")).toBeVisible();
    await page.locator(".sheet .chips button").first().click();
    await page.locator("#score").pressSequentially("5555");
    await page.locator("#save").click();
    await expect.poll(() => worker.posts.length).toBe(1);
    await expect(page.locator(".sheet")).toHaveCount(0);

    // celebrate: queue a record
    await page.keyboard.press("Escape");
    worker.queue.push(okScore({ id: "x", game_id: "tetris-gb", player_id: "jam", value: 1, played_at: "2026-01-01", note: "", device: "d" }, { is_record: true }));
    worker.queue.length = 0;
    worker.queue.push((body) => okScore(body, { is_record: true, rank: 1, previous_record: { value: 1, display: "1", player_id: "skc" }, margin: 5 }));
    await page.locator("[data-act=openSheet]").click();
    await page.locator(".sheet .chips button").first().click();
    await page.locator("#score").pressSequentially("999999");
    await page.locator("#save").click();
    await expect(page.locator("#celebrate")).toBeVisible();
    const cel = await page.locator("#celebrate").evaluate((e) => { const c = getComputedStyle(e); const r = e.getBoundingClientRect(); return { pt: c.paddingTop, pb: c.paddingBottom, pl: c.paddingLeft, pr: c.paddingRight, w: r.width, h: r.height }; });
    expect(cel).toMatchObject({ pt: "67px", pb: "54px", pl: "36px", pr: "36px", w: width, h: 800 });
    await noSideScroll("celebrate");
    const over = await page.locator("#celebrate *").evaluateAll((els) => els.filter((e) => e.getBoundingClientRect().right > innerWidth + 0.5 || e.getBoundingClientRect().left < -0.5).map((e) => e.tagName + "." + e.className));
    expect(over).toEqual([]);
    await page.locator("#celebrate").click();

    // admin add-game modal sheet stays below the notch
    await page.locator(".addtab").click();
    await expect(page.locator("#modal .sheet")).toBeVisible();
    const mb = await page.locator("#modal .sheet").boundingBox();
    expect(mb.y).toBeGreaterThanOrEqual(INSETS.top);
    expect(mb.y + mb.height).toBeLessThanOrEqual(800 + 1);
    expect(await small("#modal .sheet .btn, #modal .sheet .chip, #modal .sheet input, #modal .sheet .gm-res")).toEqual([]);
    await noSideScroll("modal");
    expect(errors).toEqual([]);
  });
}

/* ================================================================== manifest and icon sanity */
test("H maskable icon: every non-background pixel is inside the 80% safe circle; any/apple icons are sane", async ({ page, context }) => {
  await setup(context);
  await page.goto("./");
  const base = page.url();
  const analyse = (file) => page.evaluate(async (u) => {
    const img = new Image(); img.src = u; await img.decode();
    const c = document.createElement("canvas"); c.width = img.width; c.height = img.height;
    const g = c.getContext("2d"); g.drawImage(img, 0, 0);
    const d = g.getImageData(0, 0, c.width, c.height).data, n = c.width;
    let minx = n, miny = n, maxx = -1, maxy = -1, far = 0, transparent = 0, count = 0;
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
      const i = (y * n + x) * 4;
      if (d[i + 3] < 255) transparent++;
      if (d[i] === 2 && d[i + 1] === 3 && d[i + 2] === 10) continue;
      count++;
      minx = Math.min(minx, x); maxx = Math.max(maxx, x); miny = Math.min(miny, y); maxy = Math.max(maxy, y);
      far = Math.max(far, Math.hypot(x + 0.5 - n / 2, y + 0.5 - n / 2));
    }
    return { n, minx, maxx, miny, maxy, far, transparent, count };
  }, new URL(file, base).href);
  const m = await analyse("icon-maskable-512.png");
  expect(m.count).toBeGreaterThan(1000);
  expect(m.far, "farthest coin pixel from centre").toBeLessThanOrEqual(m.n * 0.4);
  expect(Math.abs(m.minx - (m.n - 1 - m.maxx)), "horizontally centred").toBeLessThanOrEqual(1);
  expect(Math.abs(m.miny - (m.n - 1 - m.maxy)), "vertically centred").toBeLessThanOrEqual(1);
  for (const f of ["icon-192.png", "icon-512.png", "apple-touch-icon.png", "icon-maskable-512.png"]) {
    const a = await analyse(f);
    expect(a.transparent, f + " has transparent pixels").toBe(0);
    expect(a.count, f + " has a coin").toBeGreaterThan(100);
    expect(Math.abs(a.minx - (a.n - 1 - a.maxx)), f + " centred x").toBeLessThanOrEqual(1);
    expect(a.far, f + " coin inside the canvas with margin").toBeLessThan(a.n * 0.5);
  }
  // manifest icon files all resolve
  const man = await (await page.request.get(new URL("manifest.json", base).href)).json();
  for (const i of man.icons) expect((await page.request.get(new URL(i.src, new URL("manifest.json", base)).href)).status(), i.src).toBe(200);
});
