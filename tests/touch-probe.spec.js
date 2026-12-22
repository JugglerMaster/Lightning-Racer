// tests/touch-probe.spec.js
// PLAN.md §11 touch UX audit — the measurement matrix that is its regression
// test. Forces the touch overlay on (?touch=1, js/touch.js), joins the world,
// then measures every visible [data-touch] control's bounding box across the
// device matrix and asserts each one lies fully inside the viewport, both
// orientations. Screenshots of every cell land in a temp dir for eyeballing
// contrast / overlap (sand + asphalt tiles, notch, home indicator).
//
// §18 phases: the CYCLE button replaces the six car buttons (tap advances the
// roster through the same switchCar path as the number keys, shop-gated), and
// the pinch-zoom prevention hooks are asserted against synthetic multi-touch
// and WebKit gesture events.
//
// §23 phase: two seats on one phone — the second cluster stays on-screen on
// the tightest viewports, and each seat's CYCLE / stick route to that seat's
// car and DustKeys axes only.
//
// §50 note: the server's sim owns placement and the car swap. The CYCLE
// tests place through the admin teleport channel (each seat admin-logs-in on
// its own connection — seat 2 rides window.DustNet2 — and warps its own car)
// and wait on the mirrored snapshot state (`local.current` flips when the
// swapped car key rides the row back), not the fixed client-side
// container writes + timeouts the offline audit ran with. The whole file
// runs against a private world: the swap tests need an admin channel (a
// shared port would inherit whatever password the spawning shell had) and a
// quiet one (a sibling tab's car could bump ours off the shop mid-measure).
//
// Baseline before the audit fixes: the single non-wrapping #tcTop row (~576 px
// of buttons) pushes HAND / II / MOVE past the right edge on portrait phones.
const { test, expect } = require('@playwright/test');
const { startDedicatedServer, stopDedicatedServer } = require('./dedicated-server');
const fs = require('fs');
const os = require('os');
const path = require('path');

// private world for the whole file (see the §50 note in the header): the
// CYCLE tests admin-teleport their seats onto the shop, so the server must
// carry a known admin password — an explicit one, not the spawning shell's
const DEDICATED_PORT = 8260;
const ADMIN_PASSWORD = 'touch-probe';
let dedicated = null;

test.beforeAll(async () => {
  dedicated = await startDedicatedServer(DEDICATED_PORT, { ADMIN_PASSWORD });
});

test.afterAll(async () => {
  stopDedicatedServer(dedicated);
  dedicated = null;
});

const DEVICES = [
  { name: 'iphone-se-portrait', viewport: { width: 375, height: 667 } },
  { name: 'iphone-15-pro-portrait', viewport: { width: 393, height: 852 } },
  { name: 'iphone-15-promax-landscape', viewport: { width: 932, height: 430 } },
  { name: 'ipad-mini-portrait', viewport: { width: 744, height: 1024 } },
  { name: 'ipad-mini-landscape', viewport: { width: 1024, height: 744 } },
  { name: 'narrow-landscape', viewport: { width: 568, height: 320 } },
];

const SHOT_DIR = path.join(os.tmpdir(), 'opencode', 'touch-matrix');

async function joinWithTouchOn(page) {
  await page.goto(dedicated.base + '/?touch=1');
  await page.fill('#nameInput', 'touch-audit');
  await page.click('#joinBtn');
  await page.waitForFunction(
    () => window.dustValley && window.dustValley.scene && window.dustValley.scene.scenes.length > 0,
    null, { timeout: 20000 },
  );
  // controls appear the moment the join panel hides (js/touch.js refresh)
  await page.waitForFunction(
    () => document.getElementById('touchUI').classList.contains('on'),
    null, { timeout: 10000 },
  );
}

// §23: two seats on one phone. playersBtn flips DustLocal to 2 (revealing the
// second name row), then the same join submit path applies both seats before
// connecting. The scene must exist first — applyLocalPlayers() reaches the
// scene through window.dustValley and is a no-op before boot finishes.
async function joinWithTouchOn2P(page) {
  await page.goto(dedicated.base + '/?touch=1');
  await page.waitForFunction(
    () => window.dustValley && window.dustValley.scene &&
      window.dustValley.scene.getScene('dust-valley'),
    null, { timeout: 20000 },
  );
  await page.fill('#nameInput', 'touch-two-a');
  await page.click('#playersBtn');
  await page.fill('#nameInput2', 'touch-two-b');
  await page.click('#joinBtn');
  await page.waitForFunction(
    () => document.getElementById('touchUI').classList.contains('on'),
    null, { timeout: 10000 },
  );
}

// ---- §50 placement + swap waiting (the CYCLE tests) ----------------------
// The admin channel on the joined tab, per seat: seat 2 rides its own
// connection (window.DustNet2), so each seat authenticates and warps its own
// car — the same wire path as the fountain / checkpoint probes.

async function adminLogin(page, seat) {
  await page.evaluate(({ pw, seat }) => {
    window.__acks = window.__acks || { 0: [], 1: [] };
    const net = seat === 1 ? window.DustNet2 : window.DustNet;
    net.on('admin-message', (m) => window.__acks[seat].push(m));
    net.sendRaw({ t: 'admin_login', password: pw });
  }, { pw: ADMIN_PASSWORD, seat });
  await page.waitForFunction(
    (seat) => window.__acks[seat].some(
      (a) => a.t === 'admin_ack' && a.action === 'login',
    ),
    seat, { timeout: 8000 },
  );
}

// Teleport this seat's own car to (x, y), momentum zeroed (no heading/speed:
// the shop gate needs the car stopped). The landing spot is clamped to the
// course walls server-side, so the mirror is checked by distance, not by
// absolute position.
async function adminTeleport(page, seat, x, y) {
  const id = await page.evaluate((seat) => {
    const net = seat === 1 ? window.DustNet2 : window.DustNet;
    return net.playerId;
  }, seat);
  await page.evaluate(({ seat, id, x, y }) => {
    const net = seat === 1 ? window.DustNet2 : window.DustNet;
    net.sendRaw({ t: 'admin', cmd: 'teleport', target: id, x, y });
  }, { seat, id, x, y });
}

// Park a seat at the mechanic shop, stopped. offset shifts the landing spot
// along x so two parked seats stay apart inside the bay.
async function parkAtMechanic(page, seat, offset) {
  const spot = await page.evaluate((offset) => {
    const m = INTERACT.mechanic;
    return { x: m.x + (offset || 0), y: m.y };
  }, offset || 0);
  await adminTeleport(page, seat, spot.x, spot.y);
}

// The mirror lands at the teleport spot within a snapshot cadence; both the
// sim's shop gate and the client's own CYCLE gate read the mirrored position.
// inside=true waits for the bay radius, false for the car to be out of it.
async function waitMech(page, seat, inside) {
  await page.waitForFunction(({ seat, inside }) => {
    const s = window.dustValley.scene.scenes[0];
    const p = s.locals[seat].player;
    const mech = INTERACT.mechanic;
    const d = Math.hypot(p.container.x - mech.x, p.container.y - mech.y);
    return inside ? d < mech.r : d > mech.r;
  }, { seat, inside }, { timeout: 10000 });
}

// The swap is server-decided: the queued car key is consumed at the shop and
// the new car rides the snapshot row back (remote.js syncs local.current +
// the CYCLE readout). Wait for the index, never a fixed timeout — a next tap
// fired before the swap lands would compute its target from a stale index.
async function waitCurrent(page, seat, expected) {
  await page.waitForFunction(({ seat, expected }) => {
    const s = window.dustValley.scene.scenes[0];
    return s.locals[seat].current === expected;
  }, { seat, expected }, { timeout: 10000 });
}

// The marshal dock opens after admin-login and, on a phone-sized viewport,
// its 292 px panel covers most of the screen — including the CYCLE buttons
// (z-index 35 eats the taps). Collapse it the way a driver would once the
// placement is done: the panel hides, the little MARSHAL tab stays at the
// right edge, and the keyboard capture goes back to the car.
async function collapseMarshalDock(page) {
  await page.click('#adCollapse');
  await page.waitForFunction(() => {
    const dock = document.getElementById('adminDock');
    const panel = dock && dock.querySelector('.ad-panel');
    return !!(dock && dock.classList.contains('ad-collapsed') &&
      panel && getComputedStyle(panel).display === 'none');
  }, null, { timeout: 5000 });
}

// Both seats' player ids exist server-side (join acks landed) before any
// teleport is sent.
async function waitJoined(page, seats) {
  await page.waitForFunction((seats) => {
    const s = window.dustValley.scene.scenes[0];
    return s.locals.slice(0, seats).every(
      (l) => l.net && l.net.joined && l.net.playerId,
    );
  }, seats, { timeout: 20000 });
}

async function measure(page) {
  return page.evaluate(() => {
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const boxes = [...document.querySelectorAll('#touchUI [data-touch]')]
      // checkVisibility, not getComputedStyle: a button inside a display:none
      // container (#tcTop2 / #tcRight2 in 1P) reports its own display value —
      // only the ancestor chain says whether it actually renders
      .filter((el) => el.checkVisibility())
      .map((el) => {
        const r = el.getBoundingClientRect();
        const holder = el.closest('[data-seat]');
        return {
          id: el.id || el.getAttribute('data-touch'),
          seat: holder ? Number(holder.getAttribute('data-seat')) : 0,
          x: Math.round(r.x), y: Math.round(r.y),
          right: Math.round(r.right), bottom: Math.round(r.bottom),
        };
      });
    return { vw, vh, boxes };
  });
}

for (const d of DEVICES) {
  test(`touch controls stay on-screen: ${d.name}`, async ({ page }) => {
    await page.setViewportSize(d.viewport);
    await joinWithTouchOn(page);
    const { vw, vh, boxes } = await measure(page);
    // §18: the six car buttons collapsed into one CYCLE — the visible set is
    // cycle + scheme (§58) + service (§54) + move + interact + handbrake +
    // pause + stick + ability + boost
    expect(boxes.length, 'touch controls measured').toBe(10);
    expect(
      boxes.some((b) => b.id === 'tcCycle'),
      'the CYCLE button is in the measured set',
    ).toBe(true);
    expect(
      boxes.some((b) => b.id === 'tcScheme'),
      'the SCHEME button (§58) is in the measured set',
    ).toBe(true);

    fs.mkdirSync(SHOT_DIR, { recursive: true });
    await page.screenshot({ path: path.join(SHOT_DIR, `${d.name}.png`) });

    const off = boxes.filter(
      (b) => b.x < 0 || b.y < 0 || b.right > vw || b.bottom > vh,
    );
    expect(
      off,
      `controls off-screen on ${d.name} (${vw}x${vh}): ${JSON.stringify(off)}`,
    ).toEqual([]);

    // edit mode reveals RESET (and outlines every icon): it must land on-screen
    // too, otherwise nobody who can't see MOVE ever finds it
    await page.click('#tcMove');
    await page.waitForFunction(
      () => getComputedStyle(document.getElementById('tcReset')).display !== 'none',
      null, { timeout: 5000 },
    );
    const edit = await measure(page);
    await page.screenshot({ path: path.join(SHOT_DIR, `${d.name}-edit.png`) });
    const offEdit = edit.boxes.filter(
      (b) => b.x < 0 || b.y < 0 || b.right > edit.vw || b.bottom > edit.vh,
    );
    expect(
      offEdit,
      `controls off-screen in edit mode on ${d.name}: ${JSON.stringify(offEdit)}`,
    ).toEqual([]);
    await page.click('#tcMove'); // DONE — back out of edit mode
  });
}

// js/touch.js healOverflow() is the backstop for viewport mechanics the box
// sync can't model (iOS Safari has parked fixed UI at the wrong screen corner
// when zoomed; stale saved layouts can predate a smaller visible area): a
// control rendered outside the visible region gets slid back with a transform.
// Park BOOST off-screen the way a misplacement would, trigger the heal, and
// check it comes home — and that repeating the heal doesn't drift it further.
test('an off-screen control is healed back into the visible area', async ({ page }) => {
  await page.setViewportSize({ width: 393, height: 852 });
  await joinWithTouchOn(page);
  await page.evaluate(() => {
    const boost = document.querySelector('#touchUI [data-touch="boost"]');
    boost.style.position = 'absolute';
    boost.style.left = '2000px';
    boost.style.top = '2000px';
  });
  await page.evaluate(() => window.dispatchEvent(new Event('resize')));
  await page.waitForFunction(() => {
    const r = document.querySelector('#touchUI [data-touch="boost"]').getBoundingClientRect();
    return r.right <= window.innerWidth && r.bottom <= window.innerHeight &&
           r.left >= 0 && r.top >= 0;
  }, null, { timeout: 5000 });
  const boostRect = () => page.evaluate(() => {
    const r = document.querySelector('#touchUI [data-touch="boost"]').getBoundingClientRect();
    return [r.left, r.top, r.right, r.bottom];
  });
  const healed = await boostRect();
  await page.evaluate(() => window.dispatchEvent(new Event('resize')));
  await page.waitForTimeout(150);
  const again = await boostRect();
  expect(again.map((v, i) => Math.abs(v - healed[i]))).toEqual([0, 0, 0, 0]);
});

// The box-sync mechanism itself: #touchUI must follow window.visualViewport
// across a resize (read the inline box styles, not the rect — the overlay is
// display:none until the game joins).
test('the overlay box tracks the visual viewport', async ({ page }) => {
  await page.setViewportSize({ width: 412, height: 915 });
  await page.goto(dedicated.base + '/?touch=1');
  await page.waitForFunction(
    () => document.getElementById('touchUI').style.width !== '',
    null, { timeout: 10000 },
  );
  const read = () => page.evaluate(() => {
    const ui = document.getElementById('touchUI');
    const vv = window.visualViewport;
    return {
      boxW: parseFloat(ui.style.width), boxH: parseFloat(ui.style.height),
      vvW: vv ? vv.width : window.innerWidth,
      vvH: vv ? vv.height : window.innerHeight,
    };
  });
  const before = await read();
  expect(before.boxW).toBeCloseTo(before.vvW, 0);
  expect(before.boxH).toBeCloseTo(before.vvH, 0);
  await page.setViewportSize({ width: 915, height: 412 });
  await page.waitForTimeout(150);
  const after = await read();
  expect(after.boxW).toBeCloseTo(after.vvW, 0);
  expect(after.boxH).toBeCloseTo(after.vvH, 0);
});

// §18A: the single CYCLE button replaces the six car buttons. Each tap
// advances to the next car (wrapping) through the same switchCar path the
// number keys use — same shop gating, same popup + net setCar — and the label
// reads out the car this seat is driving.
test('CYCLE advances the roster through the shop-gated switchCar path', async ({ page }) => {
  await page.setViewportSize({ width: 393, height: 852 });
  await joinWithTouchOn(page);

  const readState = () => page.evaluate(() => {
    const s = window.dustValley.scene.scenes[0];
    const local = s.locals[0];
    const btn = document.querySelector('[data-touch="cycle"]');
    return {
      current: local.current,
      label: btn.textContent.trim(),
      carName: local.roster[local.current].name.toUpperCase(),
      rosterLen: local.roster.length,
    };
  });

  // parked at the mechanic shop, stopped: every tap is legal (§50: the sim
  // gates the swap, so the placement is the admin teleport, not a client write)
  await waitJoined(page, 1);
  await adminLogin(page, 0);
  await parkAtMechanic(page, 0);
  await waitMech(page, 0, true);
  await collapseMarshalDock(page);

  const start = await readState();
  expect(start.label, 'the button reads out the car being driven').toBe(start.carName);

  for (let i = 1; i <= start.rosterLen; i++) {
    await page.click('[data-touch="cycle"]');
    await waitCurrent(page, 0, (start.current + i) % start.rosterLen);
    const st = await readState();
    expect(st.current, `tap ${i} advances the roster`).toBe((start.current + i) % start.rosterLen);
    expect(st.label, `tap ${i} readout follows the car`).toBe(st.carName);
  }
  // a full loop of taps lands back on the starting car
  const wrapped = await readState();
  expect(wrapped.current, 'the roster wraps').toBe(start.current);

  // away from the shop the same taps are refused: the keyboard gate applies
  // (the refusal is the client's — the tap never queues the car key)
  await adminTeleport(page, 0, 700, 1000);
  await waitMech(page, 0, false);
  const gated = await readState();
  await page.click('[data-touch="cycle"]');
  await page.waitForTimeout(400);
  const still = await readState();
  expect(still.current, 'no shop, no swap').toBe(gated.current);
  expect(still.label, 'the readout does not drift').toBe(gated.carName);
});

// §18B: pinch-zoom prevention. Headless Chromium cannot perform a real pinch
// (visualViewport.scale is always 1), so the phase asserts the prevention
// hooks themselves: single-finger touches are left alone (controls must keep
// working), a second finger landing / the pinch itself / WebKit gesture
// events / a same-spot double-tap are all cancelled before they apply.
test('two-finger and gesture events are cancelled before the zoom applies', async ({ page }) => {
  await page.setViewportSize({ width: 393, height: 852 });
  await joinWithTouchOn(page);

  const result = await page.evaluate(async () => {
    const mkTouch = (id) => new Touch({ identifier: id, target: document.body });
    const fire = (type, touches, changed) => {
      const ev = new TouchEvent(type, {
        bubbles: true, cancelable: true,
        touches, changedTouches: changed || touches,
      });
      document.dispatchEvent(ev);
      return ev.defaultPrevented;
    };
    const t1 = [mkTouch(1)];
    const t2 = [mkTouch(1), mkTouch(2)];

    // single finger: not a zoom attempt — must stay live for the controls
    const single = fire('touchstart', t1);
    // second finger lands: the zoom attempt — cancelled
    const multiStart = fire('touchstart', t2);
    const multiMove = fire('touchmove', t2);
    // WebKit-only pinch events fire before the zoom applies — cancelled
    const gs = new Event('gesturestart', { bubbles: true, cancelable: true });
    document.dispatchEvent(gs);
    const gc = new Event('gesturechange', { bubbles: true, cancelable: true });
    document.dispatchEvent(gc);

    // double-tap guard: two same-spot taps within the window, the second is
    // the zoom attempt — cancelled; a later, distant tap is not
    // The double-tap guard measures its gap with performance.now() at
    // dispatch time and its window is 350 ms — but setTimeout callbacks
    // stretch past that window when the main thread is starved (slow
    // hardware), so the second tap would read as a fresh one. Busy-wait
    // instead: the gap stays real no matter how the scheduler behaves.
    // (The 400 ms wait below only needs to be a minimum — a stretched
    // setTimeout can only widen it, never break it.)
    const busyWait = (ms) => {
      const end = performance.now() + ms;
      while (performance.now() < end) { /* spin */ }
    };
    const firstTap = fire('touchend', [], t1);
    busyWait(100);
    const secondTap = fire('touchend', [], t1);
    await new Promise((r) => setTimeout(r, 400));
    const farTap = fire('touchend', [], [mkTouch(3)]);

    return {
      single, multiStart, multiMove,
      gestureStart: gs.defaultPrevented, gestureChange: gc.defaultPrevented,
      firstTap, secondTap, farTap,
      scale: window.visualViewport ? window.visualViewport.scale : 1,
    };
  });

  expect(result.single, 'a single finger is not a zoom attempt').toBe(false);
  expect(result.multiStart, 'a second finger landing is cancelled').toBe(true);
  expect(result.multiMove, 'the pinch itself is cancelled').toBe(true);
  expect(result.gestureStart, 'WebKit gesturestart is cancelled').toBe(true);
  expect(result.gestureChange, 'WebKit gesturechange is cancelled').toBe(true);
  expect(result.firstTap, 'the first tap of a pair is a normal tap').toBe(false);
  expect(result.secondTap, 'the same-spot second tap is the zoom attempt').toBe(true);
  expect(result.farTap, 'a later distant tap is a normal tap').toBe(false);
  expect(result.scale, 'the visual viewport never zooms').toBe(1);
});

// §23: two seats on one phone. The second cluster (seat 2's CYCLE / E / HAND
// row, mirrored stick + F/BOOST) appears only while the scene runs two local
// seats, and every control routes to its own seat — the tightest viewports get
// the on-screen check, the shop-gated CYCLE check proves the seat routing end
// to end. §24 mirrors the sides: seat 0 (the arrow-key player) owns the right
// half, seat 1 the left.
for (const d of [
  { name: 'iphone-se-portrait', viewport: { width: 375, height: 667 } },
  { name: 'narrow-landscape', viewport: { width: 568, height: 320 } },
]) {
  test(`touch 2P keeps both clusters on-screen: ${d.name}`, async ({ page }) => {
    await page.setViewportSize(d.viewport);
    await joinWithTouchOn2P(page);
    await page.waitForFunction(
      () => document.getElementById('touchUI').classList.contains('two'),
      null, { timeout: 5000 },
    );
    const { vw, vh, boxes } = await measure(page);
    // seat 1's ten + seat 2's eight (§58 added each seat's SCHEME beside
    // CYCLE; §54 added each seat's SERVICE; seat 2's row has no MOVE / II —
    // those are seat 0's; RESET only exists in edit mode)
    expect(boxes.length, 'both clusters measured').toBe(18);
    for (const id of ['tcCycle2', 'tcStick2', 'tcScheme2']) {
      expect(boxes.some((b) => b.id === id), `${id} is visible in 2P`).toBe(true);
    }
    expect(boxes.filter((b) => b.seat === 1).length, 'seat 2 owns eight controls').toBe(8);

    const off = boxes.filter(
      (b) => b.x < 0 || b.y < 0 || b.right > vw || b.bottom > vh,
    );
    expect(
      off,
      `2P controls off-screen on ${d.name} (${vw}x${vh}): ${JSON.stringify(off)}`,
    ).toEqual([]);

    // §24 mirror: seat 0 (the arrow-key player) owns the right half — its
    // stick and F/BOOST stack sit right of the centre line, seat 1's left
    // (the top rows stack in portrait, so only the bottom clusters are
    // side-asserted)
    const stick = (seat) => boxes.find((b) => b.id === 'tcStick' + (seat ? '2' : ''));
    const c0 = stick(0), c1 = stick(1);
    expect((c0.x + c0.right) / 2, 'seat 1 stick right of centre').toBeGreaterThan(vw / 2);
    expect((c1.x + c1.right) / 2, 'seat 2 stick left of centre').toBeLessThan(vw / 2);
    const fboost = boxes.filter((b) => b.id === 'ability' || b.id === 'boost');
    expect(fboost.length, 'both seats carry the F/BOOST pair').toBe(4);
    for (const b of fboost) {
      const mid = (b.x + b.right) / 2;
      if (b.seat === 0) expect(mid, 'seat 1 F/BOOST right of centre').toBeGreaterThan(vw / 2);
      else expect(mid, 'seat 2 F/BOOST left of centre').toBeLessThan(vw / 2);
    }
  });
}

// Seat routing, end to end: seat 2's CYCLE advances seat 2's car through the
// same shop-gated switchCar path (seat 1's readout and car untouched), and
// seat 1's CYCLE leaves seat 2 alone. The labels are the readouts — each button
// must show the car its own seat drives.
test('seat 2\'s CYCLE swaps seat 2\'s car only', async ({ page }) => {
  await page.setViewportSize({ width: 393, height: 852 });
  await joinWithTouchOn2P(page);

  const readState = () => page.evaluate(() => {
    const s = window.dustValley.scene.scenes[0];
    const read = (seat) => {
      const local = s.locals[seat];
      const btn = document.getElementById(seat === 0 ? 'tcCycle' : 'tcCycle2');
      return {
        current: local.current,
        label: btn.textContent.trim(),
        carName: local.roster[local.current].name.toUpperCase(),
        rosterLen: local.roster.length,
      };
    };
    return { p1: read(0), p2: read(1) };
  });

  // both cars parked at the mechanic shop, stopped: every tap is legal
  // (§50: admin-teleport placement per seat — seat 2 rides its own
  // connection; the offsets keep the pair apart inside the bay radius)
  await waitJoined(page, 2);
  await adminLogin(page, 0);
  await adminLogin(page, 1);
  await parkAtMechanic(page, 0, -20);
  await parkAtMechanic(page, 1, 20);
  await waitMech(page, 0, true);
  await waitMech(page, 1, true);
  await collapseMarshalDock(page);

  const start = await readState();
  expect(start.p1.label, 'seat 1 readout follows its car').toBe(start.p1.carName);
  expect(start.p2.label, 'seat 2 readout follows its car').toBe(start.p2.carName);

  await page.click('#tcCycle2');
  await waitCurrent(page, 1, (start.p2.current + 1) % start.p2.rosterLen);
  const after = await readState();
  expect(after.p2.current, 'seat 2 CYCLE advances seat 2').toBe((start.p2.current + 1) % after.p2.rosterLen);
  expect(after.p2.label, 'seat 2 readout follows the swap').toBe(after.p2.carName);
  expect(after.p1.current, 'seat 1 is untouched').toBe(start.p1.current);
  expect(after.p1.label, 'seat 1 readout does not drift').toBe(start.p1.carName);

  await page.click('#tcCycle');
  await waitCurrent(page, 0, (start.p1.current + 1) % start.p1.rosterLen);
  const after2 = await readState();
  expect(after2.p1.current, 'seat 1 CYCLE advances seat 1').toBe((start.p1.current + 1) % after2.p1.rosterLen);
  expect(after2.p1.label).toBe(after2.p1.carName);
  expect(after2.p2.current, 'seat 2 is untouched').toBe(after.p2.current);
  expect(after2.p2.label, 'seat 2 readout does not drift').toBe(after.p2.carName);
});

// The stick half of the routing: seat 2's stick feeds seat 2's DustKeys axes
// and leaves seat 1's alone, and releasing it zeroes only seat 2's. Synthetic
// PointerEvents — headless Chromium has no second real touch.
test('seat 2\'s stick drives seat 2\'s axes only', async ({ page }) => {
  await page.setViewportSize({ width: 393, height: 852 });
  await joinWithTouchOn2P(page);

  const axes = () => page.evaluate(() => ({
    p1: { steer: DustKeys.axisValue(0, 'steerX'), throttle: DustKeys.axisValue(0, 'throttleY') },
    p2: { steer: DustKeys.axisValue(1, 'steerX'), throttle: DustKeys.axisValue(1, 'throttleY') },
  }));

  const press = (id, x, y) => page.evaluate(({ id, x, y }) => {
    const el = document.getElementById(id);
    const r = el.getBoundingClientRect();
    el.dispatchEvent(new PointerEvent('pointerdown', {
      bubbles: true, cancelable: true, pointerId: id,
      clientX: r.left + r.width / 2 + x, clientY: r.top + r.height / 2 + y,
    }));
  }, { id, x, y });
  const release = (id) => page.evaluate((id) => {
    const el = document.getElementById(id);
    el.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerId: id }));
  }, id);

  // seat 2's knob pushed to the top edge: full throttle for seat 2 only
  await press('tcStick2', 0, -50);
  const held = await axes();
  expect(held.p2.throttle, 'seat 2 gets the gas').toBeCloseTo(1, 1);
  expect(held.p2.steer, 'seat 2 steers straight').toBe(0);
  expect(held.p1.throttle, 'seat 1 is not driven').toBe(0);
  expect(held.p1.steer, 'seat 1 is not steered').toBe(0);

  await release('tcStick2');
  const released = await axes();
  expect(released.p2.throttle, 'seat 2 releases').toBe(0);
  expect(released.p1.throttle).toBe(0);

  // the mirror: seat 1's stick drives seat 1 only
  await press('tcStick', 40, 0);
  const mirrored = await axes();
  expect(mirrored.p1.steer, 'seat 1 gets the steer').toBeCloseTo(1, 1);
  expect(mirrored.p2.steer, 'seat 2 is not steered').toBe(0);
  await release('tcStick');
  const cleared = await axes();
  expect(cleared.p1.steer, 'seat 1 releases').toBe(0);
});