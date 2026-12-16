# GRAPHICS-PLAN.md — the desert-noir graphics arc

Coordination doc for the graphics overhaul (user direction, 2026-12-16).
PLAN.md's build order tracks what has shipped; this file holds the full
arc plus the backlog of upgrades not elected yet, so nothing is lost.

## Decisions (locked 2026-12-16)

- **WebGL forced for real users.** Canvas mode confuses players (abilities
  look broken). The config becomes `type: FORCE_CANVAS ? CANVAS : WEBGL` —
  `window.FORCE_CANVAS` is the test hook (server.py injects it under
  `DUSTVALLEY_FORCE_CANVAS`; headless SwiftShader renders WebGL at ~12 fps
  on the CPU-only test box while Canvas2D keeps the suite at ~3 min, per
  the suite-speed row in AGENT_NOTES). Browsers without WebGL get a styled
  "WebGL required" boot overlay instead of a silently broken canvas game.
- **Look target: desert noir.** Low warm sun, long raked shadows, dusty
  amber light, cool dark shade, moody contrast. Sun sits high-left;
  shadows rake down-right — chosen to compose with the road loop: building
  shadows fall into the town interior and open sand, never across a gate
  line or the racing surface.
- **Desktop-first.** Touch controls stay (shipped, probed) but are no
  longer a design constraint; the shader budget is set by desktop GPUs.
- **Lighting overhaul is staged**: the shader pass (§40) lands first as
  the runway, then the darkness layer (§41–§42).

## Constraints (reviewed 2026-12-16, before §39 landed)

Pinned down before any of the arc builds on them, so every stage inherits
the same rails.

### WebGL fallback & the forced-Canvas suite

- Real users: `type: WEBGL`. The test hook keeps the old path exactly:
  `window.FORCE_CANVAS` (server.py injects it under
  `DUSTVALLEY_FORCE_CANVAS`) → `type: CANVAS`. The whole probe suite —
  every timing probe included — depends on the Canvas2D path at ~60 fps.
- No WebGL context **and** no hook → the `#noWebgl` boot overlay shows and
  no `Phaser.Game` is ever constructed. Never a silently broken canvas game.
- §33 gate: `tests/gl-recover-probe.spec.js` stays the authority for
  context loss. §40's pipelines must survive `webglcontextrestored`
  (Phaser rebuilds its own programs, not custom ones — re-register on the
  restore event); the fx probe's real-WebGL boot is the first place a
  context actually exists, so it doubles as the smoke test for that.

### Test mode: what the forced-Canvas suite can and cannot see

- The suite server (:8124) and every dedicated server default to
  `DUSTVALLEY_FORCE_CANVAS=1` → Canvas2D. §39's ambient layer
  (shadows/decals/tumbleweeds/particles) is renderer-agnostic, so suite
  probes see the identical objects on both renderers.
- §40's post-FX **does not run under Canvas2D forcing**: pipelines must
  guard on `renderer.type` + `DVFX.enabled()` and never be built on a
  Canvas2D page. Probes that assert grade/vignette/glow run WebGL-only (the
  fx probe's dedicated server, spawned with `DUSTVALLEY_FORCE_CANVAS=''`)
  or skip cleanly on Canvas2D.
- Glow/Wobble/Vignette cost and their interaction with `pixelArt` +
  `roundPixels` (blurry glow vs crisp texels) get measured against suite
  wall time after every stage — the guardrail row in AGENT_NOTES is the
  canary; `?fx=off` is the probes' kill switch.

### Determinism

- Every **persistent** placement — road-wear decals, tumbleweed spawns,
  building weathering — is seeded (`mulberry32`, fixed seeds), so every
  boot bakes the same world and a probe can recompute or compare layouts.
  `Math.random` is allowed only for per-frame jitter (wind-dust mote
  positions, speed-line flicker), never for persistent geometry.
- The fx probe asserts: bounded counts (shadows == `BUILDINGS` /
  `DESERT_PROPS` lengths, tumbleweeds == 7, flash pool ≤ 6), seeded
  tumbleweed spawns recomputed from `mulberry32(39039)`, and a wear
  manifest identical across two boots.

### Layering (depth budget)

New ambient objects must fit an existing band — nothing above the wash (50)
or the HUD (400):

| Band | Depth | Contents |
|---|---|---|
| road | −30 … −28.5 | sand −30, bands −29, ramps −29.5, wear decals **−28.7** (over the paint on purpose), edge paint −28.9, plaza −28.5, walls −28 |
| ground objects | 1.9 … 3 | prop/building shadows **1.9**, cacti/rocks 2, tumbleweed shadow **2.4**, tumbleweeds **2.5** (under buildings 3 — a weed slides behind a building, never over its roof), buildings 3 |
| living | 6 … 12 | gates 2–6, danceGlow 6, cars 10, dust/flames/bursts 9, **wind dust/exhaust/speed lines 9**, smoke 11, **crash flash 12** |
| screen | 50 / 400 / 410 | wash 50, HUD 400, title 401, pause 410/411 |

### Split-screen

- Two cameras via `cameraFor(seat)`; anything screen-space must be
  per-seat (the wash A/B pattern). Wind dust emits per seat camera view;
  speed lines are per-seat world-space graphics — both halves of 2P get
  the atmosphere for free.
- §41: a full-viewport darkness RenderTexture is fill-rate sensitive at
  1280×800 × zoom, and 2P means **two** viewports — budget per-viewport RTs
  (or one world-space RT covering both) before adding lights.
- "Headlights for every car" includes AI traffic **and** remotes — that's
  ~12+ light sources in a busy room. Cap it (nearest N per viewport) or
  fall back to player-only; the fill rate dies otherwise.

### Art direction coherence (§39 ↔ §41)

§39's golden-hour wash and §41's dusk must agree on one target: define the
grade once (§40's ColorMatrix target luminance) and let §41's darkness sit
**under** it — §39 art is the reference look; §41 deepens it toward dusk,
it does not replace it. If §41's static dusk reads as night, §39's warm
rakes stop reading as sun and the two stages fight.

## Committed stages

### §39 — WebGL forced + desert-noir base pass [shipped]

Shipped as PLAN.md §39: config `type` + no-WebGL boot overlay, the DVFX
switch (`js/fx.js` + pause button + `?fx=` override + `dv_fx` storage),
the seeded desert-noir base pass (road wear, building weathering,
sun-raked building/prop/car shadows, tumbleweeds, wind dust, exhaust
puffs, speed lines, crash sparks + pooled flash), and the fx probe on
dedicated :8252 — the suite's only real-WebGL page. Full suite green.

### §40 — Post-FX stack [planned]

- `ColorMatrixFX` grade: warm highlights, moody shadow lift. This is also
  where the single target luminance gets defined — §41's darkness layer is
  authored against it, not beside it.
- `VignetteFX` (shader quality) + `GlowFX` on emissives (boost flames,
  dance strobe, cannon blasts, crash bursts).
- `WobbleFX` heat shimmer over the asphalt.
- Pipelines registered through the factory so they survive the §33
  context-loss restores (re-register on the restore event — Phaser rebuilds
  its own programs, not custom pipelines; gl-recover probe is the gate);
  `?fx=off` kill switch for probes; bloom threshold conservative so pixel
  art stays crisp.
- WebGL-only: every pipeline guards on `renderer.type` + `DVFX` — the
  forced-Canvas suite must never build them (see Constraints). Cost and
  the pixelArt/roundPixels interaction measured against suite wall time
  per stage.

### §41 — Lighting overhaul I: the dusk framework [planned]

- Full-viewport darkness RenderTexture; lights punch holes in it
  (erase-blend radial textures). Static golden-hour dusk — authored
  against §40's grade target, warm sun still reads as sun.
- Per-viewport handling: 2P is two viewports, each 640×800 at zoom —
  budget the darkness RT per viewport (or one world-space RT) before
  lights land; it is fill-rate sensitive.
- Car headlights (cones ahead of every car), explosion flash light
  (cannon/crash), dance-floor light (the strobe actually lights the sand).
  Headlights cover players + AI + remotes → cap to the nearest N per
  viewport or fall back to player-only.

### §42 — Lighting overhaul II: town life [planned]

- Neon diner/motel/gas-station signs with subtle flicker, streetlamps,
  doorway spill glow; bloom × light interplay tuned together.

### §43 — Day/night cycle [on hold]

- Only if §42 leaves room for it; static dusk is the reference look.

## Backlog — upgrades not elected yet

World improvements:

- **Weather events** (M): sandstorm — visibility veil, wind-aligned sand
  streaks, AI slows down; dust devil — a wandering vortex that nudges cars.
  Rain is off-theme for Dust Valley; skip unless asked.
- **Wildlife** (S–M): roadrunner darting across the road (dodges cars),
  lizards basking on rocks, vultures circling the water tower then perching
  on the garage roof — peak noir.
- **Ambient life** (S): flags flapping at the gas station/garage, power
  lines swaying, a sprinkler arc on the motel lawn, TV flicker in the diner
  windows (pairs with §42).
- **Horizon depth** (S): distant mesa silhouettes + a sky gradient band
  behind the canyon walls (today: flat background colour).
- **Canyon wall treatment** (M): the walls are a flat tile today; strata
  bands + a shaded overhang lip would sell the "canyon" half of the name.

Art & car upgrades:

- **Multi-angle car bakes** (M): re-bake the skap models with
  light-aware sides (needs `tools/bake-car-sprites.mjs` work); prerequisite
  for damage-state art.
- **Headlight/taillight sprites** (S): prerequisite for the §41 cones.

Shader extensions (post-§40, WebGL-only):

- **Chromatic aberration at top speed** (S): subtle, speed-gated.
- **Screen-space heat shimmer** (M): mask-driven refraction over asphalt,
  upgrading §40's WobbleFX bands.
- **CRT/scanline toggle** (S): nostalgia option, off by default.

Performance guardrails:

- `?fx=low` folded into §40's `?fx=off`: kills GlowFX/Wobble first, then
  the grade. Suite wall time is the budget canary (headless SwiftShader) —
  measured after every stage.

Effort legend: S = under a session · M = about a session · L = multi-session.
