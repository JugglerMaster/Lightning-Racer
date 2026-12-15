// tests/gamepad-probe.spec.js — §29 gamepad support probe against a private
// server.py instance (like ramp-jump — see dedicated-server.js).
//
// Headless Chromium reports no real pads, so the probe installs a fake
// navigator.getGamepads via addInitScript (it survives the reload the
// persistence phase does) and drives it by flipping button/axis state. The
// gamepad poll loop runs on rAF, so every assertion waits on the live game
// state rather than sleeping.
//
// Covers:
//   - press-to-claim: an idle pad holds no seat; the first press claims the
//     next free seat; a second pad claims the other seat independently
//   - the arcade defaults feed the DustKeys virtual path: A accelerates,
//     the left stick steers (analog), X boosts, and two pads on one seat
//     pair don't cross-feed
//   - the Select mute one-shot flips dv_muted
//   - the CONTROLS panel owns input: opening it drops the pad's holds (the
//     car stops), closing re-feeds from the physical state
//   - rebinding: click a pad cell, press a pad button, the bind lands in
//     localStorage; the conflicting action takes the old button's value
//     (swap); Escape cancels a capture
//   - persistence: the remap survives a reload and the old button is dead
//     while the new one drives
//   - disconnect: the pad loses its seat and every hold it fed
const { test, expect } = require('@playwright/test');
const { startDedicatedServer, stopDedicatedServer } = require('./dedicated-server');

const DEDICATED_PORT = 8247;

// one join + eight phases, all rAF-polled: 180 s leaves room for suite-load
// jitter without masking a real hang
test.setTimeout(180_000);

let dedicated;

test.beforeAll(async () => {
  dedicated = await startDedicatedServer(DEDICATED_PORT);
});

test.afterAll(async () => {
  stopDedicatedServer(dedicated);
});

async function joinGame(page, name) {
  await page.goto(dedicated.base + '/');
  await page.fill('#nameInput', name);
  await page.fill('#nameInput2', name + '-b'); // 2-seat mode reveals the P2 row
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

// the fake-pad harness: installed before any page script runs (addInitScript),
// so the reload in the persistence phase gets it again for free. Buttons are
// the standard-mapping 17; axes are the four the game reads (we only touch 0).
async function installFakePads(page) {
  await page.addInitScript(() => {
    // two local seats, so the second pad has a seat to claim (gamepad.js's
    // allocator respects DustLocal's seat count, like the touch overlay's)
    try { localStorage.setItem('dv_local_players', '2'); } catch (e) { /* pre-navigation */ }
    window.__fakePads = [];
    navigator.getGamepads = () => window.__fakePads;
    window.__makePad = (index, id) => ({
      index,
      id: id || ('Fake Pad ' + index),
      connected: true,
      mapping: 'standard',
      buttons: Array.from({ length: 17 }, () => ({ pressed: false, value: 0, touched: false })),
      axes: [0, 0, 0, 0],
    });
  });
}

// press button i on the fake pad at array slot `slot` (and release it again)
async function pressButton(page, slot, i) {
  await page.evaluate(([s, b]) => { window.__fakePads[s].buttons[b].pressed = true; }, [slot, i]);
}
async function releaseButton(page, slot, i) {
  await page.evaluate(([s, b]) => { window.__fakePads[s].buttons[b].pressed = false; }, [slot, i]);
}

test('gamepad: claim, drive, rebind, persist, disconnect', async ({ page }) => {
  await installFakePads(page);
  await joinGame(page, 'gp-probe');

  // the poll loop must have seen the page's pads at all — DustGamepad exists
  // from the first rAF tick once gamepad.js ran
  await page.waitForFunction(() => !!window.DustGamepad, null, { timeout: 10000 });

  // ---- phase B: press-to-claim ----
  // an idle pad claims nothing
  await page.evaluate(() => { window.__fakePads.push(window.__makePad(0)); });
  await page.waitForFunction(() => window.DustGamepad.pads().length === 1, null, { timeout: 10000 });
  await page.waitForTimeout(150);
  expect(await page.evaluate(() => window.DustGamepad.seatOf(0))).toBe(null);

  // first press takes seat 0
  await pressButton(page, 0, 0); // A
  await page.waitForFunction(() => window.DustGamepad.seatOf(0) === 0, null, { timeout: 10000 });
  await releaseButton(page, 0, 0);

  // a second pad takes seat 1 — its own press, its own seat
  await page.evaluate(() => { window.__fakePads.push(window.__makePad(1)); });
  await page.waitForFunction(() => window.DustGamepad.pads().length === 2, null, { timeout: 10000 });
  await pressButton(page, 1, 1); // B
  await page.waitForFunction(() => window.DustGamepad.seatOf(1) === 1, null, { timeout: 10000 });
  await releaseButton(page, 1, 1);

  // ---- phase C: the defaults drive the virtual path ----
  // A accelerates seat 0
  await pressButton(page, 0, 0);
  await page.waitForFunction(() => window.DustKeys.isDown(0, 'up'), null, { timeout: 10000 });
  await releaseButton(page, 0, 0);
  await page.waitForFunction(() => !window.DustKeys.isDown(0, 'up'), null, { timeout: 10000 });

  // left stick X steers analog; the D-pad ← button rides the bind table
  await page.evaluate(() => { window.__fakePads[0].axes[0] = -1; });
  await page.waitForFunction(() => window.DustKeys.axisValue(0, 'steerX') === -1, null, { timeout: 10000 });
  await page.evaluate(() => { window.__fakePads[0].axes[0] = 0; });
  await page.waitForFunction(() => window.DustKeys.axisValue(0, 'steerX') === 0, null, { timeout: 10000 });
  await pressButton(page, 0, 14); // D-pad left
  await page.waitForFunction(() => window.DustKeys.isDown(0, 'left'), null, { timeout: 10000 });
  await releaseButton(page, 0, 14);

  // X boosts
  await pressButton(page, 0, 2);
  await page.waitForFunction(() => window.DustKeys.isDown(0, 'boost'), null, { timeout: 10000 });
  await releaseButton(page, 0, 2);

  // seat 1 drives independently: pad 2's A is seat 1's accelerate, and pad 1's
  // A stays dead now that seat 0 let go
  await pressButton(page, 1, 0);
  await page.waitForFunction(() => window.DustKeys.isDown(1, 'up'), null, { timeout: 10000 });
  expect(await page.evaluate(() => window.DustKeys.isDown(0, 'up'))).toBe(false);
  await releaseButton(page, 1, 0);
  await page.waitForFunction(() => !window.DustKeys.isDown(1, 'up'), null, { timeout: 10000 });

  // ---- phase D: the Select mute one-shot ----
  await pressButton(page, 0, 8);
  await page.waitForFunction(() => localStorage.getItem('dv_muted') === '1', null, { timeout: 10000 });
  await releaseButton(page, 0, 8);
  // let the poll loop see the release before re-pressing — press+release
  // inside one rAF gap would never register the rising edge
  await page.waitForTimeout(60);
  await pressButton(page, 0, 8);
  await page.waitForFunction(() => localStorage.getItem('dv_muted') === '0', null, { timeout: 10000 });
  await releaseButton(page, 0, 8);

  // ---- phase E: the CONTROLS panel owns input ----
  // hold A, open the panel: the transition drop kills the hold; close it and
  // the still-pressed A re-feeds
  await pressButton(page, 0, 0);
  await page.waitForFunction(() => window.DustKeys.isDown(0, 'up'), null, { timeout: 10000 });
  await page.evaluate(() => window.openBindsPanel());
  await page.waitForFunction(() => !window.DustKeys.isDown(0, 'up'), null, { timeout: 10000 });
  await page.evaluate(() => window.closeBindsPanel());
  await page.waitForFunction(() => window.DustKeys.isDown(0, 'up'), null, { timeout: 10000 });
  await releaseButton(page, 0, 0);
  await page.waitForFunction(() => !window.DustKeys.isDown(0, 'up'), null, { timeout: 10000 });

  // ---- phase F: rebind a pad button through the real panel ----
  await page.evaluate(() => window.openBindsPanel());
  const padCells = () => page.evaluate(() =>
    Array.from(document.querySelectorAll('.bind-pad')).map((b) => b.textContent));

  // seat 0's Accelerate pad cell shows the default A
  expect((await padCells())[0]).toBe('A');

  // click it -> listening; Escape cancels
  await page.locator('.bind-pad').first().click();
  await page.waitForFunction(() =>
    document.querySelector('.bind-pad').textContent === 'PRESS PAD…', null, { timeout: 10000 });
  expect(await page.textContent('#bindsHint')).toContain('PRESS A PAD BUTTON');
  await page.keyboard.press('Escape');
  await page.waitForFunction(() =>
    document.querySelector('.bind-pad').textContent === 'A', null, { timeout: 10000 });

  // click again, press RB (5): Accelerate becomes RB, and Cycle Car — which
  // held 5 — swaps into the old button's value (A)
  await page.locator('.bind-pad').first().click();
  await pressButton(page, 0, 5);
  await page.waitForFunction(() => {
    const cells = Array.from(document.querySelectorAll('.bind-pad'));
    return cells[0].textContent === 'RB' &&
      cells.find((b) => b.closest('.bind-row').querySelector('.bind-label').textContent === 'Cycle Car')
        .textContent === 'A';
  }, null, { timeout: 10000 });
  await releaseButton(page, 0, 5);
  expect(await page.evaluate(() =>
    JSON.parse(localStorage.getItem('dustValleyGamepadBinds'))['0'].up.button)).toBe(5);

  // close: the old button (A) is dead for seat 0, the new one (RB) drives
  await page.evaluate(() => window.closeBindsPanel());
  await pressButton(page, 0, 0);
  await page.waitForTimeout(300); // a few rAF ticks — if A still fed, this flips
  expect(await page.evaluate(() => window.DustKeys.isDown(0, 'up'))).toBe(false);
  await releaseButton(page, 0, 0);
  await pressButton(page, 0, 5);
  await page.waitForFunction(() => window.DustKeys.isDown(0, 'up'), null, { timeout: 10000 });
  await releaseButton(page, 0, 5);
  await page.waitForFunction(() => !window.DustKeys.isDown(0, 'up'), null, { timeout: 10000 });

  // ---- phase G: the remap survives a reload ----
  await page.reload();
  await page.waitForFunction(
    () => window.dustValley && window.dustValley.scene && window.dustValley.scene.scenes.length > 0,
    null, { timeout: 20000 },
  );
  await page.fill('#nameInput', 'gp-probe');
  await page.fill('#nameInput2', 'gp-probe-b');
  await page.click('#joinBtn');
  await page.waitForFunction(
    () => {
      const s = window.dustValley.scene.scenes[0];
      return !!(s && s.locals && s.locals.length && s.locals[0].net && s.locals[0].net.joined);
    },
    null, { timeout: 20000 },
  );
  await page.waitForFunction(() => !!window.DustGamepad, null, { timeout: 10000 });

  // the panel reads the persisted bind: Accelerate shows RB, and Cycle Car
  // kept the swap it made in phase F (it took over the old A button)
  await page.evaluate(() => window.openBindsPanel());
  await page.waitForFunction(() => {
    const cells = Array.from(document.querySelectorAll('.bind-pad'));
    return cells.length > 0 && cells[0].textContent === 'RB' &&
      cells.find((b) => b.closest('.bind-row').querySelector('.bind-label').textContent === 'Cycle Car')
        .textContent === 'A';
  }, null, { timeout: 10000 });

  // a pad plugged in with A already held claims seat 0 on the first tick —
  // but A is no longer Accelerate, so nothing feeds
  await page.evaluate(() => {
    const p = window.__makePad(0);
    p.buttons[0].pressed = true; // A held from the moment it appears
    window.__fakePads.push(p);
  });
  await page.waitForFunction(() => window.DustGamepad.seatOf(0) === 0, null, { timeout: 10000 });
  await page.evaluate(() => window.closeBindsPanel());
  await page.waitForTimeout(300);
  expect(await page.evaluate(() => window.DustKeys.isDown(0, 'up'))).toBe(false);

  // RB drives seat 0 again on the fresh page
  await pressButton(page, 0, 5);
  await page.waitForFunction(() => window.DustKeys.isDown(0, 'up'), null, { timeout: 10000 });
  await releaseButton(page, 0, 5);
  await page.waitForFunction(() => !window.DustKeys.isDown(0, 'up'), null, { timeout: 10000 });
  await releaseButton(page, 0, 0); // drop the held-A claim press

  // ---- phase H: disconnect releases the seat and the holds ----
  await page.evaluate(() => { window.__fakePads.length = 0; });
  await page.waitForFunction(
    () => window.DustGamepad.seatOf(0) === null && window.DustGamepad.pads().length === 0,
    null, { timeout: 10000 },
  );
  expect(await page.evaluate(() => window.DustKeys.isDown(0, 'up'))).toBe(false);
  expect(await page.evaluate(() => window.DustKeys.axisValue(0, 'steerX'))).toBe(0);
});