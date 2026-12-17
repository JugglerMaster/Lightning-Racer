# Agent tooling

How agents working in this repo should drive the game in a browser, and how to
make new 3D props for it. Two tools: **Playwright** (repeatable browser tests)
and **skap** (3D asset → top-down sprite). Plus a short note on the course-data
pipeline, since both tools touch it.

**Before editing any file**, check the claim table in `AGENT_NOTES.md`: if
another agent (or another session of yours) has claimed the file, wait for it
or ask the user instead of editing. Add your own row when you start and remove
it when you're done.

---

## Playwright — automated browser tests

The game has no build step and no module exports. Everything an agent needs is
reachable from page globals once the page has booted.

### Setup (once per machine)

```
npm install                                  # @playwright/test, pinned 1.65.2
npx playwright install chromium --only-shell # only if the browser is missing
```

The pinned version matters: Playwright refuses a browser build whose revision
doesn't match. The headless shell lives in the shared cache
(`%LOCALAPPDATA%\ms-playwright`), so a matching install reuses it.

### Running

```
npm test                    # whole suite, headless
npx playwright test tests/smoke.spec.js --reporter=line   # one file
npm run test:headed         # watch it happen
```

`playwright.config.js` boots `python server.py --port 8124` for the run
(`reuseExistingServer: !CI`) and kills it afterwards. Port 8092 is the
developer's own server; tests never use it. Probes that need world isolation
(cannon, tag) boot their own private servers on 8231/8232
(tests/dedicated-server.js). The full port map lives in AGENT_NOTES.md —
every agent uses different dev ports and never touches another's server.

### Driving the game (the pattern to copy for new tests)

- Boot gate: `main.js` fetches the course manifest, loads the chosen course
  file (`assets/courses/…`) and applies it *before*
  `new Phaser.Game(config)`, so wait for the game object first, then for the
  join handshake:

  ```js
  await page.goto('/');
  await page.fill('#nameInput', 'TestDriver');
  await page.click('#joinBtn');
  await page.waitForFunction(() => window.dustValley && window.dustValley.scene
    && window.dustValley.scene.scenes.length > 0, null, { timeout: 20000 });
  await page.waitForFunction(() => {
    const s = window.dustValley.scene.scenes[0];
    return !!(s && s.locals && s.locals.length && s.locals[0].net && s.locals[0].net.joined);
  }, null, { timeout: 20000 });
  ```

- Live state, all plain globals / object graphs:
  - `window.dustValley` — the `Phaser.Game`; `…scene.scenes[0]` — the scene.
  - `scene.locals[i]` — per-seat player: `.player` (container/sprite),
    `.roster[scene.locals[i].current]` (the car: `damage`, `fuel`), `.net`.
  - `world()`, `terrainAt(x, y)`, `roadBands()` — `js/world.js` globals.
  - `scene.damageSmoke`, `scene.crashBurst`, `scene.dust`, `scene.smoke` —
    particle emitters. To assert "particles happened", wrap the emitter:
    `const orig = e.emitParticleAt.bind(e); e.emitParticleAt = (...a) => { n++; return orig(...a); }`.
- Assert on geometry through `world()` (gates, bands, waypoints), not pixels:
  pixel checks are brittle, geometry checks are the contract.
- New specs go in `tests/*.spec.js`; `testDir: './tests'` picks them up.

### Gotchas learned the hard way

- **rAF throttling**: background tabs (and some unfocused setups) run the game
  loop at ~1 fps. Never assert with fixed `waitForTimeout` alone — poll with
  `waitForFunction`. Headless Playwright pages run rAF normally.
- **Headless WebGL is slow on CPU-only boxes**: headless Chromium falls back
  to SwiftShader (software GL), which rendered the game at ~12 fps here while
  Canvas2D ran the same page at 60 fps — the scene logic itself costs <1 ms per
  frame (measured with a preupdate/postupdate probe), so the rasterizer, not
  the game, was the bottleneck and every timing probe flaked. Tests force the
  Canvas path via `DUSTVALLEY_FORCE_CANVAS`: `server.py`'s index handler
  injects `window.FORCE_CANVAS` when it's set (same test-hook convention as
  `--dev`), `playwright.config.js` webServer.env + `tests/dedicated-server.js`
  set it for their servers, and collision-probe's own static server injects
  directly. Any new page-serving helper must honour the env var too. Real
  users keep Phaser's AUTO (WebGL) default.
- **Phaser's `delta` argument lies early in a page's life**: TimeStep clamps
  delta to a single target frame (~16.7 ms) for the first `panicMax` (120)
  frames after boot/focus/resume, so on a slow machine it reports 16.7 ms for
  frames that really took 100+ ms. `main.js update()` measures wall time from
  the raw rAF `time` argument instead — copy that pattern if a probe needs
  honest sim time.
- **No `/index.html` route**: `server.py` serves `/` and `/webgl-test.html`
  only. Health-check and `goto` URLs must be `/`.
- **Console-error assertions** must ignore favicon 404s (and ideally any
  expected 404), or the test fails for reasons unrelated to the change.
- **Join overlay refs/ids**: `#nameInput`, `#joinBtn`, `#joinForm`. The
  overlay is intentionally not stylable by agents (see BUGS/PLAN notes) —
  don't "fix" it.

### When to use which browser tool

- **Playwright** for anything that must stay working: assertions, regressions,
  CI-shaped runs. Prefer adding a spec over doing a thing by hand twice.
- **OpenCode in-app browser** (`browser.*`) for interactive looks: eyeballing a
  visual change, clicking through a flow once, reading console/network of a
  live session. It shows the person what you see; it is not repeatable.

---

## skap — 3D props → game sprites

`skap` is a CLI that treats game assets as plain three.js files
(`<name>.asset.js`): render orthographic views to PNG, check, animate and
export them. Installed from `C:\Users\Chris\Documents\GitHub\threeforge` and
`npm link`ed, so `skap` works from anywhere; renders go through the same
headless-shell Chromium as Playwright.

### When to use it

- You need a **new prop/sprite** (crate, sign, barrel, rock variant…) and
  hand-pixeling is the wrong tool: model it once in an asset file, render the
  top view at the game's pixel size, drop the PNG in.
- You need to **validate** an asset before shipping it: `skap check`.
- You need **geometry** elsewhere (print, another engine): `skap export`.
- You want a **contact sheet / clip preview** of an animated asset: `skap animate`.

### When NOT to use it

- Most game art already lives as procedural canvas work in `js/textures.js`
  (dirt, sand, walls, HUD). Don't reach for 3D when a fillRect will do.
- Anything 2D-authored (UI panels, minimap) — not skap's job.
- `draum` (sibling clone at `C:\Users\Chris\Documents\GitHub\draum`) is
  dormant: deps intentionally not installed. Don't touch or install it.

### Commands

```
skap check <asset.js>                       # static + build + quality checks
skap render <asset.js> --views top --size 64 --out out.png
skap render <asset.js> --views front,iso --size 256 --mode clay
skap export <asset.js> --format glb|obj|stl # glb: metres/Y-up; stl: mm/Z-up
skap animate <asset.js> --clip <name>       # contact-sheet PNG (+ optional MP4)
skap manifest [folder]                      # check+render every *.asset.js, write assets.manifest.json
skap view <path>                            # live viewer for a person (reloads on save)
skap init                                   # starter asset + AGENTS.md in a folder
```

Render flags worth knowing: `--views` (front/back/left/right/top/bottom/iso/
iso-back or `az/el` like `30/20`), `--size` px per view, `--out` (default
`.skap/renders/…`), `--mode` (shaded/wire/normals/clay/uv), `--preset`
(studio/sun/dark), `--clip`/`--t` for posed clips.

### Workflow for a game prop

1. Copy a template from `threeforge/examples/props/*.asset.js`.
2. `skap check` it, then `skap render <asset> --views top --size <px> --out assets/sprites/<key>.png`
   (the game's top-down view; size ≈ the sprite's world size in px).
3. Register the PNG as a texture next to the procedural keys in
   `js/textures.js` and use the key like any other sprite.
4. Re-run `npm test` — the smoke suite boots the whole world, so a bad texture
   key shows up as a console error there.

### Baking the game's car sprites

```
node tools/bake-car-sprites.mjs [--preview <dir>] [--out <js file>]
```

Bakes top-down sprites for every drivable / AI / parked car key from the
skap 3D models in `assets/cars/` and writes `js/car-sprites.js` (raw RGBA,
base64, loaded before `js/textures.js`). `js/textures.js` prefers those
pixels and falls back to the procedural `drawCarShape` path when the module
is missing, so a broken bake never bricks boot.

Pipeline per sprite: `skap render --views top --size 512` (AI variants and
the parked car via `--set body=…`) → key out the render's blue-grey grid
background (dark, `b−r ≥ 3`, `g−r ≤ 6` — the teal car bodies have a
strong `g−r` step so they survive the key) → keep the largest connected
component plus satellite parts (mirrors) inside an 8 px margin → crop →
**vertical flip** → box-filter to `SCALE` x the game grid (`--scale`,
default 4: 88×144 cars, 176×512 gust cloud, 128×64 wings). The 4x texture
keeps the 3D models' shading alive for rotation and any later resolution
bump; the tool emits `CAR_SPRITE_SCALE` next to the pixel table and sprites
scale back down by `CAR_BASE_SCALE` (= 1/scale, js/textures.js) so world
footprints stay 22×36 etc. Car-family textures get a LINEAR filter override
(the rest stay nearest) so turns don't step on texel edges.

The flip is a mirror, not a rotation: skap's top view is nose-down (+Z at
image bottom) *and* the roof digits are modelled top-toward-nose per the
sprite convention, so the raw render is a top-bottom mirror of the game
sprite. A 180° rotation mirrors the digits left-right ("72" mirrored
instead of "27"). Left-right already matches; only rows reverse.

Re-run after editing any `assets/cars/*.asset.js`, the body colours in the
tool's `SPRITES` table, or the key/segmentation logic. Verify with
`--preview` (nearest ×8 PNGs per sprite) and by extracting the live
textures headless; the smoke suite only catches missing keys, not bad
pixels — a mis-keyed background or a wrong flip looks fine to it.

---

## Live-race debug surface (race_debug)

`race_debug.py` + the eleven `/api/debug/*` routes (PLAN §51,
`MCP-DEBUG-PLAN.md`) give agents and the `dvctl` CLI a read-mostly window
into the server's own simulation state — since the §50 flip the server is
the sole authority, so there is exactly one truth to inspect.

### Turning it on

```sh
# fixed token — or omit DV_DEBUG_TOKEN and the server generates + prints one at boot
DV_DEBUG_TOKEN=... python server.py
# DV_DEBUG_TOKEN='' disables the whole surface; non-loopback peers are refused
# unless DV_DEBUG_ALLOW_LAN=1
```

Writes need `DV_DEBUG_WRITE=1` — without it every `act` answers as a
dry-run preview only. `confirm: true` is enforced server-side for kick,
race start, and control-mode restart. Publishing a GitHub issue additionally
needs `DV_DEBUG_REPORT=1` and goes through `gh --body-file` (the body never
rides a command line). Tokens are redacted from incidents/drafts/gh output;
the boot banner is the only place a generated token appears.

### dvctl (no MCP required)

```sh
node tools/dvctl.mjs rooms
node tools/dvctl.mjs view dust-valley
node tools/dvctl.mjs diagnose dust-valley p1
node tools/dvctl.mjs events dust-valley --kind inputs --limit 50
node tools/dvctl.mjs act unstuck --room dust-valley --player p1 \
    --reason "wedged at the G2 post"                 # dry-run preview
node tools/dvctl.mjs act unstuck --room dust-valley --player p1 \
    --reason "wedged at the G2 post" --apply --key inc-001   # needs DV_DEBUG_WRITE=1
node tools/dvctl.mjs capture dust-valley p1 "stuck at G2"
node tools/dvctl.mjs pings --room dust-valley
node tools/dvctl.mjs ping-evidence dust-valley ping-abc123
node tools/dvctl.mjs ping-delete dust-valley ping-abc123
node tools/dvctl.mjs local-report inc-20261217-000000-abc123
```

`DV_DEBUG_URL` overrides the base (default `http://127.0.0.1:8000` — the
server's default port); `DV_DEBUG_TOKEN` must match the running server's.
The CLI is thin on purpose: every rule (auth, dry_run default, reason
requirement, env gates, redaction) lives in `race_debug.py`.

### dvdebug MCP server

Registered project-local in `opencode.jsonc` — Code Mode tools
`tools.dvdebug.*`. The adapter needs `DV_DEBUG_TOKEN` exported in the
environment OpenCode runs from; it connects to the game server lazily, so a
dead server costs nothing at boot. Gated-out tools are hidden from
`tools/list`, and unknown/gated names answer with one identical message so
the gates can't be probed.

### Marshal ping → AI bug report

The marshal panel's **PING SPOT** button is the recording trigger itself:
the server snapshots nearby actors immediately and accrues ring rows around
the spot for a bounded window (`DV_PING_WATCH_S`, default 30 s;
`DV_PING_RADIUS`, default 300; ≤1800 rows/ping; the 8 most recent pings
kept). Evidence accrues with no agent connected. The AI pulls it later
(`pings` / `ping-evidence`) and files the report into `reports/` + a
BUGS.md stub with `file_local_report` — automatic, no confirm, never
published. `incidents/` is gitignored raw evidence; filed reports land
uncommitted. Once a ping is resolved (or mis-pinged), `ping-delete` /
`delete_ping` drops it from the ring — record, pre-snapshot and watch
rows included. The records are RAM-only (bounded ring per room), nothing
is ever written to disk for them, and a delete is permanent.

`tests/debug-mcp-probe.spec.js` covers the whole surface on four
gate-variant servers (:8256–:8259) with the mock gh behind `DV_GH_BIN`
(a PATH-prepended fake can never win on Windows — the loader tries every
PATHEXT extension across all PATH dirs, so an installed gh.exe beats it)
— see AGENT_NOTES.md's port table.

---

## AI traffic debugging (no browser needed)

`python tools/sim-ai.py <patrol|damaged|convoy|fuelout> [seconds]` steps the
real server `Game.update_ai` headless — no socket, no page — and watches for
stacked clusters (3+ cars within 60 px) and sustained sub-42 px contact (cars
are 22x36 px, separation floor 42 px, so any sustained reading is the old
"AI clump" bug shape). `fuelout` spawns all four at fuel 0 staggered along
the pump approach and adds service-queue telemetry (per-car errand span,
phase jams, pump-zone crush, fuel starvation) — ping-34cafd's shape. Exit
code 1 when any pair holds continuous contact > 0.5 s, is blocked behind a
slower leader > 12 s, or (fuelout) a car goes unserved, starves below 0.10
fuel for > 30 s, or jams a service phase. Use it after touching `update_ai`
(server.py) or `updateTraffic` (js/cars.js) — the two must stay in parity:
same car-following curve, same separation.

---

## Course data (LDtk)

Both tools above sit on top of the course pipeline, so know it:

- Course files live under `assets/courses/` and are listed by the
  `courses.json` manifest (`{ id, name, author, file, preview }`).
  `assets/courses/dust-valley.ldtk` is the **single source of truth** for
  its geometry: roads, gates, buildings, props, parked cars, services,
  AI waypoints/spawns, fountain.
- Client: `js/ldtk.js` parses a course; `js/world.js` `applyCourse()`
  overwrites the built-in constants at boot (before the first scene);
  constants are the fallback if the file is missing/broken. The manifest
  drives which file `bootGame()` loads (saved choice in `dv_course`
  localStorage, else the first entry).
- Server: `server.py` parses the same file per course id (`Course`
  built lazily by `get_room`) for gates, waypoints and world size (same
  fallback rule).
- Regenerate from the constants after editing `js/world.js`:
  `node tools/make-course-ldtk.mjs`. After that, edit the course in the map
  editor (`/editor.html`, see below) or the LDtk editor directly — the
  generator is a migration/reset tool, not something to run every commit.
- Gate/waypoint order is explicit (`index` fields), so reordering entities in
  the editor is safe; `AI_SPAWN.wp` points at waypoint indices.
- **Map editor**: `/editor.html` (linked from the join form) is a standalone
  canvas editor over the same course document — band/gate/node/edge/spawn/
  service tools, live road-graph validation, load any registered map to fork
  it, Save downloads the `.ldtk`, Publish (`POST /api/publish`) validates and
  registers a NEW course id (immutable; refuses ring-band/gate/graph/world
  problems the client would choke on). The serialization lives in
  `js/ldtk-export.js` — the same module the generator runs, so editor output
  and `make-course-ldtk.mjs` output can't drift. Published maps are written
  into `assets/courses/` + appended to `courses.json` and joinable
  immediately; they live on the server's filesystem (no database).

### Parity check

The client (`js/ldtk.js`) and the server (`server.py` `Course`) parse
the file with deliberately tolerant, independent parsers — so a hand edit can
satisfy one parser and break the other, and the two sides then silently
disagree about the same course. `npm run check:course` (also runs first in
`npm test`; `--course <id>` to pick another entry) parses a course file on
both sides and diffs the EFFECTIVE
geometry: world size/wall, gates and waypoints by index, road bands as a set
of rects (plus the client's four-ring-band requirement), AI spawns (ids
`a0..aN`, key/name/coords/heading/cruise/wp, 1e-6 tolerance) and the fountain
gate (server `FOUNTAIN_X/Y/R` vs the client's services-layer `fountain`
InteractPoint — NOT the misc-layer visual basin). It exits 1 on any mismatch,
and also when either side silently fell back to its built-in constants (the
same drift shape — e.g. the server's fallback still carries the pre-fix
narrow gas-pump driveway).

Run it after any hand edit to a course file under `assets/courses/` (LDtk
editor or direct) and after any change to either parser. The server half is
`tools/dump-course-state.py`: it imports `server.py`, builds the `Course`
and prints the effective geometry as JSON; the client half runs `js/ldtk.js`
+ `js/world.js` in a bare vm context (the `tools/make-course-ldtk.mjs`
technique).
