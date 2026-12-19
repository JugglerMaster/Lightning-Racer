// playwright.config.js — automated browser tests for the game.
//
// The game is plain scripts (no bundler), so the tests drive the real page:
// server.py is booted on port 8124 for the run (reuse an already-running
// instance when one is up), and the tests poke the live game through
// window.dustValley — see tests/smoke.spec.js and TOOLING.md.
const { defineConfig } = require('@playwright/test');

// Python interpreter: server.py shebangs python3; Windows names it python.
// Override with $PYTHON if neither name is on PATH.
const PY = process.env.PYTHON || (process.platform === 'win32' ? 'python' : 'python3');

module.exports = defineConfig({
  testDir: './tests',
  timeout: 60000,
  retries: 0,
  // Probes have generous condition-polling windows (cannon row-sync 30 s,
  // flight join 60 s, garage-slide ramp 30 s) so they resolve the instant
  // their condition lands rather than burning the 60 s timeout.
  // Workers raised 2 → 4 on 2026-12-13: with Canvas2D the per-page
  // rendering cost dropped ~5x (11.7 → 60.5 fps), so 4 workers no longer
  // starve the server event loops the way they did under SwiftShader WebGL.
  // The two wall-clock physics probes that read one frame late under load
  // (ramp-jump timer bands, garage-slide endSpeed) carry bounds that
  // survive a few contended frames — verified over repeated full-suite
  // runs. The isolation-critical probes (cannon, tag) run against their own
  // server instances instead — on the shared :8124 world a sibling tab is a
  // legitimate stranger (see tests/dedicated-server.js).
  workers: 4,
  use: {
    baseURL: 'http://127.0.0.1:8124',
    trace: 'off',
  },
  webServer: {
    // --dev enables the aidev probe hook the fuel probe uses to fast-forward
    // AI fuel (see tests/fuel-probe.spec.js + server.py handle_aidev)
    command: `${PY} server.py --port 8124 --dev`,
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
