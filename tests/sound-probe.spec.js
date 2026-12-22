// tests/sound-probe.spec.js — §13 car & ability sounds audit probe, two
// live tabs against a dedicated server.py (see playwright.config.js).
//
// Covers the §13 verification list:
//   - all six roster cars produce a profile change via setCar
//   - every ability fires its own sound locally: comet nitro / sparkle gust /
//     blaze flight -> whoosh, boulder charge -> rumble, mosey silk ->
//     shimmer, ridge cannon -> crack on fire + boom when the shell bursts
//   - remote playback without protocol changes: each page also listens for
//     the other side's sounds — the ab 0->1 transition plays the per-car
//     sound (panned from seat 0, radius 700), cannon fire plays on the
//     'shot' relay and the blast on the 'blast' relay
//   - the distance gate: a rival beyond the 700 px radius is silent
//
// Harness note: headless pages need a running AudioContext — the probe
// clicks join (a real gesture), then asserts DustAudio.ready before
// counting. The counters wrap the public methods, so they count calls
// regardless of ctx state; the ready assert proves they rendered.
//
// Geometry: both cars park 80 px apart in open desert at (2450, 1500) —
// well clear of the fountain plaza (Boulder's CHARGE ends the instant it
// touches solid map contact, §6.6, which would cut the ab flag before the
// 21 Hz state stream can carry it) — and are teleported, never driven
// (except the ability's own dash), so AI traffic cannot interfere with the
// sound counts. Cannon shells always burst at their 240 px range when fired
// into open ground.
//
// §50 migration (admin channel): the server sim owns car state online, so
// the old client-side placement writes (p.container.x/y, p.heading,
// p.vx/p.vy) and the prepFire switchCar/abilityCd writes are inert — the
// next snapshot row clobbers them all. Everything moves through the marshal
// channel instead: placements are ack-waiting teleports (the dedicated
// server carries ADMIN_PASSWORD), car swaps ride the car1–car6 input keys
// at the mechanic (the sim gates switches on nearMech && speed <= 45 and
// switch_car wipes the ability cooldowns, so the press that follows always
// fires), and every sound is driven by the server's rows coming back:
//   - the local seat's own ability sound rides its own row's ab edge
//     (remote.js applyLocalPlayer — the 0->1 transition plays the per-car
//     sound, ridge skipped, the shell rows own the cannon crack);
//   - the rival hears the same transition on the shooter's proxy row;
//   - setCar counts come from the row-driven switchCar (a client-side
//     switchCar would be reverted by the next row carrying the sim's car).
const { test, expect } = require('@playwright/test');
const { startDedicatedServer, stopDedicatedServer } = require('./dedicated-server');

test.setTimeout(180_000);
// the join click is a real gesture, but belt-and-braces for headless audio
test.use({ launchOptions: { args: ['--autoplay-policy=no-user-gesture-required'] } });

// A private server: the join handshake, the marshal teleports and the AI's
// own errands (none of which can start until ~92 s in — fuel begins at 1.0)
// all need a world no other spec is racing for. ADMIN_PASSWORD unlocks the
// marshal channel both tabs place their cars through.
const DEDICATED_PORT = 8235;
const ADMIN_PASSWORD = 'sound-probe';
let dedicated = null;

test.beforeAll(async () => {
  dedicated = await startDedicatedServer(DEDICATED_PORT, { ADMIN_PASSWORD });
});

test.afterAll(async () => {
  stopDedicatedServer(dedicated);
  dedicated = null;
});

const SOUNDS = ['crash', 'whoosh', 'blip', 'finish', 'rumble', 'shimmer', 'crack', 'boom', 'setCar'];
const ABILITY_SOUNDS = ['whoosh', 'rumble', 'shimmer', 'crack', 'boom'];

// roster order in local.roster (js/cars.js): comet, boulder, mosey, ridge,
// sparkle, blaze — the car1–car6 presses the probe cycles through
const CAR_KEYS = ['car_comet', 'car_boulder', 'car_mosey', 'car_ridge', 'car_sparkle', 'car_blaze'];
const SWITCH_ORDER = [1, 2, 3, 4, 5, 0];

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

// Ack-waiting marshal teleport (gust/smoke-probe pattern). heading 0 = north,
// momentum zeroed on landing — the sound geometry parks cars still and aimed
// down the same lane.
async function adminTeleport(page, spot, heading) {
  const id = await page.evaluate(
    () => window.dustValley.scene.scenes[0].locals[0].net.playerId,
  );
  await page.evaluate(({ id, spot, heading }) => {
    window.__cmdMark = (window.__acks || []).length;
    const cmd = { t: 'admin', cmd: 'teleport', target: id };
    if (spot.landmark) cmd.landmark = spot.landmark;
    else { cmd.x = spot.x; cmd.y = spot.y; }
    if (heading !== null && heading !== undefined) cmd.heading = heading;
    window.DustNet.sendRaw(cmd);
  }, { id, spot, heading });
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

// park a car at x/y facing north (heading 0), through the marshal channel.
// The ack proves the SERVER-side teleport landed, but the render container
// chases it over the next few frames (>400 px jump: applyLocalPlayer snaps
// lr, then the update loop copies lr.x/y into p.container), and the §13
// sound gates measure from that container — panFor for the cannon crack,
// abilityOpts for the ab-edge whoosh/rumble/shimmer. Firing before the
// render position lands measures the gate from the old spot (the mechanic
// is 1153 px from the desert pad, past the 700 px radius) and the sound is
// silently dropped — the shell still flies and booms, so only the fire-side
// counter misses. Wait for the container to actually arrive.
async function placeCar(page, x, y) {
  await adminTeleport(page, { x, y }, 0);
  await page.waitForFunction(
    ([tx, ty]) => {
      const c = window.dustValley.scene.scenes[0].locals[0].player.container;
      return Math.abs(c.x - tx) < 8 && Math.abs(c.y - ty) < 8;
    },
    [x, y], { timeout: 8000 },
  );
}

// switch cars the online way: the sim gates switches server-side on
// nearMech && speed <= 45, so the car is placed at the mechanic first
// (teleport lands it there with momentum zeroed), the carN press rides the
// input stream (setVirtual's rising edge queues it), and the swap comes back
// on the row — remote.js calls switchCar on the key change, which is also
// what plays the setCar sound. switch_car wipes the ability cooldowns, so
// the ability press that follows always fires.
//
// The ability window must be CLOSED before the car moves: an open charge
// window forces full throttle (tools/sim.py update_player — `if charging:
// throttle = 1.0`, accel x2.2, maxSpeed x2) and the car re-accelerates off
// the teleport pad, over the shop's 45 px/s gate — and handle_interactions
// silently DRAINS every carN press while canSwitch is false, so the swap
// never happens. ab down is the window-closed signal: the server mirrors
// ab = abilityActive > 0 (server.py) and remote.js stubs the local seat's
// abilityActive to 0.1 while the bit is up, 0 when it drops. Cannon never
// raises ab at all; flight lands (abilityActive hits 0) before the bit drops.
async function switchCarAtMechanic(page, carIndex) {
  await page.waitForFunction(
    () => window.dustValley.scene.scenes[0].locals[0].player.abilityActive === 0,
    null, { timeout: 15000 },
  );
  const mech = await page.evaluate(() => ({
    x: INTERACT.mechanic.x,
    y: INTERACT.mechanic.y,
  }));
  await adminTeleport(page, { x: mech.x, y: mech.y }, 0);
  await page.waitForTimeout(150); // settle: nearMech && speed <= 45
  // belt-and-braces on the gate: the teleport zeroed momentum and the
  // ability window is closed, so nothing should be moving — if it is,
  // surface it here instead of a mysterious switch timeout
  await page.waitForFunction(
    () => (window.dustValley.scene.scenes[0].locals[0].player.speed || 0) <= 45,
    null, { timeout: 5000 },
  );
  await page.evaluate((n) => {
    const action = `car${n}`;
    DustKeys.setVirtual(0, action, true);
    DustKeys.setVirtual(0, action, false);
  }, carIndex + 1);
  // the swap lands server-side and rides the row back — poll for it instead
  // of a fixed wait (a press to the car already held is a sim no-op, and the
  // wait resolves on the already-current index)
  await page.waitForFunction(
    (n) => window.dustValley.scene.scenes[0].locals[0].current === n,
    carIndex, { timeout: 8000 },
  );
}

// wrap every counted method with a call counter, then prove the audio
// context is actually running before any counting happens
async function instrument(page) {
  await page.evaluate((names) => {
    window.DustAudio.unlock();
    const A = window.DustAudio;
    window.__snd = {};
    for (const n of names) {
      window.__snd[n] = 0;
      const orig = A[n];
      A[n] = function (...a) { window.__snd[n]++; return orig.apply(A, a); };
    }
  }, SOUNDS);
  await page.waitForFunction(() => window.DustAudio.ready, null, { timeout: 10000 });
}

async function resetCounters(page) {
  await page.evaluate(() => { for (const k of Object.keys(window.__snd)) window.__snd[k] = 0; });
}

async function counters(page) {
  return page.evaluate(() => ({ ...window.__snd }));
}

async function pressAbility(page) {
  await page.evaluate(() => DustKeys.setVirtual(0, 'ability', true));
  await page.waitForTimeout(60);
  await page.evaluate(() => DustKeys.setVirtual(0, 'ability', false));
}

// DIAG: wait for a counted sound; on timeout dump the seat's full input/
// ability state so the broken link is identifiable (stuck virtual hold,
// undrained client queue, server-side cd, wrong car)
async function waitSound(page, sound, tag) {
  const ok = await page
    .waitForFunction((n) => window.__snd[n] === 1, sound, { timeout: 8000 })
    .then(() => true)
    .catch(() => false);
  if (ok) return;
  const diag = await page.evaluate((n) => {
    const l = window.dustValley.scene.scenes[0].locals[0];
    return JSON.stringify({
      sound: n,
      current: l.current,
      abilityCd: l.player.abilityCd,
      abilityActive: l.player.abilityActive,
      virtualAbility: !!(window.DustKeys.virtual[0] || {}).ability,
      clientQueue: [...(window.DustKeys.pressQueues[0] || [])],
      snd: window.__snd,
    });
  }, sound);
  throw new Error(`[${tag}] sound timeout — diag: ${diag}`);
}

test('sound probe: every ability sounds locally and remotely', async ({ page, context }) => {
  const rival = await context.newPage();
  const errors = [];
  for (const [tag, p] of [['host', page], ['rival', rival]]) {
    p.on('pageerror', (e) => errors.push(`${tag} pageerror: ${e.message}`));
    p.on('console', (m) => {
      if (m.type() === 'error' && !m.text().includes('favicon')) errors.push(`${tag} console: ${m.text()}`);
    });
  }

  // ---- join both tabs (staggered: two handshakes at once flake) ----
  await joinGame(page, 'SndHost');
  await joinGame(rival, 'SndRival');
  for (const p of [page, rival]) {
    await p.waitForFunction(
      () => window.dustValley.scene.scenes[0].remotes.playerCount === 1,
      null, { timeout: 60000 },
    );
  }

  // ---- instrument + audio ready on both pages ----
  await instrument(page);
  await instrument(rival);

  // both tabs drive their own single local seat; the marshal channel places
  // every car from here on
  expect(await page.evaluate(() => window.dustValley.scene.scenes[0].locals.length)).toBe(1);
  await adminLogin(page);
  await adminLogin(rival);

  // ---- park both cars 80 px apart in open desert, host west / rival east ----
  await placeCar(page, 2450, 1500);
  await placeCar(rival, 2530, 1500);
  // the host must see the rival synced nearby: remote sounds pan from seat
  // 0's position against the snapshot's target position
  await page.waitForFunction(
    () => window.dustValley.scene.scenes[0].remotes.playerList()
      .some((p) => Math.hypot(p.x - 2530, p.y - 1500) < 120),
    null, { timeout: 15000 },
  );

  // ============ phase A: local sounds on the host ============

  // A1 — all six roster cars produce a profile change via setCar. Online the
  // swap is server-gated at the shop: park at the mechanic once and ride the
  // car1–car6 presses through the input stream; each swap comes back on the
  // row and the row-driven switchCar plays setCar (a client-side switchCar
  // would be reverted by the next row carrying the sim's car).
  const mech = await page.evaluate(() => ({
    x: INTERACT.mechanic.x,
    y: INTERACT.mechanic.y,
  }));
  await adminTeleport(page, { x: mech.x, y: mech.y }, 0);
  await page.waitForTimeout(150); // settle: nearMech && speed <= 45
  await resetCounters(page);
  for (let i = 0; i < SWITCH_ORDER.length; i++) {
    const idx = SWITCH_ORDER[i];
    await page.evaluate((n) => {
      const action = `car${n}`;
      DustKeys.setVirtual(0, action, true);
      DustKeys.setVirtual(0, action, false);
    }, idx + 1);
    await page.waitForFunction(
      (n) => window.dustValley.scene.scenes[0].locals[0].current === n,
      idx, { timeout: 8000 },
    );
    const st = await counters(page);
    expect(st.setCar, `switch ${i + 1} calls setCar`).toBe(i + 1);
    const profile = await page.evaluate(() => window.DustAudio.profile);
    expect(profile, `profile after switch ${i + 1}`).toBe(CAR_KEYS[idx]);
  }

  // A2 — each state ability fires its own sound locally, and the rival
  // hears the same sound through the ab transition (80 px away)
  const localFires = [
    { idx: 0, sound: 'whoosh' },  // comet NITRO
    { idx: 1, sound: 'rumble' },  // boulder CHARGE
    { idx: 2, sound: 'shimmer' }, // mosey SILK RIDE
    { idx: 4, sound: 'whoosh' },  // sparkle GUST
    { idx: 5, sound: 'whoosh' },  // blaze FLIGHT
  ];
  for (const f of localFires) {
    // switch the host's car at the shop (the swap wipes the cooldowns), then
    // park both cars 80 px apart in open desert
    await switchCarAtMechanic(page, f.idx);
    await placeCar(page, 2450, 1500);
    await placeCar(rival, 2530, 1500);
    await resetCounters(page);
    await resetCounters(rival);
    await pressAbility(page);
    // Condition-wait the counters instead of a fixed 400 ms window: the
    // ability fires server-side and the sound rides the ab-bit edge, so the
    // full path (press drain → server tick → snapshot → render edge) is
    // normally far under 400 ms but a stalled rAF frame can stretch it past
    // any fixed window — the wait resolves on arrival, and waitSound throws
    // a state dump on a genuine timeout. The short settle lets any stray
    // secondary sound land before the stray checks run.
    await waitSound(page, f.sound, `A2 ${CAR_KEYS[f.idx]} local`);
    await waitSound(rival, f.sound, `A2 ${CAR_KEYS[f.idx]} rival`);
    await page.waitForTimeout(200);
    const st = await counters(page);
    const rivalSt = await counters(rival);
    expect(st[f.sound], `${CAR_KEYS[f.idx]} ${f.sound} locally`).toBe(1);
    expect(rivalSt[f.sound], `the rival hears the host's ${CAR_KEYS[f.idx]} too`).toBe(1);
    for (const s of ABILITY_SOUNDS) {
      if (s !== f.sound) {
        expect(st[s], `host plays no stray ${s}`).toBe(0);
        expect(rivalSt[s], `rival hears no stray ${s}`).toBe(0);
      }
    }
  }

  // A3 — cannon: fire crack now, burst boom when the shell runs out of
  // range (240 px, ~0.4 s); the rival 253 px from the burst point hears the
  // shot-relay crack and the relayed blast — one of each, never doubled
  await switchCarAtMechanic(page, 3); // ridge
  await placeCar(page, 2450, 1500);
  await placeCar(rival, 2530, 1500);
  await resetCounters(page);
  await resetCounters(rival);
  await pressAbility(page);
  // Condition-wait the relays: the crack rides the shot relay (and the
  // shooter's own shell row), the boom the blast relay ~0.4 s later when the
  // shell runs out of range — same stall-tolerant pattern as A2, so a late
  // rAF frame can't expire a fixed window before the sound lands.
  await waitSound(page, 'crack', 'A3 host crack');
  let st = await counters(page);
  expect(st.crack, 'cannon fire cracks').toBe(1);
  expect(st.boom, 'no boom before the shell bursts').toBe(0);
  // the rival's connection gets the shot relay too (the server excludes only
  // the shooter), so it hears the fire crack — just not the shooter's own
  // machine-side sound twice
  await waitSound(rival, 'crack', 'A3 rival crack');
  const rivalMidSt = await counters(rival);
  expect(rivalMidSt.crack, 'rival hears the shot relay crack').toBe(1);
  expect(rivalMidSt.boom, 'no boom on the rival before the shell bursts').toBe(0);
  await waitSound(page, 'boom', 'A3 host boom');
  st = await counters(page);
  expect(st.boom, 'detonate booms at max range').toBe(1);
  await rival.waitForFunction(() => window.__snd.boom === 1, null, { timeout: 8000 }).catch(() => {});
  const rivalBlastSt = await counters(rival);
  expect(rivalBlastSt.crack, 'the rival still hears exactly one crack').toBe(1);
  expect(rivalBlastSt.boom, 'rival hears the relayed blast').toBe(1);

  // ============ phase B: remote sounds — rival fires, host listens ============

  // B1 — each state ability reaches the host through the ab transition
  const remoteFires = [
    { idx: 1, sound: 'rumble' },  // boulder CHARGE
    { idx: 2, sound: 'shimmer' }, // mosey SILK RIDE
    { idx: 0, sound: 'whoosh' },  // comet NITRO
    { idx: 4, sound: 'whoosh' },  // sparkle GUST
    { idx: 5, sound: 'whoosh' },  // blaze FLIGHT
  ];
  for (const f of remoteFires) {
    await switchCarAtMechanic(rival, f.idx);
    await placeCar(rival, 2530, 1500);
    await placeCar(page, 2450, 1500);
    await resetCounters(page);
    await resetCounters(rival);
    await pressAbility(rival);
    // Condition-wait both ends: the rival's own sound rides its ab edge, the
    // host hears it through the rival's ab transition in the snapshot — the
    // same stall-tolerant pattern as A2, in firing order.
    await rival.waitForFunction((n) => window.__snd[n] === 1, f.sound, { timeout: 8000 }).catch(() => {});
    await page.waitForFunction((n) => window.__snd[n] === 1, f.sound, { timeout: 8000 }).catch(() => {});
    await page.waitForTimeout(200);
    const hostSt = await counters(page);
    const rivalSt2 = await counters(rival);
    expect(hostSt[f.sound], `host hears the rival's ${CAR_KEYS[f.idx]}`).toBe(1);
    expect(rivalSt2[f.sound], `rival's own ${CAR_KEYS[f.idx]}`).toBe(1);
    for (const s of ABILITY_SOUNDS) {
      if (s !== f.sound) {
        expect(hostSt[s], `host hears no stray ${s}`).toBe(0);
        expect(rivalSt2[s], `rival plays no stray ${s}`).toBe(0);
      }
    }
  }

  // B2 — ridge cannon remotely: fire crack on the 'shot' relay, boom on
  // the 'blast' relay — and exactly one crack (the ab transition skips
  // ridge, so the two never double up)
  await switchCarAtMechanic(rival, 3);
  await placeCar(rival, 2530, 1500);
  await placeCar(page, 2450, 1500);
  await resetCounters(page);
  await resetCounters(rival);
  await pressAbility(rival);
  // Condition-wait the relays (same pattern as A3). The settle before the
  // rival's final reads catches any crack doubling the ab-skip guard would
  // have to prevent.
  await page.waitForFunction(() => window.__snd.crack === 1, null, { timeout: 8000 }).catch(() => {});
  let hostSt = await counters(page);
  expect(hostSt.crack, 'host hears the shot relay crack').toBe(1);
  expect(hostSt.boom, 'no boom before the shell bursts').toBe(0);
  await page.waitForFunction(() => window.__snd.boom === 1, null, { timeout: 8000 }).catch(() => {});
  hostSt = await counters(page);
  expect(hostSt.crack, 'exactly one crack — the ab transition skips ridge').toBe(1);
  expect(hostSt.boom, 'host hears the relayed blast').toBe(1);
  await rival.waitForFunction(() => window.__snd.crack === 1, null, { timeout: 8000 }).catch(() => {});
  await rival.waitForFunction(() => window.__snd.boom === 1, null, { timeout: 8000 }).catch(() => {});
  await page.waitForTimeout(200);
  const rivalSt = await counters(rival);
  expect(rivalSt.crack, "rival's own fire crack").toBe(1);
  expect(rivalSt.boom, "rival's own detonate boom").toBe(1);

  // ============ phase C: the distance gate ============
  // a rival beyond the 700 px radius is silent on the host (1000 px west)
  await switchCarAtMechanic(rival, 0); // comet (the swap wipes the cooldowns)
  await placeCar(rival, 1450, 1500);
  await page.waitForFunction(
    () => window.dustValley.scene.scenes[0].remotes.playerList()
      .some((p) => Math.hypot(p.x - 1450, p.y - 1500) < 150),
    null, { timeout: 15000 },
  );
  await resetCounters(page);
  await resetCounters(rival);
  await pressAbility(rival);
  // The rival's own sound still rides its ab edge; the host's gated path
  // (beyond the 700 px radius) must stay silent. Condition-wait the rival's
  // sound, then settle — if the gate were leaky the host's whoosh would land
  // within the same latency window.
  await rival.waitForFunction(() => window.__snd.whoosh === 1, null, { timeout: 8000 }).catch(() => {});
  await page.waitForTimeout(300);
  const farHost = await counters(page);
  const farRival = await counters(rival);
  expect(farHost.whoosh, 'a rival beyond 700 px is silent').toBe(0);
  expect(farRival.whoosh, 'the rival still hears itself').toBe(1);

  expect(errors, 'no page errors').toEqual([]);
});
