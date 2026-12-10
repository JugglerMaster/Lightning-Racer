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
const { test, expect } = require('@playwright/test');
const { startDedicatedServer, stopDedicatedServer } = require('./dedicated-server');

test.setTimeout(180_000);
// the join click is a real gesture, but belt-and-braces for headless audio
test.use({ launchOptions: { args: ['--autoplay-policy=no-user-gesture-required'] } });

const DEDICATED_PORT = 8235;
let dedicated = null;

test.beforeAll(async () => {
  dedicated = await startDedicatedServer(DEDICATED_PORT);
});

test.afterAll(async () => {
  stopDedicatedServer(dedicated);
  dedicated = null;
});

const SOUNDS = ['crash', 'whoosh', 'blip', 'finish', 'rumble', 'shimmer', 'crack', 'boom', 'setCar'];
const ABILITY_SOUNDS = ['whoosh', 'rumble', 'shimmer', 'crack', 'boom'];

// roster order in local.roster (js/cars.js): comet, boulder, mosey, ridge,
// sparkle, blaze — the switchCar indices the probe cycles through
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

async function placeCar(page, x, y) {
  await page.evaluate(({ x, y }) => {
    const l = window.dustValley.scene.scenes[0].locals[0];
    const p = l.player;
    p.container.x = x;
    p.container.y = y;
    p.heading = 0; // north, away from anything interesting
    p.vx = 0;
    p.vy = 0;
  }, { x, y });
}

// switch car + clear every ability timer so the press always fires
async function prepFire(page, carIndex) {
  await page.evaluate((idx) => {
    const s = window.dustValley.scene.scenes[0];
    const l = s.locals[0];
    switchCar(s, l, idx);
    l.player.abilityCd = 0;
    l.player.abilityActive = 0;
  }, carIndex);
  await page.waitForTimeout(120);
}

async function pressAbility(page) {
  await page.evaluate(() => DustKeys.setVirtual(0, 'ability', true));
  await page.waitForTimeout(60);
  await page.evaluate(() => DustKeys.setVirtual(0, 'ability', false));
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

  // A1 — all six roster cars produce a profile change via setCar
  await resetCounters(page);
  for (let i = 0; i < SWITCH_ORDER.length; i++) {
    await page.evaluate((idx) => {
      const s = window.dustValley.scene.scenes[0];
      switchCar(s, s.locals[0], idx);
    }, SWITCH_ORDER[i]);
    const st = await counters(page);
    expect(st.setCar, `switch ${i + 1} calls setCar`).toBe(i + 1);
    const profile = await page.evaluate(() => window.DustAudio.profile);
    expect(profile, `profile after switch ${i + 1}`).toBe(CAR_KEYS[SWITCH_ORDER[i]]);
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
    await placeCar(page, 2450, 1500);
    await placeCar(rival, 2530, 1500);
    await prepFire(page, f.idx);
    await resetCounters(page);
    await resetCounters(rival);
    await pressAbility(page);
    await page.waitForTimeout(400);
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
  await placeCar(page, 2450, 1500);
  await placeCar(rival, 2530, 1500);
  await prepFire(page, 3); // ridge
  await resetCounters(page);
  await resetCounters(rival);
  await pressAbility(page);
  await page.waitForTimeout(150);
  let st = await counters(page);
  expect(st.crack, 'cannon fire cracks').toBe(1);
  expect(st.boom, 'no boom before the shell bursts').toBe(0);
  // the rival's connection gets the shot relay too (the server excludes only
  // the shooter), so it hears the fire crack — just not the shooter's own
  // machine-side sound twice
  const rivalMidSt = await counters(rival);
  expect(rivalMidSt.crack, 'rival hears the shot relay crack').toBe(1);
  expect(rivalMidSt.boom, 'no boom on the rival before the shell bursts').toBe(0);
  await page.waitForTimeout(700);
  st = await counters(page);
  expect(st.boom, 'detonate booms at max range').toBe(1);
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
    await placeCar(rival, 2530, 1500);
    await placeCar(page, 2450, 1500);
    await prepFire(rival, f.idx);
    await resetCounters(page);
    await resetCounters(rival);
    await pressAbility(rival);
    await page.waitForTimeout(400); // snapshot round trip + ab transition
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
  await placeCar(rival, 2530, 1500);
  await placeCar(page, 2450, 1500);
  await prepFire(rival, 3);
  await resetCounters(page);
  await resetCounters(rival);
  await pressAbility(rival);
  await page.waitForTimeout(150);
  let hostSt = await counters(page);
  expect(hostSt.crack, 'host hears the shot relay crack').toBe(1);
  expect(hostSt.boom, 'no boom before the shell bursts').toBe(0);
  await page.waitForTimeout(700);
  hostSt = await counters(page);
  expect(hostSt.crack, 'exactly one crack — the ab transition skips ridge').toBe(1);
  expect(hostSt.boom, 'host hears the relayed blast').toBe(1);
  const rivalSt = await counters(rival);
  expect(rivalSt.crack, "rival's own fire crack").toBe(1);
  expect(rivalSt.boom, "rival's own detonate boom").toBe(1);

  // ============ phase C: the distance gate ============
  // a rival beyond the 700 px radius is silent on the host (1000 px west)
  await placeCar(rival, 1450, 1500);
  await page.waitForFunction(
    () => window.dustValley.scene.scenes[0].remotes.playerList()
      .some((p) => Math.hypot(p.x - 1450, p.y - 1500) < 150),
    null, { timeout: 15000 },
  );
  await prepFire(rival, 0); // comet
  await resetCounters(page);
  await resetCounters(rival);
  await pressAbility(rival);
  await page.waitForTimeout(400);
  const farHost = await counters(page);
  const farRival = await counters(rival);
  expect(farHost.whoosh, 'a rival beyond 700 px is silent').toBe(0);
  expect(farRival.whoosh, 'the rival still hears itself').toBe(1);

  expect(errors, 'no page errors').toEqual([]);
});
