# RESOLUTION-PLAN.md — 1280×800 internal render (graphics pass 2)

Status: **SHIPPED** — implemented, verified and committed by
opencode/qwen4-35b-a3b on top of a6d26d4 (4× car bake). The original plan
below is kept as a post-mortem: its central claim ("all HUD/overlay
coordinates stay as-is — zoom does the relayout") turned out to be **wrong**;
the corrected placement law is documented in "The placement law" below.

## Goal

Same visible world extent, same gameplay, same HUD layout — but the canvas
renders at 1280×800 instead of 640×400, so every texture is sampled at
native resolution instead of being magnified 2–3× by the browser. Fixes the
"whole game looks soft" half of the graphics complaint (pass 1 fixed the
cars).

## What shipped

- `GAME_WIDTH/GAME_HEIGHT` = **1280/800** (canvas px; game space = canvas
  px for scrollFactor-0 objects). `VIEW_W/VIEW_H` = **640/400** as the
  logical layout space for HUD coords and overlay rects.
- Both cameras `setZoom(TEX_SCALE)` (`TEX_SCALE = 2`, js/textures.js).
  A 640×800 viewport shows 320×400 world units (`displayWidth = width/zoom`,
  Phaser `Camera.preRender`), so each split half keeps the exact visibility
  it had at 640×400 zoom 1; 1P shows 640×400 world units.
- Every world texture regenerates at 2× via the `texCanvas()` helper
  (scaled-context, logical w/h out). Exceptions: dust/skid stay 1× (flat
  fills, no detail to gain) and the car family keeps its 4× bake — 88×144
  texels still cover the 44×72 screen px a 22×36 car occupies at zoom 2.
- Raster objects built from 2× texel sources (text with `UI = TEX_SCALE`
  font multipliers, title/pause images at 960×720, gauges) carry
  `setScale(1 / TEX_SCALE)` so the camera's zoom magnification cancels out
  and they sample 1:1. Vector geometry (gfx strokes, dim/wash rectangles,
  gate/finish rects) keeps layout-unit coordinates — zoom magnifies it
  uniformly, which is the intended proportional look. Dim/wash rects stay
  `VIEW_W × VIEW_H`, i.e. 2× their viewport at zoom 2, so they always cover
  the full viewport.
- `tileSprite` sites get `setTileScale(1 / TEX_SCALE)` so the 2× canvases
  tile at the original world-unit phase (sand/road boundaries unchanged).
- HUD/overlay **positions** follow the corrected law below; in split mode
  ownership is decided by `ignore()` lists, not position.
- `layoutSplit` mirrors the A copies' visibility onto the B copies
  (title/pause images, dims, washes), so seat 2 joining mid-title or
  mid-pause can't leak an overlay into the freshly created viewport.

## The placement law (corrected — this was the original plan's big error)

Phaser 3.90 `Camera.preRender` (src/camera/Camera.js) builds the camera
matrix as:

```js
matrix.applyITRS(cam.x + vw*originX, cam.y + vh*originY, rotation, zoomX, zoomY);
matrix.translate(-vw*originX, -vh*originY);   // originX/Y default 0.5
```

i.e. `T(camOffset + C) · S(zoom) · T(−C)` where **C = (vw/2, vh/2) is the
camera's own viewport-local centre** — not the canvas centre — and the
viewport's canvas offset (`cam.x/cam.y`) lands *after* scaling. For a
scrollFactor-0 object at position p (canvas-px space, scroll ignored):

```
canvas = zoom·(p − C) + camOffset + C
```

Inverse law — to render layout-space point q at `zoom·q` inside a seat
viewport (canvas top-left = camOffset):

```
p = q + (vw/4, vh/4)
```

- 1P (viewport 1280×800, camOffset (0,0)): `p = q + (320, 200)`.
- 2P seat 1 (viewport 640×800, camOffset (0,0)): `p = q + (160, 200)`.
- 2P seat 2 (viewport 640×800, camOffset (640,0)): `p = q + (160, 200)` —
  **the same position as seat 1**. Each camera renders that position at its
  own viewport centre; the viewport offset is added after scaling.

So HUDs (js/hud.js: `OX = VW/4`, `OY = GAME_HEIGHT/4`) and both overlay
copies (at the seat-local centre `(half/2, GAME_HEIGHT/2)` = (320,400) in
split, (640,400) in 1P) all share one position per seat-width, and the
ignore lists decide which camera draws them. The original plan's
"seat 2 sits at (800,200)" would have landed at canvas x = 1920 — off-screen.

## ignore() / cull semantics (source-verified, Phaser 3.90)

- `cam.ignore(X)` (src/camera/BaseCamera.js) ORs `cam.id` into each X's
  `cameraFilter`; `GameObject.willRender(camera)`
  (src/gameobjects/GameObject.js) is false when
  `(cameraFilter & camera.id) !== 0`. So **X is hidden from the camera the
  call is made on** — exactly what the doc comment says. (An earlier probe
  suggested the semantics were inverted; reading the source settled it —
  the probe reading was wrong.)
- The render path (`CameraManager.render` → `getVisibleChildren`) filters
  display-list children by `willRender` only. `BaseCamera.cull` is **not**
  on the render path (input/hit-testing only) — probe output that called
  `cull` directly was misleading.
- Cross-hiding in `layoutSplit`: `main.ignore(seat-1 HUD + B overlay
  copies)`, `cam2.ignore(seat-0 HUD + A overlay copies)`.

## Verification (2026-12-09/10 session)

- Live probes: canvas 1280×800, zoom 2, sand tiles 128×128, title texture
  960×720, no console errors; the placement law confirmed with sf-0 marker
  rects landing centred in both split viewports simultaneously.
- Four-state screenshot pass on a true local 2P session (no online peer, so
  no "CONNECTION LOST" pollution and no camera drift between shots):
  1P title, 1P race, 2P race (per-seat gauges/bars/seat tags in the correct
  viewports), 2P pause (overlay in both viewports; dim covers the HUD —
  gauge box mean 121,95,64 → 57,45,30 ≈ 0.47×).
- `npm test` + `npm run check:course`: pass.

## Post-mortem: what the original plan got wrong

1. **"All HUD/overlay coordinates stay as-is — zoom does the relayout."**
   Wrong. Zoom pivots on each camera's *viewport-local* centre and adds the
   viewport canvas offset after scaling, so sf-0 positions need the
   inverse law above; a canvas-global shift for seat 2 lands off-screen.
2. **No mention of the ignore()/willRender wiring** — split-mode ownership
   of duplicated overlays/HUDs rests entirely on `cameraFilter` bits, and
   `cull` (which probes kept inspecting) is not part of rendering.
3. **Split-seat positions "(160,200) / (800,200)"** — both seats share
   (160,200); only the ignore lists differ.

## Original plan (kept for the record — superseded above)

- `GAME_WIDTH/GAME_HEIGHT` become 1280/800 (canvas pixels); add
  `VIEW_W/VIEW_H = 640/400` as the logical screen space for every
  scrollFactor-0 object (HUD coords, title/pause positions).
- Camera zoom 2 on `cameras.main` and `cam2` ~~(relayout claim — wrong)~~.
- Textures regenerate at 2× with a scaled-context helper (`texCanvas`),
  call sites pass logical sizes.
- Cars stay at the 4× bake; optionally `--scale 8` later.
- Touch controls are DOM elements (`js/touch.js` reads
  `getBoundingClientRect`) — unaffected. `index.html` FIT scaling —
  unaffected.
- No test asserts canvas size (grepped `tests/`), so probes should pass
  unchanged; verify anyway.
- Edit list: main.js (constants, camera zoom, screen-space rects,
  gateFinish font ×TEX_SCALE, grep other GAME_WIDTH uses); hud.js (double
  every font size, gfx line widths left as-is); textures.js (`texCanvas`,
  2× regen of sand/road/wall/cactus/rock/pump/fountain/speedometer/
  fuel_gauge/minimap_frame/title/pause/dust/skid/buildings, tileSprite
  `setTileScale(0.5)` + phase re-derivation — shipped as
  `setTileScale(1/TEX_SCALE)`, phase held).
- Verification: `npm test` + `npm run check:course`; screenshots vs.
  pre-bump (title, 1P race, 2P split, pause, minimap legibility, touch
  layout in a 390×844 mobile viewport, finish-band gate text); FPS spot
  check — 4× fill rate is the main risk; if it hurts, introduce a
  `RENDER_SCALE` constant (2 → 1.5/1) rather than reverting the pass.