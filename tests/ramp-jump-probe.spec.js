// tests/ramp-jump-probe.spec.js — §6.4 corner-jump ramp probe, two live tabs
// against their own server.py instance (like flight/tag/gust — see
// dedicated-server.js). Phases A-D are single-car mechanics on the host tab
// (the rival just idles in free-play); phase E starts a live race: G2 (2950,
// 1100) sits north of the pad and is earned on the ground, then the launch
// carries the car across gate B's line (2600, 1800 — the checkpoint past the
// landing zone) while still airborne, so pad users never backtrack.
//
// Covers the §6.4 verification list:
//   - launch: a grounded car rolling over the pad (speed > MIN_SPEED, inside
//     HIT_R, cooldown ready) gets the momentum kick — velocity scaled along
//     the heading it already had, never re-aimed — plus the JUMP! popup, the
//     whoosh and the flying flag
//   - flight lasts RAMPS_FLY_DUR (1.5 s) and steering stays live mid-arc
//   - the per-car RAMPS_CD (7 s) cooldown: ~5.5 s left after landing, a
//     re-trigger while it burns is refused, and the pad fires again once it
//     lapses
//   - AI traffic ignores the ramps entirely (server.py's update_ai/ai_public
//     carry no ramp token; no AI proxy ever lifts off)
//   - airborne gate crossings count: the race server credits gate B while the
//     car is still flying across its line off the pad (G2 was earned on the
//     ground north of it — no backtrack)
//
// Headless Chromium keeps every page "visible" with rAF running (verified),
// so both tabs simulate physics simultaneously.
const { test, expect } = require('@playwright/test');
const { startDedicatedServer, stopDedicatedServer } = require('./dedicated-server');
const fs = require('fs');
const path = require('path');

const DEDICATED_PORT = 8238;

// 240 s: two tabs x (joinGame <= 40 s + waitPlaying <= 60 s) plus five phases;
// the join windows also ride out a dropout/reconnect cycle under suite load
// (see waitPlaying), and phase E's race start covers the server's stage +
// countdown.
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

// Per-frame recorder on the host tab: a game-frame counter (waitFrames reads
// it) plus a ring buffer of the local car's kinematics and the ramp timers,
// and counters for the launch popup / whoosh. The rAF callback runs AFTER the
// scene's own update each frame, so a recorded frame already shows the kick.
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
        const p = sc.locals[0].player;
        window.__ramp.frames.push({
          f: window.__frames,
          x: p.container.x, y: p.container.y,
          h: p.heading,
          vx: p.vx, vy: p.vy,
          sp: Math.hypot(p.vx, p.vy),
          rf: p.rampFly, cd: p.rampCd,
          fly: !!p.flying,
        });
        if (window.__ramp.frames.length > 700) window.__ramp.frames.shift();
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

// Park the car on the pad with a heading and a seeded speed. heading/speed set
// the momentum the pad will kick along (it never re-aims). By default the ramp
// timers are cleared so the pad is ready; pass keepCd to leave the cooldown
// burning (the blocked-retrigger test seeds with the cooldown still live).
async function seedOnRamp(page, heading, speed, keepCd = false) {
  await page.evaluate(({ heading, speed, keepCd }) => {
    const s = window.dustValley.scene.scenes[0];
    const l = s.locals[0];
    const p = l.player;
    const r = RAMPS[0];
    p.container.x = r.x;
    p.container.y = r.y;
    p.heading = heading;
    p.vx = Math.sin(heading) * speed;
    p.vy = -Math.cos(heading) * speed;
    if (!keepCd) p.rampCd = 0;
    p.rampFly = 0;
    p.flying = false;
    p.gkx = 0;
    p.gky = 0;
  }, { heading, speed, keepCd });
}

// Poll until the local car is airborne (the pad fired) — returns the recorded
// launch frame so the caller can read the exact kick off the ring buffer.
async function waitLaunch(page) {
  await page.waitForFunction(
    () => {
      const p = window.dustValley.scene.scenes[0].locals[0].player;
      return p.rampFly > 0 && p.flying;
    },
    null, { timeout: 15000 },
  );
  return page.evaluate(() => {
    const fr = window.__ramp.frames;
    for (let i = fr.length - 1; i >= 0; i--) {
      if (fr[i].rf > 0) return fr[i];
    }
    return null;
  });
}

// Teleport the host across the CURRENT expected gate's snapped line (same two-hop
// behind->ahead crossing the checkpoint/bestlap probes use), spaced past
// GATE_MIN_GAP so the server credits it. Returns once the gate index moved.
async function crossGateTeleport(page, gi) {
  const before = await rowState(page);
  if (!before) throw new Error('no race row for the host');
  await page.evaluate(({ gi }) => {
    const ln = GATE_LINES[gi % GATE_LINES.length];
    const D = 110;
    const mx = (ln.x1 + ln.x2) / 2;
    const my = (ln.y1 + ln.y2) / 2;
    const p = window.dustValley.scene.scenes[0].locals[0].player;
    p.container.x = Math.max(60, Math.min(WORLD.width - 60, mx - ln.nx * D));
    p.container.y = Math.max(60, Math.min(WORLD.height - 60, my - ln.ny * D));
    p.heading = Math.atan2(ln.ny, ln.nx);
    p.vx = 0;
    p.vy = 0;
  }, { gi });
  await page.waitForTimeout(260); // let the behind position relay land
  await page.evaluate(({ gi }) => {
    const ln = GATE_LINES[gi % GATE_LINES.length];
    const D = 110;
    const mx = (ln.x1 + ln.x2) / 2;
    const my = (ln.y1 + ln.y2) / 2;
    const p = window.dustValley.scene.scenes[0].locals[0].player;
    p.container.x = Math.max(60, Math.min(WORLD.width - 60, mx + ln.nx * D));
    p.container.y = Math.max(60, Math.min(WORLD.height - 60, my + ln.ny * D));
    p.heading = Math.atan2(ln.ny, ln.nx);
    p.vx = 0;
    p.vy = 0;
  }, { gi });
  await page.waitForFunction(
    (g) => {
      const s = window.dustValley.scene.scenes[0];
      const row = s.remotes.row(s.locals[0].net.playerId);
      return !!(row && (row.gate | 0) !== g);
    },
    before.gate, { timeout: 8000 },
  );
  await page.waitForTimeout(1350); // GATE_MIN_GAP before the next line
}

test('corner-jump ramp probe: launch, flight, cooldown, AI, airborne gate credit', async ({ page, context }) => {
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
  // on to G3 (the "after the landing" checkpoint)
  const course = await page.evaluate(() => ({
    ramps: RAMPS.map((r) => ({ x: r.x, y: r.y, angle: r.angle || 0 })),
    halfL: RAMPS_HALF_L, halfW: RAMPS_HALF_W, triggerPad: RAMPS_TRIGGER_PAD,
    minSpeed: RAMPS_MIN_SPEED, flyDur: RAMPS_FLY_DUR,
    cd: RAMPS_CD, kickMult: RAMPS_KICK_MULT, kickMin: RAMPS_KICK_MIN,
    gates: RACE_GATES.map((g) => ({ x: g.x, y: g.y, kind: g.kind })),
    gateLines: GATE_LINES.length,
  }));
  expect(course.ramps.length, 'one launch pad on the map').toBe(1);
  expect(course.ramps[0]).toEqual({ x: 2858, y: 1342, angle: Math.PI * 0.75 });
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

  await installRampSampler(page);

  // ---- phase A: the momentum launch ----
  // Seed a slow roll WEST across the pad (open sand that way; east is the wall
  // clamp). Speed 200 -> kick = max(200*1.3, 340) = 340 exactly, along the
  // heading it already had.
  const west = -Math.PI / 2;
  await seedOnRamp(page, west, 200);
  const launch = await waitLaunch(page);
  expect(launch, 'the pad fired').not.toBeNull();
  expect(launch.sp, 'momentum kick = max(200*1.3, 340) = 340').toBeGreaterThan(333);
  expect(launch.sp, 'kick did not overshoot').toBeLessThan(345);
  // velocity parallel to the heading basis (sin h, -cos h), pointing forward
  const dirDot = launch.vx * Math.sin(west) + launch.vy * -Math.cos(west);
  const dirCross = launch.vx * -Math.cos(west) - launch.vy * Math.sin(west);
  expect(dirDot, 'launched along the heading it already had').toBeGreaterThan(330);
  expect(Math.abs(dirCross), 'no re-aim: velocity is parallel to the heading').toBeLessThan(1e-3);
  const launchFx = await page.evaluate(() => ({
    jump: window.__ramp.jump, whoosh: window.__ramp.whoosh,
    rf: window.dustValley.scene.scenes[0].locals[0].player.rampFly,
    cd: window.dustValley.scene.scenes[0].locals[0].player.rampCd,
  }));
  expect(launchFx.jump, 'JUMP! popup fired once').toBe(1);
  expect(launchFx.whoosh, 'whoosh fired once').toBe(1);
  // read a frame or two after the launch, so both timers have ticked down a
  // hair from their armed value — assert the band, not an exact float. The
  // lower bounds allow a few frames of lag: under 4-worker suite load frames
  // stretch to ~50 ms and this read can land 3-4 frames late.
  expect(launchFx.rf, 'flight timer armed at RAMPS_FLY_DUR').toBeGreaterThan(1.3);
  expect(launchFx.rf, 'flight timer did not overshoot').toBeLessThanOrEqual(1.5);
  expect(launchFx.cd, 'cooldown armed at RAMPS_CD').toBeGreaterThan(6.8);
  expect(launchFx.cd, 'cooldown did not overshoot').toBeLessThanOrEqual(7);

  // ---- phase B: the arc lasts 1.5 s and steering stays live ----
  // Hold steer RIGHT for the whole arc; the heading must carve while airborne.
  await page.waitForFunction(() => !window.dustValley.scene.scenes[0].locals[0].player.flying, null, { timeout: 20000 });
  await seedOnRamp(page, west, 250);
  await waitLaunch(page);
  const h0 = await page.evaluate(() => window.dustValley.scene.scenes[0].locals[0].player.heading);
  await page.evaluate(() => { DustKeys.setVirtual(0, 'right', true); });
  // land: rampFly counts to 0 and the flying flag drops on the same frame
  await page.waitForFunction(() => !window.dustValley.scene.scenes[0].locals[0].player.flying, null, { timeout: 20000 });
  await page.evaluate(() => { DustKeys.setVirtual(0, 'right', false); });
  const arc = await page.evaluate((h0) => {
    const fr = window.__ramp.frames;
    // walk back to the last flight frame, then to the START of that flight
    // run (the launch). Slicing from the last flight frame would only catch
    // the post-landing tail, not the arc.
    let li = fr.length - 1;
    while (li > 0 && fr[li].rf <= 0) li--;
    let start = li;
    while (start > 0 && fr[start - 1].rf > 0) start--;
    const airborne = fr.slice(start);
    let dmax = 0;
    for (const f of airborne) {
      const d = Math.abs(((f.h - h0 + Math.PI) % (2 * Math.PI)) - Math.PI);
      dmax = Math.max(dmax, d);
    }
    // the flight burned the whole rampFly countdown: the first frame is armed
    // near RAMPS_FLY_DUR (the landing wait above proves it then ran to 0)
    const rfStart = airborne.length ? airborne[0].rf : 0;
    const lastFly = airborne.filter((f) => f.fly).pop();
    return { dmax, rfStart, rfAtEnd: lastFly ? lastFly.rf : null, frames: airborne.length };
  }, h0);
  expect(arc.dmax, 'steering stayed live mid-arc').toBeGreaterThan(0.1);
  expect(arc.frames, 'the arc spanned a real flight window').toBeGreaterThan(10);
  expect(arc.rfStart, 'flight burned the full 1.5 s timer, not an early drop').toBeGreaterThan(1.3);

  // ---- phase C: the 7 s per-car cooldown ----
  // right after landing the cooldown still has ~5.5 s left (7 - 1.5 flight)
  const cdAfter = await page.evaluate(() => window.dustValley.scene.scenes[0].locals[0].player.rampCd);
  expect(cdAfter, 'cooldown left after landing ~ 7 - 1.5').toBeGreaterThan(5.2);
  expect(cdAfter, 'and is not already spent').toBeLessThan(5.7);
  // a re-trigger while the cooldown burns is refused
  const jumpBefore = await page.evaluate(() => window.__ramp.jump);
  await seedOnRampBlocked(page, west, 250);
  await waitFrames(page, 20);
  const blocked = await page.evaluate(() => {
    const p = window.dustValley.scene.scenes[0].locals[0].player;
    return { rf: p.rampFly, fly: p.flying, jump: window.__ramp.jump };
  });
  expect(blocked.rf, 'cooldown blocks a re-launch').toBe(0);
  expect(blocked.fly, 'the car stays grounded').toBe(false);
  expect(blocked.jump, 'no second JUMP! while cooling down').toBe(jumpBefore);
  // move the blocked car off the pad BEFORE the cooldown lapses — otherwise
  // it is still sitting in the trigger when rampCd hits 0 and fires a launch
  // of its own, making the fresh seed's count +2 instead of +1
  await page.evaluate(() => {
    const p = window.dustValley.scene.scenes[0].locals[0].player;
    p.container.x -= 500; // open sand to the west, well clear of the pad
    p.vx = 0;
    p.vy = 0;
  });
  // once the cooldown lapses the pad fires again
  await page.evaluate(() => { window.dustValley.scene.scenes[0].locals[0].player.rampCd = 0; });
  await seedOnRamp(page, west, 250);
  await waitLaunch(page);
  expect(await page.evaluate(() => window.__ramp.jump), 'pad fires again after the cooldown').toBe(jumpBefore + 1);

  // ---- phase D: AI traffic ignores the ramps ----
  // server.py is the only AI authority in multiplayer: its update_ai and
  // ai_public bodies must carry no ramp token at all
  const src = fs.readFileSync(path.join(__dirname, '..', 'server.py'), 'utf8');
  const fnBody = (name) => {
    const start = src.indexOf(`def ${name}(`);
    expect(start, `${name} exists in server.py`).toBeGreaterThan(-1);
    const rest = src.slice(start);
    const m = rest.match(/\n    (?:async )?def /);
    return rest.slice(0, m ? m.index : rest.length);
  };
  expect(fnBody('update_ai'), 'update_ai never touches the ramps').not.toMatch(/ramp/);
  expect(fnBody('ai_public'), 'ai_public never touches the ramps').not.toMatch(/ramp/);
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
  await page.evaluate(() => {
    const p = window.dustValley.scene.scenes[0].locals[0].player;
    p.container.x = 1600; p.container.y = 1200;
    p.vx = 0; p.vy = 0; p.rampCd = 0; p.rampFly = 0; p.flying = false;
  });
  await rival.evaluate(() => {
    const p = window.dustValley.scene.scenes[0].locals[0].player;
    p.container.x = 1620; p.container.y = 1220;
    p.vx = 0; p.vy = 0;
  });
  await page.waitForTimeout(300);
  await page.waitForFunction(
    () => window.dustValley.scene.scenes[0].locals[0].fmOpen,
    null, { timeout: 5000 },
  );
  await page.evaluate(() => {
    DustKeys.setVirtual(0, 'car1', true);
    DustKeys.setVirtual(0, 'car1', false);
  });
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

  // cross gates 1 and 2 on the ground so the expected gate is G3 (index 3)
  await crossGateTeleport(page, 1);
  await crossGateTeleport(page, 2);
  const gateBeforeLaunch = await rowState(page);
  expect(gateBeforeLaunch.gate, 'expected gate is G3 before the launch').toBe(3);

  // launch aimed at G3's line midpoint at Comet top speed; the flight (~600 px
  // of clean air) carries it across G3's line while still airborne (the pad
  // never re-aims — this heading IS the shortcut line). Seed ON THE ROAD, a
  // few px inside the pad's trigger footprint — the way a car racing the right
  // straight meets the pad. Seeding on the sand at the pad centre instead
  // would be unphysical: a grounded car on sand is speed-capped before the
  // trigger fires (sandSpeed), so the seeded 350 would arrive clamped to
  // ~192 px/s and the pad would kick its 340 px/s floor — a ~480 px arc that
  // lands short of the line. On asphalt the kick is the full 350 * 1.3.
  const jumpBeforeE = await page.evaluate(() => window.__ramp.jump);
  await page.evaluate(() => {
    const s = window.dustValley.scene.scenes[0];
    const p = s.locals[0].player;
    const ln = GATE_LINES[3]; // gate B — the checkpoint past the landing zone
    const mx = (ln.x1 + ln.x2) / 2;
    const my = (ln.y1 + ln.y2) / 2;
    const sx = 2905, sy = 1360; // right straight (x 2900..3000), in the trigger
    const heading = Math.atan2(mx - sx, -(my - sy));
    p.container.x = sx;
    p.container.y = sy;
    p.heading = heading;
    const sp = 350;
    p.vx = Math.sin(heading) * sp;
    p.vy = -Math.cos(heading) * sp;
    p.rampCd = 0; p.rampFly = 0; p.flying = false;
    p.gkx = 0; p.gky = 0;
  });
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
  // E's pad flight) so the westward arcs of phases A-C (which stay at
  // y ~ 1342, far north of G3's line) can't be mistaken for the credit
  const cross = await page.evaluate(() => {
    const ln = GATE_LINES[3];
    const mx = (ln.x1 + ln.x2) / 2;
    const my = (ln.y1 + ln.y2) / 2;
    const fr = window.__ramp.frames;
    // walk back to the last flight frame, then to the start of that flight run
    let li = fr.length - 1;
    while (li > 0 && fr[li].rf <= 0) li--;
    let start = li;
    while (start > 0 && fr[start - 1].rf > 0) start--;
    const s = (f) => (f.x - mx) * ln.nx + (f.y - my) * ln.ny;
    for (let i = start + 1; i < fr.length; i++) {
      const a = s(fr[i - 1]), b = s(fr[i]);
      if (a < 0 && b >= 0) return { flyAtCross: fr[i].fly, flyBefore: fr[i - 1].fly };
    }
    return null;
  });
  expect(cross, 'the flight crossed G3\'s line behind->ahead').not.toBeNull();
  expect(cross.flyAtCross, 'gate G3 was crossed WHILE AIRBORNE').toBe(true);

  expect(errors).toEqual([]);
});

// seed a re-trigger attempt while the cooldown burns — the caller expects NO
// launch, so the cooldown is left live (keepCd) instead of being cleared
async function seedOnRampBlocked(page, heading, speed) {
  await seedOnRamp(page, heading, speed, true);
}
