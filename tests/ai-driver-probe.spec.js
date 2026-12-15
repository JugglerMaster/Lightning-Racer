// tests/ai-driver-probe.spec.js — §32 AI driver (DustAutopilot) probe, two
// live tabs against a dedicated server.py (see playwright.config.js /
// tests/dedicated-server.js).
//
// Covers the two §32 behaviour fixes:
//   1. off-road recovery — a car knocked onto the sand aims at the NEAREST
//      paved point instead of its next ring node, so it returns to asphalt
//      instead of ploughing dirt. Solo tab, no race needed (patrol runs in
//      any playing phase). The car is placed 100 px west of the left band
//      with an eastward kick (no stuck-recovery nudge to muddy the path):
//      the old node-aiming behaviour steered it north-east toward the node
//      ahead (TL, ~700 px away), the fix heads due east at (300, 1000).
//      The corridor assertion (y stays ~1000 until the wheels touch asphalt)
//      is the discriminator.
//   2. gantry-post funnel — while a race is up the autopilot scans the
//      checkpoint posts (js/autopilot.js aiAvoid, gated on gateGantry.visible
//      like the real collider in js/cars.js) and steers/brakes around them
//      instead of clipping them. Two tabs for the race (server needs >=2),
//      host seat 0 switched to kid mode; the car is placed on the right
//      straight 120 px north of gate G2 with the west post just off its path.
//      A white-box pair of DustAutopilot.update calls (gantry visible vs
//      hidden) proves the posts enter the avoidance scan; the live leg proves
//      the car crosses the gate line INSIDE the opening with no damage.
//
// Geometry: gates live on the ring road (js/world.js); cars are teleported,
// never driven, so nothing interferes beyond a few px of shove. Server AI
// traffic on the right straight (boulder) starts ~280 px BEHIND the host's
// setup; the leg crosses G2 in well under a second at 150 px/s, so it never
// catches up during the sample window. The rival is parked on the bottom
// road, far from the leg.
const { test, expect } = require('@playwright/test');
const { startDedicatedServer, stopDedicatedServer } = require('./dedicated-server');

test.setTimeout(180_000);

const DEDICATED_PORT = 8250;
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

// Teleport seat 0's car: position, heading, and an initial velocity kick so
// the stuck-recovery (speed < 20 for 0.8 s) never fires on a standing start.
async function placeCar(page, x, y, heading, speed = 0) {
  await page.evaluate(({ x, y, heading, speed }) => {
    const l = window.dustValley.scene.scenes[0].locals[0];
    const p = l.player;
    p.container.x = x;
    p.container.y = y;
    p.heading = heading;
    p.vx = Math.sin(heading) * speed;
    p.vy = -Math.cos(heading) * speed;
    l.ai = null; // fresh autopilot state from the new position
  }, { x, y, heading, speed });
}

// Seat 0's car state + terrain under it + this seat's damage.
async function carState(page) {
  return page.evaluate(() => {
    const s = window.dustValley.scene.scenes[0];
    const l = s.locals[0];
    const c = l.player.container;
    return {
      x: c.x, y: c.y,
      damage: l.roster[l.current].damage,
      terrain: terrainAt(c.x, c.y),
      kid: window.DustAutopilot.enabled(0),
    };
  });
}

test('off-road recovery: a car knocked onto sand heads for the nearest asphalt', async ({ page }) => {
  const errors = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() === 'error' && !m.text().includes('favicon')) errors.push(`console: ${m.text()}`);
  });

  await joinGame(page, 'AiHost');
  await page.evaluate(() => window.DustHandling.setMode(0, 'kid'));
  const st0 = await carState(page);
  expect(st0.kid, 'seat 0 runs the autopilot').toBe(true);

  // 100 px west of the left band (x 300..400), midway between the ML and TL
  // nodes — sand, and the node ahead (TL, ~700 px north-east) is NOT where a
  // recovery should point. Eastward kick keeps the stuck-recovery nudge out
  // of the path.
  expect(await page.evaluate(() => terrainAt(200, 1000)), 'setup: sand').toBe('sand');
  const dmg0 = st0.damage;
  await placeCar(page, 200, 1000, Math.PI / 2, 150);

  // Sample the path until the wheels touch asphalt: 10 s bound (the nearest
  // asphalt is 100 px away; the old node-aim left the road-bound corridor
  // heading north-east instead).
  const samples = [];
  const t0 = Date.now();
  let onRoad = false;
  while (Date.now() - t0 < 10_000) {
    const st = await carState(page);
    samples.push(st);
    if (st.terrain === 'road') { onRoad = true; break; }
    await page.waitForTimeout(70);
  }
  expect(onRoad, 'recovers onto the road within 10 s').toBe(true);

  // The fix aims at the NEAREST paved point: until the car is at the band
  // edge (x >= 295) it must hold the y ~ 1000 corridor. The old behaviour
  // (aim at TL, north-east) bent the path north out of this band fast.
  for (const s of samples) {
    if (s.x < 295) {
      expect(s.y, `path holds the corridor (x=${s.x.toFixed(0)})`).toBeGreaterThan(940);
      expect(s.y).toBeLessThan(1060);
    }
  }
  expect(samples.length, 'recovery is quick, not a long detour').toBeLessThanOrEqual(60);

  const stEnd = await carState(page);
  expect(stEnd.damage - dmg0, 'no crash damage on the way back').toBeLessThan(0.02);
  expect(errors, 'no page errors').toEqual([]);
});

test('gantry posts: the AI steers around them and passes inside the gate', async ({ page, context }) => {
  const rival = await context.newPage();
  const errors = [];
  for (const [tag, p] of [['host', page], ['rival', rival]]) {
    p.on('pageerror', (e) => errors.push(`${tag} pageerror: ${e.message}`));
    p.on('console', (m) => {
      if (m.type() === 'error' && !m.text().includes('favicon')) errors.push(`${tag} console: ${m.text()}`);
    });
  }

  // ---- join both tabs (staggered: two handshakes at once flake) ----
  await joinGame(page, 'AiPtrHost');
  await joinGame(rival, 'AiPtrRival');
  for (const p of [page, rival]) {
    await p.waitForFunction(
      () => window.dustValley.scene.scenes[0].remotes.playerCount === 1,
      null, { timeout: 60000 },
    );
  }

  // ---- start RACE through the fountain menu (key 1 = race) ----
  await placeCar(page, 1600, 1200, Math.PI / 2);
  await placeCar(rival, 1620, 1220, Math.PI / 2);
  await page.waitForTimeout(300);
  await page.waitForFunction(
    () => window.dustValley.scene.scenes[0].locals[0].fmOpen,
    null, { timeout: 5000 },
  );
  await page.evaluate(() => {
    DustKeys.setVirtual(0, 'car1', true);
    DustKeys.setVirtual(0, 'car1', false);
  });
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

  // host seat 0 on full autopilot; the gantry is up now (race phase)
  await page.evaluate(() => window.DustHandling.setMode(0, 'kid'));

  // park the rival far away (bottom road, west half) so it can never bump
  // the host leg on the right straight
  await placeCar(rival, 600, 1800, 0);

  // ---- white-box: the posts enter the avoidance scan while the race is up ----
  // Two synthetic seats at the same spot, one frame each: gantry visible vs
  // hidden. Only the post loop is gated on visibility, so the steer/throttle
  // delta isolates it. The car sits on the right straight (x 2900..3000) 120
  // px north of gate G2 (2950, 1100) at 220 px/s with the west post (~2907,
  // 1102) just off its heading. Facing south, west is the car's RIGHT: the
  // post sits at side > 0, so the avoidance pushes the steer negative (left,
  // east — away from the post) and arms the brake. The 220 px/s is deliberate:
  // the base node-aim (MR, south-south-east, 17.6° off axis) corners the target
  // down to ~194 px/s, and at 250 px/s that base brake would already pin the
  // throttle at -0.5 — the post brake floor (-0.3) could not deepen it. At 220
  // the base throttle is 0 (220 <= 194 * 1.25), so the post brake is a clean
  // delta: closing 220 puts the post inside the 40 + v*0.45 = 139 px stop
  // distance, ~120 px ahead. The base aim already leans slightly left; the
  // post push must deepen it by a clear margin.
  const wb = await page.evaluate(() => {
    const s = window.dustValley.scene.scenes[0];
    const mk = () => ({
      seat: 0, current: 0, ai: null, aiCmd: null,
      roster: [{ key: 'car_comet', maxSpeed: 300, damage: 0, fuel: 1 }],
      player: {
        container: { x: 2912, y: 980 },
        heading: Math.PI, // south, down the right straight
        vx: 0, vy: 220, speed: 220,
      },
    });
    const a = mk();
    window.DustAutopilot.update(s, a, 0.016);
    const cmdPosts = { ...a.aiCmd };
    const was = s.gateGantry.visible;
    s.gateGantry.setVisible(false);
    const b = mk();
    window.DustAutopilot.update(s, b, 0.016);
    const cmdNoPosts = { ...b.aiCmd };
    s.gateGantry.setVisible(was);
    return { cmdPosts, cmdNoPosts };
  });
  expect(wb.cmdPosts.steer, 'posts tip the steering away from them')
    .toBeLessThan(wb.cmdNoPosts.steer - 0.15);
  expect(wb.cmdPosts.throttle, 'posts close ahead arm the brake')
    .toBeLessThan(wb.cmdNoPosts.throttle);

  // ---- live leg: funnel around the posts, cross G2 inside the opening ----
  const st0 = await carState(page);
  expect(st0.kid).toBe(true);
  expect(await page.evaluate(() => terrainAt(2912, 980)), 'setup: on the road')
    .toBe('road');
  await placeCar(page, 2912, 980, Math.PI, 150);

  // Sample until the car crosses G2's snapped line (forward normal side > 2)
  // or 15 s; record the closest approach to any post along the way.
  let crossed = null;
  let minPost = Infinity;
  const t1 = Date.now();
  while (Date.now() - t1 < 15_000) {
    const s = await page.evaluate(() => {
      const sc = window.dustValley.scene.scenes[0];
      const l = sc.locals[0];
      const c = l.player.container;
      const ln = GATE_LINES[2]; // G2 (2950, 1100): the right straight
      const side = (c.x - ln.x1) * ln.nx + (c.y - ln.y1) * ln.ny;
      const ex = ln.x2 - ln.x1, ey = ln.y2 - ln.y1;
      const len = Math.hypot(ex, ey);
      const along = ((c.x - ln.x1) * ex + (c.y - ln.y1) * ey) / len;
      let post = Infinity;
      for (const gp of GATE_POSTS) {
        post = Math.min(post, Math.hypot(c.x - gp.x, c.y - gp.y));
      }
      return {
        x: c.x, y: c.y, side, along, len, post,
        damage: l.roster[l.current].damage,
        terrain: terrainAt(c.x, c.y),
      };
    });
    minPost = Math.min(minPost, s.post);
    if (s.side > 2) { crossed = s; break; }
    await page.waitForTimeout(60);
  }
  expect(crossed, 'crosses the gate line within 15 s').not.toBeNull();
  expect(crossed.damage - st0.damage, 'no post collision damage').toBeLessThan(0.015);
  expect(minPost, 'never touches a post (contact is ~18 px centre-to-centre)')
    .toBeGreaterThan(24);
  // "inside the checkpoint": the crossing foot lands on the line segment
  // itself (a car hugging an end clears it by at most a car-length)
  expect(crossed.along, 'crosses between the posts').toBeGreaterThan(-25);
  expect(crossed.along).toBeLessThan(crossed.len + 25);
  expect(crossed.terrain, 'lands on asphalt past the gate').toBe('road');

  expect(errors, 'no page errors').toEqual([]);
});
