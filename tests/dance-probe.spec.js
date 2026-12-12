// tests/dance-probe.spec.js — §14 dance mode ("the fountain party") probe,
// ONE live tab against server.py (see playwright.config.js + dedicated-server).
//
// Dance is the one fountain mode that works solo — no second driver, no
// staging, no countdown, no laps: the server carries it as a single on/off
// flag (server.py _start_dance broadcasts {t:'mode', mode:'dance'} and the
// mode ends only on an explicit stop). The client does the rest:
//   - menu: fountain entry 5 selects DANCE; pressing it again sends stop
//     (js/main.js updateFountainMenu)
//   - audio: DustAudio.startMusic/stopMusic run a procedural 124 BPM disco
//     loop off each client's own clock (js/audio.js)
//   - visuals: the fountain strobe + red roof lamps are pure client render
//     from mode state + local clock (js/main.js updateDanceFx, js/remote.js)
//   - handling: while dancing, turn rate x2.5, the sand penalty lifts and the
//     top-speed cap rises to the car's raw maximum (js/cars.js updatePlayer)
//
// Covers PLAN §14's verification list end to end:
//   - solo start: one driver at the plaza starts the dance through the menu
//     (the <2 refusal never fires for DANCE)
//   - banner: the HUD reads 'DANCE MODE'
//   - music: DustAudio.musicPlaying flips true on start and false on stop
//   - strobe: the fountain glow sprite rides along while the party is up
//   - handling (the §14 core): on open sand the dance cap is the car's raw
//     maxSpeed (effectiveMaxSpeed 350 vs 192.5 sand-capped), the achieved top
//     speed climbs with it, and a sustained left turn carves far tighter
//   - DANCE-again stop: pressing the menu entry a second time ends the mode
//     cleanly (music off, banner/strobe hidden)
//   - STOP-entry stop: key 3 ends it too
//
// Dedicated server instance: dance state is per-world, and on the shared
// suite server a sibling probe could start a race/tag first and this probe's
// start request would be refused (server.py handle_mode: start while a mode
// is running is a no-op). One private instance keeps the world empty.
const { test, expect } = require('@playwright/test');
const { startDedicatedServer, stopDedicatedServer } = require('./dedicated-server');

test.setTimeout(150_000);

// headless audio: the join click is a real gesture, but the autoplay flag
// removes any doubt about the AudioContext starting (see tests/sound-probe)
test.use({ launchOptions: { args: ['--autoplay-policy=no-user-gesture-required'] } });

const DEDICATED_PORT = 8237;
let dedicated = null;

test.beforeAll(async () => {
  dedicated = await startDedicatedServer(DEDICATED_PORT);
});

test.afterAll(async () => {
  stopDedicatedServer(dedicated);
  dedicated = null;
});

async function joinGame(page) {
  await page.goto(dedicated.base + '/');
  await page.fill('#nameInput', 'DanceSolo');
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
  await page.waitForFunction(
    () => {
      const s = window.dustValley.scene.scenes[0];
      return !!(s && s.state && s.state.mode === 'playing');
    },
    null, { timeout: 20000 },
  );
}

// teleport onto the plaza centre and let the position sync land — the server
// gates mode requests on the fountain radius (same 130 px the race/tag
// probes rely on)
async function parkAtFountain(page) {
  await page.evaluate(() => {
    const p = window.dustValley.scene.scenes[0].locals[0].player;
    p.container.x = 1600;
    p.container.y = 1200;
    p.heading = Math.PI / 2;
    p.vx = 0;
    p.vy = 0;
  });
  await page.waitForTimeout(400);
  await page.waitForFunction(
    () => window.dustValley.scene.scenes[0].locals[0].fmOpen,
    null, { timeout: 8000 },
  );
}

function tap(page, action) {
  return page.evaluate((a) => {
    DustKeys.setVirtual(0, a, true);
    DustKeys.setVirtual(0, a, false);
  }, action);
}

async function hold(page, action) {
  await page.evaluate((a) => DustKeys.setVirtual(0, a, true), action);
}

async function release(page, action) {
  await page.evaluate((a) => DustKeys.setVirtual(0, a, false), action);
}

async function placeCar(page, x, y) {
  await page.evaluate(({ x, y }) => {
    const p = window.dustValley.scene.scenes[0].locals[0].player;
    p.container.x = x;
    p.container.y = y;
    p.heading = Math.PI / 2; // facing east, down the open-sand field
    p.vx = 0;
    p.vy = 0;
  }, { x, y });
}

// Fire fountain item idx (0-based; DANCE is 4 / key 5) with its number key —
// §17: the press is the selection and the activation, no E confirm. Returns
// the seat's fmHint: a blocked press leaves the refusal reason there, a fired
// item closes the menu (hint stays '').
async function fireItem(page, idx) {
  await tap(page, 'car' + (idx + 1));
  await page.waitForTimeout(150);
  return page.evaluate(
    () => window.dustValley.scene.scenes[0].locals[0].fmHint,
  );
}

// The HUD service strip (§17): one entry per menu item, each carrying its own
// number key, blocked items dimmed (ready: false); ' · ' separators between.
async function readStrip(page) {
  return page.evaluate(() => {
    const s = window.dustValley.scene.scenes[0];
    const st = s.huds[0].stripState;
    return st ? st.map((e) => ({ text: e.text, ready: e.ready })) : null;
  });
}

// snapshot of everything the probe asserts about the party state
async function partyState(page) {
  return page.evaluate(() => {
    const s = window.dustValley.scene.scenes[0];
    const hud = s.huds[0];
    return {
      mode: s.modeInfo ? s.modeInfo.kind : null,
      banner: hud.tagText.text,
      bannerVisible: hud.tagText.visible,
      music: window.DustAudio ? window.DustAudio.musicPlaying : null,
      strobe: s.danceGlow ? s.danceGlow.visible : null,
      lamp: !!(s.locals[0] && (s.locals[0].danceRig || s.locals[0].danceLight)),
      rays: !!(s.locals[0] && s.locals[0].danceRig && s.locals[0].danceRig.rays && s.locals[0].danceRig.rays.length === 5),
    };
  });
}

// peak speed + effective top-speed recorder over open sand (rAF-sampled,
// same pattern as the gust probe). Reset with resetPeak() before each run.
async function installPeakSampler(page) {
  await page.evaluate(() => {
    window.__peak = { speed: 0, ems: 0 };
    const samp = () => {
      const g = window.dustValley;
      const s = g && g.scene && g.scene.scenes[0];
      if (s && s.locals && s.locals[0]) {
        const p = s.locals[0].player;
        window.__peak.speed = Math.max(window.__peak.speed, Math.hypot(p.vx, p.vy));
        window.__peak.ems = Math.max(window.__peak.ems, p.effectiveMaxSpeed || 0);
      }
      requestAnimationFrame(samp);
    };
    requestAnimationFrame(samp);
  });
}

async function resetPeak(page) {
  await page.evaluate(() => { window.__peak = { speed: 0, ems: 0 }; });
}

async function readPeak(page) {
  return page.evaluate(() => window.__peak);
}

// drive the open-sand runs: full throttle for `ms`, sampling the peak speed
// and the effective top-speed cap the physics actually applied. Returns the
// sampler's record. `seed` presets the forward speed (px/s, east) so the run
// measures the cap/terminal climb instead of the accel ramp — and keeps the
// car inside the field for the whole window either way.
async function sandRun(page, ms, seed) {
  await page.evaluate((s) => {
    const p = window.dustValley.scene.scenes[0].locals[0].player;
    p.container.x = 700; // west field: open sand, clear of traffic
    p.container.y = 1000;
    p.heading = Math.PI / 2; // facing east
    p.vx = s;
    p.vy = 0;
  }, seed);
  await page.waitForTimeout(200);
  await resetPeak(page);
  await hold(page, 'up');
  await page.waitForTimeout(ms);
  await release(page, 'up');
  return readPeak(page);
}

// sustained left turn: full throttle + full left for `ms`, heading delta in
// radians. The steer-hold charge saturates after ~1 s, so past that the only
// difference between dance and no-dance is the 2.5x turn multiplier.
async function turnRun(page, ms, seed) {
  await page.evaluate((s) => {
    const p = window.dustValley.scene.scenes[0].locals[0].player;
    p.container.x = 700;
    p.container.y = 1000;
    p.heading = Math.PI / 2;
    p.vx = s;
    p.vy = 0;
  }, seed);
  await page.waitForTimeout(200);
  const h0 = await page.evaluate(
    () => window.dustValley.scene.scenes[0].locals[0].player.heading,
  );
  await hold(page, 'up');
  await hold(page, 'left');
  await page.waitForTimeout(ms);
  await release(page, 'up');
  await release(page, 'left');
  const h1 = await page.evaluate(
    () => window.dustValley.scene.scenes[0].locals[0].player.heading,
  );
  return Math.abs(h1 - h0);
}

test('dance probe: solo menu start, banner, music, strobe, sand handling, DANCE-again stop', async ({ page }) => {
  const errors = [];
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  page.on('console', (m) => {
    if (m.type() === 'error' && !m.text().includes('favicon')) errors.push('console: ' + m.text());
  });

  await joinGame(page);
  await installPeakSampler(page);

  // ---- phase 0: free-roam baseline + menu shape ----
  const before = await partyState(page);
  expect(before.mode, 'no mode before the probe starts').toBeNull();
  expect(before.music, 'no disco loop before the probe starts').toBe(false);
  expect(before.strobe, 'fountain strobe dark before the probe starts').toBe(false);

  // ---- phase 1: start DANCE through the fountain menu, solo ----
  // the menu is the HUD strip now (§17): five entries with their number keys,
  // blocked ones dimmed instead of vanishing
  await parkAtFountain(page);
  const strip = await readStrip(page);
  expect(strip, 'the strip is the fountain menu').not.toBeNull();
  const entries = strip.filter((e) => e.text !== ' · ');
  expect(entries.length, 'menu carries 5 entries (RACE/TAG/STOP/RESTART/DANCE)').toBe(5);
  expect(entries[0].text, 'first entry carries its number key').toBe('1 RACE');
  expect(entries[4].text, 'the fifth entry is DANCE').toContain('DANCE');
  // solo at the plaza: only DANCE is ready — the NEED 2+ DRIVERS refusal never
  // fires for the party (§14), and STOP has no mode to end
  expect(entries[4].ready, 'solo driver may start DANCE').toBe(true);
  expect(entries[0].ready, 'RACE needs 2+ drivers').toBe(false);
  expect(entries[2].ready, 'STOP needs a running mode').toBe(false);

  // the number key IS the activation — DANCE (key 5) fires it directly;
  // the server broadcasts the mode flag
  await fireItem(page, 4);
  await page.waitForFunction(
    () => {
      const s = window.dustValley.scene.scenes[0];
      return !!(s.modeInfo && s.modeInfo.kind === 'dance');
    },
    null, { timeout: 10000 },
  );

  // the party is up: banner, disco loop, strobe, roof lamp all alive
  await page.waitForTimeout(600); // let updateDanceFx spin a few frames
  const on = await partyState(page);
  expect(on.mode).toBe('dance');
  expect(on.banner, 'HUD banner reads DANCE MODE').toBe('DANCE MODE');
  expect(on.bannerVisible).toBe(true);
  expect(on.music, 'the disco loop is running').toBe(true);
  expect(on.strobe, 'fountain strobe is lit').toBe(true);
  expect(on.lamp, 'local seat got its roof lamp').toBe(true);

  // ---- phase 2: handling on open sand — cap, speed, turn ----
  // park the car away from the plaza first (the menu must not interfere)
  await placeCar(page, 700, 1000);
  await page.waitForTimeout(300);

  // seeded at 250 px/s: the dance terminal on sand is accel/drag = 300 (the
  // 350 cap never binds), so 1.5 s climbs well past it without the car
  // leaving the field
  const danceRun = await sandRun(page, 1500, 250);
  // the dance cap is the car's raw maxSpeed (Lightning: 350) — the sand
  // penalty and the damage stoppers are both lifted while dancing
  expect(danceRun.ems, 'dance cap = raw maxSpeed on sand').toBeGreaterThan(330);
  expect(danceRun.speed, 'the car climbs toward the sand terminal').toBeGreaterThan(260);

  const danceTurn = await turnRun(page, 2000, 150);

  // ---- phase 3: DANCE-again ends the party ----
  // the car is still parked on the plaza? No — it drove off. Walk it back
  // and press the DANCE key a second time: while the party is up, DANCE maps
  // to stop, same as the STOP entry.
  await parkAtFountain(page);
  const offStrip = (await readStrip(page)).filter((e) => e.text !== ' · ');
  expect(offStrip[4].ready, 'DANCE again offers to end the party').toBe(true);
  await fireItem(page, 4);
  await page.waitForFunction(
    () => window.dustValley.scene.scenes[0].modeInfo === null,
    null, { timeout: 10000 },
  );
  const off = await partyState(page);
  expect(off.mode).toBeNull();
  expect(off.bannerVisible, 'banner hides when the party ends').toBe(false);
  expect(off.music, 'the disco loop stops').toBe(false);
  expect(off.strobe, 'the strobe goes dark').toBe(false);

  // ---- phase 4: plain-sand baseline (no dance) — the cap bites again ----
  // same seed as the dance speed run, but the sand penalty (sandSpeed 0.55)
  // caps Lightning at 192.5 px/s
  const plainRun = await sandRun(page, 1500, 250);
  expect(plainRun.ems, 'sand cap returns once the music stops')
    .toBeLessThan(danceRun.ems * 0.7); // 192.5 vs 350 — wide margin
  const plainTurn = await turnRun(page, 2000, 150);

  // the dance handling advantages, measured against the same car on the
  // same sand: cap ~1.8x, top speed ~1.5x, sustained turn ~2x
  expect(danceRun.ems / plainRun.ems, 'dance lifts the sand cap').toBeGreaterThan(1.4);
  expect(danceRun.speed / plainRun.speed, 'dance lifts the achieved top speed').toBeGreaterThan(1.2);
  expect(danceTurn / plainTurn, 'dance greases the floor (2.5x turn)').toBeGreaterThan(1.5);

  // ---- phase 5: restart through the menu, then stop with the STOP entry ----
  await parkAtFountain(page);
  await fireItem(page, 4);
  await page.waitForFunction(
    () => {
      const s = window.dustValley.scene.scenes[0];
      return !!(s.modeInfo && s.modeInfo.kind === 'dance');
    },
    null, { timeout: 10000 },
  );
  expect((await partyState(page)).music, 'music restarts with the party').toBe(true);

  // STOP entry (key 3) — the other legal off switch
  await parkAtFountain(page);
  await fireItem(page, 2);
  await page.waitForFunction(
    () => window.dustValley.scene.scenes[0].modeInfo === null,
    null, { timeout: 10000 },
  );
  const stopped = await partyState(page);
  expect(stopped.mode).toBeNull();
  expect(stopped.music, 'STOP entry halts the disco').toBe(false);

  expect(errors, 'no page errors during the dance run').toEqual([]);
});
