# HIGHSC0RE

High scores for consoles that forgot how to save. Game Boy, NES, and soon Sega Master System II
and SNES.

Key in a score in three taps. No accounts, just names. Leaderboards per game, filtered by
platform, game and player.

- **Page:** `index.html` (single file, no build step)
- **Data:** CSV files in this repo
- **Writes:** Cloudflare Worker in `worker/`
- **Served at:** https://wonderdk.github.io/highsc0re/ *(once set up)*

Status: see `PLAN.md`. `CLAUDE.md` has the project rules.

## Install as an app

- Android: Chrome, menu, Install app (or Add to Home screen).
- iPhone: Safari, Share, Add to Home Screen. If an older shortcut exists, delete it and add it again
  so it gets the coin icon and full-screen mode.

The service worker (`sw.js`) caches only the page shell, the icons and the Google Font. It never
touches the CSV data, `api.github.com`, the Worker or `data/catalog/`. Bump `VERSION` in `sw.js`
whenever its logic, the `PRECACHE` list, an icon or `manifest.json` changes. An `index.html`-only change needs no bump.

PNG icons are rendered from `icon.svg` by `node tools/make-icons.mjs` (run inside `tests/`). Re-run
it only when the coin changes.

## Kill switch: if a bad service worker ships

Deleting `sw.js` does not help (a 404 on the update check leaves the old worker running). Replace
`sw.js` with the text below and push. Each phone picks it up the next time the app is opened, after
the Pages CDN delay of about 10 minutes (it may need two opens). If it doesn't reload by itself, close and reopen the app. Once the fix is ready, restore the
real `sw.js` with a new `VERSION`.

```js
// Kill switch: no fetch handler. Deletes every cache, unregisters itself, reloads open windows.
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", e => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) await caches.delete(k);
    await self.registration.unregister();
    const windows = await self.clients.matchAll({ type: "window" });
    windows.forEach(c => c.navigate(c.url));
  })());
});
```

Last resort, per phone: clear the site's data in the browser settings.
