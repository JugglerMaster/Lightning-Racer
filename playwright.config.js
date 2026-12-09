// playwright.config.js — automated browser tests for the game.
//
// The game is plain scripts (no bundler), so the tests drive the real page:
// server.py is booted on port 8123 for the run (reuse an already-running
// instance when one is up), and the tests poke the live game through
// window.dustValley — see tests/smoke.spec.js and TOOLING.md.
const { defineConfig } = require('@playwright/test');

module.exports = defineConfig({
  testDir: './tests',
  timeout: 60000,
  retries: 0,
  use: {
    baseURL: 'http://127.0.0.1:8123',
    trace: 'off',
  },
  webServer: {
    command: 'python server.py --port 8123',
    url: 'http://127.0.0.1:8123/',
    reuseExistingServer: !process.env.CI,
    timeout: 30000,
  },
});
