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
  // Capped for headless load: 2 workers x 2 pages. At 4 workers the machine
  // saturates hard enough that the server processes' event loops starve —
  // state relays and join handshakes freeze for 30 s+ stretches, and the
  // game-time-based MP-probe waits flake however wide their windows are
  // (cannon row-sync failed at both 10 s and 30 s; flight's socket was
  // closed by the aiohttp heartbeat mid-starvation). Halving the fan-out
  // costs ~2x wall time and buys the probes room to breathe; they still
  // carry widened windows as defence in depth (cannon row-sync 30 s, flight
  // join 60 s, garage-slide ramp 30 s) — keep them generous, every one
  // polls and resolves the instant its condition lands.
  // The isolation-critical probes (cannon, tag) run against their own
  // server instances instead — on the shared :8124 world a sibling tab is a
  // legitimate stranger (see tests/dedicated-server.js).
  workers: 2,
  use: {
    baseURL: 'http://127.0.0.1:8124',
    trace: 'off',
  },
  webServer: {
    // --dev enables the aidev probe hook the fuel probe uses to fast-forward
    // AI fuel (see tests/fuel-probe.spec.js + server.py handle_aidev)
    command: 'python server.py --port 8124 --dev',
    url: 'http://127.0.0.1:8124/',
    // DUSTVALLEY_FORCE_CANVAS makes server.py inject window.FORCE_CANVAS
    // into the served page: headless SwiftShader renders Phaser's WebGL at
    // ~12 fps on CPU-only boxes (Canvas2D: 60 fps), and that frame
    // starvation is what makes the timing probes flake here. See server.py
    // index() + tests/dedicated-server.js (same flag for private servers).
    env: { DUSTVALLEY_FORCE_CANVAS: '1' },
    reuseExistingServer: !process.env.CI,
    timeout: 30000,
  },
});
