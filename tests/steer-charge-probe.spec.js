// tests/steer-charge-probe.spec.js
// ping-35e008 ("cars drift left/right when steering") + ping-f9201e
// ("steering too slow") regression — one root cause, one probe. The
// steer-hold charge that restores turn authority at speed (cars.js's
// speedDull -> 1.0 lerp, mirrored in tools/sim.py) used to gate on float
// EQUALITY between consecutive steer values — a gate written when steering
// was binary ±1/0. Analog axes (touchstick tremor, gamepad stick noise, the
// AI fold) change value every frame, so the charge never built: the car
// understeered and slid wide in both directions, and a 90° sweep took ~50%
// longer than on keyboard. The fix is a same-DIRECTION comparison
// (steer * lastSteer > 0); this probe pins the measured outcome over the
// wire, against the server sim that owns player physics since §50.
//
// The parity fixture (tools/check-parity.mjs -> tools/simharness.mjs)
// replays BINARY holds only — it never feeds an analog axis — so this e2e
// probe is the analog path's only regression cover: client axis feed ->
// net.js sendInput -> server handle_input -> sim.py steer gate.
//
// Method (the steering-experiment measurement, frozen into a test): wind up
// eastbound along the top straight (y=400) to ~300 px/s, steer RIGHT into
// the open infield sand, hold ~2.2 s, and compare the charged turn rate
// (t+1200..1700 ms, after the 0.15 s ramp + 0.75 s full charge) of a
// jittered 0.7 ± 0.02 feed (the touchstick shape) against a constant 0.7
// feed (the control that charged even under the old equality gate).
// Pre-fix the jittered rate was ~0.70x the constant one (1.15 vs 1.65
// rad/s at ~193 px/s); post-fix they agree within ~10% (1.58 vs 1.73).
// A sign inversion is ruled out by asserting the heading moves the same
// (positive) way in both runs — right steer must never drift the car left.
//
// Dedicated :8263 server with a known admin password (the teleport needs
// the marshal channel, and a shared port would inherit the spawning
// shell's password).
const { test, expect } = require('@playwright/test');
const { startDedicatedServer, stopDedicatedServer } = require('./dedicated-server');

const DEDICATED_PORT = 8263;
const ADMIN_PASSWORD = 'steer-charge';
let dedicated = null;

test.beforeAll(async () => {
  dedicated = await startDedicatedServer(DEDICATED_PORT, { ADMIN_PASSWORD });
});

test.afterAll(async () => {
  stopDedicatedServer(dedicated);
  dedicated = null;
});

// ---- harness (shared by both runs) ----------------------------------------

async function join(page) {
  await page.goto(dedicated.base + '/');
  await page.fill('#nameInput', 'SteerCharge');
  await page.click('#joinBtn');
  await page.waitForFunction(() => {
    const s = window.dustValley && window.dustValley.scene && window.dustValley.scene.scenes[0];
    return !!(s && s.state && s.state.mode === 'playing');
  }, null, { timeout: 60000 });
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

// The hardened ack-waiting teleport (the cannon-probe pattern): the command
// waits for its OWN ack so a rejected placement fails loudly instead of
// leaving the car parked for the run to silently measure.
async function adminTeleport(page, x, y, heading) {
  const id = await page.evaluate(() => window.dustValley.scene.scenes[0].locals[0].net.playerId);
  await page.evaluate(({ id, x, y, heading }) => {
    window.__cmdMark = (window.__acks || []).length;
    window.DustNet.sendRaw({ t: 'admin', cmd: 'teleport', target: id, x, y, heading });
  }, { id, x, y, heading });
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

// rAF sampler of the mirrored server row (the authoritative state): frame
// number, wall time, heading, speed. The run reads its windows out of this.
async function startSampler(page) {
  await page.evaluate(() => {
    window.__frames = 0;
    window.__samp = { rows: [] };
    const samp = () => {
      window.__frames += 1;
      const s = window.dustValley.scene.scenes[0];
      const l = s.locals[0];
      const row = s.remotes.row(l.net.playerId);
      if (row) {
        window.__samp.rows.push({
          f: window.__frames, t: performance.now(),
          h: row.heading, sp: row.speed,
        });
        if (window.__samp.rows.length > 2500) window.__samp.rows.shift();
      }
      requestAnimationFrame(samp);
    };
    requestAnimationFrame(samp);
  });
}

// Wind up eastbound along the top straight (y=400) from (900,400); returns
// the row speed at ~300 px/s. Full throttle through the virtual hold (the
// same channel the keyboard drives), waited on by the mirrored speed.
async function windUp(page) {
  await adminTeleport(page, 900, 400, Math.PI / 2);
  await page.evaluate(() => { DustKeys.setVirtual(0, 'up', true); });
  const deadline = Date.now() + 10000;
  let sp = 0;
  while (Date.now() < deadline) {
    sp = await page.evaluate(() => {
      const s = window.dustValley.scene.scenes[0];
      const row = s.remotes.row(s.locals[0].net.playerId);
      return row ? row.speed : 0;
    });
    if (sp >= 295) break;
    await page.waitForTimeout(100);
  }
  return sp;
}

// One steer run: press right at the marked frame, hold ~2.2 s, release.
// mode 'constant' feeds a fixed 0.7 axis, mode 'jitter' feeds 0.7 ± 0.02
// per ~16 ms (the touchstick/gamepad shape — values differ every frame).
// Returns the charged-window turn rate, the signed direction and the 90°
// sweep time, all read out of the mirrored rows.
async function steerRun(page, mode) {
  const sp = await windUp(page);
  expect(sp, 'windup reached ~300 px/s').toBeGreaterThanOrEqual(295);

  const mark = await page.evaluate(() => {
    const rows = window.__samp.rows;
    const last = rows[rows.length - 1];
    window.__steerMark = window.__frames;
    return { f: window.__frames, t: performance.now(), h: last.h };
  });
  if (mode === 'constant') {
    await page.evaluate(() => {
      window.__analogTimer = setInterval(() => {
        DustKeys.setVirtualAxis(0, 'steerX', 0.7);
      }, 16);
    });
  } else {
    await page.evaluate(() => {
      window.__analogTimer = setInterval(() => {
        DustKeys.setVirtualAxis(0, 'steerX', 0.7 + (Math.random() - 0.5) * 0.04);
      }, 16);
    });
  }
  // mid-run sanity: a crash or a wall would show as a speed collapse; the
  // sand cap (~193 px/s) is expected, a crash (< 100) is not
  let minSp = 999;
  for (let i = 0; i < 11; i++) {
    await page.waitForTimeout(200);
    minSp = Math.min(minSp, await page.evaluate(() => {
      const s = window.dustValley.scene.scenes[0];
      const row = s.remotes.row(s.locals[0].net.playerId);
      return row ? row.speed : 999;
    }));
  }
  await page.evaluate(() => {
    clearInterval(window.__analogTimer);
    DustKeys.setVirtualAxis(0, 'steerX', 0);
    DustKeys.setVirtual(0, 'up', false);
  });

  return page.evaluate((mark) => {
    const rows = window.__samp.rows;
    const out = [];
    for (const r of rows) if (r.f >= mark.f - 2) out.push(r);
    function rate(t0, t1) {
      let a = null, b = null;
      for (const r of out) {
        if (r.t >= mark.t + t0 && a === null) a = r;
        if (r.t <= mark.t + t1) b = r;
      }
      if (!a || !b || b.t <= a.t) return null;
      let dh = b.h - a.h;
      while (dh > Math.PI) dh -= 2 * Math.PI;
      while (dh < -Math.PI) dh += 2 * Math.PI;
      return { rate: Math.abs(dh) / ((b.t - a.t) / 1000), sp: (a.sp + b.sp) / 2,
               signed: dh / ((b.t - a.t) / 1000) };
    }
    let sweep = null;
    for (const r of out) {
      if (r.t < mark.t) continue;
      let dh = r.h - mark.h;
      while (dh > Math.PI) dh -= 2 * Math.PI;
      while (dh < -Math.PI) dh += 2 * Math.PI;
      if (Math.abs(dh) >= Math.PI / 2) { sweep = r.t - mark.t; break; }
    }
    return { charged: rate(1200, 1700), uncharged: rate(30, 250), sweep,
             endSp: out[out.length - 1] ? out[out.length - 1].sp : 0 };
  }, mark);
}

// ---- the regression ---------------------------------------------------------

test('jittered analog steering charges the hold like a fixed value', async ({ page }) => {
  test.setTimeout(120000);
  await join(page);
  await adminLogin(page);
  await startSampler(page);

  const ctl = await steerRun(page, 'constant');
  const ana = await steerRun(page, 'jitter');
  expect(ctl.charged, 'constant run produced a charged rate').not.toBeNull();
  expect(ana.charged, 'jittered run produced a charged rate').not.toBeNull();

  // sign: right steer turns the heading the same (positive) way in both —
  // the drift complaint was never an inversion, and the fix must not
  // introduce one
  expect(ctl.charged.signed, 'right steer turns the constant run right').toBeGreaterThan(0);
  expect(ana.charged.signed, 'right steer turns the jittered run right').toBeGreaterThan(0);

  // the regression itself: with the charge alive, jittered 0.7±0.02 must
  // reach (most of) the constant 0.7 turn rate in the charged window.
  // Pre-fix this ratio measured ~0.70 (1.15 vs 1.65 rad/s — the equality
  // gate starved the jittered feed); post-fix it measures ~0.9.
  const ratio = ana.charged.rate / ctl.charged.rate;
  expect(
    ratio,
    `jittered/constant charged rate ratio ${ratio.toFixed(2)} ` +
    `(${ana.charged.rate.toFixed(2)} vs ${ctl.charged.rate.toFixed(2)} rad/s)`,
  ).toBeGreaterThanOrEqual(0.85);

  // and the car actually carves the corner: the 90° sweep completes well
  // inside the hold (loose bound — the ratio above is the discriminator;
  // this catches a feed that never turns at all)
  expect(ana.sweep, 'jittered run sweeps 90°').not.toBeNull();
  expect(ana.sweep, 'jittered 90° sweep stays inside the hold').toBeLessThan(2600);
});