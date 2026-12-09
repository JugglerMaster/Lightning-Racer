# RESOLUTION-PLAN.md — 1280×800 internal render (graphics pass 2)

Status: **BLOCKED** — the 2026-12-09 22:50 claim in `AGENT_NOTES.md` holds
`js/hud.js`, `js/textures.js`, `js/cars.js`, `js/remote.js`, the bake
pipeline and `tests/*.spec.js`. Execute this plan once that claim is
released. Plan drafted 2026-12-09 by opencode/qwen4-35b-a3b (session that
shipped the 4× car bake, commit a6d26d4).

## Goal

Same visible world extent, same gameplay, same HUD layout — but the canvas
renders at 1280×800 instead of 640×400, so every texture is sampled at
native resolution instead of being magnified 2–3× by the browser. Fixes the
"whole game looks soft" half of the graphics complaint (pass 1 fixed the
cars).

## Approach (decided, with reasoning)

- `GAME_WIDTH/GAME_HEIGHT` become **1280/800** (canvas pixels); add
  `VIEW_W/VIEW_H = 640/400` as the logical screen space for every
  scrollFactor-0 object (HUD coords, title/pause positions).
- **Camera zoom 2** on `cameras.main` and `cam2`. Phaser zooms about the
  viewport centre, and the maths maps the 640×400 layout space exactly onto
  the 1280×800 canvas proportionally: `(x-320)*2+640`, corners included
  (verified arithmetically; re-verify with the zoom-test page in
  `C:\Users\Chris\AppData\Local\Temp\opencode\` before trusting it).
  Consequence: **all HUD/overlay coordinates stay as-is** — zoom does the
  relayout. Only *sizes* (fonts, texture texel counts) need doubling.
- **Textures regenerate at 2×** with a scaled-context helper (generalise
  `carFallbackCanvas` in `js/textures.js` into `texCanvas(w, h)` that
  returns `{canvas, ctx, scale}` with `ctx.scale(2,2)`). Draw functions
  already take logical `(ctx, w, h)`, so call sites pass logical sizes.
- Cars stay at the 4× bake (88×144 texels cover the 44×72 screen px a 22×36
  car occupies at zoom 2 — still ≥1:1). Optionally `--scale 8` later.
- Touch controls are DOM elements (`js/touch.js` reads `getBoundingClientRect`)
  — **unaffected**. `index.html` FIT scaling — **unaffected**.
- No test asserts canvas size (grepped `tests/`), so probes should pass
  unchanged; verify anyway.

## Edit list

### js/main.js
1. Lines 4–5: `GAME_WIDTH = 1280; GAME_HEIGHT = 800;` + new
   `const VIEW_W = 640; const VIEW_H = 400;`.
2. Camera setup (where `cameras.main` is configured, and `layoutSplit`
   ~1153–1175 for `cam2`): `setZoom(2)` on both. `layoutSplit` viewports are
   in **canvas px**: 1P `setViewport(0,0,GAME_WIDTH,GAME_HEIGHT)`; 2P
   `half = GAME_WIDTH/2` (640), halves `(0,0,640,800)` / `(640,0,640,800)`.
   Each half shows 320×400 world units — same visibility as today.
3. Screen-space rects currently sized/centred with GAME_WIDTH/HEIGHT switch
   to VIEW_W/VIEW_H: golden-hour wash (~666), `titleDim` (~816),
   `pauseDim` (~825). Positions `320,200` / `160,200` stay (VIEW space).
4. `gateFinish` text (~658): fontSize 9px → 18px.
5. Check for any other `GAME_WIDTH`/`GAME_HEIGHT` use in screen space
   (`grep -n GAME_WIDTH js/main.js`) — world-space uses (bounds, split
   halves in world units) must NOT be doubled.

### js/hud.js  (claimed file — wait)
6. All coordinates stay (VIEW space). Double every font size: the `L`
   layout sizes (`speedSize`, `mphSize`, `promptSize`, `popupSize`, …) at
   creation, plus hardcodes: `(touch?11:8)` (~103), `(touch?52:44)` (~119),
   `(touch?8:6)` (~153), `'11px'` seatText (~128). `MINIMAP` (~10) unchanged.
7. HUD graphics (`gfx` depth 100/102): line widths are in VIEW space and
   zoom-scaled like world graphics — leave as-is (proportional look kept).

### js/textures.js  (claimed file — wait)
8. Generalise `carFallbackCanvas` → `texCanvas(w, h)` (scaled ctx, logical
   w/h out). Regenerate at 2×: sand, road, wall, cactus, rock, pump,
   fountain, speedometer, fuel_gauge, minimap_frame, title, pause, dust,
   skid, and every `drawBuilding` texture (grep call sites).
9. **Tile phase risk**: `tileSprite` tiles at the texture's native size in
   world units, so a 128×128 sand canvas would tile at 128 world units
   (pattern 2× too big). Fix at the three tileSprite sites in `buildWorld`
   (main.js ~14, ~22): `setTileScale(0.5)` **and** re-derive
   `setTilePosition` phase empirically (screenshot the road/sand boundary;
   if phase fights, fallback = keep *ground tiles* at 1× — sand/road are
   noisy and magnification-soft is far less visible than on cars/HUD).
10. Car family untouched (4× bake already ≥1:1 at zoom 2); LINEAR loop
    unchanged.

### Verification (after edits)
11. `npm test` + `npm run check:course` (probes are geometry-based).
12. Screenshots vs. pre-bump: title screen, 1P race on open sand, 2P split,
    pause overlay, minimap legibility, touch layout in a 390×844 mobile
    viewport, finish-band gate text.
13. FPS spot check (headless + one real-browser run): 4× fill rate is the
    main risk; if it hurts, introduce a `RENDER_SCALE` constant (2 → 1.5/1)
    rather than reverting the whole pass.

## Before starting
- Add a claim row to `AGENT_NOTES.md` for `js/main.js, js/hud.js,
  js/textures.js` (and `tests/*.spec.js` only if probes need changes).
- Confirm the 22:50 claim is gone and `git status` is clean.