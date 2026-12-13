// tests/smoke.spec.js — end-to-end smoke tests against the live game.
//
// These run headless Chromium against a real server.py instance (see
// playwright.config.js) and assert on the live game state through
// window.dustValley: join flow, course geometry loaded from the course
// registry (assets/courses/, PLAN.md §15), and the damage-visuals rule
// (particles, never scratch lines — see BUGS.md).
const { test, expect } = require('@playwright/test');

// The built-in course geometry (js/world.js constants == dust-valley.ldtk contents).
const GATES = [[1400, 400], [2950, 400], [2950, 1500], [2600, 1800], [1400, 1800], [350, 1800], [350, 400]];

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
  await join(page, 'DamageTest');

  // Count damageSmoke emissions while the car sits at 90% damage, and check
  // the old scratch graphics object is gone for good.
  await page.evaluate(() => {
    const s = window.dustValley.scene.scenes[0];
    const l = s.locals[0];
    window.__smokeCalls = 0;
    const orig = s.damageSmoke.emitParticleAt.bind(s.damageSmoke);
    s.damageSmoke.emitParticleAt = (...a) => {
      window.__smokeCalls++;
      return orig(...a);
    };
    l.roster[l.current].damage = 0.9;
  });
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
