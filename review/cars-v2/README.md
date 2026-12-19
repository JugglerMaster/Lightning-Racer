# Cars v2 — depth & multi-tone review

Visual upgrade of all six racers, **under review**. Production is untouched:
`assets/cars/*.asset.js` and `js/car-sprites.js` still hold the current models
and sprites. Nothing here ships until the review sheets are approved.

Each sheet (`sheets/<car>-s8.png`, `-s16.png`, `-s64.png`) shows the car in
three colourways: the **production ORIGINAL** on the new model — that is the
player car — then the two multi-tone schemes that become the **AI-traffic
colourways** (review verdict 2026-12-19; v1's dark fourth scheme per car is
dropped). Scales: 8 is game-accurate (22×36 px, blaze 11×36), 16 doubles it
for detail inspection, and 64 is the detail rung — same geometry, 4× the
pixels per grid cell. Source renders are 512 / 1024 / 4096 px for 8 / 16 / 64
(the 4096 rung needed skap's `--size` cap raised from 2048; that cap now lives
in the skap repo's CLI, uncommitted there).

## What changed on the models

Vendored from production, then extended (see each asset's header):

- **Body / trim / accent colour params** — one model file renders every scheme
  (the bake's per-sprite recolour pass is gone; colour is a model param now).
- **Depth**: bevelled body sections (`rbox`), rim shading on the flat tops
  (`crown`), panel-gap seams at section breaks.
- **Details**: ducktail wings with accent end plates, hood vents, twin exhausts
  with accent tips, glinting glass, treaded tyres, spare tyres (bed/flat or
  tailgate/vertical per car), roll bars/hoops, fender flares, light bars.
- **Shadow** is composited by the sheet tool, not baked: a soft silhouette
  offset lower-right (light from upper-left) under each car.

### Per-car deviations from the original plan

| Car | Deviation |
|---|---|
| Comet | none — full treatment (vents, ducktail, twin exhausts, treaded tyres) |
| Boulder | **No roof rack** — the cab roof carries the #8 (production design); a rack would cover it |
| Mosey | **No rear spare** (sedan boot too shallow for a readable spare); roll bar is a **low hoop**, not a full cage, to keep the sedan silhouette |
| Ridge | Keeps the **vertical tailgate spare** (now with accent tie-down straps); light bar on the front roof-rack bar |
| Sparkle | Shares the Comet racer silhouette, **minus hood vents** (roof carries the #5 in the stripe zone) |
| Blaze | **Rebuilt from scratch as a dragster** (review verdict 2026-12-19: the half-width hot rod "didn't pass"). Narrow fuselage, pin snout, tiny front slicks on axle struts, exposed engine + headers, and massive rear slicks — 1.16 m across, 0.46 m wide each, so each wheel is nearly as wide as the 0.48 m body and together they span the full 11 px grid. The squashed-tyre construction (`REAR_SQUASH`) stays so the crowns sit under the body top. Supersedes the 2026-12-09/10 "stance stays exactly as it is" constraint |

## Palette rules (why the hexes look the way they do)

The bake keys sprites out of the render using the hue test
`b-r >= 3 && g-r <= 6 && r < 90` (blue-grey backdrop family). A cool dark body
colour lands inside that family and gets **keyed away with the backdrop** —
measured on early renders: cool gunmetal lost 33 % of the car, blue-tinged noir
lost 50 %. `tint()`-derived highlight strips inherit the body's balance, so a
cool albedo loses whole faces, not just edges.

Every scheme colour below therefore stays out of the family:

- warm or strictly neutral (`b - r <= 0`), **or**
- saturated (g-r >= 14 — the teal/green family the production palette uses), **or**
- light (r >= 160, so even shade faces clear `r >= 90`).

`audit_schemes()` in `tools/review-sheet.py` enforces this on the albedo and
fails the build on any clash. Shade-face-only clips are tolerable (production
sparkle `#a05ce8` has them too).

### Scheme table (body / trim / accent)

| Car | ORIGINAL (player) | 2 (AI) | 3 (AI) |
|---|---|---|---|
| comet | `#d43f2f` `#e8e2d4` `#8a8a8a` | Gunmetal `#55524c` `#d8d8d8` `#b8b4ac` | Soot `#2a2a2c` `#8a8a8a` `#6b6259` |
| boulder | `#c8a878` `#5d4030` `#8a8a8a` | Rust `#8a4a2a` `#3d2a1e` `#b8b0a4` | Dust `#b8a888` `#6b5a44` `#8a8a8a` |
| mosey | `#3d5d6b` `#e8e2d4` `#8a8a8a` | Steel `#72706a` `#d8d8d8` `#a29e96` | Moss `#5d6b4a` `#c8c0a8` `#8a7a5a` |
| ridge | `#3d7a3d` `#5d4030` `#8a8a8a` | Pine `#2a4a30` `#5d4030` `#8a8a8a` | Scout `#6b6250` `#4a3a2a` `#b0a894` |
| sparkle | `#a05ce8` `#e8e2d4` `#8a8a8a` | Dusk `#a88ac4` `#e8e0ee` `#9a8aa6` | Lilac dust `#b8a8c8` `#e8e2d4` `#a89aae` |
| blaze | `#e8641f` `#e8e2d4` `#8a8a8a` | Flare `#f07828` `#e8e2d4` `#8a8a8a` | Soot `#2a2a2c` `#8a8a8a` `#b8b0a4` |

ORIGINAL panels re-render the review model in the production body colours with
a neutral steel accent (`#8a8a8a`) for the new depth details — the production
sprite had no accent role.

## Pipeline

1. **Render** — `tools/review-sheet.py` shells out to the skap CLI for each
   (car, scheme): `skap render <car>.asset.js --views top --size <source px>
   --set body=... trim=... accent=...`, cached in `renders/raw/` (1024 px raws
   keep their v1 filename; other source sizes get an `-r<size>` suffix so the
   cache never mixes resolutions). Raw renders are nose-down and carry skap's
   overlay labels; both are handled downstream.
2. **Key** — `background_mask()` applies the production bake's exact rule:
   hue test, largest component wins, plus satellite components ≥ 30 px inside
   the car's bounds (+8 px). No border connectivity — a dark body bridging to
   the backdrop via its cast shadow merges into one component otherwise.
3. **Sprite** — box-downscale the premultiplied channels over the coverage
   mask to scale px per grid cell (8 / 16 / 64; no upscaling), colour =
   mean/mean-ratio, alpha = coverage × 255. Cached per scheme per scale in
   `renders/`.
4. **Sheet** — one row of panels per car per scale (player car first, then the
   two AI-traffic colourways) with labels, colour swatches, and the composited
   soft shadow.

Raw renders are cached: re-running only re-renders schemes whose cache is
missing (`--force` to rebuild anyway). Deleting a cached raw after changing a
scheme colour is the usual way to force one.

### Toolchain

- **Node** is not on PATH: `/nix/store/5a8ysg1jnj8jmzzyfcfw7rvpvnp5rfpa-nodejs-24.15.0/bin`
  (the script picks it up via `NODE_BIN`, or put it on PATH).
- **skap**: `~/Documents/git/skap` (built; `bin/skap.js`).
- **Python env**: `/tmp/opencode/review-venv` (numpy, Pillow) — ephemeral;
  recreate with `python -m venv` + `pip install numpy pillow`.
- `tools/extract-reference.py` decodes the production `js/car-sprites.js`
  base64 into `reference/*.png` for before/after comparison.

### Regenerate

```sh
/tmp/opencode/review-venv/bin/python review/cars-v2/tools/review-sheet.py --scale all
# --scale 8|16|64|both|all; --car comet --car boulder ... to limit;
# --force to re-render cached schemes (e.g. after changing a model)
```

## Approve & port (once sheets are approved)

1. Pick the approved scheme set per car (panel 1 is the player car; panels 2–3
   are the AI-traffic colourways — edit `SCHEMES` to the keepers).
2. Copy `review/cars-v2/<car>.asset.js` over `assets/cars/<car>.asset.js`,
   fixing the import path (`./lib/carkit.js` → `./carkit.js`) and dropping the
   `review-v2` tag.
3. Port the new carkit helpers (`tint`, `crown`, `gap`, `flares`, `spareFlat`,
   `rollBar`, `lightBar`, `exhaust`, `glint`, `wheels(opts.tread)`, `treadTire`)
   into `assets/cars/carkit.js`; existing exports are unchanged, so current
   models keep working.
4. Re-bake sprites with `node tools/bake-car-sprites.mjs` (skap on PATH; the
   bake recolours via the asset's colour params — no per-sprite tint needed).
5. `npm test` (course parity + roster checks) before committing.
