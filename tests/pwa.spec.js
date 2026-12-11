// M6 acceptance 1-12: manifest, icons, installability, head tags, service worker behaviour.
// Mocks go on the browser context (context.route), because that also sees requests the service
// worker itself makes. Nothing here reaches the real network.
const { test, expect } = require("@playwright/test");
const fs = require("fs");
const path = require("path");
const { mockGithub, mockWorker, newState, trackConsole, seedLocalStorage, WORKER_ORIGIN } = require("./helpers");

test.use({ serviceWorkers: "allow", viewport: { width: 390, height: 844 }, hasTouch: true });

const ROOT = path.join(__dirname, "..");
const html = fs.readFileSync(path.join(ROOT, "index.html"), "utf8");
const FONT_CSS_URL = /fonts\.googleapis\.com\/css2/;
const FONT_URL = "https://fonts.gstatic.com/x.woff2";
const FONT_CSS = `@font-face{font-family:"Press Start 2P";font-style:normal;font-weight:400;src:url(${FONT_URL}) format("woff2")}`;
const TOKEN = "1893456000.abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQ";
const NEVER_CACHED = /\.csv|api\.github\.com|workers\.dev|data\/catalog\//;

/** Mock GitHub, the Worker, the fonts, and a switch (net.down) that makes every request fail. */
async function setup(context, { admin = false } = {}) {
  const net = { down: false, fontHits: 0 };
  const state = newState();
  const worker = {};
  await context.route(/fonts\.googleapis\.com/, (r) => r.fulfill({ status: 200, headers: { "content-type": "text/css", "access-control-allow-origin": "*" }, body: FONT_CSS }));
  await context.route(/fonts\.gstatic\.com/, (r) => { net.fontHits++; return r.fulfill({ status: 200, headers: { "content-type": "font/woff2", "access-control-allow-origin": "*" }, body: "not-a-real-font" }); });
  await mockGithub(context, state);
  await mockWorker(context, worker);
  // Admin sessions: the Worker is only needed for the catalog here, which is a static file.
  if (admin) await context.addInitScript((tok) => { if (!sessionStorage.getItem("__adm")) { sessionStorage.setItem("__adm", "1"); sessionStorage.setItem("hs_admin", tok); } }, TOKEN);
  // sw.js?v=2 is served with VERSION "hs-v2" (see the update test).
  await context.route(/\/highsc0re\/sw\.js\?v=2/, async (route) => {
    const res = await route.fetch();
    const body = (await res.text()).replace('const VERSION = "hs-v1"', 'const VERSION = "hs-v2"');
    await route.fulfill({ response: res, body, headers: { "content-type": "text/javascript" } });
  });
  // Registered last, so it runs first: when "down", nothing gets through; otherwise fall through to the mocks.
  await context.route("**/*", (route) => (net.down ? route.abort("internetdisconnected") : route.fallback()));
  return { net, state, worker };
}

/** Load the front page, wait for the SW, then reload so the page is controlled by it. */
async function bootControlled(page, hash = "#/") {
  await page.goto("./" + hash);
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
const topRow = (page) => page.locator(".scroll .tr").first().innerText();
const goOffline = async (context, net) => { net.down = true; await context.setOffline(true); };
const goOnline = async (context, net, page) => { net.down = false; await context.setOffline(false); await page.evaluate(() => window.dispatchEvent(new Event("online"))); };

/* ------------------------------------------------------------------ 1 manifest and icons */
test.describe("1 manifest and icons", () => {
  test("manifest has the exact values", async ({ request }) => {
    const res = await request.get("manifest.json");
    expect(res.status()).toBe(200);
    const m = await res.json();
    expect(m).toMatchObject({
      id: "./", name: "HIGHSC0RE", short_name: "HIGHSC0RE", description: "Arcade high scores for consoles that can't save",
      start_url: "./", scope: "./", display: "standalone", orientation: "portrait", background_color: "#02030a", theme_color: "#02030a",
    });
    expect(m.icons).toEqual([
      { src: "icon.svg", sizes: "any", type: "image/svg+xml", purpose: "any" },
      { src: "icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
      { src: "icon-maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ]);
    for (const k of ["screenshots", "shortcuts", "categories"]) expect(m[k]).toBeUndefined();
  });

  test("every icon returns 200; PNG sizes match and the corner pixel is opaque #02030a", async ({ page, request }) => {
    await page.goto("./");
    const base = page.url();
    const svg = await request.get(new URL("icon.svg", base).href);
    expect(svg.status()).toBe(200);
    expect(svg.headers()["content-type"]).toMatch(/image\/svg\+xml/);
    const pngs = { "icon-192.png": 192, "icon-512.png": 512, "icon-maskable-512.png": 512, "apple-touch-icon.png": 180 };
    for (const [file, size] of Object.entries(pngs)) {
      const res = await request.get(new URL(file, base).href);
      expect(res.status(), file).toBe(200);
      expect(res.headers()["content-type"], file).toMatch(/image\/png/);
      const buf = await res.body();
      expect(buf.readUInt32BE(16), file + " width").toBe(size);
      expect(buf.readUInt32BE(20), file + " height").toBe(size);
      const px = await page.evaluate(async (u) => {
        const img = new Image(); img.src = u; await img.decode();
        const c = document.createElement("canvas"); c.width = img.width; c.height = img.height;
        const g = c.getContext("2d"); g.drawImage(img, 0, 0);
        return Array.from(g.getImageData(0, 0, 1, 1).data);
      }, new URL(file, base).href);
      expect(px, file + " corner").toEqual([2, 3, 10, 255]);
    }
  });
});

/* ------------------------------------------------------------------ 2 installable, 3 head tags, 4 coin */
test.describe("2-4 installable, head tags, coin", () => {
  test("Chromium finds no installability or manifest errors", async ({ page, context }) => {
    await setup(context);
    await page.goto("./");
    await page.locator(".bezel").first().waitFor();
    const cdp = await context.newCDPSession(page);
    await cdp.send("Page.enable");
    const { installabilityErrors } = await cdp.send("Page.getInstallabilityErrors");
    expect(installabilityErrors).toEqual([]);
    const manifest = await cdp.send("Page.getAppManifest");
    expect(manifest.errors).toEqual([]);
  });

  test("head tags and the top-bar padding", async ({ page, context }) => {
    await setup(context);
    await page.goto("./");
    await page.locator(".bezel").first().waitFor();
    await expect(page.locator('meta[name=viewport]')).toHaveAttribute("content", /viewport-fit=cover/);
    await expect(page.locator('link[rel=manifest]')).toHaveAttribute("href", "manifest.json");
    await expect(page.locator('link[rel=apple-touch-icon]')).toHaveAttribute("href", "apple-touch-icon.png");
    await expect(page.locator('meta[name=theme-color]')).toHaveAttribute("content", "#02030a");
    await expect(page.locator('meta[name=apple-mobile-web-app-status-bar-style]')).toHaveAttribute("content", "black-translucent");
    await expect(page.locator('meta[name=apple-mobile-web-app-title]')).toHaveAttribute("content", "HIGHSC0RE");
    await expect(page.locator('meta[name=apple-mobile-web-app-capable]')).toHaveAttribute("content", "yes");
    await expect(page.locator('meta[name=mobile-web-app-capable]')).toHaveAttribute("content", "yes");
    const pt = await page.locator(".top").evaluate((e) => parseFloat(getComputedStyle(e).paddingTop));
    expect(pt).toBeGreaterThanOrEqual(8);
  });

  test("icon.svg has exactly the favicon's rects", async () => {
    const rects = (s) => [...s.matchAll(/<rect\b[^>]*>/g)].map((m) => {
      const a = (n) => (m[0].match(new RegExp(n + "=['\"]([^'\"]*)['\"]")) || [])[1];
      return [a("x"), a("y"), a("width"), a("height")];
    });
    // Same, but with each rect's inherited group fill, so the colours are compared too.
    const withFill = (s) => {
      const out = []; let fill = null;
      for (const tok of s.matchAll(/<g fill=['"]([^'"]*)['"]>|<\/g>|<rect\b[^>]*>/g)) {
        if (tok[0].startsWith("<g")) fill = tok[1];
        else if (tok[0] === "</g>") fill = null;
        else { const own = (tok[0].match(/fill=['"]([^'"]*)['"]/) || [])[1]; out.push([...rects(tok[0])[0], own || fill]); }
      }
      return out;
    };
    const fav = decodeURIComponent(html.match(/rel="icon"[^>]*href="data:image\/svg\+xml,([^"]*)"/)[1]);
    const icon = fs.readFileSync(path.join(ROOT, "icon.svg"), "utf8");
    expect(withFill(icon).length).toBeGreaterThan(5);
    expect(withFill(icon)).toEqual(withFill(fav));
  });
});

/* ------------------------------------------------------------------ 5 registration */
test("5 the service worker registers with scope /highsc0re/ and controls the page after a reload", async ({ page, context }) => {
  await setup(context);
  const errors = trackConsole(page);
  await page.goto("./");
  await page.locator(".bezel").first().waitFor();
  const scope = await page.evaluate(async () => (await navigator.serviceWorker.ready).scope);
  expect(scope).toMatch(/\/highsc0re\/$/);
  await page.reload();
  await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true);
  expect(errors).toEqual([]);
});

/* ------------------------------------------------------------------ 6 never cached, never intercepted */
test.describe("6 data is never cached and never intercepted", () => {
  test("csv, GitHub API, Worker and catalog bypass the SW; the POST is sent once", async ({ page, context }) => {
    const { worker } = await setup(context, { admin: true });
    await bootControlled(page, "#/boards/super-mario-bros-nes");
    const seen = [];
    page.on("response", (r) => { if (NEVER_CACHED.test(r.url())) seen.push(r); });
    // Reload so the data requests happen while the SW controls the page.
    await page.reload();
    await page.locator(".bezel").first().waitFor();
    await page.evaluate(() => fetch("data/games.csv?t=1").then((r) => r.text()));   // a relative CSV read as well
    // Add-game modal: fetches the catalog.
    const cat = page.waitForResponse(/data\/catalog\//);
    await page.locator(".addtab").click();
    await cat;
    await page.keyboard.press("Escape");
    // Save a score through the mocked Worker.
    await page.evaluate(() => { location.hash = "#/boards/tetris-gb"; });
    await page.locator(".bezel").first().waitFor();
    await page.locator("[data-act=openSheet]").click();
    await page.locator(".sheet .chips button").first().click();
    await page.locator("#score").pressSequentially("1234");
    await page.locator("#save").click();
    await expect.poll(() => worker.posts.length).toBe(1);
    await page.waitForTimeout(500);

    expect(seen.length).toBeGreaterThan(1);
    expect(seen.some((r) => /\.csv|api\.github\.com/.test(r.url()))).toBe(true);
    expect(seen.some((r) => /data\/catalog\//.test(r.url()))).toBe(true);
    for (const r of seen) expect(r.fromServiceWorker(), r.url()).toBe(false);
    const urls = await cacheUrls(page);
    expect(urls.length).toBeGreaterThan(0);
    expect(urls.filter((u) => NEVER_CACHED.test(u))).toEqual([]);
    expect(worker.posts).toHaveLength(1);
  });

  test("with ?data=tests/fixtures no fixture csv is cached", async ({ page, context }) => {
    await setup(context);
    await page.goto("./?data=tests/fixtures");
    await page.locator(".bezel").first().waitFor();
    await page.evaluate(() => navigator.serviceWorker.ready);
    await page.reload();
    await page.locator(".bezel").first().waitFor();
    await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true);
    await page.reload();
    await page.locator(".bezel").first().waitFor();
    const urls = await cacheUrls(page);
    expect(urls.length).toBeGreaterThan(0);
    expect(urls.filter((u) => /\.csv/.test(u))).toEqual([]);
  });
});

/* ------------------------------------------------------------------ 7 offline shell, 8 deep links */
test.describe("7-8 offline", () => {
  test("offline reload shows the cached boards with an OFFLINE badge; SAVE fails softly; online clears it", async ({ page, context }) => {
    const { net, worker } = await setup(context);
    await seedLocalStorage(page, { hs_last_player: "jam" });
    await bootControlled(page);
    const online = await topRow(page);
    await expect(page.locator(".badge")).toHaveCount(0);

    await goOffline(context, net);
    await page.reload();
    await page.locator(".bezel").first().waitFor();
    expect(await topRow(page)).toBe(online);
    await expect(page.locator(".badge")).toHaveText("OFFLINE");

    const before = worker.posts?.length || 0;
    await page.locator("[data-act=openSheet]").click();
    await page.locator("#score").pressSequentially("777");
    await page.locator("#save").click();
    await expect(page.locator("#save")).toHaveText(/NO CONNECTION - TAP TO RETRY/);
    expect(worker.posts?.length || 0).toBe(before);
    await page.keyboard.press("Escape");

    await goOnline(context, net, page);
    await expect(page.locator(".badge")).toHaveCount(0);
  });

  test("OFFLINE badge clears when online fires during a read that began before the offline event (CSV unchanged)", async ({ page, context }) => {
    await setup(context);
    await bootControlled(page);
    await expect(page.locator(".badge")).toHaveCount(0);
    // Slow every data read down so the first one is still in flight across the events.
    await context.route(/api\.github\.com|\.csv/, async (route) => { await new Promise((r) => setTimeout(r, 700)); await route.fallback(); });
    await page.evaluate(() => {
      window.dispatchEvent(new Event("online"));    // starts a read
      window.dispatchEvent(new Event("offline"));   // badge appears, read still running
    });
    await expect(page.locator(".badge")).toHaveText("OFFLINE");
    await page.evaluate(() => window.dispatchEvent(new Event("online")));
    await expect(page.locator(".badge")).toHaveCount(0, { timeout: 8000 });
  });

  test("offline deep links render from the cache", async ({ page, context }) => {
    const { net } = await setup(context);
    await bootControlled(page);
    await goOffline(context, net);
    await page.goto("./#/boards");
    await page.reload();
    await expect(page.locator(".badge")).toHaveText("OFFLINE");
    await expect(page.locator("a[href^='#/boards/']").first()).toBeVisible();
    await page.goto("./#/player/jam");
    await page.reload();
    await expect(page.locator(".badge")).toHaveText("OFFLINE");
    await expect(page.locator("body")).toContainText(/JAM/);
  });
});

/* ------------------------------------------------------------------ 9 no data, no cache */
test("9 no cache and no network shows the load-error screen with RETRY", async ({ page, context }) => {
  await setup(context);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await context.route(/api\.github\.com|\.csv/, (r) => r.abort("failed"));
  await page.goto("./");
  await expect(page.locator("#retry")).toBeVisible();
  expect(errors).toEqual([]);
});

/* ------------------------------------------------------------------ 10 update, 11 shell refresh */
test.describe("10-11 updates", () => {
  test("a new sw.js VERSION replaces the old cache", async ({ page, context }) => {
    await setup(context);
    await bootControlled(page);
    expect(await page.evaluate(() => caches.keys())).toEqual(["hs-v1"]);
    await page.evaluate(() => { window.__cc = new Promise((r) => navigator.serviceWorker.addEventListener("controllerchange", r, { once: true })); });
    // Chromium's own update check bypasses context.route, so a changed sw.js is simulated by
    // registering the v2 copy for the same scope: the same install, activate and claim path.
    await page.evaluate(() => navigator.serviceWorker.register("sw.js?v=2", { scope: "./", updateViaCache: "none" }));
    await page.evaluate(() => window.__cc);
    await expect.poll(() => page.evaluate(() => caches.keys())).toEqual(["hs-v2"]);
  });

  test("index.html is network-first: a changed shell shows on the next reload", async ({ page, context }) => {
    await setup(context);
    await bootControlled(page);
    await expect(page.locator('meta[name="hs-test"]')).toHaveCount(0);
    await context.route(/\/highsc0re\/(index\.html)?(\?.*)?$/, async (route) => {
      const res = await route.fetch();
      await route.fulfill({ response: res, body: (await res.text()).replace("<head>", '<head><meta name="hs-test" content="2">') });
    });
    await page.reload();
    await page.locator(".bezel").first().waitFor();
    await expect(page.locator('meta[name="hs-test"]')).toHaveCount(1);
  });
});

/* ------------------------------------------------------------------ 12 font */
test("12 the font is cached at runtime and served by the SW when offline", async ({ page, context }) => {
  const { net } = await setup(context);
  await bootControlled(page);
  await expect.poll(async () => (await cacheUrls(page)).includes(FONT_URL)).toBe(true);
  await goOffline(context, net);
  const fonts = [];
  page.on("response", (r) => { if (r.url() === FONT_URL) fonts.push(r); });
  await page.reload();
  await page.locator(".bezel").first().waitFor();
  await expect.poll(() => fonts.length).toBeGreaterThan(0);
  expect(fonts[0].fromServiceWorker()).toBe(true);
});

/* ------------------------------------------------------------------ H1 only the shell is stored as the shell */
test("H1 navigating to a CSV or another page does not touch the cached shell or store data", async ({ page, context }) => {
  await setup(context);
  await bootControlled(page);
  for (const u of ["data/platforms.csv", "design/mockup.html"]) {
    await page.goto(u).catch(() => {});   // the CSV is served as a download, which aborts the goto
    await page.waitForLoadState("load");
  }
  const bodies = await page.evaluate(async () => {
    const out = [];
    for (const k of await caches.keys()) { const c = await caches.open(k); for (const r of await c.keys()) out.push([r.url, r.url.match(/\.(png|svg|json)$/) ? "" : await (await c.match(r)).text()]); }
    return out;
  });
  const shell = bodies.find(([u]) => /\/index\.html$/.test(u));
  expect(shell[1]).toContain("<title>HIGHSC0RE");
  for (const [u, b] of bodies) { expect(u).not.toMatch(/\.csv|mockup/); expect(b).not.toMatch(/^id,name,short/m); }
});
