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
//   - the same two overlaps resolve (pushed out)
// The rival holds a brake pulse so it sits still while the window runs.
//
// §50 note 2: online, the client's derived player.phase flag and the
// startGrace countdown are inert — updatePlayer (js/cars.js) computes both
// in the offline physics pass that joined seats skip (main.js update()).
// The armed state is still mirrored (startGrace is set on the stage/GO
// broadcasts), so the assertions read that mirror; the window's teeth are
// proven through positions, the bump/hit counters and modeInfo.phase.
//
// §50 note: the sim is server-authoritative — every placement goes through
// the admin teleport channel (both tabs admin-login on their own seat), not
// client-side container/velocity writes, which online are inert (the next
// snapshot overwrites them). The wall-clamp check admin-teleports past the
// corner and lets the server's own clamp hold (course.wall + PLAYER_RADIUS,
// matching the sim's WALL + 14 — walls are NOT phase-gated); the AI ram in
// the second test seeds its 420 px/s kick with the teleport's heading +
// speed extension instead of writing p.vx.
//
// The second test covers the §38 phase-through window: from the race mode
// message (stage) through the countdown until GO, seats and traffic phase
// through everything (no contact resolution at all) while a real AI impact
// still relays a hit — AI roams the grid while players wait to start, and
// being run into must still hurt. A STOP during the window must zero the
// client's armed grace (onNetModeEnd).
//
// The third test covers the SERVER side of the §38 window — the static
// stack. The client's convoy driver walks every seat car in a straight line
// from the spawn ring to the grid, across the town's buildings; online the
// client phase is inert (§50), so the statics have to phase on the server
// too or a staging car pins against the first static it crosses while the
// convoy floors the throttle (the user-reported bug). The server sim now
// carries the same STAGE_PHASE_GRACE the client arms (server.py): stage
// arms it on every seat, a mid-stage joiner gets it too, GO re-arms the
// short START_GRACE, and _end_mode zeroes it (the mirror of onNetModeEnd).
// The proof is positional: warp a staging car into the gas-station approach
// and the convoy carries it out across the building; STOP makes the town
// solid again (the same warp is blocked at the face).
const { test, expect } = require('@playwright/test');
const { startDedicatedServer, stopDedicatedServer } = require('./dedicated-server');

test.setTimeout(180_000);

const DEDICATED_PORT = 8248;
const ADMIN_PASSWORD = 'start-grace-probe';
let dedicated = null;

test.beforeAll(async () => {
  dedicated = await startDedicatedServer(DEDICATED_PORT, { ADMIN_PASSWORD });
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

// Teleport this tab's own seat to (x, y). heading/speed are optional — the
// server clamps the landing spot to the course walls (course.wall + 14,
// walls are NOT phase-gated), seeds momentum from heading + speed when both
// are given, and zeroes it otherwise, matching the old client-side placeCar
// geometry (heading π/2, facing east).
async function adminTeleport(page, x, y, heading, speed) {
  const id = await page.evaluate(
    () => window.dustValley.scene.scenes[0].locals[0].net.playerId,
  );
  await page.evaluate(({ id, x, y, heading, speed }) => {
    window.DustNet.sendRaw({
      t: 'admin', cmd: 'teleport', target: id, x, y, heading, speed,
    });
  }, { id, x, y, heading, speed });
}

// Park this tab's seat at (x, y) facing east with zero momentum — an admin
// teleport online (client-side container writes are inert: the next snapshot
// overwrites them).
async function placeCar(page, x, y) {
  await adminTeleport(page, x, y, Math.PI / 2);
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

// the host seat's grace state: seconds left, position (the derived phase
// flag is inert online — §50 note 2 in the header)
function graceState(page) {
  return page.evaluate(() => {
    const p = window.dustValley.scene.scenes[0].locals[0].player;
    return {
      x: p.container.x, y: p.container.y,
      grace: p.startGrace,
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

  // admin session on each tab (every placement below is a server warp)
  await adminLogin(page);
  await adminLogin(rival);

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
  // §60: the race stages an EMPTY grid — both seats press E during the stage
  // window to enroll (the real-player path; pre-§60 conscription enrolled them
  // automatically). The enrollment answers re-broadcast the slot list, which
  // arms each seat's convoy; the cars drive to their grid slots and the stage
  // advances on arrival (or its 20 s deadline).
  await page.waitForFunction(
    () => {
      const s = window.dustValley.scene.scenes[0];
      return !!(s.modeInfo && s.modeInfo.phase === 'stage');
    },
    null, { timeout: 10000 },
  );
  await pressE(page);
  await pressE(rival);
  for (const p of [page, rival]) {
    await p.waitForFunction(
      () => {
        const s = window.dustValley.scene.scenes[0];
        return !!(s.modeInfo && s.modeInfo.kind === 'race' && s.modeInfo.phase === 'racing');
      },
      null, { timeout: 40000 },
    );
  }

  // GO just landed — the client's mark; the server's go_at lands a few ms
  // earlier, which the wall-clock waits below keep as margin. Pulse the
  // rival's brake so its car sits still while the grace window runs (held
  // brake would reverse the car once it stops).
  const goAt = Date.now();
  await rival.evaluate(() => DustKeys.setVirtual(0, 'down', true));
  await page.waitForTimeout(420);
  await rival.evaluate(() => DustKeys.setVirtual(0, 'down', false));

  // ---- during grace: the wall clamp holds (walls stay solid) ----
  // Admin-teleport past the corner: the server clamps the landing spot to
  // course.wall + PLAYER_RADIUS (walls are NOT phase-gated, the grace window
  // only skips dynamic contacts), so the warp can't land outside the map no
  // matter which side of the clamp it was aimed from.
  await adminTeleport(page, 8, 8);
  await page.waitForTimeout(220);
  const wall = await page.evaluate(() => {
    const p = window.dustValley.scene.scenes[0].locals[0].player;
    return { x: p.container.x, y: p.container.y, grace: p.startGrace, min: WORLD.wall + 14 };
  });
  // (the client's derived phase flag no longer ticks online — updatePlayer,
  // which computes it, is the offline physics pass skipped for joined seats
  // since §50 — so the window's teeth are checked through positions: the
  // clamp holds below, the push-out checks follow)
  expect(wall.grace, 'GO armed the race-start grace').toBeGreaterThan(0);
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
  await page.waitForTimeout(220);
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
  await page.waitForTimeout(220);
  const pair = await page.evaluate(() => {
    const s = window.dustValley.scene.scenes[0];
    const p = s.locals[0].player;
    const box = s.remotes.playerBoxes()[0];
    return {
      x: p.container.x, y: p.container.y,
      bx: box ? box.x : null, by: box ? box.y : null,
      grace: p.startGrace,
    };
  });
  expect(pair.grace, 'grace still running at the seat-overlap check').toBeGreaterThan(0);
  expect(pair.bx, 'the rival is visible').not.toBeNull();
  expect(Math.hypot(pair.x - pair.bx, pair.y - pair.by),
    'no shove between the seats during grace').toBeLessThan(30);

  // ---- after grace: contacts resume ----
  // (the client's startGrace no longer ticks online — the updatePlayer pass
  // that decrements it is skipped for joined seats since §50 — so wait the
  // server's START_GRACE (2 s wall clock from its own go_at, a few ms before
  // the client's mark) out from the client's GO mark instead; the position
  // checks below are what actually prove contacts resumed)
  const graceLeft = 2400 - (Date.now() - goAt);
  if (graceLeft > 0) await page.waitForTimeout(graceLeft);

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

  // admin session on each tab (every placement below is a server warp)
  await adminLogin(page);
  await adminLogin(rival);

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
  // (the derived phase flag no longer ticks online — updatePlayer computes
  // it in the offline physics pass skipped for joined seats since §50 — so
  // the armed check reads the startGrace mirror; the window's real teeth are
  // the bump-free seat overlap and the AI-damage checks below)
  const armed = await graceState(page);
  expect(armed.grace, 'stage arms the phase-through grace').toBeGreaterThan(20);
  const rivalArmed = await rival.evaluate(() => {
    const p = window.dustValley.scene.scenes[0].locals[0].player;
    return { grace: p.startGrace };
  });
  expect(rivalArmed.grace, 'the rival seat arms the window too').toBeGreaterThan(20);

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
    // seed the ram server-side: teleport 26 px west of the AI box facing
    // east at 420 px/s (the teleport's heading + speed extension — the old
    // p.vx write is inert online). Heading π/2 = east in the sim convention.
    await adminTeleport(page, target.x - 26, target.y, Math.PI / 2, 420);
    await page.waitForTimeout(280);
    hits = await page.evaluate(() => window.dustValley.scene.scenes[0].__hits);
  }
  expect(hits, 'an AI impact relays a hit during the window').toBeGreaterThan(0);

  // ---- the whole window stayed bump-free (the damage-only pass never bumps)
  const windowWire = await page.evaluate(() => {
    const s = window.dustValley.scene.scenes[0];
    return {
      bumps: s.__bumps,
      phase: s.modeInfo ? s.modeInfo.phase : null,
    };
  });
  expect(windowWire.bumps, 'no bump relay for the whole window').toBe(0);
  expect(['stage', 'countdown']).toContain(
    windowWire.phase, 'still inside the phase window when it ends');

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
  // (the derived phase flag is inert online — §50 note 2 above — so the
  // zeroing is proven through the mirrored startGrace on both seats)
  const stopped = await graceState(page);
  expect(stopped.grace, 'STOP zeroes the armed grace').toBe(0);
  const rivalStopped = await rival.evaluate(() => {
    const p = window.dustValley.scene.scenes[0].locals[0].player;
    return { grace: p.startGrace };
  });
  expect(rivalStopped.grace, 'the rival seat is zeroed too').toBe(0);

  expect(errors, 'no page errors').toEqual([]);
});

test('staging phase-through: the server phases the statics for a convoy-walking car, STOP makes them solid', async ({ page, context }) => {
  const rival = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  rival.on('pageerror', (e) => errors.push(String(e)));

  await joinGame(page, 'Host');
  await joinGame(rival, 'Rival');
  await adminLogin(page);
  await adminLogin(rival);

  // park both seats at the fountain (the menu lives there)
  await placeCar(page, 1600, 1200);
  await placeCar(rival, 1620, 1220);
  await page.waitForTimeout(300);

  // ---- start RACE through the fountain menu (key 1 = race) ----
  await page.waitForFunction(
    () => window.dustValley.scene.scenes[0].locals[0].fmOpen,
    null, { timeout: 5000 },
  );
  await page.evaluate(() => {
    DustKeys.setVirtual(0, 'car1', true);
    DustKeys.setVirtual(0, 'car1', false);
  });
  // §60: the race stages an EMPTY grid — the host presses E during the stage
  // window to enroll (the real-player path; pre-§60 conscription enrolled them
  // automatically). The enrollment answer re-broadcasts the slot list, which
  // arms the host's convoy; the car drives to its grid slot — the convoy walk
  // the check below measures. The rival stays unenrolled: its car is not part
  // of any assertion (and one enrollee keeps the grid non-empty, so the stage
  // never aborts with NO DRIVERS JOINED).
  await page.waitForFunction(
    () => {
      const s = window.dustValley.scene.scenes[0];
      return !!(s.modeInfo && s.modeInfo.phase === 'stage');
    },
    null, { timeout: 10000 },
  );
  await pressE(page);
  for (const p of [page, rival]) {
    await p.waitForFunction(
      () => {
        const s = window.dustValley.scene.scenes[0];
        return !!(s.modeInfo && s.modeInfo.kind === 'race' && s.modeInfo.phase === 'stage');
      },
      null, { timeout: 40000 },
    );
  }

  // ---- the client mirror arms the long window on the host seat ----
  const armed = await graceState(page);
  expect(armed.grace, 'stage arms the phase-through grace').toBeGreaterThan(20);

  // ---- warp the host into the gas-station approach during the stage ----
  // The gas-station box is x 1252..1348, y 848..912 (sim BUILDINGS: center
  // (1300, 880), 96x64). The car lands ON the box's center axis (x 1300),
  // 40 px south of the south face at 250 px/s heading north, so the convoy's
  // straight-line walk to the grid (rows y 375/425) carries it across the
  // building head-on. Pre-fix the server sim's static stack is solid for
  // staging cars (startGrace armed only at GO): the axial MTV push pins the
  // car against the south face at y ~= 930 for the whole window — headless
  // check: every one of the 10 grid slots pins at y 930.2..931.4 for 3 s,
  // because the grid block sits almost directly north of the axis, so the
  // proportional steer stays head-on and steering can't peel the car off the
  // face. Post-fix the STAGE_PHASE_GRACE window phases the statics: every
  // slot crosses (y 773.6..777.2 at 1.4 s — past the north face 848 minus
  // the 18 px half-length, with ~53 px of margin).
  await adminTeleport(page, 1300, 952, 0, 250);
  await page.waitForTimeout(1400);
  const through = await graceState(page);
  expect(through.grace, 'still inside the phase-through window').toBeGreaterThan(0);
  expect(through.y, 'the convoy carries the staging car across the gas station').toBeLessThan(815);

  // ---- STOP: _end_mode zeroes the armed window on the server ----
  // Release the host's convoy driver FIRST: updateStagingAI's online branch
  // is a pure input generator, so while armed it keeps floor-driving the car
  // toward its slot and the car never sits at the fountain long enough for
  // the menu to open (disarmStaging clears aiCmd/aiFull, so the next input
  // messages carry zero axes).
  await page.evaluate(() => {
    window.dustValley.scene.scenes[0].disarmStaging(
      window.dustValley.scene.scenes[0].locals[0],
    );
  });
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

  // ---- free roam: the town is solid again ----
  // Same warp, same kick — with the window zeroed the sim's static stack
  // blocks the car at the south face (resting center y >= 912 + 18 = 930;
  // assert > 920) instead of letting it phase through to the grid side.
  await adminTeleport(page, 1300, 952, 0, 250);
  await page.waitForTimeout(700);
  const solid = await graceState(page);
  expect(solid.y, 'statics are solid again after the mode ends').toBeGreaterThan(920);

  expect(errors, 'no page errors').toEqual([]);
});