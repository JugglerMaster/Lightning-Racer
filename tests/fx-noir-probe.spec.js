// tests/fx-noir-probe.spec.js — §39 desert-noir graphics probe against a
// dedicated server.py on port 8252, spawned with DUSTVALLEY_FORCE_CANVAS=''
// (empty string is falsy in server.py's os.environ.get check, so no
// FORCE_CANVAS injection happens and the page boots REAL WebGL — the one
// place in the suite where a GL context actually exists).
//
// The reviewer's invariants, one per assertion group:
//   1. Real-user config resolves to WEBGL, and the FORCE_CANVAS hook (the
//      suite's test path) forces CANVAS — both ends of the §39 boot gate.
//   2. A browser without WebGL gets the #noWebgl overlay and NEVER a game
//      instance — no silently broken canvas.
//   3. The ambient layer exists with bounded counts: one shadow per
//      BUILDING/DESERT_PROP, exactly 7 tumbleweeds, road-wear decals baked,
//      flash pool capped at 6.
//   4. Seeded placement is deterministic: tumbleweed spawns recomputed from
//      mulberry32(39039) match, and the wear manifest + spawns are identical
//      across two boots (reload + rejoin).
//   5. The DVFX switch works end to end: pause-button click flips the layer
//      and the button label; ?fx=off boots with the layer already off.
//   6. Split-screen and touch still render with the layer in place.
//   7. Zero console errors / page errors throughout.
//
// §40 post-FX stack invariants (WebGL-only, the assertions below guard on
// renderer.type + DVFX so the forced-Canvas2D path stays untouched):
//   8. WebGL + FX on builds grade + vignette (per seat camera) + glow on the
//      transient danceGlow image, each with a compiled shader.
//   9. Toggling DVFX flips pipeline.active only — instances stay registered,
//      so restoreContext() after a context loss never walks a disposed
//      pipeline (§33 constraint; WebGLPipeline.destroy() nulls `shaders`
//      but restoreContext reads shaders.length).
//  10. ?fx=off never builds a single pipeline: zero render-target VRAM for
//      low-end machines.
//  11. Seat 2 joining extends the stack (cam2 grade + vignette) and every
//      camera's vignette re-aims at its own viewport half.
const { test, expect } = require('@playwright/test');
const { startDedicatedServer, stopDedicatedServer } = require('./dedicated-server');

test.setTimeout(240_000);

const DEDICATED_PORT = 8252;
let dedicated = null;

test.beforeAll(async () => {
  dedicated = await startDedicatedServer(DEDICATED_PORT,
    { DUSTVALLEY_FORCE_CANVAS: '' });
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
    null, { timeout: 30000 },
  );
  await page.waitForFunction(
    () => {
      const s = window.dustValley.scene.scenes[0];
      return !!(s && s.locals && s.locals.length && s.locals[0].net && s.locals[0].net.joined);
    },
    null, { timeout: 30000 },
  );
  // the sim loop (and with it updateAmbient) only runs once the title mode
  // is over — joining closes the overlay, which starts the game
  await page.waitForFunction(
    () => window.dustValley.scene.scenes[0].state.mode === 'playing',
    null, { timeout: 10000 },
  );
}

function wireErrors(page, errors, tag) {
  page.on('pageerror', (e) => errors.push(`${tag} pageerror: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() === 'error' && !m.text().includes('favicon')) {
      errors.push(`${tag} console: ${m.text()}`);
    }
  });
}

test('real users get WEBGL; the ambient layer exists, is seeded, and toggles', async ({ page }) => {
  const errors = [];
  wireErrors(page, errors, 'webgl');

  // ---- the boot gate: no hook on this server, so the page boots WebGL ----
  await page.goto(dedicated.base + '/');
  expect(await page.evaluate(() => window.FORCE_CANVAS),
    'the dedicated server injects no FORCE_CANVAS hook').toBeUndefined();
  await page.waitForFunction(() => !!window.dustValley, null, { timeout: 30000 });
  const renderer = await page.evaluate(() => ({
    type: window.dustValley.renderer.type,
    webgl: window.Phaser.WEBGL,
  }));
  expect(renderer.type, 'the real-user config resolves to WEBGL').toBe(renderer.webgl);

  // ---- join, then the ambient layer invariants ----
  await joinGame(page, 'NoirHost');
  const layer = await page.evaluate(() => {
    const s = window.dustValley.scene.scenes[0];
    return {
      buildingShadows: (s.buildingShadows || []).length,
      buildings: BUILDINGS.length,
      propShadows: (s.propShadows || []).length,
      props: DESERT_PROPS.length,
      tumbleweeds: (s.tumbleweeds || []).length,
      roadWear: !!s.roadWear,
      wearMarks: (s.roadWearMarks || []).length,
      windDust: !!s.windDust,
      exhaustPuff: !!s.exhaustPuff,
      speedLines: (s.speedLines || []).length,
      flashPool: (s.flashPool || []).length,
    };
  });
  expect(layer.buildingShadows, 'one raked shadow per building')
    .toBe(layer.buildings);
  expect(layer.propShadows, 'one shadow pool per desert prop')
    .toBe(layer.props);
  expect(layer.tumbleweeds, 'exactly seven tumbleweeds').toBe(7);
  expect(layer.roadWear, 'the wear decal layer is baked').toBe(true);
  expect(layer.wearMarks, 'the wear manifest has marks, bounded').toBeGreaterThan(0);
  expect(layer.wearMarks, 'the wear manifest stays bounded').toBeLessThan(400);
  expect(layer.windDust, 'the wind-dust emitter exists').toBe(true);
  expect(layer.exhaustPuff, 'the exhaust-puff emitter exists').toBe(true);
  expect(layer.speedLines, 'one speed-line graphics per seat').toBe(2);
  expect(layer.flashPool, 'the flash pool starts empty').toBe(0);

  // ---- seeded spawns: recompute mulberry32(39039) and compare ----
  // (the spawn loop draws seven values per weed — x, y, speed, wobblePhase,
  // wobbleAmp, spin, t — so the recompute has to consume all of them to stay
  // in step)
  const seeded = await page.evaluate(() => {
    const rnd = mulberry32(39039);
    const expect = [];
    for (let i = 0; i < 7; i++) {
      const x = rnd() * WORLD.width;
      const y = rnd() * WORLD.height;
      rnd(); rnd(); rnd(); rnd(); rnd(); // speed, wobblePhase, wobbleAmp, spin, t
      expect.push([x, y]);
    }
    const s = window.dustValley.scene.scenes[0];
    return s.tumbleweeds.map((w, i) => ({
      i, ex: expect[i][0], ey: expect[i][1], sx: w.sx, sy: w.sy,
    }));
  });
  for (const w of seeded) {
    expect(Math.abs(w.sx - w.ex), `tumbleweed ${w.i} spawn x is seeded`)
      .toBeLessThan(1e-6);
    expect(Math.abs(w.sy - w.ey), `tumbleweed ${w.i} spawn y is seeded`)
      .toBeLessThan(1e-6);
  }

  // ---- the weeds actually roll: at least one moved off its spawn ----
  await page.waitForTimeout(1500);
  const rolled = await page.evaluate(() => {
    const s = window.dustValley.scene.scenes[0];
    return s.tumbleweeds.some((w) =>
      Math.hypot(w.weed.x - w.sx, w.weed.y - w.sy) > 1.5);
  });
  expect(rolled, 'updateAmbient moves the tumbleweeds').toBe(true);

  // ---- the flash pool is bounded: eight spawns, at most six live ----
  const pool = await page.evaluate(() => {
    const s = window.dustValley.scene.scenes[0];
    for (let i = 0; i < 8; i++) s.spawnFlash(i * 10, i * 10);
    return {
      total: s.flashPool.length,
      live: s.flashPool.filter((f) => f.on).length,
    };
  });
  expect(pool.total, 'the pool never grows past six images').toBeLessThanOrEqual(6);
  expect(pool.live, 'eight rapid spawns keep at most six live').toBeLessThanOrEqual(6);
  // the fade runs on sim time (dt clamped to 250 ms/frame) and the §40 shader
  // stack makes software-GL frames slow, so poll for the end state instead of
  // trusting a fixed wall-clock wait
  let faded = true;
  try {
    await page.waitForFunction(
      () => window.dustValley.scene.scenes[0].flashPool
        .every((f) => !f.on && !f.img.visible),
      null, { timeout: 15000 },
    );
  } catch {
    faded = false;
  }
  expect(faded, 'the flashes fade out and hide').toBe(true);

  // ---- determinism across boots: reload, rejoin, compare manifests ----
  const before = await page.evaluate(() => {
    const s = window.dustValley.scene.scenes[0];
    return {
      marks: s.roadWearMarks,
      spawns: s.tumbleweeds.map((w) => [w.sx, w.sy]),
    };
  });
  await page.reload();
  await joinGame(page, 'NoirHost');
  const after = await page.evaluate(() => {
    const s = window.dustValley.scene.scenes[0];
    return {
      marks: s.roadWearMarks,
      spawns: s.tumbleweeds.map((w) => [w.sx, w.sy]),
    };
  });
  expect(after.spawns, 'tumbleweed spawns are identical across boots').toEqual(before.spawns);
  expect(after.marks.length, 'the wear manifest has the same size across boots')
    .toBe(before.marks.length);
  expect(JSON.stringify(after.marks), 'the wear manifest is identical across boots')
    .toBe(JSON.stringify(before.marks));

  // ---- the DVFX switch: pause-button click flips the layer + label ----
  const fxOff = await page.evaluate(() => {
    document.getElementById('pauseFx').click();
    const s = window.dustValley.scene.scenes[0];
    return {
      enabled: DVFX.enabled(),
      label: document.getElementById('pauseFx').textContent,
      buildingShadowHidden: s.buildingShadows[0].visible === false,
      propShadowHidden: s.propShadows[0].visible === false,
      weedHidden: s.tumbleweeds[0].weed.visible === false,
      windDustHidden: s.windDust.visible === false,
      wearStays: s.roadWear.visible === true,
    };
  });
  expect(fxOff.enabled, 'the button turns FX off').toBe(false);
  expect(fxOff.label, 'the button says so').toBe('FX: OFF');
  expect(fxOff.buildingShadowHidden, 'building shadows hide').toBe(true);
  expect(fxOff.propShadowHidden, 'prop shadows hide').toBe(true);
  expect(fxOff.weedHidden, 'tumbleweeds hide').toBe(true);
  expect(fxOff.windDustHidden, 'wind dust hides').toBe(true);
  expect(fxOff.wearStays, 'the baked wear stays (zero per-frame cost)').toBe(true);

  const fxOn = await page.evaluate(() => {
    document.getElementById('pauseFx').click();
    const s = window.dustValley.scene.scenes[0];
    return {
      enabled: DVFX.enabled(),
      label: document.getElementById('pauseFx').textContent,
      buildingShadowShown: s.buildingShadows[0].visible === true,
    };
  });
  expect(fxOn.enabled, 'the button turns FX back on').toBe(true);
  expect(fxOn.label, 'the button says so').toBe('FX: ON');
  expect(fxOn.buildingShadowShown, 'building shadows return').toBe(true);

  expect(errors, 'no page errors').toEqual([]);
});

test('the FORCE_CANVAS hook forces CANVAS even when WebGL exists', async ({ page, browser }) => {
  const errors = [];
  wireErrors(page, errors, 'hook');
  await page.addInitScript(() => { window.FORCE_CANVAS = true; });

  await page.goto(dedicated.base + '/');
  await page.waitForFunction(() => !!window.dustValley, null, { timeout: 30000 });
  const renderer = await page.evaluate(() => ({
    type: window.dustValley.renderer.type,
    canvas: window.Phaser.CANVAS,
    hook: window.FORCE_CANVAS,
  }));
  expect(renderer.hook, 'the hook is set').toBe(true);
  expect(renderer.type, 'the hook forces the CANVAS renderer').toBe(renderer.canvas);

  // the ambient layer is renderer-agnostic: it exists on Canvas2D too
  const ambient = await page.evaluate(() => {
    const s = window.dustValley.scene.scenes[0];
    return {
      shadows: (s.buildingShadows || []).length + (s.propShadows || []).length,
      expected: BUILDINGS.length + DESERT_PROPS.length,
      weeds: (s.tumbleweeds || []).length,
      wear: !!s.roadWear,
    };
  });
  expect(ambient.shadows, 'the shadow layer builds under Canvas2D')
    .toBe(ambient.expected);
  expect(ambient.weeds, 'tumbleweeds build under Canvas2D').toBe(7);
  expect(ambient.wear, 'the wear decals build under Canvas2D').toBe(true);

  expect(errors, 'no page errors').toEqual([]);
});

test('a browser without WebGL gets the boot overlay, never a game', async ({ browser }) => {
  const errors = [];
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  wireErrors(page, errors, 'nowebgl');
  await page.addInitScript(() => {
    const orig = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (type, ...rest) {
      if (type === 'webgl' || type === 'experimental-webgl') return null;
      return orig.call(this, type, ...rest);
    };
  });

  await page.goto(dedicated.base + '/');
  await page.waitForFunction(
    () => !document.getElementById('noWebgl').classList.contains('hidden'),
    null, { timeout: 20000 },
  );
  const state = await page.evaluate(() => ({
    game: typeof window.dustValley === 'undefined' ? null : 'constructed',
    overlayVisible: document.getElementById('noWebgl')
      .getBoundingClientRect().width > 0,
  }));
  expect(state.game, 'no Phaser.Game is ever constructed').toBeNull();
  expect(state.overlayVisible, 'the overlay covers the page').toBe(true);
  expect(errors, 'no page errors').toEqual([]);
  await ctx.close();
});

test('split-screen 2P and touch both render with the FX layer', async ({ page }) => {
  const errors = [];
  wireErrors(page, errors, 'split+touch');

  // ---- touch + ?fx=off: the kill switch boots with the layer off ----
  await page.goto(dedicated.base + '/?touch=1&fx=off');
  await page.fill('#nameInput', 'TouchNoir');
  await page.click('#joinBtn');
  await page.waitForFunction(
    () => window.dustValley && window.dustValley.scene && window.dustValley.scene.scenes.length > 0,
    null, { timeout: 30000 },
  );
  await page.waitForFunction(
    () => document.getElementById('touchUI').classList.contains('on'),
    null, { timeout: 30000 },
  );
  const fxOff = await page.evaluate(() => {
    const s = window.dustValley.scene.scenes[0];
    return {
      enabled: DVFX.enabled(),
      shadowsHidden: (s.buildingShadows || []).every((sh) => !sh.visible),
      weedsHidden: (s.tumbleweeds || []).every((w) => !w.weed.visible),
      wearStays: !!s.roadWear,
      joined: !!(s.locals[0].net && s.locals[0].net.joined),
    };
  });
  expect(fxOff.joined, 'the ?fx=off page joins the world').toBe(true);
  expect(fxOff.enabled, '?fx=off wins over the default').toBe(false);
  expect(fxOff.shadowsHidden, 'shadows boot hidden').toBe(true);
  expect(fxOff.weedsHidden, 'tumbleweeds boot hidden').toBe(true);
  expect(fxOff.wearStays, 'the baked wear is not FX-gated').toBe(true);

  // ---- split-screen: playersBtn -> 2, both seats join, both cameras live ----
  await page.goto(dedicated.base + '/');
  await page.fill('#nameInput', 'SplitOne');
  await page.click('#playersBtn');
  await page.fill('#nameInput2', 'SplitTwo');
  await page.click('#joinBtn');
  await page.waitForFunction(
    () => {
      const s = window.dustValley && window.dustValley.scene && window.dustValley.scene.scenes[0];
      return !!(s && s.locals && s.locals.length === 2 &&
        s.locals.every((l) => l.net && l.net.joined));
    },
    null, { timeout: 60000 },
  );
  await page.waitForTimeout(500);
  const split = await page.evaluate(() => {
    const s = window.dustValley.scene.scenes[0];
    return {
      locals: s.locals.length,
      players: s.locals.filter((l) => !!l.player).length,
      cam2: !!s.cam2,
      cam2Width: s.cam2 ? s.cam2.width : 0,
      cam2Height: s.cam2 ? s.cam2.height : 0,
      speedLines: (s.speedLines || []).length,
      fxOn: DVFX.enabled(),
      shadowsShown: (s.buildingShadows || []).every((sh) => sh.visible),
    };
  });
  expect(split.locals, 'both seats are local').toBe(2);
  expect(split.players, 'both seats have a car').toBe(2);
  expect(split.cam2, 'the second camera exists').toBe(true);
  expect(split.cam2Width, 'seat 2 gets the left half').toBe(640);
  expect(split.cam2Height, 'full height').toBe(800);
  expect(split.speedLines, 'both seats own a speed-line layer').toBe(2);
  expect(split.fxOn, 'fx defaults back on for a plain load').toBe(true);
  expect(split.shadowsShown, 'the ambient layer renders in split-screen').toBe(true);

  // ---- §40: the stack extended to seat 2, every vignette re-aimed ----
  const postFx = await page.evaluate(() => {
    const s = window.dustValley.scene.scenes[0];
    const main = s.cameraVignettes ? s.cameraVignettes.get(s.cameras.main) : null;
    const second = s.cam2 && s.cameraVignettes ? s.cameraVignettes.get(s.cam2) : null;
    return {
      pipelines: (s.postFxPipelines || []).length,
      active: (s.postFxPipelines || []).every((p) => p.active),
      cam2Pipelines: s.cam2 ? s.cam2.postPipelines.length : 0,
      mainX: main ? main.x : null,
      mainRadius: main ? main.radius : null,
      secondX: second ? second.x : null,
      secondRadius: second ? second.radius : null,
    };
  });
  expect(postFx.pipelines, 'cam2 adds its own grade + vignette').toBe(5);
  expect(postFx.active, 'the new pipelines are active too').toBe(true);
  expect(postFx.cam2Pipelines, 'the seat-2 camera owns both pipelines').toBe(2);
  expect(postFx.mainX, 'the main vignette centres on the right half').toBe(0.75);
  expect(postFx.mainRadius, 'the main radius fits a half canvas').toBeCloseTo(0.559, 3);
  expect(postFx.secondX, 'the seat-2 vignette centres on the left half').toBe(0.25);
  expect(postFx.secondRadius, 'the seat-2 radius fits a half canvas').toBeCloseTo(0.559, 3);

  expect(errors, 'no page errors').toEqual([]);
});

test('§40: the post-FX stack builds on WebGL and toggles by active-gating', async ({ page }) => {
  const errors = [];
  wireErrors(page, errors, 'postfx');
  await joinGame(page, 'PostNoir');
  // late-added pipelines boot lazily on their first postBatch — let a few
  // frames render so the shader compilation is done before we read it
  await page.waitForTimeout(250);

  const stack = await page.evaluate(() => {
    const s = window.dustValley.scene.scenes[0];
    // pipeline names are the numeric FX constants ("14"/"7"/"4"), so read
    // the instances from their owners instead of matching names
    const cameraPipelines = s.cameras.main.postPipelines;
    return {
      webgl: window.dustValley.renderer.type === window.Phaser.WEBGL,
      fxOn: DVFX.enabled(),
      built: !!s.postFxBuilt,
      pipelines: (s.postFxPipelines || []).length,
      active: (s.postFxPipelines || []).every((p) => p.active),
      cameraPipelines: cameraPipelines.length,
      cameraBooted: cameraPipelines.every((p) => p.shaders.length > 0),
      glowPipelines: s.danceGlow.postPipelines.length,
      registered: window.dustValley.renderer.pipelines.postPipelineInstances.length,
      vignettes: s.cameraVignettes ? s.cameraVignettes.size : 0,
      danceGlowFx: !!s.danceGlowFx,
    };
  });
  expect(stack.webgl && stack.fxOn, 'this probe page boots real WebGL with FX on').toBe(true);
  expect(stack.built, 'the stack is built at boot').toBe(true);
  expect(stack.pipelines, 'grade + vignette + dance glow').toBe(3);
  expect(stack.cameraPipelines, 'the main camera owns grade + vignette').toBe(2);
  expect(stack.glowPipelines, 'danceGlow owns the glow pipeline').toBe(1);
  expect(stack.active, 'every pipeline is active').toBe(true);
  // the camera pipelines render every frame, so their lazy bootFX has run;
  // danceGlow is hidden outside dances, so its glow pipeline stays unbuilt
  // until the first dance — registration, not compilation, is the invariant
  expect(stack.cameraBooted, 'the camera pipelines have compiled shaders').toBe(true);
  expect(stack.registered, 'all three are registered with the manager').toBe(3);
  expect(stack.vignettes, 'the main camera owns one vignette').toBe(1);
  expect(stack.danceGlowFx, 'danceGlow carries a glow controller').toBe(true);

  // toggle off: every pipeline flips inactive, nothing is disposed
  await page.evaluate(() => document.getElementById('pauseFx').click());
  const off = await page.evaluate(() => {
    const s = window.dustValley.scene.scenes[0];
    return {
      anyActive: (s.postFxPipelines || []).some((p) => p.active),
      built: !!s.postFxBuilt,
      registered: window.dustValley.renderer.pipelines.postPipelineInstances.length,
    };
  });
  expect(off.anyActive, 'no pipeline stays active').toBe(false);
  expect(off.built, 'the stack survives the toggle').toBe(true);
  expect(off.registered, 'nothing is disposed — restoreContext stays safe').toBe(3);

  // toggle back on: the same instances reactivate
  await page.evaluate(() => document.getElementById('pauseFx').click());
  const on = await page.evaluate(() => {
    const s = window.dustValley.scene.scenes[0];
    return (s.postFxPipelines || []).every((p) => p.active);
  });
  expect(on, 'toggling back reactivates every pipeline').toBe(true);

  expect(errors, 'no page errors').toEqual([]);
});

test('§40: ?fx=off never allocates a render target', async ({ page }) => {
  const errors = [];
  wireErrors(page, errors, 'fxoff-postfx');
  await page.goto(dedicated.base + '/?fx=off');
  // create() has run by the time the scene exists — that is where the stack
  // would be built, so no join round-trip is needed for this invariant
  await page.waitForFunction(
    () => window.dustValley && window.dustValley.scene && window.dustValley.scene.scenes.length > 0,
    null, { timeout: 30000 },
  );
  const state = await page.evaluate(() => {
    const s = window.dustValley.scene.scenes[0];
    return {
      enabled: DVFX.enabled(),
      built: !!s.postFxBuilt,
      registered: window.dustValley.renderer.pipelines.postPipelineInstances.length,
    };
  });
  expect(state.enabled, '?fx=off wins over the default').toBe(false);
  expect(state.built, 'no pipeline is ever built').toBe(false);
  expect(state.registered, 'zero post-FX instances, zero render-target VRAM').toBe(0);
  expect(errors, 'no page errors').toEqual([]);
});