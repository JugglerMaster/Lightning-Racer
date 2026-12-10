// tests/fuel-probe.spec.js — fuel probes for the §6 service-errand parity:
//
//   A. the player's car burns gas while the engine is running: holding the
//      throttle drops the tank, and a parked, throttle-less car idles clean
//      (cars.js burn condition: !noFuel && (throttle !== 0 || speedAbs > 25))
//   B. the server AI actually drives to the gas pump and refuels: the
//      server-side errand (update_ai's refuel phase machine, mirroring
//      trafficbrain.js) routes the car over the road graph to the pump,
//      tops the tank up at AI_SERVICE_RATE and sends it back on the loop.
//
// Part B needs the AI tanks near-empty to be observable in test time, so it
// uses the --dev aidev hook (server.py handle_aidev): the playwright
// webServer boots with --dev (playwright.config.js) and the probe opens its
// own raw WebSocket, drops every AI tank to 0.05 (below the 0.22 trigger)
// and watches the snapshots until one car has driven to the pump and
// refuelled. Against a server without --dev the hook answers with an error
// and the probe fails loudly instead of hanging.
//
// Server-side sim runs in real time (asyncio tick loop), so no game-time
// wrapper is needed here — only the client page (Part A) is fps-throttled,
// and its assertions are deltas over wall-clock samples of the live tank.
const { test, expect } = require('@playwright/test');

test.setTimeout(180_000);

async function joinGame(page, name) {
  await page.goto('/');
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
      const s = window.dustValley.scene.scenes[0];
      return !!(s && s.state && s.state.mode === 'playing');
    },
    null, { timeout: 45000 },
  );
}

// the local seat's active roster car + its tank
const FUEL_EXPR = `(() => {
  const s = window.dustValley.scene.scenes[0];
  const l = s.locals[0];
  return { fuel: l.roster[l.current].fuel, key: l.roster[l.current].key,
           x: l.player.container.x, y: l.player.container.y };
})()`;

test('player car burns gas with the engine running, and the AI refuels at the pump',
  async ({ page }) => {
  await joinGame(page, 'FuelProbe');

  // ---- A1. engine off: a parked car without throttle burns nothing ----
  const off0 = await page.evaluate(FUEL_EXPR);
  expect(off0.fuel, 'the tank starts full').toBeGreaterThan(0.9);
  await page.waitForTimeout(1500);
  const off1 = await page.evaluate(FUEL_EXPR);
  expect(Math.abs(off1.fuel - off0.fuel),
    'a parked car with no throttle burns no gas')
    .toBeLessThan(0.001);

  // ---- A2. engine on: holding the throttle drops the tank ----
  await page.evaluate(() => {
    window.DustKeys.setVirtualAxis(0, 'throttleY', 1);
  });
  const on0 = await page.evaluate(FUEL_EXPR);
  // game-time independent: the headless page runs the sim at ~27-48% real
  // time, so poll until the tank has actually dropped 0.004 instead of
  // guessing a wall-clock window that fps variance can miss
  await page.waitForFunction(
    (f0) => {
      const s = window.dustValley.scene.scenes[0];
      const l = s.locals[0];
      return l.roster[l.current].fuel < f0 - 0.004;
    },
    on0.fuel, { timeout: 30000, polling: 500 },
  );
  const on1 = await page.evaluate(FUEL_EXPR);
  await page.evaluate(() => {
    window.DustKeys.setVirtualAxis(0, 'throttleY', 0);
  });
  const burn = on0.fuel - on1.fuel;
  expect(burn, 'holding the throttle burns gas').toBeGreaterThan(0.004);
  expect(on1.fuel, 'the tank never goes negative').toBeGreaterThanOrEqual(0);
  // ...and the engine is really running the wheels, not just leaking fuel:
  const moved = Math.hypot(on1.x - on0.x, on1.y - on0.y);
  expect(moved, 'the throttle actually drives the car').toBeGreaterThan(25);

  // ---- B. the server AI routes to the pump and refuels ----
  // a raw debug socket: join, drop every AI tank below the 0.22 trigger via
  // the --dev aidev hook, then watch snapshots for a car that reached the
  // pump (reported by the ack) and came back with a full tank
  await page.evaluate(() => {
    const st = window.__fuel = {
      ack: null, error: null, done: null, closest: {},
    };
    const ws = new WebSocket(location.origin.replace(/^http/, 'ws') + '/ws');
    ws.onopen = () => ws.send(JSON.stringify({ t: 'join', name: 'aidev-probe', car: 'car_comet', course: 'dust-valley' }));
    ws.onerror = () => { st.error = st.error || 'debug socket errored'; };
    ws.onclose = () => { st.error = st.error || 'debug socket closed early'; };
    ws.onmessage = (ev) => {
      const d = JSON.parse(ev.data);
      if (d.t === 'welcome') {
        ws.send(JSON.stringify({ t: 'aidev', fuel: 0.05 }));
      } else if (d.t === 'aidev_ack') {
        st.ack = d;
      } else if (d.t === 'error') {
        if (/aidev/.test(d.message || '')) st.error = d.message;
      } else if (d.t === 'snap' && st.ack && st.ack.pump) {
        const pump = st.ack.pump;
        for (const a of d.ai || []) {
          const dist = Math.hypot(a.x - pump[0], a.y - pump[1]);
          const rec = st.closest[a.id];
          if (rec === undefined || dist < rec) st.closest[a.id] = dist;
          // refuelled AND has stood at the pump: the errand completed
          if (a.fuel >= 0.999 && dist < 100) {
            st.done = { id: a.id, fuel: a.fuel, pumpDist: Math.round(dist) };
          }
        }
      }
    };
  });

  await page.waitForFunction(
    () => window.__fuel.done || window.__fuel.error,
    null, { timeout: 120_000 },
  );
  const res = await page.evaluate(() => window.__fuel);
  expect(res.error,
    'the server took the aidev hook (boot it with --dev; npm test does)')
    .toBeNull();
  expect(res.ack && res.ack.pump, 'the built-in map has a gas pump').toBeTruthy();
  expect(res.done, 'an AI car drove to the pump and refuelled').toBeTruthy();
  // the car that refuelled genuinely travelled to the pump, not just topped
  // up somewhere: its closest approach was the pump itself
  expect(res.closest[res.done.id],
    'the refuelling AI stood at the pump').toBeLessThan(100);
});