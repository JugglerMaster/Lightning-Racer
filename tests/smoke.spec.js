// tests/smoke.spec.js — end-to-end smoke tests against the live game.
//
// These run headless Chromium against a real server.py instance (see
// playwright.config.js) and assert on the live game state through
// window.dustValley: join flow, course geometry loaded from the course
// registry (assets/courses/, PLAN.md §15), and the damage-visuals rule
// (particles, never scratch lines — see BUGS.md).
//
// §50 migration (admin channel): the damage-visuals test tunes the car
// through the marshal channel. The server sim owns car state online, so the
// old client-side `roster[current].damage` write is inert — nothing mirrors
// it back onto the row the online smoke emitter reads (remote.js reads
// `entity.dmg` off the snapshot row). The test runs against its own server
// instance carrying ADMIN_PASSWORD (tests/dedicated-server.js), same
// convention as the garage-slide probe.
const { test, expect } = require('@playwright/test');
const { startDedicatedServer, stopDedicatedServer } = require('./dedicated-server');

test.setTimeout(120_000);

const DEDICATED_PORT = 8273;
const ADMIN_PASSWORD = 'smoke-probe';
let dedicated = null;

test.beforeAll(async () => {
  dedicated = await startDedicatedServer(DEDICATED_PORT, { ADMIN_PASSWORD });
});

test.afterAll(async () => {
  stopDedicatedServer(dedicated);
  dedicated = null;
});

// The built-in course geometry (js/world.js constants == dust-valley.ldtk contents).
const GATES = [[1400, 400], [2950, 400], [2950, 1100], [2600, 1800], [1400, 1800], [350, 1800], [350, 400]];

async function join(page, name) {
  await page.goto('/');
  await page.fill('#nameInput', name);
  await page.click('#joinBtn');
  // The boot gate fetches the course manifest + course file before the first
  // Phaser.Game, so wait for the game object, then for the join handshake.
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

// The damage test needs the sim running (it mirrors the tuned gauge back),
// so it joins the dedicated instance and waits for the race to be live.
async function joinDedicated(page, name) {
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

// Ack-waiting gauge set (cannon/ramp-probe teleport pattern): the command is
// applied server-side (Player fields + the seat's sim state) and the ack
// confirms it landed; the next snapshot row carries the value back.
async function adminSetDamage(page, value) {
  const id = await page.evaluate(
    () => window.dustValley.scene.scenes[0].locals[0].net.playerId,
  );
  await page.evaluate(({ id, value }) => {
    window.__cmdMark = (window.__acks || []).length;
    window.DustNet.sendRaw({ t: 'admin', cmd: 'set', target: id, damage: value });
  }, { id, value });
  await page.waitForFunction(
    () => (window.__acks || []).slice(window.__cmdMark).some(
      (a) => a.t === 'admin_error' || (a.t === 'admin_ack' && a.action === 'set'),
    ),
    null, { timeout: 8000 },
  );
  const reply = await page.evaluate(
    () => (window.__acks || []).slice(window.__cmdMark).find(
      (a) => a.t === 'admin_error' || (a.t === 'admin_ack' && a.action === 'set'),
    ),
  );
  if (reply.t === 'admin_error') throw new Error('set rejected: ' + reply.message);
}

test('boots, joins and exposes the course geometry', async ({ page }) => {
  const errors = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() === 'error' && !m.text().includes('favicon')) errors.push(`console: ${m.text()}`);
  });

  await join(page, 'SmokeTest');

  const world = await page.evaluate(() => {
    const w = world();
    return {
      gates: w.RACE_GATES.map((g) => [g.x, g.y]),
      gateLines: w.GATE_LINES.length,
      gatePosts: w.GATE_POSTS.length,
      finish: w.FINISH_BAND,
      bands: w.roadBands().length,
      props: w.DESERT_PROPS.length,
      cars: w.PARKED_CARS.length,
      buildings: w.BUILDINGS.length,
      waypoints: w.AI_WAYPOINTS.map((p) => [p.x, p.y]),
      loopNames: w.AI_GRAPH.nodes.map((n) => n.name),
      terrain: [
        w.terrainAt(1400, 400),   // on the top road
        w.terrainAt(1600, 1200),  // fountain plaza
        w.terrainAt(2000, 1000),  // open sand
        w.terrainAt(10, 10),      // canyon wall
      ],
    };
  });

  expect(world.gates).toEqual(GATES);
  expect(world.gateLines).toBe(7);
  // one post per line endpoint, both sides of the road
  expect(world.gatePosts).toBe(14);
  expect(world.finish).toEqual({ x: 1384, y: 351.5, w: 32, h: 98.5, cellW: 16, cellH: 20 });
  expect(world.bands).toBe(11);
  expect(world.props).toBe(24);
  // 6 showroom models on the garage pad + 4 street-parked scenery
  expect(world.cars).toBe(10);
  expect(world.buildings).toBe(8);
  // The patrol loop is DERIVED from the course file's roadgraph layer (the
  // lexicographically-smallest through node first, clockwise): BC, BL, ML,
  // TL, TC_GAS, TC_BURGER, TR, MR, BR.
  expect(world.waypoints).toEqual([
    [1300, 1800], [350, 1800], [350, 1100], [350, 400], [1300, 400],
    [2200, 400], [2950, 400], [2950, 1100], [2950, 1800],
  ]);
  expect(world.loopNames).toEqual([
    'BC', 'BL', 'ML', 'TL', 'TC_GAS', 'TC_BURGER', 'TR', 'MR', 'BR',
  ]);
  expect(world.terrain).toEqual(['road', 'road', 'sand', 'wall']);
  expect(errors).toEqual([]);
});

test('course registry is served and the course file parses', async ({ page }) => {
  await page.goto('/');
  const res = await page.evaluate(async () => {
    const m = await (await fetch('assets/courses/courses.json')).json();
    const entry = m.courses[0];
    const r = await fetch(`assets/courses/${entry.file}`);
    const parsed = window.DustLdk ? DustLdk.parse(await r.json()) : null;
    return {
      ids: m.courses.map((c) => c.id),
      status: r.status,
      gates: parsed ? parsed.gates.length : -1,
      bands: parsed ? parsed.bands.length : -1,
      graphNodes: parsed ? parsed.graph.nodes.length : -1,
      graphEdges: parsed ? parsed.graph.edges.length : -1,
      spawns: parsed ? parsed.spawns.length : -1,
    };
  });
  expect(res.ids).toContain('dust-valley');
  expect(res.status).toBe(200);
  expect(res.gates).toBe(7);
  expect(res.bands).toBe(11);
  expect(res.graphNodes).toBe(11);
  expect(res.graphEdges).toBe(11);
  expect(res.spawns).toBe(4);
});

test('damage shows particles, never scratch lines', async ({ page }) => {
  await joinDedicated(page, 'DamageTest');
  await adminLogin(page);

  // Count damageSmoke emissions while the car sits at 90% damage, and check
  // the old scratch graphics object is gone for good.
  await page.evaluate(() => {
    const s = window.dustValley.scene.scenes[0];
    window.__smokeCalls = 0;
    const orig = s.damageSmoke.emitParticleAt.bind(s.damageSmoke);
    s.damageSmoke.emitParticleAt = (...a) => {
      window.__smokeCalls++;
      return orig(...a);
    };
  });

  // Marshal-tune the damage: the sim is the authority online, so the write
  // goes through the admin channel. Wait for the mirrored row to carry it
  // back (the online smoke emitter reads `entity.dmg` off the row), then let
  // the wisp accumulate — at 90% it fires every ~0.14 s.
  await adminSetDamage(page, 0.9);
  await page.waitForFunction(
    () => {
      const s = window.dustValley.scene.scenes[0];
      const l = s.locals[0];
      const row = s.remotes.row(l.net.playerId);
      return !!(row && row.dmg > 0.85);
    },
    null, { timeout: 8000 },
  );
  await page.waitForTimeout(1200);

  const state = await page.evaluate(() => {
    const l = window.dustValley.scene.scenes[0].locals[0];
    return {
      hasScratches: 'scratches' in l.player,
      smokeCalls: window.__smokeCalls,
    };
  });
  expect(state.hasScratches).toBe(false);
  expect(state.smokeCalls).toBeGreaterThan(0);
});
