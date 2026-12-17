# Dust Valley

A top-down browser racing game set in a desert town. Drive a custom roster of
six cars, patrol the dirt loop, set race/tag/dance modes through a plaza, and
play with up to 10 drivers online — or offline on one PC with 1+ seats.

Built with **Phaser 3.90.0** (loaded from a CDN) plus a small Python server
that owns the multiplayer sync and AI traffic. No build step, no npm, no
framework beyond nothing the browser doesn't already ship.


## Quick start

Requirements: Python 3 with the `aiohttp` package installed.

```sh
pip install aiohttp
python server.py
```

The server serves the game **and** the WebSocket endpoint on the same port:

```
  local: http://localhost:8000
  LAN:   http://<your-LAN-IP>:8000
  webgl test: http://localhost:8000/webgl-test.html
```

Open `http://localhost:8000` in a browser.

Options:

```sh
python server.py --host 0.0.0.0 --port 8000
```

> **Note:** the game loads Phaser from a CDN at page load. For fully offline
> play you need network access the first time (or a cached CDN response);
> nothing besides the page itself is downloaded/needed at runtime.

`python server.py` runs the game as a single-process, single-port server:
static files plus a `/ws` WebSocket. The server owns the AI traffic logic and
resolves dynamic contacts between players — each client still simulates its
own car and static collisions locally.

## Playing

### Screens

- **Join panel** — enter your name, pick 1 or 2 seats on this PC, and pick
  your starting car. "Play offline instead" and "webgl test" links live here
  too.
- **In-game** — free-roam desert with AI traffic, buildings (gas pump, mechanic
  shop, burger dog), race/tag modes at the fountain plaza.
- **Fountain plaza menu** — park near the fountain at the plaza (speed <= 45).
  The number keys are the menu: while it is open, pressing **1**…**5** fires
  **RACE** (6 gates, 3 laps), **TAG**, **STOP** (end the run), **RESTART** or
  **DANCE** directly — no cursor, no confirm. The HUD shows one strip entry
  per item with its key, blocked ones dimmed; a blocked press answers with the
  reason (NEED 2+ DRIVERS, STOP AT THE PLAZA, MODE ALREADY RUNNING, NO MODE
  RUNNING). RACE/TAG need 2+ online drivers; DANCE works solo. On touch the
  same items are tappable in the on-screen panel.
- **Race results** — shown after race/tag runs; finishers carry their
  lap times and a `PB!` marker on a row that set the room's best lap.
- **Best laps** — the server is the timing authority: it times every lap
  and keeps the room's best per car in `records.json` (survives restarts).
  The HUD lap line shows the live lap plus the room best and the gap to it,
  and a new record broadcasts to everyone.
- **Pause** — RESUME / CONTROLS / FX / BLOOM / EXIT TO MENU.
- **Touch mode** — analog drive stick + boost/ability/handbrake/interact +
  top row (CYCLE car, pause, move-reposition, RESET).

### Controls (default bindings)

Bindings are per-seat and rebindable in the Controls panel (and RESET DEFAULTS
per panel). Storage key `dustValleyBinds`.

| Action | Seat 1 (Player 1) | Seat 2 (Player 2) |
| --- | --- | --- |
| Accelerate | `ArrowUp` | `W` |
| Brake / Reverse | `ArrowDown` | `S` |
| Steer left | `ArrowLeft` | `A` |
| Steer right | `ArrowRight` | `D` |
| Boost | `Space` | `Q` |
| Handbrake | `ShiftLeft` | `C` |
| Interact | `E` | `F` |
| Interact (alt) | `Numpad0` | `R` |
| Car ability | `F` | `G` |
| Car 1–6 | `1`–`6` (both seats) | `1`–`6` |
| Mute sound | `M` (both seats) | `M` |

The controls panel also shows a steering-sensitivity slider (per-seat, saved
as `dv_handling`) and an **AI driver mode** toggle:

- **kid** — full autopilot: the AI sets throttle/steer/handbrake/interact as
  if it were a human player.
- **assist** — steering-only assist; you keep gas, brakes, handbrake, boost.
- **manual** — no AI steering at all (per-seat, saved as `dv_handling`).

### Split-screen

One PC, one keyboard: Seat 1 (Player 1) defaults to arrows, Seat 2 (Player 2)
defaults to WASD — so both can drive simultaneously on one machine. Both
seats are tracked in localStorage, including the roster/fuel/damage bundle,
so a 2-seat session starts clean every time.

### Touch mode

Touch layout (per-pointerId multi-touch, buttons and analog stick):

- Bottom-left **analog stick** for throttle/steering (`steerX` / `throttleY`
  axes, passed through the same `DustKeys` polling abstraction as keyboard).
- Right side **F** (ability) and **BOOST** buttons.
- Top row: **CYCLE** (tap to advance to the next car in the roster — the
  button shows the car you are driving; like the 1–6 keys, swapping only
  works parked at the mechanic shop, speed <= 45), interact (E), handbrake,
  pause, **MOVE** (tap to reposition the layout — persisted as
  `dustValleyTouchLayout`), **RESET**.

One phone = one seat (Seat 0). Force the overlay on any device with
`?touch=1`. In a portrait viewport the game area is letterboxed with the touch overlay laid out below it.

### Gamepad

Plug in a controller (Firefox-first; standard mapping) and press any button
to claim the next free seat — pads seat themselves mid-game, and a toast
names the pairing. Default arcade layout:

| Action | Button |
| --- | --- |
| Accelerate / brake-reverse | A / B |
| Steer | left stick X (D-pad ←/→ as binary fallback) |
| Boost / car ability | X / Y |
| Interact / handbrake | LB / RS click |
| Cycle car | RB |
| Mute / pause | Select / Start |

Every button is remappable: the CONTROLS panel grows a green pad cell on
each row (plus a GAMEPAD group for cycle/pause) — click a cell, press the
pad button you want, and a conflicting bind swaps with it. The left stick's
steering axis is structural (not remappable); car-select 1–6 and the alt
interact start unbound but can be bound like anything else. While the
CONTROLS panel or marshal dock is open the pad holds still, and it drops
whatever it was holding the moment one of them takes over.

### Cars & abilities

The roster is six cars (`js/cars.js`, `ROSTER`) — every car is drivable by a
seat and reused for AI traffic. The server derives its validated car lists
from a manifest generated off the same ROSTER (`assets/cars/roster.json`,
regenerate with `node tools/dump-car-roster.mjs`; `npm run check:roster`
fails the suite on drift):

| Car | Stats | Ability |
| --- | --- | --- |
| **Comet** | fast, fragile, thirsty | **NITRO** — ~96px dash with i-frames (0.3s), `cd 6s` |
| **Boulder** | slow, tough, low fuel | **CHARGE** — ~1s unstoppable burst (200% speed, steering only), `cd 7s` |
| **Mosey** | balanced, sips fuel | **SILK RIDE** — 5s of drift speed retention, passes through objects, invisible to other players, `cd 8s` |
| **Ridge** | jeep, owns the sand | **CANNON** — 240px shell with a 40px blast, ~0.22 damage + knockback, `cd 6s` |
| **Sparkle** | fast, gusty, light | **GUST** — 1.2s wind corridor ahead: +35% top speed, +50% accel; the first cloud touch throws cars ~280 px down the lane |
| **Blaze** | loose, loud, flies | **FLIGHT** — 3s airborne over cars and objects, immune to every damage path, `cd 7s` |

Abilities fire via the seat's ability bind (`F` seat 0, `G` seat 1),
or via the touch ability button - not via the car-select keys (`1`-`6`),
which swap cars outside the fountain menu and directly activate the
matching fountain item while the menu is open. Most modes are also
reachable via the fountain plaza menu.

### Other mechanics

- **Burger Dog** — interact point (same style as refuel); eating fills the
  **boost meter** and adds a little fuel. Boost is activated by holding
  **Space**: +40% top speed and acceleration while held, draining the
  meter only while held, recharging over time.
- **Refuel/repair** — the car services itself at the gas pump / mechanic
  shop; AI traffic does the same automatically.
- **Tow truck** — out of fuel anywhere except the pump, the game calls the
  free tow truck (coast to a stop, hold 2s, land at the pump). Applies to both
  your seat and AI traffic.
- **Network particles** — brakes, crashes and damage smoke visible to all
  players (via `/ws` sync).
- **Corner-jump ramp** — a diagonal asphalt launch pad runs SW off the right
  straight's west edge into the sand. A grounded car over 40 px/s is launched
  momentum-only (velocity scaled along its own heading, never re-aimed): 1.5 s
  of flight with live steering, then a soft landing. AI traffic ignores it.
- **Race-start grace** — for 2 s after GO your car phases through everything
  dynamic (other seats, traffic, parked cars, buildings), so the packed grid
  drives off clean instead of grinding each other apart. The map walls stay
  solid.

### Visuals

- **Desert noir** — the world reads as golden hour: the sun sits high
  upper-left, shadows rake down-right from every building, prop and car,
  the asphalt carries baked oil stains and skid marks, and tumbleweeds
  ride the wind across the sand.
- **Post-FX grade** — on WebGL, a gentle color grade and a soft corner
  vignette set the noir mood, and crashes and the dance floor carry real
  additive glow. It costs a little GPU; that's what the toggle is for.
- **Dusk lighting** — on WebGL, a cool twilight veil settles over the
  valley and every car carries a headlight cone that burns through it;
  crash flashes and the dance-floor strobe light the sand too.
- **Town life** — after dark the valley lights up: neon DINER / MOTEL /
  GAS signs flicker over their rooflines, streetlamps pool warm light on
  the road shoulders, and doorway spills graze the facades — all of it
  burning holes through the dusk veil.
- **Day/night** — the valley runs on a twelve-minute clock: morning
  cools the sand, noon clears it, dusk settles the reference shade back
  in, and the town's neon, lamps and doorway spills fade up with the
  dark. Pause freezes the sky with the race.
- **Particle bloom** — the pause-menu **BLOOM** button (or `?bloom=off`)
  adds a soft light-bleed to the boost flames and cannon blasts: every
  spark also throws a faint additive halo that lingers a beat longer
  than the spark. No render targets, no shader pass — the pixel art stays
  exactly as crisp as you left it.
- **Realistic dirt** — the desert no longer reads as beach sand: a muted
  brown tile carrying grain dither, wind ripples, speckle clusters and
  pebbles, plus large soft tonal patches scattered across the valley so
  the ground never repeats like wallpaper. All baked at boot; zero GPU
  cost, both renderers.
- **Minimap that mirrors the course** — the map draws the loaded world,
  not a fixed diagram: rounded ring corners at the world's own fillet
  radii, the corner-jump ramps as angled stubs with lit lips, and the
  fountain plaza as the circle the world paints.
- **WebGL required** — the game renders with WebGL; a browser that can't
  provide it gets a styled boot notice instead of a broken canvas.
- **FX toggle** — the pause-menu **FX** button (or `?fx=off` in the URL)
  drops the atmosphere layer — raked shadows, tumbleweeds, wind dust,
  exhaust puffs, speed lines, crash sparks, neon signs and streetlamps —
  and the whole post-FX stack (grade, vignette, glow, dusk veil), and
  hides the **BLOOM** sub-toggle — for low-end machines. The baked world
  wear stays; your choice is remembered between visits.

### Multiplayer

Up to **10 players** per room. Joining spins up a WebSocket session on the
same port as static files; each client still simulates its own car and
static collisions locally — the server resolves dynamic contacts, runs
shared AI traffic (`js/trafficbrain.js`) and drives race/tag state.

Online joining is idempotent across reconnects; the game degrades to offline
mode (with a visible status line) if the server is unreachable or the room
is full.

## Game state & persistence

All persistent state lives in the browser (`localStorage`), never on the
server:

- `dustValleyBinds` — keyboard bindings per seat
- `dv_handling` — AI driver mode / steering sensitivity per seat
- `dustValleyTouchLayout` — touch layout (move positions)
- `dv_local_players` — seats on this PC (split-screen toggle)
- `dv_course` — the course chosen in the join form's map list (§15)
- Car roster/fuel/damage bundle per seat (split-screen)

## Housekeeping

- **Course geometry** — courses live in `assets/courses/`: one `.ldtk` per
  course plus a `courses.json` manifest (the registry, PLAN.md §15). Each
  file is the source of truth for its course's geometry, loaded by
  `js/ldtk.js` and `server.py` (one room per course). To regenerate
  dust-valley from the built-in `js/world.js` constants (e.g. after editing
  `WORLD_W/H`, `RACE_GATES`, spawns, waypoint graphs):

  ```sh
  node tools/make-course-ldtk.mjs
  ```

- **Map editor** — open `/editor.html` (or "+ create a new map" on the join
  form): a canvas editor for any registered course (load to fork, or start
  from a template) with band/gate/graph/spawn tools, live road-graph
  validation, and **Publish**, which validates the map and registers it as a
  new course id on the server — it appears in the join form's map list
  immediately. Serialization is shared with the generator (`js/ldtk-export.js`),
  so editor output and `make-course-ldtk.mjs` output can't drift. Published
  ids are immutable: edits publish under a new id.

- **AI regression sim** — `tools/sim-ai.py`: headless sim of the AI traffic
  (patrol / damaged / convoy scenarios). Exits 1 if more than 0.5% of frames
  show a min car-pair distance under 42 px (stacked-pack symptom; spawn bunching in the convoy scenario excepted).
  Usage: `python tools/sim-ai.py <scenario> [seconds]`

## Testing

The game is plain scripts with no build step, so the tests drive the real page.
Setup (once per machine) as in `TOOLING.md`: `npm install` (pins `@playwright/test`
1.65.2) and, if the browser is missing, `npx playwright install chromium --only-shell`.

```sh
npm test                        # course parity check + full Playwright suite (headless)
npm run check:course            # just the course-parity check (tools/check-parity.mjs)
npm run test:headed              # watch the suite
npx playwright test tests/smoke.spec.js --reporter=line   # one file
```

`playwright.config.js` boots `python server.py --port 8124` for the run (reusing an
already-running instance when one is up, unless CI) and kills it afterwards.

## Live-race debug & incident reporting

Since the server became the sole simulation authority (§50), every car's
state lives in one process — and `race_debug.py` exposes it through an
authenticated `/api/debug/*` surface: room snapshots, a ranked "why is this
car stuck?" diagnosis, gated recovery actions, and incident bundles. Agents
and the `dvctl` CLI inspect it; the marshal panel's **PING SPOT** button
makes the server record evidence around a map spot natively, so an AI agent
can pull it later and file a bug report into `reports/` + a BUGS.md stub
without being asked to watch.

- **On:** `DV_DEBUG_TOKEN=... python server.py` (unset = generated +
  printed at boot; blank = disabled). Loopback-only unless
  `DV_DEBUG_ALLOW_LAN=1`.
- **Writes:** need `DV_DEBUG_WRITE=1`; previews (`dry_run`) always work.
  GitHub filing additionally needs `DV_DEBUG_REPORT=1`.
- **MCP:** the `dvdebug` adapter is registered project-local in
  `opencode.jsonc` (needs `DV_DEBUG_TOKEN` exported where OpenCode runs).

Details: `TOOLING.md` and `MCP-DEBUG-PLAN.md` (PLAN §51).

## Project structure

```
.
├── index.html            # entry point (title "Dust Valley")
├── editor.html           # map editor page (PLAN.md §15 Phase 2)
├── server.py             # aiohttp server: static + /ws WebSocket + /api/publish
├── race_debug.py         # live-room debug module (PLAN §51): view/diagnose/act/capture/pings
├── webgl-test.html       # WebGL sanity-check page
├── assets/
│   ├── courses/          # course registry (PLAN.md §15)
│   │   ├── courses.json  # manifest: id, name, author, file, preview, max
│   │   └── dust-valley.ldtk  # course geometry (source of truth)
│   └── cars/             # per-car sprites + carkit (appearance)
├── js/
│   ├── main.js           # main scene, world render, game loop
│   ├── net.js            # multiplayer join, WebSocket, reconnect
│   ├── remote.js         # online-mode handling (peers, network)
│   ├── cars.js           # roster, ability constants, damage model
│   ├── handling.js       # steering/feel tuning (slider)
│   ├── autopilot.js      # per-seat AI driver (kid/assist/manual)
│   ├── trafficbrain.js   # AI traffic errand brain
│   ├── keys.js           # input polling + bindings rebind UI (kbd + pad)
│   ├── touch.js          # touch overlay + layout system
│   ├── gamepad.js        # gamepad poll loop + press-to-claim seats
│   ├── audio.js          # synthesized engine + boost voice
│   ├── ldtk.js           # LDtk file parser (assets/courses/*.ldtk)
│   ├── ldtk-export.js    # course document -> .ldtk project serializer
│   ├── roadgraph.js      # road-graph model + loop validation
│   ├── world.js          # world geometry (bands, buildings, plaza)
│   ├── hud.js            # HUD (boost bar, minimap, race results)
│   ├── textures.js       # texture placeholders
│   └── editor.js         # map editor (editor.html)
├── tools/
│   ├── make-course-ldtk.mjs   # regenerates assets/courses/dust-valley.ldtk from js/world.js
│   ├── dump-course-state.py   # dump one course's effective server-side state (--course)
│   ├── check-parity.mjs       # verify a course file client-vs-server (--course <id>)
│   ├── sim-ai.py              # AI traffic regression sim
│   ├── dvctl.mjs              # live-race debug CLI (PLAN §51)
│   └── mcp-debug-server.mjs   # dvdebug MCP stdio adapter (opencode.jsonc)
├── reports/              # filed incident reports (tracked dir; files land uncommitted)
├── PLAN.md               # feature status/plan (source of truth for shipped features)
├── EXPANSION-NOTES.md    # roadmap/deferred work
├── MCP-DEBUG-PLAN.md     # design spec for the debug surface (§51)
├── BUGS.md               # known bug log (fixed)
└── README.md             # this file
```

> The `PLAN.md` legend is `[ ]` planned / `[~]` designed / `[x]` done.
> Note that §0.2 ("map expansion" — double the map, new buildings) is
> **deferred** — it is *not* shipped. See `EXPANSION-NOTES.md` for the open
> design questions.

## Notes

- The game area is 640×400 and is letterboxed to fit the viewport.
- The server binds `0.0.0.0` by default and tells you the LAN URL; consider
  `127.0.0.1` or a firewall rule if you're playing in a shared network.
- Engine sounds are synthesized per frame with Web Audio (one voice per car
  type); no audio files are shipped.

## License

Not declared in this repo.
