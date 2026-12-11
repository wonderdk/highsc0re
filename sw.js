// HIGHSC0RE service worker.
// Allowlist only: the shell (network-first), the precached icons (cache-first) and the Google Font.
// Every other request (any .csv, api.github.com, the Worker, data/catalog, any non-GET) returns
// early, so the browser handles it as if there were no service worker.
// Bump VERSION whenever this file's logic, PRECACHE, an icon or manifest.json changes. An index.html-only change needs no bump.
const VERSION = "hs-v1";
const PRECACHE = ["./index.html", "./manifest.json", "./icon.svg", "./icon-192.png",
  "./icon-512.png", "./icon-maskable-512.png", "./apple-touch-icon.png"];
const SCOPE_PATH = new URL("./", self.location).pathname;
const PRECACHE_PATHS = new Set(PRECACHE.map(p => new URL(p, self.location).pathname));
const SHELL_KEY = new URL("./index.html", self.location).href;

self.addEventListener("install", e => {
  e.waitUntil(
    caches.open(VERSION)
      .then(c => Promise.all(PRECACHE.map(p => c.add(new Request(p, { cache: "reload" })))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", e => {
  e.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k !== VERSION).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

const storable = res => res && res.ok;

async function put(key, res) {
  if (!storable(res)) return;
  const c = await caches.open(VERSION);
  await c.put(key, res.clone());
}

// index.html: revalidate with the server (a cheap 304), fall back to the cached copy offline.
async function navigate(e) {
  try {
    const res = await fetch(e.request, { cache: "no-cache" });
    const isHtml = (res.headers.get("content-type") || "").startsWith("text/html");
    if (res.status === 200 && isHtml) e.waitUntil(put(SHELL_KEY, res.clone()));
    return res;
  } catch (err) {
    const hit = await caches.match(SHELL_KEY);
    if (hit) return hit;
    throw err;
  }
}

async function cacheFirst(request) {
  const hit = await caches.match(request);
  if (hit) return hit;
  const res = await fetch(request);
  await put(request, res);
  return res;
}

async function networkFirst(request) {
  try {
    const res = await fetch(request);
    await put(request, res);
    return res;
  } catch (err) {
    const hit = await caches.match(request);
    if (hit) return hit;
    throw err;
  }
}

self.addEventListener("fetch", e => {
  const req = e.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);

  if (url.hostname === "fonts.googleapis.com") return e.respondWith(networkFirst(req));
  if (url.hostname === "fonts.gstatic.com") return e.respondWith(cacheFirst(req));
  if (url.origin !== self.location.origin) return;

  // Only the app shell itself; any other page (data/*.csv, README, design/) is left to the browser.
  if (req.mode === "navigate") {
    if (url.pathname === SCOPE_PATH || url.pathname === SCOPE_PATH + "index.html") return e.respondWith(navigate(e));
    return;
  }
  if (PRECACHE_PATHS.has(url.pathname)) return e.respondWith(cacheFirst(req));
});
