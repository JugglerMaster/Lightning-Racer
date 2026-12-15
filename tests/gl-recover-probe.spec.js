// tests/gl-recover-probe.spec.js — WebGL context-loss guard probe (PLAN §33),
// one tab against a dedicated server.py (port 8251).
//
// A driver hang kills the WebGL context; Phaser disables its renderer and the
// canvas freezes on the last frame while the race runs on underneath (the
// mediamachine symptom). js/gl-recover.js must turn that into a visible,
// self-healing state:
//   1. a context loss shows #glToast ("...RECOVERING...")
//   2. the restore event fades the toast away and the loop keeps ticking
//   3. a loss that is never restored reloads the page after GL_RECOVER_MS —
//      proven with an init-script load counter that survives the navigation
//
// The suite runs on the forced-Canvas2D renderer (DUSTVALLEY_FORCE_CANVAS in
// playwright.config.js + dedicated-server.js), so the game canvas has no
// real WebGL context to lose. The guard is pure DOM-event logic — it only
// listens for webglcontextlost / webglcontextrestored — so synthetic events
// dispatched on the canvas exercise exactly the same code path a real driver
// hang would, deterministically. ?glRecoverMs=1500 shortens the reload path.
const { test, expect } = require('@playwright/test');
const { startDedicatedServer, stopDedicatedServer } = require('./dedicated-server');

test.setTimeout(120_000);

const DEDICATED_PORT = 8251;
const RECOVER_MS = 1500;
let dedicated = null;

test.beforeAll(async () => {
  dedicated = await startDedicatedServer(DEDICATED_PORT);
});

test.afterAll(async () => {
  stopDedicatedServer(dedicated);
  dedicated = null;
});

// document-load counter in sessionStorage — survives the forced reload
const LOAD_COUNTER = `
  window.__glLoads = (Number(sessionStorage.getItem('glLoads')) || 0) + 1;
  sessionStorage.setItem('glLoads', String(window.__glLoads));
`;

async function joinGame(page) {
  await page.goto(dedicated.base + '/?glRecoverMs=' + RECOVER_MS);
  await page.fill('#nameInput', 'Guard');
  await page.click('#joinBtn');
  await page.waitForFunction(
    () => window.dustValley && window.dustValley.scene && window.dustValley.scene.scenes.length > 0,
    null, { timeout: 20000 },
  );
  await page.waitForFunction(
    () => {
      const s = window.dustValley.scene.scenes[0];
      return !!(s && s.locals && s.locals.length && s.locals[0].net && s.locals[0].net.joined);
    },
    null, { timeout: 20000 },
  );
}

// fire the two canvas events a real driver hang produces (cancelable on the
// lost one, matching the browser's dispatch)
async function fireLost(page) {
  await page.evaluate(() => {
    document.querySelector('canvas').dispatchEvent(
      new Event('webglcontextlost', { cancelable: true }));
  });
}

async function fireRestored(page) {
  await page.evaluate(() => {
    document.querySelector('canvas').dispatchEvent(new Event('webglcontextrestored'));
  });
}

function toastState(page) {
  return page.evaluate(() => {
    const t = document.getElementById('glToast');
    return { text: t.textContent, hidden: t.classList.contains('hidden') };
  });
}

test('context loss: toast shows, restore clears it, a dead driver reloads', async ({ page }) => {
  await page.addInitScript(LOAD_COUNTER);
  await joinGame(page);

  // 1. loss -> visible recovery toast
  await fireLost(page);
  await page.waitForFunction(
    () => {
      const t = document.getElementById('glToast');
      return !!t && !t.classList.contains('hidden') && /RECOVERING/.test(t.textContent);
    },
    null, { timeout: 10000 },
  );

  // 2. restore -> toast fades, game still ticking (recheck runs 1.2 s after
  // the event, then the 0.7 s CSS fade)
  await fireRestored(page);
  await page.waitForFunction(
    () => {
      const t = document.getElementById('glToast');
      return !!t && t.classList.contains('hidden');
    },
    null, { timeout: 10000 },
  );
  const ticking = await page.evaluate(() => new Promise((res) => {
    let n = 0;
    const step = () => { if (++n >= 3) res(true); else requestAnimationFrame(step); };
    requestAnimationFrame(step);
  }));
  expect(ticking).toBe(true);

  // 3. loss that never comes back -> the page reloads itself
  await fireLost(page);
  await page.waitForFunction(
    () => Number(sessionStorage.getItem('glLoads')) >= 2,
    null, { timeout: RECOVER_MS + 15000 },
  );
  // fresh document: the game boots again and no stale toast remains
  await page.waitForFunction(
    () => !!window.dustValley && !!document.querySelector('canvas'),
    null, { timeout: 20000 },
  );
  const after = await toastState(page);
  expect(after.hidden).toBe(true);
  expect(after.text).toBe('');
});
