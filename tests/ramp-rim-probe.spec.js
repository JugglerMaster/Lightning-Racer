// tests/ramp-rim-probe.spec.js — ping-fc8c66: the §34 turnout's mouth breaks
// the ring's inner rim line. One tab against its own server.py instance (like
// the other dedicated-port probes — see dedicated-server.js).
//
// The bug (user-reported marshal ping): the ring's continuous white inner rim
// line at x=2900 (the right band's inner edge) ran across the mouth where the
// §34 ramp strip emerges from under the band, instead of breaking at it.
//
// What this probe proves, against the geometry the page actually paints:
//   - scene.roadLines (the handle main.js keeps on the painted guide lines)
//     splits the right rim at the strip's mouth: two segs [iy0, c1] + [c2, iy1]
//     and a single mouth span ≈ [1229.3, 1370.7] (the strip's long edges
//     crossing x=2900 at y = 1229.29 / 1370.71)
//   - contrast: the same compute WITHOUT the ramp boxes leaves the right rim
//     one unbroken seg [iy0, iy1] and no mouth — the cut is what opens the
//     mouth, and main.js really passes the boxes (a paint-wiring regression
//     would repaint the line across the mouth)
//   - the gate lines don't move: the shipped GATE_LINES deep-equals the snap
//     WITH the boxes, and with-vs-without boxes is identical — the §34 mouth
//     sits between gates far enough that no line endpoint touches the cut
//   - a screenshot of the mouth lands in a temp dir for eyeballing
//
// §50 note: pure geometry — no physics, no second tab. The rim is derived
// client-side from the same globals (RAMPS, ROAD, roadBands) the server mirror
// diffs against in tools/check-parity.mjs; the probe pins the painted result.
//
// Port 8272 (dedicated; 8238 is the ramp-jump probe's).
const { test, expect } = require('@playwright/test');
const { startDedicatedServer, stopDedicatedServer } = require('./dedicated-server');
const fs = require('fs');
const os = require('os');
const path = require('path');

const DEDICATED_PORT = 8272;
const ADMIN_PASSWORD = 'ramp-rim-probe';
const SHOT_DIR = path.join(os.tmpdir(), 'opencode', 'ramp-rim-mouth');

// join (<= 40 s) + waitPlaying (<= 60 s) + the geometry reads below
test.setTimeout(120_000);

let dedicated;

test.beforeAll(async () => {
  dedicated = await startDedicatedServer(DEDICATED_PORT, {
    ADMIN_PASSWORD,
  });
});

test.afterAll(async () => {
  stopDedicatedServer(dedicated);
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

async function waitPlaying(page) {
  try {
    await page.waitForFunction(
      () => {
        const g = window.dustValley;
        const s = g && g.scene && g.scene.scenes[0];
        return !!(s && s.state && s.state.mode === 'playing');
      },
      null, { timeout: 60000 },
    );
  } catch (e) {
    const diag = await page.evaluate(() => {
      const g = window.dustValley;
      const s = g && g.scene && g.scene.scenes[0];
      const l = s && s.locals && s.locals[0];
      return {
        mode: s && s.state && s.state.mode,
        joined: !!(l && l.net && l.net.joined),
        wsOpen: !!(l && l.net && l.net.ws && l.net.ws.readyState === 1),
        reconnecting: !!(l && l.net && l.net._reconnectTimer),
      };
    }).catch(() => ({ diag: 'evaluate failed' }));
    throw new Error(`waitPlaying timed out: ${JSON.stringify(diag)}`);
  }
}

// The admin channel on a joined tab (same wire path as the bestlap /
// checkpoint / ramp-jump probes): log in once, then teleport this seat's own
// car for the screenshot framing.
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

// Teleport this tab's own seat to (x, y) through the marshal channel — heading
// orients the car, speed is optional.
async function adminTeleport(page, x, y, heading, speed) {
  const id = await page.evaluate(
    () => window.dustValley.scene.scenes[0].locals[0].net.playerId,
  );
  await page.evaluate(({ id, x, y, heading, speed }) => {
    window.__cmdMark = (window.__acks || []).length;
    const cmd = { t: 'admin', cmd: 'teleport', target: id, x, y };
    if (heading !== null && heading !== undefined) cmd.heading = heading;
    if (speed) cmd.speed = speed;
    window.DustNet.sendRaw(cmd);
  }, { id, x, y, heading, speed });
  await page.waitForFunction(
    () => (window.__acks || []).slice(window.__cmdMark).some(
      (a) => a.t === 'admin_error' || (a.t === 'admin_ack' && a.action === 'teleport'),
    ),
    null, { timeout: 8000 },
  );
  const reply = await page.evaluate(
    () => (window.__acks || []).slice(window.__cmdMark).find(
      (a) => a.t === 'admin_error' || (a.t === 'admin_ack' && a.action === 'teleport'),
    ),
  );
  if (reply.t === 'admin_error') throw new Error('teleport rejected: ' + reply.message);
}

test('ramp rim probe: the §34 turnout mouth breaks the painted inner rim line', async ({ page }) => {
  const errors = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() === 'error' && !m.text().includes('favicon')) errors.push(`console: ${m.text()}`);
  });

  await joinGame(page, 'RimProbe');
  await waitPlaying(page);

  // ---- the course facts the mouth is defined by ----
  const course = await page.evaluate(() => ({
    ramps: RAMPS.map((r) => ({ x: r.x, y: r.y, angle: r.angle || 0 })),
    boxes: rampStripBoxes(RAMPS),
    gates: RACE_GATES.length,
    gateLines: GATE_LINES.length,
  }));
  expect(course.ramps.length, 'one launch pad on the map').toBe(1);
  expect(course.ramps[0]).toEqual({ x: 2858, y: 1342, angle: Math.PI * 0.75 });
  // The visible strip (js/textures.js drawRampPad: the baked 196x112 strip
  // runs stubL 6 .. padR 190 along the angle axis and padT 6 .. padB 106
  // across it) -> oriented box hl 92, hw 50, centred 32 px back from the pad
  // entity along the axis (the texture's anchor is the pad body's centre)
  expect(course.boxes.length).toBe(1);
  expect(course.boxes[0].hl).toBe(92);
  expect(course.boxes[0].hw).toBe(50);
  expect(course.boxes[0].x).toBeCloseTo(2880.63, 1);
  expect(course.boxes[0].y).toBeCloseTo(1319.37, 1);
  expect(course.gates).toBe(7);
  expect(course.gateLines, 'every gate has a snapped line').toBe(7);

  // ---- the PAINTED rim breaks at the mouth ----
  // scene.roadLines is the geometry main.js computed and painted — a
  // regression that drops the ramp boxes from the paint opts repaints the
  // line across the mouth, and this is where it shows
  const painted = await page.evaluate(() => {
    const rl = window.dustValley.scene.scenes[0].roadLines;
    const ix1 = ROAD.right.x;
    const right = rl.rim
      .filter((e) => e.kind === 'seg' && Math.abs(e.a[0] - ix1) < 1e-6)
      .map((e) => [Math.min(e.a[1], e.b[1]), Math.max(e.a[1], e.b[1])])
      .sort((p, q) => p[0] - q[0]);
    return { right, mouths: rl.mouths.right || [] };
  });
  expect(painted.right.length, 'the mouth splits the right rim in two').toBe(2);
  // The strip's long edges cross x=2900 at y = 1229.29 / 1370.71 (box centre
  // (2880.63, 1319.37), angle 3π/4, hl 92, hw 50) — the documented mouth span
  const [seg0, seg1] = painted.right;
  expect(seg0[0]).toBeLessThan(seg0[1]);
  expect(seg0[1]).toBeCloseTo(1229.3, 1);
  expect(seg1[0]).toBeCloseTo(1370.7, 1);
  expect(seg1[0]).toBeGreaterThan(seg0[1]);
  expect(painted.mouths.length, 'one mouth on the right rim').toBe(1);
  expect(painted.mouths[0][0]).toBeCloseTo(seg0[1], 6);
  expect(painted.mouths[0][1]).toBeCloseTo(seg1[0], 6);

  // ---- contrast: without the boxes the right rim is one unbroken seg, with
  // the SAME outer endpoints — the corner fillets set those, and the cut is
  // interior, so nothing about the side's extent may move ----
  const plain = await page.evaluate(() => {
    const rl = RoadLines.compute(roadBands(), {});
    const ix1 = ROAD.right.x;
    const right = rl.rim
      .filter((e) => e.kind === 'seg' && Math.abs(e.a[0] - ix1) < 1e-6)
      .map((e) => [Math.min(e.a[1], e.b[1]), Math.max(e.a[1], e.b[1])])
      .sort((p, q) => p[0] - q[0]);
    return { right, mouths: rl.mouths.right || [] };
  });
  expect(plain.right.length, 'no boxes: one unbroken right rim seg').toBe(1);
  expect(plain.right[0][0]).toBeCloseTo(seg0[0], 6);
  expect(plain.right[0][1]).toBeCloseTo(seg1[1], 6);
  expect(plain.mouths.length, 'no boxes: no mouth').toBe(0);

  // ---- gate lines: the shipped GATE_LINES thread the ramp boxes, and the
  // boxes move nothing (the §34 mouth sits between gates) ----
  const gateCheck = await page.evaluate(() => {
    const boxes = rampStripBoxes(RAMPS);
    const withR = GateSnap.all(RACE_GATES, ROAD, DRIVEWAYS, FOUNTAIN_ROAD, boxes);
    const plain = GateSnap.all(RACE_GATES, ROAD, DRIVEWAYS, FOUNTAIN_ROAD);
    const same = (a, b) => a.length === b.length && a.every((l, i) => {
      const r = b[i];
      return Math.abs(l.x1 - r.x1) < 1e-9 && Math.abs(l.y1 - r.y1) < 1e-9
        && Math.abs(l.x2 - r.x2) < 1e-9 && Math.abs(l.y2 - r.y2) < 1e-9
        && Math.abs(l.nx - r.nx) < 1e-9 && Math.abs(l.ny - r.ny) < 1e-9;
    });
    return { shipped: same(GATE_LINES, withR), movedByCut: !same(plain, withR) };
  });
  expect(gateCheck.shipped, 'the shipped GATE_LINES thread the ramp boxes').toBe(true);
  expect(gateCheck.movedByCut, 'no gate line touches the §34 mouth').toBe(false);

  // ---- eyeball: the mouth itself (right straight, strip emerging south of
  // the car — the broken white line must NOT run across it) ----
  await adminLogin(page);
  await adminTeleport(page, 2930, 1290, Math.PI);
  await page.waitForTimeout(800); // camera settle
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  await page.locator('canvas').screenshot({
    path: path.join(SHOT_DIR, 'ramp-rim-mouth.png'),
  });

  expect(errors).toEqual([]);
});