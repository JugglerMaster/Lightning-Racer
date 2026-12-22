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
//   - handling (the §14 core): while dancing the sand penalty lifts and the
//     top-speed cap rises to the car's raw maximum; steering is NOT touched
//     (§53 — the 2.5x turn multiplier is gone, user ask 2026-12-18). Online
//     the SERVER sim owns all of it (tools/sim.py update_player reads the
//     mirrored modeInfo), so the probe measures the achieved behaviour
//     through the mirrored snapshot fields (speed / heading), not the
//     client's own physics fields
//
// Covers PLAN §14's verification list end to end:
//   - solo start: one driver at the plaza starts the dance through the menu
//     (the <2 refusal never fires for DANCE)
//   - banner: the HUD reads 'DANCE MODE'
//   - music: DustAudio.musicPlaying flips true on start and false on stop
//   - strobe: the fountain glow sprite rides along while the party is up
//   - handling (the §14 core): on open sand the dance cap is the car's raw
//     maxSpeed (effectiveMaxSpeed 350 vs 192.5 sand-capped), the achieved top
//     speed climbs with it, and a sustained left turn carves exactly as tight
//     as off-dance (§53 steering parity)
//   - DANCE-again stop: pressing the menu entry a second time ends the mode
//     cleanly (music off, banner/strobe hidden)
//   - STOP-entry stop: key 3 ends it too
//
// Dedicated server instance: dance state is per-world, and on the shared
// suite server a sibling probe could start a race/tag first and this probe's
// start request would be refused (server.py handle_mode: start while a mode
// is running is a no-op). One private instance keeps the world empty.
//
// §50 note: the sim is server-authoritative — every placement goes through
// the admin teleport channel (the tab admin-logs-in on its own seat), not
// client-side container/velocity writes, which online are inert (the next
// snapshot overwrites them). The velocity seeds are the teleport's heading +
// speed extension; the peak sampler reads the mirrored p.speed (p.vx/p.vy
// never mirror).
const { test, expect } = require('@playwright/test');
const { startDedicatedServer, stopDedicatedServer } = require('./dedicated-server');

test.setTimeout(150_000);

// headless audio: the join click is a real gesture, but the autoplay flag
// removes any doubt about the AudioContext starting (see tests/sound-probe)
test.use({ launchOptions: { args: ['--autoplay-policy=no-user-gesture-required'] } });

const DEDICATED_PORT = 8249;
const ADMIN_PASSWORD = 'dance-probe';
let dedicated = null;

test.beforeAll(async () => {
  dedicated = await startDedicatedServer(DEDICATED_PORT, { ADMIN_PASSWORD });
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

// The admin channel on the joined tab (same wire path as the fountain /
// checkpoint probes): log in once, then teleport this seat's own car.
// Server-authoritative since §50 — the sim warps (+ optionally seeds
// momentum from heading + speed) and the client snaps from the next snapshot.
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
// server clamps the landing spot to the course walls, zeroes momentum when
// no speed is given, and seeds vx/vy from heading + speed when both are.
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

// teleport onto the plaza centre and wait until the server has opened the
// menu there (proximity is server-side — the mirror carries fmOpen back)
async function parkAtFountain(page) {
  await adminTeleport(page, 1600, 1200, Math.PI / 2);
  await page.waitForFunction(
    () => window.dustValley.scene.scenes[0].locals[0].fmOpen,
    null, { timeout: 8000 },
  );
  // the strip renders a frame or two after fmOpen flips (online the client's
  // per-frame renderFountainStrip pass writes stripState) — under 4-worker
  // load that gap is wide enough for a read to land in it, so settle on the
  // strip itself, not just the flag
  await page.waitForFunction(
    () => !!window.dustValley.scene.scenes[0].huds[0].stripState,
    null, { timeout: 5000 },
  );
}

async function hold(page, action) {
  await page.evaluate((a) => DustKeys.setVirtual(0, a, true), action);
}

async function release(page, action) {
  await page.evaluate((a) => DustKeys.setVirtual(0, a, false), action);
}

async function placeCar(page, x, y) {
  await adminTeleport(page, x, y, Math.PI / 2);
}

// Fire fountain item idx (0-based; DANCE is 4 / key 5) with its number key —
// §17: the press is the selection and the activation, no E confirm. Online
// the press streams to the server (sendInput drains the seat's queue) and the
// answer rides the next snapshot row, so wait for the mirrored state to
// actually move instead of a fixed settle. Returns the seat's fmHint: a
// blocked press leaves the refusal reason there, a fired item closes the menu
// (hint stays '').
async function fireItem(page, idx) {
  const before = await page.evaluate(() => {
    const l = window.dustValley.scene.scenes[0].locals[0];
    return { fmOpen: !!l.fmOpen, fmHint: l.fmHint || '' };
  });
  await page.evaluate((i) => {
    DustKeys.setVirtual(0, 'car' + (i + 1), true);
    DustKeys.setVirtual(0, 'car' + (i + 1), false);
  }, idx);
  await page.waitForFunction((b) => {
    const l = window.dustValley.scene.scenes[0].locals[0];
    return (l.fmHint || '') !== b.fmHint || !!l.fmOpen !== b.fmOpen;
  }, before, { timeout: 8000 });
  // one more snapshot beat so the read can't race a follow-up row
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

// peak speed recorder over open sand (rAF-sampled, same pattern as the gust
// probe). Online p.vx/p.vy are frozen — the snapshot only mirrors p.speed —
// so the sampler reads that. Reset with resetPeak() before each run.
async function installPeakSampler(page) {
  await page.evaluate(() => {
    window.__peak = { speed: 0 };
    const samp = () => {
      const g = window.dustValley;
      const s = g && g.scene && g.scene.scenes[0];
      if (s && s.locals && s.locals[0]) {
        const p = s.locals[0].player;
        window.__peak.speed = Math.max(window.__peak.speed, p.speed || 0);
      }
      requestAnimationFrame(samp);
    };
    requestAnimationFrame(samp);
  });
}

async function resetPeak(page) {
  await page.evaluate(() => { window.__peak = { speed: 0 }; });
}

async function readPeak(page) {
  return page.evaluate(() => window.__peak);
}

// drive the open-sand runs: full throttle for `ms`, sampling the peak speed.
// Returns the sampler's record. `seed` presets the forward speed (px/s, east)
// via the teleport's heading + speed extension (§50 note in the header) so
// the run measures the cap/terminal climb instead of the accel ramp — and
// keeps the car inside the field for the whole window either way.
async function sandRun(page, ms, seed) {
  // west field: open sand, clear of traffic; facing east
  await adminTeleport(page, 700, 1000, Math.PI / 2, seed);
  await page.waitForTimeout(200);
  await resetPeak(page);
  await hold(page, 'up');
  await page.waitForTimeout(ms);
  await release(page, 'up');
  return readPeak(page);
}

// sustained left turn: full throttle + full left for `ms`, heading delta in
// radians. The steer-hold charge saturates after ~0.75 s, so past that the
// speed term of turnMul fully recovers and dance and no-dance carve the same
// heading delta — §53 removed the 2.5x turn multiplier (user ask
// 2026-12-18). The heading delta stays valid online: the sim accumulates
// heading unwrapped and the client tracks it through small per-snapshot
// deltas (remote.js).
async function turnRun(page, ms, seed) {
  await adminTeleport(page, 700, 1000, Math.PI / 2, seed);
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
  // admin session: every placement below is a server warp (§50 note)
  await adminLogin(page);
  await installPeakSampler(page);

  // ---- phase 0: free-roam baseline + menu shape ----
  const before = await partyState(page);
  expect(before.mode, 'no mode before the probe starts').toBeNull();
  expect(before.music, 'no disco loop before the probe starts').toBe(false);
  expect(before.strobe, 'fountain strobe dark before the probe starts').toBe(false);

  // ---- phase 1: start DANCE through the fountain menu, solo ----
  // the menu is the HUD strip now (§17): six entries with their number keys
  // (§59 added LAPS), blocked ones dimmed instead of vanishing
  await parkAtFountain(page);
  const strip = await readStrip(page);
  expect(strip, 'the strip is the fountain menu').not.toBeNull();
  const entries = strip.filter((e) => e.text !== ' · ');
  expect(entries.length, 'menu carries 6 entries (RACE/TAG/STOP/RESTART/DANCE/LAPS)').toBe(6);
  expect(entries[0].text, 'first entry carries its number key').toBe('1 RACE');
  expect(entries[4].text, 'the fifth entry is DANCE').toContain('DANCE');
  expect(entries[5].text, 'the sixth entry is LAPS (§59)').toContain('LAPS');
  // solo at the plaza: DANCE is the party item (§14) and §57/§59 made RACE
  // and LAPS solo-legal for a joined driver; TAG keeps its 2+ rule and STOP
  // has no mode to end
  expect(entries[4].ready, 'solo driver may start DANCE').toBe(true);
  expect(entries[0].ready, '§57: a solo driver may start RACE').toBe(true);
  expect(entries[5].ready, '§59: a solo driver may set LAPS').toBe(true);
  expect(entries[1].ready, 'TAG needs 2+ drivers').toBe(false);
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
  // penalty and the damage stoppers are both lifted while dancing. The cap
  // itself lives in the server sim (effectiveMaxSpeed never mirrors), so it
  // is proven through the achieved climb: seeded at 250, the car climbs past
  // the 192.5 sand cap toward the 300 sand terminal.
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
  // caps Lightning at 192.5 px/s, so the seeded 250 decays instead of climbs
  const plainRun = await sandRun(page, 1500, 250);
  const plainTurn = await turnRun(page, 2000, 150);

  // the dance handling advantages, measured against the same car on the
  // same sand: achieved top speed ~1.5x (the cap itself — 350 vs 192.5 —
  // lives in the server sim and never mirrors; the achieved speeds carry
  // that comparison). Steering is not one of them: §53 (user ask
  // 2026-12-18) removed the 2.5x turn multiplier, so the same car on the
  // same sand carves the same heading delta with and without the party —
  // the steer-hold charge saturates by ~0.75 s and both runs sit past the
  // 90 px/s dull knee, so the speed term of turnMul fully recovers in both.
  expect(danceRun.speed / plainRun.speed, 'dance lifts the achieved top speed').toBeGreaterThan(1.2);
  expect(danceTurn / plainTurn, 'dance leaves steering exactly as free roam (§53)').toBeGreaterThan(0.9);
  expect(danceTurn / plainTurn, 'dance leaves steering exactly as free roam (§53)').toBeLessThan(1.1);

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
