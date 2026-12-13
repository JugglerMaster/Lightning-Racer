// tests/collision-probe.spec.js — car-vs-car collision separation + the
// handbrake drift rework, probed against the client's own physics with no
// server.py in the loop.
//
// Both behaviours live in js/cars.js: collideCars (the offline branch walks
// scene.traffic) and updatePlayer's handbrake block. The join overlay's
// "play offline instead" button emits 'offline-mode', the scene drops into
// free-roam with the local ring traffic and everything below runs exactly as
// it does in a solo game.
//
// The probe serves the repo from a plain static server on its own port: the
// client's WS URL is host-based (js/net.js builds ws://location.host/ws), so
// nothing ever connects and clicking #offlineBtn drops straight into the
// game. That keeps the probe out of the shared :8124 world entirely — no
// sibling tabs, no join handshakes, no world-state interference.
//
// Covers:
//   1. Rear-end at speed with the throttle held: the player must bounce off
//      the struck car and separate. The old half-push had no velocity
//      cancellation, so a held throttle re-penetrated faster than the
//      position correction resolved it — the cars stayed locked nose-to-tail
//      and crash() fired every 0.45 s for as long as the pedal was down.
//   2. Angled side-swipe: same separation guarantee when the MTV minimum
//      axis pushes sideways (the entangled-on-the-sand case the user
//      reported — both cars tilted, welded together off the racing line).
//   3. Handbrake drift (user-requested rework): locking the rear while
//      steering builds a visible slip angle (the rear steps out), the
//      handbrake pivots the car sharper than grip steering alone, and a
//      handbrake-only coast keeps far more speed than the old 1.2 drag.
const { test, expect } = require('@playwright/test');
const http = require('http');
const fs = require('fs');
const path = require('path');

test.setTimeout(120_000);

// headless audio: the offline click is a real gesture, but the autoplay flag
// removes any doubt about the AudioContext starting (see tests/sound-probe)
test.use({ launchOptions: { args: ['--autoplay-policy=no-user-gesture-required'] } });

const ROOT = path.join(__dirname, '..');
const STATIC_PORT = 8239;
const MIME = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.glb': 'model/gltf-binary',
  '.ogg': 'audio/ogg',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
};

function startStaticServer(port) {
  const server = http.createServer((req, res) => {
    let urlPath = decodeURIComponent((req.url || '/').split('?')[0]);
    if (urlPath === '/') urlPath = '/index.html';
    const file = path.join(ROOT, urlPath);
    if (!file.startsWith(ROOT)) {
      res.writeHead(403);
      res.end();
      return;
    }
    fs.readFile(file, (err, data) => {
      if (err) {
        res.writeHead(404);
        res.end('not found');
        return;
      }
      if (urlPath === '/index.html') {
        // test-only Canvas2D forcing — same hook as server.py's index():
        // headless SwiftShader renders Phaser's WebGL at ~12 fps on
        // CPU-only boxes, which starves every timing probe (60 fps on
        // Canvas2D). See playwright.config.js webServer.env.
        data = Buffer.from(data.toString().replace(
          '<head>',
          '<head>\n  <script>window.FORCE_CANVAS = true;</script>'));
      }
      res.writeHead(200, {
        'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
      });
      res.end(data);
    });
  });
  return new Promise((resolve, reject) => {
    server.listen(port, '127.0.0.1', () => resolve({ server, base: `http://127.0.0.1:${port}` }));
    server.on('error', reject);
  });
}

let staticServer = null;

test.beforeAll(async () => {
  staticServer = await startStaticServer(STATIC_PORT);
});

test.afterAll(async () => {
  if (staticServer) staticServer.server.close();
  staticServer = null;
});

// boot the page against the static server and drop into offline free-roam
async function bootOffline(page) {
  await page.goto(staticServer.base + '/');
  await page.waitForFunction(
    () => window.dustValley && window.dustValley.scene && window.dustValley.scene.scenes.length > 0,
    null, { timeout: 20000 },
  );
  await page.click('#offlineBtn');
  await page.waitForFunction(
    () => {
      const s = window.dustValley.scene.scenes[0];
      return !!(s && s.state && s.state.mode === 'playing'
        && !s.state.multiplayer && s.traffic && s.traffic.length > 0);
    },
    null, { timeout: 15000 },
  );
  // let the traffic AI wind up so the cars are actually moving
  await page.waitForTimeout(400);
}

function hold(page, action) {
  return page.evaluate((a) => DustKeys.setVirtual(0, a, true), action);
}

function release(page, action) {
  return page.evaluate((a) => DustKeys.setVirtual(0, a, false), action);
}

// place the player for a collision run against a traffic car and arm the
// per-run sampler + crash counter
async function armRun(page, mode) {
  await page.evaluate((mode) => {
    const s = window.dustValley.scene.scenes[0];
    const p = s.locals[0].player;
    // prefer a car on a near-perfect straight ring segment: on a curve the AI
    // arcs away from an unsteered straight-chasing player and the run becomes
    // a near-miss instead of a collision (measured: min gap 40.5 px, no
    // contact). |sin h| < 0.08 keeps the target straight for hundreds of px.
    let pool = s.traffic.filter((t) => Math.abs(Math.sin(t.heading)) < 0.08);
    if (!pool.length) pool = s.traffic.slice();
    let target = null;
    let bestIso = -1;
    for (const t of pool) {
      let nn = Infinity;
      for (const o of s.traffic) {
        if (o === t) continue;
        const d = Math.hypot(o.container.x - t.container.x, o.container.y - t.container.y);
        if (d < nn) nn = d;
      }
      if (nn > bestIso) { bestIso = nn; target = t; }
    }
    const fx = Math.sin(target.heading);
    const fy = -Math.cos(target.heading);
    if (mode === 'rear') {
      // 48 px behind the target along its travel, closing at 260 px/s —
      // contact lands ~0.1 s in, before the AI can drift off the chase line
      p.container.x = target.container.x - fx * 48;
      p.container.y = target.container.y - fy * 48;
      p.heading = target.heading;
      p.vx = fx * 260;
      p.vy = fy * 260;
    } else {
      // 55 px off the target's right flank, flying in at 200 px/s
      const rx = Math.cos(target.heading);
      const ry = Math.sin(target.heading);
      p.container.x = target.container.x + rx * 55;
      p.container.y = target.container.y + ry * 55;
      const dx = target.container.x - p.container.x;
      const dy = target.container.y - p.container.y;
      const dl = Math.hypot(dx, dy);
      // the sprite nose points along -y before rotation: heading is the
      // atan2 of the forward vector (sin h, -cos h)
      p.heading = Math.atan2(dx / dl, -dy / dl);
      p.vx = (dx / dl) * 200;
      p.vy = (dy / dl) * 200;
    }
    p.spin = 0;
    p.crashCooldown = 0;
    window.__s = {
      target, samples: [], crashes: 0, crashDistances: [], done: false,
      diag: {
        targetCruise: target.cruise,
        playerMax: p.effectiveMaxSpeed,
        startGap: Math.hypot(target.container.x - p.container.x,
                              target.container.y - p.container.y),
        targetPos: { x: target.container.x, y: target.container.y },
      },
    };
    if (window.DustAudio && !window.DustAudio.crash.__probeWrapped) {
      const orig = window.DustAudio.crash;
      const w = function (...a) {
        if (window.__s) {
          window.__s.crashes++;
          // gap to this run's target at the crash instant: crash() fires at
          // collision rate (impactSpeed > 80 inside collideCars), so a crash
          // right next to the target is frame-rate-independent proof the run
          // connected — see the band-skip fallback in analyze()
          const st = window.__s;
          if (st.target && st.target.container) {
            const pl = window.dustValley.scene.scenes[0].locals[0].player;
            st.crashDistances.push(Math.hypot(
              st.target.container.x - pl.container.x,
              st.target.container.y - pl.container.y));
          }
        }
        return orig.apply(this, a);
      };
      w.__probeWrapped = true;
      window.DustAudio.crash = w;
    }
  }, mode);
}

// sample the gap to the target car every frame for `ms` and return the record
async function sampleRun(page, ms) {
  await page.evaluate((ms) => {
    const s = window.dustValley.scene.scenes[0];
    const t0 = performance.now();
    const samp = () => {
      const st = window.__s;
      const p = s.locals[0].player;
      const t = st.target;
      if (t && t.container) {
        const d = Math.hypot(t.container.x - p.container.x, t.container.y - p.container.y);
        st.samples.push({ t: performance.now() - t0, d });
      }
      if (performance.now() - t0 < ms) requestAnimationFrame(samp);
      else st.done = true;
    };
    requestAnimationFrame(samp);
  }, ms);
  await page.waitForFunction(() => window.__s && window.__s.done, null, { timeout: ms + 15000 });
  return page.evaluate(() => ({
    samples: window.__s.samples,
    crashes: window.__s.crashes,
    crashDistances: window.__s.crashDistances,
    diag: window.__s.diag,
  }));
}

// cars are 22x36 px: end-on contact sits at ~36 px centre-to-centre, side-on
// at ~22. The push-out resolves inside the same physics step as the
// penetration, so a per-frame sampler can skip the exact contact frame —
// the detection threshold is 44 (the approach band). A sustained lock keeps
// the gap under 37 for 15+ frames; a clean hit resolves in a few frames and
// opens up.
//
// The approach band is only ~8 px wide (~50 ms of game time at racing closing
// speeds), so under heavy CPU contention the page frame rate can drop enough
// for the rAF sampler to skip it entirely — observed: minD 44.8, no sample
// <= 44, yet the cars bounced and separated. crashDistances (the gap to the
// target at every crash() instant, recorded at collision rate) covers that:
// a crash within the band is proof the run connected regardless of how many
// frames the sampler missed, so the contact window anchors at the closest
// sampled approach instead.
function analyze(samples, crashes, crashDistances) {
  let contact = -1;
  let minD = Infinity, minI = -1;
  for (let i = 0; i < samples.length; i++) {
    if (samples[i].d <= 44 && contact === -1) contact = i;
    if (samples[i].d < minD) { minD = samples[i].d; minI = i; }
  }
  if (contact === -1 && minI >= 0 &&
      (crashDistances || []).some((d) => d <= 44)) {
    contact = minI;
  }
  let separated = false;
  if (contact >= 0) {
    const tEnd = samples[contact].t + 1200;
    separated = samples.slice(contact).some((s) => s.t <= tEnd && s.d >= 48);
  }
  let run = 0;
  let maxRun = 0;
  for (const s of samples) {
    run = s.d < 37 ? run + 1 : 0;
    if (run > maxRun) maxRun = run;
  }
  return { contact, separated, maxRun, crashes, minD, lastD: samples.length ? samples[samples.length - 1].d : -1 };
}

test('rear-end with the throttle held separates the cars', async ({ page }) => {
  await bootOffline(page);
  await armRun(page, 'rear');
  await hold(page, 'up');
  // 2 s window: the first push-out opens the gap, the faster player then
  // legitimately re-runs into the slower AI once or twice — the crash cap
  // only needs to rule out the old locked-build spam (every 0.45 s)
  const { samples, crashes, crashDistances, diag } = await sampleRun(page, 2000);
  await release(page, 'up');
  const r = analyze(samples, crashes, crashDistances);
  const why = `minD=${r.minD.toFixed(1)} lastD=${r.lastD.toFixed(1)} ` +
    `cruise=${diag.targetCruise} playerMax=${diag.playerMax} gap0=${diag.startGap.toFixed(1)} ` +
    `crashD=[${crashDistances.map((d) => d.toFixed(1)).join(',')}]`;
  expect(r.contact, 'the run must actually reach the target car — ' + why).toBeGreaterThan(-1);
  expect(r.separated, 'the cars must open up within 1.2 s of contact').toBe(true);
  expect(r.maxRun, 'no sustained lock (15+ frames under 37 px)').toBeLessThan(15);
  expect(r.crashes, 'no crash spam (the old build fired every 0.45 s while locked)').toBeLessThanOrEqual(3);
});

test('angled side-swipe separates the cars', async ({ page }) => {
  await bootOffline(page);
  await armRun(page, 'swipe');
  await hold(page, 'up');
  const { samples, crashes, crashDistances } = await sampleRun(page, 2500);
  await release(page, 'up');
  const r = analyze(samples, crashes, crashDistances);
  expect(r.contact, 'the run must actually reach the target car').toBeGreaterThan(-1);
  expect(r.separated, 'the cars must open up within 1.2 s of contact').toBe(true);
  expect(r.maxRun, 'no sustained lock (15+ frames under 37 px)').toBeLessThan(15);
  expect(r.crashes, 'no crash spam').toBeLessThanOrEqual(3);
});

// ---------------------------------------------------------------- handbrake

async function seedField(page, speed) {
  await page.evaluate((speed) => {
    const p = window.dustValley.scene.scenes[0].locals[0].player;
    p.container.x = 700; // west field: open sand, clear of traffic
    p.container.y = 1000;
    p.heading = Math.PI / 2; // facing east
    p.vx = speed;
    p.vy = 0;
    p.spin = 0;
    p.crashCooldown = 0;
  }, speed);
  await page.waitForTimeout(150);
}

// rAF sampler: peak slip angle (radians, |atan2(lat, fwd)| while moving),
// total heading rotation and the latest speed. One object, reset per run.
async function installSlipSampler(page) {
  await page.evaluate(() => {
    const s = window.dustValley.scene.scenes[0];
    window.__hp = { maxSlip: 0, rot: 0, hPrev: null, speedEnd: 0 };
    const samp = () => {
      const p = s.locals[0].player;
      const h = window.__hp;
      const fx = Math.sin(p.heading);
      const fy = -Math.cos(p.heading);
      const rx = Math.cos(p.heading);
      const ry = Math.sin(p.heading);
      const fwd = p.vx * fx + p.vy * fy;
      const lat = p.vx * rx + p.vy * ry;
      if (Math.abs(fwd) > 30) {
        const slip = Math.abs(Math.atan2(lat, fwd));
        if (slip > h.maxSlip) h.maxSlip = slip;
      }
      if (h.hPrev !== null) {
        let dh = p.heading - h.hPrev;
        while (dh > Math.PI) dh -= 2 * Math.PI;
        while (dh < -Math.PI) dh += 2 * Math.PI;
        h.rot += Math.abs(dh);
      }
      h.hPrev = p.heading;
      h.speedEnd = Math.hypot(p.vx, p.vy);
      requestAnimationFrame(samp);
    };
    requestAnimationFrame(samp);
  });
}

async function resetSlip(page) {
  await page.evaluate(() => {
    const h = window.__hp;
    h.maxSlip = 0;
    h.rot = 0;
    h.hPrev = null;
    h.speedEnd = 0;
  });
}

async function readSlip(page) {
  return page.evaluate(() => ({ ...window.__hp }));
}

test('handbrake drift: rear steps out, sharper pivot, speed kept', async ({ page }) => {
  await bootOffline(page);
  await installSlipSampler(page);

  // baseline: grip steering — full throttle + full left, 0.8 s
  await seedField(page, 200);
  await resetSlip(page);
  await hold(page, 'up');
  await hold(page, 'left');
  await page.waitForTimeout(800);
  await release(page, 'up');
  await release(page, 'left');
  const base = await readSlip(page);
  // sanity: grip steering still carves (≈2-3 rad/s at this speed)
  expect(base.rot, 'grip steering must still turn the car').toBeGreaterThan(0.8);

  // handbrake drift: throttle + left + handbrake, 0.8 s
  await seedField(page, 200);
  await resetSlip(page);
  await hold(page, 'up');
  await hold(page, 'left');
  await hold(page, 'handbrake');
  await page.waitForTimeout(800);
  await release(page, 'up');
  await release(page, 'left');
  await release(page, 'handbrake');
  const hb = await readSlip(page);
  const DEG = Math.PI / 180;
  expect(hb.maxSlip, 'the rear must step out (peak slip >= 15 deg)').toBeGreaterThanOrEqual(15 * DEG);
  expect(hb.maxSlip, 'the handbrake must add visible slide over grip steering')
    .toBeGreaterThan(base.maxSlip + 0.08);
  expect(hb.rot, 'the handbrake must pivot sharper than grip steering')
    .toBeGreaterThanOrEqual(base.rot * 1.25);

  // handbrake-only coast: the lighter drag keeps the speed up
  await seedField(page, 200);
  await resetSlip(page);
  await hold(page, 'handbrake');
  await page.waitForTimeout(800);
  await release(page, 'handbrake');
  const coast = await readSlip(page);
  // old 1.2 drag ended this run around 70-80 px/s; 0.7 keeps ~99 (measured)
  expect(coast.speedEnd, 'handbrake coast must keep its speed').toBeGreaterThanOrEqual(90);
});