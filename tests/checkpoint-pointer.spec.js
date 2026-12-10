// tests/checkpoint-pointer.spec.js — §12 race checkpoint pointer probe, two
// live tabs against a dedicated server.py (see playwright.config.js).
//
// A race needs >=2 joined players (server.py _start_race), so the probe runs
// two tabs like the tag probe; the pointer itself is pure client render
// (updateRaceFx reads each seat's own server row), so all assertions happen
// on the host tab's seat 0. The dedicated instance keeps mode start free of
// sibling probes (a race already running rejects a new start).
//
// Covers the §12 verification list:
//   - arrow visible during a race, rotation matches the bearing from the car
//     to its next gate's line midpoint, distance readout matches
//   - hidden when the car is within the ~120 px near-gate radius (placed
//     105 px off the gate point: inside 120, outside the server's 90 px
//     GATE_R so the gate does not pass)
//   - reappears after passing through the gate (teleport onto the gate
//     point -> server passes it -> arrow points at the next gate, ~1400 px)
//   - lineInView (the "gate line already on-screen" hide rule) checked
//     white-box: the 100 px gate lines can never be both fully on-screen and
//     >120 px from the car on corner gates, so the geometric case is only
//     reachable with a synthetic camera
//
// Not covered: split-screen (seat 2 is keyboard-driven; the per-seat loop in
// updateRaceFx treats both seats identically) and the drive-through variant
// (the teleports exercise the same code paths).
//
// Geometry: gates live on the ring road; the host car is teleported, never
// driven, so AI traffic cannot interfere beyond a few px of shove (assertion
// tolerances cover it).
const { test, expect } = require('@playwright/test');
const { startDedicatedServer, stopDedicatedServer } = require('./dedicated-server');

test.setTimeout(180_000);

const DEDICATED_PORT = 8234;
let dedicated = null;

test.beforeAll(async () => {
  dedicated = await startDedicatedServer(DEDICATED_PORT);
});

test.afterAll(async () => {
  stopDedicatedServer(dedicated);
  dedicated = null;
});

async function joinGame(page, name) {
  await page.goto(dedicated.base + '/');
  await page.fill('#nameInput', name);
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

async function placeCar(page, x, y) {
  await page.evaluate(({ x, y }) => {
    const l = window.dustValley.scene.scenes[0].locals[0];
    const p = l.player;
    p.container.x = x;
    p.container.y = y;
    p.heading = Math.PI / 2;
    p.vx = 0;
    p.vy = 0;
  }, { x, y });
}

// The pointer state the probe asserts on: seat 0's arrow + readout, the
// seat's car position, and the server row's gate index.
async function pointerState(page) {
  return page.evaluate(() => {
    const s = window.dustValley.scene.scenes[0];
    const l = s.locals[0];
    const row = s.remotes.row(l.net.playerId);
    const ptr = s.cpPointers[0];
    const c = l.player.container;
    const gi = row ? row.gate | 0 : -1;
    const ln = gi >= 0 && gi < GATE_LINES.length ? GATE_LINES[gi] : null;
    const gx = ln ? (ln.x1 + ln.x2) / 2 : (gi >= 0 && RACE_GATES[gi] ? RACE_GATES[gi].x : NaN);
    const gy = ln ? (ln.y1 + ln.y2) / 2 : (gi >= 0 && RACE_GATES[gi] ? RACE_GATES[gi].y : NaN);
    return {
      gate: gi,
      carX: c.x, carY: c.y,
      visible: ptr.img.visible,
      textVisible: ptr.txt.visible,
      rotation: ptr.img.rotation,
      text: ptr.txt.text,
      arrowX: ptr.img.x, arrowY: ptr.img.y,
      gateX: gx, gateY: gy,
    };
  });
}

function angleDiff(a, b) {
  let d = a - b;
  while (d > Math.PI) d -= 2 * Math.PI;
  while (d < -Math.PI) d += 2 * Math.PI;
  return Math.abs(d);
}

test('checkpoint pointer: arrow tracks the next gate, hides near it, returns after passing', async ({ page, context }) => {
  const rival = await context.newPage();
  const errors = [];
  for (const [tag, p] of [['host', page], ['rival', rival]]) {
    p.on('pageerror', (e) => errors.push(`${tag} pageerror: ${e.message}`));
    p.on('console', (m) => {
      if (m.type() === 'error' && !m.text().includes('favicon')) errors.push(`${tag} console: ${m.text()}`);
    });
  }

  // ---- join both tabs (staggered: two handshakes at once flake) ----
  await joinGame(page, 'PtrHost');
  await joinGame(rival, 'PtrRival');
  for (const p of [page, rival]) {
    await p.waitForFunction(
      () => window.dustValley.scene.scenes[0].remotes.playerCount === 1,
      null, { timeout: 60000 },
    );
  }

  // ---- start RACE through the fountain menu (default sel 0 = race) ----
  // The server gates mode requests on being parked at the plaza: teleport
  // first and let the position sync land before pressing E.
  await placeCar(page, 1600, 1200);
  await placeCar(rival, 1620, 1220);
  await page.waitForTimeout(300);
  await page.waitForFunction(
    () => window.dustValley.scene.scenes[0].locals[0].fmOpen,
    null, { timeout: 5000 },
  );
  await page.evaluate(() => {
    DustKeys.setVirtual(0, 'interact', true);
    DustKeys.setVirtual(0, 'interact', false);
  });
  // stage (cars drive to grid slots) + 3-step countdown; generous timeout
  await page.waitForFunction(
    () => {
      const s = window.dustValley.scene.scenes[0];
      return !!(s.modeInfo && s.modeInfo.kind === 'race' && s.modeInfo.phase === 'racing');
    },
    null, { timeout: 40000 },
  );
  await rival.waitForFunction(
    () => {
      const s = window.dustValley.scene.scenes[0];
      return !!(s.modeInfo && s.modeInfo.kind === 'race' && s.modeInfo.phase === 'racing');
    },
    null, { timeout: 40000 },
  );

  // ---- phase 1: arrow visible, points at gate 1, distance readout ----
  // Settle first: the staging magnet-glide docks the car positionally but
  // approach velocity can carry it a few px after GO (it creeps until the
  // handbrake/friction eat the residual), and the arrow is redrawn from the
  // car position every frame — a creeping car desyncs the ±1 px float check
  // from the read. Wait until the car has held still for ~250 ms.
  await page.waitForFunction(() => {
    const c = window.dustValley.scene.scenes[0].locals[0].player.container;
    const s = (window.__carSettle || (window.__carSettle = { samples: [] }));
    s.samples.push({ x: c.x, y: c.y, t: performance.now() });
    if (s.samples.length > 6) s.samples.shift();
    if (s.samples.length < 3) return false;
    const a = s.samples[0];
    const b = s.samples[s.samples.length - 1];
    return Math.hypot(b.x - a.x, b.y - a.y) < 0.05 && b.t - a.t >= 200;
  }, null, { polling: 50, timeout: 10000 });

  let st = await pointerState(page);
  expect(st.gate, 'grid presets gate 1').toBe(1);
  expect(st.visible, 'arrow visible at race start').toBe(true);
  expect(st.textVisible).toBe(true);
  const wantAng1 = Math.atan2(st.gateY - st.carY, st.gateX - st.carX);
  expect(angleDiff(st.rotation, wantAng1), 'rotation tracks the gate bearing').toBeLessThan(0.05);
  const wantDist1 = Math.hypot(st.gateX - st.carX, st.gateY - st.carY);
  expect(Math.abs(Number(st.text) - Math.round(wantDist1)), 'distance readout matches').toBeLessThanOrEqual(2);
  // the arrow floats ~70 px around the car, on the gate side
  const offX = st.arrowX - st.carX;
  const offY = st.arrowY - st.carY;
  expect(Math.abs(Math.hypot(offX, offY) - 70)).toBeLessThan(1);
  expect((offX * (st.gateX - st.carX) + offY * (st.gateY - st.carY)) / wantDist1)
    .toBeGreaterThan(69);

  // ---- phase 2: hidden within the ~120 px near-gate radius ----
  // 105 px off the gate point: inside the pointer's 120 px hide radius,
  // outside the server's 90 px GATE_R so the gate does not pass. Due NORTH
  // of the corner gate — due east would sit between the gate and the wall,
  // and the server's world clamp (x <= 3036) drags any +x placement to 86 px
  // from the gate, inside GATE_R. (2950, 295) is 55 px clear of the ring
  // band's north edge, so no AI traffic shoves it either.
  await placeCar(page, 2950, 295);
  await page.waitForTimeout(400);
  st = await pointerState(page);
  expect(st.gate, 'no false gate pass at 105 px').toBe(1);
  expect(st.visible, 'arrow hidden near the gate').toBe(false);
  expect(st.textVisible).toBe(false);

  // ---- phase 3: passes through -> arrow returns, points at gate 2 ----
  // 80 px off the gate point (inside the server's 90 px GATE_R) but still
  // off the ring road, clear of AI traffic shoves
  await placeCar(page, 3030, 400);
  await page.waitForFunction(
    () => {
      const s = window.dustValley.scene.scenes[0];
      const row = s.remotes.row(s.locals[0].net.playerId);
      return !!(row && (row.gate | 0) === 2);
    },
    null, { timeout: 10000 },
  );
  await page.waitForTimeout(300);
  st = await pointerState(page);
  expect(st.gate).toBe(2);
  expect(st.visible, 'arrow returns after passing').toBe(true);
  expect(st.textVisible).toBe(true);
  // gate 2 is the bottom-right corner: the car sits just above it, so the
  // bearing is ~south and the distance ~1400 px
  const wantAng3 = Math.atan2(st.gateY - st.carY, st.gateX - st.carX);
  expect(angleDiff(st.rotation, wantAng3), 'rotation tracks gate 2').toBeLessThan(0.05);
  expect(Math.abs(st.gateY - st.carY - 1400), 'gate 2 is ~1400 px below').toBeLessThan(3);
  const wantDist3 = Math.hypot(st.gateX - st.carX, st.gateY - st.carY);
  expect(Math.abs(Number(st.text) - Math.round(wantDist3)), 'distance readout matches').toBeLessThanOrEqual(2);

  // ---- phase 4 (white-box): lineInView hides arrows when the gate line is
  // fully on-screen — the synthetic camera stands in for the real one, whose
  // view can never satisfy both conditions on the short corner lines
  const invariants = await page.evaluate(() => {
    const s = window.dustValley.scene.scenes[0];
    return {
      g0In: s.lineInView(
        { worldView: { x: 1300, y: 300, right: 1620, bottom: 500 } },
        GATE_LINES[0]),            // (1400,350)-(1400,450): inside
      g1Out: s.lineInView(
        { worldView: { x: 1300, y: 300, right: 1620, bottom: 500 } },
        GATE_LINES[1]),            // x ~3000: far outside
      g0Margin: s.lineInView(
        { worldView: { x: 1405, y: 300, right: 1620, bottom: 500 } },
        GATE_LINES[0]),            // endpoint 5 px left of the view: within
                                    // the 8 px stroke margin -> still "in"
      g0Out: s.lineInView(
        { worldView: { x: 1420, y: 300, right: 1620, bottom: 500 } },
        GATE_LINES[0]),            // endpoint 20 px left: beyond the margin
    };
  });
  expect(invariants.g0In, 'line fully in view').toBe(true);
  expect(invariants.g1Out, 'line out of view').toBe(false);
  expect(invariants.g0Margin, 'endpoint within the stroke margin counts as in').toBe(true);
  expect(invariants.g0Out, 'endpoint beyond the margin counts as out').toBe(false);

  expect(errors, 'no page errors').toEqual([]);
});
