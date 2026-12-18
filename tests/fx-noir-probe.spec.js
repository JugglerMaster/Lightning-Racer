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
//
// §41 dusk-lighting invariants (WebGL-only, same gating):
//  12. The veil builds with the FX stack and tracks the camera's worldView
//      with the margin slack; snapshotPixel shows the cool shade at the
//      viewport corners and a punched hole along the player's heading.
//  13. The DVFX toggle hides/shows the veils without disposing them.
//  14. Split-screen gets one veil per seat, and each camera cross-ignores
//      the other seat's veil via the cameraFilter bitmask.
//  15. ?fx=off never builds a veil — zero render-target VRAM.
//
// §42 town-life invariants (both renderers — the art is renderer-agnostic):
//  16. The layer exists with derived placements: one neon sign per lit
//      BUILDINGS key, streetlamps on the road shoulders (bounded, none
//      mid-road), doorway spills on the authored faces — the flicker
//      keeps every sign alpha inside [0.30, 1.0] while it moves, and
//      every sheet MOUNTS on its building (ping-1bf5d9/c91cc1): roofline
//      sheets sunk by SIGN_SINK with the baked halo's bottom row within
//      3 px of the roofline, facade sheets inside the building's
//      footprint — never a float over the roof or the forecourt.
//  17. The veil erase pass carries one town blob per static light, placed
//      exactly at light − veil origin.
//  18. The DVFX switch hides/shows the whole layer; ?fx=off boots it hidden.
//
// §43 day/night invariants (WebGL path for the veil; the fade art on both):
//  19. One ambient clock: it boots at the dusk reference hour (dayShade()
//      returns the §41 reference row exactly), advances with play time,
//      freezes while paused, and interpolates the shade keyframes (noon
//      clears the sky under DAY_VEIL_EPS — the veil hides instead of
//      filling; dusk/night ramp back up).
//  20. Nightness fades every authored light: at noon the sign/fade alphas
//      and the town erase-entry strengths all read 0; at the dusk hour
//      they return to their authored values.
//
// §44 particle-bloom invariants (halo twins — renderer-agnostic, but the
// pause wiring rides the same WebGL page):
//  21. Flames + blast bursts own halo twins (the danceGlow radial, ADD):
//      emitting fires core AND halo; the lazily cached per-colour flames
//      get their twin on first use; the pause BLOOM button flips DVBLOOM
//      only — label + localStorage + dark halos while the core keeps
//      flying; toggling back resumes with nothing disposed.
//  22. ?bloom=off boots dark: the halos never fire, the core is unaffected.
//  23. The DVFX master switch gates the sub-switch: FX off hides the BLOOM
//      button and silences the halos without touching DVBLOOM's own state;
//      FX back on resumes them with no rebuild.
//
// §45 realistic-dirt invariants (both renderers — baked canvas art, zero
// post-FX, never touched by the DVFX switch):
//  24. The sand tile bakes multi-octave detail from SAND_PALETTE: a brown
//      family base with the shared palette colour dominant, grain/ripples/
//      speckle/pebble detail on top of the old flat fill.
//  25. The patch layer scatters 84 seeded soft blobs at depth -29.5 (above
//      the sand tileSprite at -30, below the roads) — static images,
//      reproducible from mulberry32(450046) in buildWorld's call order.
//  26. One palette: SAND_PALETTE stays internally consistent (string/integer
//      pairs), the patch tints all sit in the same brown family, and the
//      three blob textures are baked.
//
// §47 crash-feel invariants (renderer-agnostic — depths, the seeded roll and
// the particle-scale op don't touch the shader stack):
//  27. Speed streaks hug the car's flanks: re-anchored to the car every
//      frame at its own half-width + 3, but the slash direction is frozen
//      at emission and never rotates with the heading; drawn above the
//      cars (depth 10.5).
//  28. Tumbleweeds roll without slipping: rotation rate = drift speed /
//      roll radius, direction from the wind's horizontal sign.
//  29. Crash bursts render over the cars (depth 11) and scale with the
//      crashing car's width: the eased scale op (main emitter + halo twin)
//      is scaled per emit and restored, so a half-width Blaze emits
//      half-size particles and later crashes are unaffected.
//
// §48 minimap silhouette invariants (Canvas2D renderer — the panel is read
// pixel-for-pixel):
//  30. The map reads the world's silhouette: the ring's outer corners are cut
//      by the world's own fillet radius (js/roadlines.js OUTER_R) instead of
//      square rect overlaps, and the corner-jump ramp reads as an angled
//      stub diving out of the straight with sand past its lip.
//  31. The fountain plaza band reads as the world's PLAZA_R circle around the
//      fountain (js/world.js, painted by js/main.js), not its square band
//      rect: pavement 130 world px out on the east/west axes — past the
//      square's 110 px edge — and sand at 170 px.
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
      // §42: the town-light layer
      townSigns: (s.townSigns || []).length,
      townLights: (s.townLights || []).length,
      townImages: (s.townImages || []).length,
      townSpills: Object.keys(TOWN_SPILL_FACES)
        .filter((k) => BUILDINGS.some((b) => b.key === k)).length,
      townLampTex: s.textures.exists('street_lamp'),
      townSignTex: s.textures.exists('neon_diner') &&
        s.textures.exists('neon_motel') && s.textures.exists('neon_gas'),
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

  // §42: the town-light layer — derived from the live course data, so the
  // counts are structural rather than a hard-coded list: one sign per lit
  // building key (3 on the default map), one pole + head glow + ground pool
  // per lamp spot, one spill per lit building face
  expect(layer.townSignTex, 'the neon sign textures bake').toBe(true);
  expect(layer.townLampTex, 'the street-lamp texture bakes').toBe(true);
  expect(layer.townSigns, 'one neon sign per lit building').toBe(3);
  expect(layer.townSpills, 'the four doorway spills all find their buildings')
    .toBe(4);
  expect(layer.townLights, 'lamps + doorway spills punch veil holes')
    .toBeGreaterThanOrEqual(14);
  // every lamp spot owns a pole + head glow + ground pool; every spill is a
  // single image; signs are one image each
  expect(layer.townImages, 'every town light owns its sprites')
    .toBe(layer.townSigns +
      (layer.townLights - layer.townSpills) * 3 + layer.townSpills);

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

  // ---- §47: they roll without slipping — the rotation rate tracks the
  // drift speed instead of the old free spin that floated along the surface
  const rolling = await page.evaluate(() => {
    const s = window.dustValley.scene.scenes[0];
    const dt = 0.1;
    const w = s.tumbleweeds[0];
    const rot0 = w.weed.rotation;
    const x0 = w.weed.x, y0 = w.weed.y;
    s.updateAmbient(dt);
    return {
      dRot: w.weed.rotation - rot0,
      expected: Math.sign(SUN_WIND.x) * (w.speed / WEED_ROLL_RADIUS) * dt,
      drift: w.speed * dt,
      moved: Math.hypot(w.weed.x - x0, w.weed.y - y0),
    };
  });
  expect(rolling.dRot, 'the roll rate tracks the drift speed (no slipping)')
    .toBeCloseTo(rolling.expected, 6);
  expect(rolling.moved, '...and the weed still travels with the wind')
    .toBeGreaterThan(rolling.drift * 0.99);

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
      // §41: the veil hides but is never disposed (context-loss safety)
      duskHidden: !!(s.duskRTs && s.duskRTs[0] && s.duskRTs[0].visible === false),
      duskSurvives: !!s.duskBuilt,
      // §44 addendum: the town glows follow BLOOM, not FX — they stay lit
      // with FX off as long as bloom is on
      townGlowsStay: (s.bloomGlows || []).length > 0 &&
        s.bloomGlows.every((o) => o.visible),
    };
  });
  expect(fxOff.enabled, 'the button turns FX off').toBe(false);
  expect(fxOff.label, 'the button says so').toBe('FX: OFF');
  expect(fxOff.buildingShadowHidden, 'building shadows hide').toBe(true);
  expect(fxOff.propShadowHidden, 'prop shadows hide').toBe(true);
  expect(fxOff.weedHidden, 'tumbleweeds hide').toBe(true);
  expect(fxOff.windDustHidden, 'wind dust hides').toBe(true);
  expect(fxOff.wearStays, 'the baked wear stays (zero per-frame cost)').toBe(true);
  expect(fxOff.duskHidden, 'the dusk veil hides with the switch').toBe(true);
  expect(fxOff.duskSurvives, 'the veil is never disposed').toBe(true);
  expect(fxOff.townGlowsStay, 'the town glows stay — they follow BLOOM').toBe(true);

  const fxOn = await page.evaluate(() => {
    document.getElementById('pauseFx').click();
    const s = window.dustValley.scene.scenes[0];
    return {
      enabled: DVFX.enabled(),
      label: document.getElementById('pauseFx').textContent,
      buildingShadowShown: s.buildingShadows[0].visible === true,
      duskShown: !!(s.duskRTs && s.duskRTs[0] && s.duskRTs[0].visible === true),
      townShown: (s.townImages || []).every((o) => o.visible),
    };
  });
  expect(fxOn.enabled, 'the button turns FX back on').toBe(true);
  expect(fxOn.label, 'the button says so').toBe('FX: ON');
  expect(fxOn.buildingShadowShown, 'building shadows return').toBe(true);
  expect(fxOn.duskShown, 'the dusk veil returns').toBe(true);
  expect(fxOn.townShown, 'the town lights return').toBe(true);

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
      // §42: the town-light layer is renderer-agnostic too
      townSigns: (s.townSigns || []).length,
      townLights: (s.townLights || []).length,
    };
  });
  expect(ambient.shadows, 'the shadow layer builds under Canvas2D')
    .toBe(ambient.expected);
  expect(ambient.weeds, 'tumbleweeds build under Canvas2D').toBe(7);
  expect(ambient.wear, 'the wear decals build under Canvas2D').toBe(true);
  expect(ambient.townSigns, 'the neon signs build under Canvas2D').toBe(3);
  expect(ambient.townLights, 'the streetlamps build under Canvas2D')
    .toBeGreaterThanOrEqual(14);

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
  // §44 addendum: glow pipelines are tracked apart from the FX stack, so
  // this count is grade + vignette for both seats only
  expect(postFx.pipelines, 'cam2 adds its own grade + vignette').toBe(4);
  expect(postFx.active, 'the new pipelines are active too').toBe(true);
  expect(postFx.cam2Pipelines, 'the seat-2 camera owns both pipelines').toBe(2);
  expect(postFx.mainX, 'the main vignette centres on the right half').toBe(0.75);
  expect(postFx.mainRadius, 'the main radius fits a half canvas').toBeCloseTo(0.559, 3);
  expect(postFx.secondX, 'the seat-2 vignette centres on the left half').toBe(0.25);
  expect(postFx.secondRadius, 'the seat-2 radius fits a half canvas').toBeCloseTo(0.559, 3);

  // §41: one veil per seat, both live, and each camera cross-ignores only
  // the other seat's veil (cameraFilter bitmask — ignore() sets the bit)
  const dusk = await page.evaluate(() => {
    const s = window.dustValley.scene.scenes[0];
    const second = s.duskRTs ? s.duskRTs[1] : null;
    return {
      built: !!s.duskBuilt,
      rts: (s.duskRTs || []).filter(Boolean).length,
      firstVisible: s.duskRTs ? s.duskRTs[0].visible : false,
      secondVisible: second ? second.visible : false,
      conePools: (s.duskCones || []).map((p) => p.length),
      blobPools: (s.duskBlobs || []).map((p) => p.length),
      // §42: one erase entry per static town light, per seat
      townPools: (s.townBlobs || []).map((p) => p.length),
      townLights: (s.townLights || []).length,
      firstFilter: s.duskRTs ? s.duskRTs[0].cameraFilter : 0,
      secondFilter: second ? second.cameraFilter : 0,
      mainId: s.cameras.main.id,
      cam2Id: s.cam2 ? s.cam2.id : 0,
    };
  });
  expect(dusk.built, 'the dusk layer builds in split-screen').toBe(true);
  expect(dusk.rts, 'one veil per seat').toBe(2);
  expect(dusk.firstVisible && dusk.secondVisible, 'both veils are live').toBe(true);
  expect(dusk.conePools, 'each seat owns a capped cone pool').toEqual([10, 10]);
  expect(dusk.blobPools, 'blob pools cover the dance strobe + flash pool').toEqual([8, 8]);
  expect(dusk.townPools, '§42: each seat owns one erase entry per town light')
    .toEqual([dusk.townLights, dusk.townLights]);
  expect(dusk.secondFilter & dusk.mainId, 'the P1 camera ignores the seat-2 veil')
    .toBeTruthy();
  expect(dusk.secondFilter & dusk.cam2Id, '...and only it — P2 renders its own veil')
    .toBeFalsy();
  expect(dusk.firstFilter & dusk.cam2Id, 'the P2 camera ignores the seat-1 veil')
    .toBeTruthy();
  expect(dusk.firstFilter & dusk.mainId, '...and only it — P1 renders its own veil')
    .toBeFalsy();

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
      glowPipelines: (s.glowPipelines || []).length,
      glowActive: (s.glowPipelines || []).every((p) => p.active),
      danceGlowCount: s.danceGlow.postPipelines.length,
      registered: window.dustValley.renderer.pipelines.postPipelineInstances.length,
      vignettes: s.cameraVignettes ? s.cameraVignettes.size : 0,
      danceGlowFx: !!s.danceGlowFx,
    };
  });
  expect(stack.webgl && stack.fxOn, 'this probe page boots real WebGL with FX on').toBe(true);
  expect(stack.built, 'the stack is built at boot').toBe(true);
  // §44 addendum: FX drives grade + vignette only; GlowFX is tracked apart
  // so BLOOM can gate it independently. A live race spawns crash flashes and
  // each pooled image owns its own glow pipeline, so that count is bounded.
  expect(stack.pipelines, 'FX owns grade + vignette on the main camera')
    .toBe(2);
  expect(stack.glowPipelines, 'GlowFX is tracked separately (dance + flashes)')
    .toBeGreaterThanOrEqual(1);
  expect(stack.glowPipelines, 'the flash pool is capped at six')
    .toBeLessThanOrEqual(7);
  expect(stack.cameraPipelines, 'the main camera owns grade + vignette').toBe(2);
  expect(stack.danceGlowCount, 'danceGlow owns the glow pipeline').toBe(1);
  expect(stack.active, 'every FX pipeline is active').toBe(true);
  expect(stack.glowActive, 'the glow pipelines follow BLOOM').toBe(true);
  // the camera pipelines render every frame, so their lazy bootFX has run;
  // danceGlow is hidden outside dances, so its glow pipeline stays unbuilt
  // until the first dance — registration, not compilation, is the invariant
  expect(stack.cameraBooted, 'the camera pipelines have compiled shaders').toBe(true);
  expect(stack.registered, 'every instance is registered with the manager')
    .toBe(stack.pipelines + stack.glowPipelines);
  expect(stack.vignettes, 'the main camera owns one vignette').toBe(1);
  expect(stack.danceGlowFx, 'danceGlow carries a glow controller').toBe(true);

  // toggle off: the grade/vignette flip inactive, the glows stay (bloom is
  // still on), and nothing is disposed
  await page.evaluate(() => document.getElementById('pauseFx').click());
  const off = await page.evaluate(() => {
    const s = window.dustValley.scene.scenes[0];
    return {
      anyActive: (s.postFxPipelines || []).some((p) => p.active),
      glowActive: (s.glowPipelines || []).some((p) => p.active),
      built: !!s.postFxBuilt,
      registered: window.dustValley.renderer.pipelines.postPipelineInstances.length,
      pipelines: (s.postFxPipelines || []).length,
      glowPipelines: (s.glowPipelines || []).length,
    };
  });
  expect(off.anyActive, 'no FX pipeline stays active').toBe(false);
  expect(off.glowActive, 'the glows stay — BLOOM is still on').toBe(true);
  expect(off.built, 'the stack survives the toggle').toBe(true);
  expect(off.registered, 'nothing is disposed — restoreContext stays safe')
    .toBe(off.pipelines + off.glowPipelines);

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
      // §41: the dusk layer rides the same build gate
      duskBuilt: !!s.duskBuilt,
      duskRTs: s.duskRTs ? s.duskRTs.filter(Boolean).length : 0,
      // §42/§44: the town layer still builds, and its glows follow BLOOM
      // (on by default) rather than FX
      townBuilt: (s.townImages || []).length > 0,
      townGlowsStay: (s.bloomGlows || []).length > 0 &&
        s.bloomGlows.every((o) => o.visible),
    };
  });
  expect(state.enabled, '?fx=off wins over the default').toBe(false);
  expect(state.built, 'no pipeline is ever built').toBe(false);
  expect(state.registered, 'zero post-FX instances, zero render-target VRAM').toBe(0);
  expect(state.duskBuilt, 'no dusk veil is ever built').toBe(false);
  expect(state.duskRTs, 'zero veil render targets').toBe(0);
  expect(state.townBuilt, 'the static town art still builds').toBe(true);
  expect(state.townGlowsStay, '...and the glows stay — they follow BLOOM').toBe(true);
  expect(errors, 'no page errors').toEqual([]);
});

test('§41: the dusk veil renders per seat and lights punch holes', async ({ page }) => {
  const errors = [];
  wireErrors(page, errors, 'dusk-pixels');
  await joinGame(page, 'DuskNoir');
  // the veil fills from update(); the page has been rendering since boot, so
  // by the time we joined at least one fill has landed — poll anyway rather
  // than trust a fixed wait under software GL
  await page.waitForFunction(
    () => {
      const s = window.dustValley.scene.scenes[0];
      return !!(s.duskBuilt && s.duskRTs && s.duskRTs[0] && s.duskRTs[0].visible);
    },
    null, { timeout: 15000 },
  );

  // the camera eases onto the grid after the join and the veil is rewritten
  // from the live worldView every frame — poll until the two have converged
  // before reading the geometry, so a slow software-GL frame mid-ease can't
  // read a stale rt position (the assertion below demands the converged
  // geometry anyway; this just waits for it to exist)
  await page.waitForFunction(() => {
    const s = window.dustValley.scene.scenes[0];
    const rt = s.duskRTs[0];
    const v = s.cameras.main.worldView;
    return Math.abs(rt.x - (v.x - DUSK_MARGIN)) < 6 &&
      Math.abs(rt.y - (v.y - DUSK_MARGIN)) < 6;
  }, null, { timeout: 15000 });

  // Sample the veil directly (snapshotPixel reads the RT, not the canvas):
  // four viewport corners for the shade, one point 50 px along the player's
  // heading for the beam hole. The car sits still at the grid, so the RT
  // geometry is stable by the time we sample.
  const veil = await page.evaluate(() => new Promise((resolve) => {
    const s = window.dustValley.scene.scenes[0];
    const rt = s.duskRTs[0];
    const m = DUSK_MARGIN;
    const view = s.cameras.main.worldView;
    const p = s.locals[0].player;
    const fx = Math.sin(p.heading), fy = -Math.cos(p.heading);
    const corners = [
      [m + 3, m + 3], [m + view.width - 3, m + 3],
      [m + 3, m + view.height - 3], [m + view.width - 3, m + view.height - 3],
    ];
    const beam = [p.container.x - rt.x + fx * 50, p.container.y - rt.y + fy * 50];
    const out = { corners: [], beam: null, rt: { x: rt.x, y: rt.y },
      view: { x: view.x, y: view.y }, depth: rt.depth, margin: DUSK_MARGIN };
    const read = (x, y) => new Promise((res) =>
      rt.snapshotPixel(Math.round(x), Math.round(y), (c) => res(c)));
    (async () => {
      for (const [cx, cy] of corners) {
        const c = await read(cx, cy);
        out.corners.push({ a: c.alpha, r: c.red, b: c.blue });
      }
      const bc = await read(beam[0], beam[1]);
      out.beam = { a: bc.alpha };
      resolve(out);
    })();
  }));

  // geometry: the veil tracks the camera's worldView with the margin slack
  expect(Math.abs(veil.rt.x - (veil.view.x - veil.margin)),
    'the veil tracks the camera view x').toBeLessThan(8);
  expect(Math.abs(veil.rt.y - (veil.view.y - veil.margin)),
    'the veil tracks the camera view y').toBeLessThan(8);
  expect(veil.depth, 'the veil sits between smoke and crash flash').toBe(11.5);

  // the shade: at least three corners carry the cool veil (~0.42 alpha ≈ 107)
  const intact = veil.corners.filter((c) => c.a >= 90);
  expect(intact.length, 'the corners carry the veil (traffic may graze one)')
    .toBeGreaterThanOrEqual(3);
  expect(intact.some((c) => c.b > c.r), 'the shade is cool blue, not warm')
    .toBe(true);
  expect(veil.corners.every((c) => c.a <= 150), 'nothing brighter than the veil')
    .toBe(true);

  // the hole: the beam point reads meaningfully darker than the intact shade
  const maxCorner = Math.max(...veil.corners.map((c) => c.a));
  expect(veil.beam.a, 'the headlight punches a hole in the veil')
    .toBeLessThanOrEqual(maxCorner - 30);

  // §42: the static town lights ride the same erase pass — every entry sits
  // exactly at light − veil origin. Both values are rewritten together each
  // frame (same `left`/`top`), so the sum is exact even while the camera
  // eases toward a stopped car
  const town = await page.evaluate(() => {
    const s = window.dustValley.scene.scenes[0];
    const rt = s.duskRTs[0];
    return {
      pool: s.townBlobs && s.townBlobs[0] ? s.townBlobs[0].length : -1,
      lights: (s.townLights || []).length,
      placed: (s.townLights || []).map((L, i) => {
        const e = s.townBlobs[0][i];
        return Math.abs(e.x + rt.x - L.x) + Math.abs(e.y + rt.y - L.y);
      }),
    };
  });
  expect(town.pool, 'one erase entry per town light').toBe(town.lights);
  expect(Math.max(...town.placed), 'the town holes sit exactly at light − veil origin')
    .toBeLessThan(0.01);

  expect(errors, 'no page errors').toEqual([]);
});

test('§42: the neon signs flicker inside their bounded envelope', async ({ page }) => {
  const errors = [];
  wireErrors(page, errors, 'town-flicker');
  await joinGame(page, 'TownNoir');

  // capture a baseline, then poll until the clock has advanced enough to
  // prove motion (the dip schedule fires within the opening seconds, and
  // the dual-sine wobble moves every frame regardless) — software-GL frames
  // are slow, so poll for the end state instead of a fixed wait
  await page.waitForFunction(() => {
    const s = window.dustValley.scene.scenes[0];
    const w = window;
    if (!w.__fxA0) {
      w.__fxA0 = s.townSigns.map((x) => x.img.alpha);
      w.__fxT0 = s.townTime;
      return false;
    }
    const moved = s.townSigns.some((x, i) =>
      Math.abs(x.img.alpha - w.__fxA0[i]) > 1e-4);
    return s.townTime - w.__fxT0 > 0.4 && moved;
  }, null, { timeout: 20000 });

  const flicker = await page.evaluate(() => {
    const s = window.dustValley.scene.scenes[0];
    return {
      signs: s.townSigns.length,
      alphas: s.townSigns.map((x) => x.img.alpha),
      base: window.__fxA0,
      depth: s.townSigns[0].img.depth,
      blend: s.townSigns[0].img.blendMode,
      add: window.Phaser.BlendModes.ADD,
    };
  });
  expect(flicker.signs, 'the three neon signs are live').toBe(3);
  expect(flicker.alphas.every((a) => a >= 0.30 && a <= 1.0),
    'every sign stays inside the flicker envelope').toBe(true);
  expect(flicker.alphas.some((a, i) => Math.abs(a - flicker.base[i]) > 1e-4),
    'at least one sign moved off its baseline').toBe(true);
  expect(flicker.depth, 'the signs ride above the §41 veil').toBe(11.7);
  expect(flicker.blend, 'the signs are additive — no emitter post FX').toBe(flicker.add);

  expect(errors, 'no page errors').toEqual([]);
});

test('§42: the neon signs mount on their buildings, not float above them', async ({ page }) => {
  const errors = [];
  wireErrors(page, errors, 'sign-mount');
  await joinGame(page, 'SignMount');

  // the placement is pure geometry (no clock dependence), but the halo's
  // reach has to be measured off the BAKED sheet: the tube sits mid-canvas,
  // so "bottom edge on the roofline" leaves the light floating — the bake's
  // empty band under the halo is the gap the pings reported
  const placed = await page.evaluate(() => {
    const s = window.dustValley.scene.scenes[0];
    const out = [];
    // BUILDINGS is a top-level const of a classic script: global lexical
    // scope, not a window property — resolve it bare
    const bld = (typeof BUILDINGS !== 'undefined' ? BUILDINGS : []);
    for (const sg of s.townSigns) {
      const img = sg.img;
      const b = bld.find((bb) => Math.abs(bb.x - img.x) < 0.5);
      const src = img.texture.getSourceImage();
      const c = document.createElement('canvas');
      c.width = src.width;
      c.height = src.height;
      const ctx = c.getContext('2d');
      ctx.drawImage(src, 0, 0);
      const d = ctx.getImageData(0, 0, c.width, c.height).data;
      // bottom-most row the halo actually reaches (faintest edge, alpha > 8)
      let visBottom = -1;
      for (let y = c.height - 1; y >= 0 && visBottom < 0; y--) {
        for (let x = 0; x < c.width; x++) {
          if (d[(y * c.width + x) * 4 + 3] > 8) { visBottom = y; break; }
        }
      }
      const facade = img.originY === 0.5;
      const sheetH = c.height * img.scaleY;
      out.push({
        tex: img.texture.key,
        x: img.x,
        y: img.y,
        facade,
        bKey: b ? b.key : null,
        bx: b ? b.x : null,
        bY: b ? b.y : null,
        roofline: b ? b.y - b.h / 2 : null,
        bBottom: b ? b.y + b.h / 2 : null,
        sheetTop: img.y - sheetH * (facade ? 0.5 : 1),
        // world y of the halo's faint bottom edge, off the baked pixels
        haloBottom: img.y - (c.height - visBottom) * img.scaleY,
        visBottom,
      });
    }
    return out;
  });

  expect(placed.length, 'one sign per lit building').toBe(3);
  for (const p of placed) {
    expect(p.bKey, `${p.tex} matches a building`).not.toBeNull();
    expect(p.x, `${p.tex} centres on its building's x`)
      .toBeCloseTo(p.bx, 6);
    if (p.facade) {
      // GAS rides the wall between the roof and the pump icon: the sheet
      // never rises above the roofline and its light never spills past the
      // base — a facade sign, not one floating over the forecourt
      expect(p.y, 'the facade sign sits 6 px above the building centre')
        .toBeCloseTo(p.bY - 6, 6);
      expect(p.sheetTop, 'its sheet never rises above the roofline')
        .toBeGreaterThanOrEqual(p.roofline);
      expect(p.haloBottom, '...and its light never spills past the base')
        .toBeLessThanOrEqual(p.bBottom);
    } else {
      // roofline sheets are sunk by SIGN_SINK so the halo's faint edge
      // lands ON the roof band; bottom-edge-on-roofline floated the tube
      // 6 world px clear of the building (ping-1bf5d9/c91cc1)
      expect(p.y, `${p.tex} sinks SIGN_SINK onto its roofline`)
        .toBeCloseTo(p.roofline + 8, 6);
      expect(Math.abs(p.haloBottom - p.roofline),
        `${p.tex}'s halo reaches the roofline (the bake's empty band under it was the float)`)
        .toBeLessThanOrEqual(3);
    }
  }

  expect(errors, 'no page errors').toEqual([]);
});

test('§43: the day/night clock drives shade, veil and the town fade', async ({ page }) => {
  const errors = [];
  wireErrors(page, errors, 'day-night');
  await joinGame(page, 'DayNight');

  // the boot reference: the attract clock has crept past the dusk boot hour
  // while the join overlay played (the town lives during the title), so pin
  // the hour and assert dayShade() returns the §41 keyframe row exactly —
  // the reference look is a point on the cycle, not a replacement for it
  const boot = await page.evaluate(() => {
    const s = window.dustValley.scene.scenes[0];
    const drifted = s.dayTime;
    s.dayTime = DAY_START_HOUR;
    const shade = s.dayShade();
    return {
      drifted, start: DAY_START_HOUR,
      c: shade.c, a: shade.a, refC: DUSK_VEIL_COLOR, refA: DUSK_VEIL_ALPHA,
      night: s.dayNightness(), eps: DAY_VEIL_EPS,
    };
  });
  expect(boot.drifted, 'the attract clock only moves forward from the boot hour')
    .toBeGreaterThanOrEqual(boot.start);
  expect(boot.drifted, '...and the join round-trip is a blink of the 12-minute cycle')
    .toBeLessThan(boot.start + 3);
  expect(boot.c, 'the reference hour shades exactly the §41 colour').toBe(boot.refC);
  expect(boot.a, '...and alpha').toBe(boot.refA);
  expect(boot.night, '...so nightness starts at its ceiling')
    .toBeCloseTo(1, 3);

  // the clock is wired into the live loop: dayTime moves on its own
  await page.waitForFunction(() => {
    const s = window.dustValley.scene.scenes[0];
    if (window.__fxD0 === undefined) { window.__fxD0 = s.dayTime; return false; }
    return Math.abs(s.dayTime - window.__fxD0) > 1e-6;
  }, null, { timeout: 20000 });

  // ...and freezes while paused (update() early-returns before the clock)
  const frozen = await page.evaluate(() => new Promise((resolve) => {
    const s = window.dustValley.scene.scenes[0];
    const prev = s.state.mode;
    s.state.mode = 'paused';
    const t0 = s.dayTime;
    setTimeout(() => {
      const drift = s.dayTime - t0;
      s.state.mode = prev;
      resolve(drift);
    }, 400);
  }));
  expect(frozen, 'the clock freezes while paused').toBe(0);

  // keyframe interpolation at known hours (set + read synchronously in one
  // task so no frame interleaves, then restore the boot hour)
  const shades = await page.evaluate(() => {
    const s = window.dustValley.scene.scenes[0];
    const at = (h) => {
      s.dayTime = h;
      return { h, c: s.dayShade().c, a: s.dayShade().a, night: s.dayNightness() };
    };
    const out = [at(0), at(8), at(12), at(18.75), at(23.9)];
    s.dayTime = DAY_START_HOUR;
    return out;
  });
  const [mid0, morning, noon, duskKey, deep] = shades;
  expect(mid0.a, 'midnight is the darkest row').toBeCloseTo(0.55, 6);
  expect(morning.a, 'morning is a thin cool shade').toBeCloseTo(0.18, 6);
  expect(morning.night, 'morning is neither dark nor light').toBeCloseTo(0.25, 6);
  expect(noon.a, 'the noon rows clear the sky under DAY_VEIL_EPS')
    .toBeLessThan(boot.eps);
  expect(noon.night, '...so noon is full daylight').toBe(0);
  expect(duskKey.a, 'the dusk keyframe is the reference row again')
    .toBe(boot.refA);
  expect(duskKey.c, '...in the reference colour').toBe(boot.refC);
  expect(duskKey.night, '...nightness at its ceiling').toBeCloseTo(1, 3);
  expect(deep.night, 'deep night keeps the lamps burning').toBe(1);

  // the epsilon gate: at noon the veil hides instead of filling; restoring
  // the dusk hour brings it back (syncDuskVisibility runs every frame)
  await page.evaluate(() => { window.dustValley.scene.scenes[0].dayTime = 12; });
  await page.waitForFunction(() => {
    const s = window.dustValley.scene.scenes[0];
    return !!(s.duskRTs && s.duskRTs[0] && !s.duskRTs[0].visible);
  }, null, { timeout: 15000 });
  await page.evaluate(() => { window.dustValley.scene.scenes[0].dayTime = 19; });
  await page.waitForFunction(() => {
    const s = window.dustValley.scene.scenes[0];
    return !!(s.duskRTs && s.duskRTs[0] && s.duskRTs[0].visible);
  }, null, { timeout: 15000 });

  // the town fade: a direct seat pass at each hour (deterministic — the
  // hidden-veil frame skip means the live loop would not rewrite the holes
  // at noon). At noon every authored light reads 0; at the dusk hour the
  // glows/pools/spills return to their baked alphas and the erase entries
  // to their authored strengths.
  const fade = await page.evaluate(() => {
    const s = window.dustValley.scene.scenes[0];
    const rt = s.duskRTs[0];
    const entries = (s.townBlobs && s.townBlobs[0]) || [];
    const pass = (h) => {
      s.dayTime = h;
      s.updateTownLife(0.016);
      s.updateDuskSeat(rt, s.cameras.main, 0, s.dayShade());
      return {
        signs: s.townSigns.map((x) => x.img.alpha),
        fades: s.townFades.map((f) => f.img.alpha),
        holes: entries.slice(0, (s.townLights || []).length).map((e) => e.alpha),
      };
    };
    const noon = pass(12);
    const dusk = pass(DAY_START_HOUR);
    s.dayTime = DAY_START_HOUR;
    return {
      noon, dusk,
      bases: s.townFades.map((f) => f.a),
      lights: (s.townLights || []).map((L) => L.a),
    };
  });
  expect(fade.noon.signs.every((a) => a === 0), 'noon: the tubes are dark').toBe(true);
  expect(fade.noon.fades.every((a) => a === 0), 'noon: the glows and pools are dark').toBe(true);
  expect(fade.noon.holes.every((a) => a === 0), 'noon: the veil holes go with them').toBe(true);
  expect(fade.dusk.fades.every((a, i) => Math.abs(a - fade.bases[i]) < 1e-9),
    'dusk: every authored light returns to its baked alpha').toBe(true);
  expect(fade.dusk.holes.every((a, i) => Math.abs(a - fade.lights[i]) < 1e-9),
    'dusk: the erase entries return to authored strength').toBe(true);
  expect(fade.dusk.signs.every((a) => a >= 0.30 && a <= 1.0),
    'dusk: the signs stay inside the flicker envelope').toBe(true);

  expect(errors, 'no page errors').toEqual([]);
});

test('§44: BLOOM independently gates every glow, live and reversible', async ({ page }) => {
  const errors = [];
  wireErrors(page, errors, 'bloom');
  await joinGame(page, 'BloomNoir');

  // boots on: the standalone switch exists, its button reads ON and is
  // always visible, and the two static halo twins are attached. The neon /
  // lamp ADD glows and the §40 GlowFX pipelines ride the same gate.
  const boot = await page.evaluate(() => {
    const s = window.dustValley.scene.scenes[0];
    const btn = document.getElementById('pauseBloom');
    return {
      module: !!window.DVBLOOM,
      enabled: DVBLOOM.enabled(),
      label: btn ? btn.textContent : null,
      hidden: btn ? btn.classList.contains('hidden') : null,
      twins: (s.bloomTwins || []).length,
      flameWrapped: s.flames && typeof s.flames.emitParticleAt === 'function',
      // §47: each halo rides at its SOURCE emitter's depth (the blasts moved
      // 9 → 11 with the crash bursts; the pairing is the invariant, not 9)
      depthMatch: (s.bloomTwins || []).length === 2 &&
        s.bloomTwins[0].depth === s.flames.depth &&
        s.bloomTwins[1].depth === s.blastBurst.depth,
      glows: (s.bloomGlows || []).length,
      glowsVisible: (s.bloomGlows || []).length > 0 &&
        s.bloomGlows.every((o) => o.visible),
      glowPipelines: (s.glowPipelines || []).length,
      glowActive: (s.glowPipelines || []).length > 0 &&
        s.glowPipelines.every((p) => p.active),
    };
  });
  expect(boot.module && boot.enabled, 'DVBLOOM boots on by default').toBe(true);
  expect(boot.label, 'the button reads BLOOM: ON').toBe('BLOOM: ON');
  expect(boot.hidden, '...and is always visible, independent of FX').toBe(false);
  expect(boot.twins, 'flames + blastBurst each own a twin').toBe(2);
  expect(boot.flameWrapped, 'the stock flame emitter is wrapped').toBe(true);
  expect(boot.depthMatch, 'the halos ride at the flame depth').toBe(true);
  expect(boot.glows, 'the neon / lamp ADD glows are tracked').toBeGreaterThan(0);
  expect(boot.glowsVisible, '...and are lit').toBe(true);
  expect(boot.glowPipelines, 'GlowFX pipelines are tracked apart from FX')
    .toBeGreaterThan(0);
  expect(boot.glowActive, '...and follow bloom').toBe(true);

  // an emission fires the core particle AND its halo, one for one
  const emit = await page.evaluate(() => {
    const s = window.dustValley.scene.scenes[0];
    const before = s.bloomTwins.map((t) => t.getAliveParticleCount());
    const coreBefore = s.flames.getAliveParticleCount();
    s.flames.emitParticleAt(100, 100, 3);
    s.blastBurst.emitParticleAt(100, 100, 5);
    return {
      twinDelta: s.bloomTwins.map((t, i) => t.getAliveParticleCount() - before[i]),
      coreDelta: s.flames.getAliveParticleCount() - coreBefore,
    };
  });
  expect(emit.twinDelta, 'the flame halo mirrors its 3 and the blast its 5').toEqual([3, 5]);
  expect(emit.coreDelta, '...the core still flies').toBe(3);

  // the blast twin mirrors its own emission
  const blast = await page.evaluate(() => {
    const s = window.dustValley.scene.scenes[0];
    const before = s.blastBurst && s.bloomTwins[1].getAliveParticleCount();
    s.blastBurst.emitParticleAt(100, 100, 4);
    return {
      haloDelta: s.bloomTwins[1].getAliveParticleCount() - before,
      coreDelta: s.blastBurst.getAliveParticleCount(),
    };
  });
  expect(blast.haloDelta, 'the blast halo mirrors the burst').toBe(4);

  // the cached per-colour path: first flameFor(color) grows a twin too
  const cached = await page.evaluate(() => {
    const s = window.dustValley.scene.scenes[0];
    const twinsBefore = s.bloomTwins.length;
    const em = s.flameFor(0xff0000);
    const twinBefore = s.bloomTwins[s.bloomTwins.length - 1].getAliveParticleCount();
    em.emitParticleAt(100, 100, 2);
    return {
      grown: s.bloomTwins.length - twinsBefore,
      haloDelta: s.bloomTwins[s.bloomTwins.length - 1].getAliveParticleCount() - twinBefore,
      cached: s.flameCache.has(0xff0000),
    };
  });
  expect(cached.grown, 'the cached flame grows its own twin').toBe(1);
  expect(cached.haloDelta, '...and it mirrors the emission').toBe(2);
  expect(cached.cached).toBe(true);

  // the pause button flips the standalone switch: label, storage, dark
  // halos + glows, the core particles and FX untouched
  await page.evaluate(() => document.getElementById('pauseBloom').click());
  const off = await page.evaluate(() => {
    const s = window.dustValley.scene.scenes[0];
    let stored = null;
    try { stored = localStorage.getItem('dv_bloom'); } catch { /* private mode */ }
    const before = s.bloomTwins.map((t) => t.getAliveParticleCount());
    const coreBefore = s.flames.getAliveParticleCount();
    s.flames.emitParticleAt(100, 100, 3);
    return {
      enabled: DVBLOOM.enabled(),
      label: document.getElementById('pauseBloom').textContent,
      hidden: document.getElementById('pauseBloom').classList.contains('hidden'),
      stored,
      twinDelta: s.bloomTwins.map((t, i) => t.getAliveParticleCount() - before[i]),
      coreDelta: s.flames.getAliveParticleCount() - coreBefore,
      twins: s.bloomTwins.length,
      glowsHidden: (s.bloomGlows || []).length > 0 &&
        s.bloomGlows.every((o) => !o.visible),
      glowsOff: (s.glowPipelines || []).length > 0 &&
        s.glowPipelines.every((p) => !p.active),
      fxStillOn: DVFX.enabled(),
    };
  });
  expect(off.enabled, 'the switch is off').toBe(false);
  expect(off.label, 'the button reads BLOOM: OFF').toBe('BLOOM: OFF');
  expect(off.hidden, '...and stays visible').toBe(false);
  expect(off.stored, '...and the choice persists').toBe('off');
  expect(off.twinDelta, 'the halos go dark').toEqual([0, 0, 0]);
  expect(off.coreDelta, 'the core flames still fly').toBe(3);
  expect(off.twins, 'nothing is disposed — the twins stay registered').toBe(3);
  expect(off.glowsHidden, 'the neon / lamp ADD glows go dark').toBe(true);
  expect(off.glowsOff, 'the GlowFX pipelines flip inactive').toBe(true);
  expect(off.fxStillOn, 'FX is untouched by the bloom toggle').toBe(true);

  // toggling back resumes the halos and glows on the same instances
  await page.evaluate(() => document.getElementById('pauseBloom').click());
  const on = await page.evaluate(() => {
    const s = window.dustValley.scene.scenes[0];
    const before = s.bloomTwins[0].getAliveParticleCount();
    s.flames.emitParticleAt(100, 100, 2);
    return {
      enabled: DVBLOOM.enabled(),
      label: document.getElementById('pauseBloom').textContent,
      haloDelta: s.bloomTwins[0].getAliveParticleCount() - before,
      twins: s.bloomTwins.length,
      glowsVisible: (s.bloomGlows || []).every((o) => o.visible),
      glowsOn: (s.glowPipelines || []).every((p) => p.active),
    };
  });
  expect(on.enabled && on.label === 'BLOOM: ON', 'the switch comes back on').toBe(true);
  expect(on.haloDelta, 'the halos resume on the same instances').toBe(2);
  expect(on.twins, '...and the count never grew or shrank').toBe(3);
  expect(on.glowsVisible && on.glowsOn, 'the glows return with no rebuild').toBe(true);

  expect(errors, 'no page errors').toEqual([]);
});

test('§44: ?bloom=off boots every glow dark', async ({ page }) => {
  const errors = [];
  wireErrors(page, errors, 'bloom-url');
  // no join needed: create() wires the switch, the twins, the glow list and
  // the button
  await page.goto(dedicated.base + '/?bloom=off');
  await page.waitForFunction(
    () => window.dustValley && window.dustValley.scene && window.dustValley.scene.scenes.length > 0,
    null, { timeout: 30000 },
  );
  const state = await page.evaluate(() => {
    const s = window.dustValley.scene.scenes[0];
    const before = s.bloomTwins.map((t) => t.getAliveParticleCount());
    const coreBefore = s.flames.getAliveParticleCount();
    s.flames.emitParticleAt(100, 100, 3);
    return {
      enabled: DVBLOOM.enabled(),
      fxOn: DVFX.enabled(),
      label: document.getElementById('pauseBloom').textContent,
      hidden: document.getElementById('pauseBloom').classList.contains('hidden'),
      twins: s.bloomTwins.length,
      twinDelta: s.bloomTwins.map((t, i) => t.getAliveParticleCount() - before[i]),
      coreDelta: s.flames.getAliveParticleCount() - coreBefore,
      glowsHidden: (s.bloomGlows || []).length > 0 &&
        s.bloomGlows.every((o) => !o.visible),
      glowsOff: (s.glowPipelines || []).length > 0 &&
        s.glowPipelines.every((p) => !p.active),
    };
  });
  expect(state.enabled, '?bloom=off wins over the default').toBe(false);
  expect(state.fxOn, 'FX is untouched — it is not a master switch').toBe(true);
  expect(state.label, 'the button still reads its state').toBe('BLOOM: OFF');
  expect(state.hidden, '...and stays visible regardless of FX').toBe(false);
  expect(state.twins, 'the twins still build — they are just gated').toBe(2);
  expect(state.twinDelta, 'the halos never fire').toEqual([0, 0]);
  expect(state.coreDelta, 'the core flames are unaffected').toBe(3);
  expect(state.glowsHidden, 'the neon / lamp ADD glows boot dark').toBe(true);
  expect(state.glowsOff, 'the GlowFX pipelines boot inactive').toBe(true);
  expect(errors, 'no page errors').toEqual([]);
});

test('§44: FX and BLOOM are independent switches', async ({ page }) => {
  const errors = [];
  wireErrors(page, errors, 'bloom-independent');
  await joinGame(page, 'BloomGate');

  // FX off: the BLOOM button stays visible and ON, the halos still fire,
  // the glows stay lit and the core keeps flying — FX no longer gates bloom
  const gated = await page.evaluate(() => {
    document.getElementById('pauseFx').click();
    const s = window.dustValley.scene.scenes[0];
    const btn = document.getElementById('pauseBloom');
    const before = s.bloomTwins.map((t) => t.getAliveParticleCount());
    const coreBefore = s.flames.getAliveParticleCount();
    s.flames.emitParticleAt(100, 100, 3);
    return {
      fxOn: DVFX.enabled(),
      bloomOn: DVBLOOM.enabled(),
      hidden: btn.classList.contains('hidden'),
      label: btn.textContent,
      twinDelta: s.bloomTwins.map((t, i) => t.getAliveParticleCount() - before[i]),
      coreDelta: s.flames.getAliveParticleCount() - coreBefore,
      glowsVisible: (s.bloomGlows || []).length > 0 &&
        s.bloomGlows.every((o) => o.visible),
      glowsOn: (s.glowPipelines || []).length > 0 &&
        s.glowPipelines.every((p) => p.active),
    };
  });
  expect(gated.fxOn, 'FX is off').toBe(false);
  expect(gated.bloomOn, 'BLOOM keeps its own state').toBe(true);
  expect(gated.hidden, 'the BLOOM button does not hide with FX').toBe(false);
  expect(gated.label, '...and still reads BLOOM: ON').toBe('BLOOM: ON');
  expect(gated.twinDelta, 'the halos still fire').toEqual([3, 0]);
  expect(gated.coreDelta, 'the core flames still fly').toBe(3);
  expect(gated.glowsVisible, 'the neon / lamp glows stay lit').toBe(true);
  expect(gated.glowsOn, 'the GlowFX pipelines stay active').toBe(true);

  // BLOOM off while FX stays off: all glows go dark, FX state untouched
  await page.evaluate(() => document.getElementById('pauseBloom').click());
  const bloomOff = await page.evaluate(() => {
    const s = window.dustValley.scene.scenes[0];
    return {
      fxOn: DVFX.enabled(),
      bloomOn: DVBLOOM.enabled(),
      glowsHidden: (s.bloomGlows || []).length > 0 &&
        s.bloomGlows.every((o) => !o.visible),
      glowsOff: (s.glowPipelines || []).length > 0 &&
        s.glowPipelines.every((p) => !p.active),
    };
  });
  expect(bloomOff.bloomOn, 'BLOOM turns off').toBe(false);
  expect(bloomOff.fxOn, 'BLOOM did not switch FX on').toBe(false);
  expect(bloomOff.glowsHidden, 'the ADD glows go dark').toBe(true);
  expect(bloomOff.glowsOff, 'the GlowFX pipelines flip inactive').toBe(true);

  // FX back on: the grade returns but bloom stays off — no rebuild either way
  const resumed = await page.evaluate(() => {
    document.getElementById('pauseFx').click();
    const s = window.dustValley.scene.scenes[0];
    const btn = document.getElementById('pauseBloom');
    return {
      fxOn: DVFX.enabled(),
      bloomOn: DVBLOOM.enabled(),
      label: btn.textContent,
      glowsHidden: (s.bloomGlows || []).every((o) => !o.visible),
      gradeActive: (s.postFxPipelines || []).length > 0 &&
        s.postFxPipelines.every((p) => p.active),
    };
  });
  expect(resumed.fxOn, 'FX returns').toBe(true);
  expect(resumed.bloomOn, 'BLOOM was never touched').toBe(false);
  expect(resumed.label, 'the button still reads its own state').toBe('BLOOM: OFF');
  expect(resumed.glowsHidden, '...and the glows stay dark').toBe(true);
  expect(resumed.gradeActive, 'the grade / vignette return with FX').toBe(true);

  expect(errors, 'no page errors').toEqual([]);
});

// §45 realistic-dirt invariants (both renderers — the art is renderer-
// agnostic baked canvas work, zero post-FX):
//  24. The sand tile bakes multi-octave detail from SAND_PALETTE: a brown
//      family base with the shared palette colour dominant, grain/ripples/
//      speckle/pebble detail on top of the old flat fill.
//  25. The patch layer scatters 84 seeded soft blobs at depth -29.5 (above
//      the sand tileSprite at -30, below the roads) — static images,
//      reproducible from mulberry32(450046) in buildWorld's call order,
//      untouched by the DVFX switch.
//  26. One palette: SAND_PALETTE stays internally consistent (string/integer
//      pairs), the patch tints all sit in the same brown family, and the
//      three blob textures are baked.
test('§45: the sand tile bakes real-dirt detail from the shared palette', async ({ page }) => {
  const errors = [];
  wireErrors(page, errors, 'sandtile');
  await joinGame(page, 'SandNoir');

  const tile = await page.evaluate(() => {
    const tex = window.dustValley.textures.get('sand');
    const src = tex.getSourceImage();
    const { data } = src.getContext('2d')
      .getImageData(0, 0, src.width, src.height);
    const counts = new Map();
    let notBrown = false;
    for (let i = 0; i < data.length; i += 4) {
      if (data[i + 3] < 255) continue;
      const key = `${data[i]},${data[i + 1]},${data[i + 2]}`;
      counts.set(key, (counts.get(key) || 0) + 1);
      if (data[i + 2] > data[i]) notBrown = true; // b > r: not a dirt tone
    }
    const top = [...counts.entries()].sort((a, b) => b[1] - a[1]);
    return {
      distinct: counts.size,
      topColor: top[0][0],
      topShare: top[0][1] / (src.width * src.height),
      secondShare: top[1][1] / (src.width * src.height),
      notBrown,
      want: SAND_PALETTE.base,
    };
  });

  // the bake reads the shared constant — its colour dominates the tile...
  expect(tile.topColor, 'the SAND_PALETTE base dominates the tile')
    .toBe(tile.want.slice(1).match(/../g).map((x) => parseInt(x, 16)).join(','));
  // the ripple strokes concentrate into one blend colour each (~1/4 of the
  // tile), so base wins by ~2x rather than by an order of magnitude
  expect(tile.topShare / tile.secondShare, '...and beats every blend colour')
    .toBeGreaterThan(1.5);
  // ...over multi-octave detail, not the old flat 5-colour fill
  expect(tile.distinct, 'grain, ripples, mottle, speckle and pebbles all show')
    .toBeGreaterThan(10);
  expect(tile.notBrown, 'every texel stays in the brown family').toBe(false);

  expect(errors, 'no page errors').toEqual([]);
});

test('§45: the patch layer scatters seeded blobs above the sand, under the roads', async ({ page }) => {
  const errors = [];
  wireErrors(page, errors, 'patches');
  await joinGame(page, 'PatchNoir');

  const layer = await page.evaluate(() => {
    const s = window.dustValley.scene.scenes[0];
    const patches = s.sandPatches || [];
    // recompute the buildWorld scatter in its exact call order
    const rnd = mulberry32(450046);
    const TINTS = [0xa5825a, 0x8a6f4e, 0xc2a071, 0x96754e, 0xb8946a];
    const expected = [];
    for (let i = 0; i < 84; i++) {
      expected.push({
        x: rnd() * WORLD.width,
        y: rnd() * WORLD.height,
        v: Math.floor(rnd() * 3),
        scale: (0.8 + rnd() * 1.2) / TEX_SCALE,
        rot: rnd() * Math.PI * 2,
        alpha: 0.06 + rnd() * 0.04,
        tint: TINTS[Math.floor(rnd() * TINTS.length)],
      });
    }
    const actual = patches.map((p) => ({
      x: p.x,
      y: p.y,
      v: parseInt(p.texture.key.replace('sandPatch', ''), 10),
      scale: p.scaleX,
      rot: p.rotation,
      alpha: p.alpha,
      tint: p.tint, // a plain number in Phaser 3.90
    }));
    // Phaser normalizes rotation into [-pi, pi]; wrap both sides the same
    const wrapRot = (r) =>
      ((r + Math.PI) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI) - Math.PI;
    return {
      count: patches.length,
      allImages: patches.every((p) => p.type === 'Image'),
      allVisible: patches.every((p) => p.visible),
      allDepth: patches.every((p) => p.depth === -29.5),
      sandBelow: s.children.list.some((c) =>
        c.type === 'TileSprite' && c.depth === -30),
      blobsBaked: ['sandPatch0', 'sandPatch1', 'sandPatch2']
        .every((k) => window.dustValley.textures.exists(k)),
      match: actual.length === expected.length && actual.every((a, i) => {
        const e = expected[i];
        return Math.abs(a.x - e.x) < 0.001 && Math.abs(a.y - e.y) < 0.001 &&
          a.v === e.v && Math.abs(a.scale - e.scale) < 1e-9 &&
          Math.abs(wrapRot(a.rot) - wrapRot(e.rot)) < 1e-6 &&
          Math.abs(a.alpha - e.alpha) < 1e-9 && a.tint === e.tint;
      }),
    };
  });
  expect(layer.count, '84 patches scattered').toBe(84);
  expect(layer.allImages, 'all static images').toBe(true);
  expect(layer.allVisible, 'the DVFX switch never hides the ground').toBe(true);
  expect(layer.allDepth, 'all riding at -29.5').toBe(true);
  expect(layer.sandBelow, '...above the real sand tileSprite').toBe(true);
  expect(layer.blobsBaked, 'the three blob textures are baked').toBe(true);
  expect(layer.match, 'the placement is seeded and reproducible').toBe(true);

  expect(errors, 'no page errors').toEqual([]);
});

test('§45: one palette — strings, integers and tints agree everywhere', async ({ page }) => {
  await joinGame(page, 'PaletteNoir');

  const pal = await page.evaluate(() => {
    const s = window.dustValley.scene.scenes[0];
    const patches = s.sandPatches || [];
    return {
      hexMatches: SAND_PALETTE.baseHex ===
        parseInt(SAND_PALETTE.base.slice(1), 16),
      specksParallel: SAND_PALETTE.specks.length === SAND_PALETTE.speckHexes.length,
      specksMatch: SAND_PALETTE.specks.every((c, i) =>
        SAND_PALETTE.speckHexes[i] === parseInt(c.slice(1), 16)),
      tintsBrown: (patches || []).every((p) => {
        const n = p.tint;
        const r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255;
        return r > g && g > b; // every patch tint sits in the dirt family
      }),
    };
  });
  expect(pal.hexMatches, 'baseHex is the base string as an integer').toBe(true);
  expect(pal.specksParallel, 'the speck arrays stay parallel').toBe(true);
  expect(pal.specksMatch, 'every speck hex matches its string').toBe(true);
  expect(pal.tintsBrown, 'the scatter tints all read the same family')
    .toBe(true);
});

test('§39/§42 addendum: corner skids sweep outward, GAS rides the wall', async ({ page }) => {
  const errors = [];
  wireErrors(page, errors, 'skid-sign');
  await joinGame(page, 'SkidSign');
  const state = await page.evaluate(() => {
    const s = window.dustValley.scene.scenes[0];
    const TCX = 1650, TCY = 1050;
    const corners = [[350, 400], [2950, 400], [350, 1800], [2950, 1800]];
    const skids = (s.roadWearMarks || []).filter((m) => m.kind === 'skid');
    const diff = (a, b) => Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b)));
    const b = BUILDINGS.find((x) => x.key === 'gas_station');
    const gas = s.townSigns.find((x) => x.img.texture.key === 'neon_gas').img;
    return {
      count: skids.length,
      outward: skids.every((m) => corners.some(([x, y]) =>
        m.x === x && m.y === y &&
        diff(m.mid, Math.atan2(y - TCY, x - TCX)) < 1e-9)),
      gas: {
        y: gas.y, originY: gas.originY,
        top: gas.y - gas.displayHeight * gas.originY,
        bottom: gas.y + gas.displayHeight * (1 - gas.originY),
        roof: b.y - b.h / 2, base: b.y + b.h / 2,
      },
    };
  });
  expect(state.count, 'one skid manifest entry per corner').toBe(4);
  expect(state.outward, 'every arc sweeps away from the town centre').toBe(true);
  // the GAS tube sits on the wall, not floating over the pump / roofline
  expect(state.gas.y, 'the sign hangs below the roofline').toBeGreaterThan(state.gas.roof);
  expect(state.gas.top, 'its top stays on the facade').toBeGreaterThan(state.gas.roof);
  expect(state.gas.bottom, 'its bottom stays on the facade').toBeLessThan(state.gas.base);
  expect(state.gas.originY, 'it is centred on the wall, not roof-hung').toBe(0.5);
  expect(errors, 'no page errors').toEqual([]);
});

test('§47: fast streaks hug the car\'s flanks and never spin with its heading', async ({ page }) => {
  const errors = [];
  wireErrors(page, errors, 'speed-streaks');
  await joinGame(page, 'StreakNoir');
  const streaks = await page.evaluate(() => {
    const s = window.dustValley.scene.scenes[0];
    const local = s.locals[0];
    const p = local.player;
    const drive = () => { p.speed = 9999; p.flying = false; };
    drive();
    s.speedStreaks[0].length = 0;
    s.updateAmbient(0.016);
    const first = s.speedStreaks[0].map((t) => ({ ...t }));
    const rear0 = { x: -Math.sin(p.heading), y: Math.cos(p.heading) };
    // a hard turn: the streaks follow the car's position, but their
    // direction was frozen at emission and must not rotate with the heading
    p.heading += Math.PI / 2;
    drive();
    s.updateAmbient(0.016);
    const turned = s.speedStreaks[0].map((t) => ({ ...t }));
    // re-anchor check: each slash still sits off the car's flank — its
    // anchor's component along the car's right basis is the frozen offset
    const rx = Math.cos(p.heading), ry = Math.sin(p.heading);
    const lateral = s.speedStreaks[0].map((t) => {
      const dx = t.ax - p.container.x, dy = t.ay - p.container.y;
      return { side: t.side, lateral: dx * rx + dy * ry };
    });
    // once the pair fades, fresh streaks emit along the NEW heading
    drive();
    s.updateAmbient(0.4);
    // the fresh pair emitted after the draw loop — one more tick lays them
    // down so their drawn endpoints exist
    s.updateAmbient(0.016);
    const fresh = s.speedStreaks[0].map((t) => ({ ...t }));
    const rear1 = { x: -Math.sin(p.heading), y: Math.cos(p.heading) };
    const hw = carHalf(local.roster[local.current].key).hw;
    return {
      layers: s.speedLines.length, depth: s.speedLines[0].depth,
      first, turned, lateral, fresh, rear0, rear1, hw,
    };
  });
  expect(streaks.layers, 'one graphics layer per seat').toBe(2);
  expect(streaks.depth, 'the slashes render above the cars (depth 10.5)')
    .toBeCloseTo(10.5, 6);
  expect(streaks.first, 'exactly two streaks — no centre slash').toHaveLength(2);
  expect(streaks.first.map((t) => t.side).sort(), 'one on each side').toEqual([-1, 1]);
  for (const t of streaks.first) {
    expect(Math.abs(t.off), 'each slash hugs the car\'s own half-width')
      .toBeCloseTo(streaks.hw + 3, 6);
    expect(t.dirX, 'emitted along the rear basis...').toBeCloseTo(streaks.rear0.x, 6);
    expect(t.dirY, '...and the rear basis').toBeCloseTo(streaks.rear0.y, 6);
  }
  expect(streaks.turned, 'turning does not add a third streak').toHaveLength(2);
  for (let i = 0; i < 2; i++) {
    expect(streaks.turned[i].side, 'the same pair survives the turn')
      .toBe(streaks.first[i].side);
    expect(streaks.turned[i].dirX, 'the slash direction never rotates with the heading')
      .toBe(streaks.first[i].dirX);
    expect(streaks.turned[i].dirY, '...in world y either').toBe(streaks.first[i].dirY);
    // the drawn slash keeps its emission-time direction even though the
    // car now points a quarter turn away
    const dx = streaks.turned[i].ex - streaks.turned[i].ax;
    const dy = streaks.turned[i].ey - streaks.turned[i].ay;
    expect(Math.abs(dx * streaks.first[i].dirY - dy * streaks.first[i].dirX),
      'the drawn slash keeps its frozen direction').toBeLessThan(1e-6);
    expect(streaks.lateral[i].lateral, 'and it still hugs the car\'s flank')
      .toBeCloseTo(streaks.lateral[i].side * (streaks.hw + 3), 6);
  }
  expect(streaks.fresh, 'the replacement pair is still two').toHaveLength(2);
  expect(streaks.fresh.map((t) => t.side).sort(), 'still one per side').toEqual([-1, 1]);
  for (const t of streaks.fresh) {
    const dx = t.ex - t.ax, dy = t.ey - t.ay;
    expect(Math.abs(dx * streaks.rear1.y - dy * streaks.rear1.x),
      'each new streak trails along the car rear').toBeLessThan(1e-6);
    expect(dx * streaks.rear1.x + dy * streaks.rear1.y,
      '...pointing behind the car').toBeGreaterThan(0);
  }
  expect(errors, 'no page errors').toEqual([]);
});

test('§47: crash effects render over the cars and scale with car width', async ({ page }) => {
  const errors = [];
  wireErrors(page, errors, 'crash-fx');
  await joinGame(page, 'CrashFxNoir');
  const fx = await page.evaluate(() => {
    const s = window.dustValley.scene.scenes[0];
    const local = s.locals[0];
    const player = local.player;
    const snap = (em) => ({
      start: em.ops.scaleX.start, end: em.ops.scaleX.end,
      twin: em.haloTwin
        ? { start: em.haloTwin.ops.scaleX.start, end: em.haloTwin.ops.scaleX.end }
        : null,
    });
    const before = { crash: snap(s.crashBurst), blast: snap(s.blastBurst) };
    const undoCrash = scaleParticleBurst(s.crashBurst, 0.5);
    const undoBlast = scaleParticleBurst(s.blastBurst, 0.5);
    const mid = { crash: snap(s.crashBurst), blast: snap(s.blastBurst) };
    undoCrash();
    undoBlast();
    const after = { crash: snap(s.crashBurst), blast: snap(s.blastBurst) };

    // end to end: a crash in a half-width car emits half-size particles
    const entry = local.roster[local.current];
    local.roster[local.current] = { ...entry, key: 'car_blaze' };
    player.crashCooldown = 0;
    player.flying = false;
    s.crashBurst.alive.length = 0;
    crash(s, local, player, 200, player.container.x, player.container.y);
    local.roster[local.current] = entry;
    const emitted = s.crashBurst.alive.map((p) => p.data.scaleX.min);
    return {
      crashDepth: s.crashBurst.depth, blastDepth: s.blastBurst.depth,
      before, mid, after,
      emittedCount: emitted.length,
      emittedMin: emitted.length ? Math.min(...emitted) : null,
      emittedMax: emitted.length ? Math.max(...emitted) : null,
      baseStart: before.crash.start,
    };
  });
  // the bursts sit above the car bodies (depth 10) instead of under them
  expect(fx.crashDepth, 'the crash burst renders over the cars').toBe(11);
  expect(fx.blastDepth, 'the blast burst renders over the cars too').toBe(11);
  // the width-scaling helper scales the eased scale op and restores it
  expect(fx.mid.crash.start, 'the burst op scales down')
    .toBeCloseTo(fx.before.crash.start * 0.5, 9);
  expect(fx.mid.crash.end, '...end too')
    .toBeCloseTo(fx.before.crash.end * 0.5, 9);
  expect(fx.mid.blast.twin, 'the halo twin scales alongside the blast')
    .not.toBeNull();
  expect(fx.mid.blast.twin.start, '...its own op included')
    .toBeCloseTo(fx.before.blast.twin.start * 0.5, 9);
  expect(fx.after, 'undo restores both emitters exactly').toEqual(fx.before);
  // a half-width car's crash emits half-size particles, single-counted
  expect(fx.emittedCount, 'the crash fired its damage burst').toBe(10);
  expect(fx.emittedMin, 'every emitted particle carries the half-width size')
    .toBeCloseTo(fx.baseStart * 0.5, 9);
  expect(fx.emittedMax, '...and none escaped the scaling')
    .toBeCloseTo(fx.baseStart * 0.5, 9);
  expect(errors, 'no page errors').toEqual([]);
});

test('§48: the minimap reads the world silhouette — rounded corners, ramp stubs, plaza circle', async ({ page }) => {
  // the panel is read pixel-for-pixel: Canvas2D keeps the frame readable
  await page.addInitScript(() => { window.FORCE_CANVAS = true; });
  const errors = [];
  wireErrors(page, errors, 'minimap');
  await joinGame(page, 'MapSilhouette');

  // let a frame land under the Canvas2D renderer before reading pixels
  await page.evaluate(() => new Promise((res) =>
    requestAnimationFrame(() => requestAnimationFrame(res))));

  const probe = await page.evaluate(async () => {
    const scene = window.dustValley.scene.scenes[0];
    const cv = document.querySelector('#game canvas');
    const ctx = cv.getContext('2d');
    // the HUD lives in a 640x400 layout space the camera renders at TEX_SCALE
    // x onto the canvas (js/hud.js): device px = layout px * UI. UI is derived
    // from the backing store so the mapping can't drift with the canvas size.
    const UI = cv.width / (GAME_WIDTH / TEX_SCALE);
    const P = (wx, wy) => [
      Math.round((MINIMAP.x + (wx / WORLD.width) * MINIMAP.w) * UI),
      Math.round((MINIMAP.y + (wy / WORLD.height) * MINIMAP.h) * UI),
    ];
    const at = (p) => {
      const d = ctx.getImageData(p[0], p[1], 1, 1).data;
      return [d[0], d[1], d[2]];
    };
    const u = Math.cos(RAMPS[0].angle), v = Math.sin(RAMPS[0].angle);
    const spots = {
      // 5 world px inside the TL outer corner: sand once the world's fillet
      // cuts it, asphalt while the ring is four square rect overlaps
      corner: { x: 305, y: 355 },
      mid: { x: 350, y: 1100 }, // centre of the left straight
      ramp: { x: RAMPS[0].x, y: RAMPS[0].y },
      // 30 world px past the lip (t1 = RAMPS_HALF_L), on the pad's own axis
      lip: { x: RAMPS[0].x + u * (RAMPS_HALF_L + 30),
           y: RAMPS[0].y + v * (RAMPS_HALF_L + 30) },
      // plaza band: 130 world px out on the east/west axes — past the square
      // band's 110 px edge, inside the PLAZA_R 150 px circle — and 170 px out.
      // (North/south cardinal axes are no good: the fountain spurs run down
      // them, so pavement there proves nothing.)
      plazaEast: { x: FOUNTAIN.x + 130, y: FOUNTAIN.y },
      plazaWest: { x: FOUNTAIN.x - 130, y: FOUNTAIN.y },
      plazaFarEast: { x: FOUNTAIN.x + 170, y: FOUNTAIN.y },
      plazaFarWest: { x: FOUNTAIN.x - 170, y: FOUNTAIN.y },
    };
    // car dots (AI traffic, remote players) and race gate lines paint over the
    // panel each frame: retry until none sits within 15 world px of a probe,
    // so a reading can never be a marker's colour
    const clear = () => {
      const pts = Object.values(spots);
      const dots = [];
      if (scene.traffic) for (const c of scene.traffic) dots.push(c.container);
      if (scene.remotes) {
        if (scene.remotes.aiCount) for (const d of scene.remotes.aiDots()) dots.push(d);
        for (const d of scene.remotes.playerDots()) dots.push(d);
      }
      if (pts.some((s) => dots.some((d) => Math.hypot(d.x - s.x, d.y - s.y) < 15))) {
        return false;
      }
      const race = scene.modeInfo && scene.modeInfo.kind === 'race' &&
        scene.modeInfo.phase !== 'stage';
      if (race) {
        for (const ln of GATE_LINES) {
          if (!ln) continue;
          const dx = ln.x2 - ln.x1, dy = ln.y2 - ln.y1;
          for (const s of pts) {
            // point-to-segment distance in world px
            const t = Math.max(0, Math.min(1,
              ((s.x - ln.x1) * dx + (s.y - ln.y1) * dy) / (dx * dx + dy * dy || 1)));
            if (Math.hypot(s.x - ln.x1 - dx * t, s.y - ln.y1 - dy * t) < 15) {
              return false;
            }
          }
        }
      }
      return true;
    };
    for (let i = 0; i < 30 && !clear(); i++) {
      await new Promise((r) => requestAnimationFrame(r));
    }
    const out = { clear: clear() };
    for (const [k, s] of Object.entries(spots)) out[k] = at(P(s.x, s.y));
    return out;
  });

  const near = (c, want, tol) =>
    Math.abs(c[0] - want[0]) <= tol && Math.abs(c[1] - want[1]) <= tol &&
    Math.abs(c[2] - want[2]) <= tol;
  const SAND = [0x8a, 0x6a, 0x44];
  const ASPHALT = [0x55, 0x55, 0x5a];
  const PAVEMENT = [0x9a, 0x97, 0x8f];
  expect(probe.clear, 'no dot or gate line sits on a probe point').toBe(true);
  expect(near(probe.corner, SAND, 26),
    'the TL corner is cut by the fillet, not a square rect overlap').toBe(true);
  expect(near(probe.mid, ASPHALT, 14), 'the straights still read asphalt')
    .toBe(true);
  expect(near(probe.ramp, ASPHALT, 14),
    'the ramp stub reads asphalt diving out of the straight').toBe(true);
  expect(near(probe.lip, SAND, 26), 'past the lip the map reads sand')
    .toBe(true);
  expect(near(probe.plazaEast, PAVEMENT, 12),
    'the plaza reads as the world circle: pavement 130 px out, past the ' +
    'square band edge').toBe(true);
  expect(near(probe.plazaWest, PAVEMENT, 12),
    'the plaza circle reads on both sides of the fountain').toBe(true);
  expect(near(probe.plazaFarEast, SAND, 26),
    'past the plaza circle the map reads sand').toBe(true);
  expect(near(probe.plazaFarWest, SAND, 26),
    'past the plaza circle the map reads sand (west)').toBe(true);

  expect(errors, 'no page errors').toEqual([]);
});
