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
//     to its next gate's POINT, distance readout matches
//   - hidden when the car is within the ~120 px near-gate radius (placed
//     105 px off the gate point: inside 120, and the teleport segment from
//     the grid ends behind the snapped line, so no pass is credited)
//   - reappears after passing through the gate (teleport across the line ->
//     server credits the crossing -> arrow points at the next gate)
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
// tolerances cover it). The teleports go through the admin channel (§50's
// hard flip: the sim owns the cars' positions, so a client-side container
// move is invisible to the server — the fountain-proximity and gate-crossing
// checks would never see it); the dedicated instance carries ADMIN_PASSWORD
// for that login.
const { test, expect } = require('@playwright/test');
const { startDedicatedServer, stopDedicatedServer } = require('./dedicated-server');

test.setTimeout(180_000);

const DEDICATED_PORT = 8234;
const ADMIN_PASSWORD = 'checkpoint-pointer';
let dedicated = null;

test.beforeAll(async () => {
  dedicated = await startDedicatedServer(DEDICATED_PORT, {
    ADMIN_PASSWORD: ADMIN_PASSWORD,
  });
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

// The admin channel on a joined tab (same wire path as the fountain probe):
// log in once, then teleport this seat's own car. Server-authoritative since
// §50: the sim warps + zeroes momentum and the target client snaps from the
// next snapshot.
async function adminLogin(page) {
  await page.evaluate((pw) => {
    window.__acks = [];
    window.DustNet.on('admin-message', (m) => window.__acks.push(m));
    window.DustNet.sendRaw({ t: 'admin_login', password: pw });
  }, ADMIN_PASSWORD);
  await page.waitForFunction(
    () => window.__acks.some((a) => a.t === 'admin_ack' && a.action === 'login'),
    null, { timeout: 8000 },
  );
}

async function adminTeleport(page, x, y) {
  const id = await page.evaluate(
    () => window.dustValley.scene.scenes[0].locals[0].net.playerId,
  );
  await page.evaluate(({ id, x, y }) => {
    window.DustNet.sendRaw({ t: 'admin', cmd: 'teleport', target: id, x, y });
  }, { id, x, y });
}

// §60: one E press on a tab — the interact hold's rising edge is the race
// entry request, the release resets the latch (the §60 handleInteractions
// branch). Used to enroll seats into the empty staged grid.
async function pressE(page) {
  await page.evaluate(() => {
    window.DustKeys.setVirtual(0, 'interact', true);
  });
  await page.waitForTimeout(150);
  await page.evaluate(() => {
    window.DustKeys.setVirtual(0, 'interact', false);
  });
}

// The pointer state the probe asserts on: seat 0's arrow + readout, the
// seat's car position, and the server row's gate index. The pointer target
// is the GATE POINT (RACE_GATES[gi]), mirroring main.js updateRaceFx — not
// the snapped line's midpoint (a corner line's centre sits ~21 px off the
// point, which the phase-3 distance assertion pins).
async function pointerState(page) {
  return page.evaluate(() => {
    const s = window.dustValley.scene.scenes[0];
    const l = s.locals[0];
    const row = s.remotes.row(l.net.playerId);
    const ptr = s.cpPointers[0];
    const c = l.player.container;
    const gi = row ? row.gate | 0 : -1;
    const g = gi >= 0 && gi < RACE_GATES.length ? RACE_GATES[gi] : null;
    const gx = g ? g.x : NaN;
    const gy = g ? g.y : NaN;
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
  await adminLogin(page);
  await adminLogin(rival);
  for (const p of [page, rival]) {
    await p.waitForFunction(
      () => window.dustValley.scene.scenes[0].remotes.playerCount === 1,
      null, { timeout: 60000 },
    );
  }

  // ---- start RACE through the fountain menu (key 1 = race) ----
  // The server gates mode requests on being parked at the plaza: admin-
  // teleport both cars there and let the menu open server-side (§17: the
  // menu must be open before the press — a press that arrives early is
  // drained as stale — and the number key is the activation itself).
  await adminTeleport(page, 1600, 1200);
  await adminTeleport(rival, 1620, 1220);
  await page.waitForTimeout(300);
  await page.waitForFunction(
    () => window.dustValley.scene.scenes[0].locals[0].fmOpen,
    null, { timeout: 5000 },
  );
  await page.evaluate(() => {
    DustKeys.setVirtual(0, 'car1', true);
    DustKeys.setVirtual(0, 'car1', false);
  });
  // §60: the race stages an EMPTY grid — every seat that should race presses
  // E during the stage window to enroll (the real-player path; pre-§60
  // conscription enrolled them automatically). The enrollment answers re-
  // broadcast the slot list, which arms each seat's convoy; the cars drive to
  // their grid slots and the stage advances on arrival (or its 20 s deadline).
  await page.waitForFunction(
    () => {
      const s = window.dustValley.scene.scenes[0];
      return !!(s.modeInfo && s.modeInfo.phase === 'stage');
    },
    null, { timeout: 10000 },
  );
  await pressE(page);
  await pressE(rival);
  // stage (cars drive to grid slots) + 3-step countdown; generous timeout
  await page.waitForFunction(
    () => {
      const s = window.dustValley.scene.scenes[0];
      return !!(s.modeInfo && s.modeInfo.kind === 'race' && s.modeInfo.phase === 'racing');
    },
    null, { timeout: 40000 },
  );
  // tRace: this tab's GO observation — the server broadcasts "go" and flips
  // phase in the same instant it presets last_gate_at, so this is the closest
  // client-side proxy for the server's GO clock (phase-3's gap wait needs it)
  const tRace = Date.now();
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
  // 105 px off the gate point: inside the pointer's 120 px hide radius. The
  // server no longer passes gates on proximity — a pass credits only when
  // the relayed segment crosses the snapped line (js/gate-snap.js) within
  // its span. (2950, 295) sits 74 px BEHIND the diagonal G1 line (x + y =
  // 3350 there; the point sums to 3245) and 55 px clear of the ring band's
  // north edge, so the grid -> here teleport never reaches the line and no
  // AI traffic shoves it either.
  await adminTeleport(page, 2950, 295);
  await page.waitForTimeout(400);
  st = await pointerState(page);
  expect(st.gate, 'no false gate pass at 105 px').toBe(1);
  expect(st.visible, 'arrow hidden near the gate').toBe(false);
  expect(st.textVisible).toBe(false);

  // ---- phase 3: passes through -> arrow returns, points at gate 2 ----
  // Teleport across the line: (2850, 650) is 106 px AHEAD of G1's snapped
  // line (x + y = 3500 vs 3350), on the plaza sand inside the loop's hole —
  // 100 px clear of the AI patrol path (x = 2950) — so the relayed segment
  // (2950, 295) -> (2850, 650) crosses G1 at ~73% of its span and the
  // server credits the pass.
  //
  // But the server's GATE_MIN_GAP (1.2 s, server.py _tick_race) also gates
  // the FIRST pass: GO presets every racer's last_gate_at, and a crossing
  // relayed inside the gap is skipped. A teleport leaves the car standing
  // still afterwards, so the skipped segment is the only crossing it ever
  // makes — the wait would then time out with no credit ever coming (measured:
  // teleport at GO+1.0 s never credits, at GO+4.3 s credits in 44 ms). The
  // settle + phase-2 overhead lands the teleport ~1.0 s after GO — right on
  // the boundary, which is why this probe flipped from passing to failing
  // once the Canvas2D speedup shrank the overhead. Wait the gap out first.
  const gapLeft = 1600 - (Date.now() - tRace);
  if (gapLeft > 0) await page.waitForTimeout(gapLeft);
  await adminTeleport(page, 2850, 650);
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
  // gate 2 is the node-MR checkpoint on the right road (2950, 1100): the car
  // sits ~450 px above it, so the bearing is ~south. The target is the gate
  // POINT, not the snapped line's midpoint — main.js updateRaceFx aims at
  // RACE_GATES[gi], which the +-3 px window pins
  const wantAng3 = Math.atan2(st.gateY - st.carY, st.gateX - st.carX);
  expect(angleDiff(st.rotation, wantAng3), 'rotation tracks gate 2').toBeLessThan(0.05);
  expect(Math.abs(st.gateY - st.carY - 450), 'gate 2 is ~450 px below').toBeLessThan(3);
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
        GATE_LINES[0]),            // (1400,351.5)-(1400,450): inside
      g1Out: s.lineInView(
        { worldView: { x: 1300, y: 300, right: 1620, bottom: 500 } },
        GATE_LINES[1]),            // x ~2900: far outside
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
