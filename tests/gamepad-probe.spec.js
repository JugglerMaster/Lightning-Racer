// tests/gamepad-probe.spec.js — §29/§55 gamepad support probe against a
// private server.py instance (like ramp-jump — see dedicated-server.js).
//
// Headless Chromium reports no real pads, so the probe installs a fake
// navigator.getGamepads via addInitScript (it survives the reload the
// persistence phase does) and drives it by flipping button/axis state. The
// gamepad poll loop runs on rAF, so every assertion waits on the live game
// state rather than sleeping.
//
// Covers (§55: CONTROLS assignment replaces §29's press-to-claim):
//   - the join overlay's INPUT DEVICE toggles set DustKeys.deviceMode —
//     online and offline join
//   - an idle pad claims nothing and feeds nothing: pressing it toasts the
//     CONTROLS hint and drives no seat (no press-to-claim any more)
//   - DustGamepad.assign puts a pad on a seat and the pad then drives it:
//     A accelerates, the left stick steers analog, X boosts, and two pads on
//     separate seats don't cross-feed
//   - a gamepad-mode seat ignores its physical keyboard binds while the
//     assigned pad still feeds — keyState stays raw, so flipping the mode
//     back reads the still-held key (gating happens at read time)
//   - the Select mute one-shot flips dv_muted
//   - the CONTROLS panel owns input: opening it drops the pad's holds (the
//     car stops), closing re-feeds from the physical state
//   - rebinding: click a pad cell, press a pad button, the bind lands in
//     localStorage; the conflicting action takes the old button's value
//     (swap); Escape cancels a capture
//   - the GAMEPAD ASSIGNMENT row cycles the seat's pad through '—' and the
//     connected pads; an unassigned seat's pad feeds nothing
//   - persistence: the remap survives a reload and the old button is dead
//     while the new one drives — the assignment does NOT survive (§55:
//     session-only wiring), nor does the device mode
//   - disconnect drops the assignment and every hold it fed; a reconnecting
//     pad starts unassigned (no sticky pairing)
const { test, expect } = require('@playwright/test');
const { startDedicatedServer, stopDedicatedServer } = require('./dedicated-server');

const DEDICATED_PORT = 8247;

// one join + the phases, all rAF-polled: 180 s leaves room for suite-load
// jitter without masking a real hang
test.setTimeout(180_000);

let dedicated;

test.beforeAll(async () => {
  dedicated = await startDedicatedServer(DEDICATED_PORT);
});

test.afterAll(async () => {
  stopDedicatedServer(dedicated);
});

// the fake-pad harness: installed before any page script runs (addInitScript),
// so the reload in the persistence phase gets it again for free. Buttons are
// the standard-mapping 17; axes are the four the game reads (we only touch 0).
async function installFakePads(page, seats = 2) {
  await page.addInitScript(({ seats }) => {
    // the saved seat count covers the join form before the scene boots (the
    // P2 name row / seat-2 device toggle show with it)
    try { localStorage.setItem('dv_local_players', String(seats)); } catch (e) { /* pre-navigation */ }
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
  }, { seats });
}

// press button i on the fake pad at array slot `slot` (and release it again)
async function pressButton(page, slot, i) {
  await page.evaluate(([s, b]) => { window.__fakePads[s].buttons[b].pressed = true; }, [slot, i]);
}
async function releaseButton(page, slot, i) {
  await page.evaluate(([s, b]) => { window.__fakePads[s].buttons[b].pressed = false; }, [slot, i]);
}

// goto the join screen, (optionally) flip seats' INPUT DEVICE toggles, join
async function joinOnline(page, name, gamepadSeats = []) {
  await page.goto(dedicated.base + '/');
  await page.fill('#nameInput', name);
  await page.fill('#nameInput2', name + '-b'); // 2-seat mode reveals the P2 row
  for (const seat of gamepadSeats) {
    await page.click(seat === 1 ? '#deviceBtn2' : '#deviceBtn');
  }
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

test('gamepad: assign, drive, rebind, persist, disconnect', async ({ page }) => {
  await installFakePads(page);
  await joinOnline(page, 'gp-probe', [0, 1]);

  // §55: both seats declared GAMEPAD at the join screen, and the declaration
  // is seat state — it survives the join
  expect(await page.textContent('#deviceBtn')).toBe('PLAYER 1: GAMEPAD');
  expect(await page.textContent('#deviceBtn2')).toBe('PLAYER 2: GAMEPAD');
  expect(await page.evaluate(() => window.DustKeys.deviceMode(0))).toBe('gamepad');
  expect(await page.evaluate(() => window.DustKeys.deviceMode(1))).toBe('gamepad');

  // the poll loop must have seen the page's pads at all — DustGamepad exists
  // from the first rAF tick once gamepad.js ran
  await page.waitForFunction(() => !!window.DustGamepad, null, { timeout: 10000 });

  // ---- phase B: no press-to-claim — unassigned pads do nothing but hint ----
  // an idle pad is tracked but holds no seat
  await page.evaluate(() => { window.__fakePads.push(window.__makePad(0)); });
  await page.waitForFunction(() => window.DustGamepad.pads().length === 1, null, { timeout: 10000 });
  await page.waitForTimeout(150);
  expect(await page.evaluate(() => window.DustGamepad.seatOf(0))).toBe(null);

  // pressing it claims no seat: the toast points at CONTROLS and nothing feeds
  await pressButton(page, 0, 0); // A
  await page.waitForFunction(() => {
    const el = document.getElementById('dv-gp-toast');
    return !!(el && el.textContent.includes('ASSIGN IT IN CONTROLS'));
  }, null, { timeout: 10000 });
  expect(await page.evaluate(() => window.DustGamepad.seatOf(0))).toBe(null);
  await releaseButton(page, 0, 0);
  await page.waitForTimeout(150);
  expect(await page.evaluate(() => window.DustKeys.isDown(0, 'up'))).toBe(false);

  // a second pad is no different — its own press, its own hint, no seat taken
  await page.evaluate(() => { window.__fakePads.push(window.__makePad(1)); });
  await page.waitForFunction(() => window.DustGamepad.pads().length === 2, null, { timeout: 10000 });
  await pressButton(page, 1, 1); // B
  await page.waitForFunction(() => {
    const el = document.getElementById('dv-gp-toast');
    return !!(el && el.textContent.includes('GAMEPAD 2'));
  }, null, { timeout: 10000 });
  expect(await page.evaluate(() => window.DustGamepad.seatOf(1))).toBe(null);
  await releaseButton(page, 1, 1);

  // ---- phase C: assignment puts a pad on a seat, and the pad drives it ----
  await page.evaluate(() => window.DustGamepad.assign(0, 0));
  await page.waitForFunction(() => window.DustGamepad.seatOf(0) === 0, null, { timeout: 10000 });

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
  await page.evaluate(() => window.DustGamepad.assign(1, 1));
  await page.waitForFunction(() => window.DustGamepad.seatOf(1) === 1, null, { timeout: 10000 });
  await pressButton(page, 1, 0);
  await page.waitForFunction(() => window.DustKeys.isDown(1, 'up'), null, { timeout: 10000 });
  expect(await page.evaluate(() => window.DustKeys.isDown(0, 'up'))).toBe(false);
  await releaseButton(page, 1, 0);
  await page.waitForFunction(() => !window.DustKeys.isDown(1, 'up'), null, { timeout: 10000 });

  // ---- phase D: a gamepad-mode seat ignores its physical keyboard ----
  // seat 0 declared GAMEPAD: a held physical key must not feed, even though
  // keyState stays raw and global
  await page.evaluate(() => {
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'ArrowUp' }));
  });
  await page.waitForTimeout(150);
  expect(await page.evaluate(() => window.DustKeys.isDown(0, 'up'))).toBe(false);
  // gating happens at read time: flipping the seat back to KEYBOARD reads the
  // still-held key, flipping back to GAMEPAD silences it again
  await page.evaluate(() => window.DustKeys.setDeviceMode(0, 'keyboard'));
  expect(await page.evaluate(() => window.DustKeys.isDown(0, 'up'))).toBe(true);
  await page.evaluate(() => window.DustKeys.setDeviceMode(0, 'gamepad'));
  expect(await page.evaluate(() => window.DustKeys.isDown(0, 'up'))).toBe(false);
  await page.evaluate(() => {
    window.dispatchEvent(new KeyboardEvent('keyup', { code: 'ArrowUp' }));
  });
  // and the assigned pad still feeds while the keyboard is silenced
  await pressButton(page, 0, 0);
  await page.waitForFunction(() => window.DustKeys.isDown(0, 'up'), null, { timeout: 10000 });
  await releaseButton(page, 0, 0);
  await page.waitForFunction(() => !window.DustKeys.isDown(0, 'up'), null, { timeout: 10000 });

  // ---- phase E: the Select mute one-shot ----
  await pressButton(page, 0, 8);
  await page.waitForFunction(() => localStorage.getItem('dv_muted') === '1', null, { timeout: 10000 });
  await releaseButton(page, 0, 8);
  // let the poll loop see the release before re-pressing — press+release
  // inside one rAF gap would never register the rising edge
  await page.waitForTimeout(60);
  await pressButton(page, 0, 8);
  await page.waitForFunction(() => localStorage.getItem('dv_muted') === '0', null, { timeout: 10000 });
  await releaseButton(page, 0, 8);

  // ---- phase F: the CONTROLS panel owns input ----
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

  // ---- phase G: rebind a pad button through the real panel ----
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

  // ---- phase H: the GAMEPAD ASSIGNMENT row cycles the seat's pad ----
  await page.evaluate(() => window.openBindsPanel());
  const seatCtrlBtn = () => page.locator('.bind-row')
    .filter({ hasText: 'Seat controller' }).locator('button');

  // seat 0's row shows its assigned pad; with two pads plugged in the row
  // cycles GAMEPAD 1 -> GAMEPAD 2 -> '—' (one pad per seat: each hop also
  // takes the pad it moves off any seat it drove before)
  expect(await seatCtrlBtn().textContent()).toBe('GAMEPAD 1');
  await seatCtrlBtn().click();
  expect(await seatCtrlBtn().textContent()).toBe('GAMEPAD 2');
  expect(await page.evaluate(() => window.DustGamepad.seatOf(0))).toBe(null);
  await seatCtrlBtn().click();
  expect(await seatCtrlBtn().textContent()).toBe('—');
  expect(await page.evaluate(() => window.DustGamepad.assignmentOf(0))).toBe(null);

  // unassigned: neither pad feeds the seat
  await page.evaluate(() => window.closeBindsPanel());
  await pressButton(page, 0, 5); // RB — seat 0's Accelerate after the rebind
  await page.waitForTimeout(300); // a few rAF ticks — an unassigned pad feeds nothing
  expect(await page.evaluate(() => window.DustKeys.isDown(0, 'up'))).toBe(false);
  await releaseButton(page, 0, 5);

  // click again -> GAMEPAD 1: the pad drives again
  await page.evaluate(() => window.openBindsPanel());
  await seatCtrlBtn().click();
  expect(await seatCtrlBtn().textContent()).toBe('GAMEPAD 1');
  await page.evaluate(() => window.closeBindsPanel());
  await pressButton(page, 0, 5);
  await page.waitForFunction(() => window.DustKeys.isDown(0, 'up'), null, { timeout: 10000 });
  await releaseButton(page, 0, 5);
  await page.waitForFunction(() => !window.DustKeys.isDown(0, 'up'), null, { timeout: 10000 });

  // ---- phase I: the remap survives a reload — the assignment doesn't ----
  await joinOnline(page, 'gp-probe', [0]);

  // session-only (§55): a fresh page starts every seat on keyboard, and the
  // join toggle is where it gets set again
  expect(await page.evaluate(() => window.DustKeys.deviceMode(1))).toBe('keyboard');
  expect(await page.evaluate(() => window.DustKeys.deviceMode(0))).toBe('gamepad');

  // the panel reads the persisted bind: Accelerate shows RB, and Cycle Car
  // kept the swap it made in phase G (it took over the old A button)
  await page.evaluate(() => window.openBindsPanel());
  await page.waitForFunction(() => {
    const cells = Array.from(document.querySelectorAll('.bind-pad'));
    return cells.length > 0 && cells[0].textContent === 'RB' &&
      cells.find((b) => b.closest('.bind-row').querySelector('.bind-label').textContent === 'Cycle Car')
        .textContent === 'A';
  }, null, { timeout: 10000 });

  // a pad plugged in with A already held claims nothing and feeds nothing —
  // §55 killed press-to-claim, and A isn't Accelerate any more either
  await page.evaluate(() => {
    const p = window.__makePad(0);
    p.buttons[0].pressed = true; // A held from the moment it appears
    window.__fakePads.push(p);
  });
  await page.waitForFunction(() => window.DustGamepad.pads().length === 1, null, { timeout: 10000 });
  await page.waitForTimeout(300);
  expect(await page.evaluate(() => window.DustGamepad.seatOf(0))).toBe(null);
  expect(await page.evaluate(() => window.DustKeys.isDown(0, 'up'))).toBe(false);
  await page.evaluate(() => window.closeBindsPanel());

  // assign the pad and the new bind drives on the fresh page
  await page.evaluate(() => window.DustGamepad.assign(0, 0));
  await page.evaluate(() => { window.__fakePads[0].buttons[0].pressed = false; }); // drop held A
  await pressButton(page, 0, 5);
  await page.waitForFunction(() => window.DustKeys.isDown(0, 'up'), null, { timeout: 10000 });
  await releaseButton(page, 0, 5);
  await page.waitForFunction(() => !window.DustKeys.isDown(0, 'up'), null, { timeout: 10000 });

  // ---- phase J: disconnect drops the assignment and the holds ----
  await pressButton(page, 0, 5); // RB held — seat 0 accelerates
  await page.waitForFunction(() => window.DustKeys.isDown(0, 'up'), null, { timeout: 10000 });
  await page.evaluate(() => { window.__fakePads.length = 0; });
  await page.waitForFunction(
    () => window.DustGamepad.seatOf(0) === null && window.DustGamepad.pads().length === 0,
    null, { timeout: 10000 },
  );
  expect(await page.evaluate(() => window.DustKeys.isDown(0, 'up'))).toBe(false);
  expect(await page.evaluate(() => window.DustKeys.axisValue(0, 'steerX'))).toBe(0);

  // a reconnecting pad starts unassigned — no sticky pairing (§55)
  await page.evaluate(() => { window.__fakePads.push(window.__makePad(0)); });
  await page.waitForFunction(() => window.DustGamepad.pads().length === 1, null, { timeout: 10000 });
  expect(await page.evaluate(() => window.DustGamepad.seatOf(0))).toBe(null);
  expect(await page.evaluate(() => window.DustGamepad.assignmentOf(0))).toBe(null);
});

test('gamepad: the join toggle also covers an offline join', async ({ page }) => {
  await installFakePads(page, 1); // one seat: the P2 row stays hidden
  await page.goto(dedicated.base + '/');
  await page.fill('#nameInput', 'gp-offline');

  // the seat-2 toggle lives inside the hidden P2 row in 1P mode
  expect(await page.locator('#deviceBtn2').isVisible()).toBe(false);
  await page.click('#deviceBtn');
  expect(await page.textContent('#deviceBtn')).toBe('PLAYER 1: GAMEPAD');
  expect(await page.evaluate(() => window.DustKeys.deviceMode(0))).toBe('gamepad');

  await page.click('#offlineBtn');
  await page.waitForFunction(
    () => {
      const s = window.dustValley.scene.scenes[0];
      return !!(s && s.state && s.state.mode === 'playing' && !s.state.multiplayer);
    },
    null, { timeout: 15000 },
  );
  // device mode is seat state, not connection state — it rides through the
  // offline join untouched
  expect(await page.evaluate(() => window.DustKeys.deviceMode(0))).toBe('gamepad');
});