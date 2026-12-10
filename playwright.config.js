// playwright.config.js — automated browser tests for the game.
//
// The game is plain scripts (no bundler), so the tests drive the real page:
// server.py is booted on port 8124 for the run (reuse an already-running
// instance when one is up), and the tests poke the live game through
// window.dustValley — see tests/smoke.spec.js and TOOLING.md.
const { defineConfig } = require('@playwright/test');

module.exports = defineConfig({
  testDir: './tests',
  timeout: 60000,
  retries: 0,
  // Capped for headless load: 4 workers x 2 pages keeps the sim near
  // real-time (heavier fan-out drops it to ~30-50%, which starves the
  // game-time-based waits in the MP probes). The isolation-critical probes
  // (cannon, tag) run against their own server instances instead — on the
  // shared :8124 world a sibling tab is a legitimate stranger (see
  // tests/dedicated-server.js).
  workers: 4,
  use: {
    baseURL: 'http://127.0.0.1:8124',
    trace: 'off',
  },
  webServer: {
    // --dev enables the aidev probe hook the fuel probe uses to fast-forward
    // AI fuel (see tests/fuel-probe.spec.js + server.py handle_aidev)
    command: 'python server.py --port 8124 --dev',
    url: 'http://127.0.0.1:8124/',
    reuseExistingServer: !process.env.CI,
    timeout: 30000,
  },
});
