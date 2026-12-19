# Lightning Racer — car 3D assets

The game's six cars (Comet, Boulder, Mosey, Ridge, plus the player-only Sparkle and Blaze),
rebuilt as skap three.js assets from the code-drawn top-down sprites in `js/textures.js`
(`drawCarShape` / `drawCarSprite`). No existing game files are referenced by or modified for
these assets; they are standalone.

## Files

| File | What it is |
|---|---|
| `carkit.js` | Shared helpers (sprite→world mapping, boxes, per-axle wheels, axle shafts, glyphs). **Ship it with the assets** — every `*.asset.js` imports it. |
| `comet.asset.js` | Racer: tapered nose, rear wing, "27" roof glyphs. Default body `#d43f2f`. |
| `boulder.asset.js` | Pickup: cab, open bed with slats, tailgate. Default body `#c8a878`. |
| `mosey.asset.js` | Sedan: rounded volumes (RoundedBoxGeometry), bonnet/boot stripe caps. Default body `#3d5d6b`. |
| `ridge.asset.js` | Jeep: boxy body, roof rack, **vertical** tailgate spare. Default body `#3d7a3d`. |
| `sparkle.asset.js` | Player-only gust racer (PLAN §7): slim fronts + wide rear slicks, roof number. Default body `#a05ce8`. No `-ai` traffic variant. |
| `blaze.asset.js` | Player-only flying hot rod (PLAN §9): **half-width** dragster stance (11 px grid), blower, side exhausts, no axle shafts (body is half width — no track gap). Default body `#e8641f`. No `-ai` traffic variant. |
| `glb/*.glb` | Pre-built binary exports (see below). |

## Pre-built GLBs (`glb/`)

Metres, Y-up, one vertex-coloured material per car, `wheels` animation clip included.
The `-ai` files are the AI traffic variants (body recoloured only):

| Player | AI traffic | AI body colour |
|---|---|---|
| `comet.glb` | `comet-ai.glb` | `#2b4a6b` |
| `boulder.glb` | `boulder-ai.glb` | `#d4c4a4` |
| `mosey.glb` | `mosey-ai.glb` | `#6b8a9a` |
| `ridge.glb` | `ridge-ai.glb` | `#4a6b3d` |

Sparkle and Blaze are **player-selectable only** (`js/cars.js` ROSTER slots 5–6); AI traffic
drives the four recolor variants above, so they have no `-ai` exports:

| Player | Player colour | Traffic colour (recolor of another car) |
|---|---|---|
| `sparkle.glb` | `#a05ce8` | — |
| `blaze.glb` | `#e8641f` | — |

If your pipeline can set params at build time instead of using pre-baked files, re-export with:

```
skap export assets/cars/comet.asset.js --set body=#2b4a6b --format glb --out <path>
```

## Conventions baked into the models

- **Grid**: the sprites are 22 × 36 px at 1 px = 0.09 m. Cars are 1.98 m (over wheels) × 3.24 m,
  centred on the origin, base exactly at y = 0 (tyres touch the ground).
- **Orientation**: nose points **+Z**. The game's sprites are drawn nose-up; skap's `top` render
  view puts +Z at the image bottom, so renders appear nose-down until rotated 180°.
- **Parts**: one merged mesh named `shell` (all bodywork, vertex colours), plus four wheel groups
  named `wheel-fl`, `wheel-fr`, `wheel-rl`, `wheel-rr` (each with a single tyre mesh).
- **Clip**: `wheels` — 1 s looped spin of all four wheel groups about X (forward roll = +Z).
- **Material**: one `MeshStandardMaterial` with `vertexColors: true` per car; colours are the
  game's palettes from `js/textures.js` (outline `#1a1a1a`, window `#3d3d3d`, tire `#2b2b2b`,
  headlight `#e8e2d4`, taillight `#c8402e`).
- **Stance**: `carkit.wheels(mat, zFront, zRear, opts)` takes `opts.x` (track half-width) and
  per-axle `opts.front` / `opts.rear` `{ r, w }` (radius / width) so each car family carries its
  own rubber — e.g. comet/sparkle slim fronts (r 0.25, w 0.12) with wide rear slicks
  (r 0.29, w 0.18); boulder r 0.32 all round; mosey r 0.25 tucked; ridge r 0.37 off-road on the
  widest track.
- **Axle shafts**: `carkit.axles(zFront, zRear, opts)` merges visible axle cylinders into the
  `shell` mesh at each axle so the wheels read as connected. Blaze deliberately has **no axle
  shafts** — its body is half width with no track gap for one to show (see its header comment).
- **Spares**: Ridge's tailgate spare is **vertical** (standing against the tailgate), not lying
  flat. Both the 3D model and the `js/textures.js` fallback sprite draw it that way.

## Baked game sprites

The runtime game does **not** load the GLBs — it uses top-down sprites baked from these same
models: `node tools/bake-car-sprites.mjs` rasterises every `*.asset.js` (through skap) into
`js/car-sprites.js`, which `js/textures.js` prefers over its hand-drawn fallbacks (kept in
sync by hand). The asset files are therefore the source of truth for wheel/axle/spare
geometry; after editing one, re-run the bake (and `skap check` the asset) rather than
hand-editing `js/car-sprites.js`.

## Surface grunge

Every roster car carries a `texture` param (on by default): `carkit.worldUV()` remaps the merged
shell's UVs to world space (0.5 m per repeat) so `carkit.grunge()` -- a deterministic 512 px
canvas map of fine grain, dirt blotches and rust flecks -- keeps its real-world size across every
part and multiplies over the vertex colours, so scheme palettes still own the hue. Per-car seeds
and wear levels match each car's role (boulder and ridge rusty, sparkle near-clean, blaze sooty).
The map is bake-time only: the game ships the baked pixels and the hand-drawn `js/textures.js`
fallback sprites stay unchanged. For a clean reference sprite, flip the `texture` default off
and re-bake.

## Editing / rebuilding

Requires the `skap` CLI (npm-linked to the threeforge repo) and Node. From this project root:

```
skap check  assets/cars/comet.asset.js                  # validate one car
skap render assets/cars/comet.asset.js --views "top,iso" --size 512
skap manifest assets/cars                               # check all + write assets.manifest.json
```

`.asset.js` files are plain ES modules (`export const asset`, `export const params`,
`export default build({...}) → Object3D`, optional `export const clips`) — edit them directly;
`body` is a `color` param so traffic variants reuse the same source. Scratch output lives in
`assets/cars/.skap/` (gitignored).
