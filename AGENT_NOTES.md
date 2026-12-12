# AGENT_NOTES.md — who is editing what, right now

Coordination file for concurrent agents (and humans) working in this repo.
The goal is simple: **never edit a file another agent has claimed** until they
release it. If you need a file that is claimed, wait for it to be released or
ask the user — do not edit it "just a little".

## Protocol

1. **Before editing any file**, check the claim table below for that file.
2. **If the file is unclaimed**: add a row with your agent name, the files you
   will touch, what you're doing, and the UTC time — **before your first edit**.
   Writing the claim is itself an edit; claiming after the fact protects
   nothing. Keep the row terse.
3. **If the file is claimed by someone else**: stop. Either pick different work
   or tell the user you're blocked on it. Read-only inspection (reading files,
   running tests, screenshots) is always fine.
4. **When you finish** (or abandon) your work: remove your row(s). Don't leave
   stale claims behind — they block everyone else.
5. **Stale claims**: a claim older than ~2 hours with no visible progress
   (no new commits, no test runs) is suspect; ping the user rather than
   silently taking it over.
6. If you must work on a claimed file *urgently* (e.g. the user asked you to),
   say so in your row and in your reply to the user, and keep your edits
   surgical so the claimant can rebase around them.
7. **Re-check before committing**: re-read this table right before `git commit`.
   If someone claimed a file you touched while you were working, stop and
   reconcile before committing instead of committing on top of them.

Rows are markdown table rows; keep the table sorted by file path so collisions
are easy to spot.

## Claims

| File(s) | Agent | Started (UTC) | What | Status |
|---------|-------|---------------|------|--------|
| AGENT_NOTES.md, editor.html, js/editor.js, tests/editor-edit.spec.js | opencode (Qwen4-35B-A3B) | 2026-12-11 04:37 | Editor UX upgrade: hover highlight + edit hints, undo/redo, arrow nudge, duplicate/copy-paste, autosave draft, resize handles, edge re-routing, building/prop/parked-car tools + key dropdowns, .ldtk import, gate-index hard error + renumber | shipped (commit 31d3802; editor-edit.spec.js ships in the follow-up polish batch; 11/11 green, parity OK) |
| editor.html, js/editor.js | opencode (big-pickle) | 2026-12-11 05:10 | Editor: WYSIWYG texture rendering on canvas (buildings/props/cars via textures.js + baked car-sprites.js), palette thumbnails + asset browser modal, AI driving-path overlay (compiled loop order + spawn attachment), click-to-locate validation issues + on-canvas markers, drag-drop .ldtk import, shortcut/help overlay (?), snap-to-entity toggle, deeper drivability lint (edge off-road samples/short edges/spawn distance/service-goal). 24/24 editor specs passing. | shipped (partial bundle) |
| server.py, js/net.js, js/main.js, js/world.js, js/ldtk.js, index.html, tools/check-parity.mjs, tools/dump-course-state.py, tests/*, assets/courses/**, PLAN.md, AGENT_NOTES.md | opencode (Qwen4-35B-A3B) | 2026-12-10 15:53 | PLAN §15 Phase 1 — multi-course rooms: courses.json manifest, per-course server rooms, join carries course id, client map list | shipped (commit 11977f5, 22/22 suite green) |
| editor.html, js/editor.js, js/ldtk-export.js, tools/make-course-ldtk.mjs, server.py, index.html, tests/editor.spec.js, PLAN.md, TOOLING.md, README.md | opencode (Qwen4-35B-A3B) | 2026-12-10 16:40 | PLAN §15 Phase 2 — map editor: js/ldtk-export.js single-source serializer (byte-identical dust-valley regen), /editor.html canvas editor (bands/gates/graph/spawns/services, live validation, load+fork, save/publish), server /api/publish (strict validation, immutable ids, in-memory registration), join-form link | shipped (commits 0d07b17 + 7212f6b, 30/30 suite green) |
| PLAN.md, AGENT_NOTES.md, README.md, index.html, sandbox.html, js/main.js, js/hud.js, js/touch.js, js/cars.js, tests/* | opencode (Qwen4-35B-A3B) | 2026-12-11 21:30 | Build §17 + §18 (fountain number-key direct activation, shared HUD action strip, touch CYCLE button, pinch-zoom lock) + README/doc drift cleanup | shipped (commit f49ad11, 72/72 suite green incl. new fountain-probe) |
| server.py, js/net.js, js/main.js, js/hud.js, tests/bestlap-probe.spec.js, PLAN.md, README.md, .gitignore | opencode (Qwen4-35B-A3B) | 2026-12-11 23:30 | PLAN §19 best-lap times — server timing authority (p.lap_at at GO + gate-0 crossings), per-car-key room records persisted to records.json, bestlap broadcast + welcome/results payloads, HUD lap line, results lap times + PB!, dedicated :8246 probe with a private COURSES_DIR | shipped (commit 5018b80, 73/73 suite green) |
| server.py, js/cars.js, js/main.js, js/remote.js, sandbox.html, tests/dance-probe.spec.js, .gitignore | opencode (Qwen4-35B-A3B) | 2026-12-12 21:15 | Emergency live-fix batch (user-reported): title-screen freeze (CAR_LEN ReferenceError killed the Phaser loop), 5-ray beat-synced dance light (local + remote), closing-speed gate for player-vs-AI crash damage, phasing push-out skip + partial push (tag sensitivity, Mosey SILK RIDE drag), /sandbox.html route + gate-snap tag for editor Test Drive | shipped (commit 42a67a4, 72/73 suite green — handbrake-drift flake passes solo) |

## Collision post-mortem — 2026-12-10 (`tests/gust-probe.spec.js`)

Two agents edited the gust test around the same time, neither having claimed it
first. One added the fuel-errand corridor exclusion to the phase-3 wait; the
other wired the probe to a dedicated server on :8233. Both edits survived —
but only by luck: they landed sequentially, and if they had overlapped one
would have silently clobbered the other. The same risk applies to any file
edited without a claim row.

What changes, effective immediately:

1. **Claim before editing, not after.** Step 2 now says so: the claim row goes
   into this table before the first write to any file, not once work is underway.
2. **Re-check before committing.** Claims and reality drift apart while you
   work; re-read the table right before `git commit` (step 7) and reconcile
   rather than overwrite.
3. **If a file changes under you mid-edit, stop.** Do not force your version
   through: re-read, merge the two intents, and tell the user what happened.
4. **Keep claims surgical.** One row per task with exact file paths — not
   directories, not "everything I might touch along the way."

This file itself got a live demo of lesson 3 on 2026-12-10: the sound-audit
session rewrote protocol step 6 while a docs-only edit (user-requested, rule 6)
was in flight. The docs edit re-read, merged around the rewrite, and left the
claim row untouched.

## Dev server ports

Every agent/process uses a **different** dev port — never reuse or kill
another agent's server.

| Port | Owner | Notes |
|------|-------|-------|
| 8092 | developer (manual) | the developer's own server; tests never use it |
| 8123 | another agent | **leave alone** — reserved for the other agent |
| 8124 | `npm test` (playwright) | suite server, booted with `--dev`; playwright starts/reuses/kills it |
| 8231 | cannon probe | dedicated isolation server, auto-started/stopped per run (tests/dedicated-server.js) |
| 8232 | tag probe | dedicated isolation server, auto-started/stopped per run (tests/dedicated-server.js) |
| 8233 | gust probe | dedicated isolation server (fuel-probe errands pollute the shared world), auto-started/stopped per run |
| 8234 | checkpoint-pointer probe | dedicated server (a race needs >=2 players and mode start is global state), auto-started/stopped per run |
| 8235 | sound probe | dedicated server (remote-sound assertions need a private two-tab world), auto-started/stopped per run |
| 8237 | dance probe | dedicated server (dance state is per-world and a sibling race/tag would block the start), auto-started/stopped per run |

## Adding a new car — checklist

The client keeps exactly one car list (`js/cars.js` ROSTER); the server's
validated lists derive from a generated manifest
(`assets/cars/roster.json`), and the client's validation/footprint mirrors
derive from ROSTER at load time. Remaining manual steps, in dependency
order:

**Definition & binds**

1. `js/cars.js` — push the ROSTER entry: `key: 'car_<name>'`, name, color,
   blurb, `maxSpeed/accel/grip/turn`, `fuelDrain/damageMult`,
   `sandSpeed/sandGrip`, `ability { kind, letter, cd, name }`. Non-standard
   sprite footprint (the 22×36 racer grid) needs a `CAR_HALF` entry — Blaze
   is the only exception today (`{ hw: 5.5, hl: 18 }`). A new ability kind
   needs its tuning constants beside the existing ones (`SPIN_TIME`,
   `FLIGHT_SPEED_BONUS`, …).
2. **Regenerate the server manifest**: `node tools/dump-car-roster.mjs`
   (rewrites `assets/cars/roster.json`). The server's `VALID_CARS`,
   `AI_FUEL_DRAIN`, `PHASING_CARS` and collision half-extents all derive
   from it — no server.py list edits for a plain stat-block car.
   `npm run check:roster` (wired into `npm test`) fails on a stale manifest.
3. `js/main.js` — garage swap keys: extend the `carKeys` array
   (`car1`…`car6`, ~:617) and the DustKeys binds behind them; the garage
   popup string `PRESS 1-6 TO SWAP CARS - E TO REPAIR` is hardcoded (~:745);
   the adaptive `swapRange` shorthand (~:692) only collapses to `1-6` for
   exactly six Digit keys; the fountain menu drains `car5`/`car6` so presses
   can't leak into a swap (~:530) — extend that drain too.

   (`js/net.js` VALID_CARS and the `js/textures.js` footprint now derive
   from ROSTER/carHalf — nothing to edit there.)

**Sprites**

4. `assets/cars/<name>.asset.js` (+ its `.skap`/`glb` source), then
   `node tools/bake-car-sprites.mjs` (needs the `skap` CLI on PATH) to
   re-bake `js/car-sprites.js`.
5. `js/textures.js` — the procedural fallback's shape branch (~:690): give
   the new car a silhouette name. Dimensions come from `carHalf` now, so a
   non-standard footprint needs no edit here.

**Server (behaviour, not lists)**

6. `server.py` — only ability *behaviour* for a new ability kind: its
   contact/propagation rules in `resolve_contacts` and friends (~:2000+,
   ~:2550+, ~:2660+), and add the kind to `PHASING_ABILITIES` (~:140) if it
   phases through objects. The four validated car lists are manifest-
   derived (see step 2); `_SPAWNS_DEFAULT` (~:780) only if it should appear
   as AI traffic (with a cruise speed).
7. `js/trafficbrain.js` — nothing to change: `trafficFuelDrain` reads the
   ROSTER directly (`ai_*` → `car_*`).

**Sound & remote rendering**

8. `js/audio.js` — a `PROFILES` engine profile per key (~:28+); a missing
   key silently falls back to the Comet profile (~:325), so add one only
   when the car should sound distinct.
9. `js/remote.js` — per-ability remote effects (~:166-188 Mosey silk
   alpha/shimmer, ~:384 Blaze flight wings): add branches when the new
   ability needs remote visuals or sound.

**Showroom & course**

10. Add the parked display entity to the cars layer of
    `assets/courses/dust-valley.ldtk` (source of truth) **and** the
    `PARKED_CARS` fallback list in `js/world.js` (~:124). Geometry rules
    (world.js:115-123): 60 px between labels; **Mosey (1223) and Ridge
    (1345) hold the service-queue gap at (1300,1610) — never move them**;
    labels are up to ~56 px wide (SPARKLE). A seventh car extends a cluster
    outward or starts a new one — keep the garage driveway clear.
11. `js/editor.js` — the `CAR_KEYS` palette list (~:88) and the dimension
    branch (~:162): still manual — editor.html doesn't load cars.js. Fold
    it onto ROSTER or the manifest when the editor work next changes.

**Tests & docs**

12. `tests/garage-slide-probe.spec.js` hardcodes the six-car roster (NAMES
    list, numbers 1-6, `parked.length === 6`) on purpose — it is the drift
    detector; update it deliberately on any roster change. Other probes pin
    specific cars (tag: Blaze/Mosey/Ridge, flight: Blaze, cannon: Ridge,
    gust: Sparkle; fuel/sound/rooms/admin too): audit for roster-size
    assumptions.
13. README.md "Cars & abilities" table — refresh when the roster changes.
14. A new probe needs a dedicated port — claim a row in the Dev server
    ports table above.

Rule of thumb: grep for an existing car key (`car_blaze` is the least
canonical — half-width, ability-special-cased) and every file that
enumerates all six needs the seventh — except the manifest-derived ones,
which the check:roster gate catches for you.

## Static-noise report — 2026-12-10

The user reported loud, continuous static through their speakers. Measured the
game's final audio output with an analyzer tap across every scenario it can
produce (idle, throttle, boost, wall grind, all six abilities, crash relay,
residual):

- Peak output 0.38 across every scenario; idle and post-drive residual fully
  silent (0).
- The crash-relay-storm hypothesis is disproved: parking 8 s produced 0
  relayed crashes; plowing AI traffic for 20 s produced 1.
- The other agent's server (:8123) was refusing connections — not the source.

Verdict: the current build is measurably clean; the static is external
(Bluetooth/driver dropouts or another application). If it recurs, press `M`
during the next drive: static stops → it came from the game (report the port
in the address bar); static continues → system audio. Diagnostic scripts live
outside the repo (Temp/opencode: static-hunt.js, storm-test.js).