// @ts-check
const { defineConfig, devices } = require("@playwright/test");

const PORT = 8087;

module.exports = defineConfig({
  testDir: ".",
  testMatch: /.*\.spec\.js/,
  fullyParallel: true,
  retries: 0,
  reporter: [["list"]],
  use: {
    baseURL: `http://localhost:${PORT}/highsc0re/`,
    trace: "off",
    serviceWorkers: "block",   // M6: only pwa.spec.js turns the service worker on
  },
  webServer: {
    // Static server over the repo root (the app has no build step). -c-1 disables caching.
    command: `node node_modules/http-server/bin/http-server ../.. -p ${PORT} -c-1 -s`,
    url: `http://localhost:${PORT}/highsc0re/index.html`,
    reuseExistingServer: false,
    timeout: 30000,
  },
  projects: [
    // iPhone 13 profile (390x844, touch) but run in Chromium so only Chromium needs installing.
    { name: "mobile", use: { ...devices["iPhone 13"], defaultBrowserType: "chromium" } },
    { name: "desktop", use: { ...devices["Desktop Chrome"] } },
  ],
});
