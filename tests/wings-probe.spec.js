// tests/wings-probe.spec.js — ping-c3f28a ("Blaze wings missing when flying")
// regression + design-intent pin, two live tabs against a dedicated :8265
// server.py instance (the dedicated-server pattern ramp/steer-charge use).
//
// Background: the wings ride the flight presentation in three places —
// offline (js/cars.js, gate: flight ability + abilityActive > 0), the local
// seat online (js/remote.js localVisuals, gate: car_blaze + the row's ab
// bit) and every other seat's proxy (js/remote.js, gate was car key ONLY).
// The ping's "wings missing" was a subset of the ping-e03d00 defect window
// (89746db): applyLocalPlayer never wrote lr.fly, so the local seat's whole
// flight arc — wings included — was dead code online. That fix restored the
// ability path (phase 1 below pins it); triage then found the proxy gate
// still diverged: a Blaze RAMP launch (fly bit up, ab bit DOWN — the sim
// sets only rampFly there, never abilityActive) made the proxy grow wings
// the driver and every other seat correctly hide ("a ramp launch is a jump,
// not a flight ability" — cars.js + remote.js comments) and run the 1.5 s
// ramp arc at the 3 s ability duration. The proxy gate now mirrors the
// local one (blazeFlight = car_blaze && ab).
//
// Windowing is state-driven (row bits), never wall-clock:
//   ability window = frames with ab=1        (the 3 s FLIGHT arc)
//   ramp window    = frames with fly=1 && ab=0 (the 1.5 s pad launch)
// Phase 1 (ability flight) is the ping's ask and a regression pin — it
// passed pre-fix too (89746db) and must stay green:
//   - the driver's own wings visible for the whole arc (local seat)
//   - the witness's proxy wings visible for the whole arc (remote seat)
//   - wings hidden once landed
// Phase 2 (ramp launch) is the negative-control half — RED on the pre-fix
// proxy gate, green after:
//   - NO wings anywhere on a Blaze ramp arc: the driver's own car (already
//     correct via the ab gate) AND the witness's proxy (the fix)
// Blaze is selected through the real online path — admin teleport onto the
// mechanic bay + a car6 press (the sim swaps within the radius at speed
// <= 45); client-side placement is inert since §50.
const { test, expect } = require('@playwright/test');
const { startDedicatedServer, stopDedicatedServer } = require('./dedicated-server');

const DEDICATED_PORT = 8265;
const ADMIN_PASSWORD = 'wings-probe';

// 180 s: two staggered joins (each rides out a dropout/reconnect cycle),
// the mechanic settle + swap wait, a 3 s ability arc + landing, a ramp
// launch + 1.5 s arc, all under 4-worker contention.
test.setTimeout(180_000);

let dedicated = null;

test.beforeAll(async () => {
  dedicated = await startDedicatedServer(DEDICATED_PORT, { ADMIN_PASSWORD });
});

test.afterAll(async () => {
  stopDedicatedServer(dedicated);
  dedicated = null;
});

// ---- harness --------------------------------------------------------------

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

// The hardened ack-waiting teleport (cannon/ramp-probe pattern): heading and
// speed are optional — speed seeds the pad's momentum kick (it never re-aims).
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

// The driver tab: per-frame ring of its OWN server row (ab/fly/car bits) +
// the local presentation state the wings assertions read — p.wings exists /
// visible, sprite scale (the arc's lift).
async function installDriverSampler(page) {
  await page.evaluate(() => {
    window.__frames = 0;
    window.__w = { frames: [] };
    const samp = () => {
      window.__frames += 1;
      const s = window.dustValley.scene.scenes[0];
      const l = s.locals[0];
      const p = l.player;
      const row = s.remotes.row(l.net.playerId);
      window.__w.frames.push({
        f: window.__frames,
        t: performance.now(),
        ab: !!(row && row.ab),
        fly: !!(row && row.fly),
        car: row ? row.car : null,
        wingsExists: !!p.wings,
        wingsVis: !!(p.wings && p.wings.visible),
        scale: p.sprite ? p.sprite.scaleX : 0,
      });
      if (window.__w.frames.length > 4000) window.__w.frames.shift();
      requestAnimationFrame(samp);
    };
    requestAnimationFrame(samp);
  });
}

// The witness tab: per-frame ring of the DRIVER's row (its remotes store
// carries every seat) + a display-list walk for the proxy's wings — any
// visible blaze_wings image is the Blaze proxy's (the witness's own car is
// never Blaze, so nothing else in the scene can wear wings). Also tracks
// that the proxy itself arrived (car_blaze texture in the list).
async function installWitnessSampler(page, driverId) {
  await page.evaluate((id) => {
    window.__frames = 0;
    window.__w2 = { frames: [], blazeSeen: false };
    const walk = (list, st) => {
      for (const o of list) {
        if (o.texture && o.texture.key === 'car_blaze') st.seen = true;
        if (o.texture && o.texture.key === 'blaze_wings' && o.visible) st.wings = true;
        if (o.list && o.list.length) walk(o.list, st);
      }
    };
    const samp = () => {
      window.__frames += 1;
      const s = window.dustValley.scene.scenes[0];
      const row = s.remotes.row(id);
      const st = { seen: window.__w2.blazeSeen, wings: false };
      walk(s.children.list, st);
      window.__w2.blazeSeen = st.seen;
      window.__w2.frames.push({
        f: window.__frames,
        t: performance.now(),
        ab: !!(row && row.ab),
        fly: !!(row && row.fly),
        car: row ? row.car : null,
        wingsVis: st.wings,
      });
      if (window.__w2.frames.length > 4000) window.__w2.frames.shift();
      requestAnimationFrame(samp);
    };
    requestAnimationFrame(samp);
  }, driverId);
}

// ---- the test --------------------------------------------------------------

test('wings probe: ability-flight wings on both seats, no wings on a ramp launch', async ({ page, context }) => {
  const witness = await context.newPage();
  const errors = [];
  for (const [tag, p] of [['driver', page], ['witness', witness]]) {
    p.on('pageerror', (e) => errors.push(`${tag} pageerror: ${e.message}`));
    p.on('console', (m) => {
      if (m.type() === 'error' && !m.text().includes('favicon')) {
        errors.push(`${tag} console: ${m.text()}`);
      }
    });
  }

  // staggered joins: two handshakes at once flake
  await joinGame(page, 'WingsDriver');
  await waitPlaying(page);
  await joinGame(witness, 'WingsWitness');
  await waitPlaying(witness);

  await adminLogin(page);
  const driverId = await page.evaluate(
    () => window.dustValley.scene.scenes[0].locals[0].net.playerId,
  );
  await installDriverSampler(page);
  await installWitnessSampler(witness, driverId);

  // ---- select Blaze through the real online path ----
  // the sim swaps on carN presses within the mechanic radius at speed <= 45;
  // the teleport lands the SIM car on the shop with momentum zeroed
  const mech = await page.evaluate(() => ({ x: INTERACT.mechanic.x, y: INTERACT.mechanic.y }));
  await adminTeleport(page, mech.x, mech.y);
  await page.waitForTimeout(300); // settle: the gate reads speed <= 45
  await page.evaluate(() => {
    DustKeys.setVirtual(0, 'car6', true);
    DustKeys.setVirtual(0, 'car6', false);
  });
  await page.waitForFunction(
    () => {
      const s = window.dustValley.scene.scenes[0];
      const row = s.remotes.row(s.locals[0].net.playerId);
      return !!(row && row.car === 'car_blaze');
    },
    null, { timeout: 10000 },
  );
  // the witness must see the swapped car's proxy arrive before the wings
  // assertions get to judge it
  await witness.waitForFunction(() => window.__w2.blazeSeen, null, { timeout: 15000 });

  // ---- phase 1: the FLIGHT ability (the ping's ask) ----
  await page.evaluate(() => {
    DustKeys.setVirtual(0, 'ability', true);
    DustKeys.setVirtual(0, 'ability', false);
  });
  await page.waitForFunction(
    () => {
      const s = window.dustValley.scene.scenes[0];
      const row = s.remotes.row(s.locals[0].net.playerId);
      return !!(row && row.fly);
    },
    null, { timeout: 8000 },
  );
  // the 3 s arc ends with the landing; sit out the grounded frames so the
  // wings-hide path has rendered before phase 2 moves the car
  await page.waitForFunction(
    () => {
      const s = window.dustValley.scene.scenes[0];
      const row = s.remotes.row(s.locals[0].net.playerId);
      return !!(row && !row.fly);
    },
    null, { timeout: 15000 },
  );
  await page.waitForTimeout(400);

  // ---- phase 2: a RAMP launch — a jump, not a flight ability ----
  // seed westbound across the pad (the ramp-probe seed: open sand that way,
  // the wall clamp east), speed 200 -> kick max(200*1.3, 340) = 340 along
  // the heading it already had
  const pad = await page.evaluate(() => ({ x: RAMPS[0].x, y: RAMPS[0].y }));
  await adminTeleport(page, pad.x, pad.y, -Math.PI / 2, 200);
  await page.waitForFunction(
    () => {
      const s = window.dustValley.scene.scenes[0];
      const row = s.remotes.row(s.locals[0].net.playerId);
      return !!(row && row.fly);
    },
    null, { timeout: 8000 },
  );
  await page.waitForFunction(
    () => {
      const s = window.dustValley.scene.scenes[0];
      const row = s.remotes.row(s.locals[0].net.playerId);
      return !!(row && !row.fly);
    },
    null, { timeout: 10000 },
  );
  await page.waitForTimeout(400);

  // ---- analyze ----
  const w = await page.evaluate(() => window.__w);
  const w2 = await witness.evaluate(() => window.__w2);

  const driverAb = w.frames.filter((f) => f.ab);
  const driverRamp = w.frames.filter((f) => f.fly && !f.ab);
  const witnessAb = w2.frames.filter((f) => f.ab);
  const witnessRamp = w2.frames.filter((f) => f.fly && !f.ab);

  // the driver never left Blaze after the swap (the buffers start before it —
  // the sampler runs from join), and the ramp window is uniquely the phase-2
  // launch (phase 1's fly frames all carry ab)
  expect(driverAb.length, 'ability arc sampled').toBeGreaterThan(30);
  expect(driverAb.every((f) => f.fly), 'ab without fly never occurs').toBe(true);
  const firstBlaze = w.frames.findIndex((f) => f.car === 'car_blaze');
  expect(firstBlaze, 'driver swapped to Blaze').toBeGreaterThan(-1);
  expect(w.frames.slice(firstBlaze).every((f) => f.car === 'car_blaze'),
    'driver stays Blaze').toBe(true);
  const wFirstBlaze = w2.frames.findIndex((f) => f.car === 'car_blaze');
  expect(wFirstBlaze, 'witness row picked up Blaze').toBeGreaterThan(-1);
  expect(w2.frames.slice(wFirstBlaze).filter((f) => f.car !== null)
    .every((f) => f.car === 'car_blaze'), 'witness row stays Blaze').toBe(true);
  expect(driverRamp.length, 'ramp arc sampled').toBeGreaterThan(5);
  const rampSpan = (driverRamp[driverRamp.length - 1].t - driverRamp[0].t) / 1000;
  expect(rampSpan, 'ramp arc is ~1.5 s, not the 3 s ability duration').toBeLessThan(2.8);

  // phase 1 — local seat: wings up for the whole arc, gone on landing
  expect(driverAb.every((f) => f.wingsExists), 'wings object exists').toBe(true);
  const localUp = driverAb.filter((f) => f.wingsVis).length;
  expect(localUp / driverAb.length, 'local wings up for the ability arc').toBeGreaterThan(0.75);
  const firstFlyT = driverAb[0].t;
  const groundedAfter = w.frames.filter((f) => !f.fly && f.t > firstFlyT);
  expect(groundedAfter.filter((f) => f.wingsVis).length,
    'local wings hidden after landing').toBe(0);

  // phase 1 — remote proxy: the witness sees them too (regression pin —
  // passed pre-fix via 89746db's restored local path; the proxy gate never
  // regressed here, it only misfired on ramps)
  expect(w2.blazeSeen, 'witness saw the Blaze proxy').toBe(true);
  expect(witnessAb.length, 'witness sampled the ability arc').toBeGreaterThan(30);
  const witnessUp = witnessAb.filter((f) => f.wingsVis).length;
  expect(witnessUp / witnessAb.length, 'proxy wings up for the ability arc').toBeGreaterThan(0.75);

  // phase 2 — NO wings anywhere on a Blaze ramp arc. The driver's own car
  // was already correct (the ab gate); the witness's proxy is the fix —
  // pre-fix it grew wings on every ramp frame (car key only) and this
  // assertion is the negative control that goes red.
  expect(witnessRamp.length, 'witness sampled the ramp arc').toBeGreaterThan(5);
  expect(driverRamp.filter((f) => f.wingsVis).length,
    'local wings stay hidden on a ramp launch').toBe(0);
  expect(witnessRamp.filter((f) => f.wingsVis).length,
    'proxy wings stay hidden on a ramp launch').toBe(0);

  expect(errors, 'no page errors').toEqual([]);
});