// tests/start-grace-probe.spec.js — race-start grace probe, two live tabs
// against a dedicated server.py (port 8248).
//
// The race-start grace (user-requested 2026-12-15): for START_GRACE (2 s)
// seconds after GO the cars phase through everything dynamic — other seats,
// traffic, parked cars, buildings — so the packed grid drives off clean
// instead of grinding each other apart until it can move. The map walls stay
// solid. Both layers carry the window: the client folds it into player.phase
// (js/cars.js, set in main.js onNetGo) and the server skips resolve_contacts
// (server.py START_GRACE).
//
// The probe runs a real race (two tabs, fountain-menu start), then inside the
// grace window:
//   - teleporting past the wall clamp stays clamped (walls stay solid)
//   - sitting inside a parked car does not shove the car out (phase-through)
//   - sitting on top of the other seat does not separate the pair — no
//     client push, no server push, no bump/hit relay
// and after the window expires:
//   - phase is clear and the same two overlaps resolve (pushed out)
// The rival holds a brake pulse so it sits still while the window runs.
const { test, expect } = require('@playwright/test');
const { startDedicatedServer, stopDedicatedServer } = require('./dedicated-server');

test.setTimeout(180_000);

const DEDICATED_PORT = 8248;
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

// the host seat's grace state: seconds left, the derived phase flag, position
function graceState(page) {
  return page.evaluate(() => {
    const p = window.dustValley.scene.scenes[0].locals[0].player;
    return {
      x: p.container.x, y: p.container.y,
      grace: p.startGrace, phase: !!p.phase,
    };
  });
}

test('race-start grace: phase through the dynamic world, walls stay solid', async ({ page, context }) => {
  const rival = await context.newPage();
  const errors = [];
  const wire = (tag, p) => {
    p.on('pageerror', (e) => errors.push(`${tag} pageerror: ${e.message}`));
    p.on('console', (m) => {
      if (m.type() === 'error' && !m.text().includes('favicon')) errors.push(`${tag} console: ${m.text()}`);
    });
  };
  wire('host', page);
  wire('rival', rival);

  // ---- join both tabs (staggered: two handshakes at once flake) ----
  await joinGame(page, 'GrHost');
  await joinGame(rival, 'GrRival');
  for (const p of [page, rival]) {
    await p.waitForFunction(
      () => window.dustValley.scene.scenes[0].remotes.playerCount === 1,
      null, { timeout: 60000 },
    );
  }

  // ---- start RACE through the fountain menu (key 1 = race) ----
  await placeCar(page, 1600, 1200);
  await placeCar(rival, 1620, 1220);
  await page.waitForTimeout(300);
  await page.waitForFunction(
    () => window.dustValley.scene.scenes[0].locals[0].fmOpen,
    null, { timeout: 5000 },
  );
  await page.evaluate(() => {
    DustKeys.setVirtual(0, 'car1', true);
    DustKeys.setVirtual(0, 'car1', false);
  });
  for (const p of [page, rival]) {
    await p.waitForFunction(
      () => {
        const s = window.dustValley.scene.scenes[0];
        return !!(s.modeInfo && s.modeInfo.kind === 'race' && s.modeInfo.phase === 'racing');
      },
      null, { timeout: 40000 },
    );
  }

  // GO just landed. Pulse the rival's brake so its car sits still while the
  // grace window runs (held brake would reverse the car once it stops).
  await rival.evaluate(() => DustKeys.setVirtual(0, 'down', true));
  await page.waitForTimeout(420);
  await rival.evaluate(() => DustKeys.setVirtual(0, 'down', false));

  // ---- during grace: the wall clamp holds (walls stay solid) ----
  await page.evaluate(() => {
    const p = window.dustValley.scene.scenes[0].locals[0].player;
    p.container.x = 8;
    p.container.y = 8;
    p.vx = 0;
    p.vy = 0;
  });
  await page.waitForTimeout(260);
  const wall = await page.evaluate(() => {
    const p = window.dustValley.scene.scenes[0].locals[0].player;
    return { x: p.container.x, y: p.container.y, grace: p.startGrace, phase: !!p.phase, min: WORLD.wall + 14 };
  });
  expect(wall.grace, 'grace still running at the wall check').toBeGreaterThan(0);
  expect(wall.phase, 'wall check happens while phasing').toBe(true);
  expect(wall.x, 'wall clamp holds during grace').toBeGreaterThanOrEqual(wall.min - 0.5);
  expect(wall.y, 'wall clamp holds during grace').toBeGreaterThanOrEqual(wall.min - 0.5);

  // ---- during grace: sitting inside a parked car does not shove ----
  const parked = await page.evaluate(() => {
    const s = window.dustValley.scene.scenes[0];
    const p = s.locals[0].player;
    let best = null, bd = Infinity;
    for (const q of s.parked) {
      const d = Math.hypot(q.x - p.container.x, q.y - p.container.y);
      if (d < bd) { bd = d; best = q; }
    }
    return best ? { x: best.x, y: best.y } : null;
  });
  expect(parked, 'the world has parked cars').toBeTruthy();
  await placeCar(page, parked.x, parked.y);
  await page.waitForTimeout(280);
  const sit = await graceState(page);
  expect(sit.grace, 'grace still running at the parked-car check').toBeGreaterThan(0);
  expect(Math.hypot(sit.x - parked.x, sit.y - parked.y),
    'no push-out of the parked car during grace').toBeLessThan(6);

  // ---- during grace: sitting on top of the other seat does not separate ----
  // (covers both layers: the client's collideCars self-push is phase-gated,
  // the server's resolve_contacts push/bump/hit is grace-skipped)
  const rivalPos = await rival.evaluate(() => {
    const p = window.dustValley.scene.scenes[0].locals[0].player;
    return { x: p.container.x, y: p.container.y };
  });
  await placeCar(page, rivalPos.x, rivalPos.y);
  await page.waitForTimeout(280);
  const pair = await page.evaluate(() => {
    const s = window.dustValley.scene.scenes[0];
    const p = s.locals[0].player;
    const box = s.remotes.playerBoxes()[0];
    return {
      x: p.container.x, y: p.container.y,
      bx: box ? box.x : null, by: box ? box.y : null,
      grace: p.startGrace, phase: !!p.phase,
    };
  });
  expect(pair.grace, 'grace still running at the seat-overlap check').toBeGreaterThan(0);
  expect(pair.bx, 'the rival is visible').not.toBeNull();
  expect(Math.hypot(pair.x - pair.bx, pair.y - pair.by),
    'no shove between the seats during grace').toBeLessThan(30);

  // ---- after grace: contacts resume ----
  await page.waitForFunction(
    () => window.dustValley.scene.scenes[0].locals[0].player.startGrace <= 0,
    null, { timeout: 6000 },
  );
  const after = await graceState(page);
  expect(after.phase, 'phase cleared after the grace window').toBe(false);

  // the parked car pushes again
  await placeCar(page, parked.x, parked.y);
  await page.waitForTimeout(450);
  const out = await graceState(page);
  expect(Math.hypot(out.x - parked.x, out.y - parked.y),
    'pushed out of the parked car after grace').toBeGreaterThan(10);

  // the other seat separates again
  await placeCar(page, rivalPos.x, rivalPos.y);
  await page.waitForTimeout(450);
  const sep = await page.evaluate(() => {
    const s = window.dustValley.scene.scenes[0];
    const p = s.locals[0].player;
    const box = s.remotes.playerBoxes()[0];
    return { x: p.container.x, y: p.container.y, bx: box ? box.x : null, by: box ? box.y : null };
  });
  expect(sep.bx, 'the rival is still visible').not.toBeNull();
  expect(Math.hypot(sep.x - sep.bx, sep.y - sep.by),
    'the seats separate after grace').toBeGreaterThan(20);

  expect(errors, 'no page errors').toEqual([]);
});