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
//
// The second test covers the §38 phase-through window: from the race mode
// message (stage) through the countdown until GO, seats and traffic phase
// through everything (no contact resolution at all) while a real AI impact
// still relays a hit — AI roams the grid while players wait to start, and
// being run into must still hurt. A STOP during the window must zero the
// client's armed grace (onNetModeEnd).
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

test('phase-through window: seats and traffic phase until GO, AI damage still lands', async ({ page, context }) => {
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
  await joinGame(page, 'PhHost');
  await joinGame(rival, 'PhRival');
  for (const p of [page, rival]) {
    await p.waitForFunction(
      () => window.dustValley.scene.scenes[0].remotes.playerCount === 1,
      null, { timeout: 60000 },
    );
  }

  // ---- clear a mode inherited from the previous test ----
  // (a race left running by test 1 keeps the room in mode=race; START is
  // refused while a mode runs, server- and client-side — STOP it first)
  await placeCar(page, 1600, 1200);
  await page.waitForTimeout(300);
  const inherited = await page.evaluate(() => {
    const s = window.dustValley.scene.scenes[0];
    return !!(s.modeInfo && s.modeInfo.kind === 'race');
  });
  if (inherited) {
    await page.waitForFunction(
      () => window.dustValley.scene.scenes[0].locals[0].fmOpen,
      null, { timeout: 5000 },
    );
    await page.evaluate(() => {
      DustKeys.setVirtual(0, 'car3', true);
      DustKeys.setVirtual(0, 'car3', false);
    });
    await page.waitForFunction(
      () => !window.dustValley.scene.scenes[0].modeInfo,
      null, { timeout: 10000 },
    );
  }

  // ---- install wire counters (after the cars are parked, so any free-roam
  // shoves from the setup overlaps never pollute the window counts) ----
  await placeCar(page, 1600, 1200);
  await placeCar(rival, 1620, 1220);
  await page.waitForTimeout(300);
  await page.evaluate(() => {
    const s = window.dustValley.scene.scenes[0];
    s.__bumps = 0;
    s.__hits = 0;
    s.locals[0].net.on('bump', () => { s.__bumps++; });
    s.locals[0].net.on('hit', () => { s.__hits++; });
  });

  // ---- start RACE through the fountain menu (key 1 = race) ----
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
        return !!(s.modeInfo && s.modeInfo.kind === 'race' && s.modeInfo.phase === 'stage');
      },
      null, { timeout: 40000 },
    );
  }

  // ---- the client mirror arms the long window on both seats ----
  const armed = await graceState(page);
  expect(armed.grace, 'stage arms the phase-through grace').toBeGreaterThan(20);
  expect(armed.phase, 'the host seat phases during stage').toBe(true);
  const rivalArmed = await rival.evaluate(() => {
    const p = window.dustValley.scene.scenes[0].locals[0].player;
    return { grace: p.startGrace, phase: !!p.phase };
  });
  expect(rivalArmed.grace, 'the rival seat phases too').toBeGreaterThan(20);
  expect(rivalArmed.phase, 'the rival phases during stage').toBe(true);

  // ---- seats overlap during the window: no contact resolution at all ----
  // (the server skips the seat loop entirely and the client's self-push is
  // phase-gated — every bump source in resolve_contacts is switched off, so
  // the counter must stay at zero no matter how the cars move)
  const rivalPos = await rival.evaluate(() => {
    const p = window.dustValley.scene.scenes[0].locals[0].player;
    return { x: p.container.x, y: p.container.y };
  });
  await placeCar(page, rivalPos.x, rivalPos.y);
  await page.waitForTimeout(350);
  const mid = await page.evaluate(() => {
    const s = window.dustValley.scene.scenes[0];
    return { bumps: s.__bumps, grace: s.locals[0].player.startGrace };
  });
  expect(mid.grace, 'still inside the window at the seat-overlap check').toBeGreaterThan(0);
  expect(mid.bumps, 'no bump relay while the seats overlap in the window').toBe(0);

  // ---- AI damage: ram a roaming AI car during the window ----
  // (release the host's convoy driver so the reported velocity is the probe's;
  //  the AI rides at most 280 px/s at the default 80% pace, so closing speed
  //  from a 420 px/s approach clears the 80 px/s hit gate either way)
  await page.evaluate(() => {
    window.dustValley.scene.scenes[0].disarmStaging(
      window.dustValley.scene.scenes[0].locals[0],
    );
  });
  let hits = 0;
  for (let i = 0; i < 10 && hits === 0; i++) {
    const target = await page.evaluate(() => {
      const s = window.dustValley.scene.scenes[0];
      const boxes = s.remotes.aiBoxes();
      if (!boxes.length) return null;
      const p = s.locals[0].player;
      let best = boxes[0];
      let bd = Infinity;
      for (const b of boxes) {
        const d = Math.hypot(b.x - p.container.x, b.y - p.container.y);
        if (d < bd) { bd = d; best = b; }
      }
      return best;
    });
    expect(target, 'the room has AI traffic').toBeTruthy();
    await page.evaluate((b) => {
      const p = window.dustValley.scene.scenes[0].locals[0].player;
      p.container.x = b.x - 26;
      p.container.y = b.y;
      p.heading = 0;
      p.vx = 420;
      p.vy = 0;
    }, target);
    await page.waitForTimeout(280);
    hits = await page.evaluate(() => window.dustValley.scene.scenes[0].__hits);
  }
  expect(hits, 'an AI impact relays a hit during the window').toBeGreaterThan(0);

  // ---- the whole window stayed bump-free (the damage-only pass never bumps)
  const windowWire = await page.evaluate(() => {
    const s = window.dustValley.scene.scenes[0];
    return { bumps: s.__bumps, phase: !!s.locals[0].player.phase };
  });
  expect(windowWire.bumps, 'no bump relay for the whole window').toBe(0);
  expect(windowWire.phase, 'still phasing while the window runs').toBe(true);

  // ---- STOP during the window: the armed grace is zeroed on both seats ----
  await placeCar(page, 1600, 1200);
  await page.waitForTimeout(300);
  await page.waitForFunction(
    () => window.dustValley.scene.scenes[0].locals[0].fmOpen,
    null, { timeout: 8000 },
  );
  await page.evaluate(() => {
    DustKeys.setVirtual(0, 'car3', true);
    DustKeys.setVirtual(0, 'car3', false);
  });
  await page.waitForFunction(
    () => !window.dustValley.scene.scenes[0].modeInfo,
    null, { timeout: 10000 },
  );
  await page.waitForTimeout(250);
  const stopped = await graceState(page);
  expect(stopped.grace, 'STOP zeroes the armed grace').toBe(0);
  expect(stopped.phase, 'phase clears when the mode ends before GO').toBe(false);
  const rivalStopped = await rival.evaluate(() => {
    const p = window.dustValley.scene.scenes[0].locals[0].player;
    return { grace: p.startGrace, phase: !!p.phase };
  });
  expect(rivalStopped.grace, 'the rival seat is zeroed too').toBe(0);
  expect(rivalStopped.phase, 'the rival seat is solid too').toBe(false);

  expect(errors, 'no page errors').toEqual([]);
});