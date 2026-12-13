// tests/cannon-probe.spec.js — §6.6 Ridge CANNON, the one ability with a
// genuine network chain, two live tabs against server.py (see
// playwright.config.js).
//
// The shooter's own sim runs the real projectile (spawnProjectile -> hit
// test -> detonate) and relays two events: 'shot' (launch state, so every
// other tab can draw the shell in flight — the server clamps it within 60 px
// of the shooter) and 'blast' (the burst, relayed with 'by' and clamped
// within BLAST_SANITY). Every other tab sees the shell fly as a visual-only
// copy ('shot' -> spawnVisualShell — it never hits anything and never
// detonates) and applies the relayed burst locally (applyBlast: a flat +0.22
// damage and a 120 px/s knockback on the decaying gk field). The shooter is
// immune twice over: send_others never relays to the sender, and applyBlast
// skips the shooter's id.
//
// Geometry: shooter (700,1000) facing east, target (850,1012) — the shell
// line passes 12 px north of the target, so a dead-centre hit (which has no
// knock direction) is geometrically impossible. Both spots sit in the open
// west field the tag probe verified clear of buildings, props and traffic.
// NOTE: never drop a car at (1000,1000) — that is the SHOPS building
// (js/world.js): collideBuildings shoves anything placed inside it ~38 px
// north, which silently skews every "spawn at the muzzle" assertion. The
// probe therefore waits for each car to come to rest after a teleport and
// measures all geometry from the settled positions, so an unexpected push
// fails loudly (position guard) instead of corrupting the numbers.
//
// The rival tab instruments spawnVisualShell, updateProjectiles and
// applyBlast with recording wrappers (the same injection style as the gust
// probe's gustList), so every assertion is deterministic — no polling races
// against the shell's 0.4 s lifetime or the gk field's exp(-3.5 dt) decay.
//
// Headless Chromium keeps every page "visible" with rAF running (verified),
// so both tabs simulate physics and sync state simultaneously.
const { test, expect } = require('@playwright/test');
const { startDedicatedServer, stopDedicatedServer } = require('./dedicated-server');

test.setTimeout(240_000);

// The probe asserts world isolation (no stranger can intercept the shell or
// sit inside the blast), so it runs against a private server instance — on
// the shared suite server the isolation wait can never succeed while other
// tests' tabs are legitimately connected. See tests/dedicated-server.js.
// 240 s: the game-time flight sampling stretches a lot under parallel load
// (37 s standalone, ~100 s typical, >150 s on a busy machine).
const DEDICATED_PORT = 8231;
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

async function placeCar(page, x, y) {
  await page.evaluate(({ x, y }) => {
    const l = window.dustValley.scene.scenes[0].locals[0];
    const p = l.player;
    p.container.x = x;
    p.container.y = y;
    p.heading = Math.PI / 2; // facing east, down the lane
    p.vx = 0;
    p.vy = 0;
  }, { x, y });
}

// A teleport can be corrected by the sim (collision push-out, server
// separation). Wait until the car holds still — sub-pixel across a >=250 ms
// window — then report where it actually settled. All probe geometry is
// measured from these values, never from the requested spot.
async function settleCar(page) {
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
  }, null, { timeout: 10000 });
  return page.evaluate(() => {
    const p = window.dustValley.scene.scenes[0].locals[0].player;
    return { x: p.container.x, y: p.container.y };
  });
}

async function whoAmI(page) {
  return page.evaluate(() => {
    const l = window.dustValley.scene.scenes[0].locals[0];
    return { id: l.net.playerId, name: l.net.name };
  });
}

test('cannon probe: shot relay, visual shell flight, blast damage + knockback, shooter immunity, server clamp, far-witness radius', async ({ page, context }) => {
  const rival = await context.newPage();
  const errors = [];
  for (const [tag, p] of [['host', page], ['rival', rival]]) {
    p.on('pageerror', (e) => errors.push(`${tag} pageerror: ${e.message}`));
    p.on('console', (m) => {
      if (m.type() === 'error' && !m.text().includes('favicon')) errors.push(`${tag} console: ${m.text()}`);
    });
  }

  // ---- join both tabs (staggered: two handshakes at once flake) ----
  await joinGame(page, 'CannonHost');
  await joinGame(rival, 'CannonRival');
  await waitPlaying(page);
  await waitPlaying(rival);

  // each tab drives its own single local seat
  expect(await page.evaluate(() => window.dustValley.scene.scenes[0].locals.length)).toBe(1);
  expect(await rival.evaluate(() => window.dustValley.scene.scenes[0].locals.length)).toBe(1);

  const host = await whoAmI(page);
  const riv = await whoAmI(rival);
  expect(host.id, 'host has a player id').toBeTruthy();
  expect(riv.id, 'rival has a player id').toBeTruthy();

  // world quiescence first: every tab counts as a remote on the other, so
  // === 1 means this pair is the whole world and no stranger can intercept
  // the shell or sit inside the blast
  for (const p of [page, rival]) {
    await p.waitForFunction(
      () => window.dustValley.scene.scenes[0].remotes.playerCount === 1,
      null, { timeout: 60000 },
    );
  }

  // ---- instrument the rival tab ----
  // spawnVisualShell wrapper: record the launch state as delivered AND keep
  // the live projectile object, so the flight can be sampled at leisure.
  // applyBlast wrapper: snapshot the local car's damage + gk the instant the
  // knock lands — before updatePlayer's decay gets a single frame in.
  await rival.evaluate(() => {
    window.__shells = [];
    // Game-time clock: updateProjectiles runs once per scene frame with the
    // loop's dt, and the shell's travelled advances by |v|*dt with that same
    // dt — so sampling per game frame measures the synced path exactly, no
    // matter how slowly the headless page simulates (5-20 fps with dt clamped
    // to 50 ms makes real-time flight measurements read ~30-50% of 600 px/s
    // even though the synced path is pixel-perfect).
    window.__gameT = 0;
    const origSpawn = window.spawnVisualShell;
    window.spawnVisualShell = function (scene, x, y, vx, vy) {
      const n = scene.projectiles.length;
      const r = origSpawn(scene, x, y, vx, vy);
      const pr = scene.projectiles[n];
      window.__shells.push({
        spawnX: x, spawnY: y, spawnVx: vx, spawnVy: vy,
        pr, samples: [],
      });
      return r;
    };
    const origUP = window.updateProjectiles;
    window.updateProjectiles = function (scene, dt) {
      window.__gameT += dt;
      const r = origUP.apply(this, arguments);
      // after the update: travelled and gameT both include this frame's dt,
      // so every consecutive sample pair of one shell reads |v| exactly
      for (const s of window.__shells) {
        if (scene.projectiles.indexOf(s.pr) !== -1) {
          s.samples.push({ travelled: s.pr.travelled, gameT: window.__gameT });
        }
      }
      return r;
    };
    window.__blastSnap = null;
    const origBlast = window.applyBlast;
    window.applyBlast = function (scene, x, y, byId, ownerLocal) {
      const r = origBlast(scene, x, y, byId, ownerLocal);
      const l = scene.locals[0];
      window.__blastSnap = {
        x, y, byId,
        gkx: l.player.gkx || 0,
        gky: l.player.gky || 0,
        damage: l.roster[l.current].damage,
        carX: l.player.container.x,
        carY: l.player.container.y,
      };
      return r;
    };
  });

  // ---- the shooter switches to Ridge at the mechanic (the shop gate) ----
  await page.evaluate(() => {
    const l = window.dustValley.scene.scenes[0].locals[0];
    const p = l.player;
    p.container.x = INTERACT.mechanic.x;
    p.container.y = INTERACT.mechanic.y;
    p.vx = 0;
    p.vy = 0;
  });
  // wait for the shop gate itself (nearMech && speed <= 45), then press until
  // the shop takes it: a press queued on a frame where the gate is not open
  // yet is drained by the !canSwitch branch in handleServiceStops, so a
  // single blind press races the game loop
  await page.waitForFunction(() => {
    const l = window.dustValley.scene.scenes[0].locals[0];
    const p = l.player;
    return Math.hypot(p.container.x - INTERACT.mechanic.x,
                      p.container.y - INTERACT.mechanic.y) < INTERACT.mechanic.r
      && (p.speed || 0) <= 45;
  }, null, { timeout: 10000 });
  for (let i = 0; i < 10; i++) {
    // key 4 selects Ridge in the shop (ROSTER index 3)
    await page.evaluate(() => {
      DustKeys.setVirtual(0, 'car4', true);
      DustKeys.setVirtual(0, 'car4', false);
    });
    await page.waitForTimeout(120);
    if (await page.evaluate(() => window.dustValley.scene.scenes[0].locals[0].current) === 3) break;
  }
  const sel = await page.evaluate(() => {
    const l = window.dustValley.scene.scenes[0].locals[0];
    return { current: l.current, texture: l.player.sprite.texture.key };
  });
  expect(sel).toEqual({ current: 3, texture: 'car_ridge' });

  // the server must see car_ridge before the shot means anything
  await rival.waitForFunction(
    (want) => {
      const row = window.dustValley.scene.scenes[0].remotes.row(want);
      return !!(row && row.car === 'car_ridge');
    },
    host.id, { timeout: 30000 },
  );

  // ---- line the shot up ----
  // settle each car where it is asked to be; the guards fail loudly if the
  // sim shoved either one (buildings, props, traffic, server separation)
  await placeCar(page, 700, 1000);
  const S = await settleCar(page);
  expect(Math.hypot(S.x - 700, S.y - 1000), 'shooter held its spot').toBeLessThan(3);
  await placeCar(rival, 850, 1012);
  const T = await settleCar(rival);
  expect(Math.hypot(T.x - 850, T.y - 1012), 'target held its spot').toBeLessThan(3);
  await rival.evaluate(() => {
    const p = window.dustValley.scene.scenes[0].locals[0].player;
    p.abilityActive = 0;
    p.abilityCd = 0;
  });

  // both server rows must agree with the settled cars before firing: the
  // shooter's hit test reads the target's synced row, and the server clamps
  // the shot against its own view of the shooter's position. 30 s, not 10:
  // under 4-worker suite load a stalled rAF delays both the relay send and
  // the row render, and this row-sync wait was the suite's tightest flake
  // window (the far-witness twin below follows the same rule).
  await rival.waitForFunction(
    ({ hostId, rivId, tx, ty }) => {
      const s = window.dustValley.scene.scenes[0];
      const a = s.remotes.row(hostId);
      const b = s.remotes.row(rivId);
      return !!(a && b
        && Math.hypot(a.x - 700, a.y - 1000) < 8
        && Math.hypot(b.x - tx, b.y - ty) < 8);
    },
    { hostId: host.id, rivId: riv.id, tx: T.x, ty: T.y }, { timeout: 30000 },
  );

  // ---- fire (retry: keep tapping until the shot actually goes out — the
  // one-shot press queues fine, but a slow relay frame shouldn't fail the
  // whole probe; each retry waits only 2 s for the first shell) ----
  const shellCount = await rival.evaluate(() => window.__shells.length);
  for (let i = 0; ; i++) {
    await page.evaluate(() => {
      DustKeys.setVirtual(0, 'ability', true);
      DustKeys.setVirtual(0, 'ability', false);
    });
    try {
      await rival.waitForFunction(
        (n) => window.__shells.length > n,
        shellCount, { timeout: 2000 },
      );
      break;
    } catch (e) {
      if (i >= 4) throw e;
    }
  }

  // ---- the rival tab sees the shell in flight ----
  await rival.waitForFunction(
    () => window.__shells.length > 0,
    null, { timeout: 10000 },
  );
  const shell0 = await rival.evaluate(() => window.__shells[0]);
  // the relayed launch state: the muzzle sits 20 px ahead of the shooter's
  // nose (facing east), the shell flies the shooter's lane at 600 px/s
  expect(shell0.spawnX, 'shell spawns at the muzzle').toBeCloseTo(S.x + 20, 0);
  expect(shell0.spawnY, 'shell spawns on the shooter\'s lane').toBeCloseTo(S.y, 0);
  expect(shell0.spawnVx, 'shell speed syncs').toBeCloseTo(600, 0);
  expect(shell0.spawnVy, 'the lane is dead level').toBeCloseTo(0, 0);

  // ---- the shell actually flies, at the synced speed ----
  // sampled per game frame (see the updateProjectiles wrapper): every
  // consecutive sample pair must read the synced 600 px/s — the check is
  // fps-independent, so a throttled headless page can't skew it
  await rival.waitForFunction(
    () => {
      const s = window.__shells[0];
      return !!s && (s.samples.length >= 5 || s.pr.travelled >= 235);
    },
    null, { timeout: 20000 },
  );
  const flight = await rival.evaluate(() => window.__shells[0].samples);
  const speeds = [];
  for (let i = 1; i < flight.length; i++) {
    const dT = flight[i].travelled - flight[i - 1].travelled;
    const dt = flight[i].gameT - flight[i - 1].gameT;
    if (dT > 0.5 && dt > 0) speeds.push(dT / dt);
  }
  expect(speeds.length, 'the synced path was sampled across its flight')
    .toBeGreaterThan(3);
  for (const s of speeds) {
    expect(s, 'every flight sample flies at the synced 600 px/s')
      .toBeGreaterThan(540);
    expect(s, '...and never exceeds the forged-shot clamp ceiling')
      .toBeLessThan(660);
  }
  // and it flies out to its full range — the visual shell only despawns at
  // 240 px, so a last sample past 200 px proves it never stalled en route
  expect(flight[flight.length - 1].travelled,
    'the shell flew most of its 240 px range').toBeGreaterThan(200);

  // ---- the burst lands on the target ----
  // relayed burst: generous window — the relay round trip + the rival's rAF
  // both stretch under suite load (same rule as the row-sync waits)
  await rival.waitForFunction(
    () => window.__blastSnap !== null,
    null, { timeout: 25000 },
  );
  const snap = await rival.evaluate(() => window.__blastSnap);
  expect(snap.byId, 'the blast is credited to the shooter').toBe(host.id);
  expect(snap.damage, 'the target took cannon damage').toBeCloseTo(0.22, 2);
  // the knock is a full 120 px/s impulse pointing straight away from the
  // burst — the target sits just south-east of the detonation (the shell
  // crosses its hitbox 12 px above centre), so the push is east + a little
  // south. Direction checks run against the car's real position at burst
  // time; the magnitude floors assume that east-ish geometry.
  const ax = snap.carX - snap.x;
  const ay = snap.carY - snap.y;
  const al = Math.hypot(ax, ay);
  const gl = Math.hypot(snap.gkx, snap.gky);
  expect(gl, 'the knock is a full 120 px/s impulse').toBeGreaterThan(100);
  expect(
    Math.abs(snap.gkx * ay - snap.gky * ax) / (gl * al),
    'the knock points away from the burst (parallel)',
  ).toBeLessThan(0.01);
  expect(snap.gkx * ax + snap.gky * ay, 'the knock points away from the burst (same side)').toBeGreaterThan(0);
  expect(snap.gkx, 'pushed east, downrange').toBeGreaterThan(60);
  expect(snap.gky, 'pushed south, away from the shell line').toBeGreaterThan(15);

  // the cosmetic copy expires at range and never detonates locally: the
  // real burst already happened on the shooter's client and arrived as a
  // relay, so the rival's projectile list is empty by now
  await rival.waitForTimeout(500);
  expect(
    await rival.evaluate(() => window.dustValley.scene.scenes[0].projectiles.length),
    'the visual shell faded at range without a local burst',
  ).toBe(0);

  // ---- the shooter is immune ----
  // send_others never relays to the sender, and applyBlast would skip the
  // shooter's id anyway — either way the shooter's car sits untouched
  const shooterState = await page.evaluate(() => {
    const l = window.dustValley.scene.scenes[0].locals[0];
    return {
      damage: l.roster[l.current].damage,
      gkx: l.player.gkx || 0,
      gky: l.player.gky || 0,
    };
  });
  expect(shooterState.damage, 'the shooter took no damage').toBe(0);
  expect(shooterState.gkx, 'the shooter took no knock').toBe(0);
  expect(shooterState.gky, 'the shooter took no knock').toBe(0);

  // ---- the server clamps a forged shot (§6.6 anti-cheat) ----
  // a 'shot' claiming an origin 2 km away and a 5000 px/s velocity must come
  // back clamped to 60 px from the shooter and +/-900 px/s
  await page.evaluate(() => {
    const l = window.dustValley.scene.scenes[0].locals[0];
    l.net.sendShot(3000, 2000, 5000, -5000);
  });
  await rival.waitForFunction(
    () => window.__shells.length > 1,
    null, { timeout: 5000 },
  );
  const shell2 = await rival.evaluate(() => window.__shells[1]);
  const forgedDist = Math.hypot(shell2.spawnX - S.x, shell2.spawnY - S.y);
  expect(forgedDist, 'the origin clamps to 60 px from the shooter').toBeGreaterThan(40);
  expect(forgedDist, 'nowhere near the forged (3000,2000)').toBeLessThan(80);
  expect(shell2.spawnX, 'clamped toward the forged bearing (east)').toBeGreaterThan(S.x + 40);
  expect(shell2.spawnVx, 'velocity clamps to +900').toBeCloseTo(900, 0);
  expect(shell2.spawnVy, 'velocity clamps to -900').toBeCloseTo(-900, 0);

  // ---- a far witness takes nothing (§6.6 rework) ----
  // The old blast hurt every car within 350 px of the burst; the reworked
  // burst only touches what the ball itself reached (BLAST_R 40). Re-fire
  // down the same lane and park the rival far downrange: the shell expires
  // at its 240 px range, so the burst lands ~190 px short of the witness —
  // well inside the OLD radius, far outside the new one. The witness must
  // come away clean: no damage, no knock.
  await page.evaluate(() => {
    const l = window.dustValley.scene.scenes[0].locals[0];
    const p = l.player;
    p.container.x = 700;
    p.container.y = 1000;
    p.heading = Math.PI / 2;
    p.vx = 0;
    p.vy = 0;
    p.abilityCd = 0;
    p.abilityActive = 0;
  });
  const S2 = await settleCar(page);
  expect(Math.hypot(S2.x - 700, S2.y - 1000), 'shooter held its spot (2)').toBeLessThan(3);
  await placeCar(rival, 1150, 1000);
  const W = await settleCar(rival);
  expect(Math.hypot(W.x - 1150, W.y - 1000), 'witness held its spot').toBeLessThan(3);
  const dmgBefore = await rival.evaluate(() => {
    const l = window.dustValley.scene.scenes[0].locals[0];
    l.player.abilityActive = 0;
    return l.roster[l.current].damage;
  });
  await rival.evaluate(() => { window.__blastSnap = null; });

  // both server rows must agree with the settled cars before the shot
  await rival.waitForFunction(
    ({ hostId, rivId, wx, wy }) => {
      const s = window.dustValley.scene.scenes[0];
      const a = s.remotes.row(hostId);
      const b = s.remotes.row(rivId);
      return !!(a && b
        && Math.hypot(a.x - 700, a.y - 1000) < 8
        && Math.hypot(b.x - wx, b.y - wy) < 8);
    },
    { hostId: host.id, rivId: riv.id, wx: W.x, wy: W.y }, { timeout: 30000 },
  );

  const shells2 = await rival.evaluate(() => window.__shells.length);
  for (let i = 0; ; i++) {
    await page.evaluate(() => {
      DustKeys.setVirtual(0, 'ability', true);
      DustKeys.setVirtual(0, 'ability', false);
    });
    try {
      await rival.waitForFunction(
        (n) => window.__shells.length > n,
        shells2, { timeout: 2000 },
      );
      break;
    } catch (e) {
      if (i >= 4) throw e;
    }
  }

  await rival.waitForFunction(
    () => window.__blastSnap !== null,
    null, { timeout: 25000 },
  );
  const snap2 = await rival.evaluate(() => window.__blastSnap);
  expect(snap2.damage, 'the far witness took no damage').toBeCloseTo(dmgBefore, 2);
  expect(Math.hypot(snap2.gkx, snap2.gky), 'the far witness took no knock')
    .toBeLessThan(5);
  const burstToWitness = Math.hypot(snap2.x - W.x, snap2.y - W.y);
  expect(burstToWitness, 'the burst sat inside the OLD 350 px radius')
    .toBeLessThan(364);
  expect(burstToWitness, '...and outside the new 40 px one').toBeGreaterThan(40);

  expect(errors).toEqual([]);
});