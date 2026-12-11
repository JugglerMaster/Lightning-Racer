// tests/flight-probe.spec.js — §9 Blaze flight probe, two live tabs against
// their own server.py instance (like cannon/tag/gust — see dedicated-server.js):
// the fuel probe's aidev hook drains every AI car on the shared suite server
// toward the gas pump, and the pump apron sits ~70 px inside this probe's
// 450 px keep-out corridor at (1340, 850) — on the shared world AI traffic can
// park in the corridor for longer than waitAiClear's window under load.
//
// Covers PLAN §9's verification list end to end:
//   - roster length 6, key 6 selects Blaze (through the mechanic gate)
//   - flight arc: sprite scales up, shadow detaches/fades, lands home
//   - wings: the baked wing pair rides local + remote Blaze mid-arc and is
//     gone on landing
//   - flying on dirt: sand never touches a flying car's top speed
//   - driving Blaze into a parked car mid-flight: zero crash damage, passes
//     through (collideCars is phase-gated)
//   - immunities: gust push / cannon blast / Boulder spin all skip a flying
//     car (direct calls; the network chain is proven by the remote tint)
//   - map walls stay solid (clampToWorld holds, no crash damage)
//   - landing on the fountain / a parked car nudges out, never traps
//   - presses during flight are discarded (the cooldown eats the edge)
//   - remote Blaze: pale-orange tint + the proxy's own scale ramp
//
// Headless Chromium keeps every page "visible" with rAF running (verified),
// so both tabs simulate physics simultaneously.
const { test, expect } = require('@playwright/test');
const { startDedicatedServer, stopDedicatedServer } = require('./dedicated-server');

const DEDICATED_PORT = 8236;

// 240 s: two tabs x (joinGame <= 40 s + waitPlaying <= 60 s) plus the flight
// phases; the join windows also ride out a dropout/reconnect cycle under
// suite load (see waitPlaying)
test.setTimeout(240_000);

let dedicated;

test.beforeAll(async () => {
  dedicated = await startDedicatedServer(DEDICATED_PORT);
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
  // the join handshake's welcome is processed synchronously with net.joined,
  // so this resolves the instant joinGame does — a timeout here means the
  // handshake stalled or the listener threw, so surface the page's own view
  // of it instead of a bare waitForFunction message.
  // 60 s, not 45: under 4-worker load the server's aiohttp heartbeat can
  // close a healthy-but-starved socket (the client's pong sits unread in the
  // buffer while the event loop is blocked); net.js reconnects 1.8 s after
  // the close and re-joins, landing back on 'playing' — the window has to
  // cover that whole cycle.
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

// flight-visuals recorder on the shooter tab: peak sprite scale, deepest
// shadow fade/detachment, and the flying flag — sampled every rAF
async function installFlightSampler(page) {
  await page.evaluate(() => {
    // base = the sprite's footprint scale (1 / bake scale); every scale
    // assertion below is relative to it, so the probe survives the baked
    // car textures being stored at 4x the world grid
    window.__flight = { base: CAR_BASE_SCALE, scaleMax: 0, alphaMin: 1, shadowMax: 0, flyingSeen: false };
    window.__frames = 0;
    const samp = () => {
      window.__frames += 1; // game-frame counter: the rAF loop ticks once per frame
      const g = window.dustValley;
      const s = g && g.scene && g.scene.scenes[0];
      if (s && s.locals && s.locals[0]) {
        const p = s.locals[0].player;
        window.__flight.scaleMax = Math.max(window.__flight.scaleMax, p.sprite.scaleX);
        window.__flight.alphaMin = Math.min(window.__flight.alphaMin, p.shadow.alpha);
        window.__flight.shadowMax = Math.max(
          window.__flight.shadowMax, Math.hypot(p.shadow.x - 1, p.shadow.y - 3),
        );
        window.__flight.flyingSeen = window.__flight.flyingSeen || !!p.flying;
      }
      requestAnimationFrame(samp);
    };
    requestAnimationFrame(samp);
  });
}

// Fixed millisecond waits are fill-rate dependent: at the 1280x800 internal
// resolution the headless renderer runs well under 60 fps, and main.js clamps
// simulation dt to 0.05 s per frame — so a wall-clock wait can cover fewer
// than a frame of simulation. waitFrames(n) waits for n game frames instead
// (the sampler's rAF loop counts them) — the same clock every state read
// below ultimately advances on.
async function waitFrames(page, n) {
  const f0 = await page.evaluate(() => window.__frames || 0);
  await page.waitForFunction(
    (f) => (window.__frames || 0) >= f,
    f0 + n, { timeout: 15000 },
  );
}

// watches the victim tab's display list for the shooter's remote Blaze:
// first appearance = the car switch synced; pale-orange tint = the `ab` flag
// landed and remote.js glowed the proxy; max scale = the proxy's own arc
// ramp; wingsSeen = the proxy's baked wing pair showed up during the flight
async function installBlazeScanner(page) {
  await page.evaluate(() => {
    window.__blaze = { base: CAR_BASE_SCALE, seen: false, tintSeen: false, maxScale: 0, wingsSeen: false };
    const walk = (list) => {
      for (const o of list) {
        if (o && o.texture && o.texture.key === 'car_blaze') {
          window.__blaze.seen = true;
          window.__blaze.maxScale = Math.max(window.__blaze.maxScale, o.scaleX);
          if (o.tintTopLeft === 0xffb37a) window.__blaze.tintSeen = true;
        }
        if (o && o.texture && o.texture.key === 'blaze_wings' && o.visible) {
          window.__blaze.wingsSeen = true;
        }
        if (o && o.list && o.list.length) walk(o.list);
      }
    };
    const scan = () => {
      const g = window.dustValley;
      const s = g && g.scene && g.scene.scenes[0];
      if (s) walk(s.children.list);
      requestAnimationFrame(scan);
    };
    requestAnimationFrame(scan);
  });
}

// server AI traffic must stay out of the test corridor for the driving phases
async function waitAiClear(page, x, y) {
  await page.waitForFunction(
    ([tx, ty]) => {
      const s = window.dustValley.scene.scenes[0];
      if (!s.remotes) return false;
      return s.remotes.aiDots().every((a) => Math.hypot(a.x - tx, a.y - ty) > 450);
    },
    [x, y], { timeout: 20000 },
  );
}

test('Blaze flight probe: arc, drive-over, immunities, walls, landing nudges', async ({ page, context }) => {
  const victim = await context.newPage();
  const errors = [];
  for (const [tag, p] of [['flyer', page], ['witness', victim]]) {
    p.on('pageerror', (e) => errors.push(`${tag} pageerror: ${e.message}`));
    p.on('console', (m) => {
      if (m.type() === 'error' && !m.text().includes('favicon')) errors.push(`${tag} console: ${m.text()}`);
    });
  }

  // ---- join both tabs (staggered: two handshakes at once flake) ----
  await joinGame(page, 'BlazeFlyer');
  await joinGame(victim, 'BlazeWitness');
  await waitPlaying(page);
  await waitPlaying(victim);

  // each tab drives its own single local seat
  expect(await page.evaluate(() => window.dustValley.scene.scenes[0].locals.length)).toBe(1);
  expect(await victim.evaluate(() => window.dustValley.scene.scenes[0].locals.length)).toBe(1);

  // ---- roster: sixth car is Blaze, the flight car ----
  const roster = await page.evaluate(() => ({
    len: ROSTER.length,
    keys: ROSTER.map((c) => c.key),
    blaze: ROSTER[5] && {
      name: ROSTER[5].name,
      kind: ROSTER[5].ability.kind,
      letter: ROSTER[5].ability.letter,
      cd: ROSTER[5].ability.cd,
      dur: ROSTER[5].ability.dur,
    },
  }));
  expect(roster.len).toBe(6);
  expect(roster.keys[5]).toBe('car_blaze');
  expect(roster.blaze).toEqual({ name: 'Blaze', kind: 'flight', letter: 'L', cd: 7, dur: 3 });

  // ---- instrumentation ----
  await installFlightSampler(page);
  await installBlazeScanner(victim);

  // ---- key 6 selects Blaze at the mechanic (the shop gate) ----
  await page.evaluate(() => {
    const l = window.dustValley.scene.scenes[0].locals[0];
    const p = l.player;
    p.container.x = INTERACT.mechanic.x;
    p.container.y = INTERACT.mechanic.y;
    p.vx = 0;
    p.vy = 0;
  });
  await waitFrames(page, 1); // settle: nearMech && speed <= 45
  await page.evaluate(() => {
    DustKeys.setVirtual(0, 'car6', true);
    DustKeys.setVirtual(0, 'car6', false);
  });
  await waitFrames(page, 2); // the shop gate consumes the latched press
  const sel = await page.evaluate(() => {
    const l = window.dustValley.scene.scenes[0].locals[0];
    return { current: l.current, texture: l.player.sprite.texture.key };
  });
  expect(sel.current).toBe(5);
  expect(sel.texture).toBe('car_blaze');

  // the witness tab must see the switched car arrive as a remote Blaze
  await victim.waitForFunction(
    () => window.__blaze && window.__blaze.seen,
    null, { timeout: 15000 },
  );

  // ---- phase 1: drive over a parked car — zero damage, passes through ----
  // Parked car #1 sits at (1180, 850); approach from the west on the y=850
  // line with a seeded 200 px/s and the throttle held for the whole arc.
  await waitAiClear(page, 1340, 850);
  await page.evaluate(() => {
    const l = window.dustValley.scene.scenes[0].locals[0];
    const p = l.player;
    p.container.x = 1030;
    p.container.y = 850;
    p.heading = Math.PI / 2; // facing east
    p.vx = 200;
    p.vy = 0;
    p.gkx = 0;
    p.gky = 0;
    p.abilityCd = 0;
    window.__dmg0 = l.roster[l.current].damage;
  });
  await page.evaluate(() => { DustKeys.setVirtual(0, 'up', true); });
  await page.evaluate(() => {
    DustKeys.setVirtual(0, 'ability', true);
    DustKeys.setVirtual(0, 'ability', false);
  });
  // mid-cruise: wait for the car to actually be over the parked car — a fixed
  // wall-clock wait undershoots simulation time when the renderer drops frames
  await page.waitForFunction(
    () => {
      const p = window.dustValley.scene.scenes[0].locals[0].player;
      return p.flying && p.container.x >= 1180;
    },
    null, { timeout: 20000 },
  );
  const mid = await page.evaluate(() => {
    const l = window.dustValley.scene.scenes[0].locals[0];
    const p = l.player;
    return {
      base: CAR_BASE_SCALE,
      flying: p.flying,
      scale: p.sprite.scaleX,
      shadowAlpha: p.shadow.alpha,
      shadowDist: Math.hypot(p.shadow.x - 1, p.shadow.y - 3),
      wingsUp: !!(p.wings && p.wings.visible),
      x: p.container.x,
      damage: l.roster[l.current].damage,
      dmg0: window.__dmg0,
    };
  });
  expect(mid.flying, 'flying flag up mid-arc').toBe(true);
  expect(mid.scale, 'sprite scaled up mid-cruise').toBeGreaterThan(mid.base * 1.15);
  expect(mid.shadowAlpha, 'shadow faded with altitude').toBeLessThan(0.12);
  expect(mid.shadowDist, 'shadow detached from the car').toBeGreaterThan(5);
  expect(mid.wingsUp, 'the baked wings ride the flyer mid-arc').toBe(true);
  // the drive-over happens inside the flight window, so this is the damage
  // assertion that matters: every damage path (client crash, the server's
  // relayed AI hits, gusts, blasts, spins) is gated while the flag is up
  expect(mid.damage, 'zero crash damage from the drive-over').toBe(mid.dmg0);

  // the 3 s arc + landing frame, on condition: the landing snap runs on the
  // same frame the flag drops, so polling !flying is exact (a wall-clock wait
  // covers less sim time than it looks like when the renderer drops frames)
  await page.waitForFunction(
    () => !window.dustValley.scene.scenes[0].locals[0].player.flying,
    null, { timeout: 30000 },
  );
  await page.evaluate(() => { DustKeys.setVirtual(0, 'up', false); });
  const drive = await page.evaluate(() => {
    const l = window.dustValley.scene.scenes[0].locals[0];
    const p = l.player;
    return {
      base: CAR_BASE_SCALE,
      flying: p.flying,
      scale: p.sprite.scaleX,
      shadowAlpha: p.shadow.alpha,
      wingsUp: !!(p.wings && p.wings.visible),
      x: p.container.x,
      peak: window.__flight,
    };
  });
  expect(drive.x, 'passed over the parked car at x=1180').toBeGreaterThan(1230);
  expect(drive.flying, 'back on the ground').toBe(false);
  expect(drive.scale, 'sprite snapped home').toBe(drive.base);
  expect(drive.shadowAlpha, 'shadow snapped home').toBeCloseTo(0.2, 5);
  expect(drive.wingsUp, 'wings gone the instant the arc ends').toBe(false);
  expect(drive.peak.flyingSeen).toBe(true);
  expect(drive.peak.scaleMax, 'peak scale reached the 1.25 cruise').toBeGreaterThan(drive.peak.base * 1.2);

  // the witness saw the remote Blaze glow pale orange and ramp its scale
  const remote = await victim.evaluate(() => window.__blaze);
  expect(remote.tintSeen, 'remote pale-orange tint landed').toBe(true);
  expect(remote.maxScale, 'remote proxy ran its own scale ramp').toBeGreaterThan(remote.base * 1.05);
  expect(remote.wingsSeen, 'remote proxy grew its wings mid-arc').toBe(true);

  // ---- phase 1b: flying ignores the dirt and outruns the road (§9) ----
  // Blaze parked on open sand (the (2000, 1000) field the landing phases use):
  // grounded, the sand multiplier drags his top speed down; the same car with
  // the arc flag up runs at road top speed + the flight bonus. effectiveMaxSpeed
  // is recomputed every frame by updatePlayer, so two samples a beat apart
  // settle it.
  const sand = await page.evaluate(() => {
    const l = window.dustValley.scene.scenes[0].locals[0];
    const p = l.player;
    p.container.x = 2000;
    p.container.y = 1000;
    p.vx = 0;
    p.vy = 0;
    p.gkx = 0;
    p.gky = 0;
    p.abilityCd = 0;
    p.abilityActive = 0;
    p.flying = false;
    return {
      terrain: terrainAt(2000, 1000),
      max: l.roster[l.current].maxSpeed,
      bonus: FLIGHT_SPEED_BONUS,
    };
  });
  expect(sand.terrain, 'the test field is dirt').toBe('sand');
  await waitFrames(page, 2); // a beat for the grounded effectiveMaxSpeed
  const sandGrounded = await page.evaluate(
    () => window.dustValley.scene.scenes[0].locals[0].player.effectiveMaxSpeed,
  );
  expect(sandGrounded, 'grounded on sand the sand multiplier bites').toBeLessThan(sand.max * 0.8);
  await page.evaluate(() => {
    const p = window.dustValley.scene.scenes[0].locals[0].player;
    p.abilityActive = 2;
    p.flying = true;
  });
  await waitFrames(page, 2); // a beat for the airborne effectiveMaxSpeed
  const sandFlying = await page.evaluate(
    () => window.dustValley.scene.scenes[0].locals[0].player.effectiveMaxSpeed,
  );
  expect(sandFlying, 'airborne Blaze outruns road top speed')
    .toBeCloseTo(sand.max * sand.bonus, 5);
  expect(sand.bonus, 'flight actually outruns road driving').toBeGreaterThan(1);
  await page.evaluate(() => {
    const p = window.dustValley.scene.scenes[0].locals[0].player;
    p.abilityActive = 0;
    p.flying = false;
  });

  // ---- phase 2: immunities — gust / cannon blast / spin skip a flying car ----
  // Direct calls on the flyer tab, mirroring the gust probe's phase 2: the
  // network chain is proven by phase 1's remote tint, and every check reads
  // the ability kind + abilityActive (applySpin reads the flying flag, which
  // is set by hand here so the synchronous call sees it). The gust is the
  // sustained corridor now (updateGustWind + gustList), so a synthetic Sparkle
  // source is injected through gustList and the wind run by hand.
  const immunity = await page.evaluate(() => {
    const s = window.dustValley.scene.scenes[0];
    const l = s.locals[0];
    const p = l.player;
    const car = l.roster[l.current];
    const reset = (flying) => {
      p.container.x = 2000;
      p.container.y = 1000;
      p.vx = 0;
      p.vy = 0;
      p.gkx = 0;
      p.gky = 0;
      p.spin = 0;
      p.abilityActive = flying ? 2 : 0;
      p.flying = flying;
    };
    const out = {};
    // a Sparkle 30 px behind the flyer, facing east: the same corridor the
    // network delivers. Eight 60 fps frames build a clear field.
    const origGustList = s.remotes.gustList;
    s.remotes.gustList = () => [{ id: 'probe-gust', x: 1970, y: 1000, heading: Math.PI / 2 }];
    const runWind = () => { for (let i = 0; i < 8; i++) updateGustWind(s, 1 / 60); };
    // control: an ordinary grounded car takes the wind and the blast
    reset(false);
    runWind();
    out.gustControl = { gkx: p.gkx || 0, gky: p.gky || 0 };
    const dmg0 = car.damage;
    // origin 30 px off the car: a dead-centre blast has no knock direction.
    // Knockback rides the gk impulse field (§6.6) — a raw vx/vy impulse is
    // erased by grip recomposition before the car moves, so measure gk.
    applyBlast(s, 1970, 1000, null, null);
    out.blastControl = { damage: car.damage - dmg0, knock: Math.hypot(p.gkx || 0, p.gky || 0) };
    applySpin(p, 1970, 1000);
    out.spinControl = p.spin;
    // flying: the wind, the shell and the spin all pass under
    reset(true);
    runWind();
    out.gustFlight = { gkx: p.gkx || 0, gky: p.gky || 0 };
    const dmg1 = car.damage;
    applyBlast(s, 1970, 1000, null, null);
    out.blastFlight = { damage: car.damage - dmg1, knock: Math.hypot(p.gkx || 0, p.gky || 0) };
    applySpin(p, 1970, 1000);
    out.spinFlight = p.spin;
    // restore a clean grounded state
    reset(false);
    car.damage = dmg0;
    p.container.x = 2000;
    p.container.y = 1000;
    s.remotes.gustList = origGustList;
    return out;
  });
  expect(immunity.gustControl.gkx, 'control push landed').toBeGreaterThan(40);
  expect(immunity.gustControl.gky, 'the corridor push is forward').toBeCloseTo(0, 5);
  expect(immunity.blastControl.damage, 'control took cannon damage').toBeCloseTo(0.22, 5);
  expect(immunity.blastControl.knock, 'control took cannon knockback').toBeGreaterThan(100);
  expect(immunity.spinControl, 'control spun out').toBeGreaterThan(0);
  expect(immunity.gustFlight.gkx, 'flying ignored the gust').toBe(0);
  expect(immunity.gustFlight.gky).toBe(0);
  expect(immunity.blastFlight.damage, 'flying ignored the blast').toBe(0);
  expect(immunity.blastFlight.knock, 'flying took no knockback').toBe(0);
  expect(immunity.spinFlight, 'flying ignored the spin').toBe(0);

  // ---- phase 3: map walls stay solid mid-flight ----
  // West wall, facing into it with a seeded 300 px/s: clampToWorld holds the
  // position every frame and crash() early-returns, so the car pins itself to
  // the wall without a scratch. Samples taken mid-arc (the only window where
  // server AI hits can't matter — a landed car near the ring is fair game);
  // the car is then teleported to open sand before the landing frame so no
  // post-landing contact can muddy the damage check.
  await page.evaluate(() => {
    const l = window.dustValley.scene.scenes[0].locals[0];
    const p = l.player;
    p.container.x = WORLD.wall + 14 + 60;
    p.container.y = 1200;
    p.heading = -Math.PI / 2; // facing west, into the wall
    p.vx = -300;
    p.vy = 0;
    p.abilityCd = 0;
    window.__dmg1 = l.roster[l.current].damage;
  });
  await page.evaluate(() => { DustKeys.setVirtual(0, 'up', true); });
  await page.evaluate(() => {
    DustKeys.setVirtual(0, 'ability', true);
    DustKeys.setVirtual(0, 'ability', false);
  });
  // wall reached inside the 0.4 s climb — poll the clamp, not the clock
  await page.waitForFunction(
    () => {
      const p = window.dustValley.scene.scenes[0].locals[0].player;
      return p.flying && p.container.x <= WORLD.wall + 14.5;
    },
    null, { timeout: 15000 },
  );
  const wallMid = await page.evaluate(() => {
    const l = window.dustValley.scene.scenes[0].locals[0];
    return {
      flying: l.player.flying,
      x: l.player.container.x,
      damage: l.roster[l.current].damage,
      dmg1: window.__dmg1,
      clamp: WORLD.wall + 14,
    };
  });
  expect(wallMid.flying, 'still airborne at the wall').toBe(true);
  expect(wallMid.x, 'held at the wall clamp').toBeCloseTo(wallMid.clamp, 0);
  expect(wallMid.damage, 'wall contact mid-flight dealt no damage').toBe(wallMid.dmg1);
  // still flying at 2.7 s, into the settle: poll the arc clock's last 0.4 s
  await page.waitForFunction(
    () => {
      const p = window.dustValley.scene.scenes[0].locals[0].player;
      return p.flying && p.abilityActive > 0 && p.abilityActive <= 0.4;
    },
    null, { timeout: 20000 },
  );
  const wallLate = await page.evaluate(() => {
    const l = window.dustValley.scene.scenes[0].locals[0];
    const out = {
      flying: l.player.flying,
      x: l.player.container.x,
      damage: l.roster[l.current].damage,
      dmg1: window.__dmg1,
      clamp: WORLD.wall + 14,
    };
    // clear of the ring before the landing frame: open sand, no objects
    l.player.container.x = 2000;
    l.player.container.y = 1000;
    return out;
  });
  expect(wallLate.flying, 'wall hold survives the settle').toBe(true);
  expect(wallLate.x, 'never left the world').toBeGreaterThanOrEqual(wallLate.clamp - 1);
  expect(wallLate.damage, 'no wall damage through the whole arc').toBe(wallLate.dmg1);
  await page.evaluate(() => { DustKeys.setVirtual(0, 'up', false); });
  await page.waitForTimeout(500); // landing frame on open sand

  // ---- phase 4: landing nudges — fountain basin and a parked car ----
  const fountain = await page.evaluate(() => {
    const s = window.dustValley.scene.scenes[0];
    const l = s.locals[0];
    const p = l.player;
    p.abilityActive = 0;
    p.flying = false;
    p.abilityCd = 0;
    p.container.x = FOUNTAIN.x;
    p.container.y = FOUNTAIN.y;
    p.vx = 0;
    p.vy = 0;
    window.__dmg2 = l.roster[l.current].damage;
    // take off over the basin, then drop the arc short: the landing frame
    // resolves the nudge (the flying flag carries one frame)
    p.abilityActive = 2;
    p.flying = true;
    return { fx: FOUNTAIN.x, fy: FOUNTAIN.y, fr: FOUNTAIN.r, radius: p.radius };
  });
  // one frame of flight over the basin — poll the arc clock ticking down
  await page.waitForFunction(
    () => {
      const p = window.dustValley.scene.scenes[0].locals[0].player;
      return p.flying && p.abilityActive < 2;
    },
    null, { timeout: 15000 },
  );
  await page.evaluate(() => {
    const l = window.dustValley.scene.scenes[0].locals[0];
    l.player.abilityActive = 0; // landing frame next tick
  });
  // landing frame: the nudge resolves on the same tick the flag drops
  await page.waitForFunction(
    () => !window.dustValley.scene.scenes[0].locals[0].player.flying,
    null, { timeout: 15000 },
  );
  const fOut = await page.evaluate(() => {
    const l = window.dustValley.scene.scenes[0].locals[0];
    const p = l.player;
    return {
      d: Math.hypot(p.container.x - FOUNTAIN.x, p.container.y - FOUNTAIN.y),
      fr: FOUNTAIN.r,
      radius: p.radius,
      flying: p.flying,
      damage: l.roster[l.current].damage,
      dmg2: window.__dmg2,
    };
  });
  expect(fOut.flying).toBe(false);
  expect(fOut.d, 'nudged out of the basin, never trapped').toBeGreaterThanOrEqual(fOut.fr + fOut.radius - 0.5);
  expect(fOut.damage, 'the nudge deals no damage').toBe(fOut.dmg2);

  // parked car: relocate parked #1 under the landing spot, drop the arc,
  // assert the push-out past the far side, then put it back
  await page.evaluate(() => {
    const s = window.dustValley.scene.scenes[0];
    const l = s.locals[0];
    const p = l.player;
    const parked = s.parked[0];
    window.__parked0 = { x: parked.x, y: parked.y };
    parked.x = 2000;
    parked.y = 1030;
    p.container.x = 2005;
    p.container.y = 1030;
    p.vx = 0;
    p.vy = 0;
    p.abilityCd = 0;
    window.__dmg3 = l.roster[l.current].damage;
    p.abilityActive = 2;
    p.flying = true;
  });
  // one frame of flight over the parked car, then the landing frame
  await page.waitForFunction(
    () => {
      const p = window.dustValley.scene.scenes[0].locals[0].player;
      return p.flying && p.abilityActive < 2;
    },
    null, { timeout: 15000 },
  );
  await page.evaluate(() => {
    window.dustValley.scene.scenes[0].locals[0].player.abilityActive = 0;
  });
  // landing frame: the nudge resolves on the same tick the flag drops
  await page.waitForFunction(
    () => !window.dustValley.scene.scenes[0].locals[0].player.flying,
    null, { timeout: 15000 },
  );
  const carOut = await page.evaluate(() => {
    const s = window.dustValley.scene.scenes[0];
    const l = s.locals[0];
    const p = l.player;
    const parked = s.parked[0];
    const out = {
      d: Math.hypot(p.container.x - parked.x, p.container.y - parked.y),
      flying: p.flying,
      damage: l.roster[l.current].damage,
      dmg3: window.__dmg3,
    };
    parked.x = window.__parked0.x;
    parked.y = window.__parked0.y;
    return out;
  });
  expect(carOut.flying).toBe(false);
  // push-out radius: parked r+6 (20) + player radius (14) + 4 = 38 px
  expect(carOut.d, 'nudged past the parked car, never trapped').toBeGreaterThanOrEqual(34);
  expect(carOut.damage, 'the nudge deals no damage').toBe(carOut.dmg3);

  // ---- phase 5: presses during flight are discarded ----
  await page.evaluate(() => {
    const l = window.dustValley.scene.scenes[0].locals[0];
    const p = l.player;
    p.abilityCd = 0;
    p.abilityActive = 0;
  });
  await page.evaluate(() => {
    DustKeys.setVirtual(0, 'ability', true);
    DustKeys.setVirtual(0, 'ability', false);
  });
  // 0.3 s into the 3 s arc (cooldown ~6.7): poll the arc clock ticking down
  await page.waitForFunction(
    () => {
      const p = window.dustValley.scene.scenes[0].locals[0].player;
      return p.flying && p.abilityActive <= 2.7;
    },
    null, { timeout: 15000 },
  );
  await page.evaluate(() => {
    DustKeys.setVirtual(0, 'ability', true);
    DustKeys.setVirtual(0, 'ability', false);
  });
  const press = await page.evaluate(() => {
    const l = window.dustValley.scene.scenes[0].locals[0];
    const p = l.player;
    return { cd: p.abilityCd, active: p.abilityActive };
  });
  expect(press.cd, 'second press did not reset the cooldown').toBeLessThan(6.9);
  expect(press.active, 'second press did not re-fire the arc').toBeLessThanOrEqual(2.8);

  expect(errors).toEqual([]);
});