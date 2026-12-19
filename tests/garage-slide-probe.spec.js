// tests/garage-slide-probe.spec.js — showroom labels + brake-slide probe.
//
// Covers the two garage-side changes that the full suite does not assert on
// directly:
//   1. Showroom floor labels — every drivable display car outside the garage
//      carries its swap number floating above it and its name painted on the
//      ground below (js/cars.js createParkedCars), replacing the roster list
//      that used to live in the swap prompt (js/main.js garage prompt).
//   2. Brake slide — holding Brake while steering at speed kicks the car into
//      a Mario-Kart-style slide: the sim's `sliding` flag goes up, skid marks
//      paint, the turn radius tightens and the corner keeps its speed (the
//      slide brake is lighter than the normal one).
//
// Runs against a dedicated server instance so the world holds only this
// probe's car (see tests/dedicated-server.js).
//
// §50 migration (admin channel): the server sim owns car state online, so the
// old client-side `placeCar` writes (p.container.x / p.heading / p.vx) are
// inert here — placement goes through the marshal channel (admin login +
// ack-waiting teleport, the wings/cannon pattern) with the dedicated server
// carrying ADMIN_PASSWORD. Slide-state assertions read the server row's
// mirrors instead of client physics: `p.speed` (HUD mirror), `row.sk` /
// `row.sl` (drift + slide bits), `row.heading` (turn accumulation) and
// `row.dmg` (a crash shows up as damage, p.crashCooldown is never mirrored).
const { test, expect } = require('@playwright/test');
const { startDedicatedServer, stopDedicatedServer } = require('./dedicated-server');

test.setTimeout(120_000);

const DEDICATED_PORT = 8243;
const ADMIN_PASSWORD = 'garage-slide-probe';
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
  await page.waitForFunction(
    () => {
      const g = window.dustValley;
      const s = g && g.scene && g.scene.scenes[0];
      return !!(s && s.state && s.state.mode === 'playing');
    },
    null, { timeout: 60000 },
  );
}

// Marshal-channel placement: admin login first, then the ack-waiting
// teleport (cannon/ramp-probe pattern). Heading and speed are optional —
// speed seeds the pad's momentum kick (it never re-aims).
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

async function adminTeleport(page, x, y, heading) {
  const id = await page.evaluate(
    () => window.dustValley.scene.scenes[0].locals[0].net.playerId,
  );
  await page.evaluate(({ id, x, y, heading }) => {
    window.__cmdMark = (window.__acks || []).length;
    const cmd = { t: 'admin', cmd: 'teleport', target: id, x, y };
    if (heading !== null && heading !== undefined) cmd.heading = heading;
    window.DustNet.sendRaw(cmd);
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

test('showroom cars carry a number above and a name below', async ({ page }) => {
  await joinGame(page, 'Labels');
  await adminLogin(page);

  const { labels, parked } = await page.evaluate(() => {
    const s = window.dustValley.scene.scenes[0];
    const NAMES = ['COMET', 'BOULDER', 'MOSEY', 'RIDGE', 'SPARKLE', 'BLAZE'];
    const found = [];
    for (const child of s.children.list) {
      if (child.type !== 'Text') continue;
      const t = String(child.text || '');
      if (!/^[1-6]$/.test(t) && !NAMES.includes(t)) continue;
      found.push({
        text: t,
        x: Math.round(child.x),
        y: Math.round(child.y),
        depth: child.depth,
      });
    }
    // the showroom cars as the world actually placed them (course file)
    const cars = s.parked
      .filter((p) => /^car_/.test(p.key))
      .map((p) => ({ x: p.x, y: p.y, key: p.key }));
    return { labels: found, parked: cars };
  });

  // exactly one number + one name per showroom car — the six drivable
  // models parked in the two clusters flanking the garage driveway
  const nums = labels.filter((l) => /^[1-6]$/.test(l.text));
  const names = labels.filter((l) => !/^[1-6]$/.test(l.text));
  expect(nums.map((l) => l.text).sort()).toEqual(['1', '2', '3', '4', '5', '6']);
  expect(names.map((l) => l.text).sort()).toEqual(
    ['BLAZE', 'BOULDER', 'COMET', 'MOSEY', 'RIDGE', 'SPARKLE'],
  );
  expect(parked.length).toBe(6);

  // geometry: each number floats 32 px above its car, each name 32 px below
  // it, and the name paints on the ground (depth below the car sprites,
  // which sit at 4) — offsets are relative to the placed car, so the
  // assertion follows whatever layout the course file declares
  const byText = (t) => labels.find((l) => l.text === t);
  const NAME_OF = {
    car_comet: 'COMET', car_boulder: 'BOULDER', car_mosey: 'MOSEY',
    car_ridge: 'RIDGE', car_sparkle: 'SPARKLE', car_blaze: 'BLAZE',
  };
  for (const car of parked) {
    const num = byText(String(parked.indexOf(car) + 1));
    const name = byText(NAME_OF[car.key]);
    expect(num, `number above ${car.key}`).toBeTruthy();
    expect(name, `name below ${car.key}`).toBeTruthy();
    expect(Math.abs(num.x - car.x)).toBeLessThan(2);
    expect(Math.abs(num.y - (car.y - 32))).toBeLessThan(2);
    expect(Math.abs(name.x - car.x)).toBeLessThan(2);
    expect(Math.abs(name.y - (car.y + 32))).toBeLessThan(2);
    expect(name.depth).toBeLessThan(4);
  }

  // park south of the cluster facing north (server-side, via the marshal
  // channel — client writes are inert online), let the camera lerp catch up,
  // and keep the frame for visual confirmation — centred between the two
  // clusters so all six cars (and their labels) clear the minimap corner
  await adminTeleport(page, 1350, 1750, 0);
  // let the join popup ("ONLINE — NAME") expire so it doesn't cover the
  // number tags in the confirmation frame
  await page.waitForTimeout(3200);
  await page.locator('canvas').screenshot({ path: 'test-results/showroom-labels.png' });
});

test('brake + steer at speed engages the slide', async ({ page }) => {
  await joinGame(page, 'Slider');
  await adminLogin(page);

  // open bottom straight of the ring road, heading east along it
  await adminTeleport(page, 800, 1800, Math.PI / 2);

  // wind up to speed first — poll the mirrored speed instead of a fixed hold:
  // a fixed window ends the ramp wherever the frame rate leaves it, and the
  // slide assertion below needs a known entry speed. >280 (not >220): the
  // slide brake + road drag bleed ~300 px/s² and any full-lock left turn
  // leaves the bottom straight for the infield sand after ~0.5 s (the road is
  // only ~55 px half-wide), so the pace-retention bound below is calibrated
  // for a ~290 entry. Virtual keys, not page.keyboard: the probe convention
  // (wings/ramp), focus-proof and straight into the same holds sendInput
  // streams to the sim.
  await page.evaluate(() => window.DustKeys.setVirtual(0, 'up', true));
  await page.waitForFunction(
    () => window.dustValley.scene.scenes[0].locals[0].player.speed > 280,
    null, { timeout: 30000 },
  );
  await page.evaluate(() => window.DustKeys.setVirtual(0, 'up', false));

  const pre = await page.evaluate(() => {
    const s = window.dustValley.scene.scenes[0];
    const l = s.locals[0];
    return { speed: l.player.speed, heading: s.remotes.row(l.net.playerId).heading };
  });
  expect(pre.speed).toBeGreaterThan(200);

  // brake + left steer: the slide should engage within a few frames
  await page.evaluate(() => window.DustKeys.setVirtual(0, 'down', true));
  await page.evaluate(() => window.DustKeys.setVirtual(0, 'left', true));

  const slide = await page.evaluate(() => new Promise((resolve) => {
    const s = window.dustValley.scene.scenes[0];
    const l = s.locals[0];
    const p = l.player;
    const row0 = s.remotes.row(l.net.playerId);
    const dmg0 = row0 ? row0.dmg : 0;
    const start = performance.now();
    const wrap = (a) => {
      while (a > Math.PI) a -= 2 * Math.PI;
      while (a < -Math.PI) a += 2 * Math.PI;
      return a;
    };
    let hPrev = row0 ? row0.heading : 0;
    let slidingSeen = false;
    let skids = 0;
    let dHeading = 0;
    const tick = () => {
      const row = s.remotes.row(l.net.playerId);
      if (row) {
        if (row.sl) slidingSeen = true;
        dHeading += Math.abs(wrap(row.heading - hPrev));
        hPrev = row.heading;
      }
      skids = Math.max(skids, s.skids.length);
      // 600 ms, not 800: the car scrubs off the straight into the infield
      // sand at ~0.5 s and sand drag then stalls it fast — the bound measures
      // the slide brake holding its pace on the road, before the sand phase
      if (performance.now() - start < 600) {
        requestAnimationFrame(tick);
      } else {
        const rowEnd = s.remotes.row(l.net.playerId);
        resolve({
          slidingSeen,
          skids,
          dHeading,
          endSpeed: p.speed,
          endX: p.container.x,
          endY: p.container.y,
          // a crash shows up as damage on the row — p.crashCooldown is never
          // mirrored online, so it can't gate this assertion
          crash: (rowEnd ? rowEnd.dmg : dmg0) - dmg0 > 0.01,
        });
      }
    };
    requestAnimationFrame(tick);
  }));

  await page.evaluate(() => window.DustKeys.setVirtual(0, 'left', false));
  await page.evaluate(() => window.DustKeys.setVirtual(0, 'down', false));

  console.log('slide metrics:', JSON.stringify({
    preSpeed: Math.round(pre.speed),
    slidingSeen: slide.slidingSeen,
    skids: slide.skids,
    dHeading: slide.dHeading.toFixed(2),
    endSpeed: Math.round(slide.endSpeed),
    endX: Math.round(slide.endX),
    endY: Math.round(slide.endY),
    crash: slide.crash,
  }));

  expect(slide.crash).toBe(false);
  expect(slide.slidingSeen).toBe(true);
  expect(slide.skids).toBeGreaterThan(0);
  // a real corner is being carved through, and the lighter slide brake lets
  // the car hold its pace instead of bogging down like the normal brake does
  // (sim: the slide brake bleeds car.accel * 0.7/s against the normal brake's
  // car.accel * 1.6/s, and lateral grip drops to 0.45x). The bounds sit far
  // below the entry speed so timing jitter can't flip them; the normal brake
  // bleeds the entry speed to ~0 inside the same window, so even these
  // generous floors still fail a brake-dominant (non-sliding) corner.
  expect(slide.dHeading).toBeGreaterThan(0.4);
  expect(slide.endSpeed).toBeGreaterThan(50);
});