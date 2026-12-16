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
  context loss. §40's pipelines must survive `webglcontextrestored`; the
  DVFX toggle therefore flips `pipeline.active` and never destroys —
  destroyed instances stay in `manager.postPipelineInstances` and crash
  `restoreContext()` on the next restore. With active-gating the pipelines
  remain registered, so Phaser's own rebuild path covers them (no custom
  re-registration hook needed). The fx probe's real-WebGL boot is the first
  place a context actually exists, so it doubles as the smoke test.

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
- Glow/Vignette/grade cost and their interaction with `pixelArt` +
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

### §40 — Post-FX stack [shipped]

Shipped as PLAN.md §40: per-camera ColorMatrix grade + porthole vignette
(the grade value is the single target luminance §41 authors against), glow
on transient emissives only (danceGlow + the pooled crash flashes), and
DVFX gating by `pipeline.active` — built once when WebGL + FX are both on,
toggled without disposal, `?fx=off` at boot allocates nothing. Heat
shimmer deferred: WobbleFX does not exist in Phaser 3.90.

- `ColorMatrixFX` grade: warm highlights, moody shadow lift. This is also
  where the single target luminance gets defined — §41's darkness layer is
  authored against it, not beside it. Settled value:
  `saturate(-0.18).contrast(0.06)` (v=1.06, offset −0.03; gentle
  luminance-preserving desaturation). `sepia()` has no intensity parameter
  and is skipped. Pipeline order on a camera: grade first, vignette second
  (preBatchCamera binds in reverse / postBatchCamera pops forward, so the
  chain composes correctly).
- `VignetteFX` + `GlowFX` on transient emissives only. Research findings
  (2026-12-16, verified against the phaser 3.90 source):
  - **No emitter-level post FX.** `ParticleEmitter.renderWebGL` returns
    early when `particleCount === 0` / fully off-camera *after*
    `pipelines.preBatch` without the matching `postBatch`/pop, leaking an
    FBO push on the stack every frame while an idle emitter's pipeline is
    attached. `scene.flames` and `scene.blastBurst` sit idle most of the
    race, so they get no pipeline; they keep their §39 additive-particle
    look. True particle bloom → backlog.
  - **Glow is transient-image-only.** Object-level post-FX binds a
    full-canvas-sized RT and runs a fullscreen quad pass per visible object
    per frame — unaffordable for always-on halos (cars). Applied only to
    `danceGlow` (visible during dances) and the pooled crash-flash images
    (`spawnFlash`, ≤6, ~0.3 s each). Fallbacks if empirical testing fails:
    the baked radial halo sprite (already the no-FX appearance) or no glow.
    GLOW_FS fetches/pixel = `ceil(2π / min(1/(quality·distance), 2π)) ×
    distance` — Phaser's defaults (quality 0.1, distance 10) cost 70
    fetches/px; explicit conservative quality/distance are required.
  - **Vignette is porthole-style**: `col` starts at 1.0 (black) and only
    `d <= radius` gets the partial darkening; everything outside `radius`
    is fully black. Radius must cover the farthest visible corner in canvas
    UV: ~0.707 for the 1P full canvas, ~0.559 per 2P half (centers at UV
    (0.25,0.5)/(0.75,0.5)). Small strength (~0.18–0.22) stays subtle.
  - **Split-screen safety**: camera-level grade/vignette are safe because
    each camera's full-canvas RT holds content only in its own viewport
    region (rest cleared transparent); during postBatch the scissor is
    popped to full canvas, so the full-canvas quad alpha-blends and the
    transparent half leaves the other camera's content intact. Cameras
    render sequentially, so no cross-erase. The vignette center is a
    per-camera `position` uniform; set from `layoutSplit()`.
  - **Object-FX compositing (resolved 2026-12-16, verified against the
    bundle)**: the game object is batched into the pipeline's own RT
    (auto-cleared on every bind — no trails); `bindAndDraw` without a
    target then **pops one FBO level** and draws the glow quad there —
    i.e. into the camera's grade RT when camera FX is present, straight to
    the canvas otherwise. The quad inherits the image's own blend state
    (ADD for danceGlow/the flashes), so the halo composites additively,
    and it rides the camera's grade/vignette chain like the HUD does. The
    camera scissor confines the quad to the camera's viewport half, so
    split-screen stays clean. Late-added pipelines boot lazily on their
    first `postBatch` (`bootFX`) — a hidden image's glow pipeline simply
    stays unbuilt until it is first visible.
  - **HUD caveat**: `createHud` puts HUD objects on the seat cameras, so
    the camera grade/vignette also tints the HUD. Accepted: subtle, and it
    improves corner-text contrast; a separate HUD scene is a §41-scale
    refactor and would break the probes.
- `WobbleFX` heat shimmer over the asphalt — **does not exist in
  Phaser 3.90** (verified: zero matches in the bundle). Deferred to the
  backlog's "Screen-space heat shimmer (M)" entry.
- DVFX toggle = `pipeline.active`, never `clear()`/destroy: `destroy()`
  nulls `shaders`/`renderer` but does NOT remove the instance from
  `manager.postPipelineInstances`; on context restore Phaser calls
  `restoreContext()` on every registered instance → TypeError on a
  destroyed pipeline. All batch paths check `pipeline.active`, so flipping
  `active` gates §40 with zero disposal — this also satisfies the §33
  constraint above (pipelines stay registered and survive
  `webglcontextrestored`; no re-registration hook needed, Phaser rebuilds
  its own programs).
- WebGL-only: every pipeline guards on `renderer.type` + `DVFX` — the
  forced-Canvas suite never builds them (see Constraints). Wall-time cost
  measured: suite 3.3 m → 3.4 m, entirely in the fx probe's glow passes
  under SwiftShader; the real-GPU cost model above already accounts for it.
- 1P→2P: `layoutSplit()` is the single hook; cam2 is created there and
  never removed, so the vignette params refresh when it appears.

### §41 — Lighting overhaul I: the dusk framework [shipped]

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

Shipped (2026-12-16) — mechanics verified against the bundle and
empirically before writing a line of game code:

- **World-space RTs, one per seat**, fixed 800×560 (1P worst case:
  worldView 640×400 + 2×80 margin; 2P clips the slack against its
  viewport — fill overhead negligible, zoom constant so no resize
  logic). Depth 11.5, between smoke (11) and crash flash (12): world +
  cars + smoke darken, explosion flashes stay bright on top; HUD
  (depth 100+, scrollFactor 0) is never covered. `scrollFactor(1)` +
  per-frame `setPosition(worldView − margin)` — `batchGameObject`
  places entries by their own x/y in RT-local space, so light placement
  reduces to pure subtraction (world − rtTopLeft) and screen alignment
  is automatic.
- **Per-frame cycle:** `clear()` → one composite `fill(0x1e2740, 0.42)`
  (stacking verified) → one batched `erase(entries)`. `erase()` = one
  beginDraw→batchList→endDraw into the renderer's scratch RT (autoClear
  per bind, no cross-frame accumulation), then a `dst *= 1 − src.a`
  blit; in eraseMode `batchGameObject` skips per-entry `setBlendMode`,
  so the renderer must already be on NORMAL blend. `batchList` does no
  culling — off-screen beams clip at the FBO edge for free. Entries are
  `make.image({ add: false })`; ~0.05 ms at 800×560 with 6 entries.
- **Cone bake:** `dusk_cone` 256×256 inline canvas (danceGlow precedent),
  apex at bottom-centre, origin (0.5, 1) so rotation pivots at the car;
  layered-cone gradient passes (no `ctx.filter` dependency); rotation =
  heading matches forward `(sin h, −cos h)` directly (screen-coords
  rotation math verified). World scale 0.6 → ~150 px reach. Blob lights
  reuse the `danceGlow` radial — zero new bakes; only entry alpha matters
  for ERASE.
- **Light selection:** locals always; traffic + `remotes.playerBoxes()`
  + `remotes.aiBoxes()` bounds-filtered with reach slack, distance-sorted
  to view centre, capped 10 cones/viewport (the ~12+ source constraint
  above); blob pool 8 = dance strobe + ≤6 crash flashes.
- **Timing:** `worldView` updates in `Camera.preRender()` (render pass,
  after scene `update()`), so the RT rides the previous frame's view;
  80 px margin covers the 0.25 s dt-clamp worst case (~65 px + lerp).
  `updateDusk()` runs in the title early-return branch too — no pop-in
  at GO.
- **Lifecycle:** built by `syncPostFx()` (WebGL + DVFX + !built —
  `?fx=off` allocates nothing); toggle hides only, never disposes. RT
  textures/FBOs register in `glTextureWrappers`/`glFramebufferWrappers`,
  so `contextRestoredHandler` recreates them — verified empirically that
  an old RT keeps working after lose+restore, so no §33 rebuild hook is
  needed. Cross-ignores register both ways (`layoutSplit()` and a late
  `buildDusk()` when cam2 exists).

### §42 — Lighting overhaul II: town life [shipped]

- Neon diner/motel/gas-station signs with subtle flicker, streetlamps,
  doorway spill glow; bloom × light interplay tuned together.
- **Shipped (see PLAN.md §42):** tube-text signs baked
  with stacked shadow-blur halos (no GlowFX, no emitter post FX — the
  §40 cost model still holds; "bloom × light interplay" reads as halos
  authored against the §40 −0.18 desaturation grade), seeded dual-sine +
  dip flicker clamped to [0.30, 1.0], `townLampSpots()` shoulder lamps
  derived from the live road bands (capped 24), doorway spills on
  authored faces, and a per-seat town blob pool joining the §41 batched
  erase. Built renderer-agnostic; hidden whole by the DVFX switch.

### §43 — Day/night cycle [shipped]

- Only if §42 leaves room for it; static dusk is the reference look.
- **Shipped (see PLAN.md §43):** a 12-minute ambient clock drives the
  veil's shade through ten keyframes — the dusk row *is* the §41
  reference, so the static look is a point on the cycle — plus a
  nightness factor that fades the whole §42 town layer (signs, lamp
  glows/pools, spills, veil holes) with the sun. The noon keyframes sit
  under the veil epsilon, so midday hides the render target instead of
  filling it. No sun/shadow rotation, no sand tint: the shade carries
  the hue shift, the lamp fade carries half the cycle on Canvas2D.

### §44 — Particle bloom [shipped]

- The deferred "true bloom" from §40's research.
- **Shipped (see PLAN.md §44):** not a shader pass — a second particle
  layer. Emitter-level post FX leaks FBO pushes when emitters idle (the
  §40 finding, re-verified against 3.90), and a scene-level luminance
  threshold cannot separate the flames from the near-white road lines
  (0xe9e7de ≈ 0.90 luma). So every flame/blast emission also fires a
  soft additive halo twin on the danceGlow radial — bigger, slower,
  fainter — wrapped on `emitParticleAt` so every call site gets it for
  free. Zero FBOs, zero pipelines, zero idle cost, both renderers, and an
  own pause toggle (`BLOOM` / `?bloom=off` / localStorage `dv_bloom`)
  wired as a sub-switch of the DVFX master.

### §45 — Realistic desert dirt [shipped]

- The ground read as wallpaper: one flat golden tile repeated ~50×37
  times, in a beach-sand hue.
- **Shipped (see PLAN.md §45):** two scales of correction, both baked.
  `SAND_PALETTE` becomes the single source of truth for the dirt (muted
  brown `#b28f63` + four speck tones, string/integer pairs) — the tile
  bake, the road-corner cut patches and the world scatter all read it.
  `drawSand` gains multi-octave detail (wrap-safe mottle blobs, faint
  wind ripples, 1-texel grain, clustered speckle runs, pebbles), all
  seeded so every boot bakes identical art. On top, 84 static soft-blob
  images (`sandPatch0-2`, tinted, alpha 0.06-0.10) scatter across the
  world at depth -29.5 — above the sand, under the roads — killing the
  repeat without any occlusion logic. Zero post-FX, zero per-frame cost,
  both renderers, never touched by the DVFX switch.

### §46 — The minimap reads the world silhouette [shipped]

- The panel read as a fixed schematic: square ring corners where the
  world rounds them, no ramp, a square plaza where the world paints a
  circle.
- **Shipped (see PLAN.md §46):** the ring becomes one rounded-rect
  annulus when the named bands connect — outer fill at `RoadLines.OUTER_R`,
  town hole laid back in sand at `RoadLines.INNER_R` (Phaser's `arc()`
  has no counter-clockwise winding, so no punched path); every `RAMPS`
  entry draws as an angled asphalt stub with a pale lip line; `PLAZA_R`
  hoists into `js/world.js` and both the world and the map read the
  circle. Bands, ramps and surfaces all come from `roadBands()` /
  `RAMPS` / `ROAD_SURFACES` — the panel can never disagree with the
  course. Zero runtime cost beyond the per-frame data redraw, both
  renderers, DVFX never touches it.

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
- **Taillight sprites** (S): headlights shipped with §41 as baked cones
  (`dusk_cone`, erase-blended into the veil); the tail-glow half is the
  leftover.

Shader extensions (post-§40, WebGL-only):

- ~~**True particle bloom** (M)~~ — **shipped as §44** (see PLAN.md §44):
  not a shader pass — emitter-level post FX leaks FBO pushes when emitters
  idle (§40 research, re-verified against 3.90) and a scene-level
  luminance threshold cannot separate the flames from the near-white road
  lines (0xe9e7de ≈ 0.90 luma). Flames and blast bursts now throw paired
  additive halo twins instead: zero FBOs, zero pipelines, zero idle cost,
  both renderers, own pause toggle.
- **Chromatic aberration at top speed** (S): subtle, speed-gated.
- **Screen-space heat shimmer** (M): mask-driven refraction over asphalt.
  §40's original WobbleFX plan is dead — no such pipeline exists in Phaser
  3.90 — so this entry is the first implementation, not an upgrade.
- **CRT/scanline toggle** (S): nostalgia option, off by default.

Performance guardrails:

- `?fx=low` (future): the DVFX `?fx=off` switch already gates all of §40;
  a `low` tier would kill GlowFX first, then the grade/vignette. Suite wall
  time is the budget canary (headless SwiftShader) — measured after every
  stage.

Effort legend: S = under a session · M = about a session · L = multi-session.
