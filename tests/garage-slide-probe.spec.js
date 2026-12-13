// tests/garage-slide-probe.spec.js — showroom labels + brake-slide probe.
//
// Covers the two garage-side changes that the full suite does not assert on
// directly:
//   1. Showroom floor labels — every drivable display car outside the garage
//      carries its swap number floating above it and its name painted on the
//      ground below (js/cars.js createParkedCars), replacing the roster list
//      that used to live in the swap prompt (js/main.js garage prompt).
//   2. Brake slide — holding Brake while steering at speed kicks the car into
//      a Mario-Kart-style slide (js/cars.js updatePlayer): the `sliding` flag
//      goes up, skid marks paint, the turn radius tightens and the corner
//      keeps its speed (the slide brake is lighter than the normal one).
//
// Runs against a dedicated server instance so the world holds only this
// probe's car (see tests/dedicated-server.js).
const { test, expect } = require('@playwright/test');
const { startDedicatedServer, stopDedicatedServer } = require('./dedicated-server');

test.setTimeout(120_000);

const DEDICATED_PORT = 8243;
let dedicated = null;

test.beforeAll(async () => {
  dedicated = await startDedicatedServer(DEDICATED_PORT);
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
}

async function placeCar(page, x, y, heading) {
  await page.evaluate(({ x, y, heading }) => {
    const l = window.dustValley.scene.scenes[0].locals[0];
    const p = l.player;
    p.container.x = x;
    p.container.y = y;
    p.heading = heading;
    p.vx = 0;
    p.vy = 0;
  }, { x, y, heading });
}

test('showroom cars carry a number above and a name below', async ({ page }) => {
  await joinGame(page, 'Labels');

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

  // park south of the cluster facing north, let the camera lerp catch up,
  // and keep the frame for visual confirmation — centred between the two
  // clusters so all six cars (and their labels) clear the minimap corner
  await placeCar(page, 1350, 1750, 0);
  // let the join popup ("ONLINE — NAME") expire so it doesn't cover the
  // number tags in the confirmation frame
  await page.waitForTimeout(3200);
  await page.locator('canvas').screenshot({ path: 'test-results/showroom-labels.png' });
});

test('brake + steer at speed engages the slide', async ({ page }) => {
  await joinGame(page, 'Slider');

  // open bottom straight of the ring road, heading east along it
  await placeCar(page, 800, 1800, Math.PI / 2);

  // wind up to speed first — poll the speed instead of a fixed hold: a fixed
  // window ends the ramp wherever the frame rate leaves it, and the slide
  // assertion below needs a known entry speed. >280 (not >220): the slide
  // brake + road drag bleed ~300 px/s² and any full-lock left turn leaves
  // the bottom straight for the infield sand after ~0.5 s (the road is only
  // ~55 px half-wide), so the pace-retention bound is calibrated for a ~290
  // entry — measured endSpeed ≈ 100 px/s at the 600 ms mark (margin 30).
  await page.keyboard.down('ArrowUp');
  await page.waitForFunction(
    () => {
      const p = window.dustValley.scene.scenes[0].locals[0].player;
      return Math.hypot(p.vx, p.vy) > 280;
    },
    null, { timeout: 30000 },
  );
  await page.keyboard.up('ArrowUp');

  const pre = await page.evaluate(() => {
    const p = window.dustValley.scene.scenes[0].locals[0].player;
    return { speed: Math.hypot(p.vx, p.vy), heading: p.heading };
  });
  expect(pre.speed).toBeGreaterThan(200);

  // brake + left steer: the slide should engage within a few frames
  await page.keyboard.down('ArrowDown');
  await page.keyboard.down('ArrowLeft');

  const slide = await page.evaluate(() => new Promise((resolve) => {
    const s = window.dustValley.scene.scenes[0];
    const p = s.locals[0].player;
    const start = performance.now();
    const h0 = p.heading;
    let slidingSeen = false;
    let skids = 0;
    const tick = () => {
      if (p.sliding) slidingSeen = true;
      skids = Math.max(skids, s.skids.length);
      // 600 ms, not 800: the car scrubs off the straight into the infield
      // sand at ~0.5 s and sand drag then stalls it fast — the bound measures
      // the slide brake holding its pace on the road, before the sand phase
      if (performance.now() - start < 600) {
        requestAnimationFrame(tick);
      } else {
        resolve({
          slidingSeen,
          skids,
          dHeading: Math.abs(p.heading - h0),
          endSpeed: Math.hypot(p.vx, p.vy),
          endX: p.container.x,
          endY: p.container.y,
          crash: p.crashCooldown > 0,
        });
      }
    };
    requestAnimationFrame(tick);
  }));

  await page.keyboard.up('ArrowLeft');
  await page.keyboard.up('ArrowDown');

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
  // the car hold its pace instead of bogging down like the normal brake does.
  // Bound sits well under the measured 83-95 so timing jitter can't flip it;
  // the normal brake bleeds the entry speed to ~0, so even 50 still fails a
  // brake-dominant slide. 50, not 60: under 4-worker suite load the wall-clock
  // 600 ms read landed at 58.67 once — the bound has to survive contention.
  expect(slide.dHeading).toBeGreaterThan(0.4);
  expect(slide.endSpeed).toBeGreaterThan(50);
});
