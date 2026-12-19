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
//   - flying on dirt: the sand multiplier never bites a flying car's top
//     speed (measured with actual speed — see the §50 note below)
//   - driving Blaze into a parked car mid-flight: zero crash damage, passes
//     through (collideCars is phase-gated)
//   - immunities: gust push / cannon blast / Boulder spin all skip a flying
//     car (direct calls; the network chain is proven by the remote tint)
//   - map walls stay solid (clamp_to_world is not phase-gated; crash()
//     early-returns while flying, so the wall contact deals no damage)
//   - landing on the fountain / a parked car nudges out, never traps
//   - presses during flight are discarded (the cooldown eats the edge —
//     mid-arc a second press must not reset abilityCd nor re-fire the arc)
//   - remote Blaze: pale-orange tint + the proxy's own scale ramp
//
// §50 migration (admin channel): the server sim owns car state online, so the
// old client-side placement writes (p.container.x/y, p.heading, p.vx/p.vy,
// p.abilityCd) and the fake arc flags (p.abilityActive = 2; p.flying = true)
// are inert here — placement goes through the marshal channel (admin login +
// ack-waiting teleport; the dedicated server carries ADMIN_PASSWORD), the car
// switch rides the car6 input key at the mechanic (the sim gates switches
// server-side on nearMech && speed <= 45), and every assertion reads
// server-authoritative state instead of client physics:
//   - positions come off the seat's raw snapshot row (no render lerp);
//   - the flight arc is the real 3 s sim arc (tools/sim.py trigger_ability +
//     resolve_flight_landing): the hover phases hold no throttle so the car
//     stays over the landing target and the landing nudge resolves exactly
//     like the offline test's short-dropped arcs;
//   - the arc clock is not mirrored (the row carries the ab/fly bits and the
//     ability cooldown, not abilityActive's float), so "how far into the arc"
//     is read off the mirrored abilityCd (ac): cd starts at 7 on the press and
//     ticks down, so ac <= 4.4 means ≥ 2.6 s into the 3 s arc;
//   - the sand-top-speed proof is actual speed (effectiveMaxSpeed is offline
//     client math in updatePlayer that the sim never mirrors): grounded on
//     sand Blaze plateaus at maxSpeed * sandSpeed (198 px/s), airborne he runs
//     at maxSpeed * FLIGHT_SPEED_BONUS (429 px/s) regardless of terrain;
//   - the ability cooldown is sim-authoritative: every phase waits the
//     mirrored ac out instead of zeroing it (a press while ac > 0 is eaten
//     silently — consume_press is unconditional and trigger_ability refuses).
// Phase 2 (the immunities) stays a hand-run synchronous block: it calls the
// client's own updateGustWind / applyBlast / applySpin inside one evaluate,
// and no server tick can interleave mid-evaluate, so the client gate code is
// still exercised directly even online.
//
// Headless Chromium keeps every page "visible" with rAF running (verified),
// so both tabs simulate physics simultaneously.
const { test, expect } = require('@playwright/test');
const { startDedicatedServer, stopDedicatedServer } = require('./dedicated-server');

test.setTimeout(240_000);

// Phase 1's corridor and phase 1b's field need AI traffic out of the way
// (the drive-over and the grounded speed run happen on the ground); the
// fuel probe's errand traffic can't exist here — AI fuel starts at 1.0 and
// the first refuel trigger is ~92 s away. ADMIN_PASSWORD unlocks the marshal
// channel the flyer places its car through.
const DEDICATED_PORT = 8236;
const ADMIN_PASSWORD = 'flight-probe';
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

// Ack-waiting marshal teleport (gust/cannon/ramp-probe pattern). spot is
// {x, y} or {landmark}; heading and speed are optional — speed seeds the
// landing momentum along the heading (it never re-aims), so a probe can kick
// a car off without driving it there.
async function adminTeleport(page, spot, heading, speed) {
  const id = await page.evaluate(
    () => window.dustValley.scene.scenes[0].locals[0].net.playerId,
  );
  await page.evaluate(({ id, spot, heading, speed }) => {
    window.__cmdMark = (window.__acks || []).length;
    const cmd = { t: 'admin', cmd: 'teleport', target: id };
    if (spot.landmark) cmd.landmark = spot.landmark;
    else { cmd.x = spot.x; cmd.y = spot.y; }
    if (heading !== null && heading !== undefined) cmd.heading = heading;
    if (speed !== null && speed !== undefined) cmd.speed = speed;
    window.DustNet.sendRaw(cmd);
  }, { id, spot, heading, speed });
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

// State read straight off the seat's raw snapshot row: positions are the
// sim's (no render lerp), damage is the mirrored gauge, and the ability bits
// are the flags the row carries. The local mirror's abilityActive is a 0.1/0
// stub of the ab bit — the row is the only place the sim's real numbers show
// up, and even it carries no abilityActive float (just ab/fly/ac).
async function rowState(page) {
  return page.evaluate(() => {
    const s = window.dustValley.scene.scenes[0];
    const l = s.locals[0];
    const row = s.remotes.row(l.net.playerId);
    const p = l.player;
    return {
      x: row ? row.x : p.container.x,
      y: row ? row.y : p.container.y,
      speed: row ? row.speed : (p.speed || 0),
      terrain: row ? row.terrain : p.terrain,
      dmg: row ? row.dmg : (l.roster[l.current].damage || 0),
      ab: row ? !!row.ab : false,
      fly: row ? !!row.fly : false,
      ac: row ? row.ac : (p.abilityCd || 0),
      car: row ? row.car : (p.sprite && p.sprite.texture.key),
      current: l.current,
    };
  });
}

// ability cooldown wait: sim-authoritative — the row mirrors ability_cd
// (ac); a press before it drains is eaten silently, so every arc starts from
// a confirmed ac <= 0 instead of the old client-side p.abilityCd = 0 write
async function waitAbilityReady(page) {
  await page.waitForFunction(
    () => {
      const s = window.dustValley.scene.scenes[0];
      const l = s.locals[0];
      const row = s.remotes.row(l.net.playerId);
      return !!(row && row.ac <= 0);
    },
    null, { timeout: 20000 },
  );
}

// The arc must be OBSERVED up before waiting for it down: p.flying only flips
// when a snapshot carrying fly=1 lands, and right after the press there is a
// window where no row has carried the bit yet — a bare !flying wait can
// resolve inside that gap and the arc starts a frame later.
async function waitArcUp(page) {
  await page.waitForFunction(
    () => {
      const s = window.dustValley.scene.scenes[0];
      const l = s.locals[0];
      const row = s.remotes.row(l.net.playerId);
      return !!(row && row.fly);
    },
    null, { timeout: 10000 },
  );
}

async function pressAbility(page) {
  await page.evaluate(() => {
    DustKeys.setVirtual(0, 'ability', true);
    DustKeys.setVirtual(0, 'ability', false);
  });
}

async function holdThrottle(page, down) {
  await page.evaluate((d) => DustKeys.setVirtual(0, 'up', d), down);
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
  await adminLogin(page);

  // ---- key 6 selects Blaze at the mechanic (the shop gate) ----
  // the sim gates switches server-side on nearMech && speed <= 45: the
  // teleport lands the car there with momentum zeroed and the car6 press
  // rides the input stream (setVirtual's rising edge queues it); switch_car
  // wipes the ability cooldowns, so phase 1's press always fires
  await adminTeleport(page, { landmark: 'mech' });
  await page.waitForFunction(
    () => (window.dustValley.scene.scenes[0].locals[0].player.speed || 0) <= 45,
    null, { timeout: 5000 },
  );
  await page.evaluate(() => {
    DustKeys.setVirtual(0, 'car6', true);
    DustKeys.setVirtual(0, 'car6', false);
  });
  // the swap lands server-side and rides the row back — remote.js calls
  // switchCar on the key change (that's also the setCar sound + texture swap)
  await page.waitForFunction(
    () => window.dustValley.scene.scenes[0].locals[0].current === 5,
    null, { timeout: 8000 },
  );
  const sel = await rowState(page);
  expect(sel.current).toBe(5);
  expect(sel.car).toBe('car_blaze');

  // the witness tab must see the switched car arrive as a remote Blaze
  await victim.waitForFunction(
    () => window.__blaze && window.__blaze.seen,
    null, { timeout: 15000 },
  );

  // ---- phase 1: drive over a parked car — zero damage, passes through ----
  // Parked car #1 sits at (1180, 850); approach from the west on the y=850
  // line with a seeded 200 px/s and the throttle held for the whole arc.
  await waitAiClear(page, 1340, 850);
  await adminTeleport(page, { x: 1030, y: 850 }, Math.PI / 2, 200);
  const dmg0 = (await rowState(page)).dmg;
  await holdThrottle(page, true);
  await pressAbility(page);
  // mid-cruise: wait for the car to actually be over the parked car — a fixed
  // wall-clock wait undershoots simulation time when the renderer drops frames
  await page.waitForFunction(
    () => {
      const s = window.dustValley.scene.scenes[0];
      const l = s.locals[0];
      const row = s.remotes.row(l.net.playerId);
      return !!(row && row.fly && row.x >= 1180);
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
  expect((await rowState(page)).dmg, 'zero crash damage from the drive-over').toBe(dmg0);

  // the 3 s arc + landing frame, on condition: the landing snap runs on the
  // same frame the flag drops, so polling !flying is exact (a wall-clock wait
  // covers less sim time than it looks like when the renderer drops frames).
  // Two render frames after the row mirror drops p.flying, localVisuals has
  // snapped the scale/shadow/wings home.
  await page.waitForFunction(
    () => !window.dustValley.scene.scenes[0].locals[0].player.flying,
    null, { timeout: 30000 },
  );
  await holdThrottle(page, false);
  await waitFrames(page, 2);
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
  // Blaze on open sand (the (2000, 1000) field the landing phases use):
  // grounded, the sand multiplier drags his top speed down to
  // maxSpeed * sandSpeed (198 px/s) and he plateaus there; the same car with
  // the real 3 s arc up runs at maxSpeed * FLIGHT_SPEED_BONUS (429 px/s) —
  // terrain never touches an airborne car's cap. effectiveMaxSpeed is offline
  // client math the sim never mirrors, so the proof is actual speed: the
  // grounded plateau, then the airborne cap read 2.2 s into the arc (the cap
  // is reached ~1.9 s in; the arc ends at 3 s and ground drag starts biting
  // the moment it does).
  await waitAiClear(page, 2000, 1000);
  await adminTeleport(page, { x: 2000, y: 1000 });
  const sand = await page.evaluate(() => {
    const l = window.dustValley.scene.scenes[0].locals[0];
    return {
      max: l.roster[5].maxSpeed,
      bonus: FLIGHT_SPEED_BONUS,
      sandSpeed: l.roster[5].sandSpeed,
    };
  });
  await holdThrottle(page, true);
  // grounded plateau: the sand multiplier bites (maxSpeed * sandSpeed = 198)
  await page.waitForFunction(
    (cfg) => {
      const s = window.dustValley.scene.scenes[0];
      const l = s.locals[0];
      const row = s.remotes.row(l.net.playerId);
      return !!(row && row.speed >= cfg.max * cfg.sandSpeed * 0.95);
    },
    sand, { timeout: 15000 },
  );
  const grounded = await rowState(page);
  expect(grounded.terrain, 'the test field is dirt').toBe('sand');
  expect(grounded.speed, 'grounded on sand the sand multiplier bites')
    .toBeLessThan(sand.max * 0.8);
  // reset: teleport zeroes the momentum, then the real arc starts
  await holdThrottle(page, false);
  await adminTeleport(page, { x: 2000, y: 1000 });
  await waitAbilityReady(page); // phase 1's arc left its cooldown
  await holdThrottle(page, true);
  await pressAbility(page);
  // 2.2 s into the arc (ac ticks down from 7): the airborne cap, on sand
  await page.waitForFunction(
    () => {
      const s = window.dustValley.scene.scenes[0];
      const l = s.locals[0];
      const row = s.remotes.row(l.net.playerId);
      return !!(row && row.ac <= 4.9 && row.fly);
    },
    null, { timeout: 15000 },
  );
  const airborne = await rowState(page);
  expect(airborne.speed, 'airborne Blaze outruns road top speed')
    .toBeGreaterThan(sand.max);
  expect(airborne.speed, 'airborne cap is maxSpeed * the flight bonus')
    .toBeLessThan(sand.max * sand.bonus + 20);
  expect(sand.bonus, 'flight actually outruns road driving').toBeGreaterThan(1);
  // land it clean: the teleport zeroes momentum mid-arc, the arc ends on
  // open sand and the landing nudge has nothing to nudge
  await adminTeleport(page, { x: 2000, y: 1000 });
  await holdThrottle(page, false);
  await page.waitForFunction(
    () => !window.dustValley.scene.scenes[0].locals[0].player.flying,
    null, { timeout: 15000 },
  );

  // ---- phase 2: immunities — gust / cannon blast / spin skip a flying car ----
  // Direct calls on the flyer tab, mirroring the gust probe's phase 2: the
  // network chain is proven by phase 1's remote tint, and every check reads
  // the ability kind + abilityActive (applySpin reads the flying flag, which
  // is set by hand here so the synchronous call sees it — the reset writes
  // are inert against the server sim, they only steer the client gate code
  // inside this one evaluate, which no server tick can interleave). The gust
  // is the sustained corridor now (updateGustWind + gustList), so a synthetic
  // Sparkle source is injected through gustList and the wind run by hand.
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
  // West wall, facing into it with a seeded 300 px/s: clamp_to_world is NOT
  // phase-gated and holds the position every frame, and crash() early-returns
  // while flying, so the car pins itself to the wall without a scratch.
  // Samples taken mid-arc (the only window where server AI hits can't matter —
  // a landed car near the ring is fair game); the car is then teleported to
  // open sand before the landing frame so no post-landing contact can muddy
  // the state. The arc clock is read off the mirrored cooldown: ac <= 4.4
  // means ≥ 2.6 s into the 3 s arc — the settle, still airborne.
  await waitAbilityReady(page);
  const wall = await page.evaluate(() => WORLD.wall);
  const wallDmg1 = (await rowState(page)).dmg;
  await adminTeleport(page, { x: wall + 14 + 60, y: 1200 }, -Math.PI / 2, 300);
  await holdThrottle(page, true);
  await pressAbility(page);
  // wall reached inside the 0.4 s climb — poll the clamp, not the clock
  await page.waitForFunction(
    () => {
      const s = window.dustValley.scene.scenes[0];
      const l = s.locals[0];
      const row = s.remotes.row(l.net.playerId);
      return !!(row && row.fly && row.x <= WORLD.wall + 14.5);
    },
    null, { timeout: 15000 },
  );
  const wallMid = await rowState(page);
  expect(wallMid.fly, 'still airborne at the wall').toBe(true);
  expect(wallMid.x, 'held at the wall clamp').toBeCloseTo(wall + 14, 0);
  expect(wallMid.dmg, 'wall contact mid-flight dealt no damage').toBe(wallDmg1);
  // still flying at 2.6 s, into the settle: poll the cooldown's last third
  await page.waitForFunction(
    () => {
      const s = window.dustValley.scene.scenes[0];
      const l = s.locals[0];
      const row = s.remotes.row(l.net.playerId);
      return !!(row && row.fly && row.ac <= 4.4);
    },
    null, { timeout: 20000 },
  );
  const wallLate = await rowState(page);
  expect(wallLate.fly, 'wall hold survives the settle').toBe(true);
  expect(wallLate.x, 'never left the world').toBeGreaterThanOrEqual(wall + 13);
  expect(wallLate.dmg, 'no wall damage through the whole arc').toBe(wallDmg1);
  // clear of the ring before the landing frame: open sand, no objects
  await adminTeleport(page, { x: 2000, y: 1000 });
  await holdThrottle(page, false);
  await page.waitForFunction(
    () => !window.dustValley.scene.scenes[0].locals[0].player.flying,
    null, { timeout: 15000 },
  );

  // ---- phase 4: landing nudges — fountain basin and a parked car ----
  // The real arc, held over the target with no throttle (a hover: speed zero,
  // no forces, so the car stays exactly over the landing spot for the whole
  // 3 s) — resolve_flight_landing then pushes it out exactly like the offline
  // test's short-dropped arcs, and the nudge is the same call either way.
  await waitAbilityReady(page);
  await adminTeleport(page, { landmark: 'fountain' });
  const fDmg2 = (await rowState(page)).dmg;
  await pressAbility(page);
  await waitArcUp(page);
  await page.waitForFunction(
    () => !window.dustValley.scene.scenes[0].locals[0].player.flying,
    null, { timeout: 15000 },
  );
  const fOut = await page.evaluate(() => {
    const s = window.dustValley.scene.scenes[0];
    const l = s.locals[0];
    const row = s.remotes.row(l.net.playerId);
    return {
      d: Math.hypot(row.x - FOUNTAIN.x, row.y - FOUNTAIN.y),
      fr: FOUNTAIN.r,
      radius: l.player.radius,
      flying: l.player.flying,
      damage: row.dmg,
    };
  });
  expect(fOut.flying).toBe(false);
  expect(fOut.d, 'nudged out of the basin, never trapped').toBeGreaterThanOrEqual(fOut.fr + fOut.radius - 0.5);
  expect(fOut.damage, 'the nudge deals no damage').toBe(fDmg2);

  // parked car: land 5 px off parked #1's centre (dead centre has no push
  // direction — resolve_flight_landing skips d == 0), assert the push-out
  // past the far side, and confirm the parked spot was never touched
  await waitAbilityReady(page);
  const parked0 = await page.evaluate(() => {
    const s = window.dustValley.scene.scenes[0];
    return { x: s.parked[0].x, y: s.parked[0].y };
  });
  await adminTeleport(page, { x: parked0.x + 5, y: parked0.y });
  const pDmg3 = (await rowState(page)).dmg;
  await pressAbility(page);
  await waitArcUp(page);
  await page.waitForFunction(
    () => !window.dustValley.scene.scenes[0].locals[0].player.flying,
    null, { timeout: 15000 },
  );
  const carOut = await page.evaluate(([px, py]) => {
    const s = window.dustValley.scene.scenes[0];
    const l = s.locals[0];
    const row = s.remotes.row(l.net.playerId);
    return {
      d: Math.hypot(row.x - px, row.y - py),
      flying: l.player.flying,
      damage: row.dmg,
      parkedStill: s.parked[0].x === px && s.parked[0].y === py,
    };
  }, [parked0.x, parked0.y]);
  expect(carOut.flying).toBe(false);
  // push-out radius: parked r+6 (20) + player radius (14) + 4 = 38 px
  expect(carOut.d, 'nudged past the parked car, never trapped').toBeGreaterThanOrEqual(34);
  expect(carOut.damage, 'the nudge deals no damage').toBe(pDmg3);
  expect(carOut.parkedStill, 'the parked car never moved').toBe(true);

  // ---- phase 5: presses during flight are discarded ----
  // The cooldown eats the edge: a second press mid-arc must not reset the
  // cooldown (ac would snap back to 7) nor re-fire the arc (a re-triggered
  // abilityActive would hold the fly bit up past the landing — after the
  // landing, wait out the cooldown's remainder and confirm the car stays
  // down).
  await waitAbilityReady(page);
  await adminTeleport(page, { x: 2000, y: 1000 });
  await pressAbility(page);
  // 0.3 s into the 3 s arc (cooldown ticking down from 7): poll ac
  await page.waitForFunction(
    () => {
      const s = window.dustValley.scene.scenes[0];
      const l = s.locals[0];
      const row = s.remotes.row(l.net.playerId);
      return !!(row && row.fly && row.ac <= 6.7);
    },
    null, { timeout: 15000 },
  );
  await pressAbility(page);
  await waitFrames(page, 2);
  const press = await rowState(page);
  expect(press.ac, 'second press did not reset the cooldown').toBeLessThan(6.9);
  expect(press.ab, 'the arc the second press tried to re-fire is still up').toBe(true);
  expect(press.fly, 'the car never left the arc').toBe(true);
  // land it, then sit out the cooldown's remainder: a buffered re-trigger
  // would raise the fly bit again once ac drains
  await page.waitForFunction(
    () => !window.dustValley.scene.scenes[0].locals[0].player.flying,
    null, { timeout: 15000 },
  );
  await page.waitForFunction(
    () => {
      const s = window.dustValley.scene.scenes[0];
      const l = s.locals[0];
      const row = s.remotes.row(l.net.playerId);
      return !!(row && row.ac <= 0.5);
    },
    null, { timeout: 15000 },
  );
  const after = await rowState(page);
  expect(after.fly, 'the discarded press never re-fired after landing').toBe(false);
  expect(after.ab, 'no re-triggered ability window either').toBe(false);

  expect(errors).toEqual([]);
});