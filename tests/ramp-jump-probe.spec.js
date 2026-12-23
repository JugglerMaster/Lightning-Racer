// tests/ramp-jump-probe.spec.js — §6.4 corner-jump ramp probe, two live tabs
// against their own server.py instance (like flight/tag/gust/bestlap — see
// dedicated-server.js). Phases A-D are single-car mechanics on the host tab
// (the rival just idles in free-play); phase E starts a live race: G2 (2950,
// 1100) sits north of the pad and is earned on the ground, then the launch
// carries the car across gate B's line (2600, 1800 — the checkpoint past the
// landing zone) while still airborne, so pad users never backtrack.
//
// §50 note: the sim is authoritative — every placement below is an admin
// teleport (the marshal channel bestlap/checkpoint use), never a client-side
// seed: the client's updatePlayer physics is skipped online, so rampFly /
// rampCd / vx / vy written locally are dead weight. What the probe observes
// is the host's server row (fly bit, speed, heading, gate) plus the client
// presentation the row drives: localVisuals' flight arc (tint / scale-up /
// shadow detach) and the JUMP! popup + whoosh the fly edge fires — the
// server emits no jump event, so the client's own launch feedback IS the
// edge presentation.
//
// Covers the §6.4 verification list:
//   - launch: a grounded car rolling over the pad (speed > MIN_SPEED, inside
//     the footprint, cooldown ready) gets the momentum kick — the row's speed
//     jumps to max(seed * KICK_MULT, KICK_MIN) and the heading never re-aims
//     (the kick rides the heading it already had) — plus the JUMP! popup, the
//     whoosh, the fly bit, and the flight presentation on the seat's own car
//   - flight lasts RAMPS_FLY_DUR (1.5 s) and steering stays live mid-arc
//   - the per-car RAMPS_CD (7 s) cooldown: a re-trigger while it burns is
//     refused, and the pad fires again once it lapses
//   - AI traffic ignores the ramps entirely (server.py's update_ai/ai_public
//     carry no ramp token; no AI proxy ever lifts off)
//   - airborne gate crossings count: the race server credits gate B while the
//     car is still flying across its line off the pad (G2 was earned on the
//     ground north of it — no backtrack)
//   - hidden-geometry rule (ping-77c705): hidden road can't affect the road
//     above it — the pad's trigger is wider than the visible pad and reaches
//     past the band's west edge onto the asphalt, so cars racing the right
//     straight ABOVE the tucked-under stretch never clipped the phantom
//     trigger (phase 0's negative controls), while the sand side of the mouth
//     still launches (phase E's 2905 seed)
//
// Headless Chromium keeps every page "visible" with rAF running (verified),
// so both tabs simulate physics simultaneously.
const { test, expect } = require('@playwright/test');
const { startDedicatedServer, stopDedicatedServer } = require('./dedicated-server');
const fs = require('fs');
const path = require('path');

const DEDICATED_PORT = 8238;
const ADMIN_PASSWORD = 'ramp-probe';

// 240 s: two tabs x (joinGame <= 40 s + waitPlaying <= 60 s) plus five phases;
// the join windows also ride out a dropout/reconnect cycle under suite load
// (see waitPlaying), and phase E's race start covers the server's stage +
// countdown plus the cooldown loop's waits.
test.setTimeout(240_000);

let dedicated;

test.beforeAll(async () => {
  dedicated = await startDedicatedServer(DEDICATED_PORT, {
    ADMIN_PASSWORD,
  });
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

// The admin channel on a joined tab (same wire path as the bestlap /
// checkpoint probes): log in once, then teleport this seat's own car.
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

// Teleport this tab's own seat to (x, y) through the marshal channel — the
// sim warps (px/py stay at the pre-hop spot for the crossing test, so a hop
// across a gate line credits), heading/speed seed the momentum. heading is
// optional; speed > 0 requires it (the handler rejects the pair otherwise).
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

// Per-frame recorder on the host tab: a game-frame counter (waitFrames reads
// it) plus a ring buffer of the host's server row (x/y/heading/fly/gate) and
// the client presentation mirrors (speed, sprite scale, shadow alpha, tint),
// and counters for the launch popup / whoosh. The rAF callback runs AFTER the
// scene's own update each frame, so a recorded frame already shows the row's
// state.
async function installRampSampler(page) {
  await page.evaluate(() => {
    window.__frames = 0;
    window.__ramp = { frames: [], jump: 0, whoosh: 0 };
    const s = window.dustValley.scene.scenes[0];
    // count JUMP! popups only (CRUNCH! / TRAFFIC HIT / OUT OF FUEL also fire)
    const origPopup = s.showPopup;
    s.showPopup = (msg, seat) => {
      if (msg === 'JUMP!') window.__ramp.jump += 1;
      return origPopup(msg, seat);
    };
    if (window.DustAudio && DustAudio.whoosh) {
      const origWhoosh = DustAudio.whoosh;
      DustAudio.whoosh = function (...args) {
        window.__ramp.whoosh += 1;
        return origWhoosh.apply(this, args);
      };
    }
    const samp = () => {
      window.__frames += 1;
      const sc = window.dustValley.scene.scenes[0];
      if (sc && sc.locals && sc.locals[0]) {
        const l = sc.locals[0];
        const p = l.player;
        const row = sc.remotes.row(l.net.playerId);
        window.__ramp.frames.push({
          f: window.__frames,
          t: performance.now(),
          x: row ? row.x : p.container.x,
          y: row ? row.y : p.container.y,
          h: row ? row.heading : p.heading,
          sp: p.speed || 0,
          fly: !!(row && row.fly),
          pf: !!p.flying,
          gate: row ? (row.gate | 0) : -1,
          scl: p.sprite ? p.sprite.scaleX : 1,
          shA: p.shadow ? p.shadow.alpha : 1,
          tint: p.sprite ? p.sprite.tint : 0,
        });
        if (window.__ramp.frames.length > 900) window.__ramp.frames.shift();
      }
      requestAnimationFrame(samp);
    };
    requestAnimationFrame(samp);
  });
}

// Fixed millisecond waits are fill-rate dependent (dt is clamped to 0.05 s per
// frame), so waitFrames(n) waits for n game frames instead — the same clock
// every state read below advances on.
async function waitFrames(page, n) {
  const f0 = await page.evaluate(() => window.__frames || 0);
  await page.waitForFunction(
    (f) => (window.__frames || 0) >= f,
    f0 + n, { timeout: 20000 },
  );
}

// The host's server-authoritative row (gate index, lap, fly bit).
async function rowState(page) {
  return page.evaluate(() => {
    const s = window.dustValley.scene.scenes[0];
    const row = s.remotes.row(s.locals[0].net.playerId);
    return row ? { gate: row.gate | 0, lap: row.lap | 0, fly: !!row.fly } : null;
  });
}

// The current frame number — every waitLaunch below is anchored to one, so a
// stale flight run (phase A's, phase C's) can never answer for a later seed.
async function markFrames(page) {
  return page.evaluate(() => window.__frames || 0);
}

// Park the host's car on the pad SERVER-SIDE with a heading and a seeded
// speed — the marshal teleport's heading/speed extension. heading/speed set
// the momentum the pad will kick along (it never re-aims). Client-side seeds
// are dead weight since §50: the sim is the only physics.
async function seedOnRamp(page, heading, speed) {
  const pad = await page.evaluate(() => ({ x: RAMPS[0].x, y: RAMPS[0].y }));
  await adminTeleport(page, pad.x, pad.y, heading, speed);
}

// Poll until a flight frame at or after frame `from` appears (the pad fired
// server-side and the fly bit rode the row home) — returns that frame so the
// caller can read the kick off the ring buffer.
async function waitLaunch(page, from, timeout = 8000) {
  await page.waitForFunction(
    (n) => {
      const fr = window.__ramp.frames;
      for (let i = 0; i < fr.length; i++) if (fr[i].f >= n && fr[i].fly) return true;
      return false;
    },
    from, { timeout },
  );
  return page.evaluate((n) => {
    const fr = window.__ramp.frames;
    for (let i = 0; i < fr.length; i++) if (fr[i].f >= n && fr[i].fly) return fr[i];
    return null;
  }, from);
}

// Park the host at one side of gate line `gi`'s snapped edge, computed in
// page space from GATE_LINES (same entries the server mirrors): behind =
// midpoint - normal*110, ahead = midpoint + normal*110. The forward normal
// points along the race direction, so 'ahead' is the side that credits a
// behind->front crossing (server.py _crossed_gate). The hop itself is an
// admin teleport — facing along the line normal, zero momentum.
async function teleportGate(page, side, gi) {
  const spot = await page.evaluate(({ side, gi }) => {
    const ln = GATE_LINES[gi % GATE_LINES.length];
    const D = 110;
    const sgn = side === 'ahead' ? 1 : -1;
    const mx = (ln.x1 + ln.x2) / 2;
    const my = (ln.y1 + ln.y2) / 2;
    return {
      x: Math.max(60, Math.min(WORLD.width - 60, mx + ln.nx * D * sgn)),
      y: Math.max(60, Math.min(WORLD.height - 60, my + ln.ny * D * sgn)),
      heading: Math.atan2(ln.ny, ln.nx),
    };
  }, { side, gi });
  await adminTeleport(page, spot.x, spot.y, spot.heading);
}

// Wait until the server's expected gate index moves off `g` (the crossing
// credited), then sit out GATE_MIN_GAP so the next line isn't skipped.
async function waitGateChange(page, g) {
  await page.waitForFunction(
    (n) => {
      const s = window.dustValley.scene.scenes[0];
      const row = s.remotes.row(s.locals[0].net.playerId);
      return !!(row && (row.gate | 0) !== n);
    },
    g, { timeout: 8000 },
  );
  await page.waitForTimeout(1350); // GATE_MIN_GAP before the next line
}

test('corner-jump ramp probe: launch, hidden-pad clip, flight, cooldown, AI, airborne gate credit', async ({ page, context }) => {
  const rival = await context.newPage();
  const errors = [];
  for (const [tag, p] of [['host', page], ['rival', rival]]) {
    p.on('pageerror', (e) => errors.push(`${tag} pageerror: ${e.message}`));
    p.on('console', (m) => {
      if (m.type() === 'error' && !m.text().includes('favicon')) errors.push(`${tag} console: ${m.text()}`);
    });
  }

  // ---- join both tabs (staggered: two handshakes at once flake) ----
  await joinGame(page, 'RampHost');
  await joinGame(rival, 'RampRival');
  await waitPlaying(page);
  await waitPlaying(rival);

  expect(await page.evaluate(() => window.dustValley.scene.scenes[0].locals.length)).toBe(1);
  expect(await rival.evaluate(() => window.dustValley.scene.scenes[0].locals.length)).toBe(1);

  // the pad exists where the map says it does (§27 rework): a 100 px-wide
  // diagonal asphalt strip (angle PI*0.75 = SW) running off the right
  // straight's west edge into the sand, with gate A (2950,1100) NORTH of it
  // — G2 is earned on the ground before the pad is reached, and launches fly
  // on to G3 (the "after the landing" checkpoint). The server parses the
  // same point off the LDTK (px + width/2) — the launch below fires on a
  // seed aimed at this exact spot, so client/server agreement is proven by
  // the kick landing, not asserted separately.
  const course = await page.evaluate(() => ({
    ramps: RAMPS.map((r) => ({ x: r.x, y: r.y, angle: r.angle || 0 })),
    rampClips: RAMPS_CLIPS,
    halfL: RAMPS_HALF_L, halfW: RAMPS_HALF_W, triggerPad: RAMPS_TRIGGER_PAD,
    minSpeed: RAMPS_MIN_SPEED, flyDur: RAMPS_FLY_DUR,
    cd: RAMPS_CD, kickMult: RAMPS_KICK_MULT, kickMin: RAMPS_KICK_MIN,
    gates: RACE_GATES.map((g) => ({ x: g.x, y: g.y, kind: g.kind })),
    gateLines: GATE_LINES.length,
  }));
  expect(course.ramps.length, 'one launch pad on the map').toBe(1);
  expect(course.ramps[0]).toEqual({ x: 2858, y: 1342, angle: Math.PI * 0.75 });
  // The hidden-geometry rule (ping-77c705) is derived at load: the 'right'
  // band's west edge (x 2900) is the pad's mouth — the band edge facing the
  // pad centre — and the trigger grace (10 px, a car half-width) extends the
  // catch to x 2910. Past that edge the pad is hidden under the asphalt and
  // the trigger goes silent: clip [axis 0 (x), limit 2910, side +1]
  expect(course.rampClips, 'the mouth edge clips the hidden stretch').toEqual([[[0, 2910, 1]]]);
  expect(course.halfL).toBe(60);
  expect(course.halfW, 'pad width = the road width').toBe(50);
  expect(course.triggerPad).toBe(10);
  expect(course.minSpeed).toBe(40);
  expect(course.flyDur).toBe(1.5);
  expect(course.cd).toBe(7);
  expect(course.kickMult).toBe(1.3);
  expect(course.kickMin).toBe(340);
  expect(course.gates.length, '7 gates after the rework').toBe(7);
  expect(course.gateLines, 'every gate has a snapped line').toBe(7);
  expect(course.gates[2], 'gate A: node MR, north of the pad — no backtrack').toEqual({ x: 2950, y: 1100, kind: 'checkpoint' });
  expect(course.gates[3], 'gate B: the bottom road past the landing zone').toEqual({ x: 2600, y: 1800, kind: 'checkpoint' });

  await adminLogin(page);
  await adminLogin(rival);
  await installRampSampler(page);

  // ---- phase 0: the hidden-geometry rule (ping-77c705) — hidden road can't
  // affect the road above it ----
  // The pad's trigger footprint is wider than the visible pad: it reaches
  // past the band's west edge (x 2900) onto the asphalt, where the §34
  // turnout's stub + body are TUCKED UNDER the band. Before the fix a car
  // racing the right straight clipped the invisible pad and launched — the
  // "phantom jump". The fix clips the trigger at the mouth: past the band
  // edge facing the pad centre plus the trigger grace (x > 2910) the pad is
  // silent. Negative controls seed three road positions in the phantom zone
  // and drive south THROUGH the whole trigger region (their windows end at
  // y ~ 1365/1350/1340 for x 2920/2935/2945): no fly bit, no JUMP!, no
  // whoosh. They run BEFORE any launch below — a 7 s rampCd burn from an
  // earlier launch would make a late negative pass trivially. The positive
  // control is phase E's 2905 seed (x ≤ 2910 — the mouth side), which still
  // launches and flies the corner.
  const south = Math.PI; // race direction: fx = sin h, fy = -cos h
  for (const sx of [2920, 2935, 2945]) {
    const mark = await markFrames(page);
    const jump0 = await page.evaluate(() => window.__ramp.jump);
    const whoosh0 = await page.evaluate(() => window.__ramp.whoosh);
    await adminTeleport(page, sx, 1240, south, 120);
    // wait until the car is clear of every trigger window, so the clip's
    // silence is proven over the whole phantom stretch, not just at the entry
    await page.waitForFunction(
      () => {
        const s = window.dustValley.scene.scenes[0];
        const row = s.remotes.row(s.locals[0].net.playerId);
        return !!(row && row.y >= 1390);
      },
      null, { timeout: 8000 },
    );
    const quiet = await page.evaluate((n) => {
      const fr = window.__ramp.frames;
      let fly = false, maxY = 0;
      for (const f of fr) {
        if (f.f < n) continue;
        if (f.fly) fly = true;
        maxY = Math.max(maxY, f.y);
      }
      return { fly, maxY, jump: window.__ramp.jump, whoosh: window.__ramp.whoosh };
    }, mark);
    expect(quiet.fly, `x=${sx}: no launch on the hidden stretch (phantom jump)`).toBe(false);
    expect(quiet.jump, `x=${sx}: no JUMP! popup on the road`).toBe(jump0);
    expect(quiet.whoosh, `x=${sx}: no whoosh on the road`).toBe(whoosh0);
    expect(quiet.maxY, `x=${sx}: the car drove through the trigger region`).toBeGreaterThan(1370);
  }

  // ---- phase A+B: the momentum launch, the arc, steering stays live ----
  // Seed a slow roll WEST across the pad (open sand that way; east is the
  // wall clamp). Speed 200 -> kick = max(200*1.3, 340) = 340 exactly, along
  // the heading it already had.
  const west = -Math.PI / 2;
  const markA = await markFrames(page);
  await seedOnRamp(page, west, 200);
  const launch = await waitLaunch(page, markA);
  expect(launch, 'the pad fired').not.toBeNull();
  expect(launch.sp, 'momentum kick = max(200*1.3, 340) = 340').toBeGreaterThan(330);
  expect(launch.sp, 'kick did not overshoot').toBeLessThan(348);
  // the pad never re-aims: the launch frame's heading is still the seeded one
  const dHead = Math.abs(((launch.h - west + Math.PI) % (2 * Math.PI)) - Math.PI);
  expect(dHead, 'launched along the heading it already had — no re-aim').toBeLessThan(0.03);
  // the launch presentation: the fly edge fires the JUMP! popup + whoosh the
  // offline updatePlayer owned (cars.js), and the row's fly bit now runs this
  // seat's own flight arc (localVisuals)
  const launchFx = await page.evaluate(() => ({
    jump: window.__ramp.jump, whoosh: window.__ramp.whoosh,
  }));
  expect(launchFx.jump, 'JUMP! popup fired once').toBe(1);
  expect(launchFx.whoosh, 'whoosh fired once').toBe(1);

  // steering stays live mid-arc: hold steer RIGHT for the rest of the flight;
  // the heading must carve while airborne (the sim's flying steering path)
  await page.evaluate(() => { DustKeys.setVirtual(0, 'right', true); });
  // land: the fly bit drops when the sim's flight ends
  await page.waitForFunction(() => {
    const s = window.dustValley.scene.scenes[0];
    const row = s.remotes.row(s.locals[0].net.playerId);
    return !!(row && !row.fly);
  }, null, { timeout: 10000 });
  await page.evaluate(() => { DustKeys.setVirtual(0, 'right', false); });
  const arc = await page.evaluate((h0) => {
    const fr = window.__ramp.frames;
    // walk back to the last flight frame, then to the START of that flight
    // run (the launch)
    let li = fr.length - 1;
    while (li > 0 && !fr[li].fly) li--;
    let start = li;
    while (start > 0 && fr[start - 1].fly) start--;
    const airborne = fr.slice(start, li + 1);
    let dmax = 0;
    for (const f of airborne) {
      const d = Math.abs(((f.h - h0 + Math.PI) % (2 * Math.PI)) - Math.PI);
      dmax = Math.max(dmax, d);
    }
    const t0 = airborne.length ? airborne[0].t : 0;
    const t1 = airborne.length ? airborne[airborne.length - 1].t : 0;
    return {
      dmax, frames: airborne.length, dur: (t1 - t0) / 1000,
      sawFlyingFlag: airborne.some((f) => f.pf),
      maxScl: Math.max(...airborne.map((f) => f.scl), 1),
      minShA: Math.min(...airborne.map((f) => f.shA), 1),
      sawTint: airborne.some((f) => f.tint === 0xffb37a),
      base: CAR_BASE_SCALE,
    };
  }, west);
  expect(arc.dmax, 'steering stayed live mid-arc').toBeGreaterThan(0.1);
  expect(arc.frames, 'the arc spanned a real flight window').toBeGreaterThan(10);
  expect(arc.dur, 'the flight burned the full 1.5 s window').toBeGreaterThan(1.2);
  expect(arc.dur, 'and did not overshoot').toBeLessThan(2.3);
  expect(arc.sawFlyingFlag, 'the row\'s fly bit mirrors onto p.flying').toBe(true);
  // the seat's OWN car shows the flight: sprite lifts off, shadow detaches
  // and fades, the launch tint rides the body
  expect(arc.maxScl, 'the car lifts off — sprite scale-up').toBeGreaterThan(arc.base * 1.1);
  expect(arc.minShA, 'the shadow detaches and fades').toBeLessThan(0.12);
  expect(arc.sawTint, 'launch tint (orange) rides the car').toBe(true);

  // ---- phase C: the 7 s per-car cooldown ----
  // right after landing the cooldown still has ~4.5 s left (7 - 1.5 flight -
  // the arc wait above): a re-trigger while it burns is refused
  const jumpBefore = await page.evaluate(() => window.__ramp.jump);
  await page.waitForTimeout(500);
  const markC = await markFrames(page);
  await seedOnRamp(page, west, 250);
  // no launch while the cooldown burns: 1.5 s of watch (cd has >= 3 s left)
  await page.waitForTimeout(1500);
  const blocked = await page.evaluate((n) => {
    const fr = window.__ramp.frames;
    let fly = false;
    for (const f of fr) if (f.f >= n && f.fly) fly = true;
    return { fly, jump: window.__ramp.jump };
  }, markC);
  expect(blocked.fly, 'cooldown blocks a re-launch').toBe(false);
  expect(blocked.jump, 'no second JUMP! while cooling down').toBe(jumpBefore);
  // once the cooldown lapses the pad fires again: re-seed until the kick
  // lands (each attempt puts the car on the pad only once the timer is
  // spent — a blocked seed rolls off into the open sand, so no phantom fire)
  let launch2 = null;
  const deadline = Date.now() + 14000;
  while (Date.now() < deadline && !launch2) {
    const mark = await markFrames(page);
    await seedOnRamp(page, west, 250);
    try {
      launch2 = await waitLaunch(page, mark, 1600);
    } catch (e) { /* cooldown still burning — re-seed */ }
    await page.waitForTimeout(400);
  }
  expect(launch2, 'pad fires again after the cooldown').not.toBeNull();
  expect(await page.evaluate(() => window.__ramp.jump), 'exactly one new JUMP!').toBe(jumpBefore + 1);
  // land the second flight before phase D reads the board
  await page.waitForFunction(() => {
    const s = window.dustValley.scene.scenes[0];
    const row = s.remotes.row(s.locals[0].net.playerId);
    return !!(row && !row.fly);
  }, null, { timeout: 10000 });

  // ---- phase D: AI commits through the ramp mouth, never launches (§61) ----
  // server.py is the only AI authority in multiplayer. §61 changed the old
  // "AI ignores the ramps" invariant: ramp approach corridors are now commit
  // segments — the curvature cap reads them as straight and the AI never
  // brakes for a jump — so the route code legitimately mentions ramps inside
  // update_ai. What must still never reach the AI is launch PHYSICS: the
  // AI_RAMP_* kick constants belong to the compile-time landing validation
  // only, ramp-flight state (rampFly/rampCd) is a player-only field, and
  // ai_public carries no flight bit — an AI car can never lift off on any
  // client. The runtime checks below are the real guarantee; these static
  // checks catch a launch path being wired into the AI authority.
  const src = fs.readFileSync(path.join(__dirname, '..', 'server.py'), 'utf8');
  const fnBody = (name) => {
    const start = src.indexOf(`def ${name}(`);
    expect(start, `${name} exists in server.py`).toBeGreaterThan(-1);
    const rest = src.slice(start);
    const m = rest.match(/\n    (?:async )?def /);
    return rest.slice(0, m ? m.index : rest.length);
  };
  expect(fnBody('update_ai'), 'update_ai never applies ramp launch physics').not.toMatch(/AI_RAMP_|rampFly|rampCd/);
  expect(fnBody('ai_public'), 'ai_public never carries ramp/flight state').not.toMatch(/ramp|fly/);
  // runtime: AI dots keep rolling, and no AI proxy ever lifts off (flight is
  // the only thing that scales a car sprite, and AI have no such path)
  const aiBefore = await page.evaluate(() => window.dustValley.scene.scenes[0].remotes.aiDots().map((a) => ({ x: a.x, y: a.y })));
  await waitFrames(page, 40);
  const aiCheck = await page.evaluate((before) => {
    const s = window.dustValley.scene.scenes[0];
    const after = s.remotes.aiDots().map((a) => ({ x: a.x, y: a.y }));
    let moved = 0;
    for (let i = 0; i < Math.min(before.length, after.length); i++) {
      if (Math.hypot(after[i].x - before[i].x, after[i].y - before[i].y) > 2) moved++;
    }
    let maxScale = 0, count = 0;
    const walk = (list) => {
      for (const o of list) {
        if (o && o.texture && /^ai_/.test(o.texture.key)) { count++; maxScale = Math.max(maxScale, o.scaleX); }
        if (o && o.list && o.list.length) walk(o.list);
      }
    };
    walk(s.children.list);
    return { count, maxScale, moved, base: CAR_BASE_SCALE, n: after.length };
  }, aiBefore);
  expect(aiCheck.n, 'server AI traffic is present').toBeGreaterThan(0);
  expect(aiCheck.moved, 'AI dots keep rolling').toBeGreaterThan(0);
  expect(aiCheck.count, 'AI proxies are on the board').toBeGreaterThan(0);
  expect(aiCheck.maxScale, 'no AI proxy ever lifts off').toBeLessThanOrEqual(aiCheck.base * 1.01);

  // ---- phase E: pad users never backtrack — G2 is earned on the ground,
  // the launch carries the car across the NEXT line (G3) airborne ----
  // start a live race from the fountain menu (>=2 racers), then teleport the
  // host across gates 1 and 2 ON THE GROUND — G2 (2950,1100) sits north of
  // the pad, so the normal racing line earns it before the pad is ever
  // reached. The pad then launches the host across G3's line while still
  // flying: forward progress from the landing zone, no trip back through
  // the pad for a checkpoint already cleared.
  await adminTeleport(page, 1600, 1200, null, 0);
  await adminTeleport(rival, 1620, 1220, null, 0);
  await page.waitForFunction(
    () => window.dustValley.scene.scenes[0].locals[0].fmOpen,
    null, { timeout: 6000 },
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
  // GO just landed: wait out the server's GATE_MIN_GAP grace so the first
  // teleport isn't silently skipped
  await page.waitForTimeout(1400);

  // cross the ground gates until the expected gate is G3 (index 3) — each
  // hop is behind->ahead across the CURRENT line, self-correcting like the
  // bestlap probe's drive loop
  for (let i = 0; i < 4; i++) {
    const st = await rowState(page);
    if (st.gate >= 3) break;
    await teleportGate(page, 'behind', st.gate);
    await page.waitForTimeout(260); // let the behind position relay land
    await teleportGate(page, 'ahead', st.gate);
    await waitGateChange(page, st.gate);
  }
  const gateBeforeLaunch = await rowState(page);
  expect(gateBeforeLaunch.gate, 'expected gate is G3 before the launch').toBe(3);

  // launch aimed at G3's line midpoint at Comet top speed; the flight (~600 px
  // of clean air) carries it across G3's line while still airborne (the pad
  // never re-aims — this heading IS the shortcut line). Seed ON THE ROAD, a
  // few px inside the pad's trigger footprint — the way a car racing the
  // right straight meets the pad. Seeding on the sand at the pad centre
  // instead would be unphysical: a grounded car on sand is speed-capped
  // before the trigger fires (sandSpeed), so the seeded 350 would arrive
  // clamped to ~192 px/s and the pad would kick its 340 px/s floor — a ~480 px
  // arc that lands short of the line. On asphalt the kick is the full
  // 350 * 1.3.
  const jumpBeforeE = await page.evaluate(() => window.__ramp.jump);
  const markE = await markFrames(page);
  const seed = await page.evaluate(() => {
    const ln = GATE_LINES[3]; // gate B — the checkpoint past the landing zone
    const mx = (ln.x1 + ln.x2) / 2;
    const my = (ln.y1 + ln.y2) / 2;
    const sx = 2905, sy = 1360; // right straight (x 2900..3000), in the trigger
    const heading = Math.atan2(mx - sx, -(my - sy));
    return { sx, sy, heading };
  });
  await adminTeleport(page, seed.sx, seed.sy, seed.heading, 350);
  // the server credits G3 once the relayed segment crosses its line
  await page.waitForFunction(
    () => {
      const s = window.dustValley.scene.scenes[0];
      const row = s.remotes.row(s.locals[0].net.playerId);
      return !!(row && (row.gate | 0) >= 4);
    },
    null, { timeout: 15000 },
  );
  expect(await page.evaluate(() => window.__ramp.jump), 'the shortcut launch fired').toBe(jumpBeforeE + 1);
  // find the frame where G3's signed offset flipped behind->ahead and prove
  // the car was still airborne on it — anchored to the LAST launch (phase
  // E's pad flight) so the earlier westward arcs (which stay at y ~ 1342,
  // far north of G3's line) can't be mistaken for the credit
  const cross = await page.evaluate(() => {
    const ln = GATE_LINES[3];
    const mx = (ln.x1 + ln.x2) / 2;
    const my = (ln.y1 + ln.y2) / 2;
    const fr = window.__ramp.frames;
    // walk back to the last flight frame, then to the start of that flight run
    let li = fr.length - 1;
    while (li > 0 && !fr[li].fly) li--;
    let start = li;
    while (start > 0 && fr[start - 1].fly) start--;
    const s = (f) => (f.x - mx) * ln.nx + (f.y - my) * ln.ny;
    for (let i = start + 1; i <= li; i++) {
      const a = s(fr[i - 1]), b = s(fr[i]);
      if (a < 0 && b >= 0) return { flyAtCross: fr[i].fly, flyBefore: fr[i - 1].fly };
    }
    return null;
  });
  expect(cross, "the flight crossed G3's line behind->ahead").not.toBeNull();
  expect(cross.flyAtCross, 'gate G3 was crossed WHILE AIRBORNE').toBe(true);

  expect(errors).toEqual([]);
});