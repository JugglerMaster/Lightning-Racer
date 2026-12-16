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
//
// The second test covers the 2026-12-15 addendum: the browser "restored" a
// hung context that then failed every texture upload (the silent corpse).
// With no real WebGL here, the upload heartbeat is driven with scripted
// mocks of the exact GL calls probeUpload makes — the decision logic
// (one failure is a blip, two in a row reload once, then hold) is the same.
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

test('silent corpse: two failed upload heartbeats reload once, then hold', async ({ page }) => {
  await page.addInitScript(LOAD_COUNTER);
  await joinGame(page);

  // Drive one heartbeat cycle with a scripted GL context — the suite has no
  // real WebGL renderer, so the mock stands in for the exact calls
  // probeUpload makes. A nonzero getError() is a failing upload.
  const heartbeat = (broken) => page.evaluate((isBroken) => {
    const gl = {
      TEXTURE_BINDING_2D: 34966, RGBA: 6408, UNSIGNED_BYTE: 5121,
      getError: function () { return isBroken ? 0x0505 : 0; }, // GL_OUT_OF_MEMORY
      isContextLost: function () { return false; },
      getParameter: function () { return null; },
      createTexture: function () { return {}; },
      bindTexture: function () {},
      texImage2D: function () {},
      deleteTexture: function () {},
    };
    return window.GlRecover.heartbeat(gl);
  }, broken);

  // 1. a living context probes clean, no toast
  expect(await heartbeat(false)).toBe(true);
  expect((await toastState(page)).hidden).toBe(true);

  // 2. one failure is not enough — a single bad upload could be a blip
  expect(await heartbeat(true)).toBe(false);
  expect((await toastState(page)).hidden).toBe(true);

  // 3. two in a row = corpse confirmed: "DEAD — RELOADING…" toast, then one
  //    reload (the toast lands 600 ms before the navigation, so it is still
  //    readable when the check runs)
  expect(await heartbeat(true)).toBe(false);
  await page.waitForFunction(
    () => {
      const t = document.getElementById('glToast');
      return !!t && !t.classList.contains('hidden') && t.textContent.indexOf('DEAD') >= 0;
    },
    null, { timeout: 10000 },
  );
  await page.waitForFunction(
    () => Number(sessionStorage.getItem('glLoads')) >= 2,
    null, { timeout: 15000 },
  );

  // 4. fresh document: the sessionStorage flag survived, so a second corpse
  //    does not reload-loop — the toast holds and explains instead
  await page.waitForFunction(
    () => !!window.dustValley && !!document.querySelector('canvas'),
    null, { timeout: 20000 },
  );
  await heartbeat(true);
  await heartbeat(true);
  await page.waitForFunction(
    () => {
      const t = document.getElementById('glToast');
      return !!t && !t.classList.contains('hidden') && t.textContent.indexOf('RELOAD THE PAGE') >= 0;
    },
    null, { timeout: 10000 },
  );
  await page.waitForTimeout(2500);
  expect(await page.evaluate(() => Number(sessionStorage.getItem('glLoads')))).toBe(2);
});
