// js/main.js
// Dust Valley — main scene, world rendering, title/pause, game loop.

const GAME_WIDTH = 1280;
const GAME_HEIGHT = 800;
// Logical 640x400 screen space for scrollFactor-0 objects (HUD, title/pause
// overlays). Camera zoom 2 maps it onto the 1280x800 canvas exactly -- see
// RESOLUTION-PLAN.md. Everything in this space keeps its old coordinates;
// only rasterized sizes (fonts, textures) carry TEX_SCALE.
const VIEW_W = 640;
const VIEW_H = 400;

// §39 desert noir: the sun sits high upper-left, so every shadow and the
// wind rake down-and-right — the same read the flight shadow already carries
// in js/cars.js ("as if lit from the upper left"). SUN_RAKE is the world-space
// direction; each object scales it by its own height for shadow length.
const SUN_RAKE = { x: 0.34, y: 1 };
const SUN_WIND = (() => {
  const n = Math.hypot(SUN_RAKE.x, SUN_RAKE.y);
  return { x: SUN_RAKE.x / n, y: SUN_RAKE.y / n };
})();

// §40 post-FX stack (WebGL-only, DVFX-gated; syncPostFx below): a ColorMatrix
// grade + porthole vignette per seat camera, Glow only on transient emissive
// images. The grade value is settled in GRAPHICS-PLAN.md §40 and is also the
// single target luminance §41's dusk layer authors against: a gentle
// luminance-preserving desaturation with a touch of contrast.
const FX_GRADE_SATURATE = -0.18;
const FX_GRADE_CONTRAST = 0.06;

// Porthole vignette: VIGNETTE_FS starts black and only brightens inside
// `radius` (canvas UV distance from `position`), so the radius must cover the
// farthest visible corner — 0.707 for the full 1P canvas, 0.559 per 2P half
// (each half's centre is half a canvas-width away from its own corners). The
// strength stays low so corners read as shade, not a porthole.
const FX_VIGNETTE_RADIUS = { full: 0.707, half: 0.559 };
const FX_VIGNETTE_STRENGTH = 0.2;

// Glow is transient-image-only (danceGlow + the pooled crash flashes): each
// attached image costs a full-canvas RT + a fullscreen pass per visible frame,
// so always-on halos (cars) are unaffordable — §40 research. Explicit
// conservative quality/distance: Phaser's defaults (0.1/10) cost 70 texture
// fetches per pixel, these cost 24 (GLOW_FS fetch count = angles × distance).
const FX_GLOW_QUALITY = 0.05;
const FX_GLOW_DISTANCE = 8;

// §41 dusk lighting: one world-space RenderTexture per seat — a darkness
// veil filled fresh every frame from the camera's worldView, with light
// holes punched by a single batched erase() (the erase blit is
// dst *= 1 - src.a, so entry alpha alone controls hole strength). The veil
// is authored raw against §40's grade target; WebGL + DVFX gated like the
// rest of the FX stack (syncPostFx builds it, applyFx hides it).
const DUSK_VEIL_COLOR = 0x1e2740;   // cool twilight shade, raw (pre-grade)
const DUSK_VEIL_ALPHA = 0.42;
const DUSK_MARGIN = 80;             // world px of slack around worldView:
                                    // worldView updates in Camera.preRender
                                    // (after scene update), so the RT is
                                    // placed a frame stale — the margin
                                    // covers that motion even at the 0.25 s
                                    // dt-clamp worst case (~65 px + lerp)
const DUSK_DEPTH = 11.5;            // above smoke (11), below crash flash (12)
const DUSK_CONE_SCALE = 0.6;        // 256 px cone texture -> ~150 px reach
const DUSK_CONE_ALPHA = 0.85;       // erase strength at the beam core
const DUSK_LIGHT_CAP = 10;          // max cone entries per viewport — §41:
                                    // a busy room has 12+ light sources and
                                    // the fill rate dies otherwise
const DUSK_BLOB_POOL = 8;           // dance strobe + up to 6 crash flashes
const DUSK_RT_W = GAME_WIDTH / TEX_SCALE + DUSK_MARGIN * 2;    // 800
const DUSK_RT_H = GAME_HEIGHT / TEX_SCALE + DUSK_MARGIN * 2;  // 560

// §42 town life: neon roofline signs, road-shoulder streetlamps and doorway
// spills. Static additive art — no emitter post FX anywhere (§40's cost
// model rejects persistent full-canvas RTs); the neon halos are baked into
// the sign textures and authored saturated enough to survive §40's -0.18
// desaturation grade. Built for every renderer (ADD blends work on Canvas2D
// like the §39 statics); applyFx() hides the layer with the quality switch,
// and the lamps/spills punch veil holes through updateDuskSeat's town pool.
const TOWN_POOL_DEPTH = 2.9;    // lamp ground pool on sand: above the
                                // tumbleweeds (2.4/2.5), below buildings (3)
const TOWN_LAMP_DEPTH = 3.4;    // pole + head: above the buildings, cars
                                // (5/10) drive past in front of them
const TOWN_SPILL_DEPTH = 3.5;   // doorway spill: grazes the facade + ground
const TOWN_SIGN_DEPTH = 11.7;   // signs + lamp head glows: above the §41
                                // veil (11.5), below the crash flash (12)
const TOWN_SIGN_BASE = 0.94;    // steady-state tube alpha (max with wobble: 1)
const TOWN_SIGN_WOBBLE = 0.06;  // dual-sine flicker amplitude
const TOWN_LAMP_SPACING = 620;  // world px between lamps along a band
const TOWN_LAMP_CAP = 24;       // veil-budget cap for a pathological course

// Neon sign recipes: key is the BUILDINGS entry the sign rides (derived, so
// a published course that moves or drops a building moves its sign too);
// halo + core are canvas colors — the core reads as the hot tube, the halo
// as its glow. Authored pre-grade; the saturation survives §40's desaturate.
const TOWN_SIGN_DEFS = [
  { key: 'diner',       tex: 'neon_diner', text: 'DINER', halo: '#ff2d86', core: '#ffc4dd' },
  { key: 'motel',       tex: 'neon_motel', text: 'MOTEL', halo: '#ff7a2a', core: '#ffe3c2' },
  // the GAS tube rides the building wall, not the roofline over the pump
  { key: 'gas_station', tex: 'neon_gas',   text: 'GAS',   halo: '#2aff9a', core: '#d2ffe9', facade: true },
];

// Roofline-sign sink in world px: the baked sheet keeps the tube mid-canvas,
// so its halo ends 12 canvas px above the sheet's bottom edge (6 world px at
// 1/TEX_SCALE). Bottom-edge-on-roofline therefore floats the whole light
// clear of the building — ping-1bf5d9/c91cc1. +8 lands the halo's faint edge
// 2px onto the roof band with the tube core ~4px above the roofline: the
// sheet reads mounted. Facade signs don't sink (they're wall-mounted).
const SIGN_SINK = 8;

// Doorway spills: which face of each lit building the warm pool sits on.
// Diner/motel face the plaza axis; gas/burger face their service aprons.
const TOWN_SPILL_FACES = {
  diner: 'east', motel: 'west', gas_station: 'north', burger_dog: 'north',
};

// §43 day/night cycle: one ambient clock (hours, 0..24) advancing in real
// play time (frozen while paused — update() early-returns before it). It
// drives the veil's shade (colour + alpha) and the nightness that fades
// the neon signs, lamp glows, ground pools and doorway spills in and out.
// Cosmetic and per-client like the tumbleweeds: every tab runs its own
// clock. DAY_LENGTH_S puts a full 24 h through in 12 minutes of play —
// from the dusk boot hour night lands ~1 min in, dawn ~3 min, noon ~7 min.
// No sun/shadow rotation and no sand tint: the veil's shade carries the
// hue shift, and the lamp fade carries half the cycle on Canvas2D too.
const DAY_LENGTH_S = 720;
const DAY_START_HOUR = 18.75;  // dusk — the boot look IS the reference
const DAY_VEIL_EPS = 0.02;     // below this the veil is hidden, not filled

// Shade keyframes (hour -> raw pre-grade shade, §40's authoring target).
// The dusk row IS DUSK_VEIL_COLOR/ALPHA: the cycle passes through the
// §39/§41 reference look instead of replacing it. Colours lerp per
// channel, alphas linearly between bracketing rows.
const DAY_SHADE_KEYS = [
  { h: 0.00, c: 0x121826, a: 0.55 },  // midnight
  { h: 4.00, c: 0x1a2036, a: 0.50 },  // deep night
  { h: 6.00, c: 0x332a44, a: 0.34 },  // first light
  { h: 8.00, c: 0x4a4a6a, a: 0.18 },  // morning
  { h: 11.0, c: 0x6a7a9a, a: 0.018 }, // late morning — under DAY_VEIL_EPS:
  { h: 14.0, c: 0x6a7a9a, a: 0.018 }, // midday rows clear the sky (the veil
  { h: 17.0, c: 0x5a4a66, a: 0.16 },  // hides, not fills, between them)
  { h: 18.75, c: DUSK_VEIL_COLOR, a: DUSK_VEIL_ALPHA },  // dusk reference
  { h: 21.0, c: 0x161c30, a: 0.50 },  // night
  { h: 24.0, c: 0x121826, a: 0.55 },  // wraps to midnight
];

// §42 streetlamp placement: lamps at ~TOWN_LAMP_SPACING along each road
// band's shoulders, alternating sides, capped so a pathological road
// network can't inflate the per-frame veil budget. Derived from the live
// roadBands() so published courses get a lit ring road too; short pads and
// drives stay unlit, and a shoulder that lands inside another band (a
// driveway mouth, say) is skipped so no lamp stands mid-road.
function townLampSpots() {
  const bands = roadBands();
  const spots = [];
  const inBand = (x, y, pad) => bands.some((b) =>
    x > b.x - pad && x < b.x + b.w + pad &&
    y > b.y - pad && y < b.y + b.h + pad);
  for (const b of bands) {
    if (spots.length >= TOWN_LAMP_CAP) break;
    const horiz = b.w >= b.h;
    const len = horiz ? b.w : b.h;
    if (len < 500) continue; // short pads/drives stay unlit
    const n = Math.min(Math.round(len / TOWN_LAMP_SPACING),
      TOWN_LAMP_CAP - spots.length);
    for (let i = 0; i < n; i++) {
      const t = (i + 0.5) / n;
      // 12 px off the band edge: clear of the asphalt, but still inside the
      // 8 px inBand pad so a shoulder that clips another band gets dropped
      const x = horiz ? b.x + t * b.w : (i % 2 === 0 ? b.x + b.w + 12 : b.x - 12);
      const y = horiz ? (i % 2 === 0 ? b.y + b.h + 12 : b.y - 12) : b.y + t * b.h;
      if (!inBand(x, y, 8)) spots.push({ x, y });
    }
  }
  return spots;
}

function joinOverlayOpen() {
  const el = document.getElementById('join');
  return !!el && !el.classList.contains('hidden');
}

// Boost-flame tints derived from a car's body colour: a hot whitened core,
// the body colour itself, and a darkened edge, so each roster car's trail
// reads as "that car on fire" instead of the stock orange/red.
function flameTints(hex) {
  const n = parseInt(String(hex).replace('#', ''), 16);
  const r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255;
  const toward = (c, to, t) => Math.round(c + (to - c) * t);
  const pack = (cr, cg, cb) => (cr << 16) | (cg << 8) | cb;
  return [
    pack(toward(r, 255, 0.6), toward(g, 255, 0.5), toward(b, 255, 0.35)),
    pack(r, g, b),
    pack(toward(r, 0, 0.35), toward(g, 0, 0.35), toward(b, 0, 0.35)),
  ];
}

// §39 desert-noir road wear: oil stains, cracks and corner skid marks,
// baked once as static decals at depth -28.7 — above the road bands (-29);
// the stains deliberately overlap the paint (-28.9) the way real wear does,
// and the plaza circle (-28.5) covers whatever falls inside it. Placement is
// seeded (mulberry32): every boot lays the same wear, and the scene.roadWear
// manifest is what the fx probe compares across loads (determinism) — the
// graphics object just draws it.
function buildRoadWear(scene) {
  const rnd = mulberry32(193939);
  const g = scene.add.graphics().setDepth(-28.7);
  scene.roadWear = g;
  scene.roadWearMarks = [];

  // corner skid marks: the four ring corners are where cars slide, and the
  // tarmac shows it — two dark arcs per corner, swept along the outer
  // diagonal (away from the town centre)
  const TCX = 1650, TCY = 1050;
  for (const [cx, cy] of [[350, 400], [2950, 400], [350, 1800], [2950, 1800]]) {
    const mid = Math.atan2(cy - TCY, cx - TCX);
    scene.roadWearMarks.push({ kind: 'skid', x: cx, y: cy, mid });
    for (let i = 0; i < 2; i++) {
      const r = 24 + i * 10;
      g.lineStyle(2.5, 0x1a1410, 0.16 - i * 0.05);
      g.beginPath();
      g.arc(cx, cy, r, mid - 0.65 + rnd() * 0.2, mid + 0.65 + rnd() * 0.2);
      g.strokePath();
    }
  }

  for (const band of roadBands()) {
    const horiz = band.w >= band.h;
    const long = horiz ? band.w : band.h;
    // oil stains — a few per band, biased to the middle lanes where the
    // racing line sits
    const stains = Math.max(2, Math.round(long / 240));
    for (let i = 0; i < stains; i++) {
      const t = 0.06 + rnd() * 0.88;
      const lane = 0.3 + rnd() * 0.4;
      const x = horiz ? band.x + long * t : band.x + band.w * lane;
      const y = horiz ? band.y + band.h * lane : band.y + long * t;
      const rx = 5 + rnd() * 8;
      const ry = rx * (0.55 + rnd() * 0.3);
      g.fillStyle(0x1a1410, 0.10 + rnd() * 0.07);
      g.fillEllipse(x, y, rx * 2, ry * 2);
      scene.roadWearMarks.push({ kind: 'stain', x, y, rx, ry });
    }
    // cracks — one jagged stroke per ~420 px of band, meandering along it
    const cracks = Math.max(1, Math.round(long / 420));
    for (let i = 0; i < cracks; i++) {
      const t = 0.1 + rnd() * 0.8;
      let x = horiz ? band.x + long * t : band.x + band.w * (0.25 + rnd() * 0.5);
      let y = horiz ? band.y + band.h * (0.25 + rnd() * 0.5) : band.y + long * t;
      const pts = [{ x, y }];
      const segs = 3 + Math.floor(rnd() * 3);
      const dx = (horiz ? 1 : 0) * (rnd() < 0.5 ? -1 : 1);
      const dy = (horiz ? 0 : 1) * (rnd() < 0.5 ? -1 : 1);
      for (let s = 0; s < segs; s++) {
        const step = 5 + rnd() * 9;
        x += dx * step + (rnd() - 0.5) * 6;
        y += dy * step + (rnd() - 0.5) * 6;
        pts.push({ x, y });
      }
      g.lineStyle(1, 0x2a2018, 0.3);
      g.beginPath();
      g.moveTo(pts[0].x, pts[0].y);
      for (let s = 1; s < pts.length; s++) g.lineTo(pts[s].x, pts[s].y);
      g.strokePath();
      scene.roadWearMarks.push({ kind: 'crack', pts });
    }
  }
}

// §39 ambient life: a handful of dried-brush balls riding the wind across
// the sand. Seeded spawns (the fx probe recomputes them from mulberry32 and
// compares across boots); they drift along SUN_WIND with a lateral wobble,
// roll, and wrap at the world edge. Depth: shadow 2.4, weed 2.5 — above the
// cacti/rocks (2), below the buildings (3) and cars (10), so a weed passing
// a building slides behind it instead of over its roof.
// §47 rolling radius (world px): the roll is tied to distance travelled
// (rim speed = drift speed), and the effective radius is a touch wider than
// the weed's 5 px sprite radius so the brush tumbles rather than spins like
// a coin.
const WEED_ROLL_RADIUS = 9;
function buildTumbleweeds(scene) {
  const rnd = mulberry32(39039);
  scene.tumbleweeds = [];
  for (let i = 0; i < 7; i++) {
    const x = rnd() * WORLD.width;
    const y = rnd() * WORLD.height;
    const shadow = scene.add.ellipse(x + 2, y + 2, 13, 5, 0x3a2a1c, 0.14)
      .setDepth(2.4);
    const weed = scene.add.image(x, y, 'tumbleweed').setDepth(2.5)
      .setScale(1 / TEX_SCALE);
    // sx/sy: the seeded spawn — the probe's determinism reference
    scene.tumbleweeds.push({
      weed, shadow, sx: x, sy: y,
      speed: 24 + rnd() * 30,
      wobblePhase: rnd() * Math.PI * 2,
      wobbleAmp: 5 + rnd() * 9,
      spin: (rnd() - 0.5) * 2.6,
      t: rnd() * 50,
    });
  }
}

function buildWorld(scene) {
  // ground. The sand/road textures carry TEX_SCALE x texels (RESOLUTION-PLAN),
  // so the tile footprint stays 64 world units via tileScale while the
  // sampling density doubles.
  scene.add.tileSprite(0, 0, WORLD.width, WORLD.height, 'sand')
    .setOrigin(0, 0).setDepth(-30)
    .setTileScale(1 / TEX_SCALE, 1 / TEX_SCALE);

  // §45 dirt patches: large soft tonal blobs scattered over the open sand —
  // the mid-scale variation that stops the 64 px tile from reading as
  // wallpaper. Seeded (the fx probe recomputes the placement from
  // mulberry32(450046) in the same call order), static, and at depth -29.5:
  // above the sand (-30), below the road bands (-29), the plaza (-28.5) and
  // the wear decals (-28.7), so patches under tarmac are masked for free.
  // Zero per-frame cost, renderer-agnostic, no post-FX — and the DVFX
  // switch never touches them: they are the ground, not effects.
  scene.sandPatches = [];
  const patchRnd = mulberry32(450046);
  const PATCH_TINTS = [0xa5825a, 0x8a6f4e, 0xc2a071, 0x96754e, 0xb8946a];
  for (let i = 0; i < 84; i++) {
    const img = scene.add.image(
      patchRnd() * WORLD.width,
      patchRnd() * WORLD.height,
      `sandPatch${Math.floor(patchRnd() * 3)}`,
    )
      .setDepth(-29.5)
      .setScale((0.8 + patchRnd() * 1.2) / TEX_SCALE)
      .setRotation(patchRnd() * Math.PI * 2)
      .setAlpha(0.06 + patchRnd() * 0.04)
      .setTint(PATCH_TINTS[Math.floor(patchRnd() * PATCH_TINTS.length)]);
    scene.sandPatches.push(img);
  }

  // road surfaces (tile position keyed to world coords so the overlapping
  // bands line up without a visible seam). Each band is painted by its
  // `surface` name (ROAD_SURFACES in js/world.js), so a course file alone
  // decides what any road looks like. Light pavement goes down first and
  // asphalt on top: the loop surface wins the small overlap where a driveway
  // mouth meets it. The fountain plaza band — whichever fountain band holds
  // the fountain, at any index — is skipped here; it gets drawn as a circle
  // below.
  const plazaBand = FOUNTAIN_ROAD.find((f) =>
    FOUNTAIN.x >= f.x && FOUNTAIN.x <= f.x + f.w &&
    FOUNTAIN.y >= f.y && FOUNTAIN.y <= f.y + f.h);
  for (const want of ['pavement', 'asphalt']) {
    for (const band of roadBands()) {
      if (plazaBand && band === plazaBand) continue;
      if (band.surface !== want) continue;
      scene.add.tileSprite(band.x, band.y, band.w, band.h, ROAD_SURFACES[want].tex)
        .setOrigin(0, 0).setDepth(-29).setTileScale(1 / TEX_SCALE, 1 / TEX_SCALE)
        .setTilePosition(band.x, band.y);
    }
  }

  // Paint every road marking from the generic edge-detection engine
  // (js/roadlines.js): the outer edge line, the mouth-broken inner rim, the
  // corner spandrels and sand cuts, the appendage side lines and the centre
  // dashes — the one geometry the gate snap (js/gate-snap.js) and the server
  // mirror agree on. Colours come from ROAD_SURFACES, so a course file
  // repaints the lines together with its bands.
  const eg = scene.add.graphics().setDepth(-28.9);
  const FIL = RoadLines.INNER_R;                 // corner fillet radius
  const R = RoadLines.OUTER_R + RoadLines.INSET; // corner-cut radius (91.5)

  // the loop's surface decides the spandrel fill, the paint lines and the
  // centre dashes (ROAD_SURFACES in js/world.js)
  const loopSurf = ROAD_SURFACES[ROAD.top.surface] || ROAD_SURFACES.asphalt;
  const bands = roadBands();
  const lines = RoadLines.compute(bands, {
    plaza: plazaBand ? { x: FOUNTAIN.x, y: FOUNTAIN.y, r: PLAZA_R } : null,
    dash: !!loopSurf.dash,
    // the visible ramp strips cut the inner rim where they emerge from under
    // a band — the §34 turnout mouths (ping-fc8c66). Paint only: the strip
    // textures themselves are drawn by the ramp renderer, unchanged.
    ramps: rampStripBoxes(RAMPS),
  });
  // Read-only handle on the painted guide geometry, like scene.roadWear /
  // scene.sandPatches: probes read the rim the map actually shows
  // (tests/ramp-rim-probe.spec.js asserts the §34 mouth break)
  scene.roadLines = lines;

  // Spandrels at the four inner corners: fill between the sharp hole
  // corner and the guide-line arc so the line sits exactly on the
  // road/sand boundary and no road bulges into it.
  for (const s of lines.spandrels) {
    eg.fillStyle(loopSurf.base, 1);
    eg.beginPath();
    eg.moveTo(s.cx, s.cy);
    eg.lineTo(s.ax, s.ay);
    eg.arc(s.fx, s.fy, FIL, s.a0, s.a1, false);
    eg.closePath();
    eg.fillPath();
    // speckles to blend with the road tile
    eg.fillStyle(loopSurf.grain, 1);
    const sx = Math.sign(s.fx - s.cx), sy = Math.sign(s.fy - s.cy);
    for (let i = 0; i < 10; i++) {
      const px = s.cx + sx * FIL * (((i * 37) % 17) / 17);
      const py = s.cy + sy * FIL * (((i * 53) % 13) / 13);
      const dx = px - s.fx, dy = py - s.fy;
      if (dx * dx + dy * dy >= (FIL + 2) * (FIL + 2)) {
        eg.fillRect(px - 1, py - 1, 2, 2);
      }
    }
  }

  // Outer corners: the road bands make a sharp 90° corner that pokes out
  // past the rounded guide line — cut it back with sand so the road surface
  // follows the curve (arc = line path radius + half line width).
  // §45: the cut patches paint ground over the road corners — they read the
  // shared palette (js/textures.js SAND_PALETTE) so they can never disagree
  // with the sand tile
  const sandSpeck = SAND_PALETTE.speckHexes;
  for (const c of lines.cuts) {
    eg.fillStyle(SAND_PALETTE.baseHex, 1);
    eg.beginPath();
    eg.moveTo(c.cx, c.cy);
    eg.lineTo(c.cx + c.dx, c.cy + c.dy);
    eg.arc(c.cx + c.ox, c.cy + c.oy, R, c.a0, c.a1, c.ccw);
    eg.closePath();
    eg.fillPath();
    // sand speckles (only where the patch reaches, i.e. outside the arc)
    const sx = Math.sign(c.ox), sy = Math.sign(c.oy);
    for (let i = 0; i < 16; i++) {
      const u = ((i * 41) % 17) / 17, v = ((i * 67) % 13) / 13;
      const px = c.cx + sx * R * u, py = c.cy + sy * R * v;
      const ex = px - (c.cx + c.ox), ey = py - (c.cy + c.oy);
      if (ex * ex + ey * ey >= R * R) {
        eg.fillStyle(sandSpeck[i % 4], 1);
        eg.fillRect(px - 1, py - 1, 2, 2);
      }
    }
  }

  // Edge lines: the outer rounded rect and the filleted, mouth-broken inner
  // rim, straight off the engine's element lists — the same lists gate-snap
  // scans when it snaps gate lines. Each element is drawn as its own
  // sub-path; every junction is tangent (a segment meets a fillet where
  // they touch), so the strokes join seamlessly, and the rim's mouths are
  // simply the gaps between the engine's spans — nothing crosses a driveway
  // or spur mouth.
  const strokeElements = (elems) => {
    for (const e of elems) {
      if (e.kind === 'seg') {
        eg.moveTo(e.a[0], e.a[1]);
        eg.lineTo(e.b[0], e.b[1]);
      } else {
        // step to the arc's start point so the sub-path stays continuous
        eg.moveTo(e.cx + Math.cos(e.a0) * e.r, e.cy + Math.sin(e.a0) * e.r);
        eg.arc(e.cx, e.cy, e.r, e.a0, e.a1, false);
      }
    }
  };
  eg.lineStyle(3, loopSurf.line, 1);
  eg.beginPath();
  strokeElements(lines.outer);
  eg.strokePath();
  eg.beginPath();
  strokeElements(lines.rim);
  eg.strokePath();

  // Centre dashes along the race loop, only for surfaces that call for them
  // (asphalt does; pavement doesn't). The engine walks the loop centreline
  // and hands back the individual dash runs.
  if (loopSurf.dash) {
    eg.lineStyle(3, loopSurf.dash, 0.9);
    for (const d of lines.dashes) {
      eg.lineBetween(d.ax, d.ay, d.bx, d.by);
    }
  }

  // Appendage side lines (driveways, fountain spurs, any other painted band
  // with a marking axis): the engine insets them on the two sides
  // perpendicular to the band's axis, breaks them where other bands cover
  // them and clamps their ends at the plaza circle (pads and the plaza band
  // itself get none). bandIndex points back at the band, whose surface picks
  // the line colour.
  for (const s of lines.sides) {
    const surf = ROAD_SURFACES[bands[s.bandIndex].surface] || ROAD_SURFACES.pavement;
    eg.lineStyle(3, surf.line, 1);
    eg.lineBetween(s.ax, s.ay, s.bx, s.by);
  }

  // fountain plaza (§6.1): circular plaza painted with the plaza band's
  // surface, a stone rim and shimmering water sparkles. The plaza band is
  // plazaBand (computed above); a course without one skips the painting —
  // the basin sprite still marks the spot when the course carries a
  // fountain, and the mode menu lives off INTERACT.fountain.
  if (plazaBand) {
    const plaza = scene.add.graphics().setDepth(-28.5);
    const plazaSurf = ROAD_SURFACES[plazaBand.surface] || ROAD_SURFACES.pavement;
    plaza.fillStyle(plazaSurf.base, 1);
    plaza.fillCircle(FOUNTAIN.x, FOUNTAIN.y, PLAZA_R);
    plaza.fillStyle(plazaSurf.grain, 1);
    for (let i = 0; i < 70; i++) {
      const a = ((i * 137) % 360) * Math.PI / 180;
      const r = PLAZA_R * 0.2 + PLAZA_R * 0.75 * (((i * 61) % 100) / 100);
      plaza.fillRect(FOUNTAIN.x + Math.cos(a) * r - 1, FOUNTAIN.y + Math.sin(a) * r - 1, 2, 2);
    }
    // stone rim around the plaza edge
    plaza.lineStyle(4, 0x8d8172, 1);
    plaza.strokeCircle(FOUNTAIN.x, FOUNTAIN.y, PLAZA_R - 2);
    plaza.lineStyle(1, 0x6d6154, 0.8);
    plaza.strokeCircle(FOUNTAIN.x, FOUNTAIN.y, PLAZA_R - 5);
  }
  // basin sprite only when the course actually carries a fountain — without
  // one FOUNTAIN still holds the built-in dust-valley point, and drawing it
  // would drop a phantom plaza mid-course
  if (INTERACT.fountain || plazaBand) {
    scene.add.image(FOUNTAIN.x, FOUNTAIN.y, 'fountain').setDepth(3).setScale(1 / TEX_SCALE);
  }

  // canyon walls
  const W = WORLD.wall;
  scene.add.tileSprite(0, 0, WORLD.width, W, 'wall').setOrigin(0, 0).setDepth(-28);
  scene.add.tileSprite(0, WORLD.height - W, WORLD.width, W, 'wall').setOrigin(0, 0).setDepth(-28);
  scene.add.tileSprite(0, W, W, WORLD.height - W * 2, 'wall').setOrigin(0, 0).setDepth(-28);
  scene.add.tileSprite(WORLD.width - W, W, W, WORLD.height - W * 2, 'wall').setOrigin(0, 0).setDepth(-28);

  // §39 desert-noir road wear: oil stains, cracks and corner skid marks,
  // baked once as static decals. Seeded — every boot lays the same wear and
  // the fx probe can assert on it. See buildRoadWear() below.
  buildRoadWear(scene);

  // town + desert props (§39: long shadows raked along the sun direction
  // replace the hard offset rectangles — the footprint's hull swept toward
  // the lower right, length scaling with the building's size; cacti and
  // rocks, which had no shadow at all, get a small raked pool). Shadows draw
  // BELOW their casters (1.9 vs 2/3) and ABOVE the wear decals (-28.7).
  // The DVFX quality switch hides them all via applyFx().
  scene.buildingShadows = [];
  scene.propShadows = [];
  for (const b of BUILDINGS) {
    const sh = scene.add.graphics().setDepth(1.9);
    const rake = Math.max(b.w, b.h) * 0.32 + 8;
    const rx = SUN_RAKE.x * rake, ry = SUN_RAKE.y * rake;
    const x0 = b.x - b.w / 2, y0 = b.y - b.h / 2;
    const x1 = b.x + b.w / 2, y1 = b.y + b.h / 2;
    sh.fillStyle(0x3a2a1c, 0.20);
    sh.beginPath();
    sh.moveTo(x0, y0);          // footprint: near-left corner
    sh.lineTo(x1, y0);          // near-right corner
    sh.lineTo(x1 + rx, y0 + ry); // swept far-right corner
    sh.lineTo(x1 + rx, y1 + ry); // far-right, far edge
    sh.lineTo(x0 + rx, y1 + ry); // swept far-left corner
    sh.lineTo(x0, y1);          // far-left of the footprint
    sh.closePath();
    sh.fillPath();
    scene.buildingShadows.push(sh);
    scene.add.image(b.x, b.y, b.key).setDepth(3).setScale(1 / TEX_SCALE);
  }
  for (const p of DESERT_PROPS) {
    const cactus = p.key === 'cactus';
    const sh = scene.add.ellipse(
      p.x + (cactus ? 4 : 3), p.y + (cactus ? 6 : 4),
      cactus ? 10 : 16, cactus ? 6 : 9,
      0x3a2a1c, 0.18).setDepth(1.9);
    scene.propShadows.push(sh);
    scene.add.image(p.x, p.y, p.key).setDepth(2).setScale(1 / TEX_SCALE);
  }

  // tumbleweeds ride the wind over everything ground-level (§39) —
  // updated in updateAmbient, hidden by applyFx() when FX is off
  buildTumbleweeds(scene);

  // corner-jump ramps (§6.4, diagonal rework §27, attachment fix §31): launch
  // pads hug the road edges — drawn BETWEEN the sand (-30) and the road bands
  // (-29) so the pad's end that meets the road tucks under the asphalt and the
  // road's paint always wins the overlap (cars and gate gantries are above).
  // The baked texture is an axis-aligned asphalt strip; `angle` (the strip axis
  // from the course file) rotates it into place. The pads are purely visual —
  // the launch itself is cars.js's trigger check.
  for (const r of RAMPS) {
    // RAMP_TEX anchor, not 0.5: the turnout stub extends one-sided toward the
    // road, so the entity sits off the texture's middle (js/textures.js)
    scene.add.image(r.x, r.y, 'ramp')
      .setOrigin(RAMP_TEX.ax / RAMP_TEX.w, RAMP_TEX.ay / RAMP_TEX.h)
      .setDepth(-29.5).setScale(1 / TEX_SCALE)
      .setRotation(r.angle || 0);
  }

  // Mechanic forecourt: sign posts + tall GARAGE sign hung off the repair
  // building — a course without a garage draws none of it (dust-valley's
  // forecourt is that building plus these offsets).
  const mech = BUILDINGS.find((b) => b.repair);
  if (mech) {
    scene.add.rectangle(mech.x - 44, mech.y - 39, 4, 14, 0x3d2c22).setDepth(3);
    scene.add.rectangle(mech.x + 44, mech.y - 39, 4, 14, 0x3d2c22).setDepth(3);
    scene.add.image(mech.x, mech.y - 59, 'garage_sign').setDepth(3).setScale(1 / TEX_SCALE);
  }

  // Showroom lot: a poured pale-cement slab under the display cars, sized to
  // their stalls plus a margin — course files may move the cars, the lot
  // follows. The north edge snaps to the shop's south wall when the stalls
  // sit close under it, so the lot reads as the shop's forecourt, and the
  // driveway mouth melts into it (same pavement family; its edge lines stop
  // at the slab instead of crossing it). Stall lines gain a back line at the
  // nose end. A course with no showroom draws no lot.
  const display = PARKED_CARS.filter((c) => c.key !== 'parked_car');
  if (display.length) {
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    for (const car of display) {
      x0 = Math.min(x0, car.x - 15); x1 = Math.max(x1, car.x + 15);
      y0 = Math.min(y0, car.y - 24); y1 = Math.max(y1, car.y + 24);
    }
    let padY = Math.round(y0 - 18);
    if (mech) {
      const wall = mech.y + mech.h / 2; // building sprites are centre-based
      if (padY < wall + 24) padY = Math.round(wall);
    }
    const padX = Math.round(x0 - 18);
    const padW = Math.round(x1 - x0 + 36);
    const padH = Math.round(y1 + 24 - padY);
    scene.add.tileSprite(padX, padY, padW, padH, ROAD_SURFACES.pavement.tex)
      .setOrigin(0, 0).setDepth(-28.6)
      .setTileScale(1 / TEX_SCALE, 1 / TEX_SCALE)
      .setTilePosition(padX, padY);
    // slab rim, broken where a driveway runs through the south edge so the
    // mouth stays clear
    const rim = scene.add.graphics().setDepth(-28.59);
    rim.lineStyle(2, 0x8d8a82, 0.6);
    const south = padY + padH;
    const drive = mech && DRIVEWAYS.find((d) =>
      mech.x >= d.x && mech.x <= d.x + d.w && south >= d.y && padY <= d.y + d.h);
    rim.lineBetween(padX, padY, padX + padW, padY);
    if (drive) {
      const dx0 = Math.max(padX, drive.x);
      const dx1 = Math.min(padX + padW, drive.x + drive.w);
      if (dx1 > dx0) {
        rim.lineBetween(padX, south, dx0, south);
        rim.lineBetween(dx1, south, padX + padW, south);
      } else {
        rim.lineBetween(padX, south, padX + padW, south);
      }
    } else {
      rim.lineBetween(padX, south, padX + padW, south);
    }
    rim.lineBetween(padX, padY, padX, south);
    rim.lineBetween(padX + padW, padY, padX + padW, south);
    // stall markings: side lines + a back line at the nose end (the display
    // cars face the shop, pulling in from the road side)
    const bays = scene.add.graphics().setDepth(-28.55);
    bays.lineStyle(1, 0xd8b84a, 0.65);
    for (const car of display) {
      bays.lineBetween(car.x - 15, car.y - 24, car.x - 15, car.y + 24);
      bays.lineBetween(car.x + 15, car.y - 24, car.x + 15, car.y + 24);
      bays.lineBetween(car.x - 15, car.y - 24, car.x + 15, car.y - 24);
    }
  }

  // painted arrow on the bottom road pointing into the garage driveway
  if (mech) {
    const iy1 = ROAD.bottom.y;   // inner rim bottom
    const arrow = scene.add.graphics().setDepth(-28.5);
    arrow.fillStyle(0xd8b84a, 0.6);
    arrow.fillTriangle(mech.x, iy1 + 32, mech.x - 11, iy1 + 48, mech.x + 11, iy1 + 48);
    arrow.fillRect(mech.x - 5, iy1 + 48, 10, 16);
  }

  // gas pump
  if (INTERACT.gas) {
    scene.add.image(INTERACT.gas.x, INTERACT.gas.y, 'pump').setDepth(3).setScale(1 / TEX_SCALE);
  }
}

// ---------------------------------------------------------------- fountain plaza menu (§6.2)

const FM_LABELS = ['RACE', 'TAG', 'STOP', 'RESTART', 'DANCE'];

// Touch interface for the fountain (§17/§18): the DOM panel is the touch
// player's menu — items are tap-to-activate, a tap fires the item through the
// same gating as the number keys (no selection cursor, no E confirm). The
// panel stays hidden for keyboard play, which gets the shared HUD strip
// instead; binding is idempotent so the first render wires it up once.
function bindFountainPanel(scene, el) {
  if (el.dataset.fmBound) return;
  el.dataset.fmBound = '1';
  const items = el.querySelectorAll('.fm-item');
  for (let i = 0; i < items.length; i++) {
    items[i].addEventListener('pointerdown', (e) => {
      e.preventDefault();
      const local = scene.locals.find((l) => l.fmOpen);
      if (!local) return;
      if (local.net && local.net.joined) {
        // §50 online: the sim owns the menu and its gating — the tap queues
        // the item key (car{i+1}) the number keys would press; the sim fires
        // it (or refuses through fm_hint, mirrored onto the panel)
        const queue = window.DustKeys && DustKeys.pressQueues
          && DustKeys.pressQueues[local.seat];
        if (queue) queue.add('car' + (i + 1));
        return;
      }
      fireFountainItem(scene, local, i, scene.huds[local.seat]);
    });
  }
}

// one shared DOM panel, touch only: it mirrors the first seat whose menu is
// open and shows the latest refusal hint
function renderFountainMenu(scene) {
  const el = document.getElementById('fountainMenu');
  if (!el) return;
  bindFountainPanel(scene, el);
  const touchMode = document.documentElement.classList.contains('touch-mode');
  const local = touchMode ? scene.locals.find((l) => l.fmOpen) : null;
  if (!local) {
    el.classList.add('hidden');
    return;
  }
  el.classList.remove('hidden');
  const hint = el.querySelector('.fm-hint');
  if (hint && hint.textContent !== local.fmHint) hint.textContent = local.fmHint;
  // §59: the LAPS item's label carries the room's current race total — kept
  // in step on every render (the same textContent guard as the hint line)
  const lapsLabel = el.querySelector('.fm-item[data-idx="5"] .fm-label');
  if (lapsLabel) {
    const text = 'LAPS ' + (scene.raceLaps || 3);
    if (lapsLabel.textContent !== text) lapsLabel.textContent = text;
  }
}

function closeFountainMenu(scene, local) {
  if (!local.fmOpen) return;
  local.fmOpen = false;
  const hud = scene.huds[local.seat];
  if (hud) hud.setServiceStrip(null);
  renderFountainMenu(scene);
}

// ---------------------------------------------------------------- staging AI (§6.3)

function wrapAngleA(a) {
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}

// Point-to-point convoy driver: every client drives its own seat toward the
// grid slot the server assigned (aiFull replaces all pedals, so player input
// is ignored). Stuck crawling for 1.2 s → ghost phase-through until the slot
// is reached, which guarantees no multi-player deadlock.
//
// Two phases so cars actually park on the grid instead of orbiting it:
// - approach (far): pure pursuit, but the speed cap scales with the remaining
//   distance, so the car brakes for the slot instead of sailing past it — at
//   full throttle the turn radius is wider than the arrival zone and the car
//   just circles the target forever;
// - dock (≤ 55 px): scripted. The car is magnet-glided onto the exact slot
//   point and spun to the race heading directly — physics steering needs
//   speed to turn and a stopped car can't pivot, and residual orbit radius
//   still depends on the car's turn rate and the player's steering-sensitivity
//   slider. The pedals just hold the handbrake while the glide does the work.
//
// §50 online: the same driver degenerates to a PURE INPUT GENERATOR. The
// server's sim moves the car (the snapshot interpolates it back) and marks
// arrival itself at STAGE_ARRIVE_R = 30 px — so there is no magnet glide, no
// in-place spin, no ghost phase-through (stage/countdown contacts are skipped
// server-side) and never a handbrake hold. Only pursuit + distance-capped
// throttle survive; the arrival ring is a little wider than the server's so
// the car eases off before it overshoots the slot.
const STAGE_DOCK_R = 55;
const STAGE_ONLINE_STOP_R = 34;
function updateStagingAI(scene, local, dt) {
  const target = local.stageTarget;
  if (!target) return;
  const player = local.player;
  const dx = target.x - player.container.x;
  const dy = target.y - player.container.y;
  const dist = Math.hypot(dx, dy);

  if (local.net && local.net.joined) {
    // pure input generator — every write below lands on the server through
    // sendInput's aiCmd fold; nothing touches the container directly
    if (dist <= STAGE_ONLINE_STOP_R) {
      // parked on the slot: idle until GO (the server's countdown takes it
      // from here)
      local.aiCmd = { throttle: 0, steer: 0, handbrake: false, interact: false };
      local.aiFull = true;
      return;
    }
    const want = Math.atan2(dx, -dy);
    const err = wrapAngleA(want - player.heading);
    const sharp = Math.abs(err) > 0.85;
    const speed = Math.abs(player.speed || 0);
    // brake for the slot: cap the approach speed by the remaining distance
    const cap = Phaser.Math.Clamp(dist * 2, 45, 260);
    local.aiCmd = {
      throttle: speed > cap ? -0.7 : (sharp && speed > 110 ? -0.5 : 1),
      steer: Phaser.Math.Clamp(err * 2.4, -1, 1),
      handbrake: false,
      interact: false,
    };
    local.aiFull = true;
    return;
  }

  if (dist <= STAGE_DOCK_R) {
    player.ghost = false;
    local.stageStuck = 0;
    // magnet-glide onto the exact slot point (position level, frame-rate
    // independent: a fixed fraction of the remaining gap per second)
    const pull = Math.min(1, 5 * dt);
    player.container.x += dx * pull;
    player.container.y += dy * pull;
    // spin to the race heading in place
    const err = wrapAngleA(target.heading - player.heading);
    if (Math.abs(err) > 0.02) {
      const step = Math.min(Math.abs(err), 3.2 * dt);
      player.heading = wrapAngleA(player.heading + (err > 0 ? step : -step));
    }
    local.aiCmd = { throttle: 0, steer: 0, handbrake: 1 };
    local.aiFull = true;
    return;
  }

  // stuck check: crawling toward the slot for 1.2 s → phase through traffic;
  // once ghosted, the car stays ghosted until it reaches its slot (§6.3)
  if (Math.abs(player.speed || 0) < 5) {
    local.stageStuck += dt;
    if (local.stageStuck >= 1.2) player.ghost = true;
  } else if (!player.ghost) {
    local.stageStuck = 0;
  }

  const want = Math.atan2(dx, -dy);
  const err = wrapAngleA(want - player.heading);
  const sharp = Math.abs(err) > 0.85;
  const speed = Math.abs(player.speed || 0);
  // brake for the slot: cap the approach speed by the remaining distance so
  // the car converges on the grid point instead of orbiting it
  const cap = Phaser.Math.Clamp(dist * 2, 45, 260);
  local.aiCmd = {
    // ease off (or reverse briefly) when a sharp corner is close and fast
    throttle: speed > cap ? -0.7 : (sharp && speed > 110 ? -0.5 : 1),
    steer: Phaser.Math.Clamp(err * 2.4, -1, 1),
    handbrake: 0,
  };
  local.aiFull = true;
}

// ---------------------------------------------------------------- race results (§6.4)

function fmtRaceTime(ft) {
  const t = Math.max(0, Number(ft) || 0);
  const m = Math.floor(t / 60);
  const s = t - m * 60;
  if (m > 0) return m + ':' + (s < 10 ? '0' : '') + s.toFixed(2);
  return s.toFixed(2) + 's';
}

// §19: a lap time in ms, formatted like a finish time (the source the
// results panel and the HUD lap line share)
function fmtLapMs(ms) {
  return fmtRaceTime((Number(ms) || 0) / 1000);
}

// DOM results panel: finishers by time, DNFs last, auto-closed by modeEnd
function renderRaceResults(scene) {
  const el = document.getElementById('raceResults');
  if (!el) return;
  const results = scene.raceResults;
  if (!results || !results.length) {
    el.classList.add('hidden');
    return;
  }
  const title = el.querySelector('.rr-title');
  if (title) title.textContent = 'RACE RESULTS';
  const rows = el.querySelector('.rr-rows');
  if (rows) {
    rows.textContent = '';
    for (const r of results) {
      const div = document.createElement('div');
      div.className = 'rr-row' + (r.fin ? '' : ' dnf');
      // §19: finishers carry their lap times; a row that set the room record
      // during the race gets the PB! marker
      const laps = r.laps && r.laps.length
        ? '  (' + r.laps.map(fmtLapMs).join(' · ') + ')'
        : '';
      div.textContent = r.pos + '.  ' + r.name + '  —  ' +
        (r.fin ? fmtRaceTime(r.ft) : 'DNF') + laps + (r.pb ? '  PB!' : '');
      rows.appendChild(div);
    }
  }
  el.classList.remove('hidden');
}

// Fountain item gating (§17) — the one source of truth for the number-key
// presses, the touch panel taps, the autopilot's aiCmd.fmAction and the HUD
// strip dimming. Returns { ready, action, kind } when the item can fire, or
// { hint } with the refusal reason when it can't. Gating: stopped <= 45 for
// everything, solo-OK stop/dance (§14), solo-OK race/restart/laps for a
// joined driver (§57/§59), online >= 2 for tag, plus the mode-state checks.
function fountainItemState(scene, local, i, stopped, online, modeActive, dancing, racing) {
  if (i === 2) {
    // STOP ends whatever is running — and unlike starting a mode it never
    // needed a second driver: a solo dancer must always be able to call the
    // party off (§14), so it sits ahead of the online gate
    if (!stopped) return { hint: 'STOP AT THE PLAZA' };
    if (!modeActive) return { hint: 'NO MODE RUNNING' };
    return { ready: true, action: 'stop', kind: null };
  }
  if (i === 4) {
    // DANCE (§14) is the one mode that works solo — the party needs no second
    // driver — and pressing DANCE again ends it
    if (!stopped) return { hint: 'STOP AT THE PLAZA' };
    if (modeActive && !dancing) return { hint: 'MODE ALREADY RUNNING' };
    return { ready: true, action: dancing ? 'stop' : 'start', kind: 'dance' };
  }
  if ((i === 0 || i === 3 || i === 5) && online >= 1) {
    // §57 solo race: RACE and RESTART work with a single joined driver — the
    // race needs its own driver, not two (§37's finish condition is already
    // needed = 1 for one racer). §59: LAPS joins the same relaxation — setting
    // the lap count solo is a core single-driver use case. Offline (online = 0)
    // there is no room to set, so the 2+ hint stands there; TAG below keeps
    // its 2+ rule.
    if (!stopped) return { hint: 'STOP AT THE PLAZA' };
    if (i === 0 && modeActive) return { hint: 'MODE ALREADY RUNNING' };
    if (i === 3 && !modeActive) return { hint: 'NO MODE RUNNING' };
    if (i === 5) {
      // §59: the room's race total can't change under a running race (any
      // phase) — 5->1 would finish everyone instantly
      if (racing) return { hint: 'FINISH THE RACE FIRST' };
      return { ready: true, action: 'laps', kind: null };
    }
    return i === 3
      ? { ready: true, action: 'restart', kind: null }
      : { ready: true, action: 'start', kind: 'race' };
  }
  if (online < 2) return { hint: 'NEED 2+ DRIVERS' };
  if (!stopped) return { hint: 'STOP AT THE PLAZA' };
  if (i <= 1 && modeActive) return { hint: 'MODE ALREADY RUNNING' };
  if (i >= 2 && !modeActive) return { hint: 'NO MODE RUNNING' };
  if (i === 3) return { ready: true, action: 'restart', kind: null };
  return { ready: true, action: 'start', kind: i === 0 ? 'race' : 'tag' };
}

// One activation path for every caller: number keys (keyboard), panel taps
// (touch) and the autopilot's aiCmd.fmAction. The number key IS the selection
// and the activation (§17) — no cursor, no E confirm. Blocked presses are
// refused with the reason + a low blip and never queue up.
function fireFountainItem(scene, local, i, hud) {
  const speed = local.player.speed || 0;
  const stopped = speed <= 45;
  const online = local.net && local.net.joined ? local.net.online : 0;
  const modeActive = !!scene.modeInfo;
  const dancing = modeActive && scene.modeInfo.kind === 'dance';
  const racing = modeActive && scene.modeInfo.kind === 'race';
  const st = fountainItemState(scene, local, i, stopped, online, modeActive,
    dancing, racing);
  if (!st.ready) {
    local.fmHint = st.hint;
    if (window.DustAudio) DustAudio.blip(240, { level: 0.12, duration: 0.09 });
    if (hud) showHudPopup(hud, st.hint);
    renderFountainMenu(scene);
    return false;
  }
  // §59: LAPS is a non-closing item — it cycles the room's race total with the
  // menu left open (the live label IS the confirmation); every other item
  // closes the menu and arms the 2 s cooldown
  if (st.action !== 'laps') {
    local.fmOpen = false;
    local.fmCooldown = 2;
    if (hud) hud.setServiceStrip(null);
  }
  local.fmHint = ''; // a fired item leaves no stale refusal behind
  renderFountainMenu(scene);
  const net = local.net;
  if (net) net.sendMode(st.action, st.kind);
  if (window.DustAudio) DustAudio.blip(880, { level: 0.3, duration: 0.2 });
  return true;
}

// Builds this seat's HUD strip from mirrored menu state alone — no local
// physics reads (speed / net / modeInfo are exactly what the snapshot row
// carries). Two callers: the offline updateFountainMenu below, and the online
// per-frame presentation path — §50's hard flip left the server owning the
// menu's open state and updateFountainMenu never runs online, so without this
// the strip never appeared for joined seats. Clearing is part of the contract:
// fmOpen false (or touch mode, where the DOM panel is the menu) hides it.
function renderFountainStrip(scene, local, hud) {
  if (!local.fmOpen) {
    hud.setServiceStrip(null);
    return;
  }
  // keyboard footing (§17): the strip is this seat's menu — every item listed
  // with its own number key, blocked ones dimmed, doubling as the key map.
  // Touch players get the tappable DOM panel instead (renderFountainMenu),
  // where number keys mean nothing
  if (document.documentElement.classList.contains('touch-mode')) {
    hud.setServiceStrip(null);
    return;
  }
  const stopped = (local.player.speed || 0) <= 45;
  const online = local.net && local.net.joined ? local.net.online : 0;
  const modeActive = !!scene.modeInfo;
  const dancing = modeActive && scene.modeInfo.kind === 'dance';
  const racing = modeActive && scene.modeInfo.kind === 'race';
  const binds = DustKeys.bindsFor(local.seat);
  const entries = [];
  for (let i = 0; i < 6; i++) {
    if (i > 0) entries.push({ text: ' · ', ready: false });
    const st = fountainItemState(scene, local, i, stopped, online, modeActive,
      dancing, racing);
    entries.push({
      // §59: LAPS is the one label that carries state — it reads the room's
      // current race total
      text: prettyKeyName(binds['car' + (i + 1)].code) + ' '
        + (i === 5 ? 'LAPS ' + (scene.raceLaps || 3) : FM_LABELS[i]),
      ready: !!st.ready,
    });
  }
  hud.setServiceStrip(entries);
}

function updateFountainMenu(scene, local, dt, hud) {
  const inp = local.input;

  if (!local.fmOpen) {
    // just activated a mode and are still parked here: brief cooldown so the
    // panel doesn't pop back open before the server's mode broadcast lands
    if (local.fmCooldown > 0) {
      local.fmCooldown -= dt;
      return;
    }
    local.fmOpen = true;
    local.fmHint = '';
    // drain any interact press that landed before the panel opened — a driver
    // who walks up already holding E must not fire an item the instant the
    // menu appears (E no longer activates anything at all, §17)
    inp.pressed('interact');
    inp.pressed('interactAlt');
  }

  // autopilot hook: the AI driver picks the action itself instead of holding
  // interact (js/autopilot.js writes aiCmd.fmAction when it stops here)
  if (local.aiCmd && local.aiCmd.fmAction && local.fmOpen) {
    const idx = FM_LABELS.indexOf(String(local.aiCmd.fmAction).toUpperCase());
    local.aiCmd.fmAction = null;
    if (idx >= 0) fireFountainItem(scene, local, idx, hud);
  }

  // keys 1-6 fire items directly (§17, §59 — the sixth rides car6, a dead slot
  // at the plaza in every mode): the press is the selection and the
  // activation. Every press is drained even after one fired — a second key in
  // the same frame must not leak its press into the queue and fire when the
  // menu next opens. §58: the scheme press drains here too — the plaza is a
  // menu, not a paint shop
  for (let i = 0; i < 6; i++) {
    const p = inp.pressed('car' + (i + 1));
    if (p && local.fmOpen) fireFountainItem(scene, local, i, hud);
  }
  inp.pressed('scheme');
  if (!local.fmOpen) return;

  renderFountainStrip(scene, local, hud);
}

// §54 one-touch service: consume the SERVICE press for this seat (PLAN.md
// §54 Consumption — per seat, every frame). Runs for online and offline seats
// alike: online, the press would otherwise ride the queue until sendInput
// drains it wholesale and the server ignores the unknown action. Kid / assist
// mode queues the errand request (a request made during stage/countdown waits
// for GO — staging seats bypass DustAutopilot.update); manual mode leaves the
// button inert with a hint to the CONTROLS panel's AI-driver row. The note
// fires here, on request (§54 Feedback).
function handleServicePress(scene, local) {
  const inp = local.input;
  if (!inp || !inp.pressed('service')) return;
  if (!window.DustAutopilot || !DustAutopilot.requestService) return;
  const mode = window.DustHandling ? DustHandling.mode(local.seat) : 'manual';
  if (mode === 'manual') {
    if (scene.showPopup) {
      scene.showPopup('SERVICE NEEDS AN AI DRIVER — SET IT IN CONTROLS', local.seat);
    }
    return;
  }
  if (!DustAutopilot.requestService(local.seat)) return; // one pending per seat
  const note = DustAutopilot.serviceNoteText
    ? DustAutopilot.serviceNoteText(local) : null;
  if (note && scene.showPopup) scene.showPopup(note, local.seat);
}

// §60 race entry: during the stage/countdown window an online seat that isn't
// on the staged grid presses E to take a slot. Returns true when the seat is
// in the join window (prompt set, request possibly sent) so the caller can
// stop; false leaves its normal flow alone. Called from the shared per-seat
// substep loop right after handleServicePress — online seats never reach
// handleInteractions (the server's sim owns interactions since §50), so the
// join window is polled there instead. The helper carries its own service
// priority: E inside a pump / shop / burger radius belongs to the service (the
// seat drives off before it can join), while the fountain plaza is NOT an
// exclusion — E is a dead key there (§17, the menu rides number keys), so the
// marshal who fired RACE presses E right where they stand, like everyone else.
// The request rides the interact HOLD's rising edge (one hold = one
// race_enter); the server's ack arms the convoy via the stage re-broadcast.
// Out-of-fuel tow keeps E too, so joining is suppressed while the tow is
// callable. Offline seats never join (§60: a local game keeps the convoy) —
// the joined guard makes the helper inert there.
function raceJoinPrompt(scene, local, hud, interact) {
  const info = scene.modeInfo;
  const inWindow = !!(local.net && local.net.joined && info && info.kind === 'race'
    && (info.phase === 'stage' || info.phase === 'countdown')
    && !scene.isRaceEnrolled(local)
    && !(INTERACT.gas && local.roster[local.current].fuel <= 0
        && (local.player.speed || 0) < 10));
  if (!inWindow) {
    local.raceEnterLatch = false;
    return false;
  }
  // service priority: E at the pump / shop / counter is the service's —
  // joining waits until the seat drives off (the server re-checks its own
  // room state on arrival; this keeps E honest client-side)
  const px = local.player.container.x;
  const py = local.player.container.y;
  for (const key of ['gas', 'mechanic', 'burger']) {
    const s = INTERACT[key];
    if (s && Math.hypot(px - s.x, py - s.y) < s.r) {
      local.raceEnterLatch = false;
      return false;
    }
  }
  if (interact) {
    if (!local.raceEnterLatch) {
      local.raceEnterLatch = true;
      local.net.sendRaceEnter();
    }
    hud.prompt = 'JOINING THE RACE...';
  } else {
    local.raceEnterLatch = false;
    const binds = DustKeys.bindsFor(local.seat);
    hud.prompt = 'PRESS ' + prettyKeyName(binds.interact.code) + ' TO JOIN THE RACE';
  }
  return true;
}

function handleInteractions(scene, local, dt) {
  const player = local.player;
  const inp = local.input;
  const car = local.roster[local.current];
  const hud = scene.huds[local.seat];
  const px = player.container.x;
  const py = player.container.y;
  const speed = player.speed || 0;
  const interact = inp.down('interact') || inp.down('interactAlt')
    || !!(local.aiCmd && local.aiCmd.interact); // AI driver holds it at service stops

  // Services a course carries are optional: a missing pump/shop/counter is
  // simply never near, rather than a crash inside the update loop
  const dGas = INTERACT.gas ? Math.hypot(px - INTERACT.gas.x, py - INTERACT.gas.y) : Infinity;
  const dMech = INTERACT.mechanic ? Math.hypot(px - INTERACT.mechanic.x, py - INTERACT.mechanic.y) : Infinity;
  const dBurger = INTERACT.burger ? Math.hypot(px - INTERACT.burger.x, py - INTERACT.burger.y) : Infinity;
  const nearGas = dGas < (INTERACT.gas ? INTERACT.gas.r : 0);
  const nearMech = dMech < (INTERACT.mechanic ? INTERACT.mechanic.r : 0);
  const nearBurger = dBurger < (INTERACT.burger ? INTERACT.burger.r : 0);

  const binds = DustKeys.bindsFor(local.seat);
  const interactName = prettyKeyName(binds.interact.code);
  const boostName = prettyKeyName(binds.boost.code);

  hud.prompt = '';

  // Fountain plaza (§6.2): proximity opens the mode menu and 1-4 become its
  // selectors, so the car-switch press drain must not run near the fountain
  const nearFountain = !!INTERACT.fountain &&
    Math.hypot(px - FOUNTAIN.x, py - FOUNTAIN.y) < INTERACT.fountain.r;
  if (nearFountain) {
    updateFountainMenu(scene, local, dt, hud);
    return;
  }
  closeFountainMenu(scene, local);

  const carKeys = ['car1', 'car2', 'car3', 'car4', 'car5', 'car6'];
  const canSwitch = nearMech && speed <= 45;
  if (!canSwitch) {
    // drain presses so arriving at the shop never auto-switches a car
    // (§58: the scheme press drains the same way — the shop gate is the shop
    // gate, and a queued repaint must not fire the moment you park)
    for (const name of carKeys) inp.pressed(name);
    inp.pressed('scheme');
  }

  if (nearGas) {
    if (speed > 45) {
      hud.prompt = 'STOP AT THE PUMP';
    } else if (car.fuel >= 0.999) {
      hud.prompt = 'TANK IS FULL';
    } else if (interact) {
      car.fuel = Math.min(1, car.fuel + 0.55 * dt);
      hud.prompt = 'REFUELING...';
    } else {
      hud.prompt = 'HOLD ' + interactName + ' — REFUEL (free)';
    }
    return;
  }

  // empty tank away from the pump: free tow back to the gas station
  // (soft-fail recovery). Checked before the shop/burger branches so a car
  // that ran dry while parked at a building can still call the tow.
  if (INTERACT.gas && car.fuel <= 0 && speed < 10) {
    if (interact) {
      player.towTimer += dt;
      const pct = Math.min(100, Math.round((player.towTimer / 2) * 100));
      hud.prompt = 'CALLING TOW... ' + pct + '%';
      if (player.towTimer >= 2) {
        player.towTimer = 0;
        player.container.x = INTERACT.gas.x;
        player.container.y = INTERACT.gas.y - 34;
        player.vx = 0;
        player.vy = 0;
        player.heading = Math.PI;
        player.crashCooldown = 0.5;
        if (scene.showPopup) scene.showPopup('TOWED TO THE GAS STATION', local.seat);
      }
    } else {
      player.towTimer = 0;
      hud.prompt = 'OUT OF FUEL — HOLD ' + interactName + ' FOR A FREE TOW';
    }
  }

  if (nearMech) {
    if (speed > 45) {
      hud.prompt = 'STOP AT THE SHOP';
      return;
    }

    // repair with E
    let repairing = false;
    if (interact && car.damage > 0.001) {
      car.damage = Math.max(0, car.damage - 0.55 * dt);
      repairing = true;
      hud.prompt = 'REPAIRING...';
    }

    // free car switch: 1-6 (or whatever they're rebound to)
    for (let i = 0; i < carKeys.length; i++) {
      if (inp.pressed(carKeys[i])) {
        if (switchCar(scene, local, i)) {
          if (local.net) local.net.setCar(local.roster[i].key);
          // §58: a swap lands the car on STOCK paint — the cookie follows
          if (local.net && local.net.setScheme) local.net.setScheme(null);
          if (scene.showPopup) {
            scene.showPopup('NOW DRIVING ' + local.roster[i].name.toUpperCase(), local.seat);
          }
          // keep the touch CYCLE readout honest when a keyboard swap moves
          // the car (§18: the button shows the car this seat is driving)
          if (window.DustTouch && DustTouch.syncCycleLabel) DustTouch.syncCycleLabel();
        }
      }
    }

    // §58 repaint: X (or the SCHEME touch button's press twin) cycles this
    // seat's paintway overlay over the car's baked AI colourways — same shop
    // gate as the car swap, but the car itself never changes: roster entry,
    // gauges and ability state all survive. Sparkle and Blaze carry review
    // schemes but no baked AI variants, so they refuse with a hint.
    if (inp.pressed('scheme')) {
      const pair = typeof CAR_SCHEME_KEYS !== 'undefined' ? CAR_SCHEME_KEYS[car.key] : null;
      if (!pair || !pair.length) {
        if (scene.showPopup) {
          scene.showPopup('NO SCHEME FOR ' + car.name.toUpperCase(), local.seat);
        }
      } else {
        const key = cycleScheme(scene, local);
        // keep the persistence cookie in step (the same place offline car
        // swaps write dv_car — join re-sends the value)
        if (local.net && local.net.setScheme) local.net.setScheme(key);
        if (scene.showPopup) {
          const nm = typeof CAR_SCHEME_NAMES !== 'undefined' && CAR_SCHEME_NAMES[key];
          scene.showPopup(key ? 'PAINTWAY ' + nm : 'STOCK PAINT', local.seat);
        }
        // keep the touch SCHEME readout honest for a keyboard repaint (§58)
        if (window.DustTouch && DustTouch.syncSchemeLabel) DustTouch.syncSchemeLabel();
      }
    }

    if (!repairing) {
      // one line: the car list moved onto the showroom floor (number above,
      // name below each display car — see createParkedCars). Touch swaps with
      // the CYCLE button instead of 1-6 (§18) — the prompt names it, and the
      // button itself reads out the car this seat is driving.
      if (document.documentElement.classList.contains('touch-mode')) {
        hud.prompt = 'TAP CYCLE TO SWAP CARS - ' + interactName + ' TO REPAIR';
      } else {
        const swapKeys = carKeys.map((a) => prettyKeyName(binds[a].code)).join(' / ');
        const swapRange = binds.car1.code === 'Digit1' && binds.car6.code === 'Digit6'
          ? '1-6' : swapKeys;
        hud.prompt = 'PRESS ' + swapRange + ' TO SWAP CARS - '
          + interactName + ' TO REPAIR';
      }
    }
    return;
  }

  // Burger Dog: hold E to eat — fills the boost meter and adds a little fuel
  if (nearBurger) {
    if (speed > 45) {
      hud.prompt = 'STOP AT THE COUNTER';
    } else if (interact) {
      const wasFull = player.boost >= 1;
      player.boost = Math.min(1, player.boost + 0.45 * dt);
      car.fuel = Math.min(1, car.fuel + 0.10 * dt);
      if (!wasFull && player.boost >= 1 && scene.showPopup) {
        scene.showPopup('BURGER CONSUMED — HOLD ' + boostName + ' TO BOOST', local.seat);
      }
      hud.prompt = player.boost >= 1
        ? 'BOOST READY — HOLD ' + boostName
        : 'EATING... BOOST ' + Math.round(player.boost * 100) + '%';
    } else if (player.boost >= 1) {
      hud.prompt = 'BOOST READY — HOLD ' + boostName;
    } else {
      hud.prompt = 'HOLD ' + interactName + ' — EAT (FILLS BOOST)';
    }
    return;
  }

}

function updateProximity(scene, local) {
  const hud = scene.huds[local.seat];
  const p = local.player.container;
  let closest = null;
  let best = 240;
  for (const b of BUILDINGS) {
    const d = Math.hypot(p.x - b.x, p.y - b.y);
    if (d < best) {
      best = d;
      closest = b;
    }
  }
  const label = closest ? closest.label : null;
  if (label && local.lastLocation !== label) {
    local.lastLocation = label;
    showHudPopup(hud, label);
  } else if (!label) {
    local.lastLocation = null;
  }
  if (closest && closest.repair && !local.garageHintShown) {
    local.garageHintShown = true;
    // touch swaps with the CYCLE button, not number keys (§18)
    showHudPopup(hud, document.documentElement.classList.contains('touch-mode')
      ? 'TAP CYCLE TO SWAP CARS - E TO REPAIR'
      : 'PRESS 1-6 TO SWAP CARS - E TO REPAIR');
  }
}

class DustValleyScene extends Phaser.Scene {
  constructor() {
    super('dust-valley');
  }

  create() {
    generateTextures(this);

    this.state = createGameState();
    this.skids = [];
    this.projectiles = [];
    // fountain mode state (§6.2–6.5): null in free roam, else
    // { kind: 'race' | 'tag', phase } — tag carries it (the role only moves
    // on a physical hit, no round timer), race carries raceSlots / raceTotal /
    // countdown / raceResults
    this.modeInfo = null;
    this.tagIt = null;
    this.raceSlots = null;
    this.raceTotal = 0;
    this.countdown = null;
    this.raceResults = null;
    // §19 best laps: the server's records for this course, keyed
    // '<course>:<carKey>' (welcome carries them; a bestlap broadcast updates
    // one entry). Nothing is cached client-side — the server's number is the
    // only one that counts. goAtMs is the local GO clock for the HUD's live
    // lap display only (the record itself is always the server's number).
    this.bestLaps = {};
    this.goAtMs = 0;
    // §59 race laps: the room's race total, cached from all three wire sources
    // (welcome's "laps", the race-stage mode message's "laps" and the 'laps'
    // broadcast) — the HUD lap line and the fountain LAPS label read it
    this.raceLaps = 3;
    // §56 time attack: the course's top-4 board + the #1 run's splits (the
    // delta reference) — ta_info caches them, a ta_board broadcast updates
    // them. taRun is the per-seat live-run clock: {runAtMs} while the seat's
    // run is live, null when zeroed — display only, every recorded number is
    // the server's
    this.taBoard = [];
    this.taSplits = null;
    this.taRun = [null, null];

    this.cameras.main.setBounds(0, 0, WORLD.width, WORLD.height);
    this.cameras.main.setBackgroundColor('#d4a56a');
    this.cameras.main.setRoundPixels(true);
    // 1280x800 canvas at zoom 2: same visible world extent as the old
    // 640x400, one screen pixel per texture texel (RESOLUTION-PLAN.md)
    this.cameras.main.setZoom(TEX_SCALE);

    buildWorld(this);

    // race course markings (§6.4 rework): a straight marking across the road
    // at every gate instead of a ring — the line is snapped to the white edge
    // paths by js/gate-snap.js, so it touches both sides of the road and the
    // gantry (posts on the endpoints, crossbar hoisted above, drawn at depth
    // 6 in drawGantry) stands over it with the cars driving under. Hidden
    // until a race runs; the next gate for any racer pulses (updateRaceFx).
    // Gate 0 (finish / start) gets the checker band below instead of a plain
    // gold line. Each gate also gets a soft shadow strip on the road under
    // the crossbar, so the hoisted bar reads as floating.
    this.gateFx = GATE_LINES.map((ln, i) => {
      const gfx = this.add.graphics().setDepth(2).setVisible(false);
      if (i > 0) {
        gfx.lineStyle(5, 0xffe066, 0.16);          // soft halo
        gfx.lineBetween(ln.x1, ln.y1, ln.x2, ln.y2);
        gfx.lineStyle(2.5, 0xffe066, 0.85);        // crisp gold core
        gfx.lineBetween(ln.x1, ln.y1, ln.x2, ln.y2);
      }
      gfx.lineStyle(7, 0x241c12, 0.18);            // gantry shadow
      gfx.lineBetween(ln.x1, ln.y1 + 2, ln.x2, ln.y2 + 2);
      return gfx;
    });
    // checkered finish band: ~one car thick (the sprite is 22x36) spanning
    // the road width, centred on the G0 line
    this.finishBand = this.add.graphics().setDepth(2).setVisible(false);
    this.drawFinishBand();
    this.gateFinish = this.add.text(RACE_GATES[0].x, RACE_GATES[0].y - 70, 'FINISH', {
      fontFamily: 'monospace', fontSize: (9 * TEX_SCALE) + 'px', color: '#ffe066',
    }).setOrigin(0.5, 1).setDepth(3).setScale(1 / TEX_SCALE).setVisible(false);
    // the gantry layer: posts + crossbars over every gate, above the cars
    // (depth 6 vs 5) — drawGantry redraws it every frame while a race is up
    this.gateGantry = this.add.graphics().setDepth(6).setVisible(false);
    // pulsing lines marking each seat's next gate during a race (§6.4)
    this.gatePulse = this.add.graphics().setDepth(2.4);
    // §12 checkpoint pointer: red triangle texture, generated here (not in
    // textures.js, which is under WIP) so no new asset file is needed. It
    // points right (+x); updateRaceFx rotates each seat's copy towards that
    // seat's next gate. One arrow + distance readout per seat, created lazily.
    if (!this.textures.exists('cpArrow')) {
      const tex = this.textures.createCanvas('cpArrow', 30, 22);
      const c = tex.context;
      c.beginPath();
      c.moveTo(28, 11);
      c.lineTo(4, 2.5);
      c.lineTo(4, 19.5);
      c.closePath();
      c.fillStyle = '#ff3b30';
      c.strokeStyle = '#2a0f0c';
      c.lineWidth = 2.5;
      c.lineJoin = 'round';
      c.fill();
      c.stroke();
      tex.refresh();
    }
    this.cpPointers = [];
    this.goFlash = 0;

    // §14 DANCE strobe: a soft radial glow over the fountain basin, generated
    // here (same reason as cpArrow — no new asset file) and tinted per frame
    // by the colour cycle. Hidden until a dance is up.
    if (!this.textures.exists('danceGlow')) {
      const size = 128;
      const tex = this.textures.createCanvas('danceGlow', size, size);
      const c = tex.context;
      const grad = c.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
      grad.addColorStop(0, 'rgba(255,255,255,0.95)');
      grad.addColorStop(0.35, 'rgba(255,255,255,0.4)');
      grad.addColorStop(1, 'rgba(255,255,255,0)');
      c.fillStyle = grad;
      c.fillRect(0, 0, size, size);
      tex.refresh();
    }
    this.danceGlow = this.add.image(FOUNTAIN.x, FOUNTAIN.y, 'danceGlow')
      .setDepth(6).setBlendMode(Phaser.BlendModes.ADD).setVisible(false);

    // warm golden-hour wash over the world, under the HUD. One rect per seat
    // viewport: camera zoom pivots about each viewport's centre, so a single
    // rect cannot cover both halves in 2P (B is placed by layoutSplit when
    // seat 2 comes online).
    this.washA = this.add.rectangle(GAME_WIDTH / 2, GAME_HEIGHT / 2, VIEW_W, VIEW_H, 0xffb066, 0.05)
      .setScrollFactor(0).setDepth(50).setBlendMode(Phaser.BlendModes.ADD);
    this.washB = this.add.rectangle(0, 0, VIEW_W, VIEW_H, 0xffb066, 0.05)
      .setScrollFactor(0).setDepth(50).setBlendMode(Phaser.BlendModes.ADD).setVisible(false);

    this.dust = this.add.particles(0, 0, 'dust', {
      lifespan: 450,
      speed: { min: 12, max: 55 },
      angle: { min: 0, max: 360 },
      scale: { start: 1, end: 0 },
      alpha: { start: 0.7, end: 0 },
      quantity: 1,
      frequency: -1,
    }).setDepth(9);

    // out-of-fuel exhaust: depth 11, over the cars (10) — the baked 3D
    // silhouettes fill their whole sprite grid, so smoke emitted under them
    // at ground level stays hidden inside the car body
    this.smoke = this.add.particles(0, 0, 'dust', {
      lifespan: 850,
      speed: { min: 8, max: 28 },
      angle: { min: 250, max: 290 },
      scale: { start: 1.4, end: 0 },
      alpha: { start: 0.45, end: 0 },
      tint: 0x3d332a,
      quantity: 1,
      frequency: -1,
    }).setDepth(11);

    // boost thrusters: flame burst trailing behind the car, tinted per car so
    // every roster colour leaves a trail of its own. scene.flames stays the
    // stock orange/red burst (shell projectiles trail from it); flameFor(color)
    // lazily caches one tinted emitter per car colour.
    const flameConfig = (tints) => ({
      lifespan: 260,
      speed: { min: 25, max: 75 },
      angle: { min: 0, max: 360 },
      scale: { start: 1.1, end: 0 },
      alpha: { start: 0.95, end: 0 },
      tint: tints,
      blendMode: 'ADD',
      quantity: 1,
      frequency: -1,
    });

    // §44 particle bloom: paired "halo twin" emitters. A true bloom pass is
    // off the table — emitter-level post FX leaks an FBO push when the
    // emitter idles (§40 research, still true in Phaser 3.90), and a
    // scene-level luminance threshold would catch the near-white road lines
    // (0xe9e7de ≈ 0.90 luma) as readily as the flames. So the glow is
    // authored instead: every flame/blast emission also fires a soft radial
    // halo — the danceGlow gradient, ADD-blended, bigger, slower and
    // fainter than its core. Zero FBOs, zero pipelines, zero idle cost
    // (an idle emitter is free), and it works under both renderers, the
    // same technique as §42's baked sign halos. The wrapper sits on
    // emitParticleAt, so every call site — local, AI, the plasma trail and
    // the net crash relays — gets the twin for free; the DVBLOOM check
    // runs at emit time, so the pause-menu toggle is live with no rebuild
    // and nothing is ever disposed. FX no longer silences the halos.
    const haloConfig = (tints) => ({
      lifespan: 320,
      speed: { min: 10, max: 45 },
      angle: { min: 0, max: 360 },
      scale: { start: 0.18, end: 0 },
      alpha: { start: 0.4, end: 0 },
      tint: tints,
      blendMode: 'ADD',
      quantity: 1,
      frequency: -1,
    });
    const blastHaloConfig = {
      lifespan: 560,
      speed: { min: 20, max: 80 },
      angle: { min: 0, max: 360 },
      scale: { start: 0.28, end: 0 },
      alpha: { start: 0.45, end: 0 },
      tint: [0xffd24a, 0xffa03a, 0xff5a2a],
      blendMode: 'ADD',
      quantity: 1,
      frequency: -1,
    };
    this.bloomTwins = [];
    const bloomOn = () => !!(window.DVBLOOM && DVBLOOM.enabled());
    const addHaloTwin = (emitter, cfg) => {
      const twin = this.add.particles(0, 0, 'danceGlow', cfg).setDepth(emitter.depth);
      this.bloomTwins.push(twin);
      // §47: the width-scaling burst helper scales the twin's particle size
      // alongside the main emitter's, so a halo never outlives its burst
      emitter.haloTwin = twin;
      const base = emitter.emitParticleAt;
      emitter.emitParticleAt = function (x, y, count) {
        const particle = base.call(emitter, x, y, count);
        if (bloomOn()) twin.emitParticleAt(x, y, count);
        return particle;
      };
      return twin;
    };

    this.flames = this.add.particles(0, 0, 'dust', flameConfig([0xffa03a, 0xff6a2a, 0xd43f2f])).setDepth(9);
    addHaloTwin(this.flames, haloConfig([0xffa03a, 0xff6a2a, 0xd43f2f]));
    this.flameCache = new Map();
    this.flameFor = (color) => {
      if (!color) return this.flames;
      let emitter = this.flameCache.get(color);
      if (!emitter) {
        const tints = flameTints(color);
        emitter = this.add.particles(0, 0, 'dust', flameConfig(tints)).setDepth(9);
        addHaloTwin(emitter, haloConfig(tints));
        this.flameCache.set(color, emitter);
      }
      return emitter;
    };

    // heavy damage: five times the smoke, blown out in all directions.
    // Depth 11, over the cars (10) — the smoke is emitted 15 px behind the
    // centre, inside the baked 3D car's silhouette, so at ground level (9)
    // the plume hid under the car body instead of rising over it
    this.damageSmoke = this.add.particles(0, 0, 'dust', {
      lifespan: 750,
      speed: { min: 25, max: 90 },
      angle: { min: 0, max: 360 },
      scale: { start: 1.3, end: 0 },
      alpha: { start: 0.6, end: 0 },
      tint: 0x3d332a,
      quantity: 1,
      frequency: -1,
    }).setDepth(11);

    // crash burst: dust/debris kicked out of the impact point
    this.crashBurst = this.add.particles(0, 0, 'dust', {
      lifespan: 420,
      speed: { min: 40, max: 130 },
      angle: { min: 0, max: 360 },
      scale: { start: 1.5, end: 0 },
      alpha: { start: 0.9, end: 0 },
      tint: 0xc8a878,
      quantity: 1,
      frequency: -1,
      // §47: depth 11, over the cars (10) — the old ground-level 9 hid the
      // whole impact effect under the car body it belonged to
    }).setDepth(11);

    // cannon blast (§6.6): hot orange spark burst at the explosion point
    this.blastBurst = this.add.particles(0, 0, 'dust', {
      lifespan: 500,
      speed: { min: 60, max: 190 },
      angle: { min: 0, max: 360 },
      scale: { start: 1.6, end: 0 },
      alpha: { start: 1, end: 0 },
      tint: [0xffd24a, 0xffa03a, 0xff5a2a],
      blendMode: 'ADD',
      quantity: 1,
      frequency: -1,
      // §47: same lift over the cars as the crash burst
    }).setDepth(11);
    // §44: the blast gets its own wider halo (the flame twin above covers
    // the plasma trail and the explosion's flame burst)
    addHaloTwin(this.blastBurst, blastHaloConfig);

    // gust surge (§7): pale lavender wind streaks fanning out ahead of
    // Sparkle while the 0.4 s ability window is up
    this.gustStreaks = this.add.particles(0, 0, 'dust', {
      lifespan: 300,
      speed: { min: 90, max: 200 },
      angle: { min: 0, max: 360 },
      scale: { start: 1, end: 0 },
      alpha: { start: 0.75, end: 0 },
      tint: [0xd9b8ff, 0xc9a6f5, 0xeadcff],
      blendMode: 'ADD',
      quantity: 1,
      frequency: -1,
    }).setDepth(9);

    // fountain shimmer: soft blue sparkles rising off the water (§6.1)
    this.fountainShimmer = this.add.particles(FOUNTAIN.x, FOUNTAIN.y, 'dust', {
      lifespan: 900,
      speed: { min: 3, max: 12 },
      angle: { min: 250, max: 290 },
      scale: { start: 0.7, end: 0 },
      alpha: { start: 0.5, end: 0 },
      tint: 0xaad8ee,
      blendMode: 'ADD',
      frequency: 130,
      emitZone: { type: 'random', source: new Phaser.Geom.Circle(0, 0, 26), quantity: 1 },
    }).setDepth(9);

    // ---- §39 desert-noir ambient layer (all FX-gated; js/fx.js + applyFx) ----

    // wind dust: motes drifting along the sun-rake wind direction through
    // each seat's camera view — emitted per seat in updateAmbient, so 2P
    // gets both halves for free
    this.windDust = this.add.particles(0, 0, 'dust', {
      lifespan: 700,
      speed: { min: 22, max: 42 },
      // the wind blows down-and-right (SUN_WIND, ~71° in screen degrees);
      // a narrow fan around it reads as wind, not random sparkle
      angle: { min: 55, max: 88 },
      scale: { start: 0.5, end: 0 },
      alpha: { start: 0.32, end: 0 },
      tint: 0xd4a56a,
      quantity: 1,
      frequency: -1,
    }).setDepth(9);

    // exhaust puff: faint grit off the tailpipe — slow and visible at idle,
    // quick at speed (emit rate set in cars.js carEffects)
    this.exhaustPuff = this.add.particles(0, 0, 'dust', {
      lifespan: 380,
      speed: { min: 10, max: 26 },
      angle: { min: 0, max: 360 },
      scale: { start: 0.55, end: 0 },
      alpha: { start: 0.4, end: 0 },
      tint: 0xcbb28a,
      quantity: 1,
      frequency: -1,
    }).setDepth(9);

    // speed streaks: short slashes shed off each side of a car past ~60% of
    // top speed. One graphics object per seat, redrawn in updateAmbient.
    // Each live streak re-anchors to the car's position every frame so it
    // hugs the car's flank, but its direction is frozen at emission: a
    // turning car carries the slashes along without spinning them around
    // its own axis. Depth 10.5 — above the cars (10) so the slashes read
    // against the body, below the dusk veil (11.5).
    this.speedLines = [
      this.add.graphics().setDepth(10.5),
      this.add.graphics().setDepth(10.5),
    ];
    this.speedStreaks = [[], []]; // per seat: at most one streak per side

    // crash flash pool: the danceGlow radial, ADD-blended and warm-tinted —
    // a bounded set of images recycled by spawnFlash() (cars.js crash() and
    // the onNetCrash bystander relay)
    this.flashPool = [];

    // §42 town life: neon signs, streetlamps, doorway spills — static art
    // built once, before the DVFX wiring below so applyFx() can hide it
    this.dayTime = DAY_START_HOUR;
    this.buildTownLife();

    // §39 quality switch wiring: pause-menu button (live toggle) + ?fx= URL
    // override + localStorage persistence. applyFx handles the static layer;
    // the per-frame emitters consult DVFX.enabled() at their emit sites;
    // syncPostFx builds/gates the §40 shader stack.
    if (window.DVFX) {
      const pauseFx = document.getElementById('pauseFx');
      const pauseBloom = document.getElementById('pauseBloom');
      const syncFxBtn = () => {
        if (pauseFx) pauseFx.textContent = DVFX.enabled() ? 'FX: ON' : 'FX: OFF';
      };
      // §44 addendum: BLOOM stands alone from FX and gates every glow in
      // the scene. Its button is always available (FX no longer hides it),
      // and flipping FX never changes the bloom state or its label.
      const syncBloomBtn = () => {
        if (!pauseBloom || !window.DVBLOOM) return;
        pauseBloom.classList.remove('hidden');
        pauseBloom.textContent = DVBLOOM.enabled() ? 'BLOOM: ON' : 'BLOOM: OFF';
      };
      syncFxBtn();
      if (window.DVBLOOM) {
        syncBloomBtn();
        if (pauseBloom) pauseBloom.addEventListener('click', () => DVBLOOM.toggle());
        DVBLOOM.onChange((on) => { this.applyBloom(on); syncBloomBtn(); });
      }
      if (pauseFx) pauseFx.addEventListener('click', () => DVFX.toggle());
      DVFX.onChange((on) => {
        this.applyFx(on); this.syncPostFx(); syncFxBtn();
      });
      this.applyFx();
      this.applyBloom();
    }

    this.traffic = createTraffic(this);
    this.parked = createParkedCars(this);
    this.remotes = createRemoteManager(this);
    this.multiplayer = false;
    this.onlineInfo = [null, null]; // per-seat connection info
    this.locals = [];
    this.huds = [];
    this.cam2 = null;
    this.splitMode = false;

    // §40: build the post-FX stack now if WebGL + FX are both on; the
    // onChange wiring above re-runs syncPostFx on every later toggle
    this.syncPostFx();

    // seat 1 always exists; seat 2 is added when the join panel picks 2 players
    this.enableSeat(0);
    this.cameras.main.startFollow(this.locals[0].player.container, true, 0.12, 0.12);

    this.showPopup = (msg, seat) => {
      const hud = this.huds[seat || 0];
      if (hud) showHudPopup(hud, msg);
    };
    this.cameraFor = (seat) => (seat === 1 && this.cam2 ? this.cam2 : this.cameras.main);

    DustKeys.onEdge('mute', () => {
      if (!window.DustAudio) return;
      const muted = DustAudio.toggleMute();
      this.showPopup(muted ? 'SOUND OFF' : 'SOUND ON', 0);
    });

    this.input.keyboard.on('keydown', (event) => {
      const active = document.activeElement;
      if (active && (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA')) return;
      if (!window.DustAudio) return;
      if (event.code !== 'NumpadAdd' && event.code !== 'NumpadSubtract') return;
      const delta = event.code === 'NumpadAdd' ? 0.1 : -0.1;
      const wasMuted = DustAudio.muted;
      const volume = DustAudio.changeVolume(delta);
      if (wasMuted && volume > 0) DustAudio.setMuted(false);
      if (this.showPopup) this.showPopup('VOLUME ' + Math.round(volume * 100) + '%');
    });

    // ---- title overlay ----
    // scrollFactor-0 objects render viewport-relative, and camera zoom pivots
    // about each camera's viewport centre: a centred object placed at a
    // camera's viewport centre lands there at any zoom. In 2P each camera
    // gets its own copy (A = seat 1, B = seat 2); the other camera ignores it.
    // Panels are drawn at 480x360 logical px (textures.js) and carry scale
    // 1/TEX_SCALE so zoom 2 lands them 1:1; layoutSplit shrinks them to seat
    // width in 2P. The dim rect spans the full 640x400 layout -- zoom doubles
    // it past each viewport's edges, which the camera clips.
    this.titleDimA = this.add.rectangle(GAME_WIDTH / 2, GAME_HEIGHT / 2, VIEW_W, VIEW_H, 0x0e0b08, 0.35)
      .setScrollFactor(0).setDepth(400);
    this.titleDimB = this.add.rectangle(0, 0, VIEW_W, VIEW_H, 0x0e0b08, 0.35)
      .setScrollFactor(0).setDepth(400).setVisible(false);
    this.titleImgA = this.add.image(GAME_WIDTH / 2, GAME_HEIGHT / 2, 'title')
      .setScrollFactor(0).setDepth(401).setScale(1 / TEX_SCALE);
    this.titleImgB = this.add.image(0, 0, 'title')
      .setScrollFactor(0).setDepth(401).setScale(1 / TEX_SCALE).setVisible(false);
    this.titleObjects = [this.titleDimA, this.titleDimB, this.titleImgA, this.titleImgB];

    // ---- pause overlay ----
    this.pauseDimA = this.add.rectangle(GAME_WIDTH / 2, GAME_HEIGHT / 2, VIEW_W, VIEW_H, 0x0e0b08, 0.6)
      .setScrollFactor(0).setDepth(410).setVisible(false);
    this.pauseDimB = this.add.rectangle(0, 0, VIEW_W, VIEW_H, 0x0e0b08, 0.6)
      .setScrollFactor(0).setDepth(410).setVisible(false);
    this.pauseImgA = this.add.image(GAME_WIDTH / 2, GAME_HEIGHT / 2, 'pause')
      .setScrollFactor(0).setDepth(411).setScale(1 / TEX_SCALE).setVisible(false);
    this.pauseImgB = this.add.image(0, 0, 'pause')
      .setScrollFactor(0).setDepth(411).setScale(1 / TEX_SCALE).setVisible(false);
    this.pauseObjects = [this.pauseDimA, this.pauseDimB, this.pauseImgA, this.pauseImgB];

    this.input.keyboard.on('keydown-ENTER', () => {
      if (this.state.mode === 'title' && !joinOverlayOpen()) this.startGame();
    });
    this.input.keyboard.on('keydown-SPACE', () => {
      if (this.state.mode === 'title' && !joinOverlayOpen()) this.startGame();
    });
    this.input.keyboard.on('keydown-ESC', () => this.togglePause());
  }

  bindNetwork(seat) {
    const net = seat === 0 ? window.DustNet : window.DustNet2;
    net.on('welcome', (msg) => this.onNetWelcome(seat, msg));
    // one shared remote manager: only seat 1's connection feeds snapshots,
    // so the world isn't applied twice in split-screen
    if (seat === 0) net.on('snapshot', (msg) => this.remotes.applySnapshot(msg));
    net.on('online', (info) => {
      this.onlineInfo[seat] = info && info.connected
        ? { online: info.online, max: info.max, connected: true }
        : (this.multiplayer ? { online: 0, max: info ? info.max : 10, connected: false } : null);
    });
    net.on('hit', (msg) => this.onNetHit(seat, msg));
    net.on('crash', (msg) => this.onNetCrash(seat, msg));
    // §50: 'bump' and 'spin' are no longer consumed — the server's sim
    // resolves every contact and the interpolated snapshot carries the
    // outcome (the server still emits the messages; this client ignores
    // them). Cannon blasts ARE consumed: the server broadcasts {x, y, seat}
    // to every joined seat including the shooter, so in split-screen both
    // connections would deliver the same blast — register on seat 0 only
    // (same rule as snapshots). The gust (§7) has no relay: offline clients
    // derive the wind corridor from the synced ab/car/heading state.
    if (seat === 0) net.on('blast', (msg) => this.onNetBlast(msg));
    // cannon shells are cosmetic sync (§6.6): the shooter's sim owns the
    // flight and the burst; every other client just draws the shell in transit
    // §50: no 'shot' relay any more — the server's snapshot carries the
    // projectile rows and remote.js renders them for every seat
    // fountain mode events (§6.2–6.5): scene-wide state, one handler each —
    // seat 0's connection is canonical, both seats see the same broadcasts
    if (seat === 0) {
      net.on('mode', (msg) => this.onNetMode(msg));
      net.on('stage', (msg) => this.onNetStage(msg));
      net.on('countdown', (msg) => this.onNetCountdown(msg));
      net.on('go', () => this.onNetGo());
      net.on('tagged', (msg) => this.onNetTagged(msg));
      net.on('raceEnd', (msg) => this.onNetRaceEnd(msg));
      net.on('bestlap', (msg) => this.onNetBestlap(msg));
      net.on('modeEnd', (msg) => this.onNetModeEnd(msg));
      net.on('laps', (msg) => this.onNetLaps(msg));
      // §56: the board messages are room-wide — seat 0's connection is
      // canonical for the shared scene state (same rule as mode/stage)
      net.on('ta_info', (msg) => this.onNetTaInfo(msg));
      net.on('ta_board', (msg) => this.onNetTaBoard(msg));
    }
    // §56: the run stream (ta_run/ta_split/ta_finish) rides the driver's own
    // connection — in online split-screen either seat may drive, so both
    // connections carry per-seat handlers
    net.on('ta_run', (msg) => this.onNetTaRun(seat, msg));
    net.on('ta_split', (msg) => this.onNetTaSplit(seat, msg));
    net.on('ta_finish', (msg) => this.onNetTaFinish(seat, msg));
    // §60: the enrollment answer rides the asker's own connection too —
    // either seat may press E, so both connections carry the handler
    net.on('race_enter_ack', (msg) => this.onNetRaceEnterAck(seat, msg));
    net.on('offline', () => this.onNetOffline(seat));
    if (seat === 0) net.on('offline-mode', () => this.enterOfflineMode());
    // admin channel (§16): the marshal dock handles admin_ack/admin_error/
    // admin_note (js/admin.js); this seat applies state directives —
    // admin_apply writes the roster + car position, force_drive flips the
    // driver mode the way the bind panel's cycle button would
    net.on('admin-message', (msg) => this.onAdminMessage(seat, msg));
  }

  onAdminMessage(seat, msg) {
    const local = this.locals[seat];
    if (!local) return;
    if (msg.t === 'admin_apply') {
      const roster = local.roster;
      if (!roster) return;
      // fuel/damage/boost live on the roster entry for the seat's car; the
      // marshal may have set any of them, so clamp whatever arrives
      const car = roster[local.current];
      if (car) {
        if (Number.isFinite(msg.fuel)) car.fuel = Phaser.Math.Clamp(msg.fuel, 0, 1);
        if (Number.isFinite(msg.damage)) car.damage = Phaser.Math.Clamp(msg.damage, 0, 1);
        if (Number.isFinite(msg.boost)) car.boost = Phaser.Math.Clamp(msg.boost, 0, 1);
      }
      if (Number.isFinite(msg.x) && Number.isFinite(msg.y)) {
        const player = local.player;
        player.container.x = msg.x;
        player.container.y = msg.y;
        player.vx = 0;
        player.vy = 0;
      }
      return;
    }
    if (msg.t === 'force_drive') {
      const mode = msg.mode;
      if (mode !== 'manual' && mode !== 'assist' && mode !== 'kid') return;
      window.DustHandling.setMode(seat, mode);
      // keep the on-screen bind panel in step with the forced mode
      if (typeof renderBindsPanel === 'function') renderBindsPanel();
      return;
    }
  }

  onNetBlast(msg) {
    const x = Number(msg.x);
    const y = Number(msg.y);
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    // A hidden tab has its physics loop paused (rAF stopped), but the
    // WebSocket keeps delivering: skipping the FX now keeps the tab from
    // bursting a pile of stale blasts the instant it wakes. The server's
    // sim already resolved the blast — this handler is presentation only
    // (§50: no applyBlast, no knockback; the car state comes from snapshots).
    if (document.hidden) return;
    // §50: the server broadcasts every blast to ALL joined seats including
    // the shooter (registered on seat 0's connection only, so split-screen
    // delivers it exactly once), so there is no "mine" gate any more —
    // everyone, shooter included, gets the burst + boom here.
    blastBurstFx(this, x, y);
    // §13: placed like a relayed crash
    if (window.DustAudio && DustAudio.boom) {
      const pos = this.panFor(x, y);
      if (pos) DustAudio.boom(pos);
    }
  }

  // §50: the 'shot' relay is gone — the server's snapshot carries the
  // projectile rows and remote.js renders them for every seat (crack
  // included), so onNetShot has nothing left to do.

  // ------------------------------------------------- fountain mode state (§6.2–6.5)

  // {mode:'race'|'tag'|'dance', phase} — the server never sends a null mode;
  // endings come as 'modeEnd'
  onNetMode(msg) {
    if (!msg || !msg.mode) { this.onNetModeEnd(); return; }
    if (msg.mode === 'tag') {
      this.modeInfo = { kind: 'tag', phase: 'racing' };
      this.raceSlots = null;
      this.raceTotal = 0;
      this.raceResults = null;
      renderRaceResults(this);
      this.tagIt = msg.it || null;
      for (const local of this.locals) this.disarmStaging(local);
    } else if (msg.mode === 'race') {
      this.modeInfo = { kind: 'race', phase: msg.phase || 'stage' };
      this.tagIt = null;
      this.raceResults = null;
      renderRaceResults(this);
      // §59: the race-stage broadcast carries the room's race total — cached
      // for the HUD lap line even if a 'laps' message was missed (reconnect)
      if (Number.isInteger(msg.laps) && msg.laps > 0) this.raceLaps = msg.laps;
      // §38 phase-through: stage and countdown cars drive through everything
      // dynamic until GO — the server skips seat-vs-seat contacts and runs a
      // damage-only seat-vs-AI pass for the same window. The 'racing' phase
      // arrives right after 'go' and must not touch startGrace here: that is
      // onNetGo's to set (the short post-GO grace), and onNetModeEnd zeroes
      // it if the mode ends before GO.
      for (const local of this.locals) {
        if (msg.phase === 'stage' || msg.phase === 'countdown') {
          local.player.startGrace = STAGE_PHASE_GRACE;
        }
      }
      // staging slots arrive in the 'stage' message that follows; phase
      // changes here must not disturb the armed convoy drivers
    } else if (msg.mode === 'dance') {
      // §14: the fountain party — no staging, no countdown, no laps, just the
      // flag. The disco loop starts here on every client off its own clock.
      this.modeInfo = { kind: 'dance', phase: msg.phase || 'racing' };
      this.tagIt = null;
      this.raceSlots = null;
      this.raceTotal = 0;
      this.countdown = null;
      this.goFlash = 0;
      this.raceResults = null;
      renderRaceResults(this);
      for (const local of this.locals) this.disarmStaging(local);
      if (window.DustAudio) DustAudio.startMusic();
    }
    this.updateGateFx();
  }

  onNetStage(msg) {
    // §60: the slot list can be re-broadcast mid-countdown when a seat
    // enrolls — the phase rides along so the readout doesn't knock back to
    // the stage line (the countdown digit keeps its own broadcast)
    const phase = msg && msg.phase === 'countdown' ? 'countdown' : 'stage';
    this.modeInfo = { kind: 'race', phase };
    this.raceSlots = (Array.isArray(msg && msg.slots) ? msg.slots : [])
      .filter((s) => s && typeof s.id === 'string')
      .map((s) => ({
        id: s.id,
        x: Number(s.x) || 0,
        y: Number(s.y) || 0,
        heading: Number.isFinite(Number(s.heading)) ? Number(s.heading) : 0,
      }));
    this.raceTotal = this.raceSlots.length;
    this.countdown = phase === 'countdown' ? this.countdown : null;
    this.goFlash = 0;
    this.raceResults = null;
    for (const local of this.locals) local.raceTrack = null;
    renderRaceResults(this);
    for (const local of this.locals) this.armStaging(local);
    this.updateGateFx();
    if (window.DustAudio) DustAudio.blip(440, { level: 0.2, duration: 0.15 });
  }

  // §60: is this seat on the staged grid? Enrollment is opt-in and the slot
  // list is the server's roster — raceSlots survives GO (onNetGo disarms
  // staging but keeps the roster), so this also answers "in the race" for
  // the HUD's POS line. Offline seats have no playerId: never enrolled.
  isRaceEnrolled(local) {
    const id = local && local.net && local.net.playerId;
    if (!id) return false;
    return (this.raceSlots || []).some((s) => s && s.id === id);
  }

  // §60: the server's answer to this seat's race_enter. A refusal pops the
  // reason (not staging / already started / grid full); success needs no
  // action here — the stage re-broadcast that follows arms the convoy.
  onNetRaceEnterAck(seat, msg) {
    if (!msg || !msg.ok) {
      const reason = String((msg && msg.reason) || 'CANNOT JOIN');
      if (this.showPopup) this.showPopup(reason, seat);
      if (window.DustAudio) DustAudio.blip(300, { level: 0.2, duration: 0.15 });
      return;
    }
    if (window.DustAudio) DustAudio.blip(740, { level: 0.25, duration: 0.12 });
  }

  onNetCountdown(msg) {
    const n = Number(msg && msg.n);
    if (!Number.isFinite(n) || n < 1 || n > 3) return;
    if (this.modeInfo && this.modeInfo.kind === 'race') this.modeInfo.phase = 'countdown';
    this.countdown = n;
    if (window.DustAudio) DustAudio.blip(660, { level: 0.3, duration: 0.12 });
  }

  onNetGo() {
    this.countdown = null;
    this.goFlash = 1.2;
    // §19: the local GO clock — drives the HUD's live lap display only; the
    // lap RECORD is the server's number (p.lap_at, measured gate to gate)
    this.goAtMs = performance.now();
    if (this.modeInfo && this.modeInfo.kind === 'race') this.modeInfo.phase = 'racing';
    for (const local of this.locals) {
      this.disarmStaging(local);
      // race-start grace: for START_GRACE seconds the car phases through
      // everything dynamic — the packed grid drives off clean instead of
      // grinding each other apart until it can move (walls stay solid; the
      // server skips resolve_contacts for the same window)
      local.player.startGrace = START_GRACE;
      // fresh gate tracking for this race: the server reports gate=1/lap=1
      // for the grid, which must seed silently rather than beep as a pass
      local.raceTrack = null;
    }
    this.updateGateFx();
    if (window.DustAudio) DustAudio.blip(990, { level: 0.4, duration: 0.35 });
  }

  onNetTagged(msg) {
    if (!this.modeInfo || this.modeInfo.kind !== 'tag') return;
    const to = msg && msg.to;
    this.tagIt = to || null;
    const seat = this.locals.findIndex((l) => l.net && l.net.playerId === to);
    if (window.DustAudio) {
      DustAudio.blip(seat >= 0 ? 880 : 300, { level: 0.25, duration: 0.18 });
    }
    if (seat >= 0 && this.showPopup) this.showPopup('YOU ARE IT', seat);
  }

  // §19: a lap beat the room record — fold it in and tell everyone. The
  // number is the server's; the popup is just the messenger.
  onNetBestlap(msg) {
    const course = String((msg && msg.course) || '');
    const car = String((msg && msg.car) || '');
    const ms = Number(msg && msg.ms) || 0;
    if (!course || !car || ms <= 0) return;
    this.bestLaps[course + ':' + car] = {
      ms, name: String((msg && msg.name) || ''),
    };
    if (this.showPopup) {
      this.showPopup('NEW BEST LAP — ' + fmtLapMs(ms) +
        (msg.name ? ' · ' + String(msg.name).toUpperCase() : ''));
    }
    if (window.DustAudio) DustAudio.blip(880, { level: 0.3, duration: 0.22 });
  }

  // §59: the room's race total changed at the fountain — cache it for the HUD
  // lap line and re-render the touch panel so the LAPS label updates live (the
  // per-frame keyboard strip reads scene.raceLaps directly)
  onNetLaps(msg) {
    if (!msg || !Number.isInteger(msg.laps) || msg.laps <= 0) return;
    this.raceLaps = msg.laps;
    renderFountainMenu(this);
  }

  // §56: the board + the #1 splits arrive on join and at every race start —
  // the widget's target, cached as shared scene state (seat 0's connection
  // only; both seats render the same board)
  onNetTaInfo(msg) {
    if (!msg) return;
    this.taBoard = Array.isArray(msg.board) ? msg.board : [];
    this.taSplits = Array.isArray(msg.splits) ? msg.splits : null;
  }

  // §56: the board moved mid-race (another driver took #1) — the cached
  // board and delta reference follow
  onNetTaBoard(msg) {
    if (!msg || !Array.isArray(msg.board)) return;
    this.taBoard = msg.board;
    this.taSplits = msg.board.length && Array.isArray(msg.board[0].splits)
      ? msg.board[0].splits : null;
  }

  // §56: the seat's run just started on the finish line — the local display
  // clock begins here (the server's number is what counts for every record)
  onNetTaRun(seat, msg) {
    if (!this.taRun) this.taRun = [null, null];
    this.taRun[seat] = { runAtMs: performance.now() };
    const h = this.huds && this.huds[seat];
    if (h) h.taFlash = null;   // the previous run's flash dies with the run
    if (window.DustAudio) DustAudio.blip(740, { level: 0.16, duration: 0.09 });
  }

  // §56: a checkpoint mid-run — the HUD's delta flash reads the latest one
  // per seat (the stream is display-only; splits live on the server)
  onNetTaSplit(seat, msg) {
    const h = this.huds && this.huds[seat];
    if (!h || !msg) return;
    h.taFlash = {
      delta: Number(msg.delta),
      label: 'CP ' + ((Number(msg.i) | 0) + 1),
      atMs: performance.now(),
    };
  }

  // §56: the seat's run closed on the line — the live clock dies with it and
  // the total's delta gets the last flash
  onNetTaFinish(seat, msg) {
    if (!this.taRun) this.taRun = [null, null];
    this.taRun[seat] = null;
    const h = this.huds && this.huds[seat];
    const delta = Number(msg && msg.delta);
    if (h && Number.isFinite(delta)) {
      h.taFlash = {
        delta,
        label: Number.isFinite(Number(msg && msg.ms))
          ? 'RUN ' + fmtLapMs(Number(msg.ms)) : 'RUN',
        atMs: performance.now(),
      };
    }
    if (window.DustAudio) {
      DustAudio.blip(Number.isFinite(delta) && delta < 0 ? 880 : 520,
        { level: 0.25, duration: 0.2 });
    }
  }

  onNetRaceEnd(msg) {
    if (!this.modeInfo || this.modeInfo.kind !== 'race') return;
    this.modeInfo.phase = 'results';
    // §56: the race is over — every seat's live run clock dies with it
    this.taRun = [null, null];
    this.raceResults = (Array.isArray(msg && msg.results) ? msg.results : [])
      .map((r) => ({
        id: r.id,
        name: (r && r.name) || '???',
        pos: Number(r && r.pos) || 0,
        fin: !!(r && r.fin),
        ft: Number(r && r.ft) || 0,
        // §19: per-lap times (ms, in order) + the PB! flag
        laps: (Array.isArray(r && r.laps) ? r.laps : [])
          .map(Number).filter((n) => n > 0),
        pb: !!(r && r.pb),
      }));
    renderRaceResults(this);
    if (window.DustAudio) DustAudio.blip(784, { level: 0.3, duration: 0.4 });
  }

  onNetModeEnd(msg) {
    this.modeInfo = null;
    this.tagIt = null;
    this.raceSlots = null;
    this.raceTotal = 0;
    this.countdown = null;
    this.goFlash = 0;
    this.goAtMs = 0;
    this.raceResults = null;
    // §56: no runs survive a mode end (raceEnd usually already zeroed them)
    this.taRun = [null, null];
    for (const local of this.locals) {
      this.disarmStaging(local);
      local.raceTrack = null;
      // §38: a mode that ended before GO (STOP during stage/countdown) must
      // not leave the phase-through window armed — the cars are solid again
      local.player.startGrace = 0;
    }
    renderRaceResults(this);
    this.updateGateFx();
    // §60: a mode that ended before GO can carry a reason — the zero-
    // enrollment abort ("NO DRIVERS JOINED") pops on every seat
    const reason = msg && typeof msg.reason === 'string' ? msg.reason : null;
    if (reason && this.showPopup) {
      for (const local of this.locals) this.showPopup(reason, local.seat);
    }
    // §14: the party's over — fade the disco loop out (strobe and roof lamps
    // follow modeInfo on the next frame)
    if (window.DustAudio) DustAudio.stopMusic();
    if (window.DustAudio) DustAudio.blip(392, { level: 0.2, duration: 0.25 });
  }

  // point this seat's staging AI at the grid slot the server assigned
  armStaging(local) {
    const id = local.net && local.net.playerId;
    const slot = id ? (this.raceSlots || []).find((s) => s.id === id) : null;
    local.staging = !!slot;
    local.stageTarget = slot ? { x: slot.x, y: slot.y, heading: slot.heading } : null;
    local.stageIndex = slot ? (this.raceSlots || []).indexOf(slot) : 0;
    local.stageStuck = 0;
    local.player.ghost = false;
    // §60: a seat that isn't on the grid must not keep a stale convoy fold —
    // sendInput replaces the player's pedals with aiCmd whenever it exists,
    // so a de-enrolled seat (mid-race RESTART) would sit frozen on its old
    // parked command until it presses E again
    if (!slot) {
      local.aiCmd = null;
      local.ai = null;
      local.aiFull = false;
    }
  }

  disarmStaging(local) {
    local.staging = false;
    local.stageTarget = null;
    local.stageStuck = 0;
    local.aiCmd = null;
    local.ai = null;
    local.aiFull = false;
    local.player.ghost = false;
  }

  // the checkered strip across the road at G0: a dark base with pale cells
  // in a checker pattern, edged in gold so it reads as the start/finish from
  // a distance (FINISH_BAND is centred on the G0 line, ~one car thick)
  drawFinishBand() {
    const g = this.finishBand;
    if (!g) return;
    g.clear();
    const b = FINISH_BAND;
    g.fillStyle(0x241c12, 1);
    g.fillRect(b.x, b.y, b.w, b.h);
    g.fillStyle(0xf2e7cf, 1);
    for (let cy = 0; cy * b.cellH < b.h; cy++) {
      for (let cx = 0; cx * b.cellW < b.w; cx++) {
        if ((cx + cy) % 2 === 0) {
          g.fillRect(b.x + cx * b.cellW, b.y + cy * b.cellH, b.cellW, b.cellH);
        }
      }
    }
    g.lineStyle(1, 0xffe066, 0.6);
    g.strokeRect(b.x, b.y, b.w, b.h);
  }

  // gate lines + checker band + FINISH sign + gantry: up for every race phase
  // except staging
  updateGateFx() {
    const info = this.modeInfo;
    const on = !!info && info.kind === 'race' && info.phase !== 'stage';
    for (const fx of this.gateFx) fx.setVisible(on);
    if (this.finishBand) this.finishBand.setVisible(on);
    this.gateFinish.setVisible(on);
    if (this.gateGantry) this.gateGantry.setVisible(on);
    if (on) this.drawGantry();
    if (!on && this.gatePulse) this.gatePulse.clear();
  }

  // §14 DANCE visuals: the fountain strobe and the red roof lamps over every
  // car. Pure client render — mode state plus the local clock, so every tab
  // paints the same beat without a sync packet. The strobe pulses on the 124
  // BPM beat (the same rate the disco loop runs at) and cycles colour slowly;
  // the lamps flash police-style at 4 Hz.
  updateDanceFx(time) {
    const dancing = !!this.modeInfo && this.modeInfo.kind === 'dance';
    const t = time / 1000;
    if (this.danceGlow) {
      this.danceGlow.setVisible(dancing);
      if (dancing) {
        const beat = t * (124 / 60);
        const pulse = 1 - (beat % 1);          // sharp attack, smooth decay
        const hue = (beat * 0.125) % 1;        // full colour cycle every 8 bars
        this.danceGlow.setScale(2.4 + pulse * 1.4);
        this.danceGlow.setAlpha(0.22 + pulse * 0.45);
        const tint = Phaser.Display.Color.HSLToColor(hue, 0.9, 0.62).color;
        this.danceGlow.setTint(tint);
        // §40: the glow pipeline's colour is a live controller field —
        // mirror the beat tint so the halo tracks the strobe
        if (this.danceGlowFx) this.danceGlowFx.color = tint;
      }
    }
    if (this.remotes) this.remotes.danceLights(dancing, t);
    // local seats get the same disco rig: 5 rays mounted exactly above the
    // car, each 2x a car length, spinning as a group and pulsing (grow/dim)
    // with the 124 BPM beat.
    const beat = t * (124 / 60);
    const pulse = dancing ? Math.pow(1 - (beat % 1), 1.35) : 0; // sharp hit, smooth decay
    for (const local of this.locals) {
      if (!local.danceRig) {
        const rig = this.add.container(0, 0).setDepth(13);
        rig.rays = [];
        rig.cores = [];
        for (let i = 0; i < 5; i++) {
          const a = (i / 5) * Math.PI * 2;
          const len = CAR_LEN * 2; // twice a regular car length
          const x2 = Math.sin(a) * len;
          const y2 = -Math.cos(a) * len;
          const ray = this.add.line(0, 0, 0, 0, x2, y2, 0xffe066, 0.85)
            .setOrigin(0, 0).setLineWidth(3, 1).setBlendMode(Phaser.BlendModes.ADD);
          const core = this.add.circle(x2 * 0.22, y2 * 0.22, 3, 0xffffff, 1)
            .setBlendMode(Phaser.BlendModes.ADD);
          rig.add([ray, core]);
          rig.rays.push(ray);
          rig.cores.push(core);
        }
        local.danceRig = rig;
      }
      const rig = local.danceRig;
      const p = local.player;
      // exactly above the car (car centre in world space)
      rig.setPosition(p.container.x, p.container.y - 22);
      rig.setVisible(dancing);
      if (!dancing) continue;
      rig.rotation = t * 2.4; // spin the whole rig
      const len = CAR_LEN * 2 * (0.45 + pulse * 0.65); // grow with the beat
      const alpha = 0.15 + pulse * 0.75;                // dim with the beat
      for (let i = 0; i < rig.rays.length; i++) {
        const a = (i / 5) * Math.PI * 2;
        const x2 = Math.sin(a) * len;
        const y2 = -Math.cos(a) * len;
        const hue = ((beat * 0.18) + i / 5) % 1;
        const tint = Phaser.Display.Color.HSLToColor(hue, 0.95, 0.68).color;
        rig.rays[i].setTo(0, 0, x2, y2).setAlpha(alpha).setStrokeStyle(2.5 + pulse * 2.5, tint, 1);
        rig.cores[i].setPosition(x2 * 0.2, y2 * 0.2).setAlpha(0.25 + pulse * 0.75).setFillStyle(tint, 1);
      }
    }
  }

  // the gantries (§6.4 rework): one post pair per gate on the snapped line's
  // endpoints (GATE_POSTS — the same boxes js/cars.js collides cars against,
  // so what you see is what blocks you) and a crossbar spanning the road
  // above them, hoisted off the ground and bobbing slowly so the structure
  // reads as something cars drive UNDER (depth 6 over the cars' 5). Finish
  // gates take the pale-gold palette, checkpoints dark bronze with a gold top
  // edge. Redrawn every frame while a race is up; posts stand on the sand
  // side of the white lines, so the drivable road — and every driveway and
  // spur mouth — stays clear.
  drawGantry() {
    const g = this.gateGantry;
    if (!g || !g.visible) return;
    g.clear();
    const bob = Math.sin(performance.now() / 1000 * 1.7) * 1.5;
    const hoist = 7 + bob;
    for (let i = 0; i < GATE_LINES.length; i++) {
      const p1 = GATE_POSTS[i * 2], p2 = GATE_POSTS[i * 2 + 1];
      if (!p1 || !p2) continue;
      const finish = RACE_GATES[i] && RACE_GATES[i].kind === 'finish';
      for (const p of [p1, p2]) {
        g.fillStyle(0x3d2c22, 1);                  // dark upright
        g.fillCircle(p.x, p.y, p.r);
        g.lineStyle(1.5, finish ? 0xfff3c4 : 0xffe066, 0.9);  // gold cap ring
        g.strokeCircle(p.x, p.y, p.r);
      }
      const y1 = p1.y - hoist, y2 = p2.y - hoist;
      g.lineStyle(2, 0x3d2c22, 1);                 // post-to-bar struts
      g.lineBetween(p1.x, p1.y - 2, p1.x, y1);
      g.lineBetween(p2.x, p2.y - 2, p2.x, y2);
      g.lineStyle(6, 0x241c12, 1);                 // bar underside
      g.lineBetween(p1.x, y1 + 1.5, p2.x, y2 + 1.5);
      g.lineStyle(4, finish ? 0xf2e7cf : 0x5a4632, 1);
      g.lineBetween(p1.x, y1, p2.x, y2);
      g.lineStyle(1.5, finish ? 0xfff3c4 : 0xffe066, 0.95);   // gold top edge
      g.lineBetween(p1.x, y1 - 2, p2.x, y2 - 2);
    }
  }

  // pulsing lines on each seat's next gate (§6.4): drawn every frame from the
  // seat's own snapshot row (seat 1 gold, seat 2 cyan). Also drives the §12
  // checkpoint pointer: a red arrow + distance readout floating ~70 px around
  // each seat's car towards that seat's next gate, hidden when the gate is
  // within ~120 px or the gate line is already fully on-screen (the pulse
  // marks it). Pointers are world-space, so each viewport's camera carries
  // its own seat's arrow; hidden whenever the race isn't running.
  updateRaceFx() {
    const g = this.gatePulse;
    if (!g) return;
    g.clear();
    const info = this.modeInfo;
    const racing = !!info && info.kind === 'race' && info.phase !== 'stage';
    const pulse = racing ? 0.5 + 0.5 * Math.sin(performance.now() / 1000 * 6) : 0;
    const cols = [0xffe066, 0x7fe0f0];
    for (let i = 0; i < this.locals.length; i++) {
      const local = this.locals[i];
      const ptr = this.cpPointer(i);
      ptr.img.setVisible(false);
      ptr.txt.setVisible(false);
      const id = local.net && local.net.playerId;
      const row = racing && id && this.remotes ? this.remotes.row(id) : null;
      if (!row || row.fin) continue;
      const gi = row.gate | 0;
      const ln = GATE_LINES[gi];
      if (ln) {
        g.lineStyle(5, cols[i] || cols[0], 0.18 + 0.3 * pulse);
        g.lineBetween(ln.x1, ln.y1, ln.x2, ln.y2);
        g.lineStyle(2, cols[i] || cols[0], 0.45 + 0.5 * pulse);
        g.lineBetween(ln.x1, ln.y1, ln.x2, ln.y2);
      }
      // §12: the pointer aims at the GATE POINT (where the editor places the
      // gate), not the snapped line's midpoint — the snap pulls corner lines'
      // centres off the point, and the arrow should lead drivers to the gate
      // itself, the thing the server credits the crossing at
      const c = local.player.container;
      const gx = RACE_GATES[gi].x;
      const gy = RACE_GATES[gi].y;
      const dx = gx - c.x;
      const dy = gy - c.y;
      const dist = Math.hypot(dx, dy);
      if (dist < 120) continue;
      if (ln && this.lineInView(this.cameraFor(i), ln)) continue;
      const ang = Math.atan2(dy, dx);
      const ax = c.x + Math.cos(ang) * 70;
      const ay = c.y + Math.sin(ang) * 70;
      ptr.img.setPosition(ax, ay).setRotation(ang).setVisible(true);
      ptr.txt.setPosition(ax, ay + 15).setText(String(Math.round(dist)))
        .setVisible(true);
    }
  }

  // §12: a seat's arrow sprite + distance readout, created on first need.
  // Depth 6 sits above the cars (5) and below the wash / HUD.
  cpPointer(i) {
    if (!this.cpPointers) this.cpPointers = [];
    let ptr = this.cpPointers[i];
    if (!ptr) {
      const img = this.add.image(0, 0, 'cpArrow').setDepth(6).setVisible(false);
      const txt = this.add.text(0, 0, '', {
        fontFamily: 'monospace', fontSize: (8 * TEX_SCALE) + 'px',
        color: '#ffffff', stroke: '#2a0f0c',
        strokeThickness: Math.round(2 * TEX_SCALE),
      }).setOrigin(0.5, 0).setDepth(6).setScale(1 / TEX_SCALE).setVisible(false);
      ptr = this.cpPointers[i] = { img, txt };
    }
    return ptr;
  }

  // §12: is a gate line fully inside a camera's world view? Both endpoints
  // must be in bounds (a straight segment between two in-bounds points stays
  // in bounds); the margin covers the line's stroke width.
  lineInView(cam, ln) {
    const wv = cam.worldView;
    const m = 8;
    return wv.x - m <= ln.x1 && ln.x1 <= wv.right + m &&
           wv.y - m <= ln.y1 && ln.y1 <= wv.bottom + m &&
           wv.x - m <= ln.x2 && ln.x2 <= wv.right + m &&
           wv.y - m <= ln.y2 && ln.y2 <= wv.bottom + m;
  }

  // checkpoint / finish audio (§6.4): each seat's gate progress is tracked
  // from its server row. The first sight of a race is seeded silently — the
  // server parks the grid inside gate 0's radius and reports gate=1, which
  // would otherwise read as a false 0->1 pass at GO. From there: a gate
  // advance with the lap unchanged is a checkpoint (short blip); a lap
  // increase is the finish line (fanfare). The track is keyed to the seat's
  // player id and reset at staging/GO, so a stale track (previous race, or a
  // reconnect under a new id) re-seeds silently instead of false-beeping.
  updateRaceBeeps() {
    const info = this.modeInfo;
    if (!info || info.kind !== 'race' || info.phase !== 'racing') return;
    if (!this.remotes) return;
    for (const local of this.locals) {
      const id = local.net && local.net.playerId;
      if (!id) continue;
      const row = this.remotes.row(id);
      if (!row) continue;
      const gate = row.gate | 0;
      const lap = row.lap | 0;
      let track = local.raceTrack;
      if (!track || track.id !== id) {
        local.raceTrack = { id, gate, lap };
        continue;
      }
      if (gate === track.gate && lap === track.lap) continue;
      if (lap > track.lap) {
        // crossed the finish line: one more lap done (or the race ended)
        if (window.DustAudio) DustAudio.finish();
      } else if (gate !== track.gate) {
        // passed an intermediate gate: checkpoint blip
        if (window.DustAudio) DustAudio.blip(587, { level: 0.22, duration: 0.09 });
      }
      track.gate = gate;
      track.lap = lap;
    }
  }

  // add local seat 2 (split-screen). Called by the join panel before it
  // connects; 2 -> 1 needs a page reload, so downgrades are ignored.
  setLocalPlayers(count) {
    if (count >= 2) {
      if (this.locals.length >= 2) return;
      this.enableSeat(1);
    } else if (this.locals.length >= 2) {
      return;
    }
    this.layoutSplit();
  }

  enableSeat(seat) {
    const local = createLocal(this, seat);
    local.net = seat === 0 ? window.DustNet : window.DustNet2;
    this.locals.push(local);
    createPlayer(this, local);
    // input goes through the keybind manager: actions are polled every frame
    // (local.input.down/pressed), so rebinding, split-screen and touch can
    // all reuse the same call sites
    local.input = DustKeys.makeInput(seat);
    const hud = createHud(this, seat, this.locals.length >= 2);
    this.huds[seat] = hud;
    setHudVisible(hud, false);
    this.bindNetwork(seat);
    // ?jitter=1 drives the frame/snapshot judder sampler (js/jitter.js) for
    // seat 0 only — normal play never starts it
    if (seat === 0 && window.DustJitter &&
        new URLSearchParams(location.search).has('jitter')) {
      window.DustJitter.start(this, local.net);
    }
    return local;
  }

  // 2P layout: side-by-side 320x400 viewports, compact HUDs, cross-ignored
  // overlay copies. Runs once, when seat 2 comes online.
  // Seat 0 (P1, the arrow-key player — arrows sit on the keyboard's right
  // side) owns the RIGHT half; seat 1 (P2, WASD) the left. §24.
  layoutSplit() {
    const two = this.locals.length >= 2;
    const main = this.cameras.main;
    const half = GAME_WIDTH / 2;

    if (two) {
      main.setViewport(half, 0, half, GAME_HEIGHT);
      if (!this.cam2) {
        this.cam2 = this.cameras.add(0, 0, half, GAME_HEIGHT);
        this.cam2.name = 'seat-2';
        this.cam2.setZoom(TEX_SCALE);
        // §40: grade + vignette for the new camera (no-op until the stack
        // exists — a late FX toggle builds both cameras in buildPostFx)
        this.attachCameraPostFx(this.cam2);
      } else {
        this.cam2.setViewport(0, 0, half, GAME_HEIGHT);
      }
      this.cam2.setBounds(0, 0, WORLD.width, WORLD.height);
      this.cam2.setBackgroundColor('#d4a56a');
      this.cam2.setRoundPixels(true);
      if (!this._cam2Followed) {
        this.cam2.startFollow(this.locals[1].player.container, true, 0.12, 0.12);
        this._cam2Followed = true;
      }
    } else {
      main.setViewport(0, 0, GAME_WIDTH, GAME_HEIGHT);
    }

    // rebuild the HUDs once the seat count changes (1P HUD has a minimap,
    // 2P HUDs are compact)
    if (two !== this.splitMode || !this.huds[0]) {
      for (const hud of this.huds) {
        if (!hud) continue;
        for (const o of hud.objects) o.destroy();
      }
      this.huds = [];
      for (const local of this.locals) {
        const hud = createHud(this, local.seat, two);
        this.huds[local.seat] = hud;
      }
      this.splitMode = two;
    }

    // §40: re-aim each camera's vignette at its own viewport half
    this.refreshVignettes();

    // §41: seat 2's veil comes online with the second camera, and each
    // camera cross-ignores the other seat's veil (the washA/washB pattern —
    // ignore() sets entry.cameraFilter, so the bit survives re-joins)
    this.syncDuskVisibility();
    if (two && this.duskRTs) {
      main.ignore([this.duskRTs[1]]);
      this.cam2.ignore([this.duskRTs[0]]);
    }

    if (!two) return;

    // cross-hiding: each camera ignores the other seat's HUD and overlay copy
    main.ignore(this.huds[1].objects);
    main.ignore([this.titleImgB, this.pauseImgB, this.titleDimB, this.pauseDimB, this.washB]);
    this.cam2.ignore(this.huds[0].objects);
    this.cam2.ignore([this.titleImgA, this.pauseImgA, this.titleDimA, this.pauseDimA, this.washA]);

    // The zoom pivot is each camera's own viewport centre and the viewport's
    // canvas offset lands after scaling, so both overlay copies share the
    // seat-1 local centre (half/2, GAME_HEIGHT/2): each camera renders that
    // position at its own viewport centre, and the ignore lists pick the owner.
    // Panels shrink from the 480 logical px they are drawn at to the 320
    // layout px seat width.
    const cx = half / 2, cy = GAME_HEIGHT / 2;
    const ovScale = (half / 2) / (480 * TEX_SCALE);
    for (const img of [this.titleImgA, this.pauseImgA]) {
      img.setPosition(cx, cy).setScale(ovScale);
    }
    for (const img of [this.titleImgB, this.pauseImgB]) {
      img.setPosition(cx, cy).setScale(ovScale);
    }
    // mirror the A copies' visibility: mode handlers (startGame, togglePause)
    // own it, and seat 2 joining mid-title or mid-pause must not stray the
    // overlay into the fresh viewport
    this.titleImgB.setVisible(this.titleImgA.visible);
    this.pauseImgB.setVisible(this.pauseImgA.visible);
    this.titleDimA.setPosition(cx, cy);
    this.pauseDimA.setPosition(cx, cy);
    this.washA.setPosition(cx, cy);
    this.titleDimB.setPosition(cx, cy).setVisible(this.titleDimA.visible);
    this.pauseDimB.setPosition(cx, cy).setVisible(this.pauseDimA.visible);
    this.washB.setPosition(cx, cy).setVisible(this.washA.visible);
  }

  onNetWelcome(seat, msg) {
    const local = this.locals[seat];
    if (!local) return;
    const wasMultiplayer = this.multiplayer;
    this.multiplayer = true;
    this.state.multiplayer = true;

    const firstJoin = !local.netJoinedOnce;
    local.netJoinedOnce = true;

    let index = local.roster.findIndex((car) => car.key === msg.car);
    if (index < 0) index = 0;

    // fresh tanks and straight panels on the first join of this page load
    if (firstJoin) {
      for (const car of local.roster) {
        car.fuel = 1;
        car.damage = 0;
      }
    }
    switchCar(this, local, index);
    if (firstJoin && local.net) local.net.setCar(local.roster[index].key);

    const spawn = msg.spawn || { x: seat === 0 ? 500 : 560, y: 400, heading: Math.PI / 2 };
    const player = local.player;
    player.container.x = spawn.x;
    player.container.y = spawn.y;
    player.heading = spawn.heading;
    player.container.rotation = spawn.heading;
    player.vx = 0;
    player.vy = 0;
    player.speed = 0;
    player.crashCooldown = 0.6;
    player.towTimer = 0;

    // the server drives AI in multiplayer; hide the local set
    for (const ai of this.traffic) ai.container.setVisible(false);

    // §50: the remote manager derives the local-seat ids itself from
    // scene.locals (each seat's net.playerId) — no id list to hand over
    this.remotes.applyWelcome(msg);
    // §19: adopt the server's best laps for this course — welcome is the only
    // source (the server is the timing authority; nothing is cached locally)
    if (msg && msg.bestlaps && typeof msg.bestlaps === 'object') {
      this.bestLaps = Object.assign({}, msg.bestlaps);
    }
    // §59: adopt the room's race total (welcome carries it always)
    if (msg && Number.isInteger(msg.laps) && msg.laps > 0) this.raceLaps = msg.laps;
    this.onlineInfo[seat] = { online: msg.online || 1, max: msg.max || 10, connected: true };

    // joining mid-mode (§6.3): pick up the live mode state so the HUD and the
    // staging AI know where the room already is
    if (msg.mode === 'tag') {
      this.modeInfo = { kind: 'tag', phase: 'racing' };
      this.raceSlots = null;
      this.raceTotal = 0;
      this.raceResults = null;
      renderRaceResults(this);
      this.tagIt = msg.it || null;
      for (const l of this.locals) this.disarmStaging(l);
    } else if (msg.mode === 'race') {
      this.modeInfo = { kind: 'race', phase: msg.phase || 'stage' };
      this.tagIt = null;
      this.raceResults = null;
      renderRaceResults(this);
      this.raceSlots = (Array.isArray(msg.stageSlots) ? msg.stageSlots : [])
        .filter((s) => s && typeof s.id === 'string')
        .map((s) => ({
          id: s.id,
          x: Number(s.x) || 0,
          y: Number(s.y) || 0,
          heading: Number.isFinite(Number(s.heading)) ? Number(s.heading) : 0,
        }));
      this.raceTotal = this.raceSlots.length;
      this.countdown = null;
      this.goFlash = 0;
      if (this.modeInfo.phase === 'countdown') {
        this.countdown = Math.max(1, Number(msg.countdown) || 1);
      }
      const convoy = this.modeInfo.phase === 'stage' || this.modeInfo.phase === 'countdown';
      for (const l of this.locals) {
        if (convoy) {
          this.armStaging(l);
          // §38: a joiner during stage/countdown is inside the phase-through
          // window too — arm the same long grace the mode message sets
          l.player.startGrace = STAGE_PHASE_GRACE;
        } else {
          this.disarmStaging(l);
        }
      }
    } else if (msg.mode === 'dance') {
      // §14: joining mid-party picks up the flag and starts the disco loop
      this.modeInfo = { kind: 'dance', phase: msg.phase || 'racing' };
      this.tagIt = null;
      this.raceSlots = null;
      this.raceTotal = 0;
      this.raceResults = null;
      renderRaceResults(this);
      for (const l of this.locals) this.disarmStaging(l);
      if (window.DustAudio) DustAudio.startMusic();
    }
    this.updateGateFx();

    // joining online drops into the game too — same title-screen trap as
    // offline mode (the ENTER/SPACE prompt never reaches a focused input)
    if (this.state.mode === 'title') this.startGame();

    this.showPopup((wasMultiplayer ? 'BACK ONLINE — ' : 'ONLINE — ') + String(msg.name || '').toUpperCase(), seat);
  }

  onNetHit(seat, msg) {
    if (!this.multiplayer || !msg) return;
    const local = this.locals[seat];
    if (!local) return;
    // traffic hit: the offline pass pops TRAFFIC HIT on every landed hit
    // (js/cars.js collideAI), and remote AI rows only tint past 25% damage —
    // without this the first few hits on traffic read as "no damage"
    if (msg.traffic && this.showPopup) this.showPopup('TRAFFIC HIT', seat);
    crash(this, local, local.player, msg.impact || 120, msg.x, msg.y);
  }

  // §50: Boulder spin-out is resolved inside the server's sim (apply_spin);
  // the interpolated snapshot heading carries the result, so onNetSpin is
  // gone (the server still emits 'spin' — this client ignores it).

  // §13: stereo placement for world-positioned one-shots relative to seat 0 —
  // the same falloff as relayed crashes (radius 700, pan span ±380 px).
  // Returns null when the source is beyond the audible radius.
  panFor(x, y) {
    const ref = this.locals[0];
    if (!ref) return null;
    const dx = x - ref.player.container.x;
    const dy = y - ref.player.container.y;
    const distance = Math.hypot(dx, dy);
    const radius = 700;
    if (distance > radius) return null;
    return {
      volume: Math.max(0.08, Math.pow(1 - distance / radius, 1.5)),
      pan: Phaser.Math.Clamp(dx / 380, -1, 1),
    };
  }

  onNetCrash(seat, msg) {
    if (!msg || typeof msg.x !== 'number' || typeof msg.y !== 'number') return;
    if (!window.DustAudio) return;
    const local = this.locals[seat];
    if (!local) return;
    const dx = msg.x - local.player.container.x;
    const dy = msg.y - local.player.container.y;
    const radius = 700;
    const distance = Math.hypot(dx, dy);
    if (distance > radius) return;
    const volume = Math.max(0.08, Math.pow(1 - distance / radius, 1.5));
    const pan = Phaser.Math.Clamp(dx / 380, -1, 1);
    DustAudio.crash(msg.impact || 120, { carKey: msg.car, volume, pan });
    // bystanders see the crash too (§5 of PLAN.md): impact-scaled burst.
    // The two parties are excluded by the server and already get their own
    // burst via onNetHit -> crash(), so this never double-fires.
    const count = Math.min(14, 6 + Math.round((msg.impact || 120) / 40));
    // §47: the burst scales with the crashing car's width (msg.car), the
    // same way crash() scales the parties' own effect
    const widthScale = carHalf(msg.car).hw / CAR_HALF_DEFAULT.hw;
    if (this.crashBurst) {
      const undo = scaleParticleBurst(this.crashBurst, widthScale);
      this.crashBurst.emitParticleAt(msg.x, msg.y, count);
      undo();
    }
    // §39: the spark shower + flash ride along for bystanders too
    if (window.DVFX && DVFX.enabled()) {
      if (this.blastBurst) {
        const undoB = scaleParticleBurst(this.blastBurst, widthScale);
        this.blastBurst.emitParticleAt(msg.x, msg.y, Math.min(8, count));
        undoB();
      }
      this.spawnFlash(msg.x, msg.y, undefined, widthScale);
    }
  }

  onNetOffline(seat) {
    if (this.multiplayer) {
      const net = seat === 0 ? window.DustNet : window.DustNet2;
      this.onlineInfo[seat] = { online: 0, max: net.max || 10, connected: false };
      this.showPopup('CONNECTION LOST — RECONNECTING...', seat);
    }
  }

  enterOfflineMode() {
    this.multiplayer = false;
    this.state.multiplayer = false;
    this.remotes.clear();
    for (const ai of this.traffic) ai.container.setVisible(true);
    this.onlineInfo = [null, null];
    // the connection is gone, so any running fountain mode dies with it
    this.modeInfo = null;
    this.tagIt = null;
    this.raceSlots = null;
    this.raceTotal = 0;
    this.countdown = null;
    this.goFlash = 0;
    this.raceResults = null;
    renderRaceResults(this);
    for (const local of this.locals) this.disarmStaging(local);
    this.updateGateFx();
    // §14: a dropped connection ends the party too — no modeEnd is coming
    if (window.DustAudio) DustAudio.stopMusic();
    // clicking "play offline instead" drops straight into the game — the old
    // flow left the player staring at the title screen waiting for an
    // ENTER/SPACE press that the focused name input could swallow
    if (this.state.mode === 'title') this.startGame();
    if (this.state.mode === 'playing' && this.showPopup) this.showPopup('OFFLINE MODE', 0);
  }

  startGame() {
    this.state.mode = 'playing';
    for (const o of this.titleObjects) o.setVisible(false);
    for (const hud of this.huds) setHudVisible(hud, true);
    showHudPopup(this.huds[0], 'DUST VALLEY — FREE ROAM');
    if (window.DustAudio) {
      DustAudio.unlock();
      for (const local of this.locals) {
        DustAudio.setCar(local.roster[local.current].key, local.seat);
        DustAudio.startEngine(local.seat);
      }
      // duck each voice once both exist (2P) so the pair doesn't clip
      DustAudio.configure(this.locals.length);
    }
  }

  togglePause() {
    const pauseBtns = document.getElementById('pauseButtons');
    if (this.state.mode === 'playing') {
      this.state.mode = 'paused';
      this.pauseDimA.setVisible(true);
      this.pauseImgA.setVisible(true);
      if (this.cam2) {
        this.pauseDimB.setVisible(true);
        this.pauseImgB.setVisible(true);
      }
      if (pauseBtns) pauseBtns.classList.remove('hidden');
      if (window.DustAudio) DustAudio.stopEngine();
    } else if (this.state.mode === 'paused') {
      this.state.mode = 'playing';
      this.pauseDimA.setVisible(false);
      this.pauseImgA.setVisible(false);
      if (this.cam2) {
        this.pauseDimB.setVisible(false);
        this.pauseImgB.setVisible(false);
      }
      if (pauseBtns) pauseBtns.classList.add('hidden');
      if (window.DustAudio) {
        for (const local of this.locals) DustAudio.startEngine(local.seat);
      }
    }
  }

  // ---- §40 post-FX stack (WebGL-only, DVFX-gated) ----

  // Build gate, called from create() and from the DVFX onChange wiring.
  // Nothing is allocated until WebGL && DVFX.enabled(): a low-end machine
  // that keeps FX off never pays the render-target memory, and the
  // forced-Canvas2D test path never builds pipelines at all (no GL context).
  // Once built, toggling only flips `pipeline.active` (applyPostFx): every
  // batch path (preBatch/postBatch/preBatchCamera/postBatchCamera) checks it,
  // and the instances stay registered in renderer.postPipelineInstances — a
  // destroyed pipeline would still be iterated by restoreContext() after
  // webglcontextrestored and crash it (§33/§40 research, GRAPHICS-PLAN.md).
  syncPostFx() {
    const renderer = this.sys.renderer;
    if (!renderer || renderer.type !== Phaser.WEBGL) return;
    const on = !!(window.DVFX && DVFX.enabled());
    if (!this.postFxBuilt) {
      if (on) {
        this.buildPostFx();
        // §41 dusk layer rides the same build gate: WebGL + FX-on only
        this.buildDusk();
      }
      return;
    }
    this.applyPostFx(on);
  }

  buildPostFx() {
    this.postFxPipelines = [];   // grade + vignette — gated by DVFX
    this.glowPipelines = [];     // GlowFX — gated by DVBLOOM
    this.cameraVignettes = new Map();
    this.postFxBuilt = true;

    // grade + vignette per seat camera; cam2 usually doesn't exist yet —
    // layoutSplit attaches its own when seat 2 joins
    this.attachCameraPostFx(this.cameras.main);
    if (this.cam2) this.attachCameraPostFx(this.cam2);

    // glow is transient-image-only: danceGlow here, the pooled crash-flash
    // images attach theirs in spawnFlash()
    this.danceGlowFx = this.attachGlow(this.danceGlow);
  }

  // Flip the whole stack without disposing anything — see syncPostFx.
  applyPostFx(on) {
    for (const p of this.postFxPipelines || []) p.active = !!on;
  }

  // §41 dusk layer: bake the headlight cone once, then one world-space
  // RenderTexture per seat. batchGameObject places each entry by its own
  // x/y in RT-local space (position saved/restored, rotation/scale/origin
  // honoured, no camera matrix involved), so light placement reduces to pure
  // subtraction — world position minus the RT's top-left. Entries are
  // display-list-less make.image() objects; batchList does no culling, so
  // beams from just-off-screen cars clip naturally at the FBO edge. The RT
  // textures/FBOs register in the renderer's context-loss wrappers, so a
  // lost context rebuilds them automatically (§33/§40 constraint: nothing
  // here is ever disposed — the toggle only hides).
  buildDusk() {
    if (!this.textures.exists('dusk_cone')) {
      // apex at bottom-centre, opening upward (-y): rotation = heading puts
      // the beam exactly on the car's forward vector (sin h, -cos h), and
      // origin (0.5, 1) keeps the apex pinned to the car while it sweeps.
      // Layered cones (wide dim + narrow bright) fake the volumetric falloff
      // without a blur filter; the warm white reads as headlights at dusk.
      const size = 256;
      const tex = this.textures.createCanvas('dusk_cone', size, size);
      const c = tex.context;
      const apexX = size / 2, apexY = size - 2, len = size - 6;
      const layers = [
        { half: size * 0.44, a: 0.34 },
        { half: size * 0.26, a: 0.42 },
      ];
      for (const L of layers) {
        const grad = c.createLinearGradient(apexX, apexY, apexX, apexY - len);
        grad.addColorStop(0, `rgba(255,242,214,${L.a})`);
        grad.addColorStop(0.55, `rgba(255,238,200,${L.a * 0.45})`);
        grad.addColorStop(1, 'rgba(255,232,190,0)');
        c.beginPath();
        c.moveTo(apexX, apexY);
        c.lineTo(apexX - L.half, apexY - len);
        c.lineTo(apexX + L.half, apexY - len);
        c.closePath();
        c.fillStyle = grad;
        c.fill();
      }
      // hot core at the apex so the car's nose reads as lit
      const core = c.createRadialGradient(apexX, apexY - 8, 0, apexX, apexY - 8, 26);
      core.addColorStop(0, 'rgba(255,248,224,0.6)');
      core.addColorStop(1, 'rgba(255,248,224,0)');
      c.fillStyle = core;
      c.fillRect(apexX - 26, apexY - 34, 52, 52);
      tex.refresh();
    }

    this.duskRTs = [null, null];
    this.duskCones = [[], []];
    // ping-632caf: persistent cone-slot ownership. slot -> stable car key (or
    // null when free). Keeping the same car in the same pool slot frame to
    // frame stops the cone image from teleporting when the distance-sorted
    // candidate order shifts (the "random car lights" pop at the viewport edge)
    this.duskSlotOwner = [new Array(DUSK_LIGHT_CAP).fill(null),
                          new Array(DUSK_LIGHT_CAP).fill(null)];
    this.duskBlobs = [[], []];
    this.townBlobs = [[], []];
    for (let seat = 0; seat < 2; seat++) {
      const rt = this.add.renderTexture(0, 0, DUSK_RT_W, DUSK_RT_H)
        .setOrigin(0).setDepth(DUSK_DEPTH).setVisible(false);
      this.duskRTs[seat] = rt;
      for (let i = 0; i < DUSK_LIGHT_CAP; i++) {
        this.duskCones[seat].push(
          this.make.image({ key: 'dusk_cone', add: false }).setOrigin(0.5, 1));
      }
      for (let i = 0; i < DUSK_BLOB_POOL; i++) {
        // the danceGlow radial doubles as the blob light: erase reads alpha
        // only, so its tint is irrelevant here
        this.duskBlobs[seat].push(this.make.image({ key: 'danceGlow', add: false }));
      }
      // §42: one erase entry per static town light (lamps + doorway spills)
      // — buildTownLife ran before the first syncPostFx, so the count is
      // known here and the pool never resizes
      for (let i = 0; i < (this.townLights || []).length; i++) {
        this.townBlobs[seat].push(this.make.image({ key: 'danceGlow', add: false }));
      }
    }
    this.duskBuilt = true;
    // a late build (FX toggled on in split-screen) still needs the
    // cross-ignores; layoutSplit adds them when the build came first
    if (this.cam2) {
      this.cameras.main.ignore([this.duskRTs[1]]);
      this.cam2.ignore([this.duskRTs[0]]);
    }
    this.syncDuskVisibility();
  }

  // Show/hide the veils with the quality switch: seat 0's veil tracks the
  // main camera, seat 1's exists only once seat 2 joined (cam2). §43 adds
  // the midday epsilon: below DAY_VEIL_EPS the shade is invisible anyway,
  // so the RT is hidden and the per-frame fill+erase is skipped with it.
  syncDuskVisibility() {
    if (!this.duskRTs) return;
    const on = !!(window.DVFX && DVFX.enabled()) &&
      this.dayShade().a > DAY_VEIL_EPS;
    this.duskRTs[0].setVisible(on);
    if (this.duskRTs[1]) this.duskRTs[1].setVisible(on && !!this.cam2);
  }

  // §43 ambient clock: hours 0..24 in real play time (paused tabs are
  // early-returned by update() before this). Both update() branches call
  // it before updateTownLife/updateDusk read the shade, so the veil, the
  // lamp fade and the town holes all agree within a frame.
  updateDayNight(dt) {
    this.dayTime = (this.dayTime + dt * 24 / DAY_LENGTH_S) % 24;
  }

  // The shade the veil wears at the current hour: bracketing keyframes
  // with a per-channel colour lerp and a linear alpha lerp. At exactly a
  // keyframe hour the row itself is returned (no interpolation drift),
  // which is what the probes pin the §41 reference to.
  dayShade() {
    const h = this.dayTime;
    let i = 0;
    while (i + 1 < DAY_SHADE_KEYS.length && DAY_SHADE_KEYS[i + 1].h <= h) i++;
    const k0 = DAY_SHADE_KEYS[i];
    const k1 = DAY_SHADE_KEYS[(i + 1) % DAY_SHADE_KEYS.length];
    const span = k1.h - k0.h || 24;
    const t = Math.min(1, Math.max(0, (h - k0.h) / span));
    const ch = (v, sh) => (v >> sh) & 0xff;
    const mix = (a, b) => Math.round(a + (b - a) * t);
    const c = (mix(ch(k0.c, 16), ch(k1.c, 16)) << 16) |
      (mix(ch(k0.c, 8), ch(k1.c, 8)) << 8) |
      mix(ch(k0.c, 0), ch(k1.c, 0));
    return { c, a: k0.a + (k1.a - k0.a) * t };
  }

  // §43: 0 in full daylight, 1 from late dusk on — the fade factor for
  // every authored light (neon tubes, lamp head glows, ground pools,
  // doorway spills) and for the veil-hole strengths in updateDuskSeat.
  // Derived from the shade alpha so there is a single source of truth.
  dayNightness() {
    return Math.min(1, Math.max(0, (this.dayShade().a - 0.10) / 0.32));
  }

  // §41 per-frame veil refresh — once per frame from update() (and once
  // during title, so the dusk doesn't pop in at GO). Lights are read at
  // their current post-sim positions; the veil itself lags one frame by
  // design (see DUSK_MARGIN).
  updateDusk() {
    if (!this.duskBuilt) return;
    if (!(window.DVFX && DVFX.enabled())) return;
    // §43: the clock decides the shade (and the midday hide epsilon) every
    // frame, so the veil's on/off state can flip mid-play without a toggle
    this.syncDuskVisibility();
    const shade = this.dayShade();
    for (let seat = 0; seat < 2; seat++) {
      const rt = this.duskRTs[seat];
      if (!rt || !rt.visible) continue;
      const cam = seat === 1 ? this.cam2 : this.cameras.main;
      if (cam) this.updateDuskSeat(rt, cam, seat, shade);
    }
  }

  updateDuskSeat(rt, cam, seat, shade) {
    const view = cam.worldView;
    const left = view.x - DUSK_MARGIN;
    const top = view.y - DUSK_MARGIN;
    rt.setPosition(left, top);

    // fresh veil: clear to transparent, then one composite fill (stacking
    // verified empirically — one fill per frame keeps the alpha exact).
    // §43: the shade is the ambient clock's, not a constant
    rt.clear();
    rt.fill(shade.c, shade.a);

    // cone candidates: locals always (sorted first), then traffic, remote
    // players and server AI nearest-first — capped so fill rate stays sane.
    // Lights whose beams can't reach the RT at all are dropped; anything
    // closer is kept even if its entry lands outside the RT (the FBO clips).
    const cands = [];
    const reach = DUSK_CONE_SCALE * 256 + 60;
    const push = (x, y, h, pri, id) => {
      if (x < left - reach || x > left + DUSK_RT_W + reach ||
          y < top - reach || y > top + DUSK_RT_H + reach) return;
      cands.push({ x, y, h, pri, id });
    };
    let li = 0;
    for (const local of this.locals) {
      const p = local.player;
      if (p && p.container) push(p.container.x, p.container.y, p.heading, 0, 'L' + li);
      li++;
    }
    let ti = 0;
    for (const t of this.traffic || []) {
      // ping-6bf315: online the local traffic set is hidden (the server
      // drives the AI; the remote proxies render instead — onNetWelcome)
      // and updateTraffic never runs for it, so the frozen containers used
      // to push headlight cones through the dusk veil with no car sprite
      // underneath: sets of "random headlights" sitting exactly on the AI
      // spawn points. A hidden container carries no light — skip it; the
      // leave path re-shows the set, so offline dusk keeps its beams.
      if (t.container && t.container.visible) {
        push(t.container.x, t.container.y, t.heading, 1, 'T' + ti);
      }
      ti++;
    }
    if (this.remotes) {
      if (this.remotes.playerBoxes) {
        for (const b of this.remotes.playerBoxes()) {
          // §25 + ping-371dfa: a silk-riding Mosey is invisible to everyone
          // else (container alpha 0) — his cone must not punch a hole in the
          // veil either. Blaze flight/ramp boxes stay lit; only silk ghosts
          // are skipped
          if (b.silk) continue;
          push(b.x, b.y, b.heading, 1, 'R' + (b.id || b.key));
        }
      }
      if (this.remotes.aiBoxes) {
        for (const b of this.remotes.aiBoxes()) {
          push(b.x, b.y, b.heading, 1, 'A' + (b.id || b.key));
        }
      }
    }
    const cx = view.x + view.width / 2, cy = view.y + view.height / 2;
    const dist2 = (a, b) => {
      const dx = a.x - cx, dy = a.y - cy;
      return dx * dx + dy * dy;
    };
    cands.sort((a, b) => (a.pri - b.pri) || (dist2(a) - dist2(b)));

    // ping-632caf: stable slot matching. Each pool slot keeps the same car
    // across frames, so a cone never jumps to a different car when the
    // distance-sorted order shifts. Reuse the slot a key already holds; give
    // new keys a free slot; when the cap is full, evict the farthest non-local
    // (a pop at the edge is far less noticeable than a teleport mid-screen).
    const cones = this.duskCones[seat];
    const blobs = this.duskBlobs[seat];
    const owner = this.duskSlotOwner[seat];
    const byId = new Map();
    for (const c of cands) if (!byId.has(c.id)) byId.set(c.id, c);

    const nextOwner = new Array(owner.length).fill(null);
    const assigned = new Set();
    // 1. reuse existing slots for keys that are still lit this frame
    for (let s = 0; s < owner.length; s++) {
      const k = owner[s];
      if (k != null && byId.has(k)) { nextOwner[s] = k; assigned.add(k); }
    }
    // 2. free slots first, then evict the farthest non-local when full
    const free = [];
    for (let s = 0; s < owner.length; s++) if (nextOwner[s] == null) free.push(s);
    for (const cand of cands) {
      if (assigned.has(cand.id)) continue;
      if (free.length > 0) {
        nextOwner[free.shift()] = cand.id;
        assigned.add(cand.id);
        continue;
      }
      let evict = -1, evictScore = -Infinity;
      for (let s = 0; s < owner.length; s++) {
        const k = nextOwner[s];
        if (k == null) continue;
        const ec = byId.get(k);
        if (!ec || ec.pri === 0) continue; // never evict a local seat
        const score = dist2(ec);
        if (score > evictScore) { evictScore = score; evict = s; }
      }
      if (evict === -1) break; // only locals left and the cap is full
      nextOwner[evict] = cand.id;
      assigned.add(cand.id);
    }
    // 3. drive the slots + collect the lit ones for the erase pass
    const activeCones = [];
    for (let s = 0; s < owner.length; s++) {
      owner[s] = nextOwner[s];
      const e = cones[s];
      const k = nextOwner[s];
      if (k == null) { e.setAlpha(0); continue; }
      const c = byId.get(k);
      e.setPosition(c.x - left, c.y - top);
      e.setRotation(c.h);
      e.setScale(DUSK_CONE_SCALE);
      e.setAlpha(DUSK_CONE_ALPHA);
      activeCones.push(e);
    }
    let nBlobs = 0;

    // blob lights: the dance strobe over the fountain + live crash flashes —
    // the holes are what make the strobe "light the sand" (§41)
    if (this.danceGlow && this.danceGlow.visible && nBlobs < blobs.length) {
      const e = blobs[nBlobs++];
      e.setPosition(this.danceGlow.x - left, this.danceGlow.y - top);
      e.setScale(this.danceGlow.scaleX);
      e.setAlpha(this.danceGlow.alpha);
    }
    for (const f of this.flashPool) {
      if (!f.on || nBlobs >= blobs.length) continue;
      const e = blobs[nBlobs++];
      e.setPosition(f.img.x - left, f.img.y - top);
      e.setScale(f.img.scaleX);
      e.setAlpha(f.img.alpha);
    }

    // §42 town lights: every streetlamp pool + doorway spill punches a hole
    // too. Static and few (capped at build time), so no bounds filter or
    // distance sort — anything outside the RT clips against the FBO for free.
    // §43: the hole strengths fade with the clock — at noon the lamps are
    // dark, so their holes are too
    const town = this.townBlobs[seat];
    const night = this.dayNightness();
    // §44 addendum: a dark lamp/spill doesn't punch a hole in the veil
    const bloom = !(window.DVBLOOM && !DVBLOOM.enabled());
    let nTown = 0;
    for (const L of this.townLights || []) {
      if (nTown >= town.length) break;
      const e = town[nTown++];
      e.setPosition(L.x - left, L.y - top);
      e.setScale(L.sx, L.sy);
      e.setAlpha(bloom ? L.a * night : 0);
    }

    // one batched erase punches every hole; fill() leaves the renderer on
    // NORMAL blend, which batchGameObject relies on in erase mode (it skips
    // per-entry setBlendMode there)
    if (activeCones.length > 0 || nBlobs > 0 || nTown > 0) {
      rt.erase(activeCones.concat(
        blobs.slice(0, nBlobs), town.slice(0, nTown)));
    }
  }

  // §42 town life: bake the sign + lamp textures, then place the three
  // static layers — neon roofline signs, road-shoulder streetlamps (pole +
  // head glow + ground pool), and doorway spills. Everything is additive
  // except the poles, so the layer reads on Canvas2D too; the only
  // per-frame cost is the sign flicker (updateTownLife) and the veil holes
  // updateDuskSeat reads from this.townLights. Positions derive from the
  // live course data (BUILDINGS + roadBands), so published courses get
  // signs and lamps too — buildings that aren't in the course simply skip.
  buildTownLife() {
    this.townImages = [];
    this.townSigns = [];
    this.townLights = [];
    this.townFades = []; // §43: {img, a} — glow/pool/spill alphas the clock
                         // scales (poles stay: they're physical objects)
    this.bloomGlows = []; // §44: every ADD glow toggled by BLOOM
    this.townTime = 0;

    // ---- neon signs: tube text + baked halo. No GlowFX — a persistent
    // emitter is exactly what §40's cost model rejects; the halo lives in
    // the texture, stacked shadow-blur passes build its density ----
    for (let i = 0; i < TOWN_SIGN_DEFS.length; i++) {
      const def = TOWN_SIGN_DEFS[i];
      const b = (BUILDINGS || []).find((x) => x.key === def.key);
      if (!b) continue;
      if (!this.textures.exists(def.tex)) {
        const tex = this.textures.createCanvas(def.tex, 160, 72);
        const c = tex.context;
        c.textAlign = 'center';
        c.textBaseline = 'middle';
        c.font = 'bold 36px monospace';
        c.shadowColor = def.halo;
        c.shadowBlur = 15;
        c.fillStyle = def.halo;
        for (let p = 0; p < 3; p++) c.fillText(def.text, 80, 37);
        // hot core: the near-white tube center over a tight glow
        c.shadowBlur = 5;
        c.shadowColor = def.core;
        c.fillStyle = def.core;
        c.fillText(def.text, 80, 37);
        tex.refresh();
      }
      // DINER/MOTEL: origin (0.5, 1), sheet sunk by SIGN_SINK so the halo's
      // faint edge lands on the roofline and the glow spills a couple of px
      // onto the roof band — bottom-edge-on-roofline floats the tube (the
      // bake's empty band under the halo), the reported "sign off its
      // building". GAS: centred on the building wall between the roof and
      // the pump icon, scaled to fit — a real facade sign, not one floating
      // over the pump.
      const sy = def.facade ? b.y - 6 : b.y - b.h / 2 + SIGN_SINK;
      const oy = def.facade ? 0.5 : 1;
      const sc = (1 / TEX_SCALE) * (def.facade ? 0.7 : 1);
      const img = this.add.image(b.x, sy, def.tex)
        .setOrigin(0.5, oy).setScale(sc)
        .setDepth(TOWN_SIGN_DEPTH).setBlendMode(Phaser.BlendModes.ADD);
      this.townImages.push(img);
      this.bloomGlows.push(img);
      const rnd = mulberry32(0x42c0de + i * 0x9e37);
      this.townSigns.push({
        img,
        phase: rnd() * Math.PI * 2,
        dipAt: 2 + rnd() * 6, // first flicker-dip inside the opening seconds
        dipFor: 0,
        rnd,
      });
    }

    // ---- streetlamps: one texture, then pole + head glow + ground pool
    // per spot. The head glow rides above the veil (TOWN_SIGN_DEPTH) so the
    // lamp reads as a light source; the ground pool is what the lamp
    // actually lights, and its veil hole lands in updateDuskSeat ----
    if (!this.textures.exists('street_lamp')) {
      const tex = this.textures.createCanvas('street_lamp', 28, 88);
      const c = tex.context;
      c.fillStyle = '#241a12';
      c.fillRect(9, 82, 10, 6);   // base plate
      c.fillRect(12, 10, 4, 74);  // pole
      c.fillStyle = '#33241a';
      c.fillRect(7, 4, 14, 9);    // head housing
      c.shadowColor = '#ffd9a0';
      c.shadowBlur = 8;
      c.fillStyle = '#ffe9b8';
      c.fillRect(9, 11, 10, 4);   // lit bulb
      tex.refresh();
    }
    for (const spot of townLampSpots()) {
      const pole = this.add.image(spot.x, spot.y, 'street_lamp')
        .setOrigin(0.5, 1).setScale(1 / TEX_SCALE).setDepth(TOWN_LAMP_DEPTH);
      const glow = this.add.image(spot.x, spot.y - 37, 'danceGlow')
        .setScale(0.3).setTint(0xffd9a0).setAlpha(0.8)
        .setDepth(TOWN_SIGN_DEPTH).setBlendMode(Phaser.BlendModes.ADD);
      const pool = this.add.image(spot.x, spot.y + 4, 'danceGlow')
        .setScale(0.85).setTint(0xffb877).setAlpha(0.5)
        .setDepth(TOWN_POOL_DEPTH).setBlendMode(Phaser.BlendModes.ADD);
      this.townImages.push(pole, glow, pool);
      this.bloomGlows.push(glow, pool);
      this.townFades.push({ img: glow, a: 0.8 }, { img: pool, a: 0.5 });
      // the erase entry mirrors the ground pool: same footprint, near-full
      // strength so the lit sand reads bright under the veil
      this.townLights.push({ x: spot.x, y: spot.y + 4, sx: 0.85, sy: 0.85, a: 0.85 });
    }

    // ---- doorway spills: warm light under the diner/motel/gas/burger
    // doors, on the authored face of each building ----
    for (const key of Object.keys(TOWN_SPILL_FACES)) {
      const b = (BUILDINGS || []).find((x) => x.key === key);
      if (!b) continue;
      const face = TOWN_SPILL_FACES[key];
      const x = b.x + (face === 'east' ? b.w / 2 + 6 : face === 'west' ? -b.w / 2 - 6 : 0);
      const y = b.y + (face === 'north' ? -b.h / 2 - 4 : 0);
      const img = this.add.image(x, y, 'danceGlow')
        .setScale(0.55, 0.32).setTint(0xffc98a).setAlpha(0.5)
        .setDepth(TOWN_SPILL_DEPTH).setBlendMode(Phaser.BlendModes.ADD);
      this.townImages.push(img);
      this.bloomGlows.push(img);
      this.townFades.push({ img, a: 0.5 });
      this.townLights.push({ x, y, sx: 0.55, sy: 0.32, a: 0.7 });
    }
  }

  // §42 sign flicker, once per frame from update(): a subtle dual-sine
  // wobble over the steady base, plus rare short "struggling tube" dips on
  // a seeded per-sign schedule (deterministic placement discipline; the
  // timing itself is decorative and framerate-tolerant). Alphas stay
  // inside [0.30, 1.0] so the ADD blend never blows out the grade. §43
  // scales every authored light by the clock's nightness — at noon only
  // the physical lamp poles remain.
  updateTownLife(dt) {
    if (!this.townSigns || !this.townSigns.length) return;
    this.townTime += dt;
    const t = this.townTime;
    const night = this.dayNightness();
    for (const s of this.townSigns) {
      let a = TOWN_SIGN_BASE + TOWN_SIGN_WOBBLE *
        Math.sin(t * 2.3 + s.phase) * Math.sin(t * 6.1 + s.phase * 1.7);
      if (s.dipFor > 0) {
        s.dipFor -= dt;
        // stuttering dim while the tube struggles, then a fresh schedule
        a *= 0.34 + 0.22 * Math.abs(Math.sin(t * 43 + s.phase));
        if (s.dipFor <= 0) s.dipAt = t + 3.5 + s.rnd() * 7.5;
      } else if (t >= s.dipAt) {
        s.dipFor = 0.07 + s.rnd() * 0.11;
      }
      // clamp, not just by construction: the dip's stutter can graze the
      // envelope floor, and the ADD blend must never read below it.
      // The nightness scale can only pull alpha down, never above 1
      s.img.setAlpha(night * Math.min(1, Math.max(0.3, a)));
    }
    for (const f of this.townFades) f.img.setAlpha(f.a * night);
  }

  // ColorMatrix grade + porthole vignette on one camera. The grade is the
  // single target luminance §41 authors against (§40): gentle
  // luminance-preserving desaturation + a touch of contrast. The vignette
  // centre/radius are canvas UVs — the render targets are full-canvas sized
  // and the final quad alpha-blends the full canvas (§40 research), so 1P
  // starts centred with the full-canvas corner radius and refreshVignettes()
  // re-aims both cameras when the split layout appears. The controller
  // fields are read live every frame, so those updates are in place.
  attachCameraPostFx(camera) {
    if (!camera || !camera.postFX || !this.postFxBuilt) return;
    camera.postFX.addColorMatrix()
      .saturate(FX_GRADE_SATURATE)
      .contrast(FX_GRADE_CONTRAST);
    const vignette = camera.postFX.addVignette(
      0.5, 0.5, FX_VIGNETTE_RADIUS.full, FX_VIGNETTE_STRENGTH);
    for (const p of camera.postPipelines) this.postFxPipelines.push(p);
    this.cameraVignettes.set(camera, vignette);
  }

  // Point every seat camera's vignette at its own viewport: 1P centred with
  // the full-canvas corner radius, 2P halves at their own centres (UV
  // (0.75, 0.5) right / (0.25, 0.5) left) with the half-canvas radius.
  // 2P -> 1P never happens without a reload (setLocalPlayers), so the params
  // only ever move 1P -> 2P here.
  refreshVignettes() {
    if (!this.cameraVignettes) return;
    const two = this.splitMode;
    const main = this.cameraVignettes.get(this.cameras.main);
    if (main) {
      if (two) {
        main.x = 0.75; main.y = 0.5;
        main.radius = FX_VIGNETTE_RADIUS.half;
      } else {
        main.x = 0.5; main.y = 0.5;
        main.radius = FX_VIGNETTE_RADIUS.full;
      }
    }
    if (two && this.cam2) {
      const cam2 = this.cameraVignettes.get(this.cam2);
      if (cam2) {
        cam2.x = 0.25; cam2.y = 0.5;
        cam2.radius = FX_VIGNETTE_RADIUS.half;
      }
    }
  }

  // §40 glow: transient emissives only — each attached image gets its own
  // GlowFXPipeline (§40 research: a full-canvas RT + a fullscreen pass per
  // visible frame). The controller's colour is a live field read every frame
  // (updateDanceFx and spawnFlash drive it); quality/distance bake into the
  // shader at construction, hence the explicit conservative values above.
  attachGlow(image) {
    if (!image || !image.postFX || !this.postFxBuilt) return null;
    const glow = image.postFX.addGlow(
      0xffffff, 2, 0, false, FX_GLOW_QUALITY, FX_GLOW_DISTANCE);
    // GlowFX follows BLOOM, not FX — a late build (FX toggled on while bloom
    // is off) still comes up dark, and flipping bloom only touches .active.
    for (const p of image.postPipelines) {
      p.active = !!(window.DVBLOOM && DVBLOOM.enabled());
      this.glowPipelines.push(p);
    }
    return glow;
  }

  // §39 quality switch: show/hide the atmosphere layer. The static wear
  // stays (baked once, zero per-frame cost); the per-frame emitters
  // (exhaust puffs, speed streaks, crash sparks/flash) consult DVFX.enabled()
  // at their emit sites in cars.js and updateAmbient below, so nothing else
  // needs toggling here. The §40 grade/vignette stack is gated separately
  // by syncPostFx; its GlowFX follows BLOOM via applyBloom.
  applyFx(enabled) {
    const on = enabled === undefined
      ? !!(window.DVFX && DVFX.enabled()) : !!enabled;
    for (const sh of this.buildingShadows || []) sh.setVisible(on);
    for (const sh of this.propShadows || []) sh.setVisible(on);
    for (const w of this.tumbleweeds || []) {
      w.weed.setVisible(on);
      w.shadow.setVisible(on);
    }
    if (this.windDust) this.windDust.setVisible(on);
    // §42 town art is independent of FX now — its glows follow BLOOM
    // (applyBloom); the physical lamp poles stay visible in either mode.
    // §41: the dusk veils hide/show with the switch (they only exist on
    // WebGL + FX-on; syncDuskVisibility no-ops before the first build)
    this.syncDuskVisibility();
  }

  // §44 addendum: BLOOM is the one gate for every glow in the scene — the
  // §42 neon/lamp ADD glows, the §40 GlowFX on transient emissives and the
  // §44 particle halos (gated at emit time). Nothing is disposed: toggling
  // only flips visibility and pipeline.active, and never touches FX.
  applyBloom(enabled) {
    const on = enabled === undefined
      ? !!(window.DVBLOOM && DVBLOOM.enabled()) : !!enabled;
    for (const img of this.bloomGlows || []) img.setVisible(on);
    for (const p of this.glowPipelines || []) p.active = on;
  }

  // §39 crash flash: a warm ADD-blend radial at an impact point, grown and
  // faded over ~0.3 s. Pooled (max 6 images, recycled) — the danceGlow
  // texture does the work; cars.js crash() and onNetCrash both call it.
  spawnFlash(x, y, tint, scale) {
    if (!this.textures.exists('danceGlow')) return;
    let slot = this.flashPool.find((f) => !f.on);
    if (!slot) {
      if (this.flashPool.length >= 6) return;
      const img = this.add.image(0, 0, 'danceGlow')
        .setDepth(12).setBlendMode(Phaser.BlendModes.ADD).setVisible(false);
      slot = { img, t: 0, on: false, scale: 1 };
      // §40: transient emissive — glow only while the shader stack exists
      if (this.postFxBuilt) slot.glow = this.attachGlow(img);
      this.flashPool.push(slot);
    }
    const color = tint === undefined ? 0xffe0a0 : tint;
    slot.img.setPosition(x, y)
      .setTint(color)
      .setScale(0.15).setAlpha(0.85).setVisible(true);
    // §40: mirror the impact tint onto the glow controller (live field)
    if (slot.glow) slot.glow.color = color;
    slot.t = 0;
    slot.on = true;
    slot.scale = scale === undefined ? 1 : scale;
  }

  // §39 ambient update, once per frame from the presentation section:
  // tumbleweed drift + spin, wind dust through each seat's view, speed
  // lines at high velocity, and the crash-flash fade. All FX-gated; flashes
  // finish their fade even mid-toggle so nothing freezes on screen.
  updateAmbient(dt) {
    const fxOn = !!(window.DVFX && DVFX.enabled());

    for (const w of this.tumbleweeds || []) {
      if (!fxOn) continue;
      w.t += dt;
      w.weed.x += SUN_WIND.x * w.speed * dt;
      w.weed.y += SUN_WIND.y * w.speed * dt;
      // lateral wobble perpendicular to the wind, so the roll isn't a rail
      const wob = Math.sin(w.t * 2.1 + w.wobblePhase) * w.wobbleAmp * dt;
      w.weed.x += -SUN_WIND.y * wob;
      w.weed.y += SUN_WIND.x * wob;
      // §47: roll without slipping — the rotation rate tracks the drift
      // speed (SUN_WIND is a unit vector, so the drift is w.speed px/s)
      // instead of the old free spin that floated along the surface. The
      // direction follows the wind's horizontal component: the down-and-
      // right rake rolls clockwise. The seeded `spin` field is kept as a
      // spawn-seed reference only (the fx probe recomputes the draw
      // sequence) — it no longer drives the rotation.
      w.weed.rotation += (SUN_WIND.x >= 0 ? 1 : -1)
        * (w.speed / WEED_ROLL_RADIUS) * dt;
      // wrap at the world edge with a margin so the weed pops in off-screen
      const m = 30;
      if (w.weed.x > WORLD.width + m) w.weed.x = -m;
      else if (w.weed.x < -m) w.weed.x = WORLD.width + m;
      if (w.weed.y > WORLD.height + m) w.weed.y = -m;
      else if (w.weed.y < -m) w.weed.y = WORLD.height + m;
      w.shadow.x = w.weed.x + 2;
      w.shadow.y = w.weed.y + 2;
    }

    if (fxOn) {
      // wind dust: a mote or two per seat per frame, scattered inside the
      // camera's world view (per-seat, so split-screen gets both halves)
      for (const local of this.locals) {
        const v = this.cameraFor(local.seat).worldView;
        if (Math.random() < 0.5) {
          this.windDust.emitParticleAt(
            v.x + Math.random() * v.width,
            v.y + Math.random() * v.height, 1);
        }
      }

      // speed streaks: exactly two per fast car — one off each side. Each
      // streak re-anchors to the car's position every frame so it hugs the
      // car's flank, but its direction is frozen at emission: a turn carries
      // the slashes along without spinning them with the car. A side only
      // emits again once its previous streak has faded out.
      for (let s = 0; s < this.speedLines.length; s++) {
        const g = this.speedLines[s];
        const live = this.speedStreaks[s];
        g.clear();
        const local = this.locals[s];
        const player = local && local.player;
        // carEffects' own basis: rear = (-sin h, cos h), right = (cos h, sin h)
        const bx = player ? -Math.sin(player.heading) : 0;
        const by = player ? Math.cos(player.heading) : 0;
        const rx = player ? Math.cos(player.heading) : 0;
        const ry = player ? Math.sin(player.heading) : 0;
        for (let i = live.length - 1; i >= 0; i--) {
          const st = live[i];
          st.age += dt;
          if (st.age >= st.life || !player) { live.splice(i, 1); continue; }
          // re-anchor to the car's current position + its frozen lateral
          // offset; the slash direction stays the emission-time rear vector
          const ax = player.container.x + bx * 18 + rx * st.off;
          const ay = player.container.y + by * 18 + ry * st.off;
          const ex = ax + st.dirX * st.len;
          const ey = ay + st.dirY * st.len;
          // ax/ay/ex/ey: the drawn endpoints, read by the fx probe
          st.ax = ax; st.ay = ay; st.ex = ex; st.ey = ey;
          g.lineStyle(1.5, 0xe8d8b8, st.alpha * (1 - st.age / st.life));
          g.lineBetween(ax, ay, ex, ey);
        }
        if (!player) continue;
        const max = (local.roster[local.current].maxSpeed || 200);
        if (player.flying || player.speed < max * 0.6) continue;
        const fade = Math.min(1, (player.speed - max * 0.6) / (max * 0.4));
        const len = 12 + 16 * fade;
        const life = 0.16 + 0.1 * fade;
        // hug the car's actual flank: the offset tracks the car's own
        // half-width, so Blaze's narrow body gets a narrow pair too
        const hw = carHalf(local.roster[local.current].key).hw;
        for (const side of [-1, 1]) {
          if (live.some((st) => st.side === side)) continue;
          live.push({ side, off: side * (hw + 3),
            dirX: bx, dirY: by, len, age: 0, life, alpha: 0.30 * fade });
        }
      }
    } else {
      for (let s = 0; s < this.speedLines.length; s++) {
        this.speedLines[s].clear();
        this.speedStreaks[s].length = 0;
      }
    }

    for (const f of this.flashPool) {
      if (!f.on) continue;
      f.t += dt;
      const k = f.t / 0.3;
      if (k >= 1) {
        f.on = false;
        f.img.setVisible(false);
        continue;
      }
      f.img.setScale((0.15 + k * 0.55) * f.scale);
      f.img.setAlpha(0.85 * (1 - k) * (1 - k));
    }
  }

  update(time, delta) {
    if (this.state.mode === 'paused') {
      // keep the clock fresh while paused so resume can't fast-forward
      this._lastSimTime = time;
      DustKeys.clearPresses();
      return;
    }

    // Wall clock from the raw rAF timestamp — NOT from `delta`. Phaser
    // smooths delta (TimeStep.smoothDelta) and clamps it to a single target
    // frame (~16.7 ms) for the first `panicMax` frames after boot/focus/resume
    // (its _coolDown), so on a slow machine `delta` can report 16.7 ms for a
    // frame that really took 100+ ms — a lying clock that dragged the sim
    // into permanent slow motion (fixed-delay probes then sampled too early
    // and timed waits expired). `time` is the untouched rAF timestamp, so
    // consecutive differences are the true inter-frame wall time.
    let wall;
    if (this._lastSimTime === undefined) {
      this._lastSimTime = time;
      wall = Math.min(Math.max(delta / 1000, 0.001), 0.05);
    } else {
      wall = (time - this._lastSimTime) / 1000;
      this._lastSimTime = time;
      if (!(wall > 0)) wall = 0.0005;  // duplicate timestamps: a token step
    }

    // Substep budget: physics advances in bounded steps of ≤ 0.05 s so the
    // integrator stays stable at any frame rate, but the total per-frame
    // advance tracks wall clock — up to a 0.25 s catch-up cap, beyond which
    // time is dropped (a suspended tab must not fast-forward the race).
    // At a healthy frame rate this is exactly one step per frame — identical
    // to the old flat 0.05 clamp; under load it keeps sim time equal to wall
    // time instead of entering slow motion.
    const steps = Math.max(1, Math.min(Math.ceil(wall / 0.05), 5));
    const dt = Math.min(wall, 0.25) / steps;
    const simTotal = dt * steps;

    if (this.remotes) this.remotes.update(simTotal);

    if (this.state.mode === 'title') {
      DustKeys.clearPresses();
      if (!this.multiplayer) updateTraffic(this, this.traffic, this.locals, simTotal);
      // §43: the ambient clock runs in attract mode too — the town lives
      // and dims while the title screen plays
      this.updateDayNight(simTotal);
      this.updateTownLife(simTotal);
      this.updateDusk();
      return;
    }

    for (let step = 0; step < steps; step++) {
      this.state.elapsed += dt;
      if (this.goFlash > 0) this.goFlash = Math.max(0, this.goFlash - dt);
      // sustained gust wind (§7): every active Sparkle window — local seat or
      // remote proxy — pushes the cars this tab owns, before updatePlayer
      // integrates their gk fields. Offline only: online the server's sim
      // owns the wind push, and the gk fields it writes are never mirrored
      // back (they'd be dead weight fighting the snapshot render).
      if (!this.multiplayer) updateGustWind(this, dt);
      for (const local of this.locals) {
        // §54 one-touch service: SERVICE press polled per seat every frame,
        // online and offline alike — before the staging/autopilot branch so a
        // request made during stage/countdown queues and waits for GO
        handleServicePress(this, local);
        // §60 race entry: online seats never reach handleInteractions (the
        // server's sim owns interactions since §50), so the join window is
        // polled here too — the helper's own service-priority check keeps E at
        // the pump / shop / burger, and the joined guard leaves offline seats
        // alone (a local game keeps the convoy)
        if (local.net && local.net.joined && local.input) {
          raceJoinPrompt(this, local, this.huds[local.seat],
            local.input.down('interact') || local.input.down('interactAlt')
            || !!(local.aiCmd && local.aiCmd.interact));
        }
        // Offline seats never join (§50), so local.net exists but is not
        // joined — the guard must test joined or offline free-roam loses
        // its physics entirely (collision probes caught this)
        if (local.net && local.net.joined) {
          // Online: the server's sim is the authority for the player car
          // (§50) — no local physics, no contact passes, no projectile/gust
          // motion. The client is input capture + renderer:
          // - the staging convoy keeps driving (a pure input generator — the
          //   car's motion comes from the server);
          // - the assist driver (kid autopilot) folds its cmd into axis.steer
          //   every frame;
          // - snapshot state lands in the player container through the
          //   interpolation remotes;
          // - presentation (audio/particles/HUD) keeps running as-is.
          if (local.staging && local.stageTarget) {
            updateStagingAI(this, local, dt);
          } else if (window.DustAutopilot && DustAutopilot.enabled(local.seat)) {
            DustAutopilot.update(this, local, dt);
          } else if (local.aiCmd) {
            // no AI is driving this seat any more — wipe the stale command so
            // sendInput's fold doesn't keep steering the car
            local.aiCmd = null;
            local.ai = null;
            local.aiFull = false;
          }
          // presentation keeps running; the physics pass below is skipped
          continue;
        }
        // staging convoy driver (§6.3): the AI holds this seat's pedals until
        // GO, so it must run before the autopilot/clear block below — that
        // block would otherwise wipe its commands every frame
        if (local.staging && local.stageTarget) {
          updateStagingAI(this, local, dt);
        } else if (window.DustAutopilot && DustAutopilot.enabled(local.seat)) {
          // AI driver (kid / assist mode): the autopilot writes local.aiCmd,
          // which updatePlayer reads — fully in kid mode, steering-only in
          // assistant driver mode
          DustAutopilot.update(this, local, dt);
        } else if (local.aiCmd) {
          local.aiCmd = null;
          local.ai = null;
          local.aiFull = false;
        }
        updatePlayer(this, local, dt);
      }
      if (!this.multiplayer) {
        collideLocals(this, this.locals);
        updateProjectiles(this, dt);
        updateTraffic(this, this.traffic, this.locals, dt);
        for (const local of this.locals) handleInteractions(this, local, dt);
      }
    }

    // §50: stream each seat's resolved input state to the server (~once per
    // frame). After the substep loop so the staging/autopilot aiCmd fold is
    // fresh; sendInput drains the press queue wholesale.
    for (const local of this.locals) {
      if (local.net && local.net.sendInput) local.net.sendInput(local);
    }

    // §54: dim each seat's SERVICE touch button while its errand is pending
    // or running (js/touch.js syncServiceState; no-op when the touch UI is off)
    if (window.DustTouch && DustTouch.syncServiceState) DustTouch.syncServiceState();

    // Presentation, once per frame: these read sim state and drive
    // visuals/audio; the beep tracker diffs server rows and the HUD only
    // needs the frame's totals, so per-substep calls would be wasted work
    for (const local of this.locals) updateProximity(this, local);
    this.updateRaceFx();
    this.drawGantry();
    this.updateRaceBeeps();
    this.updateDanceFx(time);
    this.updateAmbient(simTotal);
    // §43: the clock decides the shade before anything reads it…
    this.updateDayNight(simTotal);
    // §42: the sign flicker runs before the veil reads the town-light state
    this.updateTownLife(simTotal);
    // §41: after both — the veil reads danceGlow + flash state they just set
    this.updateDusk();

    for (const local of this.locals) {
      if (window.DustAudio) {
        const car = local.roster[local.current];
        DustAudio.updateEngine(local.seat, {
          carKey: car.key,
          speed: local.player.speed,
          maxSpeed: local.player.effectiveMaxSpeed || car.maxSpeed,
          // engine load follows the AI's commands whenever it has the pedals
          // (kid mode, or an assistant-driver service errand); otherwise the
          // player's own gas/brake pedals drive the tone
          throttle: (local.aiCmd && local.aiFull)
            ? local.aiCmd.throttle
            : (local.input.axis ? local.input.axis('throttleY') : 0)
              || ((local.input.down('up') ? 1 : 0) - (local.input.down('down') ? 1 : 0)),
          damage: car.damage,
          fuel: car.fuel,
          terrain: local.player.terrain,
          boost: local.player.boostActive,
        });
      }

      // §50: the fountain strip for online seats — the server owns the menu's
      // open state (the fm row), and updateFountainMenu never runs here, so
      // rebuild the strip from the mirrored state every frame; it clears
      // itself when the server closes the menu
      if (local.net && local.net.joined) {
        renderFountainStrip(this, local, this.huds[local.seat]);
      }

      updateHud(this.huds[local.seat], local, this.traffic, simTotal, this.remotes, this.onlineInfo[local.seat]);
    }
  }
}

const config = {
  // §39: real players get WebGL — the Canvas2D fallback reads "strange" and
  // muddles the abilities (user report, 2026-12-16). The test hook keeps the
  // old path: server.py injects window.FORCE_CANVAS under
  // DUSTVALLEY_FORCE_CANVAS (headless SwiftShader renders WebGL ~5x slower
  // than Canvas2D, and the timing probes need those frames).
  type: window.FORCE_CANVAS ? Phaser.CANVAS : Phaser.WEBGL,
  parent: 'game',
  width: GAME_WIDTH,
  height: GAME_HEIGHT,
  pixelArt: true,
  roundPixels: true,
  backgroundColor: '#1a1410',
  scale: {
    mode: Phaser.Scale.FIT,
    autoCenter: Phaser.Scale.CENTER_BOTH,
  },
  scene: [DustValleyScene],
};

// Boot gate: course geometry lives in assets/courses/ — one .ldtk per
// registered course, indexed by the courses.json manifest (PLAN.md §15).
// Fetch the manifest, pick the remembered course (localStorage dv_course,
// chosen via the join form's map list) or the first entry, and fetch + parse
// its .ldtk before the first scene runs; on any failure the built-in
// constants in js/world.js stand in.
// §39 boot gate: a synchronous WebGL capability probe — bootGame decides
// between WebGL, the FORCE_CANVAS test path and the no-WebGL overlay before
// constructing any game.
function webglSupported() {
  try {
    const c = document.createElement('canvas');
    return !!(window.WebGLRenderingContext &&
      (c.getContext('webgl') || c.getContext('experimental-webgl')));
  } catch (err) {
    return false;
  }
}

async function bootGame() {
  // §39: WebGL for real players, CANVAS for the test hook, and a styled
  // overlay — never a silently broken game — when neither is possible.
  if (!window.FORCE_CANVAS && !webglSupported()) {
    const overlay = document.getElementById('noWebgl');
    if (overlay) overlay.classList.remove('hidden');
    console.warn('[boot] no WebGL context and no FORCE_CANVAS hook — showing the boot notice');
    return;
  }
  let file = 'dust-valley.ldtk';
  try {
    const res = await fetch('assets/courses/courses.json');
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const manifest = await res.json();
    const courses = Array.isArray(manifest.courses) ? manifest.courses : [];
    let saved = null;
    try { saved = localStorage.getItem('dv_course'); } catch { /* private mode */ }
    const entry = courses.find((c) => c && c.id === saved) || courses[0];
    if (entry && entry.file) file = String(entry.file);
  } catch (err) {
    console.warn('[course] manifest unavailable, defaulting to dust-valley:', err);
  }
  try {
    const res = await fetch(`assets/courses/${file}`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const parsed = window.DustLdk ? DustLdk.parse(await res.json()) : null;
    if (!parsed) throw new Error('parse returned null');
    applyCourse(parsed);
  } catch (err) {
    console.warn(`[course] assets/courses/${file} unavailable, using built-in constants:`, err);
  }
  // HUD pixel font (js/hud.js): load RacerHud before the first scene so every
  // canvas text object rasterizes with it from frame one. On failure the style
  // chain falls back to monospace — same layout, slightly softer glyphs.
  try {
    const face = new FontFace('RacerHud', "url(assets/fonts/PressStart2P-Regular.ttf)");
    await face.load();
    document.fonts.add(face);
  } catch (err) {
    console.warn('[hud] RacerHud font unavailable, falling back to monospace:', err);
  }
  window.dustValley = new Phaser.Game(config);
  // WebGL context-loss guard (§33): a driver hang freezes the canvas on the
  // last frame while the race keeps running underneath — show the DOM toast
  // and reload if the context never comes back.
  if (window.GlRecover) window.GlRecover.watch(window.dustValley);
}
bootGame();
