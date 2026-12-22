// tests/cannon-probe.spec.js — §6.6 Ridge CANNON on the §50 server-authority
// netcode: two live tabs against server.py (see tests/dedicated-server.js).
//
// The client no longer simulates or relays anything. The shooter's tab streams
// the ability press through the input stream like any other key; the server's
// sim owns the projectile (spawn → flight → hit test → detonate) and every
// tab learns about it from the snapshot stream:
//   - the live shell rides the snapshot under 'projectiles' (owner seat →
//     playerId) — tabs only draw cosmetic shells from those rows;
//   - the burst is a {t:'blast'} broadcast to EVERY seat, including the
//     shooter (FX-only on the client);
//   - the damage (+0.22) and the knockback (a 120 px/s kick riding the
//     decaying gk field) live entirely in server state — the struck tab
//     watches its own mirrored damage climb and its car get shoved.
// The shooter is immune twice over: the sim never hits its owner with the
// shell, and apply_blast skips the owner seat.
//
// Geometry: the shooter is teleported to (700,1000) keeping its spawn heading
// (east), and the target is placed 180 px down the muzzle line offset 12 px
// south — the shell (spawned 20 px ahead, 600 px/s, 240 px range, 34 px hit
// radius = shell 20 + car ~14) passes 12 px from the target centre, so the
// hit is geometrically guaranteed while the knock direction stays well
// defined. Both spots sit in the open west field the tag probe verified clear
// of buildings, props and traffic. NOTE: never drop a car at (1000,1000) —
// that is the SHOPS building (js/world.js): collideBuildings shoves anything
// placed inside it ~38 px north, which silently skews every "muzzle" assertion.
// The second test covers shell-vs-AI traffic (ping-2856a6): the server sim
// must burst the shell ON a patroller instead of letting it fly through to
// its 240 px range.
//
// Placement runs through the real marshal channel (ADMIN_PASSWORD on the
// private server — the same wire path the dock uses), and every assertion is
// measured from SETTLED positions (a teleport can be corrected by the sim's
// collision push-out), so an unexpected push fails loudly instead of corrupting
// the numbers.
const { test, expect } = require('@playwright/test');
const { startDedicatedServer, stopDedicatedServer } = require('./dedicated-server');

test.setTimeout(180_000);

// The probe places both cars through admin commands and asserts world
// isolation (no stranger can interfere with the flight or sit inside the
// blast), so it runs against a private server instance — on the shared suite
// world the isolation wait can never succeed while other tests' tabs are
// legitimately connected. See tests/dedicated-server.js.
// Own port, never shared: the helper reuses a healthy server already on the
// port — an orphan keeps the env it was born with — and this probe's marshal
// login needs ADMIN_PASSWORD, so it must not share a port with a probe that
// boots the server password-less (garage-slide owns 8243, fountain 8245;
// the old relay-protocol cannon probe's 8231 is retired with it).
const DEDICATED_PORT = 8253;
const ADMIN_PASSWORD = 'cannon-flip-probe';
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

async function waitPlaying(page) {
  await page.waitForFunction(
    () => {
      const g = window.dustValley;
      const s = g && g.scene && g.scene.scenes[0];
      return !!(s && s.state && s.state.mode === 'playing');
    },
    null, { timeout: 20000 },
  );
}

// The local seat's settled world spot + heading + id. Online the container
// position is the interpolated server state, so this is the server's truth as
// this tab renders it. Wait until the car holds still — sub-pixel across a
// >=250 ms window — then report where it actually settled; all probe geometry
// is measured from these values, never from the requested spot.
async function settleLocal(page) {
  // reset the retention window first: a settle that starts while the
  // previous call's stationary span is still retained passes on its very
  // first poll and reports the pre-move spot — that is how the cannon
  // probe measured spawn instead of the teleported muzzle
  await page.evaluate(() => { window.__settleHist = []; });
  await page.waitForFunction(() => {
    const p = window.dustValley.scene.scenes[0].locals[0].player;
    const h = (window.__settleHist = window.__settleHist || []);
    const now = performance.now();
    h.push({ x: p.container.x, y: p.container.y, t: now });
    // time-based retention, not a fixed sample count: at 60 fps (the test
    // Canvas2D path) 8 samples span only ~133 ms and a ">=8 samples over
    // >=250 ms" window is unreachable — keep whatever covers the last 500 ms
    while (h.length > 2 && h[0].t < now - 500) h.shift();
    const a = h[0], b = h[h.length - 1];
    return Math.hypot(b.x - a.x, b.y - a.y) < 1 && b.t - a.t >= 250;
  }, null, { timeout: 15000 });
  return page.evaluate(() => {
    const l = window.dustValley.scene.scenes[0].locals[0];
    const p = l.player;
    return { x: p.container.x, y: p.container.y, heading: p.heading,
             id: l.net.playerId };
  });
}

// The admin channel on a joined tab: log in once, then run marshal commands
// (the dock's own wire path via sendRaw) and wait for the ack echo.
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

async function adminTeleport(page, targetId, x, y, heading = null) {
  await page.evaluate(({ targetId, x, y, heading }) => {
    window.__cmdBase = window.__acks.length;
    const cmd = { t: 'admin', cmd: 'teleport', target: targetId, x, y };
    // the marshal channel accepts an explicit heading (the shell-vs-AI test
    // aims the muzzle down a patroller's lane); plain teleports omit it and
    // keep the car's current heading
    if (heading !== null) cmd.heading = heading;
    window.DustNet.sendRaw(cmd);
  }, { targetId, x, y, heading });
  // the ack proves the marshal processed the command; a rejection (bad
  // target id, dock lock) would otherwise leave the car parked and the
  // next settle would silently measure the old spot. scan past the
  // apply/note a self-teleport also draws back for the ack or the error
  await page.waitForFunction(
    () => window.__acks.slice(window.__cmdBase).some((a) => a.t === 'admin_error'
      || (a.t === 'admin_ack' && a.action === 'teleport')),
    null, { timeout: 8000 },
  );
  const reply = await page.evaluate(() => window.__acks.slice(window.__cmdBase).find(
    (a) => a.t === 'admin_error' || (a.t === 'admin_ack' && a.action === 'teleport'),
  ));
  if (reply.t === 'admin_error') {
    throw new Error('admin teleport rejected: ' + String(reply.message));
  }
}

test('cannon probe (§50): server-side projectile rows, blast broadcast incl. the shooter, blast damage + knockback on the struck tab, shooter immunity', async ({ page, context }) => {
  const rival = await context.newPage();
  const errors = [];
  for (const [tag, p] of [['shooter', page], ['target', rival]]) {
    p.on('pageerror', (e) => errors.push(`${tag} pageerror: ${e.message}`));
    p.on('console', (m) => {
      if (m.type() === 'error' && !m.text().includes('favicon')) errors.push(`${tag} console: ${m.text()}`);
    });
  }

  // both tabs join driving Ridge (the cannon car): the join message carries
  // the car choice, so no shop gate is involved — the cookie feeds the
  // pre-join boot read
  await context.addCookies([{
    name: 'dv_car', value: 'car_ridge', url: dedicated.base,
  }]);

  // staggered: two handshakes at once flake
  await joinGame(page, 'CannonHost');
  await waitPlaying(page);

  // ---- pin the traffic BEFORE the target ever joins ----
  // At 10% cruise the AI crawls (~20 px/s — well under the 80 px/s crash
  // gate, so a parked car cannot take damage from it). At full cruise a
  // patroller crossing the spawn road clips a parked car for ~0.04 (impact
  // ~90 px/s through the sim's impact/2000 crash formula), and the join
  // window stretches under suite load — that clip was the suite red: the
  // target arrived on the aim point "damaged" before any shot. So the
  // shooter rides out of the spawn road immediately and the target joins
  // into a crawled world. (The shooter's own join is the one irreducible
  // full-cruise moment; the immunity check below is a delta on top of it.)
  await adminLogin(page);
  await page.evaluate(() => {
    window.DustNet.sendRaw({ t: 'admin', cmd: 'ai_speed', pct: 10 });
  });
  const shotId = await page.evaluate(
    () => window.dustValley.scene.scenes[0].locals[0].net.playerId,
  );
  // ---- place the shooter in the open west field (spawn heading: east —
  // a heading-less teleport keeps it, and the aim geometry rides it) ----
  await adminTeleport(page, shotId, 700, 1000);
  const shot = await settleLocal(page);
  expect(shot.x, 'the shooter settles at the muzzle').toBeCloseTo(700, 0);
  expect(shot.y).toBeCloseTo(1000, 0);

  // the target joins into the crawled world and waits on the spawn road
  // until it is placed on the aim point
  await joinGame(rival, 'CannonRival');
  await waitPlaying(rival);

  // each tab drives its own single local seat
  expect(await page.evaluate(() => window.dustValley.scene.scenes[0].locals.length)).toBe(1);
  expect(await rival.evaluate(() => window.dustValley.scene.scenes[0].locals.length)).toBe(1);

  // world quiescence first: every tab counts as a remote on the other, so
  // === 1 means this pair is the whole world and no stranger can interfere
  // with the flight or sit inside the blast
  for (const p of [page, rival]) {
    await p.waitForFunction(
      () => window.dustValley.scene.scenes[0].remotes.playerCount === 1,
      null, { timeout: 60000 },
    );
  }

  // the target rides 180 px down the muzzle line, 12 px to the side (the sim
  // fires along (sin h, -cos h); the perpendicular is (-fy, fx))
  const fx = Math.sin(shot.heading);
  const fy = -Math.cos(shot.heading);
  const aim = {
    x: shot.x + fx * 180 - fy * 12,
    y: shot.y + fy * 180 + fx * 12,
  };
  const rivalId = await rival.evaluate(
    () => window.dustValley.scene.scenes[0].locals[0].net.playerId,
  );
  await adminTeleport(page, rivalId, aim.x, aim.y);
  const riv = await settleLocal(rival);
  expect(Math.hypot(riv.x - aim.x, riv.y - aim.y),
    'the target settles on the aim point').toBeLessThan(30);

  // the join-car choice rode the server: the target's snapshot row for the
  // shooter names Ridge (the roster flows through the sim, not a relay)
  await rival.waitForFunction(
    (id) => {
      const row = window.dustValley.scene.scenes[0].remotes.row(id);
      return !!row && row.car === 'car_ridge';
    },
    shotId, { timeout: 8000 },
  );

  // belt and braces: no patroller anywhere near the muzzle line or the blast
  // ring when the trigger is pulled (the flight/gust probes' clearance idiom)
  await page.waitForFunction(({ sx, sy, tx, ty }) => {
    const s = window.dustValley.scene.scenes[0];
    return s.remotes.aiDots().every((a) =>
      Math.hypot(a.x - sx, a.y - sy) > 450 &&
      Math.hypot(a.x - tx, a.y - ty) > 450);
  }, { sx: shot.x, sy: shot.y, tx: aim.x, ty: aim.y }, { timeout: 30000 });

  // ---- observe: projectile rows + blast broadcast on both tabs ----
  await page.evaluate((id) => {
    window.__shots = [];
    window.__blasts = [];
    window.DustNet.on('snapshot', (m) => {
      for (const p of m.projectiles || []) {
        if (p.owner === id) {
          window.__shots.push({ travelled: p.travelled, x: p.x, y: p.y });
        }
      }
    });
    window.DustNet.on('blast', (m) => window.__blasts.push(m));
  }, shotId);
  await rival.evaluate(() => {
    window.__blasts = [];
    window.DustNet.on('blast', (m) => window.__blasts.push(m));
  });

  // pre-hit truth: the target's settled spot + tank, and the shooter's own
  // tank — the blast damage/knockback checks below are deltas on these
  // baselines, so the probe proves the blast's contribution rather than
  // betting on a perfectly clean join window
  const preHit = await rival.evaluate(() => {
    const l = window.dustValley.scene.scenes[0].locals[0];
    return {
      x: l.player.container.x, y: l.player.container.y,
      damage: l.roster[l.current].damage,
    };
  });
  expect(preHit.damage, 'the target starts undamaged').toBeLessThan(0.01);
  const shooterPre = await page.evaluate(() => {
    const l = window.dustValley.scene.scenes[0].locals[0];
    return l.roster[l.current].damage;
  });

  // ---- fire: the ability press rides the input stream like any key ----
  await page.evaluate(() => {
    window.DustKeys.pressQueues[0].add('ability');
  });

  // the shell flew: snapshots carried the shooter's projectile row mid-flight
  // (the sim owns the real one; the tab only ever saw rows)
  await page.waitForFunction(() => window.__shots.length > 0, null, { timeout: 8000 });
  const shots = await page.evaluate(() => window.__shots);
  expect(shots.length,
    'the projectile rows reached the shooter\'s snapshot stream').toBeGreaterThan(0);
  for (const s of shots) {
    expect(s.travelled, 'the row is mid-flight, never past its range').
      toBeGreaterThan(0);
    expect(s.travelled).toBeLessThanOrEqual(240);
  }

  // the burst broadcast reached EVERY seat — including the shooter
  await page.waitForFunction(() => window.__blasts.length > 0, null, { timeout: 8000 });
  await rival.waitForFunction(() => window.__blasts.length > 0, null, { timeout: 8000 });
  const blasts = await page.evaluate(() => window.__blasts);
  const rivalBlasts = await rival.evaluate(() => window.__blasts);
  expect(blasts[0].seat, 'the blast names the shooter\'s seat').toBe(0);
  expect(Math.hypot(blasts[0].x - aim.x, blasts[0].y - aim.y),
    'the burst lands at the target').toBeLessThan(120);
  expect(rivalBlasts.length, 'the struck tab hears the blast too').
    toBeGreaterThan(0);

  // the struck tab took the blast: damage climbed by the flat +0.22 ON TOP
  // OF ITS PRE-HIT TANK and the gk field shoved the car > 15 px (a 120 px/s
  // kick on an exp(-3.5 t) decay integrates to ~34 px). Baselined, not
  // absolute — the blast's contribution is what the probe is proving.
  await rival.waitForFunction(({ x, y, dmg0 }) => {
    const l = window.dustValley.scene.scenes[0].locals[0];
    const car = l.roster[l.current];
    const moved = Math.hypot(l.player.container.x - x, l.player.container.y - y);
    return car.damage >= dmg0 + 0.2 && moved > 15;
  }, { x: preHit.x, y: preHit.y, dmg0: preHit.damage }, { timeout: 8000 });

  // the shooter is immune: 148 px from the burst, well past the 40 px blast
  // radius, and the sim never hits its owner with the shell — measured as a
  // DELTA on the pre-trigger tank, so a join-window clip (the shooter's join
  // is the one irreducible full-cruise moment) can't masquerade as blast
  // damage
  const hostDamage = await page.evaluate(() => {
    const l = window.dustValley.scene.scenes[0].locals[0];
    return l.roster[l.current].damage;
  });
  expect(hostDamage - shooterPre,
    'the blast added nothing to the shooter').toBeLessThan(0.02);

  expect(errors, 'no uncaught errors on either tab').toEqual([]);
});

// ping-2856a6: the server sim's projectile hit test used to skip AI traffic —
// shells flew straight through patrollers and only burst at their 240 px
// range (or a wall), leaving the blast ring 200 px short of the car that
// "ate" it. sim.py now hit-tests shells against the room's live ai list
// (scene.aiCars, 14 + SHELL_R hitbox, mirroring js/cars.js) and the room's
// blast relay does the damage. Solo tab: no rival needed, the traffic IS the
// target.
test('cannon probe (§50): shells burst on AI traffic — damage climbs, the blast lands on the car, not at full range', async ({ page, context }) => {
  const errors = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() === 'error' && !m.text().includes('favicon')) errors.push(`console: ${m.text()}`);
  });

  await context.addCookies([{
    name: 'dv_car', value: 'car_ridge', url: dedicated.base,
  }]);
  await joinGame(page, 'CannonSolo');
  await waitPlaying(page);
  expect(await page.evaluate(() => window.dustValley.scene.scenes[0].locals.length)).toBe(1);

  // solo world: no stranger can wander into the lane or the blast ring
  await page.waitForFunction(
    () => window.dustValley.scene.scenes[0].remotes.playerCount === 0,
    null, { timeout: 60000 },
  );
  await page.waitForFunction(
    () => window.dustValley.scene.scenes[0].remotes.aiCount > 0,
    null, { timeout: 30000 },
  );

  await adminLogin(page);
  // park the traffic at a crawl (same knob the player-hit test uses) so the
  // aim geometry holds while the shooter is placed
  await page.evaluate(() => {
    window.DustNet.sendRaw({ t: 'admin', cmd: 'ai_speed', pct: 10 });
  });

  const start = await settleLocal(page);
  const myId = start.id;

  // observation hooks: the shooter's projectile rows, the blast broadcast,
  // and the latest AI snapshot rows (id -> {x, y, damage, ...})
  await page.evaluate((id) => {
    window.__shots = [];
    window.__blasts = [];
    window.__ai = {};
    window.DustNet.on('snapshot', (m) => {
      for (const p of m.projectiles || []) {
        if (p.owner === id) {
          window.__shots.push({ travelled: p.travelled, x: p.x, y: p.y });
        }
      }
      for (const a of m.ai || []) window.__ai[a.id] = a;
    });
    window.DustNet.on('blast', (m) => window.__blasts.push(m));
  }, myId);

  // ---- place the shooter behind an AI car, aimed straight at it ----
  // The ring is curved and a building can shove a drop, so every placement
  // is measured from the SETTLED spot against the LIVE snapshot rows: fire
  // only once an AI car genuinely sits in the shell's 34 px hit corridor,
  // well inside the range and well past the muzzle. Cycle the patrollers and
  // stand-off distances before giving up loudly.
  let geo = null;
  for (let attempt = 0; attempt < 8 && !geo; attempt++) {
    const boxes = await page.evaluate(() =>
      window.dustValley.scene.scenes[0].remotes.aiBoxes());
    const D = [160, 130, 190, 110][Math.floor(attempt / boxes.length) % 4];
    const box = boxes[attempt % boxes.length];
    const fx = Math.sin(box.heading);
    const fy = -Math.cos(box.heading);
    await adminTeleport(page, myId, box.x - fx * D, box.y - fy * D, box.heading);
    const shot = await settleLocal(page);
    geo = await page.evaluate(({ sx, sy, h }) => {
      const dirx = Math.sin(h), diry = -Math.cos(h);
      let best = null;
      for (const a of Object.values(window.__ai)) {
        const rx = a.x - sx, ry = a.y - sy;
        const perp = Math.abs(rx * diry - ry * dirx);
        if (!best || perp < best.perp) {
          best = { perp, fwd: rx * dirx + ry * diry, id: a.id, x: a.x, y: a.y };
        }
      }
      return best;
    }, { sx: shot.x, sy: shot.y, h: shot.heading });
    if (geo && geo.perp < 30 && geo.fwd > 80 && geo.fwd < 220) break;
    geo = null;
  }
  expect(geo, 'an AI car sits in the muzzle corridor after placement').not.toBeNull();

  // pre-fire truth: every patroller's spot + fresh tank (the knock cannot
  // have moved these rows yet)
  const aiBefore = await page.evaluate(() => ({ ...window.__ai }));

  // ---- fire: the ability press rides the input stream like any key ----
  await page.evaluate(() => {
    window.DustKeys.pressQueues[0].add('ability');
  });

  // the shell flew and burst: rows mid-flight, then the blast broadcast
  await page.waitForFunction(() => window.__blasts.length > 0, null, { timeout: 8000 });
  const blasts = await page.evaluate(() => window.__blasts);
  const shots = await page.evaluate(() => window.__shots);
  expect(shots.length,
    'the projectile rows reached the snapshot stream').toBeGreaterThan(0);
  for (const s of shots) {
    expect(s.travelled, 'the row is mid-flight, never past its range').
      toBeGreaterThan(0);
    expect(s.travelled).toBeLessThanOrEqual(240);
  }
  expect(blasts[0].seat, 'the blast names the shooter').toBe(0);

  // the regression: the shell died ON the traffic, well short of its 240 px
  // range — pre-fix it flew through the patroller and burst at full range
  const maxTravelled = Math.max(...shots.map((s) => s.travelled));
  expect(maxTravelled, 'the burst lands short of full range').toBeLessThan(200);
  expect(maxTravelled, '...and past the muzzle').toBeGreaterThan(20);

  // the struck AI took the blast: its damage row climbed by the flat +0.22
  // and the burst sits on it (measured against the pre-fire row)
  const aiAfter = await page.evaluate(() => window.__ai);
  const struck = Object.values(aiAfter).filter((a) => a.damage >= 0.2);
  expect(struck.length, 'an AI car in the blast ring took the +0.22').
    toBeGreaterThan(0);
  for (const a of struck) {
    const pre = aiBefore[a.id];
    expect(pre, 'the struck AI existed pre-fire').toBeTruthy();
    expect(pre.damage, 'it started the shot undamaged').toBeLessThan(0.05);
    expect(Math.hypot(pre.x - blasts[0].x, pre.y - blasts[0].y),
      'the burst landed on the struck car').toBeLessThan(50);
  }

  expect(errors, 'no uncaught errors on the tab').toEqual([]);
});
