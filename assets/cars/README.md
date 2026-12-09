# Lightning Racer — car 3D assets

The game's four cars (Comet, Boulder, Mosey, Ridge), rebuilt as skap three.js assets from
the code-drawn top-down sprites in `js/textures.js` (`drawCarShape` / `drawCarSprite`).
No existing game files are referenced by or modified for these assets; they are standalone.

## Files

| File | What it is |
|---|---|
| `carkit.js` | Shared helpers (sprite→world mapping, boxes, wheels, glyphs). **Ship it with the assets** — every `*.asset.js` imports it. |
| `comet.asset.js` | Racer: tapered nose, rear wing, "27" roof glyphs. Default body `#d43f2f`. |
| `boulder.asset.js` | Pickup: cab, open bed with slats, tailgate. Default body `#c8a878`. |
| `mosey.asset.js` | Sedan: rounded volumes (RoundedBoxGeometry), bonnet/boot stripe caps. Default body `#3d5d6b`. |
| `ridge.asset.js` | Jeep: boxy body, roof rack, tailgate spare tire. Default body `#3d7a3d`. |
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
