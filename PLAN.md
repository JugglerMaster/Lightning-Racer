# Dust Valley — Feature Plan

Working plan for the next features. Decisions below marked ✅ are already
confirmed; everything else is the proposed design.

**Status legend:** `[ ]` planned · `[~]` designed, awaiting build · `[x]` done

---

## 0. Already designed / pending

### 0.1 Burger Dog + boost `[x]`
Built and verified — browser physics probes plus the user's own driving test.

- **Burger Dog building** with an interact point; hold **E / Num 0** to eat
  (same interaction style as refueling). Eating fills the **boost meter**
  and adds a **little fuel** ✅.
- **Boost:** hold **SPACE** to activate; car is **40% faster** (top speed
  **and acceleration**) while held; drains the meter only while boosting ✅.
  Meter **recharges over time** ✅ (eating tops it up) — but only while SPACE
  is released, so holding it can't trickle-boost forever.
- **Key conflict resolved ✅:** SPACE = boost, **handbrake moves to Left
  Shift** (`js/cars.js`, title hint in `js/textures.js`).
- **Audio:** synthesized afterburner voice in `js/audio.js` while boosting.
- **HUD:** boost bar + minimap marker in `js/hud.js`.

Test-driven fixes (all verified): boost scales **acceleration** too — without
it, sand drag ate the speed bonus and boost only worked on road (sand top
speed now ratios exactly 1.40); holding SPACE with no accelerate input
**forces the throttle forward** so the meter can't drain while coasting;
engine tone keys off the *unboosted* max speed so the pitch doesn't sag the
instant boost engages (0→150 px/s: 0.70 s normal vs 0.48 s boosted).

### 0.2 New map — a second course `[ ]` (direction change 2026-12-10)

**Status (2026-12-22): deferred by user decision** — the `[ ]` is a deliberate
hold, not stale backlog. Every code-side prerequisite is shipped (§15 phases
1–3): course registry + per-course rooms + map list at join, the
`/editor.html` grid creator with live validation, `POST /api/publish`
(strict, id-immutable, re-parsed before registration), and the editor/rooms
probes. Building course #2 is now purely design + content: pick a name, world
size, landmarks and road graph (EXPANSION-NOTES.md's east-fuel-farm /
south-junkyard candidate layout is superseded reference only), draw or
generate the course document, publish, then gate with
`tools/check-parity.mjs --course <id>` + `tools/sim-ai.py`.

- **Direction change**: the expansion ships as a **new map** — a second course
  with its own world, landmarks and road graph — not an in-place doubling of
  Dust Valley. The old "6400×4800 in place" coordinate plan in
  `EXPANSION-NOTES.md` is superseded (kept there only as reference for one
  candidate layout).
- Hosted by **§15 Phase 1**: course registry (`assets/courses/` +
  `courses.json`), per-course rooms on the server, map list at join. The new
  map is course #2; Dust Valley stays course #1.
- Content candidates carried over from the old notes: a second fuel farm
  (fuel is the scarcest resource), a junkyard/depot, dirt access roads; the
  Burger Dog stays on Dust Valley.
- Own AI traffic spawns + road graph, validated per course with
  `tools/check-parity.mjs --course <id>`.

### 0.3 Engine sound overhaul + boost FX `[x]`
Built and verified (pixel probes + exception-free boost toggling); final
listen-check pending on the user's next drive.

- **Rev/pitch consistency (`js/audio.js`):**
  - Revs today blend speed (~90%) + throttle (~10%):
    `rev = ratio^0.72 * 0.9 + load * 0.1`. Cut the throttle influence to
    ~3–5% so easing off the gas doesn't visibly change the note; cruising
    should read as steady RPMs.
  - Shrink the throttle term in the gain (`gainThrottle`) so volume doesn't
    collapse when lifting off. Keep the existing quiet-coast fade below
    ~10 MPH (that's a feature, not the problem).
  - Add a slow random pitch wander (±1–2% — extra low-rate LFO or per-frame
    jitter) so the engine doesn't sound like a pure synthesized tone.
  - Boost: pitch ×~1.15 (today 1.1) — "a little higher when boosting".
- **Boost sound effect:** the afterburner layer exists but is too subtle
  (bandpass noise at gain 0.05). Make it clearly audible:
  - Rising **whoosh on engage**: fast filter sweep ~600 → 4000 Hz over
    ~150 ms.
  - Louder sustain while held (~0.09 gain), quick fade on release.
  - Optional: a subtle sawtooth whine layered under the noise for character.
- **Thruster particles (`js/main.js` emitter + gate in `js/cars.js`):**
  - New additive-blend emitter anchored behind the car (~16 px back along
    heading), firing **only while `player.boostActive`**.
  - Orange/red palette (0xffa03a → 0xd43f2f), ~250 ms lifespan, shrinking
    scale, rearward velocity + lateral jitter, 1–2 particles per frame.
  - Depth just under the car sprite so flames trail behind the body.
- **Verification:** `node --check`; browser probes — emitter idle when not
  boosting, pixel-probe flame pixels behind the car while boosting; user
  listen-check for the engage whoosh and steadier cruise note.

### 0.4 AI ramp launch physics `[ ]` (commissioned 2026-12-22)

Status: plan stub — user decision on the §61 open items ("3b: add as
plan"), full spec on commission. Motivation: the §61 spec promised the AI
"maintains ≥ the launch speed through the approach … launches, and the
existing rampFly physics plays out"; only the approach half shipped (commit
segments read as kappa 0 — never brake, never route around a ramp;
`tests/ramp-jump-probe.spec.js` phase D now encodes that invariant). What
is missing:

- **Server-side launch:** the ramp trigger lives in client code
  (`js/cars.js`, player-only) — AI cars cross the ramp mouth at full speed
  without ever leaving the ground. A server-side detector (AI car on a ramp
  commit segment at ≥ launch speed) would need to set a flight state, apply
  the launch impulse, and run the rampFly arc server-side.
- **Wire + render:** `ai_public`/snapshot rows carry no flight bit today;
  the client would need to render AI cars airborne (shadow, altitude,
  landing dust) the way it renders Blaze flight.
- **Landing validation exists:** `AI_RAMP_KICK_MULT/MIN` already validate
  reachability at compile time — the launch geometry is pre-checked; what's
  unvalidated is landing *behaviour* (an AI landing off the band would open
  a new corner-measure exit class — re-run the gate before/after).
- **Parity cost:** the offline client AI path (tools/sim.py + the
  trafficbrain/cars mirrors) would need the same physics or the parity gate
  diverges; this is the bulk of the work, not the launch itself.

Scope guard: a visual extra with real physics + parity cost — commission
with eyes open; the never-brake invariant keeps working either way.

---

## 1. Key remapping `[x]`

Built and verified (rebind → swap → persistence → reset → one-shot presses,
all browser-tested). Shipped as **`js/keys.js`** (polling design, not Phaser
`Key` objects — see notes). Seat 2 defaults deferred to §2 split-screen.

Let any player rebind controls, persisted per device. Foundation for
split-screen (each seat gets its own binding set).

### Design
- **New `js/bindings.js`**
  - Action list: `up, down, left, right, boost, handbrake, interact,
    pause, mute, vol_up, vol_down, switch_1..4`.
    (`interact` keeps Num 0 as a built-in alias.)
  - Bindings stored as physical `KeyboardEvent.code` values
    (`"KeyW"`, `"ArrowUp"`, `"Space"`, `"ShiftLeft"` …) so remapping is
    layout-independent.
  - Persistence: `localStorage.dv_bindings_1` / `dv_bindings_2` (per seat);
    seat 1 defaults = today's keys (arrows + SPACE/E), seat 2 defaults =
    WASD + Shift/E (classic 2-player split).
  - Conflict handling: if a key is already bound to another action, swap the
    two bindings.
- **`js/main.js`**
  - Replace the static `addKeys('UP,DOWN,LEFT,RIGHT,SPACE,E')` (line ~387)
    with `buildKeymap(seat)` that creates Phaser `Key` objects from the
    binding codes. Store as `scene.keymaps = [km1, km2?]`.
  - `updatePlayer()` already takes a `keys` argument — pass the right keymap
    per seat. `handleInteractions()` and the pause/mute/volume listeners get
    routed through bindings too.
- **Rebind UI:** DOM overlay (same styling as the join panel) opened from the
  pause menu → "CONTROLS". Click an action → "PRESS A KEY" → capture the next
  `keydown`, assign, save, rebuild the keymap live. "Reset to defaults"
  button.
- Update the static control hints on the title screen to the new defaults
  (incl. SPACE boost / SHIFT handbrake once 0.1 lands).

### Dependencies
- Build **0.1 (boost) first** so `boost`/`handbrake` are real actions before
  freezing the binding list.

### As-built notes (differences from the design above)
- **Polling, not Phaser Key objects**: game code calls `player.input.down(action)`
  / `pressed(action)` every frame; `DustKeys` (capture-phase window listeners)
  owns all keyboard state. No `JustDown` anywhere — one-shot semantics come
  from a press queue drained by `consumePress()`. This is what makes gamepad
  and touch (§3) drop-in later: they just feed the same action names.
- **Per-player bind sets** (`DustKeys.playerBinds[]`) already exist; split-screen
  just adds seat 1 + a second `makeInput(1)` call site.
- **Conflict handling**: rebinding a key another action holds **swaps** the two
  (no action ends up unbound). Escape cancels a pending capture.
- **Volume stays on Numpad +/−** (fixed, noted in the panel); mute is rebindable.
- **HUD prompts are dynamic**: they print the currently bound key names
  (e.g. "HOLD B — REFUEL") instead of hard-coded E/SPACE.
- Entry points: "controls / key bindings" link on the join screen + a CONTROLS
  button on the pause screen. Binds persist in `localStorage.dustValleyBinds`.

---

## 2. Split-screen — 2 players per PC `[x]` — done, browser-verified

> **As-built notes** (deviations + details):
> - **PLAYERS toggle lives on the join panel**, not the title screen: the
>   connections are established at join time, so the seat count has to be
>   known there. Persisted in `localStorage.dv_local_players` (`DustLocal`).
> - **Join flow:** P1/P2 name fields pre-fill from cookies `dv_name`/`dv_name2`
>   on boot and save back on join/offline; `applyLocalPlayers(count)` runs on
>   form submit and creates seat 2 lazily (`scene.setLocalPlayers(2)`).
>   2 → 1 requires a page reload (no teardown path).
> - **Net:** `createClient(seat)` factory; `window.DustNet`/`DustNet2` both
>   exist; per-seat welcome/snapshot/online/bump/hit/crash/offline events;
>   only seat 1 feeds the shared `remote.js` snapshot stream;
>   `remotes.setSelfIds([id0, id1])` keeps both local cars out of the proxy set.
> - **Local state:** `scene.locals[]` (roster/fuel/damage/current/input/net per
>   seat); `scene.state` keeps mode/elapsed/multiplayer only.
> - **Rendering:** dual 320×400 viewports (`cam2` added on demand, follows seat
>   2); each camera `ignore()`s the other seat's HUD **and** the other seat's
>   overlay image copy (scrollFactor-0 objects are viewport-relative, so the
>   title/pause overlays get per-camera A/B image pairs at (160, 200) scaled
>   ⅔ in 2P — pixel-verified symmetric). Local car sprites render in both
>   cameras by design.
> - **HUD:** compact 2P layout (gauge R34 @ 44,330, no minimap, "P1"/"P2" tag
>   top-right); rebuilt on the 1P↔2P switch; prompts use per-seat bound key
>   names ("HOLD E" vs "HOLD F" verified).
> - **Input:** per-seat press queues in `DustKeys`; P2 default WASD, boost Q,
>   handbrake C, interact F/R; rebind panel gains PLAYER 1/2 seat tabs.
> - **Collision:** `collideLocals()` pushes both cars symmetrically; crash
>   damage applies to both seats once (0.45 s local cooldown absorbs the
>   server's bump/hit relay — verified equal damage, no double-hit).
> - **Audio:** voice pool (`getVoice(seat)`), `configure(2)` ducks each voice
>   to 0.6; `startEngine(seat)` per seat runs before `configure` in startGame.
> - **Pause:** one shared overlay; both engines restart on resume.
> - AI traffic stays shared, updated once, yields to all locals.

Both local seats join the **online shared world** as their own player slot
(✅ confirmed). Server needs **no changes**: it already accepts multiple
connections and auto-dedupes names (`unique_name`, `server.py:94`), so two
seats on one PC are just 2 of the 10 slots.

### Design
- **Seat count setting:** "PLAYERS: 1 / 2" toggle on the title screen,
  persisted in `localStorage.dv_local_players`.
- **Join flow (2P):** the join panel shows **two name fields** (P1 prefilled
  from cookie `dv_name`, P2 from `dv_name2`); both join → two WebSocket
  connections from the page.
- **`js/net.js` refactor (riskiest part):** DustNet is a singleton today.
  Convert to a factory `createNetClient(seat)` with per-seat socket, events,
  cookie slot and desired car; keep `window.DustNet` pointing at seat 1 for
  compatibility. `remote.js` merges snapshots from **both** clients into the
  one remote-car set; `sendState` runs per seat.
- **Player state refactor:** `scene.state` currently holds the roster/fuel/
  damage of the single local car. Split into `scene.locals = [local1,
  local2?]` (roster, current car, fuel, damage, boost per seat) while
  `scene.state` keeps shared stuff (mode, elapsed, traffic, remotes).
  Touches `main.js`, `cars.js`, `hud.js`, `net.js`.
- **Rendering:** side-by-side viewports (320×400 each at 640×400):
  - P1 = existing `cameras.main` resized via `setViewport(0, 0, W/2, H)`.
  - P2 = `scene.cameras.add(W/2, 0, W/2, H)`.
  - Each camera `startFollow()` its own car and clamps to world bounds.
- **HUD:** `createHud(scene, seat)` instantiated twice — compact per-seat
  bars (speed, fuel, damage, boost; no minimap in 2P to save space). Each
  HUD's objects are hidden from the other camera via `camera.ignore()`.
  Per-seat interaction prompts.
- **Input:** per-seat keymaps from feature 1 (P1 arrows, P2 WASD by default).
- **Collisions:** `collideCars()` extended so the two local cars collide with
  each other (not just traffic/remotes).
- **Audio:** `DustAudio` grows a second engine voice (voice pool); both
  engines play at ~60% gain in 2P. Crash sounds already positional.
- **Pause:** one shared overlay pauses both seats.

### Risks / notes
- DustNet singleton → factory is the biggest refactor; do it behind the
  existing event API so `main.js`/`remote.js` churn stays small.
- Physical keyboard ghosting with two players on one keyboard is a hardware
  limit — not fixable in software.
- AI traffic stays shared and updates once.

---

## 3. Touch support — iPhone / iPad `[x]`

**Phone runs the game** (✅ confirmed): open the LAN URL
(`http://<pc-ip>:8092`) in Safari, the game runs on the phone with on-screen
controls, and the phone joins the shared world as its own player. No
controller protocol needed.

### Design
- **Touch detection:** `matchMedia('(pointer: coarse)')` or `ontouchstart`;
  `?touch=1` URL param to force it on any device for testing.
- **Orientation:** any — the game loads in portrait and landscape alike
  (portrait letterboxes the FIT-scaled 640×400 canvas). Tighten the viewport
  meta (`user-scalable=no, maximum-scale=1`) and add `touch-action: none` on
  body/canvas to kill double-tap zoom and scroll-bounce.
- **Virtual controls (DOM overlay, multi-touch safe via Pointer Events):**
  - Bottom-left: a single analog drive stick — knob offset = steer (x) +
    gas/brake (y, up = forward).
  - Bottom-right: F (car ability) + BOOST.
  - Top row: car 1-4, E (interact), HAND (handbrake), PAUSE, MOVE/DONE.
  - The stick feeds **analog axes** (`steerX` / `throttleY`) that cars.js
    prefers over binary holds; buttons set flags on a **virtual keymap** that
    merges with the bindings keymap — so `updatePlayer()` doesn't care
    whether input came from keys, thumbs, or a stick.
- **HUD on phones:** the FIT-scaled 640×400 canvas makes HUD text tiny; in
  touch mode render the HUD larger (or scale the canvas container) so bars
  and prompts are readable.
- **Join flow:** the existing DOM join panel is already responsive
  (`min(340px, 88vw)`); works as-is on mobile. Name persists per device
  cookie, so the phone keeps its own identity.
- **Audio:** iOS requires a user gesture — `DustAudio.unlock()` already runs
  on the join/start click, so the afterburner/engine will start fine.
- **Server:** no changes; the phone is just player N of 10.

### As-built notes (verified, shipped)

- `js/touch.js` (new): DOM overlay driven by Pointer Events with per-`pointerId`
  capture — each button keeps receiving its own pointer's up/cancel when a
  thumb slides off, and releases only when the last finger holding it lifts.
  Analog drive stick (bottom-left) + hold buttons (F / BOOST / E / HAND) +
  tap buttons (car 1-4, pause → `scene.togglePause()`). Auto-on for coarse
  pointers with touch support; `?touch=1` forces it for testing. Loads in any
  orientation (no rotate overlay); the overlay hides while the join panel is
  up (MutationObserver on `#join`).
- `js/keys.js`: `DustKeys.setVirtual()/clearVirtual()` — per-seat virtual hold
  state merged into `isDown()`, rising edge queues one-shot presses exactly
  like the keyboard path; cleared on window blur. Plus analog axes:
  `setVirtualAxis(seat, 'steerX'|'throttleY', v)` / `axisValue()` exposed
  through `makeInput().axis()`; the stick writes them every pointermove with
  a 0.15 radial deadzone, `cars.js` prefers a non-zero axis over binary
  holds (throttle + steer), and the engine tone follows the same axis.
- Layout editing: a MOVE/DONE toggle in the top row; in edit mode every icon
  (the stick included) gets a dashed outline and can be dragged anywhere
  (clamped into the viewport, re-clamped after rotation/resize), RESET appears
  and drops the arrangement. Positions persist per browser in
  `localStorage.dustValleyTouchLayout`; held buttons are released when edits
  start (stick knob snaps back to center) so a thumb resting on GAS can't
  drive mid-edit. Verified: drag + persist across reload + reset, and no
  virtual input fires while editing.
- `index.html`: zoom / scroll-bounce / tap-highlight lockdown
  (`touch-action: none`, `user-scalable=no`, `viewport-fit=cover`), overlay
  markup + CSS: top-left row, bottom-left stick (circular base + knob),
  bottom-right F/BOOST cluster, plus a `max-height: 400px` media query
  shrinking everything on short landscape phones.
- `js/hud.js` touch mode: bigger text (speed 14→20, car/fuel/damage/boost,
  prompts, popups), online/sound/autopilot badge moved out of the top-left
  corner (the button row's turf) into a left column above the gauge, popup
  pushed to y 64, minimap labels 6→8 px. Minimap stays top-right.
- Verified on a forced-touch tab: synthetic PointerEvents drive the stick
  (knob tracks the finger, axes steer + throttle the car), hold/tap buttons
  and multi-touch release correctly; pause tap toggles paused/playing;
  car-select tap queues a `consumePress`; screenshot shows zero overlap with
  the minimap and readable HUD text.
- Deferred (per design, not v1): tilt steering, haptics on crash.

### Optional later (not v1)
- Tilt steering via `DeviceOrientation`.
- Haptics (`navigator.vibrate`) on crash.

---

## 4. Steering slider, AI driver modes, obstacle avoidance `[x]`

Built and browser-verified (UI cycle button, badges, assist/assist-service
probes, 60 s kid-mode autonomous run, avoidance unit probes, reload
persistence).

- **Steering sensitivity slider** (25–200 %, per seat) in the CONTROLS →
  HANDLING panel; multiplies `car.turn` — verified linear (1.66°/6.63°/
  13.26° per frame at 25/100/200 %). High-speed steering dulls from 90 px/s
  to a 0.5× floor (0.35× before the 2026-12-18 tuning pass — the user still
  found it slow at speed); holding a steer direction charges the turn back —
  full at 0.75 s (was 1.0 s) — up to a 1.25 s hold cap so slow-speed
  manoeuvring isn't twitchy.
- **Drive modes** — `localStorage.dv_handling` per seat, now
  `{steer, drive}` with `drive ∈ 'manual' | 'assist' | 'kid'`; the old
  boolean `kid` migrates on load. API: `DustHandling.setMode / cycleMode /
  mode / assist / kid` (`setKid` is gone; `kid`/`assist` are derived). UI:
  one cycle button — MANUAL → ASSISTANT DRIVER → KID AUTOPILOT.
- **Kid mode autopilot** (`js/autopilot.js`): full AI driver. Patrols a
  directed clockwise waypoint graph (BFS over `AI_EDGES`, never against
  traffic flow) and self-services: fuel < 0.22 → gas, damage > 0.30 →
  garage, dry tank → calls the free tow. **Committed-priority routing**
  fixes the old circling bug: fuel < 0.10 locks the GAS goal; the damage
  diversion only applies while fuel ≥ 0.10 (the previous independent
  switches oscillated between GAS and MECH every frame and U-turned forever
  when both were critical). Stuck detection backs out and re-plans (kid
  mode only; covers patrol, transit and the service-approach leg), and an
  8 s waypoint dwell skips missed corners.
- **Assistant driver**: the same state machine, but the AI supplies steering
  only — the player keeps gas, brakes, handbrake and boost. During the
  automatic service errand (refuel / repair / tow) the AI briefly takes the
  pedals as well (`local.aiFull`) so the car can stop at the pump even while
  the player holds the gas; the moment the errand ends, the pedals go back to
  the player. Boost is never AI-controlled in either mode (the burger is the
  only refill).
- **Obstacle avoidance** (`aiAvoid`, both modes): 220 px forward scan against
  buildings (closest point on the AABB), parked cars and traffic → urgency-
  scaled steering push-away; kid mode additionally brakes for dead-ahead
  obstacles at closing speed (same-direction traffic cancels out). Obstacles
  close to the current aim point are ignored so deliberate pump / garage
  approaches are never fought — but the guard radius is tuned per leg: 150 px
  on patrol / transit, a tight 70 px on the approach to a service stop (the
  wide guard used to ignore exactly the showroom cars the AI was pinning
  itself against beside the garage).
- **AI steering gain** is divided by the seat's sensitivity slider so the
  human-feel slider doesn't make the AI a worse driver.
- **HUD badge**: "ASSISTANT DRIVER — AI STEERING" / "AUTOPILOT — KID MODE"
  (compact 2P: "ASSIST" / "AUTO"); hidden in manual. Engine audio follows the
  AI's commands only while the AI has the pedals (kid mode, or an assist
  service errand).
- **Pause menu EXIT TO MENU** = `location.reload()` — the only safe teardown
  (sockets, cameras and HUDs all rebuild from scratch). The pause screen also
  has a RESUME button now: CONTROLS / EXIT TO MENU alone left mouse-only
  players with no way back into the game.
- **Menu flow fix**: "play offline instead" and an online join now drop
  straight into the game (`startGame()` from `enterOfflineMode` /
  `onNetWelcome`) — the old flow left the player on the title screen waiting
  for an ENTER/SPACE press the focused name input could swallow; `hideOverlay`
  blurs the input on close for the same reason.
- Test-found bug fixed: the GAS service stop node sat 36 px from the pump's
  interact point, so with the 34 px stop tolerance the car could park 70 px
  out — outside the 64 px refuel radius — and hold interact forever while
  fuel idled away. Node moved to 18 px from the pump, matching MECH.
- **Kid-mode deadlock fixed** (three stacked causes, all reproduced by probe):
  1. the tow gate excluded refuel / repair mode, so a car that ran dry
     mid-service-approach (e.g. south of the pump) never called the tow and
     sat pinned forever — the tow now fires from any mode except at the pump,
     where it just refuels in place;
  2. service modes had no avoidance and no stuck recovery, so the approach
     leg could wedge against a building or parked car — both now run on the
     approach (d ≥ 60 px from the stop point; the final creep and the tow
     hold stay clean);
  3. the AI's out-of-fuel margin (≤ 0.004) didn't match the game's tow
     condition (`fuel <= 0`), freezing a car at fuel 0.002 — AI waiting for
     a tow the game would never grant, with no throttle and therefore no
     burn to close the gap. The margin is now exactly 0.
- Testing gotcha: fuel/damage live on `local.roster[local.current]` (physics,
  AI and HUD all read that); `local.player.fuel/damage` are unused legacy
  fields — probes must seed the roster entry.

---

## 5. Network particles — brakes, crashes and damage smoke, visible to everyone `[x]`

Other players' cars are currently silent and clean: the five emitters in
`main.js:365-421` (`dust`, `smoke`, `flames`, `damageSmoke`, `crashBurst`) are
world-space and already render in every camera, but only the local
`carEffects()` (`cars.js:303`) ever drives them, and a remote crash only makes
sound (`onNetCrash`, `main.js:675`). Goal: a handbrake drift, a crash and a
beat-up engine look the same from any seat.

### As-built notes (verified, shipped)

- `sendState` gained `sk` (`player.drifting ? 1 : 0`) and `dmg` (roster damage,
  2 dp); server stores both on `Player` (dmg clamped 0..1) and relays them in
  `public()`.
- `remote.js` drives emissions per proxy: `sk` → rear dust (~20/s at a −15 px
  rear offset) + skid marks on the shared `scene.skids` (260 cap; remote rate
  0.1 s, half the local rate); `dmg > 0.65` → `damageSmoke` 5 puffs / 0.2 s.
  AI proxies use the same > 0.65 rule with no speed gate. Emission is
  suppressed 0.3 s after a > 400 px snap (respawn/reconnect).
- `onNetCrash` adds `crashBurst.emitParticleAt(x, y, min(14, 6 +
  round(impact/40)))` for bystanders behind the existing 700 px gate.
  Participants are excluded server-side, so no double burst.
- Verified on two clean tabs: handbrake drift relayed (`sk: true` → +31 dust
  puffs + 26 skid marks on the watcher); damage smoke ran continuously for
  minutes (10,490 puffs) while the car sat damaged; PvP ram → both parties got
  local `hit` + crash and **zero** relay messages; player↔AI ram at impact
  150.4 → participant got zero relays, bystander 300 px away got the relay and
  exactly +10 burst particles (= the formula).
- Test-harness gotchas worth remembering: background tabs throttle RAF to
  ~2 fps and the `dt` clamp (~0.05 s) makes the sim run ~0.1× — probes must
  step `scene.update()` manually; steering alone doesn't accumulate `lat`
  (the car orbits), handbrake + steer is the reliable drift trigger.
  (2026-12-13 update: the sim now tracks wall clock — `update()` measures
  wall time from the raw rAF timestamp and substeps ≤ 0.05 s — and headless
  pages run 60 fps on the test-forced Canvas2D path, so manual stepping is
  no longer needed; the steering/handbrake notes still hold. See TOOLING.md.)
- Deferred (not v1, see "Optional later"): wall-crash relay, out-of-fuel smoke
  for remotes, boost flames, brake lights.

### What the server already knows (verified against the code)

- `handle_state` stores x/y/heading/vx/vy per player, but `public()` relays
  only id/name/car/x/y/heading — **damage and skid state are not synced at
  all** (player damage is purely client-side today).
- AI traffic damage **is** server-authoritative and already in every snapshot
  (`applyAi` tints sprites at > 0.25 / > 0.6, `remote.js:139-142`).
- The server already detects and broadcasts every car-vs-car crash:
  player↔player (`hit` + `broadcast_crash`, excluding both parties,
  `server.py:410-419`), player↔AI (`server.py:453-466`) and AI↔AI
  (`crash_queue` → `broadcast_crash`, `server.py:475-477`). Bystanders get
  `{t:'crash', x, y, impact, car}` — audio only so far.
- Local thresholds to mirror exactly: skid dust while `drifting || slipping`
  (`drifting` already folds in handbrake slip, `cars.js:299,338`), damage smoke
  at `damage > 0.65 && speed > 15` (5-puff burst every 0.2 s, `cars.js:358`),
  crash burst = 10 particles (`cars.js:389`), skid marks capped at 260 with a
  global fade loop that runs in `carEffects` no matter who emitted them
  (`cars.js:321-334`).

### Design

1. **Sync two new state fields.** `sendState` (`net.js:298`) gains `sk`
   (skidding flag: `player.drifting ? 1 : 0`) and `dmg` (roster damage, 2 dp)
   — the call site at `main.js:759` passes the roster car in. Server: add both
   to `Player.__slots__`, parse them in `handle_state`, include them in
   `public()`. Cost: ~12 bytes per state message at ~20 Hz, plus two small
   fields in the 30 Hz snapshot — negligible for 10 players. Damage is
   client-authoritative (it already is for that car's own physics); server-side
   validation can come later if it ever matters.
2. **`remote.js` drives the effects** (it already holds `scene`). `applyPlayer`
   stores `sk`/`dmg` on the entity; `update(dt)` adds per-entity emission
   timers:
   - `sk` → `dust` at the rear (`−sin/−cos × 15` offset, ~20/s) **plus** skid
     marks pushed onto `scene.skids` — the shared 260 cap and fade loop pick
     them up for free.
   - `dmg > 0.65` → `damageSmoke`, 5 puffs every 0.2 s at the rear offset —
     pixel-identical to the local look.
   - AI proxies need **zero protocol work**: `entity.damage` is already
     synced, so the same > 0.65 rule gives smoking traffic too.
   - Suppress emission for ~0.3 s after a > 400 px snap (respawn/reconnect) so
     no smoke plume appears at the spawn point. Effects emit at the smoothed
     proxy position, which lags the real car slightly — fine for particles.
3. **Crash bursts for bystanders.** `onNetCrash` adds
   `crashBurst.emitParticleAt(msg.x, msg.y, n)` with `n` scaled by impact
   (`6 + impact/40`, capped at 14), reusing the existing 700 px distance gate.
   Participants are untouched: the server excludes them from the `crash`
   broadcast and they already get their own burst via `crash()` on `hit` — no
   double burst. This one change also covers AI↔AI and player↔AI crashes,
   since they arrive on the same message.

### Optional later (not v1)

- **Wall/building crashes** are client-side only (`collideBuildings`) and
  invisible to others — fix would be a client crash-report message the server
  rebroadcasts within radius.
- Out-of-fuel smoke for remote cars (the server doesn't track player fuel at
  all today — needs a `fuel` field first).
- Boost flames for remote cars (one more state flag).
- Brake lights (a sprite feature, not particles — local cars have none either).

### No changes needed

Offline mode (no remotes exist), 2P split-screen (each seat already runs its
own `carEffects`, and `setSelfIds` already excludes both local seats from the
proxy set), emitter configs/depths (shared, depth 9 sits above cars at 6).

### Verification

- `node --check` on touched `js/*.js`; `python -m py_compile server.py`.
- Two tabs on the same world (name dedupe handles it): A handbrake-drifts →
  B sees dust + skid marks; A rams B or traffic → B sees the burst (A does
  **not** see it twice); A is rammed until damage > 0.65 → B sees damage
  smoke; damaged AI traffic smokes on its own; A respawns → no plume at the
  spawn point; offline mode unaffected.

---

## 6. Fountain plaza, race & tag modes, car abilities `[x]`

Design locked 2026-12-08 (full spec: `.opencode/plan/
dust-valley-s6-fountain-race-tag-abilities.md`). MP-only town hub: a
water-fountain plaza at the map centre opens a game-mode menu, plus per-car
abilities on **F**. Client-owned physics; the server relays positions and
arbitrates mode logic (gates, tag, staging) — same authority model as §5.

### What shipped

- **Plaza (§6.1, `world.js`):** circular fountain (basin texture, r ≈ 45
  collision, minimap dot) at (1600, 1200); two main-road-width spurs joining
  the dirt loop top/bottom; plaza band in `roadBands()` (terrain/minimap/
  autopilot for free) but drawn as a circle instead of tiles;
  `INTERACT.fountain` r 130.
- **Fountain menu (§6.2, `main.js` + `index.html`):** proximity opens a DOM
  panel — **1 RACE · 2 TAG · 3 STOP · 4 RESTART** (car-select keys double as
  selectors while open; touch buttons relabel); **a single E press**
  activates (presses that landed before the panel opened are drained, so a
  driver walking up already holding E doesn't fire; 2 s reopen cooldown);
  `< 2` drivers → "NEED 2+ DRIVERS".
- **Server mode machine (§6.7, `server.py`):** `{t:'mode', action, mode}`
  from the fountain only (position-validated); stage → countdown → racing →
  results → end lifecycle; gate order + radius validation with a 1.2 s
  anti-teleport gap; tag hit arbitration — `resolve_contacts` records real
  car-to-car hits on IT and `_tick_tag` swaps roles with a 1.5 s per-pair
  cooldown, Boulder `ab` exemption, no proximity rule and no round timer;
  `{t:'shot'}` + `{t:'blast'}` relays sanity-clamped near the shooter. State
  sync gained `ab`.
- **Staging AI (§6.3, `main.js`):** point-to-point driver on every seat's own
  car (player input ignored), approach speed capped by the remaining
  distance (`clamp(dist*2, 45, 260)`) so the car brakes for the slot instead
  of orbiting it, sharp-corner easing, ≤ 55 px dock magnet-glides onto the
  exact grid point and rotates the heading directly (steering needs speed;
  handbrake held), ghost phase-through after 1.2 s stuck (persists until the
  slot), 20 s timeout → countdown with whoever made it.
- **Race (§6.4):** the existing dirt loop, 6 gates clockwise, 3 laps; pulsing
  next-gate rings + gold minimap marker + FINISH sign; HUD POS/LAP; results
  popup (finishers by time, DNFs by progress) auto-closing after 6 s.
- **Tag (§6.5):** no staging, minimap off, red "IT — {NAME}" banner (no
  timer), server-detected physical-collision swaps with a per-pair cooldown.
- **Abilities (§6.6, `cars.js` + `keys.js` + `hud.js`):** F key (rebindable;
  the HUD prints the seat's current activation key inside the dial), touch
  button, HUD cooldown arc. Comet **NITRO** (~96 px teleport + 0.3 s
  i-frames; passes cars/objects, far-side / in-front-of-near-edge resolution,
  wall clamp);
  Boulder **CHARGE** (1 s burst: 200% top speed, throttle pinned, steering
  only, sand penalties ignored; plows through AI traffic and other seats —
  the struck car is spun and damaged, the charger keeps his line and takes
  no damage — and only solid map contact (buildings, parked cars, the
  fountain, walls) ends it, with a 0.2 s crash-damage grace after the burst
  ends; cannon-immune, untaggable while the `ab` flag is up); Mosey **SILK RIDE**
  (5 s: drift speed retention, full turn rate, phases through objects,
  traffic and other seats — the server skips contact for `PHASING_CARS` —
  cannon damage without knockback); Ridge **CANNON** (600 px/s projectile,
  240 px range or first car hit — the hitbox is the 5x-size shell itself
  (20 px + car radius), 350 px blast ~0.22 dmg + ~120 px/s knockback,
  shooter immune, charging Boulder immune, Mosey damage-only; AI traffic
  is hittable too — server-owned cars in MP take damage + a decaying
  server-side knock impulse, offline traffic cars are hit locally. In MP
  the shell's flight also rides a `shot` relay so remote seats see a
  visual-only shell — detonation stays shooter-authoritative, and the
  blast knockback rides the `gkx/gky` impulse field).
- **Traffic errand brain (§6.8, `trafficbrain.js`):** offline-only AI traffic
  gets the autopilot's self-service routine — fuel burns while driving, and
  below 22% fuel / above 30% damage the car routes itself to the pump or the
  garage over the same directed waypoint graph (BFS, clockwise with the
  traffic flow), stops and gets serviced at 0.55/s, then rejoins the loop.
  Out of fuel away from the pump it calls its own tow (coast to a stop, hold
  2 s, land at the pump). The brain only supplies an aim point + a speed cap;
  `updateTraffic` keeps avoidance, steering and speed easing.

### As-built verification (two-tab MP, zero console errors)

- Menu open/close, 1–4 selection, single-E-press activation (no premature
  fire, stale presses drained), solo refusal + reconnect recovery,
  STOP/RESTART from any mode.
- Race: stage → grid arrivals (cars sit in exact slots *before* the start
  line, correctly oriented, no orbiting) → 3-2-1 → GO → racing; full 3-lap
  scripted finish with server gate-order validation and lap rollover;
  `raceEnd` results (finisher ft vs DNF) → 6 s hold → clean `modeEnd` on
  both tabs; RESTART re-runs staging with a fresh random grid.
- Tag: banner/minimap-off (no timer), hit-only swap, and the Boulder
  exemption — 40 px proximity does nothing, an 18 px collision swaps IT; a
  charging Boulder runner holds IT off through the overlap and the swap
  lands on the next collision after `ab` drops; automated two-tab probe
  (`tests/tag-probe.spec.js`) covers the fountain-menu press start, random
  IT agreement, timer-free banner, proximity no-tag, hit swap + 'YOU ARE
  IT' popup, the Boulder `ab` exemption via re-collision, clean STOP.
- Abilities: nitro wall clamp (ended exactly at `wall + 14`), building
  walk-back (never inside), remote far-side landing; cannon damage +
  knockback on target, Boulder fully immune, Mosey damaged-but-not-knocked,
  no self-damage; silk phase-through (stayed inside a building 5 s, pushed
  out after expiry).
- Test-harness notes: background tabs throttle RAF — probes step
  `scene.game.step()` manually with real-time yields for WebSocket traffic;
  stage deadline is 20 s (poll longer or pre-place both cars); stale
  interact presses are drained when the fountain panel opens, so probes
  wait for `fmOpen` before tapping E.

### Traffic / errand bug-fix verification (headless harness + real engine)

- Cannon shells damage AI traffic cars: offline hit order local seats →
  remote players → server AI → offline traffic, knockback via decaying
  `kx/ky`, damage `min(1, d+0.22)`, cruise eased by damage; `detonate`
  falls back to a local blast when the relay send fails. Point-blank shot
  at a server AI landed exactly +0.22 damage (live MP probe).
- F-mashing: the press edge is consumed unconditionally and the ability only
  fires when ready at press time — presses during cooldown/staging are
  discarded, never buffered. Verified in-browser.
- Tab sleep: `onNetBlast` returns early while `document.hidden`, so a
  backgrounded tab doesn't "jump" on wake; nitro dash ignores server AI dots.
- Road adhesion: canonical-clockwise band adhesion with a 140 px traffic-
  direction lookahead clamped to the band span; lane-aware avoidance drops
  the swerve when the band has no room toward the bulge (mirrored in
  `server.py`); tow no longer clears adhesion, so a dry car off-road is
  merged back instead of stranded.
- Errand routing: route starts use the next ring node AHEAD in the traffic
  direction (`aiRingIdxAhead`) — starting from the nearest node when it sat
  behind the car made the first leg an illegal U-turn that fought adhesion
  (spawn U-turns / serpentine). Driveway mouths are slow-marked, and the
  lookahead blend only fires on gentle transitions (runtime turn-angle
  check), so 90° corners are taken at the apex instead of being cut wide
  into the sand pocket. Post-service rejoins keep the nearest-node pick
  (the perpendicular driveway exit drives straight out to it).
- Server AI repair errand (`server.py`): damage ≥ 0.30 breaks off patrol →
  mechanic bay (queue standoff east of the mouth) → heal 0.55/s → clockwise
  rejoin. All-five-scenario harness passed, incl. all-four-at-once queue
  worst case (no deadlock, no stranding, clean patrol rejoin).
- Regression numbers (12 000-frame offline harness, off-road frames):
  baseline 7 (one 1 px corner scrape, adhesion recovers), damaged 0,
  no-fuel 0; 20 000-frame stress identical. Real-engine browser burst
  (scene update driven manually, fresh traffic from spawn): 0 off-road
  frames in both baseline and all-four-damaged scenarios, every errand
  mode (patrol/transit/refuel/tow/repair) exercised. Harness caveat: the
  parked player car sits on the top road, so traffic rear-ends it once a
  lap and accrues small crash damage — pre-existing behaviour, unrelated
  to the fixes, and the damage → repair → rejoin loop completed cleanly.

### Deferred (not v1)

Solo time trial/tag, AI-vs-player tag, tilt/haptics,
spectator cam for finished racers. §5 polish (wall-crash relay, remote smoke,
boost flames, brake lights) and the touch on/off toggle remain queued.

---

## 7. Sparkle — the purple gust car `[x]`

Specified 2026-12-09 (user). A fifth roster car: **purple**, named
**Sparkle**, with a **sustained wind corridor** — a car-sized cloud line
that rides ahead of its nose for 1.2 s and shoves every car inside it down
the lane. Top speed matches **Comet**.

### Locked decisions

- **Name / look:** Sparkle, purple body (palette pick: `#a05ce8`, tune on
  first render — it has to read against the sand like the other four do).
- **Speed:** same as Comet — `maxSpeed: 350`.
- **Ability: GUST** — `{ kind: 'gust', letter: 'W', cd: 6, name: 'GUST' }`
  (letter W, 6 s cooldown like NITRO/CANNON; F key / touch AB like the rest).
- **The push is a corridor, not a shove:** a 1.2 s window (3× the original
  0.4 s one-shot) during which a **175 px reach × 68 px wide** wind line
  ahead of Sparkle accelerates every car inside it forward — the corridor
  covers the cloud's whole visual, falloff included (locked 2026-12-09).
  A point-blank car slides ~250 px down the lane. No damage, no spin-out,
  no tag contact from the wind itself.

### Stats proposal (tune in testing)

| stat | Comet | Sparkle (proposed) | why |
|---|---|---|---|
| maxSpeed | 350 | **350** | locked: as fast as Comet |
| accel | 300 | 290 | Sparkle trades a step of launch for the gust |
| grip / turn | 7.5 / 3.3 | 8.5 / 3.0 | slightly planted, slightly less agile |
| fuelDrain | 0.0070 | 0.0065 | mid-pack sip |
| damageMult | 1.25 | 1.10 | fast but not Comet-fragile |
| sandSpeed / sandGrip | 0.55 / 0.42 | 0.55 / 0.45 | off-road is not its game |

Blurb: `fast · gusty · light`. Identity: Comet wins the sprint on agility,
Sparkle wins it on straightaways *and* clears the traffic in front of it.

### GUST mechanics (`js/cars.js`)

- **Trigger:** `gust` branch in `triggerAbility()` — one-shot on the press
  edge. Sets `abilityActive = GUST_DUR` (1.2 s: the surge + cloud window)
  and starts the cooldown.
- **Zoom forwards:** for the 1.2 s window Sparkle gets **+35% top speed,
  +50% accel**. No i-frames, no object phasing — the gust is not a dash.
- **The corridor (`gustScaleAt`):** every frame, for each car inside the
  line ahead of Sparkle — **fwd ≤ GUST_REACH (175 px)** and
  **|lat| ≤ GUST_HALF_W (34 px)** — apply a continuous forward acceleration
  **GUST_ACC (900 px/s²)** scaled by the forward falloff `1 − fwd/REACH`
  onto the decaying `gkx/gky` field (cannon-knock decay `e^(−3.5·dt)`),
  clamped to **GUST_KMAX (330 px/s)**. Point-blank: ~250 px of slide once
  the window ends. Recomputed each frame from live position/heading, so the
  wind follows Sparkle as she moves. Reach 175 (locked 2026-12-09, user:
  "push cars a little more" + cover the whole effect) sits past the cloud's
  128 px visual so its far end still takes a real push — at 130 the falloff
  zeroed right at the cloud tip.
- **Immunities (consistent with §6.6):** cars with an active ability resist
  — nitro i-frames, mid-CHARGE, mid-SILK RIDE, mid-FLIGHT. Sparkle never
  pushes itself.

### Authority — state-derived wind, no relay

There is no `gust` message any more. The window is visible in the state sync
(`ab` + `car`), and **every tab derives the corridor from live positions**:

- **Sources:** local seats with `abilityActive > 0` and a gust car, plus
  remote proxies via `remotes.gustList()` (players with `ab && car_sparkle`).
- **Ownership:** each tab pushes the cars **it owns** — its local seats
  (skipping the shooter) and, offline only, its AI traffic. Remote proxies
  are never pushed by this tab: the victim's own tab pushes them and the
  result arrives in a snapshot.
- **Server:** `update_ai` applies the same `_gust_scale` corridor math to
  its AI every frame (`AI_GUST_*` constants mirror the client).
- No new damage path anywhere.

### Visuals / audio / HUD

- **The cloud line:** `assets/cars/gust-cloud.asset.js` — six squashed dome
  puffs baked on their own 44×128 grid (`gust_cloud`, no procedural
  fallback). A 44×128 image rides 64 px ahead of Sparkle's centre
  (`GUST_CLOUD_OFF`), wobble-scaling at alpha 0.85, **shown only while the
  window is up** — locally and on remote proxies alike.
- Wind-streak particles fanning out ahead of Sparkle on the press.
- Surge tint: pale lavender `0xd9b8ff` while `abilityActive > 0`;
  `js/remote.js` gains a `car_sparkle` case beside the boulder-gold /
  silk-cyan tints (alpha stays 1).
- Audio: `DustAudio.whoosh` already exists (nitro) — reuse or give gust its
  own short voice; add a `PROFILES.car_sparkle` engine entry in `audio.js`
  (the `|| PROFILES.car_comet` fallback would work, but an explicit entry
  keeps the per-car voices honest).
- HUD: standard cooldown arc, activation key letter inside the dial,
  `showPopup('GUST!')` on fire.

### Roster integration checklist (everywhere cars are enumerated)

1. `js/cars.js` — ROSTER entry #5; car-swap loop and HUD prompts extend
   themselves (`carKeys`-driven).
2. `js/keys.js` — `car5` action (`Digit5`, group *World & Cars*);
   `js/main.js` `carKeys` +1; touch UI: fifth car button in `index.html`
   (fountain menu keeps 1–4 mode selectors — no conflict).
3. `js/textures.js` — `car_sparkle` + `ai_sparkle` textures: purple palette.
   Shape: **reuse the `racer` silhouette** (cheapest; the roster already
   reads by colour); a bespoke fifth shape is a stretch, not a requirement.
4. `js/net.js` + `server.py` — add `car_sparkle` to both `VALID_CARS` sets
   (server falls back to `car_comet` for unknowns, unchanged).
5. `js/remote.js` — sprite key flows through `info.car` unchanged; tint case
   from above.
6. **Optional phase — Sparkle as AI traffic:** add an `ai_sparkle`
   `AI_SPAWN` (cruise 175) in `js/world.js`, regenerate the course with
   `node tools/make-course-ldtk.mjs`, and the server picks it up from the
   file (the parity check now enforces agreement). Verify with
   `tools/sim-ai.py` (five-car platoon spacing) and `npm test`. The offline
   traffic brain mirrors fuel burn from ROSTER automatically.
7. Optional flavour: a parked Sparkle in `PARKED_CARS` by the gas pump.
8. Not a blocker: the 3D asset pipeline under `assets/cars/` (untracked)
   gets its own `sparkle.asset.js` in the carkit pattern when that work
   resumes.

### Verification

- `node --check` every touched `js/*.js`; `ast.parse` `server.py`.
- Playwright probes: roster length 6; key 5 selects Sparkle; two-tab gust
  probe — target car slides ~150+ px forward down the lane, **zero damage**,
  surge applies to Sparkle, remote tint + cloud visible; nitro / charge /
  silk / flight immunities still behave.
- `npm test` stays 3/3 (parity check included); `tools/sim-ai.py` if the
  traffic phase lands.

---

## 8. Racing numbers on every car `[x]`

Specified 2026-12-09 (user). Comet already wears **#27** (`drawCarShape`'s
`racer` branch draws `drawGlyph('2', 7, 16)` + `drawGlyph('7', 12, 16)` in the
palette stripe colour); the other three cars wear nothing. Give every car —
player models, AI traffic variants, and the 3D assets — a number in the same
style.

### Locked decisions

- Same 3×5 px pixel-glyph style as Comet's #27, painted in the car's stripe
  colour (fall back to headlight cream `#e8e2d4` where the stripe is too
  dark — check Boulder/Ridge on first render).
- Two-digit numbers, fixed per car — no randomisation per spawn.
- Numbers live in the 3D car sources (`carkit.js`'s glyph table plus
  per-asset `glyph(...)` calls) and bake into the game through
  `tools/bake-car-sprites.mjs` → `js/car-sprites.js`, so they appear
  everywhere the texture is used: player cars, AI traffic (variants are
  `--set body=` renders of the same asset, so they inherit the number), and
  remote-player sprites (key-driven). The procedural `drawCarShape` glyph
  path is fallback-only, used when `js/car-sprites.js` is missing.
  No net/server changes.

### Proposed numbers (one-line changes — say the word for different ones)

| car | number | why |
|---|---|---|
| Comet | **27** | exists, unchanged |
| Boulder | **8** | bold and stocky, reads well on the tan body |
| Mosey | **21** | cruiser number, distinct from the others |
| Ridge | **13** | off-road underdog |
| Sparkle (§7) | **5** | the fifth car; bakes in when the roster grows |
| Blaze (§9) | **88** | the sixth car; the classic hot-rod number |

AI variants inherit their model's number (a fleet look — all Comet traffic
is #27, like today). Per-driver random numbers would need texture variants
or a dynamic overlay — later, not now. Parked cars are a generic prop, not
part of the roster — untouched.

### Design / implementation

1. **`js/textures.js` — full 0–9 glyph set.** `GLYPHS` currently holds only
   `'2'` and `'7'`. Add the standard 3×5 digits (rows top→bottom):

   ```
   0: 111 101 101 101 111    5: 111 100 111 001 111
   1: 010 110 010 010 111    6: 111 100 111 101 111
   2: (exists)               7: (exists)
   3: 111 001 111 001 111    8: 111 101 111 101 111
   4: 101 101 111 001 001    9: 111 101 111 001 111
   ```

   `drawGlyph` already no-ops on unknown chars, so this is purely additive.
2. **`drawCarShape` — per-shape number anchors (fallback path only)**, drawn
   **last** in each branch (so the digits paint over anything underneath).
   The anchors double as the canonical px coordinates the 3D assets mirror:
   - `racer` (Comet): unchanged — `(7,16)`/`(12,16)`.
   - `pickup` (Boulder): `(7,12)`/`(12,12)` — cab roof just behind the
     windshield, clear of the bed rail at y19.
   - `sedan` (Mosey): `(7,16)`/`(12,16)` — mid-body below the windshield,
     the same anchor as Comet.
   - `jeep` (Ridge): `(7,16)`/`(12,16)` painted over the roof-rack bars —
     the bars show through the glyph gaps like a stencil; shift up to y11
     if it reads busy.
3. **3D pipeline (`assets/cars/`) — now the primary path.** Mirror the digit
   table into `carkit.js`'s `GLYPHS` (keep the two dicts identical — they're
   duplicated today), then add `glyph(...)` calls to
   `boulder/mosey/ridge.asset.js` at each car's number on the roof, using
   the same anchors in metres (`X(7), Z(16)` etc.) that `comet.asset.js`
   already does. **Comet's model already carries #27** (verified in the
   baked sprite) — do not add a second game-side #27 on top of it. Re-bake
   with `node tools/bake-car-sprites.mjs` after any asset edit.
4. **§7 interaction:** Sparkle reuses the racer silhouette, so its #5 bakes
   in with the existing racer branch — do §7 and §8 together and the fifth
   car ships with its number from day one.

### Verification

- `node --check js/textures.js` and the touched asset files; quick sanity
  that **both** `GLYPHS` dicts have all 10 digits (unknown-char no-op means
  a typo would silently blank a number).
- Visual: re-bake, then extract the live textures headless (Playwright) —
  all 8 car/ai textures show their number; the parked car stays plain.
- 3D: skap renders show the matching roof numbers.
- `npm test` unaffected (texture generation isn't asserted; parity check
  untouched).

---

## 9. Blaze — the flying orange hot rod `[x]`

Specified 2026-12-09 (user). A sixth roster car: **orange hot rod**, named
**Blaze**, whose special ability is **FLIGHT** — for three seconds it lifts
off the ground and sails over everything. The flyer is the roster's
utility/escape pick: it trades ground handling for a moment where nothing
on the map can touch it.

### Locked decisions

- **Name / look:** Blaze, orange hot rod — working palette `#e8641f`
  (tune on first render; it has to read against the sand like the other
  five do). Silhouette: **wide rear tires, narrow fronts, hood blower
  poking through the hood, chopped roof, cycle fenders** — deliberately
  unlike the racer/pickup/sedan/jeep shapes so it reads instantly from
  above (a sports car would sit too close to Comet).
- **Racing number:** **88** (§8's two-digit rule holds; the classic
  hot-rod number). Bakes in with the roster like Sparkle's #5.
- **Speed:** mid-pack — flight is the edge, not top speed.
- **Ability: FLIGHT** — `{ kind: 'flight', letter: 'L', cd: 7, dur: 3,
  name: 'FLIGHT' }` (letter L is free; cd 7 sits between nitro's 6 and
  silk's 8; the 3 s window is user-specified). F key / touch AB like the
  rest.
- **Full sky:** while airborne Blaze passes over cars, parked cars,
  traffic, the other seat, the fountain **and buildings**; only the map
  walls stay solid (`clampToWorld` is untouched — you cannot fly off the
  map). Nothing below can hit it: no cannon damage, no crash damage, no
  gust push (§7 targets are checked).
- **Dirt never touches a flyer (locked 2026-12-09, amended 2026-12-10):**
  while the arc is up, `updatePlayer` skips the `sandSpeed`/`sandGrip`
  multipliers **and** the damage drag — and the flyer cuts clean air:
  `FLIGHT_DRAG` (0.18/s) replaces rolling resistance, the accel damage
  penalty falls away, and top speed gets `FLIGHT_SPEED_BONUS` (×1.3) over
  `car.maxSpeed` so flight is meaningfully faster than road driving
  (user-locked 2026-12-10: the arc has to read as a real escape, not just
  an immunity window). Flight is the escape pick; sand should not tax it.
- **Half-width body (locked 2026-12-09, user):** the 3D model, the
  procedural fallback and the bake grid are all **11 px across instead of
  the racer family's 22** — a narrow dragster stance, visual only: the
  physics radius and hitbox are untouched. Wheels keep their tyre widths,
  so wheel-to-wheel is exactly the 11 px sprite edge; `car_blaze` bakes on
  its own 11 x 36 grid (`tools/bake-car-sprites.mjs`) because the shared
  22-wide crop-to-grid stretch would widen it straight back out.
- **Wings v2 (locked 2026-12-09, user):** a baked 3D pair
  (`assets/cars/blaze-wings.asset.js`, `blaze_wings` texture, 33 x 16 grid)
  in Blaze's own `#e8641f` — tapered swept blades spanning ~33 px, **centred
  on the car** (the geometry straddles z = 0, the image rides at local
  (0, 0)) with the tips reaching one car-width — the half-width body's own
  width — past the body line on each side. Rides between shadow and sprite
  on local **and** remote Blazes, visible only while the arc is up (a slow
  span pulse reads as a flap without moving the hitbox).

### Stats proposal (tune in testing)

| stat | value | why |
|---|---|---|
| maxSpeed | 315 | mid-pack; between Mosey/Ridge and the 350s |
| accel | 270 | hot rod launches hard |
| grip / turn | 7.0 / 3.1 | loose and tail-happy on the ground — character, not punishment |
| fuelDrain | 0.0058 | mid-pack sip |
| damageMult | 0.95 | tough-ish, but not Boulder |
| sandSpeed / sandGrip | 0.60 / 0.48 | street machine — sand is Ridge's game |

Blurb: `loose · loud · flies`. Identity: everyone else races the map;
Blaze occasionally skips it.

### FLIGHT mechanics (`js/cars.js`)

- **Trigger:** new `flight` branch in `triggerAbility()` — one-shot on the
  press edge; sets `player.abilityActive = 3` and starts the 7 s cooldown.
  Presses **during** flight are discarded (no re-trigger, no attacking
  mid-air), same rule as cooldown presses.
- **The arc (3 s):** 0.4 s climb → 2.2 s cruise → 0.4 s settle. Sprite
  scale ramps 1 → 1.25 (climb), holds, ramps back (settle); the ground
  shadow detaches, shrinks and fades with altitude. Scale + shadow
  separation sells altitude better than a tint alone; the tint (below)
  marks it for remote players.
- **Phasing:** flight reuses the silk mechanism but goes further —
  `player.phase` (parked/traffic/seat/fountain) **plus** the building
  collision pass. Keep a distinct `player.flying` flag rather than
  overloading `phase`: buildings, damage immunity and the visual ramp are
  flight-only, and silk's 0.45 alpha must not leak into flight visuals.
- **Immunity:** while `flying`, every damage path ignores Blaze —
  `crash()` callers, cannon `applyBlast` hits, §7 gust pushes, Boulder
  spin-out contacts. Flying cars are also skipped by nitro's landing
  object list (you don't "land past" something that's above you) and by
  `collideLocals`-style contact passes.
- **Landing resolution:** if a car or building sits under the landing
  point at t = 3 s, nudge Blaze out just past its far side along the
  landing direction — the same trick `nitroDash` already uses, so landing
  never traps a car inside geometry.
- **Walls:** solid, unchanged. `clampToWorld` still applies; touching a
  wall mid-flight does no damage (impact crashes are suppressed while
  flying) and does not cancel flight — only the map edge stops you.
- **Terrain:** the `terrain === 'sand'` block in `updatePlayer` is
  gated on `!flying`, and the damage multipliers are bypassed too —
  `maxSpeed = car.maxSpeed * FLIGHT_SPEED_BONUS` while airborne, with
  `FLIGHT_DRAG` clean-air drag and an undamped launch accel (§9 locked
  decisions, amended 2026-12-10).

### Authority — client physics, visuals over the wire

Flight is entirely client-local for its owner, exactly like every other
ability: the server only ever sees the `ab` flag in the state sync. No
server physics, no relay payload, no new damage path. Remote players see
Blaze rise, phase and land through the existing per-player state; each
client's renderer needs the flying flag (scale/shadow/tint) — it rides
alongside the `abilityActive` information that already drives the
boulder-gold and silk-cyan tints. The one server-side piece is contact
arbitration: while `ab` is up, `resolve_contacts` skips all player↔player
and player↔AI contact for `PHASING_CARS` seats (the same skip Mosey's
SILK RIDE uses), so the server's push/bump relays can't undo the phase.

### Visuals / audio / HUD

- Tint: pale orange glow while flying, a `remote.js` case beside
  boulder-gold / silk-cyan (alpha stays 1).
- Wings: the baked `blaze_wings` sprite (`assets/cars/blaze-wings.asset.js`
  → `js/car-sprites.js`, registered in `js/textures.js`) rides at local
  (0, 0) between shadow and sprite on both the local car and the remote
  proxy — shown only while the `flying` flag / `ab` ramp is up. No
  procedural fallback: no bake, no wings (same rule as §7's cloud).
- Shadow: the car's own ground shadow ellipse separates and fades (the
  sprite itself scales; no second sprite needed).
- Audio: `PROFILES.car_blaze` engine entry in `audio.js` (explicit, like
  §7's — the `|| car_comet` fallback would work but per-car voices stay
  honest); reuse a whoosh-family sound on takeoff/landing.
- HUD: standard cooldown arc, activation key letter inside the dial,
  `showPopup('FLIGHT!')` on fire.

### Roster integration checklist (everywhere cars are enumerated)

1. `js/cars.js` — ROSTER entry #6 + the `flight` ability branch,
   `player.flying` plumbing, damage-path immunity checks, landing
   resolution. Car-swap loop and HUD prompts extend themselves
   (`carKeys`-driven).
2. `js/keys.js` — `car6` action (`Digit6`, group *World & Cars*);
   `js/main.js` `carKeys` +1; touch UI: sixth car button in `index.html`.
3. `js/textures.js` — `car_blaze` texture: new `hotrod` branch in
   `drawCarShape` (fallback path) with its §8 number anchor painted last
   — propose roof-centre `(7,15)`/`(12,15)`, tune on first render; wide
   rear wheels distinguish it from `racer`.
4. `assets/cars/blaze.asset.js` — new hot rod model in the carkit
   pattern (wide rear wheelbase via `WHEEL_R`/`WHEEL_X`, blower slab
   through the hood, chopped roof, cycle fenders, side exhausts) with the
   #88 roof glyph; `--set body=` gives the `ai_blaze` variant free.
   Re-bake with `node tools/bake-car-sprites.mjs` (SPRITES table +1).
5. `js/net.js` + `server.py` — add `car_blaze` to both `VALID_CARS` sets
   (server falls back to `car_comet` for unknowns, unchanged).
6. `js/remote.js` — flying tint case; scale/shadow state for remote
   Blazes rides the existing player-state sync.
7. **Optional phases (not blockers):** `ai_blaze` AI traffic (it never
   flies — AI keeps its wheels on the ground; cruise ~170, five-car
   platoon via `tools/sim-ai.py`), a parked Blaze by the gas pump, and a
   takeoff dust ring using the existing `dust` emitter.

### §7 / §8 interactions

- **§7:** gust pushes skip flying cars (Blaze is immune); Sparkle's #5
  and Blaze's #88 both bake in when the roster grows.
- **§8:** Blaze ships with its number from day one — #88 in the 3D model
  (primary) and the `drawCarShape` fallback, no game-side double-draw.
- The §8 GLYPHS 0–9 extension covers the 8s in "88"; no new glyph work.

### Verification

- `node --check` every touched `js/*.js`; `ast.parse` `server.py`.
- Playwright probes: roster length 6; key 6 selects Blaze; flight probe —
  drive Blaze into a parked car mid-flight: **zero crash damage**, passes
  through; cannon fired at a flying Blaze from a second tab: no damage;
  map walls still solid (cannot leave the world); landing on a car nudges
  out, never traps; presses during flight are discarded; §7 gust does not
  push a flying Blaze; cannon/silk/charge immunities still behave.
- Visual: headless texture extraction shows the hot rod silhouette + #88;
  a live flight screenshot shows scale-up and the detached shadow.
- `npm test` stays green (smoke suite boots the whole world; a bad texture
  key or roster entry shows up as a console error).

---

## 10. AI brains: lanes, corners, passing `[x]`

Reported symptom (2026-12-08, online play): the AI traffic **convoy-rides** —
a fast car tails a slow one around the loop forever. Root cause: the brains
read only bare waypoints and the ring bands; every car aims at the same
centerline, and the only overtaking tool (the obstacle swerve) is dropped
when `room < 34` on the narrow 100 px band. Approved sequence: **A → B → C**.

### Phase A — lane-indexed following `[x]` (brain-only, no LDtk changes)

- Lanes at **±26 px** from each band's centerline; right of travel is home
  (the ring runs clockwise, so right = ring-inside). Cars spawn spread 2/2.
  Car half-width ~11 px leaves a 13 px edge margin, and the 52 px lane-to-
  lane gap clears the 42 px `AI_RR` separation.
- A faster car stuck behind a slower one **in the same lane** (lane-centric
  blocker: |lat| < 34 px, leader < 85 % of its cruise, within 120 px) flips
  `laneTarget` to the other lane — but only if that lane is clear, so two
  slow cars never deadlock. A 2.5 s commit timer stops flapping; the car
  returns home only once **both** lanes ahead are clear.
- The lane change is a proportional steering term (`shift/40 · 0.75` rad,
  self-nulling as the car converges) that is **never** dropped by the
  `room < 34` swerve check — that check kills the bulge, the lane term is
  how the car actually changes lanes.
- Follow-slowdown (`slow`) now applies **same-lane only**; an adjacent-lane
  leader no longer drags a faster car down.
- Skipped while on a service errand, mid-adhesion merge, or off the ring
  band, where the old centerline rules govern.
- Mirrored exactly in `server.py` `update_ai` and `js/cars.js`
  `updateTraffic` (the BUGS.md parity rule); `tools/sim-ai.py` gained a
  per-pair **block-time** metric (fail > 12 s) that measures the convoy
  symptom geometrically, independent of the implementation.
- Verified: patrol / convoy / damaged scenarios pass — max block time
  2.4 s (was: 134 s tail-riding), overlap ≤ 0.3 %, spawn bunching
  self-resolves in 0.2 s.

### Phase B — LDtk-native road graph: corners, errands, waypoint roads `[x]`

Instead of hand-authoring corner waypoints, the course now carries a small
**road graph** in a `roadgraph` LDtk layer — map-agnostic, so future maps
with layouts that don't have four distinct corners work with no code
rewrites:

- `RoadNode` (`name`, `kind: junction|service`, `goal: refuel|repair`) and
  `RoadEdge` (`from`, `to`, `through: Bool`). `through: false` marks a
  **waypoint road** (driveways etc.): routable for errands, excluded from
  through traffic and the patrol loop.
- The patrol loop is **derived** by walking the `through` subgraph (must be
  a single directed cycle; a violation is a parity FAIL). `AiSpawn.wp` is
  an index into it, so re-authoring the loop never strands a spawn.
- Corner slow is **automatic**: `route()` flags a waypoint slow when the
  turn between its legs exceeds 0.85 rad (`SLOW_TURN`, identical constant
  both sides). A slow waypoint gets a brake cap (client `ai.cap` 0.55 /
  autopilot 85 px/s inside 150 px), loses its lookahead blend so the car
  takes the corner at the apex, and the exit route marks the driveway mouth
  and bay approach slow the same way.
- Errands are directed **BFS to a node with a matching `goal`** — no
  hardcoded corner math, no per-map goal-name table; the service mode is
  the goal node's own `goal` field. The stop point resolves through the
  shared `aiServiceStop()` helper (`js/autopilot.js`) with the
  `INTERACT.gas`/`INTERACT.mechanic` fallback.
- **Parity-gated**: `tools/check-parity.mjs` diffs graph source, loop
  (names + coords), the loop→service route table and exits on both sides.
  A file with no `roadgraph` layer keeps the built-in default graph on both
  sides with a parity-visible source flag (`'file'` vs `'default'`); a file
  *with* an invalid graph throws/falls back and FAILs parity.
- Landed in: `js/roadgraph.js` (new), `js/world.js`, `js/ldtk.js`,
  `js/autopilot.js`, `js/trafficbrain.js`, `index.html`, the `server.py`
  mirror (validate/compile/route/exitRoute/aheadIdx port),
  `tools/make-course-ldtk.mjs` + regenerated `assets/course.ldtk`
  (11 nodes / 11 edges, 9-node loop), `tools/check-parity.mjs`,
  `tools/dump-course-state.py`, `tools/sim-ai.py`.
- `tools/sim-ai.py` pass/fail change: the raw "<42 px frame count" criterion
  was dropped in favour of **sustained per-pair contact** (fail > 0.5 s
  continuous inside the 42 px floor). A clean lane-change pass legitimately
  brings two cars to ~42-55 px — the lanes sit 52 px apart (`AI_LANE_OFF` =
  26) and mid-change the lateral gap dips under the floor for a few frames;
  trace comparison against pre-Phase-B code showed identical transient
  passes in both. Measured worst continuous contact across
  patrol/convoy/damaged is ≤ 0.23 s, so 0.5 s keeps 2x margin.
- Verified: parity 7/7 OK, `npm test` 5/5, sim-ai patrol / convoy / damaged
  all pass (max block 3.2 s, max sustained contact 0.23 s).

### Phase C — merge yield + derived no-pass windows `[x]`

Landed 2026-12-09. Scope chosen: no authored fields, no schema changes —
merge knowledge is *derived* from the same roadgraph layer, so it is
automatically correct on any map (the original "author passing lanes /
merge markers in LDtk" idea was dropped for this).

- **Merge points** are derived: every loop node a non-through (spur) edge
  touches is a merge point — where traffic off the loop (service exits,
  future side roads) joins the patrol loop. On the current course that is
  TC_GAS (gas apron) and BC (mech bay). **Sharp corners** come from the turn
  angle between consecutive legs (> SLOW_TURN): BL / TL / TR / BR — the four
  true ring corners; the other loop nodes are straight-through points.
- **No-pass windows**: within `AI_NO_PASS_MERGE` (150 px) of a merge point
  or `AI_NO_PASS_CORNER` (110 px) of a sharp corner, both lane brains freeze
  lane *decisions* — a car holds its committed lane (the lane-keeper still
  steers toward it, so a car mid-change finishes the change). A merging car
  always meets a predictable, lane-stable wall of traffic, and a lane change
  never swings a car wide of a corner onto the sand.
- **Merge yield**: a car exiting service (post-service drive, both brains)
  creeps at the mouth while loop traffic is within `AI_MERGE_R` (130 px) of
  it — but only for `AI_MERGE_MAX` (4 s): an endless hold would deadlock the
  bay / pump queue (one car per stop), so the timer bounds the wait, and the
  loop traffic's own avoidance + second lane clear the creepers regardless.
- Fixed along the way: a mid-exit goal re-route (critical fuel during the
  exit drive) left `postService` stale — the exit crawl cap and the merge
  yield latched onto the new errand route's start node.
- Landed in: `js/roadgraph.js` (merges / sharp / mergeDist / sharpDist),
  `js/cars.js` (no-pass gate), `js/trafficbrain.js` (merge yield), the
  `server.py` mirror (`_graph_compile` + update_ai lane gate + exit yield),
  `tools/check-parity.mjs` + `tools/dump-course-state.py` (merges/sharp
  parity surface). No course regeneration — no schema change.
- Verified: parity 7/7 OK (graph check now diffs merges + sharp flags),
  `npm test` 5/5, sim-ai patrol / convoy / damaged all pass (max sustained
  contact 0.23 s, max block 3.3 s); a yield-on/off A/B probe confirms the
  yield fires (busy frames extend the mouth-zone dwell) and never deadlocks.

---

## 11. Touch UX audit — controls off-screen `[x]`

Reported: on phones some touch controls sit **off-screen** (unreachable) and
some are hard to **see**. Audit screen-size behaviour across device classes
and fix what breaks. Built and verified; one real-phone look still pending
for the safe-area benefit (headless Chromium reports zero insets).

### Measured suspects (`index.html` CSS)

- `#tcTop` (top-left row) is a single non-wrapping flex row at `left:10px`:
  6 car buttons (44 px) + E (56) + HAND (56) + II (44) + MOVE (48) + RESET
  (44, edit mode only) = **516 px of buttons + 60 px of gaps ≈ 576 px**.
  Portrait viewports are 375–430 px wide (iPhone 15 Pro 393×852, Pixel
  ~412×915), so **HAND / II / MOVE land past the right edge and are
  unreachable**. The `@media (max-height: 400px)` shrink (~490 px row in
  edit mode) only fires on short *landscape* screens — portrait phones never
  match it, so portrait keeps the full 576 px row.
- No `env(safe-area-inset-*)` anywhere: `viewport-fit=cover` is set (§3) but
  the notch / Dynamic Island and the home-indicator strip are not avoided —
  `#tcStick` / `#tcRight` (`bottom:14px`) sit in the iPhone home-indicator
  swipe zone, `#tcTop` (`top:8px`) sits under the notch in landscape.
- Contrast: buttons are `rgba(26,20,16,0.55)` + a 1 px border — nearly
  invisible over bright sand / plaza tiles.
- MOVE edit mode *can* drag `#tcTop` buttons into view, but a player who
  can't see the buttons never discovers MOVE.

### Work

1. **Measure first**: a Playwright screenshot matrix across device emulation
   — iPhone SE (375×667), iPhone 15 Pro (393×852), iPhone 15 Pro Max
   landscape (932×430), iPad mini portrait + landscape (744×1024 /
   1024×744), and a 320 px-wide landscape — asserting every `[data-touch]`
   control's bounding box lies inside the viewport (safe-area included) in
   both orientations. That matrix becomes the regression test.
2. **Fix the top row**: wrap it (`flex-wrap: wrap; max-width:
   calc(100vw - 20px)`) or split into two rows (cars + RESET up top,
   E / HAND / II / MOVE below); reorder so MOVE is never last; consider
   collapsing the six car buttons into one cycle button on narrow screens.
3. **Safe areas**: `calc(... + env(safe-area-inset-*))` on all three
   clusters (top / bottom / left / right).
4. **Contrast**: darker fill and/or stronger border + text-shadow; verify
   against both sand and asphalt tiles.
5. Re-check stick + right cluster vs. the home indicator and the
   `max-height: 400px` landscape shrink after the changes.

### As-built notes (verified)

- **Measurement matrix** = `tests/touch-probe.spec.js`: six device cells
  (iPhone SE / 15 Pro portrait, 15 Pro Max landscape, iPad mini portrait +
  landscape, 568×320 narrow landscape) × default **and** edit mode; every
  visible `[data-touch]` bounding box must lie inside the viewport, and a
  screenshot per cell lands in a temp dir for contrast eyeballing. Baseline
  was red on both portrait phones (HAND / II / MOVE at x 372–532 on a 375 px
  screen) and green after the fixes below.
- **Top row split into two fixed rows** (the leaning): `#tcTop` is a column of
  `.tcRow` flex rows — cars + RESET on row 1, **MOVE first** then E / HAND / II
  on row 2, so MOVE is never last and edit mode's DONE is easy to find. Rows
  wrap if a viewport is ever narrower than the content.
- **Safe areas**: `env(safe-area-inset-*)` on all three clusters (top row
  top/left, stick bottom/left, right cluster bottom/right), in the base rules
  *and* the `max-height: 400px` shrink.
- **Contrast**: button fill 0.55 → 0.78-alpha near-black, border up to the
  bright sand tone, text-shadow; stick darkened to match. Reads over both
  sand and asphalt in the matrix screenshots.
- Car-select cycle button on narrow screens: **deferred** — the two rows
  already fit a 320 px-wide landscape.

---

## 12. Race-mode checkpoint pointer `[x]`

Race mode marks the next gate with a pulsing line + a gold minimap marker
(§6.4), but at camera zoom 2 the line is frequently off-screen or hidden
behind the car / HUD — drivers lose track of which gate is next, especially
the corner gates. Add an on-screen pointer towards the next checkpoint.

### Design

- **What**: a red arrow (triangle) floating a fixed radius (~70 px world
  distance) around each seat's car, pointing at that seat's next gate, with
  a small distance readout. Hidden when the gate line is already fully
  on-screen (the pulse marks it) or within ~120 px of the gate.
- **Where**: `updateRaceFx` already resolves each seat's next gate from
  `raceTrack` + `RACE_GATES` — reuse that lookup. One arrow sprite per seat
  (split-screen: one per viewport), positioned in world space so the camera
  carries it.
- **Texture**: generated at boot on a canvas (red `#ff3b30` triangle, dark
  outline) — no new asset file. Note: `js/textures.js` is under active WIP;
  generate the texture in `main.js` or a small helper to avoid the claim
  collision.
- **MP**: gate order is server-authoritative and already synced (the `gate`
  / `lap` state rows) — the pointer is pure client render, no protocol
  change.
- **Modes**: race only. Tag has no checkpoints; the fountain menu keeps its
  own affordance.

### Verification

- Two-tab probe: arrow angle tracks the next gate (assert the rotation
  matches the gate bearing within a few degrees while driving), hides near
  / on the gate, reappears after passing through.
- Split-screen: both seats get an arrow pointing at *their* next gate.

### As-built notes (verified)

- **Texture**: red `#ff3b30` triangle with a dark outline, generated on a
  canvas in `main.js` create() (`cpArrow`) — no new asset file, no
  `textures.js` touch.
- **Per-seat pointer**: `updateRaceFx` lazily creates one arrow image +
  distance readout per seat (`cpPointer(i)`, depth 6 — above the cars' 5,
  below the wash/HUD), world-space at a 70 px radius around the car,
  rotated at the bearing to the next gate line's midpoint; the readout
  (rounded px distance) sits under the arrow.
- **Hide rules**: not racing / finished row; within 120 px of the gate; or
  the gate line fully inside that seat's camera `worldView` (`lineInView`,
  8 px stroke margin). Corner-gate lines are too short for the on-screen
  rule to ever fire on its own (their bounding box never reaches 120 px
  from the midpoint), so it only matters for the long mid-leg lines.
- **Probe**: `tests/checkpoint-pointer.spec.js` on a dedicated :8234 —
  races need >=2 players, so two tabs menu-start a race; asserts bearing /
  distance / 70 px offset at the start, hidden at 105 px off the gate
  (inside the 120 px radius, outside the server's 90 px `GATE_R` so the
  gate doesn't pass), reappearing after a pass at gate 2 (~1400 px south),
  plus white-box `lineInView` margin cases. Split-screen is not
  black-boxed (seat 2 is keyboard-driven; the per-seat loop treats both
  seats identically).

---

## 13. Car & ability sounds audit + remote-sound tests `[x]`

Double-check every car and every ability has a sound, and that sounds play
**locally and on other clients** (two tabs / phone).

### Current inventory (`js/audio.js`: `crash`, `blip`, `whoosh`, `finish`, engine voices)

| Event | Local | Remote |
|---|---|---|
| Engine (per-car profile) | ✓ `setCar` / `startEngine` | — (engines are local-only, by design) |
| Crash / bump | ✓ | ✓ `onNetCrash` → `DustAudio.crash(impact, {pan})` |
| NITRO (Comet) | ✓ whoosh | ✗ silent remotely |
| CHARGE (Boulder) | ✗ **no sound** | ✗ |
| SILK RIDE (Mosey) | ✗ **no sound** | ✗ |
| CANNON fire (Ridge) | ✗ **no fire sound** (shell only) | ✗ `onNetShot` is visual-only |
| CANNON blast | ✓ (shooter-side `detonate`) | ✗ `onNetBlast` is visual-only |
| GUST (Sparkle) | ✓ whoosh | ✗ silent remotely |
| FLIGHT (Blaze) | ✓ whoosh | ✗ silent remotely |
| Mode sounds (countdown / GO / tagged / results / finish) | ✓ | ✓ server-driven blips |

### Work

1. **Fill the gaps**: CHARGE (low rumble / grind), SILK RIDE (soft shimmer),
   CANNON fire (sharp crack) + a fire sound on the remote shell; extend /
   reuse `whoosh` for remote NITRO / GUST / FLIGHT playback.
2. **Remote playback without protocol changes**: the `ab` flag is already in
   the state sync (it drives cannon / tag immunity) — a client detects the
   `ab` 0→1 transition on *other* cars and plays that ability's sound (the
   same derive-from-synced-state pattern the GUST corridor uses). Cannon
   fire plays on `onNetShot`; the blast plays on `onNetBlast` (panned by
   distance like crashes).
3. **Tests** (`tests/sound-probe.spec.js`):
   - *Local*: instrument `DustAudio` in-page (wrap `whoosh` / `crash` /
     `blip` / `finish` with call counters), fire each ability, assert the
     expected counter increments; assert all six roster cars produce a
     profile change via `setCar`.
   - *Remote*: two pages; page A fires an ability / cannon → page B's
     instrumented hooks must increment (shot + blast + `ab`-transition
     sound).
   - Harness note: headless pages need `DustAudio.unlock()` from a user
     gesture — the probe clicks join first (existing probes do) and asserts
     `DustAudio.ready` before counting.

### Open questions — resolved

- One shared sound per ability, or per-car variations (charged vs. tapped)?
  (Lean shared.) → **shared**: CHARGE → `rumble`, SILK RIDE → `shimmer`,
  CANNON fire → `crack`, CANNON blast → `boom`.
- Distance attenuation for remote sounds — reuse the crash panning maths?
  → **yes**: radius 700 px around seat 0, pan span ±380 px, volume floor
  0.08, silent beyond the radius.

### As-built notes (verified)

- **New one-shots** (`js/audio.js`): `rumble` (pink noise lowpass 280→70 Hz
  over a 60→34 Hz sub), `shimmer` (high bandpass noise 1400→5200 Hz + three
  staggered high partials), `crack` (1800 Hz highpassed white-noise transient
  + midrange snap), `boom` (110→28 Hz sub + lowpassed pink-noise burst). All
  four take `{pan, volume}` through a shared `sfxOut` output stage (gain →
  optional StereoPanner → sfxBus; returns null at volume ≤ 0.01); `whoosh`
  gained the same options so remote NITRO/GUST/FLIGHT can be placed too.
- **Inventory correction**: the CANNON blast row above was wrong —
  `detonate` had *no* sound. `boom` now covers the shooter (at `detonate`)
  and every other client (on the relayed `blast`).
- **Local wiring** (`js/cars.js`): `triggerAbility` silk→`shimmer` /
  charge→`rumble`; `spawnProjectile`→`crack`; `detonate`→`boom`.
- **Remote wiring**: `js/main.js` — `onNetShot` plays the fire `crack`
  panned from seat 0, skipping local seats (split-screen seat 1's connection
  receives seat 0's shot; the visual shell still draws for both);
  `onNetBlast` plays `boom` when `!mine`; the new `panFor(x, y)` helper
  encodes the crash panning maths. `js/remote.js` — the `applyPlayer` ab
  0→1 transition plays the per-car sound measured from the snapshot target
  (`tx/ty`, not the smoothed render position): comet/sparkle/blaze→`whoosh`,
  boulder→`rumble`, mosey→`shimmer`; ridge is skipped — the cannon never
  raises `ab`, its fire sound comes from the shot relay, so the two never
  double up.
- **Probe** (`tests/sound-probe.spec.js`, dedicated :8235, two tabs): six
  `setCar` profile changes; local fire of all five state abilities + cannon
  (crack now, boom at the 240 px burst); remote ab-transition / shot / blast
  playback with stray-sound isolation on both tabs; distance gate (a rival
  1000 px away is silent on the host). Suite 16/16.
- **Probe geometry note**: CHARGE ends on any solid map contact (§6.6) —
  parked at the fountain plaza it dies within ~100 ms, before the 21 Hz state
  stream can carry `ab: 1` to the rival. The probe parks in open desert at
  (2450, 1500), well clear of the fountain.

---

## 14. Dance mode — the fountain party `[x]`

A new fountain menu entry (**5 DANCE**): a global party mode. Disco music,
one big strobe above the fountain, red emergency-style lights above every
player, high turning speed, and everyone drives on dirt at max speed.

### Design

- **Activation**: `5 DANCE` on the fountain panel (touch relabel too);
  `{t:'mode', action:'start', mode:'dance'}` from the fountain position only
  (same position validation as race / tag). DANCE again (or STOP) ends it.
  Simplest lifecycle: no staging / countdown / laps — the mode is an on/off
  flag broadcast through the existing `mode` / `modeEnd` messages.
- **Music**: `DustAudio.startMusic()` / `stopMusic()` — a procedural disco
  loop (≈124 BPM: four-on-the-floor kick, off-beat hats, synth bass +
  arpeggio, slight filter wobble on the beat). All clients start / stop on
  the mode message; no sync needed since the mode is global. Stops on
  `modeEnd`.
- **Strobe**: one large additive-blend glow sprite above the fountain
  (1600, 1200), pulsing / colour-cycling at the beat rate — pure client
  render derived from mode state + a local clock.
- **Player lights**: alternating red flash glow above each player car
  (~4 Hz, police-style), drawn from the snapshot player list so it works for
  remote players too. Per-seat in split-screen.
- **Handling while active** (client-side, `updatePlayer`):
  - turn-rate multiplier (e.g. steer ×2.5) — cars pivot like dance-floor
    spins; **removed 2026-12-18 (§53)** — user ask: dance mode made the car
    turn "really fast", steering should not be affected; the factor is out of
    both physics layers and dance corners exactly as free roam;
  - "everyone drives on dirt at max speed": treat the terrain as dirt for
    everyone (no sand drag penalty — mirror the `charging` exemption at
    `cars.js:370/425`) and lift the top-speed cap to the car's maximum.
- **Interactions**: abilities stay usable (F); race / tag must be STOPped
  first (modes are exclusive); AI traffic is unaffected (patrols as usual);
  fuel still burns and the pump still works (the errand brains are
  untouched).

### Open questions — resolved (defaults, 2026-12-11)

- **Solo allowed** — the party needs no second driver. The server starts a
  dance with anyone joined (`update_mode` skips the `<2` auto-end for dance),
  and the fountain menu never shows the solo driver `NEED 2+ DRIVERS` for the
  DANCE or STOP entries — a solo dancer must always be able to start AND end
  the party.
- **Manual stop only** — no auto-end timer. DANCE again (the menu maps the
  entry to `stop` while dancing) or the STOP entry ends it; so does a dropped
  connection (`enterOfflineMode` stops the music).
- **"Dirt at max speed"** = no sand penalty + the top-speed cap lifted to the
  car's raw maximum (damage stoppers included) — the same exemption shape as
  `charging`. No forced dirt handling profile.
- **Colour-cycling disco strobe** — one additive glow sprite over the basin,
  pulsing on the 124 BPM beat and cycling hue over 8 bars.

### As built

- **Server**: `dance` joins `race`/`tag` in the mode state. `_start_dance`
  broadcasts `{t:'mode', mode:'dance', phase:'racing'}` — no staging slots, no
  countdown, no player minimum; mid-join handoff carries the flag; RESTART
  during a dance is a no-op (the mode ends only via stop).
- **Menu**: fifth entry `5 DANCE` (index 4) in `FM_LABELS` + both HTML files;
  touch relabel `DNC`; keys 1-5 select, key 6 drains. The STOP entry moved
  ahead of the `online < 2` gate so solo works for both off switches.
- **Music**: `DustAudio.startMusic()`/`stopMusic()` — procedural ~124 BPM
  disco loop (four-on-the-floor kick, off-beat hats, clap on 2/4, octave-
  jumping synth bass, 16th arpeggio through a filter-wobble LFO; chords
  Am–F–C–G over 4 bars) driven by a look-ahead scheduler off the audio clock.
  Routed through a dedicated bus into the compressor so mute applies; ducks
  and resyncs when the tab is hidden. Every client runs its own copy off the
  mode message — no sync packets.
- **Visuals**: `updateDanceFx` (js/main.js) paints the fountain strobe and a
  red ADD-blend roof lamp above every car — local seats directly, remotes via
  `remotes.danceLights()` (lazy per-player circles, 4 Hz flash) — all pure
  client render from mode state + the local clock.
- **Handling** (`updatePlayer`): `dancing` lifts the sand penalty (with the
  `charging`/`flying` exemptions) and skips both damage top-speed stoppers.
  Abilities, AI traffic and the fuel errand are untouched. (The ×2.5 turn
  authority multiplier was removed 2026-12-18 — §53, user ask.)
- **Probe**: `tests/dance-probe.spec.js` (dedicated server :8237, one tab) —
  solo menu start, banner, music flag, strobe + lamp, seeded sand runs
  (cap 350 vs 192.5, terminal climb; the 2.5x turn carve assertion flipped to
  a steering-parity window by §53), DANCE-again stop, menu restart,
  STOP-entry stop.

---

## 15. Map creator — any map, from a link `[x]`

"Click a link to create a new map and that map goes into the map list."
All three phases shipped: courses are listed in `assets/courses/courses.json`,
the server runs one room per course, the join form carries a map list, the
canvas editor publishes through strictly-validated `/api/publish` (the
validation & safety rules landed with Phase 2 — see the overlap note below).

### Phase 1 — multi-course foundation ("works on any map") `[x]`

- **Course registry**: `assets/courses/` directory + `courses.json` manifest —
  `{ id, name, author, file, preview }` per map. Dust Valley moves to
  `courses/dust-valley.ldtk`; the manifest keeps boot order stable.
- **Server**: refactor the `Game` singleton into per-course **rooms** — a room
  is created lazily per course id and owns its own parsed geometry (the
  module-global refactor `_course_ldtk()` feeds today). `join` carries a
  `course` id; unknown id → refuse. Per-room `MAX_PLAYERS`.
- **Client**: the join form grows a **map list** (names + preview swatches
  from the manifest); the chosen id rides in `join`, and the server hands the
  course file (or id) back in `welcome` so every client parses the same map.
- Parity: `tools/check-parity.mjs` learns a `--course <id>` argument so any
  map can be validated client-vs-server, not just the built-in one.

### As-built notes (Phase 1, verified, shipped)

- **Course registry**: `assets/courses/courses.json` —
  `{ courses: [{ id, name, author, file, preview, max? }] }`; `max` optional
  (defaults to `MAX_PLAYERS`); `preview` is a hex string (swatch background
  colour) or a `data:` URI (background-image). Dust Valley moved to
  `courses/dust-valley.ldtk` (git rename, contents unchanged —
  `tools/make-course-ldtk.mjs` regenerates byte-identical).
- **Server rooms**: a `Course` owns everything per-course — manifest fields,
  per-field geometry parse (missing/corrupt fields fall back to the built-in
  constants; an invalid roadgraph rejects the whole file), the derived
  graph / waypoints / service geometry, and the grid derived from gate 0 +
  the nearest ring band (reproduces Dust Valley's hardcoded grid exactly;
  falls back to `_GRID_DEFAULT` when gate 0 isn't on a band). Player spawns
  stay the built-in `_SPAWNS_DEFAULT` for every course (course files carry no
  player-spawn data yet). `Game(course)` is one room with its own roster and
  `max_players`; `ROOMS` is a lazy dict keyed by course id (`get_room`); one
  `rooms_tick_loop` ticks every room, with per-room throttled error logging
  so a bad room can never kill the driver.
- **Join protocol**: `join` carries `course`; missing / non-string / unknown
  → `{"t":"error","message":"unknown course"}` + close 4000. `welcome` echoes
  `course` + the room's own `max`; `full` is generalised (course name + max).
  Capacity is per-room (`len(players) >= room.max_players`).
- **Client**: `bootGame()` fetches the manifest, picks the saved (`dv_course`
  localStorage) or first entry, fetches and applies the course file — any
  failure falls back to the built-in `js/world.js` constants. `js/net.js`
  carries `course` in `join`, records the welcome echo, and renders the map
  list (names + preview swatches; saved choice highlighted; switching writes
  the seat-name cookies first, then reloads — the facade exposes
  `setCourse(id)` since the getter-only `course` property can't be assigned).
  Missing/corrupt manifest → built-in Dust Valley fallback; net.js falls back
  to single-course mode.
- **Tools**: `check-parity.mjs --course <id>` (defaults to the first entry),
  `dump-course-state.py --course <id>`, `sim-ai.py` drives the first registered
  course. Parity: 7/7 checks on dust-valley.
- **Probe** (`tests/rooms.spec.js`, dedicated :8237 for the capacity test):
  welcome echoes the course; unknown / missing course refused with 4000; two
  sockets on one course see each other in snapshots; a room refuses joins
  past its own max (10); the join form renders the map list. Raw-WS joins in
  the suite must carry `course` (fuel-probe updated).
- **checkpoint-pointer hardening** (two timing races found running the suite):
  1. the ±1 px arrow-float check raced the post-staging creep — the staging
     magnet-glide docks the car positionally but approach velocity carries it
     a few px after GO — so the probe now waits until the car holds still
     ~250 ms before reading;
  2. the "no false gate pass at 105 px" placement (3055, 400) is wall-clamped
     by the server to x = 3036, only 86 px from the gate — inside GATE_R — so
     it only passed while the 1.2 s `GATE_MIN_GAP` since GO blocked gate
     checks. Moved to (2950, 295): 105 px due north of the corner gate, 55 px
     clear of the ring band's north edge (no wall clamp, no AI shove).

### Phase 2 — the creator `[x]`

- **"Create a new map"** link next to the map list opens a **grid editor**
  (in-page canvas, no external tooling):
  - world size / wall, road bands painted band-by-band with the data-driven
    `surface` field (`asphalt` / `pavement` / dirt… — the `ROAD_SURFACES`
    registry in `js/world.js`), centre-line dashes;
  - gates, interact points (gas / mech / food), traffic spawns, fountain;
  - road-graph nodes + edges (the AI routing backbone) with loop validation
    as you draw.
- **Save**: export the `.ldtk` JSON locally, and **"publish"** — POST to the
  server, which validates it (Phase 3 rules), writes it into `assets/courses/`
  and appends to `courses.json`. The new map appears in the map list
  immediately; the creator can also **load any existing map** to edit or fork
  it ("works on any map").

### As-built notes (Phase 2, verified, shipped)

- **Serializer**: `js/ldtk-export.js` is the single source of truth for the
  `.ldtk` layout — `LdtkExport.buildProject(doc)` turns a course document
  (the shape `DustLdk.parse()` produces) into a full project JSON with the
  deterministic uid/iid counter scheme the original hand-rolled generator
  used. `tools/make-course-ldtk.mjs` was refactored onto it (it now only
  builds the document from the `js/world.js` constants) and regenerates
  dust-valley **byte-identical** — the editor's output and the migration
  tool's can never drift apart.
- **Editor** (`editor.html` + `js/editor.js`): a standalone page (decision:
  NOT an in-page overlay — cleaner separation from the Phaser game), served
  at `/editor.html` and linked from the join form ("+ create a new map").
  Canvas editor over the course document: pan (middle/space-drag), zoom to
  cursor, 10 px snap toggle, labels toggle. Tools: select/move, band
  (rubber-band paint, ring or driveway/fountain, surface from the
  `ROAD_SURFACES` registry, pad flag), gate, node, edge (directed, from→to
  with a loop-edge flag), spawn, service (gas/mech/burger), fountain,
  delete. Load any registered map (`?course=<id>` deep link; editing forks
  it — publish under a new id). Property panel per entity kind, node
  renames follow through every edge, spawn `wp` auto-repairs to the nearest
  loop node on save (the same fallback `applyCourse` applies). Buildings /
  props / parked cars have no dedicated tool but load, render, move and
  round-trip (decoration only).
- **Live validation**: the side panel runs the same checks the client and
  server enforce, as you draw — `RoadGraph.validate()` (loop rule) plus
  world-size limits, the four ring bands, ≥1 gate, finish-gate + duplicate
  index warnings, off-road gates/nodes/spawns, out-of-bounds entities.
  Errors disable Publish; warnings don't.
- **Publish** (`POST /api/publish`): body `{id, name, author, max?, preview,
  ldtk}`. Validation mirrors `applyCourse`'s requirements and is deliberately
  STRICTER than `_course_ldtk` (which falls back field by field): id must be
  1-32 chars of `[a-z0-9-]` and is **immutable** (existing ids refused, so
  in-progress rooms never see geometry change underneath them); world
  800-8000 px; wall field 40-400 px; all four ring bands; ≥1 gate; a
  roadgraph is REQUIRED (an empty one would silently route AI over the
  built-in Dust Valley graph) and must pass `_graph_validate`; service nodes
  need a goal; spawn `wp` in range; body capped at 8 MB. The `.ldtk` is
  written via temp file + atomic rename, parsed back through `Course` before
  the manifest is touched (a published course must actually load its own
  file — no silent fallback), and registered in memory (`COURSES` /
  `COURSE_BY_ID`) so the new map is joinable immediately. The manifest is
  appended, so the join form lists it on the next reload.
- **Tests** (`tests/editor.spec.js`, dedicated :8238, manifest restored
  afterwards): template validates clean; join-form link; publish round-trip
  (file + manifest entry + immediate raw-socket join echoing the course);
  refusals (duplicate id, malformed ids, missing ring band, invalid graph);
  dust-valley loads, validates and round-trips through the serializer.
- **Phase 3 overlap**: server-side validation, the size cap and per-id
  immutability shipped here. "Spawns off-road" stays a WARNING, not a
  rejection — the client tolerates off-road spawns (they just route back to
  the loop), and rejecting what the client accepts would be a stricter rule
  than the game itself needs. Publish rights are open (no auth) for now;
  admin-gating belongs to §16.

### Phase 3 — validation & safety (shipped with Phase 2)

- Server refuses invalid publishes: missing ring bands, disconnected road
  graph, spawns off-road, world size outside limits — the same checks
  `check-parity.mjs` runs, ported server-side.
- Rate-limit / size-cap uploads; published maps are immutable per id (edits
  publish a new version) so in-progress rooms never see geometry change
  underneath them.

### Open questions

- Publish rights: open to everyone, or admin-gated (§16)?
- Can a room's map be changed while players are inside (probably not — start
  a new room instead)?
- Where do uploads live: server filesystem (simple) or a database (durable)?

## 16. Server admin tools — password-gated `[x]`

A small admin surface over the live server, gated by a password. Generalises
the existing `--dev`-only `aidev` hook (`handle_aidev` in `server.py`) into a
proper, authenticated command set.

### Locked decisions

- **Auth**: one global `ADMIN_PASSWORD` env var (never in the repo / client
  bundle; unset or whitespace-only means the whole surface is inert and every
  attempt answers "admin disabled"). `{t:'admin_login', password}` →
  `{t:'admin_ack', action:'login'}`; the connection is marked admin. Wrong
  passwords count strikes (`ADMIN_MAX_STRIKES = 5`), each answered with
  `{t:'admin_error'}`; at the cap the socket closes with code 4001. Every
  admin action is console-logged server-side (who → whom, what).
- **Per-connection admin, no tokens**: reconnecting means re-entering the
  password. A dropped socket kills the admin mark.
- **Failures answer `{t:'admin_error'}`**, never `t:'error'` — the client's
  `error` case pops the join overlay.
- **Client rosters are authoritative** for fuel / damage / boost, so every
  state change is applied server-side (the dock's gauge mirror) AND relayed to
  the target as `{t:'admin_apply', …}` (or `{t:'force_drive'}` for driver
  mode), which `main.js` applies to the roster / player container. The target
  also gets a subtle `{t:'admin_note'}` toast — a small fading line in the
  HUD corner, not the ability popup.
- **Kick**: `{t:'kicked', reason}` then close code 4002; the client parks on
  the join screen (`_kicked` suppresses the auto-reconnect).
- **Teleport landmarks**: `gas` / `mech` = the service bays, `fountain` = the
  centre, `grid` = the first staging-grid slot; coords clamp to the world.
- **Autopilot takes an explicit mode** (`manual` / `assist` / `kid`), relayed
  to the target's client (`DustHandling.setMode`) — the driver mode is
  client-side, the server only relays.
- **Click-to-teleport**: the dock's "PICK SPOT ON MAP" button arms a
  one-shot capture-phase pointerdown listener on the game canvas; the next
  click is converted through seat 0's camera (`worldView` + viewport, FIT
  canvas scaling) to a world point and teleported — the game's own input
  never sees that click.

### As built

- `server.py`: `ADMIN_PASSWORD` / `ADMIN_MAX_STRIKES`, Player `admin` /
  `admin_strikes` / `fuel` / `boost` mirrors (client-relayed via `handle_state`'s
  `fu` / `bs` / `dmg`), `public()` carries `fu` / `bs` for the dock gauges,
  `handle_admin_login` (constant-time compare, strikes, close), `_admin_landmark`,
  `handle_admin` (`set` / `teleport` / `repair` / `refuel` / `autopilot` /
  `kick` with apply-relay + note + ack + console log).
- `js/net.js`: `sendRaw`, `admin-message` forwarding for the five admin
  channel types, `kicked` handling (overlay + no reconnect), `car` getter.
- `js/main.js`: `onAdminMessage` applies `admin_apply` (roster fuel/damage/
  boost clamped, container x/y, zeroed velocity) and `force_drive`
  (`DustHandling.setMode` + bind-panel refresh).
- `index.html` + `js/admin.js`: the marshal dock — lock dialog (Ctrl+Shift+M
  or `?admin=1`, which opens the lock only after the join handshake lands),
  right-side collapsible panel with live player rows (snapshot-driven gauges
  + per-row refuel / repair / kick), target detail (coords, landmark,
  PICK SPOT ON MAP, fuel/damage/boost apply, driver mode, TP→ME), six-line
  action log, and the target-side toast.
- `tests/admin-probe.spec.js`: dedicated :8240 (password set) + :8241
  (password blank) servers; inert-surface refusals, strike-out at 5 → close
  4001, UI unlock + kick, and every command verified on the target's client
  (roster / container / DustHandling.mode) plus ack echoes, validation errors
  and the pick-spot click teleport.

---

## 17. Fountain & shop selection rework — number-key activation `[x]`

Two coupled changes, requested together:

1. **Fountain selection becomes number-key direct** — like the mechanic shop,
   where pressing 1-6 swaps cars instantly with no confirm. No more moving a
   selection cursor and pressing E to lock it in: at the plaza, the number
   key *is* the selection and the activation.
2. **Both service displays get the same visual upgrade** — the fountain's
   readout moves onto the shop's HUD prompt footing (one crisp strip instead
   of the big DOM panel), and the strip itself gets higher-quality, smaller
   text on a proper background. The shop keeps its instant 1-6 swap behaviour
   and inherits the new styling.

### Current state (as of writing)

- **Fountain** (`updateFountainMenu`, js/main.js): DOM panel `#fountainMenu`
  (markup in index.html + sandbox.html, styles inline in index.html).
  Arrow keys / 1-5 move `local.fmSel`; E (`interact`/`interactAlt`/AI
  `aiCmd.interact`) confirms the selected item. A per-item hint line
  (`PRESS E — RACE`, `NEED 2+ DRIVERS`, …) renders inside the panel; the
  panel also drives `relabelTouchCars` and the `fmCooldown` reopen guard.
- **Shop** (`handleInteractions`, js/main.js): parked car list lives on the
  showroom floor (`createParkedCars` labels); the only screen furniture is
  the bottom-centre `hud.promptText` line ("PRESS 1-6 TO SWAP CARS - E TO
  REPAIR"). Pressing 1-6 swaps immediately — no cursor, no confirm.
- **Prompt styling** (js/hud.js): `promptText` is one Phaser Text,
  `rgba(26,20,16,0.72)` background, flat 5/2 padding, HUD_FONT at
  `L.promptSize`. Serviceable but plain, and the fountain ignores it
  entirely in favour of the DOM panel.

### Design

- **Direct activation** (`updateFountainMenu` rework): while the panel is
  open, `car1..car5` presses fire the item immediately — RACE, TAG, STOP,
  RESTART, DANCE — with *exactly today's per-item gating* (stopped ≤ 45,
  `online ≥ 2` for race/tag, mode-state checks, solo-OK dance/stop rules).
  `fmSel`, arrow navigation and the E confirm all go away; blocked presses
  are drained and answer with the refusal hint + a low blip (same as today's
  blocked-press drain). `fmCooldown`, the reopen guard and the menu-open
  interact drain stay as they are.
- **Shop-style display**: the DOM panel retires for keyboard play. The
  fountain renders a **shared action strip** in the HUD — the same footing
  the shop prompt uses — listing the items with their number keys, e.g.
  `1 RACE · 2 TAG · 3 STOP · 4 RESTART · 5 DANCE`. Per-item state (ready /
  blocked-and-why) shows in a second line or by dimming disabled items.
  Implementation: a new per-seat HUD component in js/hud.js (one Text or a
  small row of Text objects per item so disabled items can dim), positioned
  with the existing prompt strip. The DOM panel markup/CSS stays **only** if
  touch keeps it (see open questions); otherwise remove from both HTML files.
- **Shared styling upgrade** ("improve both"): the strip becomes the new
  standard for *all* service prompts — shop, pump, burger, fountain:
  - smaller font than today's `promptSize`, tighter letter-spacing,
    crisper rendering (the panel's monospace UI stack, not the gauge font);
  - a real background: rounded dark plate (`rgba(26,20,16,0.92)` family),
    hairline `#c8b48a`-class border, soft drop shadow — the fountain
    panel's palette, now shared;
  - one renderer so the shop line, the fountain strip and any future service
    prompt can't drift apart.
- **Split-screen**: the strip is per-seat (each HUD renders its own), so
  both seats get their own number-key prompts with their own binds shown.
- **AI autopilot**: kid-mode AI drives services purely by holding
  `interact` (js/autopilot.js — no car keys). Direct activation needs an
  equivalent — extend `aiCmd` with an action index (e.g.
  `aiCmd.fmAction = 'race' | 'tag' | 'stop' | 'restart' | 'dance'`), and the
  autopilot's fountain stop picks the action instead of pressing interact.
  The shop's E-to-repair hold is unaffected.

### Open questions (need user input)

- ~~**Touch**~~ — **resolved 2026-12-11 (user)**: touch gets tappable panel
  items (tap = activate directly, no E step), and the six car buttons are
  replaced by a single cycle button — see §18. The keyboard number-key
  activation is unchanged.
- ~~**Item list rendering**~~ — **resolved 2026-12-11 (user)**: all five
  items always shown, blocked ones dimmed — the strip doubles as the key map.
- ~~**Arrow keys**~~ — **resolved 2026-12-11 (user)**: removed entirely;
  numbers only, no E confirm anywhere at the fountain.
- ~~**Shop scope**~~ — **resolved 2026-12-11 (user)**: shop keeps 1-6 instant
  swap + E-to-repair untouched and only inherits the new prompt styling
  (shared strip renderer + plate), as leaned.

### Build sketch

1. js/hud.js: shared action-strip renderer + restyled prompt background
   (smaller, rounded plate, border, shadow).
2. js/main.js: `updateFountainMenu` → number-key direct activation, gating
   unchanged; refusal hints; retire `fmSel`/arrow/E path; autopilot
   `fmAction` support; shop prompt switches to the shared renderer.
3. index.html / sandbox.html: drop the panel markup (or gate it behind
   touch per the open question); keep `#raceResults` as-is.
4. Tests: race/tag/dance probes select items via number keys now (their
   `selectItem` + interact helpers change); new fountain-selection probe —
   direct activation per item, blocked-press refusals, strip renders per
   seat; screenshot check of the new strip on both services.

---

## 18. Touch fixes — car-switch toggle + zoom lock `[x]`

Two touch problems reported by the user (2026-12-11), both from driving on
a phone:

### A. Car switching: one cycle button, not six numbers

The overlay carries six car buttons (`data-touch="car1..6"`, index.html),
which double as fountain-menu selectors while the panel is open
(`relabelTouchCars` swaps their labels to RACE/TAG/STOP/RST/DNC). That's
six small targets doing two jobs — too many buttons, and the relabel flip
is easy to miss mid-race.

**Design**:

- Replace the six car buttons with **one CYCLE button**: each tap advances
  to the next car in the roster (wrapping), firing the same `switchCar`
  path as the number keys (popup "NOW DRIVING …", net `setCar`, sounds).
  The button shows the car it *will* swap to (or the current one — decide
  at build time; lean showing the current car's name so the tap target
  doubles as a readout).
- `relabelTouchCars` goes away entirely: the fountain panel is tappable
  (§17) and needs no button relabeling; the shop prompt line names the
  cycle button instead of "PRESS 1-6".
- Keep the buttons draggable/editable like the rest of the overlay
  (saved layout, MOVE mode, healOverflow) — one button, same machinery.
- Keyboard/desktop unaffected (1-6 stay); the cycle button is touch-only.
- AI autopilot unaffected (it doesn't use touch).

### B. Pinch-zoom: stops being zoomable (and can't un-zoom)

Symptom: the screen sometimes zooms in and won't zoom back out. The game
canvas is `Phaser.Scale.FIT` (letterboxed, no in-game zoom controls), so
this is browser-level pinch zoom, not the camera. `index.html` already sets
`maximum-scale=1, user-scalable=no` — but **iOS Safari has ignored that
since iOS 10** (accessibility), and Android Chrome force-zooms too.
`touch-action: none` on the canvas blocks page scrolling/panning but does
**not** block the browser's pinch-zoom gesture. touch.js already reacts to
zoom *after* it happens (visual-viewport re-anchoring + healOverflow);
what's missing is prevention.

**Design** (prevention first, recovery as backstop):

- **Prevent the gesture** (index.html/sandbox.html + a touch.js init hook):
  - `preventDefault` on `gesturestart` / `gesturechange` / `gestureend`
    (WebKit-only events, fires before the zoom applies) — document-level;
  - `preventDefault` on multi-finger `touchmove` / `touchstart` outside the
    draggable-edit path (single-finger control touches keep working; the
    overlay already preventDefaults its own buttons);
  - suppress double-tap zoom (`touch-action: manipulation` on the page +
    a two-tap guard if double-tap still slips through on some builds).
- **Recover if zoom slips through** (accessibility settings, exotic
  builds): when `visualViewport.scale` drifts above ~1.05, run the existing
  re-anchor + heal pass immediately and surface the `?vvp=1` telemetry
  strip hint; there is no public API to reset iOS zoom programmatically,
  so prevention is the fix and healing only limits the damage.
- **Diagnose before coding**: a forced-touch probe phase that pinch-zooms
  (synthetic two-pointer gesture) and asserts `visualViewport.scale`
  stays 1; if the gesture can't be synthesized headlessly, verify on a
  real device via the user (same as the §11 touch audit).
- Keep the existing visual-viewport machinery untouched — it's the safety
  net for system-level zoom (Display Zoom, accessibility) that prevention
  can't stop.

### Build sketch

1. index.html / sandbox.html: swap the six car buttons for one CYCLE
   button; `touch-action` + viewport tweaks.
2. js/touch.js: cycle-button wiring (tap → next car), gesture-prevention
   hooks, heal trigger on scale drift.
3. js/main.js: retire `relabelTouchCars`; touch shop/fountain prompts name
   the cycle button; §17 tappable fountain items land here too.
4. Tests: touch-probe gets a car-cycle assertion + a zoom-lock phase
   (synthetic pinch if possible); existing touch probes keep passing.

---

## 19. Best-lap times `[x]`

Races have gates, lap counts and a finish — but no clock per lap. Add lap
timing with persisted best laps so a course (especially a second one, §0.2)
has something to chase.

### Design

- **Timing authority: the server.** Gate crossings are already server-side
  line-crossing tests (`p.gate` / `p.lap` / `p.last_gate_at`, `progress()`).
  Add `p.lap_at` (timestamp the current lap began — set at race start for
  lap 1, at each gate-0 crossing after). On a gate-0 crossing,
  `lap_ms = now - p.lap_at` is the completed lap; reset `lap_at` for the
  next one. No client timing, no sync drift.
- **Records**: the room keeps a best lap **per car key** (the car is the
  thing being raced, and reconnects change player ids — car keys don't).
  When a lap beats the room record, broadcast
  `{t:'bestlap', course, car, ms, name}` to everyone.
- **Persistence (server)**: the server is the sole source of truth. A small
  JSON file (`records.json`, next to `courses.json` in the courses dir) holds
  `{ "<course>:<carKey>": { "ms", "name" } }` and is rewritten atomically on
  every record, so best laps survive server restarts. `welcome` carries the
  room's records for the course to every joiner (including mid-race ones); a
  `bestlap` broadcast updates one entry. Nothing is cached client-side — the
  client only ever displays the server's number.
- **In-race HUD**: during a race, each seat's mode strip grows a lap line —
  `LAP 2/3 · 0:42.31 · BEST 0:39.87 (-2.44)` — current lap counting live
  (client clock started from the race-start broadcast, fine for display;
  the *record* is the server's number).
- **Race results**: results rows gain the lap times (server sends them in
  the results payload) and a `PB!` marker when a row set the record.
- **Scope**: racers only — AI traffic, tag and dance carry no laps. Tag's
  physical-hit rule and dance's on/off flag are untouched.

### Decisions (resolved with user)

- Record granularity: **per car key** — reconnect-proof, and the car is the
  thing being raced.
- Offline / free-roam laps: **no** — online races only. Timing needs
  gate-crossing arbitration; solo time trial can come later if wanted.
- Persistence: **server-side records file** (`records.json` next to
  `courses.json`), overriding the original localStorage lean. The server is
  the timing authority and the only copy that counts.

### Build sketch (as built)

1. `server.py`: `Player` gains `lap_at` / `laps` / `pb` (added to `__slots__`);
   `lap_at` set at GO and at each gate-0 crossing; `_record_lap` folds a lap
   into `BESTLAPS` and broadcasts `bestlap`; `records.json` load/save beside
   `courses.json`; `welcome` carries `bestlaps`; results rows carry `laps`
   + `pb`.
2. `js/net.js` + `js/main.js`: `bestlap` dispatch; `scene.bestLaps` adopted
   from `welcome`, updated by the broadcast; local GO clock (`goAtMs`) for
   the HUD's live lap only; results rows keep server lap times + PB flag.
3. `js/hud.js`: lap line in the mode strip (live lap + BEST + delta);
   results rows with times / `PB!`.
4. Tests: `tests/bestlap-probe.spec.js` — two tabs (+ a mid-race joiner) on
   a dedicated server with a PRIVATE courses dir; teleport-across-gate laps,
   assert the record broadcast reaches every tab, `records.json` lands on
   disk, the joiner's welcome carries the record, and results carry lap
   times + PB.

---

## 20. Corner jump ramp — the Dust Valley shortcut `[x]`

A launch pad a third of the way up the right straight (~2870, 1300), hugging
the inside (west) road edge: hit it at speed and the car flies for 1.5 s,
momentum only, with steering live to adjust the landing. Originally a dirt
mound in the hairpin corner — reworked on user feedback in §22.

### Design

- **Momentum launch, not an aimed jump.** No direction field — you fly off in
  the heading you already had, and steering stays live for the whole arc
  (adjust course to land on the bottom road). All cars can use the pad; AI
  traffic ignores it.
- **Trigger:** grounded car within 45 px of the ramp centre, speed > 40 px/s,
  per-car 7 s cooldown ready, not already airborne. Launch kick: velocity set
  to `max(speed × 1.3, 340)` px/s along the current heading.
- **Flight:** a `rampFly = 1.5 s` timer reusing Blaze's FLIGHT machinery —
  top speed × 1.3 (`FLIGHT_SPEED_BONUS`), `FLIGHT_DRAG` 0.18, terrain/damage
  immunity, phases everything but walls. `player.flying` gains a second
  source (`(abilityActive > 0 && flight) || rampFly > 0`), so the flight
  visual envelope comes free — scale 1→1.25→1, detached shadow, pale orange
  tint, whoosh (wings stay Blaze-only). Flight range ~500-680 px.
- **Gates:** A (2950, 1500) sits 200 px south of the pad — launches off it
  fly across A's line while still airborne (airborne crossings count: the
  server's gate test is geometric). B (2600, 1800) guards the bottom road
  past the hairpin. 7 gates, race clockwise.
- **Sync:** a `fly` bit in the state payload next to `ab` (pure visual relay):
  the server stores `Player.fly` and skips player↔player and player↔AI
  contact while set (mirroring the `PHASING_CARS` branches) — flyers aren't
  shoved by traffic and are untaggable/non-taggers in tag mode. Remote
  proxies run the same duration-agnostic flight arc for any car; `ab` stays
  ability-only.
- **Model:** a direction-agnostic baked launch pad (`js/textures.js`
  `drawRampPad`, 96×40 — a few inches on screen at zoom 2): the road's own
  weathered asphalt with the tile's speckle grain, concentric tread rings
  pressed into it as the "spring", and a worn lighter rim on the west end
  where the lip curls off the track. No arrow — an arrow would lie about a
  momentum launch. Rendered at prop depth 2 under cars. No minimap marker.
- **Editor:** a dedicated `ramps` layer + toggle, the ramp tool on key **J**
  (point entity, no rotation), full round-trip through the LDtk pipeline.

### Build sketch (as built)

1. `assets/courses/dust-valley.ldtk`: new gate set + `ramps` layer
   (regenerated via `tools/make-course-ldtk.mjs` / `js/ldtk-export.js`);
   parity green (`tools/check-parity.mjs` compares ramps client/server).
2. `js/world.js`: `RAMPS_*` constants (hit radius 45, min speed 40, fly 1.5 s,
   cd 7 s, kick ×1.3 min 340) + `applyCourse` wiring; `js/ldtk.js` +
   `server.py` parse the layer.
3. `js/cars.js`: `rampFly` state, trigger/kick/cooldown, unified `flying`
   flag, `JUMP!` popup + whoosh; the trigger also sets `flying`/`phase` for
   the launch frame's collision pass.
4. `js/textures.js` `drawRampPad()` bake (reworked from `drawRampMound`, §22) + `js/main.js` render at depth 2.
5. `js/net.js` `fly` bit; `server.py` `fly` relay + contact/tag exemptions;
   `js/remote.js` any-car flight arc.
6. `js/editor.js`: ramp tool + layer toggle + palette + hit/draw/prop rows.
7. Tests: `tests/ramp-jump-probe.spec.js` (dedicated :8238, two tabs) —
   launch kick + `JUMP!`/whoosh, the 1.5 s arc with live steering, the 7 s
   cooldown (blocked then re-arming), AI ignoring the pad, and the server
   crediting an airborne gate-A crossing in a real race (§22 repositioned the pad; gate B is
    out of flight range from it).

---

## 21. Balance pass — Mosey's ghost ride + car speeds `[x]`

Two user-driven tweaks after §20 shipped.

### Mosey — SILK RIDE goes ghost

On activation the remote proxy drops to a **barely-there 0.15 alpha** for
other players (was 0.45): a faint shape with the blue glow and shimmer kept,
so he's hard to track but not literally invisible (§25 later made it exactly
that). His own seat keeps the softer local 0.45 silk. All silk handling is unchanged — drift speed
retention, full turn, phasing, cannon knockback immunity — and the ability
kind stays `'silk'`, so the manifest-derived server logic (`PHASING_CARS`) is
untouched. Client-side rendering only.

### Car speeds — lift the slow tier

Bumped the slower cars' `maxSpeed`; the cars whose ability already grants
speed go up less (user rule) — Boulder then got an explicit user-set 300:

| Car | Before | After | Ability vs speed |
| --- | ------ | ----- | ---------------- |
| Boulder | 250 | 300 | CHARGE bursts to 200% (user-set number) |
| Mosey | 300 | 325 | SILK RIDE grants no speed |
| Ridge | 310 | 330 | CANNON is offence — no speed |
| Blaze | 315 | 330 | FLIGHT is traversal — up less |
| Comet / Sparkle | 350 | 350 | top tier, both already fast + speed abilities |

`maxSpeed` is client-only — the roster manifest carries no speeds and AI
traffic cruises on its own values.

### Fuel + boost regen

- **Mosey** sips less still: `fuelDrain` 0.0042 → 0.0035, and his boost
  meter recharges in **18 s** instead of the 25 s default.
- **Boulder**'s boost meter recharges in **15 s**.
- `boostRegen` is a new optional per-car ROSTER field (seconds to a full
  meter, default 25) consumed in `updatePlayer`; the meter itself stays
  client-side (the server only mirrors it for display). The manifest
  carries `fuelDrain`, so it's regenerated after the Mosey change.

---

## 22. Ramp rework — road-textured pad on the right straight `[x]`

User feedback on §20's shipped corner pad: it sat "just in the very corner"
(the inside apex of the bottom-right hairpin, ~2865, 1705) and read as a dirt
berm. The ask: a pad a third of the way up the right straight, road-textured
with the tread-ring "spring" kept, small — "a few inches long on screen" —
with just the lip sticking off the track near the inside road edge.

### What changed

- **Position:** `(2865, 1705)` → `(2870, 1300)`, a third of the way up the
  right road (hairpin ~y 1800, road top y 350), hugging the inside (west)
  edge at x 2900. The 45 px hitbox still reaches the road edge, so
  inside-line drivers clip it; centre-line cars don't (unchanged behaviour).
  The outside strip was rejected: only ~50 px of sand before the canyon wall
  at x 3050.
- **Look:** dirt mound → road-textured asphalt pad (`drawRampPad`, 96×40
  canvas ≈ 192×80 screen px at zoom 2): the road tile's weathered tarmac
  (#57575c + its speckle palettes), the mound's concentric tread rings kept
  as the spring detail (dark rut + light highlight), and a worn lighter rim
  on the west end where the lip curls off the track into the sand. East-west
  strip: east tip ~18 px onto the road, west lip ~78 px off it.
  Direction-agnostic, no arrow — unchanged from §20.
- **Gates:** the pad no longer sits between gates A and B. Gate A (2950,
  1500) is ~215 px SSW of it — launches fly across its line airborne (flight
  reach ~446 px at kick 340; gate B at ~568 px is out of range). The
  ramp-jump probe's race phase now credits gate A instead of gate B.
- **Editor marker:** asphalt-tinted to match the pad (was dirt-brown).

### Verification

- Parity green after the `tools/make-course-ldtk.mjs` regen; `ramp-jump-probe`
  green on :8238 (all five phases).
- Suite hardened for 4-worker contention while here: ramp-jump timer bands
  (rf > 1.3 / cd > 6.8 — the reads land frames late under load), garage-slide
  `endSpeed > 50` (was 60; a wall-clock 600 ms read flaked at 58.67), and
  collision-probe's rear-end contact detection falls back to crash-rate
  evidence (a `crash()` within 44 px of the target proves contact when the
  rAF sampler skips the ~8 px approach band under frame starvation).
  Three consecutive full-suite runs green at workers=4 (~2.2 min).

---

## 23. Two seats on one phone — 2P touch controls `[x]`

§3's touch overlay was single-seat: one stick, one F/BOOST pair, one CYCLE
row, all hardcoded to seat 0 — while the engine has run seat-aware virtual
input since §2. On a phone playing 2P, only the left-half driver had
controls. The fix: seat 2 gets its own cluster, and seat 0's defaults move to
make room for it.

### What changed

- **Second cluster (`index.html` / `sandbox.html`, `js/touch.js`):**
  duplicated markup tagged `data-seat="0"/"1"` — `#tcTop2` (CYCLE / E /
  HAND), `#tcStick2` + knob, `#tcRight2` (F / BOOST); seat 1's row carries no
  MOVE / II (seat 0's), so its cluster is six controls. `refresh()` toggles
  `#touchUI.two` from `scene.locals.length` (the saved `DustLocal.count()`
  covers the pre-boot window): without `.two` seat 2's elements stay
  `display:none`, so 1P renders exactly as before (8 visible boxes).
- **Seat 0 makes room:** in `.two` its F/BOOST stack moves from the
  bottom-right corner to above the bottom-left stick — in 2P landscape the
  compact HUD's gauge/bars own each half's bottom band, and two side-by-side
  corner clusters can't fit a phone-width screen either. Seat 2's stack
  mirrors above its bottom-right stick; the `max-height:400px` shrink mirrors
  both.
- **Seat 2's top row:** top-right in landscape; in portrait the two rows
  can't share the top edge (≈ 218 + ≈ 200 px of buttons > 375–393 px), so it
  stacks under seat 0's row instead. P2's HUD seat tag yields in touch-2P
  (`js/hud.js`): landscape would render it underneath `#tcTop2`.
- **Seat routing (`js/touch.js`):** `seatOf(el)` walks `closest('[data-seat]')`
  and hands the seat to every `DustKeys.setVirtual` / `setVirtualAxis` call,
  so two thumbs on one phone drive two independent cars. Layout storage
  becomes nested `{0:{…},1:{…}}` with the legacy flat format migrating
  wholesale onto seat 0; `sticks` becomes a per-seat map; `cycleTap(seat)` /
  `hint(msg, seat)` take the seat; `syncCycleLabel()` loops every CYCLE
  button. No engine changes — `DustKeys` virtual input was already seat-aware.
- **Latent bug fixed along the way:** a top-level `const DustTouch` never
  lands on `window`, so main.js's keyboard-swap label sync (§18) — which
  guards on `window.DustTouch` — never fired. Now exported explicitly.
- **Zoom prevention unchanged:** pointer events fire before touch events and
  aren't cancelled by the multi-touch guard, so simultaneous two-thumb 2P
  play works.

### Verification

- touch-probe grows a §23 phase: two 2P cells (iPhone SE portrait, narrow
  landscape) assert 14 visible boxes — six of them seat 2's — all on-screen,
  the sticks mirrored across the centre line; seat 2's CYCLE advances seat
  2's car through the shop gate while seat 1's car and readout stay put (and
  vice versa); seat 2's stick feeds seat 2's axes only. `measure()` switched
  to `checkVisibility()`: `getComputedStyle().display` on a child of a
  `display:none` container reports the child's own value, which leaked five
  hidden seat-2 buttons into the 1P count.
- Suite 79/79 green at workers=4 (~2.2 min).

---

## 24. Player 1 to the right — the arrow-key side of the screen `[x]`

The seat-0 player drives with the arrow keys, which sit on the right of the
keyboard — but §23's touch overlay and §2's split cameras put seat 0 on the
left half. The bindings were already right for the rationale; only the screen
layout mirrored the wrong way. §24 flips both halves: seat 0 (P1, arrows)
owns the right, seat 1 (P2, WASD) the left.

### What changed

- **Cameras (`js/main.js`):** `layoutSplit()` swaps the viewport halves —
  seat 0's `cameras.main` moves to `(half, 0, half, H)`, `cam2` to `(0, 0,
  half, H)`. Nothing else needed it: HUDs and overlays are scrollFactor-0
  viewport-relative and each camera's ignore list picks ownership, so they
  follow their seat's half automatically. World-space race FX (gate pulse,
  checkpoint pointer) and the pause overlays ride the same viewports.
- **Touch clusters (`index.html` / `sandbox.html`):** in `.two` seat 0's
  stick moves to the bottom-right with its F/BOOST stack above it and its top
  row to the top-right (landscape); seat 1's cluster mirrors to the left. The
  portrait stack keeps its vertical order but right-aligns both rows under
  seat 0's; the `max-height:400px` shrink block mirrors both sticks too.
- **Seat tag (`js/hud.js`):** the touch-2P yield rule flips from seat 1 to
  seat 0 — after the swap seat 0's tag lands in the screen's top-right corner,
  under `#tcTop`, while seat 1's lands on the centre line clear of every
  cluster (mirrors §23's reasoning one seat over).
- **Keys untouched:** `js/keys.js` keeps seat 0 = arrows, seat 1 = WASD —
  the rationale *is* the keyboard layout; only the screen positions move.
- **Saved touch layouts untouched:** `dustValleyTouchLayout` stores user-
  dragged absolute positions; anyone who wants the new defaults hits RESET.

### Verification

- touch-probe §23 cells re-aimed: seat 0's stick and F/BOOST pair now assert
  right of the centre line, seat 1's left.
- Landscape + portrait 2P screenshots confirm the mirror end-to-end: camera
  halves, clusters, top rows and seat-tag yield all flipped.
- Suite 79/79 green at workers=4 (~2.2 min).

---

## 25. Mosey goes full ghost — invisible to other players `[x]`

User request on top of §21's ghost pass: SILK RIDE should make Mosey
**100 % transparent to everyone else** — not a faint 0.15 shape that can
still be made out — while **his own seat keeps the 0.45 self-view** so he
can still see his car while phasing.

### What changed

- **`js/remote.js` (applyPlayer):** the remote proxy's container drops to
  **alpha 0** while the `ab` flag is up on a `car_mosey` — sprite and shadow
  vanish together — and the floating **name tag hides** with it (the tag is
  a sibling of the container, so the alpha alone would leave a name hanging
  over empty sand). The blue glow tint and the shimmer fire sound stay: the
  tint sits under the zero alpha, and the sound still announces him.
- **`js/remote.js` (danceLights):** the 5-ray disco rig no longer floats
  above a silk-riding Mosey during the fountain party — the same
  invisibility rule as the tag.
- **`js/cars.js`:** behaviour untouched — the local seat still renders the
  softer 0.45 silk (`player.container.setAlpha(silk ? 0.45 : 1)`); the
  roster comment now says "fully invisible" instead of "near-ghost".
- **Deliberately unchanged:** the minimap dot (a radar read-out, not the
  car's appearance), skid marks / dust / damage smoke (environmental cues
  the car already left at 0.15), and every gameplay effect of the ability —
  phasing, drift retention and cannon immunity live in the physics/server
  layers and never touched rendering.

### Verification

- Two-tab check: rival on Mosey fires SILK RIDE → the host's proxy reads
  container alpha 0 with the tag hidden; the rival's own seat renders 0.45.
- `node --check` on both touched files; suite green at workers=4.

---

## 26. Sparkle's GUST throws — blow-away on first cloud contact `[x]`

User request: touching the GUST cloud area should **throw players away** —
not the gentle sustained shove §7 shipped.

### What changed

- **`js/cars.js` (updateGustWind):** the first cloud touch inside a window
  now lands a one-shot **GUST_BLOW 900 px/s** impulse on top of the sustained
  wind, on the same decaying gkx/gky field the cannon knock uses — a
  stationary car launches at ~860 px/s and slides **~280 px** down the lane
  (8× the cannon's 34 px knock), clearing the 175 px corridor reach in ~0.2 s
  before the tail decays. A per-player **gustBlown** flag re-arms when the car
  leaves the line or no Sparkle window is up anywhere (the early-return sweep),
  so a re-entering car — or the next window — throws again. The loop is now
  per-victim across all sources, so two overlapping windows can't double-reset
  the flag.
- **GUST_KMAX 330 → 1100:** the old wind cap would have eaten the blow on the
  very next frame. The sustained equilibrium (ACC/3.5 ≈ 257) is unchanged; the
  cap now only ever binds on dt spikes / pile-ups.
- **`server.py` mirror:** AI_GUST_BLOW 900 + AI_GUST_KMAX 1100, the same
  first-contact blow and re-arm (`gustBlown` on the AI dict, cleared when the
  car is out of every line or no window is up), added at spawn.
- **Unchanged:** every immunity (nitro i-frames / mid-CHARGE / mid-SILK /
  mid-FLIGHT / ramp flight), the shooter self-skip, the corridor math, the
  +35 %/+50 % surge, and the no-damage rule.

### Verification

- `tests/gust-probe.spec.js` re-aimed: the victim's gk spikes past 700 on the
  first touch (the sustained wind alone plateaus near 184), the slide holds
  past 200 px (~280 measured), the blown flag fires and clears after the
  window; the synthetic phase adds the corridor-exit re-arm, the window-close
  sweep and a re-entry re-throw, with the control blow measured at ~999 over
  eight frames.
- Throwaway two-tab trace: the flag fires ~160 ms after the window opens, gk
  jumps 0 → 859 in one frame, and the car clears the reach in ~0.2 s before
  the tail decays; a synthetic unit sweep (blow magnitude, no double blow,
  re-arm ×3) passes end to end.
- `node --check` + `py_compile`; suite green at workers=4.

### Addendum — the stale-build handshake (the real fix for "the gust didn't throw")

The §26 blow was reported "not throwing players" in live play while every
fresh-browser probe passed: the symptom was a **stale cached tab**, not a code
bug. `Cache-Control: no-cache` only governs the *next* page load — a tab left
open across a redeploy keeps running its old JS forever, so a player can drive
minutes against brand-new server code with stale client mechanics. All three
blow paths were re-verified in a fresh browser (gk spike ~964, ~140 px slide on
a moving victim; ~65 px/100 ms AI step, ~320 px slide on server traffic), so no
blow fix shipped. What ships is the handshake that makes stale tabs impossible:

- **`server.py`:** `BUILD_ID` — a 10-hex SHA1 over the served code (`js/*.js`,
  `index.html`, `server.py` mtimes+sizes), computed once at startup. It is
  stamped into the page's `<head>` as `window.DV_BUILD` (the same replace
  trick as `DUSTVALLEY_FORCE_CANVAS`) and exposed at `GET /api/build`
  (no-cache).
- **`js/buildcheck.js`** (new, index page only — the editor opts out): polls
  `/api/build` every 30 s; on drift it shows a small DOM toast and
  `location.reload()`s after ~1.2 s. Pages served without the stamp (file://)
  skip silently. Verified end-to-end: stamp matches, a forced drift shows the
  toast and self-reloads onto the fresh build with a clean follow-up fetch.

---

## 27. Corner-jump ramp, diagonal — SW strip into the sand `[x]`

User ask after §22: re-aim the pad along the corner arrow — a **diagonal**
strip running from the right straight's west edge **down-left (SW) into the
sand** — at the **road's own width (100 px)**, wearing the same asphalt
texture, tread-ring spring kept. Look/hitbox only: the launch stays
momentum-only (§20/§22) and is never re-aimed.

### What changed

- **Geometry:** centre `(2870, 1300)` → `(2858, 1342)`, `angle` = PI*0.75
  (135°, screen SW). The baked strip's high (NE) end lands on the road's west
  edge (x 2900); the worn lip at the low (SW) end curls off into the sand. The
  footprint trigger reaches the road edge, so inside-line drivers still clip it.
- **The ramp entity gains an `angle` field** (Float, radians): `ENT.Ramp` in
  `js/ldtk-export.js` carries it, `js/ldtk.js` parses it, `world.js`'s RAMPS +
  `applyCourse` thread it through, `tools/make-course-ldtk.mjs` writes it, and
  `dust-valley.ldtk` is regenerated. Missing field = 0 (E-W), so old files
  keep working.
- **Hitbox: circle → rotated box.** `RAMPS_HIT_R` (a 45 px circle) is replaced
  by a half-extent OBB — `RAMPS_HALF_L` 60 × `RAMPS_HALF_W` 50 plus a
  `RAMPS_TRIGGER_PAD` 10 grace — in `cars.js`: the car offset is projected onto
  the strip's axis (along) and across it and compared to the half-extents, so
  the trigger follows the new footprint instead of a circle.
- **Look:** `drawRampPad` is rebaked as an axis-aligned 132×112 canvas (120×100
  pad body; 100 px across the axis = the road's width) with a slope darker
  toward the lip. The renderer (`main.js`) applies the rotation + the
  1/TEX_SCALE scale, so the texture stays axis-aligned and only the image
  turns. Asphalt speckle, tread rings and the worn lip rim all kept.
- **Editor:** the ramp marker and its selection ring tilt with `angle`; the
  place tool writes `angle: 0`.

### Verification

- Parity green (the angle field is client-side only; server ramps stay
  x/y provenance). `ramp-jump-probe` green on :8238 — it re-seeds on
  `RAMPS[0]` and re-aims at gate A, so it adapts to the moved/rotated pad and
  still credits the airborne crossing.
- Screenshot confirm: a diagonal SW strip at road width in asphalt with the
  tread rings, lip low/SW into the sand, high end on the road edge; no page
  errors.
- Gust + full suite unaffected (no physics-path change); the two wall-clock
  flakes seen at workers=4 (cannon row-sync, dance sand terminal) reproduce on
  clean main under the same box load — pre-existing, not this change.

### Addendum — hidden geometry: the tucked-under stub stops launching (ping-77c705)

The line above said the trigger "reaches the road edge" — it actually reached
past it: the OBB footprint (grace included) stretched ~50 px beyond the band's
west edge onto the asphalt, where §34's stub + pad body are TUCKED UNDER the
band. A car racing the right straight above the hidden stretch clipped the
invisible pad and launched — the "phantom jump". User's rule: **hidden road
can't affect the road above it** — a ramp under the road is invisible and
must have no effect on the road above it.

The trigger is now clipped at the pad's mouth: per band overlapping the pad's
body OBB, when the pad centre sits strictly outside the band on an axis, the
band edge facing the centre + `RAMPS_TRIGGER_PAD` becomes a half-space clip
`[axis, limit, side]` (`world.js` `deriveRampClips` → `RAMPS_CLIPS`;
`tools/sim.py` `ramp_clips` mirrors it field-for-field — the parity gate
diffs both derivations and the trajectory replay's outputs). For the live
pad: the 'right' band clips at x > 2910 (mouth edge 2900 + 10 px grace ≈ a
car half-width), so inside-line drivers (x ≤ 2910) still catch and fly the
corner while centre-line drivers no longer launch. `ramp-jump-probe` phase 0
pins the silence — three negative seeds drive through the whole phantom
stretch before any launch happens.

---

## 28. Road paving — sizes, direction, one line engine `[x]`

Map-editor upgrade (plan: `road-paving.md`): pavement goes down as standard
**band sizes** instead of free-width drag painting, each band carries a static
**`dir`** marking axis, and every white/yellow line — ring corners, gate
snapping, the server mirror — is rebuilt on **one generic edge-detection
engine** so client and server can't drift.

### What changed

- **Standard sizes:** `ROAD_SIZES` in `js/world.js` — **main 100 px /
  service 70 px** (the existing data, no migration). `roadSizeOf`/`toBand`
  derive widths; bands keep their rect view, sizes are metadata.
- **`dir` attribute (`auto`/`h`/`v`):** the road axis for markings — dash
  axis and end-vs-side classification. Explicit `dir` wins over the longer
  dimension; a square `auto` band has no axis and gets no centre dashes.
  Edge lines stay geometry-driven, never `dir`-driven.
- **`js/roadlines.js` (new):** `RoadLines.compute(bands, {dash, plaza})`
  runs edge detection over all bands and returns `{outer, rim, mouths,
  spandrels, cuts, sides, dashes}`; exports `INSET` 1.5, `OUTER_R` 90,
  `INNER_R` 50, `DASH_LEN`/`DASH_GAP` 26. Ring corners are clamped fillets
  from the same geometry; gate snapping and the server.py mirror consume the
  same output. `tools/roadlines-golden.mjs` diffs the engine against
  captured pre-upgrade output segment-for-segment.
- **Rendering:** `js/main.js` swapped onto the engine — dust-valley line
  output is pixel-identical (proven, not eyeballed).
- **Gate snapping:** keeps the closest-point-on-guide-lines algorithm with
  engine-sourced geometry (the plan's perpendicular-chord sketch would stand
  corner-gate posts on the road and shift straight legs off the white lines);
  the parity gate stays green either way.
- **Editor:** palette gains `size` + `dir` dropdowns (shown only for the
  band tool); the band tool **drags with the cross axis locked to the chosen
  size**, centred on the cursor line, and a **bare click places one
  size×size tile** grid-snapped (10 px); resize handles offer only the
  length axis of a sized band (`sizeLockFor`, dir-driven); live engine-line
  preview while painting.
- **Persistence:** `size` + `dir` fieldDefs **appended at the end** of
  `RoadBand` (uids 1030/1031, existing uids untouched); the exporter
  **omits default-valued fields** (`size` main/missing, `dir` auto) and the
  parsers read them optionally — old files keep working. Regenerating
  dust-valley changes `defs.entities` only; all 92 instance rows are
  byte-identical and regen is idempotent.
- **AI lanes (server-only):** the flat `AI_LANE_RANGE=60` becomes per-band —
  `_lane_off(half) = min(26, half − 11 − 4)` and `_lane_range(half) =
  half + 10` (`AI_LANE_MARGIN` 4 / `AI_LANE_RANGE_PAD` 10). Main road keeps
  26/60, service gets 20/45, and a tight half=12 band collapses lanes to the
  centre instead of driving off the pavement. `js/cars.js` untouched —
  lanes are server-authoritative.
- **Ring names stay required** (`top/bottom/left/right`): AI steering and
  the gate-0 anchor depend on them; generic bands are additive.
- **Parity tooling:** `tools/check-parity.mjs` loads `roadlines.js` into the
  client VM (gate-snap now derives its guides from it) and its band check
  compares the 8-tuple `(x, y, w, h, size, dir)` between client and server,
  so the two parsers can't drift on the new fields. A mixed-size parity
  fixture must carry every layer (`spawns`/`services`/`ramps`) or it trips
  the `sources` fallback check — fixture noise, not a product issue.

### Verification

- `tools/roadlines-golden.mjs` green (engine == captured output, segment
  for segment).
- `tools/check-parity.mjs` 9/9 green on dust-valley **and** on a temp
  mixed-size course (services + ramps + spawns layers; gate lines derived
  from service-width bands).
- `tools/sim-ai.py` patrol/damaged/convoy all exit 0 after the lane change.
- `tests/editor-edit.spec.js` 27/27 (size-locked drag commit, click tiles,
  dir-driven resize lock, size/dir round-trip through export → re-import
  with defaults omitted); full suite **119/119**.
- dust-valley `.ldtk` regen: defs-only diff, instance data byte-identical,
  regen idempotent; full save → export → import round-trip probe green on
  both client and server sides.

---

## 29. Gamepads — press-to-claim seats, arcade mapping, remappable `[x]`

Drive with a controller. `js/gamepad.js` polls `navigator.getGamepads()` on
rAF and feeds the **same `DustKeys` virtual path the touch overlay uses** —
cars, HUD and net never learn the difference between keys, thumbs and a pad.
Polling (not `gamepadconnected`) because Firefox only reports button state
after a user gesture, and a sparse pad array needs re-reading every frame.

### What changed

- **Press-to-claim seats:** plugged pads wait; the first button press (or
  stick push) claims the next free seat (P1/P2, mid-game capable — the
  allocator respects the local seat count like the touch overlay), with a
  toast naming the pairing. Disconnect releases only that pad's holds.
- **Arcade defaults** (standard mapping): A accelerate, B brake/reverse,
  left stick X steers (analog, deadzone — structural, not remappable), X
  boost, Y ability, LB interact, RS handbrake, D-pad ←/→ binary steer
  fallback, RB cycle car, Select mute, Start pause.
- **Remappable** (§29 panel work): `js/keys.js` gains a per-seat pad bind
  table (`dustValleyGamepadBinds`, `{ "0": {action: {button}} }`, one
  button per action mirroring the keyboard `{code}` model). Every CONTROLS
  row grows a green pad cell, plus a GAMEPAD group for the pad-only
  one-shots (cycle/pause). Capture: click a pad cell → the poll loop takes
  the next button press (no claim, no feed while listening); Escape cancels;
  a conflicting bind swaps with the new button's previous action (same rule
  as the keyboard column); RESET DEFAULTS covers the pad table. Stick axes
  stay structural; car1-6/interactAlt start unbound but are bindable — they
  ride the press queue, so pad-bound car buttons work with shop gating for
  free.
- **UI ownership:** while the marshal dock or the CONTROLS panel owns input
  the pad holds still — and the transition into that state drops everything
  it held, so the car stops instead of coasting out from under the panel;
  closing re-feeds from the physical state. One-shots (mute/pause/cycle)
  are edge-tracked through all of that, so a button held across the dock
  never fires late. Mute calls `DustAudio.toggleMute()` directly, pause
  calls `s.togglePause()`, cycle rides touch's `cycleTap` (new
  `DustTouch.cycleSeat` export) for shop gating + refusal hints.
- **Wiring:** `js/gamepad.js` after `touch.js` in index.html and
  sandbox.html; `.bind-pad`/`.bind-keys` CSS for the panel cells. The
  build-ID hash already covers `js/*.js`.

### Verification

- `tests/gamepad-probe.spec.js` (dedicated :8247, fake-pad harness via
  `addInitScript`): press-to-claim order + independence, defaults drive
  (A/stick/X), mute one-shot, panel transition drop + re-feed, rebind
  through the real panel (capture, Escape cancel, swap, localStorage),
  persistence across reload with the old button dead, disconnect release.
- Full suite **85/85** green.

---

## 30. Race-start grace — the grid drives off clean `[x]`

At GO the cars sit bumper-to-bumper on the grid, and the default behaviour is
a grind: every contact layer pushes the packed cars apart, and nobody can
move until the pile scatters. User-requested fix: for **2 s after GO** the
cars phase through everything dynamic — same mechanism as SILK RIDE, walls
stay solid.

### What changed

- **Client (`js/cars.js`, `js/main.js`):** `player.startGrace` ticks in
  `updatePlayer` and folds into the existing `player.phase` flag
  (`silk || ghost || flying || startGrace > 0`) — every collision early-return
  (buildings, gate posts, fountain, parked cars, traffic, the other seat) and
  the server-authority self-push in `collideCars` gate on `phase`, so the
  whole dynamic world is skipped for free. `clampToWorld` is deliberately
  *not* phase-gated: walls stay solid. `onNetGo` arms the timer per seat —
  GO is the single entry point (offline is free-roam, tag/dance have no GO).
- **Server (`server.py`):** `START_GRACE = 2.0` mirrors the client window;
  `resolve_contacts` returns early for the window — no push-outs, no
  impulses, no bump/hit relays, no tag arbitration. `go_at` is only set by a
  race GO, so tag/dance/free roam never see the grace, and between races
  `now - go_at` is huge so a stale value can't leak into the next one.
- **No visuals:** the grace car looks normal (unlike silk's alpha); the GO
  flash already covers the moment, and the behaviour is self-explanatory.

### Verification

- `tests/start-grace-probe.spec.js` (dedicated :8248, two tabs, real race via
  the fountain menu): during the window — wall clamp holds, sitting inside a
  parked car doesn't shove, sitting on the other seat doesn't separate the
  pair (covers both the client self-push and the server skip); after the
  window — phase clears and both overlaps resolve. Rival brake-pulsed to a
  standstill. First run: green (15.5 s).
- Full suite **86/86** green.

---

## 31. Ramp attachment + WYSIWYG placement `[x]`

User feedback on §27's shipped pad: it read as a slab floating on the sand —
its baked outline painted over the road's white edge lines where the two met,
and the editor only offered a compact dot marker, so the pad could not be
placed what-you-see-is-what-you-get like the other textured art.

### What changed

- **Depth stack (`js/main.js`):** the ramp image moves from depth 2 (above
  cars, gantries and every marking) to **-29.5** — between the sand (-30)
  and the road bands (-29), under the markings (-28.9), the plaza (-28.5)
  and the walls (-28). The pad's high end tucks under the asphalt and the
  road's paint wins every overlap; cars and the gantry stay above it.
- **Pad art (`js/textures.js`):** `rrectPath` is gone; the silhouette
  (`padPath`) is now a square full-width high end — a clean mouth the pad
  emerges from, no rounded corner poking out against the road edge — with
  shoulder curves tapering the lip end over the last 22 px to a 56 px nose;
  the worn lip rim follows the taper instead of spanning a full-width cut.
  White edge lines (`#e9e7de`, 2.5 px, inset 3.5 px, clipped to the pad) run
  the full length like the ring's, so the strip reads as road family.
- **Editor WYSIWYG (`js/editor.js`):** with textures on, the real baked pad
  (`drawRampPad` at bake size, 2x cached) draws rotated by `angle` before
  the band block — the same stack the game uses, so bands and markings paint
  over it. Selection is a dashed rotated rect on top; the compact ellipse
  marker only shows with textures off. Palette and inspector get a
  `previewFor('ramp')` entry, so the pad previews like the other art.
- **Superseded in part by §34:** the mouth end grew a 64 px stub throat, so
  the texture is no longer centred on the entity — renderers anchor via
  `RAMP_TEX` (`js/textures.js`).

### Verification

- Screenshots: pad under the bands with the white edge lines winning the
  overlap, dashed selection highlight, compact marker with textures off.
- `editor.spec` green on its own :8242 — it moves off 8238 because
  `startDedicatedServer` reuses a healthy orphan on a shared port and
  ramp-jump owns 8238, so parallel workers cross-wired publishes.
  `editor-edit.spec` and `ramp-jump-probe` untouched and green (look-only
  change; the trigger is unchanged). Full suite 86/86 at workers=4.

---

## 32. AI driver — checkpoint funnel + off-road recovery `[x]`

User request on the AI brains (`DustAutopilot`, kid/assist seats): a car
avoiding a checkpoint should pass inside the gantry instead of clipping the
posts, and a car knocked off the pavement should head back to asphalt fast
instead of ploughing dirt.

### What changed (`js/autopilot.js` only — no server change)

- **Gantry-post avoidance:** `GATE_POSTS` join the `aiAvoid` obstacle scan
  while `scene.gateGantry.visible` — the same race-phase gate the collider
  uses (`collideGatePosts` in `js/cars.js` makes the posts solid only then).
  Radius `gp.r + 10` and `noGuard`: the corner ring nodes sit on the gate
  line, well inside the 150 px aimGuard, so without the bypass every corner
  gate would be skipped exactly when the car aims at it. One post stands at
  each end of a gate line, so steering away from both funnels the car
  through the opening instead of clipping a post.
- **Off-road recovery (patrol mode):** new `aiNearestRoad(x, y)` returns the
  closest point on any `roadBands()` rect. While `terrainAt(x, y) !==
  'road'`, patrol aims at that instead of the next ring node (the pass-lane
  aim fallback uses it too); `ringIdx` holds until the wheels touch a band
  again. The old node-aim sent a knocked-off car diagonally across sand
  toward a node on the far side of the loop. Service modes keep graph
  aiming — their legs deliberately cross dirt (pump / garage driveways).

### Verification

- `tests/ai-driver-probe.spec.js`, dedicated :8250 (a race needs >=2
  players), green twice standalone:
  - **off-road recovery:** solo tab, kid mode, car placed on sand 100 px
    west of the left band with an eastward kick; poll until the wheels touch
    asphalt. The corridor assertion (y holds 940..1060 until x >= 295) is
    the discriminator — node-aiming bent the path north-east toward the TL
    node ~700 px away instead of east at the band edge.
  - **gantry posts:** two tabs race through the fountain menu, host seat 0
    in kid mode. White-box pair: one `DustAutopilot.update` frame each with
    the gantry visible vs hidden — only the post loop is gated on
    visibility, so the steer/brake delta isolates it (steer tips away from
    the west post, brake arms on the closing speed). Live leg: car placed
    on the right straight north of gate G2, polled across G2's snapped line
    — the crossing lands between the posts (`along` within the segment
    span), the min post distance stays > 24 px (contact is ~18 px
    centre-to-centre), no crash damage (a post hit at >=90 px/s gives
    >= 0.045) and the far side is asphalt.
- Full suite 86/86 at workers=4.

---

## 33. WebGL context-loss guard — the frozen screen explains itself `[x]`

User report from mediamachine (2026-12-14): frequent "desyncs" with the
screen frozen on one repeated frame. Remote diagnosis over SSH: the box had
just rebooted onto Ubuntu 26.04 (kernel 7.0.0, Mesa 26.2.4) and the previous
boot's kernel log carried six i915 GPU hangs in 26 minutes, all inside
Chromium's renderer (`GPU HANG: ecode 9:1:85dffffb, in CanvasRenderer`,
"Resetting rcs0 for preemption time out") — a fresh distro GPU stack on a
Skylake iGPU, not the game code. A hang kills the page's WebGL context;
Phaser 3.90's renderer catches `webglcontextlost`, logs "WebGL Context lost.
Renderer disabled" and stops drawing — while the game loop, audio and the
WebSocket keep running underneath. The canvas holds the last frame forever
("the same frame replayed"), and reloading to escape it loses the room
position — the reported desync is a symptom, not a network bug. Neither the
engine nor this game surfaced the state at all.

### What changed

- **`js/gl-recover.js` (new):** watches the game canvas for
  `webglcontextlost` / `webglcontextrestored`. On loss it shows `#glToast`,
  a DOM overlay styled like the admin toast — browser-composited, so it
  survives the dead canvas (a Phaser-drawn banner could never be seen
  here): "GRAPHICS DRIVER HUNG — RECOVERING…". Browsers normally restore
  within seconds and Phaser rebuilds its programs; a restore that still
  reports the context lost re-arms the countdown. If nothing arrives within
  `GL_RECOVER_MS` (5 s, `?glRecoverMs=` override) the page shows "STILL
  DOWN — RELOADING…" and reloads — a fresh client beats a sitting-on-a-
  corpse screen.
- **`index.html` + `sandbox.html` (byte-identical):** the `#glToast` element
  + CSS (warning red, z-index 41 — above every overlay) and
  `gl-recover.js` loaded before `main.js`.
- **`js/main.js`:** `GlRecover.watch(window.dustValley)` right after the
  game is constructed; a short canvas poll covers Phaser's deferred boot.
  The editor page is pure canvas-2d — no WebGL context to lose there.

### Verified

- `tests/gl-recover-probe.spec.js` (dedicated :8251): the suite runs on the
  forced-Canvas2D renderer, so the probe dispatches synthetic
  `webglcontextlost` / `webglcontextrestored` events on the canvas — the
  guard is pure DOM-event logic, so that is the same code path a real hang
  takes. Loss → toast visible; restore → toast fades, loop keeps ticking;
  an unrestored loss → the page reloads (sessionStorage load counter) and
  the fresh document boots clean with no stale toast.
- Full suite 89/89 at workers=4.

### Addendum: the silent corpse — an upload heartbeat

The i915 hang recurred on mediamachine (2026-12-15), and this time the
event-driven guard was blind: after the hang the browser "restored" a
context whose every texture upload failed with `GL_OUT_OF_MEMORY` — a
storm of `0x0507` errors thousands a second, 72% CPU in the renderer's
retry loop, and a fresh GPU hang every ~4.5 minutes. `isContextLost()`
reported false the whole time, so no `webglcontextlost`/`restored` event
ever fired, the toast never appeared, and the game raced into a dead
renderer for 40+ minutes. Events alone cannot see a corpse that claims to
be alive.

The fix is an upload heartbeat, the same probe the restore handler now
uses to verify a "restore" before disarming it:

- **`probeUpload(gl)`** — one minimal upload that must succeed on a
  living context: a 1x1 texture. Stale errors the game itself queued are
  drained first (`getError()` reports the oldest and clears, so a leftover
  error would fault a healthy probe); the previously bound texture is
  restored afterwards. Returns false for a lost context, a failing
  upload, or a context that throws on basic calls.
- **Heartbeat** — every `GL_PROBE_MS` (5000, `?glProbeMs=` override) the
  watcher probes the canvas's context. Two consecutive failures mean the
  context is dead despite its claims: "GRAPHICS CONTEXT DEAD — RELOADING…"
  and one reload. A `sessionStorage` flag (`glProbeReloaded`) stops the
  retry loop when the GPU is genuinely gone and a reload cannot help —
  the toast then reads "RELOAD THE PAGE" and stays up for whoever is at
  the machine.
- **Restore verification** — the `webglcontextrestored` handler probes an
  actual upload before disarming; a "restored" context whose uploads fail
  re-arms the countdown instead of celebrating a corpse.
- `heartbeat(glOverride)` is exported for the probes — the suite runs on
  the forced-Canvas2D renderer, where the probe drives it with a
  scripted-corpse stub instead of a real context.

`tests/gl-recover-probe.spec.js` grew a second test for exactly this
shape: a stubbed context that reports "alive" while its `texImage2D`
throws — two failed heartbeats flip the toast to the dead-context copy
and reload once, and a second corpse after the flag is set holds the
toast instead of looping.

---

## 34. Ramp turnout — the pad switches off the right straight `[x]`

User feedback on the §31-shipped pad (the sand-gap screenshot): with the pad
tucked under the band the joint still read as detached — the mouth edge
crossed the road's west edge at its midpoint, so the NW half of that edge,
one white side line and the whole lip sat on bare sand, and the pad read as a
slab shoved half-on. User's call: design the joint like a train track — the
branch diverges from the main line, with the pad directly after the turn-off.

### What changed

- **Turnout art (`js/textures.js`):** `drawRampPad` rebaked at 196×112 — the
  strip grew a 64 px stub throat at the mouth end (`stubL 6 → padL 70 →
  padR 190`, still 100 px across, the road's width). The stub sits fully
  under the band, so the branch's asphalt joins the main line with no sand
  gap; the white edge lines and edge lights run the full length, so the
  visible stretches emerge from under the band right at the main line's edge
  line and diverge SW into the pad — the switch read, with the road's own
  edge line staying continuous above them (§31's paint-wins stack — later
  reported as a bug and fixed, see the ping-fc8c66 addendum). The
  shadow skirt spans stub→lip; pad body, lip taper and tread rings unchanged.
- **`RAMP_TEX` metrics (`js/textures.js`):** the one-sided stub breaks the
  texture-centre symmetry — the texture is no longer centred on the ramp
  entity. New `{ w: 196, h: 112, ax: 130, ay: 56 }`: renderers anchor the
  image at (ax, ay) inside the texture, so the pad body — and the trigger
  footprint it matches — stays exactly where §31 put it.
- **Game + editor anchor (`js/main.js`, `js/editor.js`):** `setOrigin(ax/w,
  ay/h)` and the `drawImage` offset come from `RAMP_TEX` — WYSIWYG parity
  kept. Selection box, hit-test, trigger footprint and the entity's 32×32
  point size in the .ldtk are all unchanged.
- **Comments:** `js/world.js`'s RAMPS comment follows the turnout shape.

### Verified

- Editor WYSIWYG + in-game screenshots: the wedge asphalt joins the band's
  west edge (x 2900) between the two branch lines, no sand tooth; the
  branch's white lines diverge from the main line's edge line; a car sits on
  the junction with the pad under the bands.
- `ramp-jump-probe` green on :8238 — the stub is art only; the trigger still
  matches the pad body, so launch, flight and cooldown are unchanged.
- Full suite 89/89 at workers=4.

### Addendum — the tucked-under stub goes silent (ping-77c705)

The stub sitting fully under the band means the trigger footprint also
stretched onto the asphalt above it — the phantom jump (§27 addendum). The
trigger now clips at the band edge facing the pad centre plus the grace: the
visible mouth still catches inside-line drivers, the hidden stretch launches
nobody.

### Addendum — the rim line breaks at the mouth (ping-fc8c66)

User-reported marshal ping: the ring's continuous white inner rim line at
x=2900 (the right band's inner edge) ran straight across the turnout's mouth
instead of breaking where the strip emerges from under the band — the
continuity documented above was itself the bug. `RoadLines.compute` now takes
`opts.ramps`: the visible strip's oriented boxes (world.js `rampStripBoxes`,
constants mirrored from `js/textures.js drawRampPad`), cut against the rim by
a generic OBB↔axis-line slab intersection (EPS-guarded for parallel axes) on
ALL FOUR sides, merging into the existing mouths/subtractSpans flow. Omitting
`ramps` leaves the output byte-identical, so the frozen golden's transcription
stays valid. The gate snap threads the boxes through as an optional argument —
no gate sits near the mouth, so no line moves. `tools/check-parity.mjs` diffs
the rim elements themselves in order (the gate lines can never catch a rim
divergence between two gates), golden category 8 derives the mouth spans
independently of the slab test, and `tests/ramp-rim-probe.spec.js` (:8272)
pins the PAINTED rim (main.js keeps a read-only `scene.roadLines` handle):
two right-side segs splitting at [1229.3, 1370.7], the same compute without
the boxes unbroken, and GATE_LINES unchanged.

---

## 35. AI traffic pace — a room-wide speed knob in the marshal dock `[x]`

User ask: AI traffic should ride at ~80% of player speed, and the pace should
be tunable room-wide from the marshal console — not per-car.

### What changed

- **Server (`server.py`):** `ai_speed_pct` — a percentage of the FASTEST
  player car's top speed (`AI_SPEED_REF` 350 px/s, the Comet), NOT of each
  AI's own cruise. One shared scale `(pct/100) * AI_SPEED_REF / _ai_max_base`
  applies to every car, so the per-car spread (Boulder slowest, Comet
  quickest) survives while the whole room rides together — at the default
  80% the fastest traffic car matches 80% of player pace (Comet 280, Ridge
  240, Mosey 224, Boulder 184 px/s), close enough that users can genuinely
  race it. `_ai_max_base` is the fastest base cruise across the room's
  AiSpawns, so an .ldtk overriding the built-in 115..175 spread still gets a
  consistent reference.
- **`_ai_cruise()`** — the one cruise formula (room pace × damage penalty,
  35% at full damage, floor 45·scale) now feeds all four damage-recompute
  sites (cannon blast, service repair, player-vs-AI and AI-vs-AI contacts)
  plus the spawn speed. `update_ai` eases `ai['speed']` toward it at dt*2.5,
  so the knob is live-adjustable mid-race; pct 0 parks the traffic (cruise
  0), 200 turns it into a rocket.
- **Admin command `ai_speed`:** dispatched BEFORE the target lookup (room-
  wide — no target), pct validated and clamped server-side to 0..200 (bools
  rejected), ack `{action:'ai_speed', pct}` to the admin only, logged with
  the marshal's name. The `admin_login` ack seeds the room's current pct.
- **Dock UI (`index.html`, `js/admin.js`):** "ROOM — AI TRAFFIC PACE"
  section — 0..200 (step 5) input + SET button; the ack syncs the input back
  so the control never drifts from the server; the login ack seeds it (0 is
  a valid value — it is only seeded when the server actually sent one).

### Verified

- `python -m py_compile server.py` clean; `node --check js/admin.js` clean.
- ai-driver probe (:8250) green — traffic rides live at the default pace.
- Full suite 89/89 at workers=4.

### Addendum (§37): the knob finally works

The 80% default never rode at 80%: the pct scale was applied only to the
spawn's initial `speed`, while `ai['cruise']` — the ceiling `update_ai` eases
toward every tick — kept the RAW base cruise until a damage recompute
happened to refresh it. Traffic therefore drifted back to the raw 115..175
spread no matter what the dock said. Fixed by storing the SCALED cruise at
spawn (`ai['cruise'] = _ai_cruise(ai)`, initial speed `cruise * 0.8`) and
re-scaling every car inside the `ai_speed` handler, so the knob is genuinely
live. `AI_SPEED_MIN` raised 0 → 10 (100% = the fastest player car's top
speed is the point of the knob; sub-10% crawling is noise), dock input and
client clamp follow.

---

## 36. G2 north of the pad — no backtrack for a checkpoint already cleared `[x]`

Follow-up to §34: with G2 (2950, 1500) SOUTH of the pad, a launch that flew
past it left ramp users backtracking to re-earn a checkpoint they had already
cleared.

### What changed

- **G2 (2950, 1500) → (2950, 1100)** — exactly road-graph node MR on the
  right straight, ~240 px NORTH of the pad (2858, 1342): the racing line
  earns it on the ground before the pad is ever reached, and pad users keep
  it. G3 (2600, 1800) stays as the "after the landing" checkpoint — a
  full-speed pad launch aims at its line and crosses it airborne mid-flight:
  forward progress, no backtrack through the pad.
- **Mirrors:** `js/world.js` RACE_GATES + the §6.4 comment, `server.py`
  `_RACE_GATES_DEFAULT`, `assets/courses/dust-valley.ldtk` regenerated (gate
  entity only). `tools/check-parity.mjs` green (9/9).
- **Tests:** smoke GATES, checkpoint-pointer phase 3 (bearing/distance
  recomputed for the new position), ramp-jump probe Phase E reworked around
  the new layout.

### Verified

- ramp-jump probe (:8238) green — Phase E proves a pad launch crosses G3's
  line WHILE AIRBORNE, seeded on-road inside the pad's trigger footprint (the
  way a car racing the straight meets the pad). Seeding on the sand at the
  pad centre is unphysical: a grounded car on sand is speed-capped (sandSpeed)
  before the trigger fires, so the seeded 350 arrives clamped to ~192 px/s
  and the pad kicks its 340 px/s floor — a ~480 px arc landing 41 px short of
  the line. Phase C's blocked-retrigger car is now teleported 500 px west off
  the pad (velocity zeroed) before the cooldown burns out, so it can't fire
  its own launch and double-count the fresh seed.
- ai-driver probe's gantry white-box re-seeded at 220 px/s: at 250 the base
  corner-brake already pins throttle at −0.5, masking the post brake's delta;
  at 220 the base throttle is 0, so the −0.3 brake floor is a clean delta.
- Full suite 89/89 at workers=4.

---

## 37. Real AI pace, finish-line quorum, standings roster, and dock upgrades `[x]`

Six user asks in one batch (2026-12-15): the pace knob that doesn't hold its
setting, a race-end rule, a live roster in the HUD, mojibake in the dock
header, mode controls in the marshal dock, and the dock stealing the driving
keys.

### What changed

- **AI pace fix (§35 addendum):** scaled cruise stored at spawn + live
  re-scale on every `ai_speed` command; range 10..200. 100% now genuinely
  equals the fastest player car's top speed (AI_SPEED_REF 350, the Comet).
- **Race-end quorum (`_tick_race`):** the race closes when
  `min(3, racers - 1)` drivers have finished — a 2-car duel on its first
  finisher, 3-car rooms on the second, full rooms on the third. Counted live
  each tick from the joined roster, so a mid-race disconnect lowers the bar
  instead of stranding the room on a driver who left. Replaces the old
  first-finisher-closes-it rule.
- **Top-left standings roster (`js/hud.js`, `js/remote.js`):** during the
  racing phase every seat paints one line per racer — `1. NAME`, leader in
  gold, this seat in cyan, finishers flagged FIN — sorted by the server's
  pos. Data comes from the snapshot rows `remotes.row(id)` already carries
  (new `playerIds()` accessor exposes the local seats too); a pooled Text
  set, hidden outside racing / touch mode / <2 racers.
- **Marshal dock — GAME MODE section (`index.html`, `js/admin.js`,
  `server.py`):** new admin cmd `mode` with start/stop/restart for
  race/tag/dance — the fountain menu's arbitration minus the stand-at-the-
  fountain requirement. START doubles as a switch (a running mode is stopped
  first), race/tag still need 2+ players, the running mode seeds the selector
  via the login ack. RESTART during a dance is a no-op (nothing to restart).
- **Dock focus hand-back (`js/admin.js`):** the dock no longer owns the
  keyboard while it floats over the game. Capture follows the last pointer
  interaction: clicking back on the game screen releases the driving keys
  (no collapse round-trip), clicking back into the dock re-captures. The
  full-screen lock still captures unconditionally, and unlocking hands the
  dock the keyboard.
- **Mojibake fix (`server.py` `index` handler):** the page shell was read
  with `read_text()` and no encoding — on Windows Python decodes with the
  locale (cp1252), turning the dock header's em dashes into `â€"` mojibake
  before the browser ever saw them. Explicit `encoding="utf-8"`; every other
  file I/O in the server was already explicit.

### Verified

- `python -m py_compile server.py`, `node --check` on admin/hud/remote: clean.
- parity 9/9 green.
- bestlap probe extended: the roster paints leader-first, the host's solo
  finish leaves the race open (3 racers → 2 needed), and the rival's three
  laps close it; the record assertion tolerates a same-car rival.
- Full suite at workers=4.

---

## 38. Phase-through until GO — the grid packs in without a grind `[x]`

User ask (2026-12-15): "when race mode starts, all cars drive through
things and that stays until the race starts. AI cars can still damage
players waiting to start." The §30 grace covers the 2 s after GO; this
extends phasing backwards across the whole pre-race window — from the
race mode message (stage) through the countdown until GO. Players wait at
the grid while traffic roams the map, so the cars must not shove each
other (the grid packs in) and must not shove traffic either — but a real
impact from roaming AI has to still hurt.

### What changed

- **Server (`resolve_contacts`):** a `phase_window` flag — race mode in
  stage or countdown phase — switches the contact solver:
  - **seat vs seat:** skipped entirely via `pairable = () if phase_window
    else players` — the pair loop is the only seat-vs-seat contact
    authority online, so an empty list is the whole skip. No push, no
    impulse, no bump/hit relay, no Boulder spin (tag arbitration lives
    outside this mode).
  - **seat vs AI:** a damage-only pass replaces the solid one. Closing
    speed is measured along the same MTV contact normal as the solid pass
    (with the relative-speed floor), and a real impact (`impact_speed >
    80`, `hit_ready` cooldown) fires exactly the post-GO damage: the hit
    relay to the seat, the AI's damage bump and cruise recompute, and the
    crash broadcast — then `continue`s before any push-out, impulse, bump
    relay or spin. It applies to every player, charging Boulder included:
    everything phases during the window, damage still lands. (Phasing
    players — silk/flight — keep their existing early-continue, no damage
    either way.)
- **Client mirror (`js/cars.js`, `js/main.js`):** new `STAGE_PHASE_GRACE
  = 30.0` beside `START_GRACE`. Stage + countdown run at most
  STAGE_TIMEOUT (20 s) + COUNTDOWN_STEP × 3 ≈ 23 s; the margin covers it.
  - `onNetMode` arms it for every seat when the race message carries
    phase stage/countdown. The `racing` phase arrives right after `go` and
    deliberately does NOT touch `startGrace` here — that is `onNetGo`'s
    short post-GO grace to set.
  - `onNetWelcome` arms it for a joiner who lands mid-stage/countdown (the
    `convoy` flag), leaving `startGrace` alone otherwise.
  - `onNetModeEnd` zeroes it for all locals — a STOP during
    stage/countdown must not leave the window armed; the cars are solid
    again.
- **Server static mirror (`server.py`, 2026-12-18):** user bug: "when race
  mode starts, players don't drive through objects and get stuck". The
  client mirror above is inert online (§50: joined seats skip
  `updatePlayer`), and the sim's STATIC stack (collide_buildings / posts /
  basin / parked cars) is gated only on `player.phase` — which the server
  armed only at GO. Meanwhile the convoy driver walks every seat car in a
  straight line across the town's buildings, so a staging car pinned
  against the first static it crossed while the convoy floored the
  throttle. The server now mirrors the client window onto the sim Local:
  `STAGE_PHASE_GRACE = 30.0` beside `START_GRACE`, armed on every seat's
  Local in `_start_race` and for a mid-stage/countdown joiner in
  `add_player` (the mirror of `onNetWelcome`'s convoy branch), zeroed in
  `_end_mode` (the mirror of `onNetModeEnd`); GO still re-arms the short
  `START_GRACE`. The window self-expires — stage + countdown run ≤ ~23 s
  against the 30 s margin, and the sim decrements it every step.
- Both layers carry the same window as §30's grace does: client folds it
  into `player.phase` (push gates), server skips contact resolution and —
  since 2026-12-18 — phases the sim's static stack too.

### Verified

- `tests/start-grace-probe.spec.js` (:8248) grew the window test: stage
  arms >20 s of grace on both seats; overlapping the rival seat during the
  window relays zero bumps (every bump source in `resolve_contacts` is
  switched off); disarming the convoy driver and ramming a roaming AI at
  420 px/s (worst-case closing speed 140 vs the 80 gate — AI tops out at
  280 on the default 80% pace) relays a hit; the whole window stays
  bump-free while `phase` holds; STOP during the window zeroes the armed
  grace and clears `phase` on both seats.
- **2026-12-18 follow-up test:** the same spec grew a third test — the host
  warped onto the gas station's center axis (x 1300, 40 px south of the
  south face) during the stage crosses the box head-on: pre-fix the solid
  static stack pins it at y ≈ 930 for the whole window (headless check:
  every one of the 10 grid slots pins — the grid block sits directly north
  of the axis, so the convoy's proportional steer stays head-on and
  steering can't peel the car off the face); post-fix it is at y ≈ 775 by
  1.4 s, clear of the north face. The STOP half releases the convoy driver
  first (an armed driver never lets the car sit at the fountain), ends the
  mode, and proves the town is solid again (resting against the face,
  y > 920). Verified pre-fix RED against HEAD's server.py, post-fix GREEN.
- `python -m py_compile server.py`, `node --check` on cars/main: clean.

---

## 39. Force WebGL + the desert-noir base pass `[x]`

User ask (2026-12-16): the canvas fallback "looks strange without phaser
and confuses people… abilities just don't work like they should" — real
players get WebGL, full stop (the test hook keeps the Canvas2D path).
Alongside it, the first committed stage of the graphics arc (full arc in
GRAPHICS-PLAN.md): a desert-noir look with the sun locked high upper-left,
shadows raking down-right, and a DVFX quality switch so low-end PCs can
drop the atmosphere layer with one binary switch.

### What changed

- **Renderer enforcement (`js/main.js`):** the game config's `type`
  resolves to `Phaser.WEBGL` for real players; `window.FORCE_CANVAS`
  (server.py's `DUSTVALLEY_FORCE_CANVAS` test hook) keeps
  `Phaser.CANVAS` — the whole probe suite runs Canvas2D at ~60 fps, which
  SwiftShader WebGL cannot match. A synchronous `webglSupported()` probe
  gates boot: no WebGL *and* no hook → the styled `#noWebgl` overlay
  shows and no `Phaser.Game` is ever constructed — never a silently
  broken canvas.
- **DVFX quality switch (`js/fx.js`, new):** one binary switch with three
  inputs — the `?fx=off|on` URL override wins, then `localStorage dv_fx`,
  then default-on. `enabled()/set()/toggle()/onChange()`, wired to a
  pause-menu `FX: ON/OFF` button. "Off" hides the atmosphere layer
  (shadow rake, tumbleweeds, wind dust, exhaust puffs, speed lines, crash
  sparks/flash); the baked world wear stays — it costs zero per frame.
- **Sun direction locked (`js/main.js`):** `SUN_RAKE = { x: 0.34, y: 1 }`
  (upper-left sun, shadows rake down-right — the same read the flight
  shadow already carried in cars.js), with `SUN_WIND` normalized from it.
  Every shadow, the tumbleweed drift and the wind dust read from these.
- **Desert-noir base pass (`js/main.js`, `js/textures.js`, `js/cars.js`):**
  - **Road wear:** `buildRoadWear()` bakes seeded oil stains, cracks and
    corner skid marks as static decals at depth −28.7 (over the road
    paint on purpose). `mulberry32(193939)`; `scene.roadWearMarks` is the
    manifest probes compare across boots.
  - **Building weathering:** `weatherBuilding()` in textures.js — seeded
    grime gradient, sun-bleached streaks and soot speckles on every
    building texture as it is generated.
  - **Sun-raked shadows:** the hard building-shadow rectangles are gone —
    each building's footprint is swept toward the lower right as a
    parallelogram (length scales with the building), cacti and rocks get
    small raked pools they never had; all at depth 1.9, below their
    casters. The car's contact shadow rides a modest rake (world-space
    offset counter-rotated into the spinning container — the flight-shadow
    pattern); FX off tucks it back to the classic position.
  - **Tumbleweeds:** seven seeded (`mulberry32(39039)`) dried-brush balls
    roll across the sand along `SUN_WIND` with lateral wobble, spin and
    world-edge wrap; shadow 2.4 / weed 2.5 — behind buildings, under cars.
  - **Air and impact:** wind dust emits inside each seat's camera view
    (split-screen gets both halves), exhaust puffs sit behind every car
    (slow at idle, quick at speed), speed lines slash behind cars past 60%
    of top speed (per-seat world-space graphics), and crashes gain a spark
    shower plus a warm ADD-blend flash from a pool capped at six images
    (`spawnFlash`, shared by `crash()` and the `onNetCrash` bystander
    relay).

### Verified

- `tests/fx-noir-probe.spec.js` (:8252, the suite's only real-WebGL page —
  its dedicated server is spawned with `DUSTVALLEY_FORCE_CANVAS=''`, which
  server.py reads as falsy): four tests covering the reviewer's invariants
  — real-user config resolves to WEBGL while the hook forces CANVAS; a
  mocked-no-WebGL browser gets the overlay and never a game instance; the
  ambient layer's counts are bounded and 1:1 (one shadow per building and
  prop, exactly 7 tumbleweeds, bounded wear manifest, flash pool ≤ 6 even
  under 8 rapid spawns); seeded spawns recomputed from `mulberry32(39039)`
  match and the wear manifest + spawns are byte-identical across a reload;
  weeds actually roll; the pause button flips the layer and its label
  while the baked wear stays; `?fx=off` boots with the layer already off;
  split-screen 2P (second camera at the 640×800 half, both cars, both
  speed-line layers) and the touch overlay render; zero console errors
  throughout.
- Full suite green (95 tests; the cannon-probe parallel-load flake is
  pre-existing and passes in isolation).
- `node --check` on all touched `js/*.js`, `python -m py_compile
  server.py`: clean.

---

## 40. Post-FX stack `[x]`

Second committed stage of the graphics arc (GRAPHICS-PLAN.md §40): the
WebGL-only shader pass that gives the desert-noir look its grade and corner
shade, plus the first real glow. Design research lives in GRAPHICS-PLAN.md
§40; this section records what shipped.

### What changed

- **Camera grade + vignette (`js/main.js`, `syncPostFx`/`buildPostFx`):**
  every seat camera gets a `ColorMatrix` grade — `saturate(-0.18)` +
  `contrast(0.06)`, a gentle luminance-preserving desaturation — then a
  porthole vignette (strength 0.2). The grade value is the single target
  luminance §41's dusk layer authors against. The vignette radius covers
  the farthest visible corner in canvas UV (0.707 full canvas 1P, 0.559 per
  2P half); `layoutSplit()` re-aims both cameras' vignette centres when
  seat 2 joins (`refreshVignettes()`). The HUD rides on the seat cameras,
  so it is tinted too — accepted (subtle, improves corner-text contrast).
- **Glow on transient emissives only:** each attached image costs a
  full-canvas render target + a fullscreen pass per visible frame, so glow
  is limited to `danceGlow` (visible during dances) and the pooled crash
  flashes (`spawnFlash`, ≤6, ~0.3 s each). Explicit conservative
  quality/distance (0.05/8 → 24 texture fetches per pixel vs Phaser's
  default 70). The glow colour is a live controller field: `updateDanceFx`
  mirrors the strobe tint and `spawnFlash` mirrors the impact tint onto it.
- **One binary switch, no disposal:** `syncPostFx()` builds the stack once
  (WebGL + `DVFX.enabled()` at boot) and every later toggle only flips
  `pipeline.active` — all four batch paths check it, and the instances stay
  registered so `restoreContext()` after a `webglcontextrestored` never
  walks a destroyed pipeline (§33 constraint). `?fx=off` at boot builds
  nothing at all: zero render-target VRAM for low-end machines.
- **No emitter-level post FX:** `ParticleEmitter.renderWebGL` early-returns
  after `pipelines.preBatch` without the matching post-batch pop when the
  emitter is idle/off-camera, leaking an FBO push every frame — flames and
  blast keep their §39 additive-particle look; true particle bloom is in
  the backlog. **No heat shimmer:** `WobbleFX` does not exist in Phaser
  3.90 (verified against the bundle); the backlog's screen-space shimmer
  entry is worded as a first implementation.

### Verified

- `tests/fx-noir-probe.spec.js` (:8252, real WebGL) grew from four tests to
  six: the stack builds at boot with grade + vignette + dance glow all
  registered and the camera pipelines compiled; the pause button flips
  every pipeline's `active` with nothing disposed (instances stay
  registered); `?fx=off` boots with zero post-FX instances; seat 2 joining
  extends the stack (cam2 grade + vignette, five instances) and both
  vignettes re-aim at their viewport halves. The flash-fade check now polls
  for the end state — under SwiftShader the shader passes make frames slow
  enough that a fixed wall-clock wait was flaky.
- Full suite green (97 tests; the cannon-probe parallel-load flake is
  pre-existing and passes in isolation). Suite wall time 3.3 m → 3.4 m:
  the fx probe's glow passes are expensive under software GL, which the
  real-GPU cost model in GRAPHICS-PLAN.md §40 already accounts for.
- `node --check js/main.js` + the probe spec: clean.

---

## 41. Dusk lighting framework `[x]`

Third committed stage of the graphics arc (GRAPHICS-PLAN.md §41): the
static golden-hour dusk — a darkness veil over the valley with lights
punched through it. Design research and the erase/veil mechanics live in
GRAPHICS-PLAN.md §41; this section records what shipped.

### What changed

- **One world-space veil per seat (`buildDusk`/`updateDuskSeat`):** a
  fixed 800×560 RenderTexture (1P worst case: worldView 640×400 + 2×80
  margin; 2P needs 480×560 — the extra pixels clip against the viewport
  and the fill overhead is negligible, and zoom is constant so there is
  no resize logic), at depth 11.5 — above smoke (11), below crash flash
  (12): the world, cars and smoke darken under the veil while explosion
  flashes stay bright on top. The HUD lives at depth 100+ with
  scrollFactor 0, so it is never covered. Each frame: `clear()` → one
  composite `fill(0x1e2740, 0.42)` (the cool twilight shade, authored raw
  against §40's grade target) → one batched `erase(entries)` punches
  every light hole.
- **Erase-blend holes, not a second pass:** `erase()` is one
  beginDraw→batchList→endDraw cycle into the renderer's scratch RT, then
  a `dst *= 1 − src.a` blit — entry alpha alone controls hole strength,
  and `batchGameObject` places each entry by its own x/y in RT-local
  space (no camera matrix involved), so light placement is pure
  subtraction: world − rtTopLeft. Entries are display-list-less
  `make.image()` objects; `batchList` does no culling, so beams from
  just-off-screen cars clip naturally at the FBO edge.
- **Headlight cones:** `dusk_cone` baked once (256×256 inline canvas):
  apex at bottom-centre with origin (0.5, 1) so rotation pivots at the
  car, layered cones (wide dim + narrow bright) fake the volumetric
  falloff without a blur filter, and rotation = heading matches the
  forward vector (sin h, −cos h) directly. World scale 0.6 → ~150 px
  reach. Blob lights reuse the `danceGlow` radial (128 px) — zero new
  bakes; only entry alpha matters for the ERASE blit.
- **Light selection:** locals always; traffic + remote players + server
  AI bounds-filtered with reach slack, distance-sorted to the view
  centre, capped at 10 cones per viewport (the fill-rate budget from
  GRAPHICS-PLAN.md line 97). A blob pool of 8 covers the dance strobe
  plus up to 6 crash flashes — the strobe and impacts now light the sand.
- **Timing:** `worldView` updates in `Camera.preRender()` (after scene
  `update()`), so the RT is placed from the previous frame's worldView
  with 80 px of slack — the margin covers the worst dt-clamp frame
  (~65 px of motion plus lerp). `updateDusk()` runs in the title
  early-return branch too, so the dusk is already present at GO instead
  of popping in.
- **Gating + lifecycle:** `syncPostFx()` builds the veils alongside the
  §40 stack (WebGL + DVFX on, not built yet) — `?fx=off` allocates
  nothing. The toggle only hides (`syncDuskVisibility()`), never
  disposes: RT textures/FBOs register in the renderer's context-loss
  wrappers, so a lost context rebuilds them automatically (verified
  empirically — an old RT keeps working after lose+restore, so no §33
  rebuild hook is needed). Cross-ignores register both ways:
  `layoutSplit()` ignores seat 2's veil when it builds, and a late
  `buildDusk()` registers the ignores itself when cam2 already exists.

### Verified

- `tests/fx-noir-probe.spec.js` grew from six tests to seven: the pixel
  test samples the veil with `snapshotPixel` — four viewport corners
  carry the cool shade (at least three intact, blue over red, nothing
  brighter than the veil) and a point 50 px along the player's heading
  reads at least 30 alpha darker than the intact shade; the veil tracks
  worldView − margin within 8 px at depth 11.5. The DVFX test now
  asserts the veil hides but survives and returns; the 2P test asserts
  both veils live, pool sizes [10, 10] / [8, 8], and the exact
  cameraFilter bitmask cross-ignore; `?fx=off` asserts zero veils built.
- Full suite green (97 tests; see AGENT_NOTES.md canary for wall time —
  the veil's per-frame fill+erase is ~0.05 ms at 800×560, dwarfed by the
  §40 glow passes under SwiftShader).
- Screenshot check: the 1P on/off comparison shows the twilight shade
  with headlight cones on the player and traffic cars; the 2P split shows
  one veil per seat with no cross-contamination.
- `node --check js/main.js` + the probe spec: clean.

---

## 42. Town life `[x]`

Fourth committed stage of the graphics arc (GRAPHICS-PLAN.md §42): the
valley lights up after dark — neon roofline signs, streetlamps on the
road shoulders and warm doorway spills, each punching a hole through the
§41 dusk veil. Design research and the veil mechanics live in
GRAPHICS-PLAN.md §41/§42; this section records what shipped.

### What changed

- **Neon signs, no GlowFX (`buildTownLife`):** DINER / MOTEL / GAS are
  baked tube-text boards (160×72 inline canvas: three stacked shadow-blur
  halo passes + a near-white core), ADD-blended at depth 11.7 — above the
  veil (11.5), below the crash flash (12) — with origin (0.5, 1) so the
  bottom edge rides each roofline. Positions derive from the live BUILDINGS
  table by key, so a published course that moves or drops a building moves
  its sign too. The spec's "bloom × light interplay" reads against the
  §40 grade as baked halos authored saturated enough to survive its
  −0.18 desaturation; true particle bloom stays in the backlog and
  emitter post FX stays banned (§40's cost model).
- **Seeded flicker (`updateTownLife`):** a per-sign mulberry32 schedule
  (seed 0x42c0de + i·0x9e37) drives a subtle dual-sine wobble over the
  0.94 tube base plus rare short "struggling tube" dips; alphas clamp into
  [0.30, 1.0] so the ADD blend never blows out the grade. Runs once per
  frame from both `update()` branches, before `updateDusk()` reads the
  state.
- **Streetlamps:** `townLampSpots()` places lamps at ~620 px along each
  road band's shoulders (alternating sides, 12 px off the asphalt),
  skipping bands under 500 px and any shoulder that lands inside another
  band, capped at 24 for a pathological course. Each spot is a baked
  pole+head sprite (`street_lamp`, depth 3.4 — cars drive past in front),
  an additive head glow at depth 11.7 so the lamp reads as a light source,
  and an additive warm ground pool at depth 2.9 — above the tumbleweeds,
  below the buildings. Twelve lamps on the default map.
- **Doorway spills:** one warm danceGlow gradient per authored face —
  diner east / motel west toward the plaza axis, gas + burger north onto
  their service aprons — at depth 3.5, grazing facade and ground.
- **Veil integration:** a per-seat town blob pool (one erase entry per
  static light, built once in `buildDusk`) joins the batched
  `erase(cones + blobs + town)`. The town entries are static and few, so
  no bounds filter or distance sort — anything off-view clips against the
  FBO for free. The ground pool is what the lamp actually lights; its
  erase mirror carries the same footprint at near-full strength.
- **Gating:** the layer is renderer-agnostic — built in `create()` next
  to the §39 ambient block (ADD blends work on Canvas2D), and `applyFx()`
  hides the whole `townImages` list with the DVFX switch. The veil holes
  ride `updateDuskSeat`, so they exist only on the WebGL path.

### Verified

- `tests/fx-noir-probe.spec.js` grew from seven tests to eight: the layer
  test asserts derived counts (one sign per lit key, one pole+glow+pool
  per lamp spot, one spill per authored face, both textures baked), the
  DVFX test asserts the layer hides/returns with the switch, the 2P test
  asserts one town blob pool per seat sized to the light count, the §41
  pixel test asserts every town hole sits exactly at light − veil origin,
  and a new flicker test polls the seeded envelope (alphas move off
  baseline and stay inside [0.30, 1.0], depth 11.7, ADD blend); `?fx=off`
  asserts the static art still builds but boots hidden.
- Full suite green (99 tests; see AGENT_NOTES.md canary for wall time —
  the town layer is static art plus a handful of erase entries, so the
  per-frame cost is noise next to §41's fill+erase).
- Screenshot check: DINER/MOTEL/GAS signs read as hot tube text on their
  rooflines with doorway spill grazing the facades; the shoulder lamp
  reads as a lit head over a warm pool with its pole behind passing cars;
  the fx=off diner shows the bare pixel art with the layer fully hidden.
- `node --check js/main.js` + the probe spec: clean.

### Addendum — the signs mount, they don't float (ping-1bf5d9 + ping-c91cc1)

User-reported marshal pings: the MOTEL and DINER neon signs read as
floating above their buildings. The placement above was the bug: the
sheet's BOTTOM edge sat on the roofline (origin (0.5, 1),
`sy = b.y - b.h / 2`), but the bake keeps the tube and its halo in the
upper part of the 72 px sheet — measured off the live texture,
visible-alpha rows 7..60, bright core 21..48 — so the 12 px empty band
under the halo held the whole light ~6 world px clear of the roof at
1/TEX_SCALE. `SIGN_SINK` (8 world px) drops the roofline sheet so the
halo's faint edge lands 2 px onto the roof band with the tube core
~4 px above the roofline: mounted, not floating; picked by a live
visual sweep (sink 0 = the reported float, 8 = mounted, 14 = sunk into
the roof). The GAS facade sign — repositioned onto the wall in b942114,
"a real facade sign, not one floating over the pump" — is exempt; the
pings shared that complaint lineage. `tests/fx-noir-probe.spec.js`
gains a mount test: per sign the sheet sits at roofline + sink or
`b.y - 6`, centred on the building's x, and the halo's bottom row
measured off the baked pixels lands within 3 px of the roofline —
verified red at sink 0, green at 8.

---

## 43. Day/night cycle `[x]`

The last committed stage of the lighting arc (GRAPHICS-PLAN.md §43): the
valley's static dusk becomes a point on a twelve-minute ambient clock.
The cycle was parked until §42 was seen; this section records what
shipped.

### What changed

- **One ambient clock (`updateDayNight`):** `dayTime` advances in hours
  (0–24) with real play time — a full cycle in `DAY_LENGTH_S` (12
  minutes) — and both `update()` branches call it before anything reads
  the shade. The pause gate early-returns before the clock, so the world
  freezes with the sim; the title branch runs it too, so the town lives
  through the attract screen. Cosmetic and per-client like the
  tumbleweeds: every tab runs its own clock.
- **Shade keyframes (`dayShade`):** the veil's colour + alpha became a
  per-frame function of the hour — ten keyframes from midnight to the
  next midnight, per-channel colour lerp, linear alpha lerp. The dusk row
  *is* `DUSK_VEIL_COLOR`/`DUSK_VEIL_ALPHA`, so the §39/§41 reference look
  is a point the cycle passes through rather than a replacement for it.
  No sun/shadow rotation and no sand tint: the veil's shade carries the
  hue shift on the WebGL path, and the lamp fade carries half the cycle
  on Canvas2D.
- **Nightness (`dayNightness`):** a 0..1 fade factor derived from the
  shade alpha — one source of truth — 0 in full daylight, 1 from late
  dusk on. It scales every authored light: the neon tube flicker
  envelope, the lamp head glows and ground pools (the `townFades` list),
  the doorway spills — and the town veil-hole strengths in
  `updateDuskSeat`. The lamp poles themselves stay: they're physical
  objects.
- **Midday epsilon (`DAY_VEIL_EPS`):** the noon keyframes sit under 0.02
  and `syncDuskVisibility` hides the render target instead of filling it
  — clear sky costs zero fill rate, and the pop at the epsilon crossing
  is invisible at two percent shade. Golden hour brings the veil back.
- **No new textures, no new per-frame allocation:** the clock is a few
  arithmetic ops, the shade two lerps, the fade multiplies alphas the
  frame was going to write anyway.

### Verified

- `tests/fx-noir-probe.spec.js` grew from eight tests to nine: the boot
  shade pins the §41 reference row exactly, the clock advances under the
  live loop and freezes while paused, keyframe interpolation is sampled
  at known hours (noon clears under the epsilon, nightness ramps 0 → 1),
  the veil hides at noon and returns at dusk, and a direct seat pass at
  each hour shows every authored light and veil hole reading 0 at noon
  and its authored value at the reference hour.
- The §41 veil test gained a convergence poll before reading geometry:
  the camera eases onto the grid after the join and the veil is rewritten
  from the live worldView every frame, so a sample taken mid-ease can
  read a stale RT position under software GL.
- Full suite green (100 tests; see AGENT_NOTES.md canary for wall time).
- Screenshot check across the clock: morning shows dim ghost tubes over
  a barely-cooled sky, noon is bare warm pixel art with the veil gone,
  golden hour leads back into the reference, and the 22:00 shot sits one
  step deeper and cooler than the dusk reference.
- `node --check js/main.js` + the probe spec: clean.

---

## 44. Particle bloom `[x]`

The backlog item §40 deferred ("true particle bloom") lands as authored
halos rather than a shader pass. The GRAPHICS-PLAN spec asked for a glow
that reads as light; the §40 research ruled out every post-FX route (and
was re-verified against the Phaser 3.90 source before this landed), so
§44 ships the glow as a second particle layer instead.

### What changed

- **No post-FX, by design.** Two blockers: (1) emitter-level pipelines
  leak an FBO push whenever the emitter idles or leaves the camera —
  `ParticleEmitter.renderWebGL` early-returns after `preBatch` without
  the matching `postBatch` (still true in 3.90, and the per-colour flame
  cache would multiply the cost); (2) a scene-level luminance-threshold
  pass cannot separate the flames from the world — the road's edge lines
  are 0xe9e7de (~0.90 luma), as bright as the hottest whitened flame core
  and brighter than everything else on the map, so a threshold that
  catches the flames also catches every line, and a threshold high enough
  to spare the lines misses the flames.
- **Halo twins.** `scene.flames`, every cached `flameFor(color)` emitter
  and `scene.blastBurst` each own a twin emitter on the `danceGlow`
  radial (the §14 fountain texture, reused — no new asset): ADD-blended,
  at the source's depth, ~3.5× the core's footprint, slower and fainter
  (flame: 320 ms / alpha 0.4; blast: 560 ms / alpha 0.45) so the glow
  lingers a beat longer than the spark it wraps.
- **The wrapper sits on `emitParticleAt`.** Every call site — local boost,
  plasma trail, explosion, the net crash relays — gets the twin for free
  with zero edits outside `create()`. The `DVBLOOM && DVFX` check runs at
  emit time, so the pause toggles are live, nothing is ever built or
  disposed, and an idle emitter costs nothing (the §39 idle-emitter fact).
- **DVBLOOM, a sub-switch of DVFX.** Same three inputs as §39's switch
  (js/fx.js grew a shared `makeFxSwitch`: localStorage `dv_bloom`,
  `?bloom=off|on`, the pause **BLOOM** button). The button hides while
  FX is off and the halos consult both switches, so FX off silences the
  bloom without touching the bloom switch's stored state — and flipping
  FX back on resumes it with no rebuild.
- **Renderer-agnostic.** ADD blends and canvas textures work under
  Canvas2D like §42's baked halos; no WebGL gate, no render targets.

### Verified

- `tests/fx-noir-probe.spec.js` grew from nine tests to twelve: the
  twins build and mirror emissions one-for-one (flames, blast and the
  lazy per-colour path), the pause button flips only DVBLOOM (label,
  `dv_bloom` storage, dark halos with the core still flying),
  `?bloom=off` boots dark, and the DVFX master hides the button and
  silences the halos without touching the sub-switch.
- Full suite green (103 tests; see AGENT_NOTES.md canary for wall time).
- Screenshot check: the night burst carries a soft warm skirt with the
  bloom on and crisp pixel sparks with it off; at noon the sand and the
  road lines stay untouched — the glow exists only where a particle was
  emitted.
- `node --check js/main.js js/fx.js` + the probe spec: clean.

---

## 45. Realistic desert dirt `[x]`

The ground read as wallpaper: one flat golden tile (`#d4a56a` + 60 uniform
speckles, unseeded) repeated ~50×37 times over the whole world. §45 gives
it real-dirt character at two scales — close-up detail in the tile, and
mid-scale tonal variation across the world — with a browner, muted palette
that stops reading as beach sand.

### What changed

- **`SAND_PALETTE`, one source of truth** (`js/textures.js`): the muted
  desert brown base `#b28f63`, its integer form for graphics calls, and the
  four speck tones in string + integer pairs. The tile bake, the road-corner
  cut patches in `js/main.js` (which previously hardcoded `0xd4a56a` and
  the old speck hexes) and the world scatter all read it, so the ground can
  never disagree with itself.
- **The tile bakes multi-octave detail** (`drawSand`): wrap-safe mottle
  blobs (radial gradients drawn with 9-offset wrap copies so they cross
  tile edges seamlessly), faint wind ripples (slope-1 band family at 5%/4%
  alpha — spacing 8 divides the 64 px tile, so the pattern is invariant
  under tiling), a 1-texel grain dither, clustered speckle runs instead of
  uniform scatter, and a few two-texel pebbles with sun-hit highlights.
  Every placement is seeded (`mulberry32`, the §39 pattern) — every boot
  bakes identical art.
- **The patch layer kills the repeat** (`buildWorld`): 84 static images of
  three baked soft white blobs (`sandPatch0-2`, 5-7 wobbling radial lobes
  each), tinted per instance from the dirt family, alpha 0.06-0.10, scale
  0.8-2.0x, random rotation, scattered by `mulberry32(450046)`. Depth
  **-29.5**: above the sand tileSprite (-30), below the road bands (-29),
  the wear decals (-28.7) and the plaza (-28.5) — patches under tarmac are
  masked for free, no occlusion logic. The blobs are LINEAR-filtered (the
  same per-texture override the car family uses) so the upscaled falloff
  stays smooth.
- **Zero runtime cost, zero post-FX.** Everything is baked at boot or a
  static image; no FBOs, no pipelines, no per-frame work, both renderers,
  and the DVFX switch never touches it — the patches are the ground, not
  effects.

### Verified

- `tests/fx-noir-probe.spec.js` grew from twelve tests to fifteen: the tile
  pixel probe (the `SAND_PALETTE` base dominates and beats every blend
  colour, every texel stays in the brown family, multi-octave detail over
  the old flat fill), the patch layer (84 seeded images at -29.5, placement
  recomputed from `mulberry32(450046)` in `buildWorld`'s call order, above
  the real sand sprite, untouched by DVFX), and palette consistency
  (string/integer pairs parallel, every scatter tint in the dirt family).
- Full suite green (106 tests; cannon-probe is the known parallel-load
  flake — passes in isolation).
- Screenshot check: the noon field shows brown grain, speckle clusters and
  faint tonal zones; the road-corner cut patches match the tile palette
  exactly; the 22:00 shot reads as muted desert dirt under the shade.
- `node --check js/textures.js js/main.js` + the probe spec: clean.

---

## 46. Graphics fixes pass `[x]`

Five user-reported defects in the shipped §39–§44 graphics arc, fixed as one
pass. No new assets or render targets: every change is placement, persistence
or a switch boundary.

### What changed

- **Corner skids flipped 180° (§39).** `buildRoadWear()` swept the four corner
  arcs along the diagonal toward town centre, which read as the wrong-way
  slide. `mid` is now `atan2(cy - TCY, cx - TCX)` — the opposite diagonal,
  away from town centre — and each corner records a
  `{ kind: 'skid', x, y, mid }` entry in the deterministic wear manifest so
  the direction is testable and still byte-identical across boots.
- **Two world-space speed streaks (§39).** The old effect redrew three slashes
  every frame from the car's live position and heading, so they trailed the
  car and spun with it. Each seat now holds at most one streak per side,
  emitted once from the car's rear/side basis and then left in world space
  with frozen endpoints until it fades. A side emits again only once its
  previous streak has expired, so there are always exactly two — one per
  side — and turning can neither move nor rotate the ones already laid down.
- **BLOOM is independent and global (§44 addendum).** `DVBLOOM` no longer
  depends on `DVFX`: its pause button is always visible, FX-on never implies
  bloom-on, and neither toggle touches the other's state or label. GlowFX
  instances live in `glowPipelines` apart from the grade/vignette
  `postFxPipelines`; the §42 neon/lamp ADD images live in `bloomGlows`; the
  §44 halo twins gate at emit time on `DVBLOOM` alone. `applyBloom()` only
  flips visibility / `pipeline.active` (nothing is disposed), and the §41
  dusk veil holes follow the same gate so a dark lamp does not light the
  sand. FX keeps the shadows, weeds, dust, veil and grade/vignette; bloom
  keeps every glow.
- **GAS sign on the facade (§42).** `TOWN_SIGN_DEFS` marks the gas sign
  `facade: true`; it is centred at `(b.x, b.y - 6)` with origin `(0.5, 0.5)`
  and 0.7× scale so the tube sits on the building wall between the roof and
  the pump icon instead of floating at the roofline above the pump.

### Verified

- `tests/fx-noir-probe.spec.js` grew from the §45 dirt pass's fifteen tests
  to seventeen: the §44 bloom tests
  now assert independence (FX-off leaves the glows lit, BLOOM-off leaves FX
  off, and neither button hides), all switch paths cover the ADD glows and
  GlowFX pipelines, the §40 stack counts split grade/vignette from glow, and
  new tests pin the 180° skid direction + GAS facade placement and the two
  world-space, non-rotating streaks.
- Targeted probe 17/17; full suite 108/108 at workers=4; course parity 9/9.
- Live-state check: the GAS sign reads at (1300, 874) with origin 0.5 and
  0.35 scale on the 96×64 building, 31 glow images are tracked, and a fast
  car reports streak sides `[-1, 1]`.
- `node --check js/main.js js/fx.js tests/fx-noir-probe.spec.js` and
  `python -m py_compile server.py`: clean.

---

## 47. Crash-feel fixes `[x]`

Four user-reported defects in the shipped §39–§44 graphics arc and the
seat-vs-seat collision stack, fixed as one pass: the speed streaks, the
tumbleweeds, the crash effects (placement + width scaling) and the
rear-end / T-bone crashes that never registered. No new assets, no new
render targets, no server change — every fix is a placement, a
persistence boundary or a response order.

### What changed

- **Speed streaks follow the car, never spin (§39 rework).** §46 left
  the slashes frozen in world space; the user wanted them to ride with
  the car. Each live streak now re-anchors every frame to the car's
  position plus its rear/right basis — position only: the direction
  vector (`dirX/dirY/len`) is frozen at emission and never rotates with
  the heading, so a turn carries the slashes along without spinning them
  around the car's own axis. The lateral offset is `side × (half-width
  + 3)`, tying the pair to the car's actual flank — Blaze's half-width
  body gets a narrow pair too. Depth 9 → 10.5: above the cars (10),
  below the dusk veil (11.5), so the slashes read against the body
  instead of hiding under it.
- **Tumbleweeds roll instead of float (§39 fix).** The free spin
  (`rotation += spin × dt`) read as a brush floating along the surface.
  The roll is now tied to distance travelled: rotation rate
  `sign(SUN_WIND.x) × speed / WEED_ROLL_RADIUS` — 9 px, a touch wider
  than the weed's 5 px sprite radius so the brush tumbles rather than
  spins like a coin — matching the wind drift exactly. The seeded
  `spin` field stays in the mulberry32 draw sequence (the fx probe
  recomputes the spawns from it) but no longer drives the rotation.
- **Crash effects render over the cars and scale with car width
  (§39 fix).** `crashBurst` and `blastBurst` moved depth 9 → 11 — at 9
  the whole impact hid under the car body it belonged to. A half-width
  Blaze no longer crashes with the wide full-body burst: new
  `scaleParticleBurst(emitter, k)` multiplies the eased scale op's
  start/end on the main emitter and its halo twin (registered as
  `emitter.haloTwin` by `addHaloTwin`), emits, and restores — particles
  already in flight keep their original size, because `easedValueEmit`
  copies `ops.start/end` into each particle's own data at emit time
  (verified against the Phaser 3.90 source). `crash()` wraps both its
  invulnerable and damage paths plus the blast and the flash;
  `onNetCrash` scales the bystander relay the same way via
  `carHalf(msg.car).hw`.
- **Remote-seat crashes actually register (§5 fix).** Rear-ends and
  T-bones against remote cars often just bounced off: the remote branch
  of `collideCars` cancelled the car's into-box velocity component
  before the state sync left, and the server's hit gate
  (`resolve_contacts` measures closing speed from the reported
  velocity) then saw ~zero approach — no hit relay, no crash, no AI
  damage. The cancel is gone (the 0.65 sliver position push stays, so
  the server still sees the penetration); closing speed is measured
  BEFORE any response — `−(v_rel · escape normal)`, the remote treated
  as stationary because the snapshots carry no vx/vy — and a real
  impact fires the local `crash()` at the box midpoint when
  `max(closing, rel × 0.35) > 80`, mirroring the traffic branch and the
  server's player-vs-AI gate. No local velocity impulse is applied: any
  impulse reported to the server would flip its closing ≤ 0 and blind
  the hit gate again — the server keeps ownership of the remote side,
  fires its own impulse and relays the bump back (`onNetBump`).
  `crash()`'s 0.45 s cooldown keeps the damage single-counted when the
  server's hit relay lands on top.

### Verified

- `tests/fx-noir-probe.spec.js` grew from seventeen tests to eighteen:
  the streak test rewritten against the re-anchored slashes (depth
  10.5, flank-hugging offsets, frozen emission direction surviving a
  quarter-turn, fresh pair trailing the new heading), a tumbleweed
  roll-rate test (rotation = drift / roll radius), and a crash-FX test
  (both bursts at depth 11, the scale op halving and restoring exactly,
  a half-width Blaze emitting half-size particles). The §44 depth check
  now pairs each halo twin with its source emitter's depth instead of a
  hardcoded 9 — the blasts moved to 11.
- Targeted probe 18/18; full suite 109/109 at workers=4; course parity
  9/9.
- `node --check js/cars.js js/main.js tests/fx-noir-probe.spec.js` and
  `python -m py_compile server.py`: clean.

---

## 48. The minimap reads the world silhouette `[x]`

The minimap read as a fixed schematic: the ring was four square rect
overlaps (square corners where the world rounds them), the corner-jump
ramp was invisible, and the fountain plaza was a square band rect where
the world paints a circle. §48 makes the panel mirror the loaded course.

### What changed

- **The ring is one rounded-rect annulus** (`js/hud.js`): when the four
  named ring bands connect at the corners (`ringClosed`), the map fills
  the outer rounded rect with the road colour at the world's own fillet
  radius (`RoadLines.OUTER_R`) and lays the town hole back in with the
  panel's sand at `RoadLines.INNER_R` — one average scale for both axes,
  sub-texel at panel size. Courses whose bands don't connect keep the
  plain per-band rects. (Phaser's `arc()` has no counter-clockwise
  winding, so the hole is a second fill, not a punched path.)
- **Ramp stubs**: every `RAMPS` entry draws as an angled asphalt stub
  diving out of the straight (`t` from `-(RAMPS_HALF_L + 64)` to
  `+RAMPS_HALF_L` on the pad's own axis) with a pale lip line from
  `ROAD_SURFACES.asphalt.line` — sand reads past the lip.
- **Plaza circle**: `PLAZA_R` hoists out of `js/main.js` into
  `js/world.js` as the single source; the world paints the circle and the
  minimap mirrors it instead of the plaza band's square rect (the band is
  skipped in both readers).
- **Single source of truth throughout**: bands, ramps and surfaces all
  come from `roadBands()` / `RAMPS` / `ROAD_SURFACES` — no hardcoded
  diagram. Zero runtime cost (the panel is redrawn from data each frame
  like before), renderer-agnostic, no FBOs/pipelines; the DVFX switch
  never touches it.

### Verified

- `tests/fx-noir-probe.spec.js` gains a pixel probe (invariants 30-31,
  Canvas2D renderer, device-px mapping `UI = canvas / (GAME_WIDTH /
  TEX_SCALE)` with a dot/gate-line clearance retry): sand inside the TL
  corner cut, asphalt on the straights and the ramp stub, sand past the
  lip, pavement 130 world px out on the plaza's east/west axes (past the
  square band's 110 px edge, inside the 150 px circle) and sand at 170.
- Full suite green (110 tests; cannon-probe is the known parallel-load
  flake — passes in isolation).
- Screenshot check: rounded ring corners, sand-coloured town hole, the
  plaza circle and the ramp stub all read on the panel.
- `node --check js/hud.js js/world.js js/main.js` + the probe spec: clean.

---

## 49. AI pathing wedge fixes `[x]`

Two stuck-car reports from the same root family — the aim/avoidance
logic could brake a car to a standstill with no way out — fixed as one
pass across the server traffic brain, its exact client mirrors, and the
kid/assist autopilot. No new assets, no physics change: every fix is an
aim target, a brake floor or a recovery gate.

### What changed

- **Traffic lookahead is cyclic now (the orbit deadlock).** The
  per-band clamped lookahead could not see past a band's end: a corner
  car's aim point sat pinned to the band edge and the car circled the
  corner chasing an aim that could never advance — worse the faster it
  went. `ring_ahead(x, y, dist)` (server.py) / `ringAhead`
  (js/roadgraph.js) project the car onto the cyclic loop polyline and
  advance `dist` px along it in the traffic direction, wrapping corners
  and the loop end, so the aim always points down the road. Mirrored
  exactly; `tools/check-parity.mjs` + `tools/dump-course-state.py` now
  sample both implementations (18 samples, EPS 1e-6).
- **The `adhereBand` latch is gone.** It held a car to its band with
  its own release logic and fought the new aim; continuous arc-length
  aim supersedes it. Kept: the adhesion trigger, the release check
  against the NEAREST band's centerline + canonical direction
  (`lat < 18 && align_err < 0.55 && on-road`), the adhering turn-rate
  bump (2.6 vs 1.9), avoidance zeroed while adhering, the absolute
  adherence speed cap with its diff term and the degenerate-aim guard.
- **Corner braking, both brains.** Approaching a sharp loop node the
  cruise target eases down to 330 px/s over a brake zone of
  `max(240, speed x 1.1 s)` so the turning circle fits inside the
  corner instead of overshooting onto the sand at pace; past the
  corner the cap returns to 1. `AI_CORNER_*` mirrors `TRAF_CORNER_*`.
- **Kid autopilot: phantom closing.** Remote vehicles were scanned
  with `vx = 0, vy = 0`, so a pace-matched lead read as fully stopped:
  the 40 px stopDist floor braked the car to a standstill, the lane
  pass (closing >= 18 px/s) could never arm, and `if (avoided)
  ai.stuck = 0` disabled the recovery — a permanent brake deadlock.
  `aiTrackVehV` now tracks per-proxy velocities (frame-to-frame diff,
  300 px teleport guard, 0.25 lerp); the wedge escapes — reverse,
  re-approach, lane-pass.
- **Kid autopilot: the gate-post pin.** The start-gate/corner stuck
  had the same shape: a gate post (`veh: false`) dead-ahead braked at
  the same floor, but posts never set the wedge flag, so
  `avoided && !wedge` zeroed `ai.stuck` every frame and the recovery
  never fired — reproduced pinned at the G0 posts for 12–20 s at 100%
  pace. With no speed there is no steering authority to funnel around
  the post. The wedge flag is now set for ANY close dead-ahead
  obstacle (`ahead < 70`), so the escalating reverse stays armed; safe
  at speed — a car moving >= 20 px/s resets `ai.stuck` every frame.
- **Lane-pass flank choice measures room, not obstacle count.** The
  count-based tie fell to the road edge when one gate post stood off
  each side of the lead and the pass oscillated post/edge; `lClear` /
  `rClear` now track the nearest crowding obstacle per flank and the
  pass commits to the clearer side.

### Verification

- Wedge repro harness (dedicated :8253/:8254): grid wedge escapes
  (reverse 3.0 s, then moving), corner-lead clean (0 brake-pin, avg
  270 px/s), the 100% GO launch clears the gate in ~2 s and cruises at
  ~290 px/s, 200% pace clean; the traffic repro is clean at
  100/120/150/200% paces.
- `tests/ai-driver-probe.spec.js` 2/2 (gantry-post steer-around and
  off-road recovery unchanged); full suite green at workers=4.
- Course parity 9/9 with the ring-ahead surface; `node --check` on all
  four touched `js/*.js` + `python -m py_compile server.py`: clean.

### Addendum — the pump queue stands in line, and corners hold back (ping-34cafd)

User-reported marshal ping: "AI stuck — stuck hitting each other" — the
fuel-out pileup at the gas pump (BUGS.md). Three stacked failure modes,
instrumented with the `tools/sim-ai.py fuelout` scenario:

- **The busy-hold queue had no shape.** Every queuer held at the same
  stand-off point with no inter-queuer rule, so steering convergence
  fought the 42 px MTV floor into a grinding equilibrium (16.1 s
  continuous contact); cars that arrived before the stop went busy
  held wherever they stood — inside the 130 px merge zone, 32-41 px
  apart — and each exiting car ground through the column; the release
  fired at 260 px from the bay while the mouth sits 388 px out, so the
  next queuer drove head-on down the driveway into the exiting car;
  and the exit car's merge yield counted the parked queuers as loop
  traffic, yielded the 4 s cap, then pushed through them. The queue is
  a real stand-off queue now: when busy, every queuer retargets
  unconditionally to a ranked slot along the approach (rank 0 nearest
  the mouth, `AI_QUEUE_GAP` spacing, `AI_QUEUE_LAT` lateral stagger —
  adjacent slots 52 px apart, clear of the lane-diff window, so a
  stopped follower never sits in the stopped leader's lane;
  `AI_QUEUE_STANDOFF` keeps rank 0 outside `AI_MERGE_R` so the exit's
  merge yield never sees the queue). Cars approach on a distance-scaled
  cap with an `AI_QUEUE_CREEP` crawl floor and an `AI_QUEUE_CONV` servo
  that walks onto the exact slot point before the freeze, so the column
  holds its stagger; a queuer takes a slot the first time it queues and
  keeps it until release; release is rank-gated (the old list-order
  rule let a farther car jump the queue). Cars already inside the merge
  zone back out to a slot. Busy frees only when the exiting car has
  passed the mouth waypoint AND cleared it by `AI_EXIT_CLEAR` (80 px —
  the 90° turn out of the driveway crawls 40-60 px and the next queuer
  needs ~0.7 s to reach the mouth). Queued `to_mech` cars never count
  as busy: a queue must not block itself. Server-only — no
  queue/errand code exists in `js/`.
- **The to_bay crawl could not stop, and could not turn in.** The
  `(d-34)/0.4` stopping-distance law decays faster than the dt·2.5
  speed easing can bleed speed, so hot arrivals punched through the
  ring at 100-150 px/s; and at ~100 px/s the ~53 px turn radius exceeds
  a ~50 px slot distance, so a car well off its slot's nose orbited it
  tangentially forever (measured: 6 s at 48-57 px, released mid-turn
  with the wrong heading). Fixes: a tangential-capture guard halves the
  crawl cap when the slot is well off the nose (the radius shrinks
  below the slot distance and the car turns in; a straight approach
  carries err ~0 and is unaffected), the to_bay unlock curve ramps 0.8
  → 1.0 with alignment instead of a step, the dwell pre-aligns to the
  mouth bearing (`face`) before freezing, and a coast-bite cuts the
  throttle once the remaining coast (v/2.5·0.9) lands inside the ring —
  the hard-stop branch owns the end state instead of a creep-cycle.
- **"Cars hitting each other" on the road: lane compression at sharp
  nodes.** Approaching a sharp waypoint the aims of both lanes converge
  on the on-centerline node, which compresses the lane separation from
  2·`AI_LANE_OFF` (52 px) to ~43 px — barely above the 42 px contact
  floor (traced: a0/a2 entered the zone at d 52.8 and were at 41.8
  0.35 s later, then crawled the corner together for 1.9 s). Two levers:
  the position-centric follow-drag window is role-based now — a car
  ahead that is FASTER than me is overtaking, not leading, and must not
  brake me (`and speed <= ai["speed"]`; without it, braking for the
  slower car held it in the fast car's merge path for the whole pass) —
  and a corner approach hold (`AI_CORNER_HOLD_DIST` 270 px): inside the
  radius of a sharp node, ANY slower leader ahead (any lane, within the
  120 px check cap) drags this car at `clamp((dist-16)/96, 0.35, 1.0)`
  — the fast car trails the leader through the corner and re-passes on
  the following straight, where the lanes are back at full separation.
  The hold applies only to on-ring cars (the frame-None car-follow
  branch returns first), so errand/queue cars are unaffected. Both
  mirrored exactly in `js/cars.js` `updateTraffic`.
- **The fuelout repro itself was partly lying.** Its 18 px lateral
  spawn step put every adjacent pair at 39.4 px — inside the 42 px
  floor at t=0 — so the run opened with a spawn crush; the step is 27 px
  now (44 px pairs) and all four cars spawn at the uniform
  `0.8 · min(cruise)` speed, so the scenario measures the queue, not
  its own placement.

Verification: fuelout 120 s exit 0 verdict ok — contact 16.1 → 0.42 s,
fuel starvation 32.9 → 29.0 s (cap 30), block 16.3 → 2.6 s, crush 1; a
132 s lockstep replay holds every pair under 0.5 s (worst a0~a2 0.25 s,
was 1.87 s). Untouched scenarios unchanged at their baseline reds
(damaged contact 1.48 → 0.57 s, convoy's spawn-bunching transient now
lengthens under the hold — both pre-existing failures, verdicts
unchanged; patrol green at 0.48 s). Parity 17/17.

---

## 50. Netcode rework: server-authoritative simulation `[x]`

The root problem behind the §47/§49 scar family is authority ambiguity:
two simulations (JS client, Python server) each own a piece of the truth —
the client simulates its own car and reports x/y/vx/vy/gauges at ~20 Hz,
the server mirrors the report and owns AI + contacts — and every
disagreement between the two becomes a visible bug (§47 velocity-cancel
blinded the hit gate; §49 phantom closing read `vx = 0` for every remote).
The rework ends the split: **the server is the sole simulation authority
for every car**, and clients become input capture + renderer.

### Settled design (grilled 2026-12-17, all 15 questions answered)

- **Server-authoritative movement (option a).** The server owns ALL
  motion, collisions, crashes, gauges (fuel/damage/boost) and abilities
  (activation, cooldowns, effects) for players AND AI. Clients capture
  input and render; their gauges are display-only mirrors.
- **No prediction, no rollback, no reconciliation.** Clients stream the
  full resolved input state every frame (~60 Hz); the server applies the
  latest input per tick. "No prediction" is near status quo — today the
  client simulates and the server mirrors; the change flips who simulates.
- **60 Hz tick** (up from 30): `TICK_HZ = 60`.
- **Pure interpolation for every car, local included.** No extrapolation
  anywhere. The local seat's rendered car comes from the same snapshot
  path remotes already use (easing toward the latest server state);
  the server broadcasts native `vx`/`vy`, subsuming the §49 velocity
  fixes (and obsoleting `aiTrackVehV` frame-diffing).
- **Hard flip, straight to authority.** No transitional vx/vy stage, no
  feature flag, no fallback: the online client-sim path is deleted in one
  cut. The physics parity gate is the only safety net.
- **Physics fidelity is a hard gate.** The full JS player physics
  (drift, terrain grip, ramp flight, fuel/damage speed tax, knock gkx/gky,
  phasing, boulder charge, cannon, gust, silk, nitro, flight) ports to
  Python faithfully; `tools/check-parity.mjs` grows a trajectory-diff
  mode (same recorded input stream, both sides, per-tick state compare)
  and must be green before the flip lands.
- **Assist behaviors stay client-side as input generators.** Kid
  autopilot, assistant driver and the staging convoy keep producing
  commands locally — they are streamed like key presses, never
  simulated server-side.
- **Offline is untouched.** The JS sim path remains the offline world's
  authority; the two implementations never run together online.
- **LAN-only, no threat model.** A trusted family LAN: the input protocol
  is for consistency, not security (no anti-cheat, no rate policing
  beyond existing sanity clamps).

### What changes

- **Protocol.** New `t: 'input'` message (throttle/steer/handbrake/boost/
  ability + analog axes + aiCmd override + flags) replaces the ~20 Hz
  `t: 'state'` send for online play; the server stores the latest input
  per player and applies it on every tick. Snapshots gain native
  `vx`/`vy`, full gauges, ability/phase/fly state and projectile rows;
  `blast`/`shot` become server-emitted instead of client-relayed.
- **Server world geometry.** `_course_ldtk()` additionally parses the
  buildings layer and ramp angles; `Course` derives gate posts (mirror of
  `gatePostsFor`). Parity diffs buildings/ramps/posts like the rest.
- **Car stats are shared constants.** `tools/dump-car-roster.mjs` grows
  the full physics stats (maxSpeed/accel/grip/turn/fuelDrain/damageMult/
  sandSpeed/sandGrip/boostRegen/ability/half) — `npm run check:roster`
  already fails on drift, so the manifest stays the single source.
- **`sim.py`** — new module: the Python port of the player physics +
  collision stack + gauges + abilities + interactions (refuel/repair/
  food/tow are server-arbitrated now) + projectiles.
- **Client.** `net.js` gains `sendInput`; `main.js` online mode drops
  `updatePlayer`/`collideLocals`/`updateProjectiles`/`updateTraffic`/
  `handleInteractions` for the sim (offline keeps them); `remote.js`
  interpolation becomes the single rendering path for ALL cars;
  `cars.js` loses its online-only branches (§47 local sliver push,
  §49 velocity diffing) while the offline sim stays byte-identical.

### Execution order

1. Roster manifest: full physics stats → regenerate `roster.json`.
2. Server geometry: buildings + ramp angles + derived gate posts,
   parity-expanded.
3. `sim.py` physics port, driven headlessly by a recorded input stream.
4. Parity trajectory gate green on every registered course.
5. Server integration: 60 Hz tick, `input` handling, snapshot expansion,
   server-emitted events, marshal dock on server-owned gauges.
6. Client hard flip: input streaming + interpolation-only rendering.
7. Probe suite updated to the new protocol; two-tab flip probe; full
   suite green.

---

## 51. MCP live-race debug + incident reporting `[x]`

The §50 flip made the server the sole simulation authority — every car's
truth now lives in one process — but when a driver reported "my car is
stuck", debugging still meant eyeballing a screen. This adds a read-mostly
debug surface on top of the server's own state and hands it to AI agents:
an authenticated HTTP `/api/debug/*` API, a `dvctl` CLI, an `dvdebug` MCP
stdio server, and a marshal **ping** flow where one map click makes the
server record evidence by itself, so an agent can pull it later and file a
bug report without being asked to watch.

### What changed

- **`race_debug.py` (new):** the debug module — per-room ring buffers
  (state / input / contacts / events), a ranked diagnosis of 12 stuck
  reasons (`no_input` ranks first and reads as a network problem), recovery
  `act` (dry-run by default, idempotency keys, before/after audit rows,
  race fields never touched — replay-verified), incident `capture` with
  token redaction, and the ping surface (pre-snapshot + bounded native
  watch; the 8 most recent pings kept; evidence pulled read-only).
- **`server.py`:** ten `/api/debug/*` HTTP routes behind a Bearer token
  (`DV_DEBUG_TOKEN`; unset = generated + printed at boot, blank = surface
  disabled), loopback-only by default (`DV_DEBUG_ALLOW_LAN=1` opts in);
  `cmd: 'ping'` on the admin WS channel; watch accrual in the tick loop.
  The boot banner is the only place a token ever appears.
- **Writes are gated three ways:** `DV_DEBUG_WRITE=1` to apply anything
  (previews always work); `confirm: true` for kick / race start /
  control-mode restart; `DV_DEBUG_REPORT=1` for publishing a GitHub issue
  (through `gh --body-file` — the body never rides a command line).
  `incidents/` is gitignored; tokens never enter incidents, drafts, or gh
  invocations.
- **Marshal panel:** PING SPOT button + note input — pick the mode, click
  the map, and the server snapshots nearby actors immediately and accrues
  rows around the spot for a bounded window (`DV_PING_WATCH_S` default 30 s,
  `DV_PING_RADIUS` 300, ≤1800 rows/ping). Recording is native: evidence
  accrues with no agent connected.
- **Report sinks:** `file_local_report` writes the full evidence report
  into the tracked `reports/` dir + a one-line stub in BUGS.md's `## Open`
  (idempotent re-file); files land uncommitted. GitHub filing stays
  confirm-gated.
- **`tools/dvctl.mjs` + `tools/mcp-debug-server.mjs`:** the CLI and the
  18-tool MCP adapter (9 read / 8 write / 1 report); gated-out and unknown
  tool names answer with one identical message so the gates can't be
  probed; `opencode.jsonc` registers `dvdebug` project-local.
- **Regression fixed en route:** the §50 hard flip's `if (local.net)` guard
  skipped physics for offline seats (`local.net` exists but is not joined) —
  now `local.net.joined`; the collision probes caught it.

### Verified

- `tests/debug-mcp-probe.spec.js` (12 probes, green twice in a row): auth
  (no/wrong token 401, the boot-generated one 200; blank `DV_DEBUG_TOKEN`
  disables the surface with 403), gates-closed (previews work, applies + gh
  filing refuse), view-vs-render parity on a live room, `no_input` first
  with a network hint, wall-stuck diagnosis → dry-run → applied recovery →
  idempotent replay with race fields unchanged, race-aware recovery under
  the confirm gates, ping → validation → native watch accrual → evidence
  pull → local report + BUGS.md stub + idempotent re-file + watch seal,
  incidents (draft is a read tool; publishing needs confirm + the report
  gate; the mock gh gets `--body-file`), kick confirm gate, dvctl dry-run
  default, MCP gate-aware tool listing + JSON-RPC calls.
- The probe owns four gate-variant servers (:8256–:8259, spawned directly
  via child_process — `startDedicatedServer` reuses healthy orphans and an
  orphan keeps the env it was born with), a mock `gh` first on PATH,
  private sinks for every capture, and a copy of BUGS.md — the repo's own
  log is never touched.

---

## 52. Marshal car swap — change a driver's car from the dock `[x]`

The marshal dock can teleport, refuel, repair, re-drive and start/stop modes,
but it cannot hand a driver a different car. Cars change only two ways today:
at join (`server.py:5400-5403` picks the seat's car from the join message,
falling back to Comet) or at the mechanic's booth — and the booth is gated
inside the sim on `nearMech and speed <= 45` (`tools/sim.py:1448` →
`switch_car`, `tools/sim.py:985`). A driver who burns out of fuel far from
the booth, or whose car is wedged somewhere the booth can't help, has no
marshal-side remedy. This adds one admin command — `car` — that swaps a
target's car from anywhere, plus a CAR row in the dock's TARGET section.

### Server (`server.py`)

- **Whitelist:** `"car"` joins the cmd tuple (`server.py:2821-2822`).
- **Handler:** a new `if cmd == "car":` block in the same chain, placed after
  the target lookup (`server.py:2947-2954`) and styled on `set`
  (`server.py:2972-3013`):
  1. Validate `data.get("car")` is a string in `VALID_CARS` (`server.py:1805`,
     derived from the checked-in `_ROSTER_MANIFEST` — `server.py:85-87`),
     else `admin_error "admin: unknown car"`.
  2. Resolve the seat's sim Local (`self._get_sim_local(target)`,
     `server.py:2266`); every joined seat has one (`add_player` syncs it), so
     the guard is belt-and-braces: with no Local, write the `Player` mirror
     (`target.car = key`) and let the next `_sync_player_to_sim` pick it up
     (`server.py:2251`).
  3. Map the key to its roster index (`self._sim_car_index`, `server.py:2259`
     — safe after step 1, whose fallback-0 path can't fire) and call
     `self.simmod.switch_car(self.sim_scene, loc, idx)` — the same call the
     sim's own mechanic gate makes. `switch_car` (`tools/sim.py:985-998`)
     returns `False` for a same-car or out-of-range index; treat same-car as
     a no-op ack (see Edge cases), not an error.
  4. Relay: `admin_note` to the target ("the marshals swapped your car to
     <Name>") + `admin_ack {action:'car', target, car}` to the marshal +
     `[admin] CAR` console log — the `set` pattern minus `admin_apply` (the
     client's `admin_apply` applier only reads finite fuel/damage/boost/x/y
     fields — `js/main.js:1716-1733` — so a car payload would be inert; the
     snapshot carries the real change instead).
- **No propagation work:** the tick loop mirrors `player.car = sim_car.key`
  and the per-car gauges every tick (`server.py:4536-4544`), the snapshot row
  carries `info.car` to every client, and the client already runs `switchCar`
  + `DustTouch.syncCycleLabel()` on a car change for every seat — remote and
  local alike (`js/remote.js:203-220`). The marshal's own seat swaps through
  the identical path.
- **No sim change, no parity impact:** `switch_car` already exists
  server-side and mirrors the client twin (`js/cars.js:320-342`) field for
  field.

### Dock UI (`index.html` + `js/admin.js`)

- **`index.html`:** one new `ad-trow` in the TARGET section, mirroring the
  DRIVER row (`index.html:1069-1078`): `<label for="adCar">CAR</label>` +
  `<select id="adCar">` + `<button id="adCarApply">SWAP</button>`, with a
  one-line `ad-hint` ("works from anywhere — no mechanic booth trip").
- **`js/admin.js`:** `els.car` / `els.carApply` in the els map
  (`js/admin.js:35-47`); options populated from the `ROSTER` global
  (`js/cars.js:11` — key + name; a top-level classic-script const is visible
  across scripts, as `js/net.js:23` already relies on) at unlock, so the list
  can never drift from the roster manifest; click handler styled on
  `els.autopilot` (`js/admin.js:318-321`): guard `targetId`, then
  `cmdFor(targetId, 'car', { car: els.car.value })`.
- **Select follows the target:** when the selected row changes, set the
  select to the target's current car (`rowHtml` already renders it —
  `js/admin.js:155,160`); a swap's ack refreshes it. The row list's in-place
  refresh (`js/admin.js:215-229`) then shows the new car key on the next
  snapshot round-trip.

### Edge cases / decisions

- **Any mode, any speed, any phase:** the marshal bypasses the sim's
  `nearMech and speed <= 45` booth gate by design — the same authority
  teleport/repair already carry. Stage/countdown swaps are harmless: position
  and velocity are untouched, only the car identity changes.
- **Ability state clears with the swap:** `switch_car` zeroes
  `abilityActive/abilityCd/abilityCdMax/flying/chargeGrace/towTimer/
  outOfFuelShown` (`tools/sim.py:990-998`) — a charging Boulder's CHARGE
  ends, a flying Blaze drops, no stale cooldown leaks into the new car. The
  tag mode's Boulder-charge refusal (`server.py:1910-1911`, pair logic
  `server.py:4268-4280`) is collision-arbitration only and is untouched: the
  admin command never routes through the tag role-swap path
  (`server.py:4278-4282`), and `self.it` stays as-is.
- **Fuel/damage need no carry-over:** the gauges live per-car on the sim
  roster entries (`server.py:2252-2257`) — each car keeps its own fuel and
  damage across every swap. A fuel-out driver swapping into a fresh Comet is
  the headline rescue, and it costs nothing extra.
- **Same-car request:** `switch_car` returns `False` → ack with a note, no
  error, no state change.
- **Unknown target / bad key:** the existing `admin_error` paths
  (`server.py:2950-2954`) and step 1's validation cover both; nothing mutates
  on refusal.
- **Out of scope:** no new press-queue semantics (the car1–car6 booth presses
  stay gated in-sim), no geometry/constants touched, `records.json` untouched.

### Test plan

- **`tests/admin-probe.spec.js`** (dedicated :8240 world; existing harness —
  `ensureDock`, `joinGame`, `nextAck`):
  1. Happy path: marshal unlocks, picks a target, sends
     `{t:'admin', cmd:'car', target, car:'car_blaze'}` → `admin_ack
     action:'car'` → the target's snapshot car becomes `car_blaze` and the
     gauges follow the new car's per-car fuel/damage.
  2. Invalid key (`'car_nope'`) → `admin_error`, car unchanged.
  3. Same-car request → ack/no-op, car unchanged, no crash.
  4. Unknown target → `admin_error "no such player"` (existing pattern).
  5. Mid-race: START race from the dock, swap during stage, assert the seat
     keeps its position and the car key changed (and the stage-grace work —
     the paused claim above — is not disturbed by it).

  (Shipped shape, commit 046cf66: cases 1 and 3 drive the real UI — the CAR
  select + SWAP click — not raw sends, so the populate/follow/ack wiring is
  covered too; the mid-race case waits for the convoy car to park on its
  grid slot before measuring "position kept"; the invalid-key probe uses
  `'car_hover'`.)
- **Gates:** `tools/check-parity.mjs` (expect 17/17 untouched — no sim code
  touched), full Playwright suite, `node --check js/admin.js`,
  `python -m py_compile server.py`.
- **Live:** marshal dock on :8000 — swap a test seat, watch the sprite,
  ability HUD and cycle label follow; the user's active session is never
  disrupted (probes run on dedicated ports).

### Rollout

1. `server.py`: whitelist + handler.
2. `index.html`: CAR row in the TARGET section.
3. `js/admin.js`: els + populate + handler + select-follows-target.
4. `tests/admin-probe.spec.js` extension + gates, then the usual commit
   pattern (feature commit with the claim row in progress, docs commit
   flipping it to shipped).

---

## 53. Dance-mode steering — the floor stops greasing `[x]`

User report (2026-12-18): dance mode "makes the car turn really fast" —
steering should not be affected. §14 designed a 2.5× turn-rate multiplier as
part of the party's handling-loosening package ("cars pivot like dance-floor
spins" — PLAN.md:1404-1406), stacking on top of the speed-dull recovery, the
brake-slide bonus and the handbrake pivot, so a dancer corners like a
different car. The ask: while the party is up, steering behaves exactly as in
free roam.

### The change (mirror pair — parity rule)

- **`js/cars.js:668-671`:** drop the `* (dancing ? 2.5 : 1)` factor from
  `turnMul` — the silk / brake-slide / handbrake factors stay untouched.
- **`tools/sim.py:1212-1215`:** drop the `* (2.5 if dancing else 1.0)`
  mirror. Both layers move together; `tools/check-parity.mjs` has no dance
  reference (verified), but the parity rule still applies.
- The `dancing` flag (`js/cars.js:453`, `tools/sim.py:1060`) stays — it still
  gates the two other party effects (below).
- Comment updates: `js/cars.js:449-452` (the DANCE block — "turn rate climbs
  2.5x" comes out), `js/cars.js:665-666` ("DANCE (§14) adds its own 2.5x on
  top: the floor is greased" comes out). No server or UI text mentions the
  multiplier (verified: no `2.5x`/`×2.5` outside cars.js's two comments).

### What stays (decision)

The other two §14 handling effects are not steering and stay:

- the sand-penalty lift (`js/cars.js:506`, `tools/sim.py:1089`), and
- the damage top-speed cap being skipped (`js/cars.js:513-514`,
  `tools/sim.py:1093`).

The complaint is turning only, and "everyone drives on dirt at max speed" is
the §14 party identity the probe's speed assertions prove
(`dance-probe.spec.js:339,371`). Removing the whole handling package would be
a bigger design change than asked — recorded as the alternative, rejected.
AI traffic is untouched either way (`dancing` is read only in
`updatePlayer`); abilities and the fuel errand unchanged.

### Probe + docs

- **`tests/dance-probe.spec.js`:** the turn assertion flips from "greased" to
  "parity" — `danceTurn / plainTurn > 1.5` (`:372`) becomes a two-sided
  window (~0.9-1.1): the same car on the same sand at the same seed carves
  the same heading delta with and without the party. That holds because the
  steer-hold charge saturates by ~0.75 s and both runs sit past the 90 px/s
  dull knee (dance climbs toward the ~300 sand terminal, plain settles near
  the 192.5 sand cap), so the speed term of `turnMul` saturates at 1.0 in
  both. Comments at `:248-252` ("the only difference between dance and
  no-dance is the 2.5x turn multiplier") and `:367-370` updated; the speed
  assertions stay.
- **PLAN.md §14:** the design bullet (:1404-1406), the as-built handling
  bullet (:1451-1454) and the probe line (:1457) annotated the same way the
  steering tuning annotated §4 — the multiplier recorded as removed by user
  ask (2026-12-18, §53).

### Gates

- `tools/check-parity.mjs` (expect 17/17 — the factor leaves both layers in
  one commit).
- Full Playwright suite (dance-probe green on the flipped assertion; the five
  baseline reds excepted).
- `node --check js/cars.js`, `python -m py_compile tools/sim.py`.
- Live: start dance from the fountain, hold left at speed — the carve matches
  free roam.

### Rollout

1. `js/cars.js` + `tools/sim.py`: factor + comments out (one feature commit).
2. `tests/dance-probe.spec.js`: assertion flip + comment updates.
3. `PLAN.md` §14 annotations.
4. Gates, then the usual commit pattern (feature commit with the claim row in
   progress, docs commit flipping it to shipped).

### As built (2026-12-18)

Shipped as planned: the factor and its comments are out of both layers in one
feature commit, the probe assertion now reads the two-sided 0.9-1.1 window —
measured in-window standalone (20.4 s) and in-suite — and §14 carries the
annotations. Gates: parity 17/17; node/py checks clean; full suite 122 passed
/ 7 failed at workers=4 in 2.8 m — the five baseline reds, start-grace test 3
(the paused stage-grace WIP, deliberately uncommitted), and a
debug-mcp-probe:662 contention flake that is 12/12 green standalone.

---

## 54. One-touch service — a button sends the AI to the shop `[x]`

**Motivation (user ask 2026-12-18):** a kid presses one button and the AI
drives their car to the shop and fills the tank. Two halves: **(a)** the
button + errand — today the autopilot only services itself once fuel or
damage crosses a threshold (`AI_FUEL_TRIGGER = 0.22` /
`AI_DMG_TRIGGER = 0.30`, `js/autopilot.js:54-55`), so a kid waits for a
near-empty tank before anything happens; **(b)** hardening the refuel leg —
live play reports the AI is *still flaky at filling up with gas*.

**What exists (§4 foundation):** per-seat drive modes
(`localStorage.dv_handling`, `DustHandling.setMode/mode`), full autopilot in
kid mode (`js/autopilot.js`), road-graph routing (`AI_GRAPH`, directed BFS),
service stops from the graph's service nodes (GAS → refuel, MECH → repair;
`js/world.js:345-346` = `server.py:325-326`), interact-point fallbacks (gas
1300,806 r64 / mechanic 1300,1592 r68 — `js/world.js:269-270`), and a
refuel/repair state machine: graduated approach caps (110/60/24 px/s), a
coast-to-stop final approach inside 34 px, interact hold, done at
`fuel >= 0.999` (`js/autopilot.js:557-571`), plus the out-of-fuel tow path
(`:431-446`). The sim's pump gate: within the 64 px radius, speed ≤ 45,
holding interact → +0.55 fuel/s (`tools/sim.py:1456-1467`).

### Button + request plumbing

- **New one-shot action `service`** (`js/keys.js:11-28`): rides the press
  queue like car1-6/interactAlt (`consumePress`/`onEdge`, `js/keys.js:6-9`);
  default seat 0 `KeyG` (free — seat 0 never binds G; seat 1's ability owns
  G there), seat 1 `KeyV`, group 'World & Cars', label "Service (auto-drive
  to shop)". Rebindable like every other action.
- **Touch:** one more per-seat button beside CYCLE — `index.html`
  `#tcTop`/`#tcTop2` clusters, `<button data-touch="service">SERVICE</button>`
  (the CYCLE pattern at `index.html:1129-1134`); `js/touch.js` `bindTap`
  feeds the same virtual action (`js/touch.js:452-466`), so keyboard and
  touch share one code path. The edit-mode drag layout
  (`#touchUI.editing [data-touch]`) picks it up for free.
- **Rebind requirement (user, 2026-12-18): every button path of this
  errand must have a rebind option in the CONTROLS panel** — no
  hardcoded-only controls. The `service` action therefore gets its own
  panel row in the 'World & Cars' group (`renderBindsPanel`,
  `js/keys.js:546-596`): keyboard capture cell + pad capture cell
  (`padBindCell`), swap-on-conflict assignment, per-seat, covered by
  RESET DEFAULTS. The pad cell defaults unbound — the `defaultPadBinds`
  loop gives every KEYBOARD_ACTIONS entry a cell, `-1` = unbound but
  rebindable (same contract as car1-6). The touch SERVICE button fires
  that same `service` action through the virtual press queue, so key,
  pad button and thumb tap all resolve to the one request; the panel row
  is the single source of truth for the key/pad binds.
- **Consumption:** `main.js` polls `inp.pressed('service')` per seat each
  frame → `DustAutopilot.requestService(seat)` — a module-level per-seat
  pending record (`seat → {steps, t}`) in `js/autopilot.js`, deliberately
  **outside** `local.ai` so an admin teleport (which nulls `local.ai` to
  reset autopilot state, `tests/ai-driver-probe.spec.js:110-112`) can't eat
  the request. No new wire message: the errand is client-side like the rest
  of the autopilot; the server sees only ordinary inputs.

### Errand design

- **Request semantics:** one pending request per seat. Consumed when the car
  is mobile (patrol/transit, past stage/countdown — during stage/countdown
  the request stays pending until GO). While already mid-errand the tap is a
  no-op (the car is already on its way) — and the same no-op covers the
  autopilot's *own* threshold-driven service trip (`ai.mode` already
  'refuel'/'repair'/'transit' toward a service stop, `js/autopilot.js:454-476`):
  the car is already going, so the tap adds nothing. `fuel <= 0` keeps its
  existing priority: the tow path owns the car; the request waits for the tow
  drop.
- **Errand shape — full service:** damage > `AI_DMG_TRIGGER` → MECH first
  (repair), then GAS (refuel); otherwise straight to GAS. One tap covers
  "drive to the mechanic and fill up" — the user's phrasing — and a damaged
  car that skipped the shop would arrive leaking at the pump. Implementation:
  the request sets `ai.svc = ['mech', 'gas']` (or `['gas']`); each completed
  stop pops the queue (`js/autopilot.js:533-556`'s done branch routes to the
  next queued goal instead of patrol); an empty queue ends the errand. Queue
  legs are filtered against the stops the course actually carries
  (`AI_GRAPH.serviceNode(...)` null → that leg is dropped, so a pump-only
  course runs `['gas']`, never a route to a MECH that doesn't exist); if no
  leg survives, the errand never starts.
- **Mode gating:** kid mode runs the full errand; assist mode routes (AI
  steering) and holds interact at the stop while the player keeps gas/brake
  (the §4 assist-service behaviour, `js/autopilot.js:388-390`); manual mode
  leaves the button inert with a hint to the CONTROLS panel. A course without
  a pump/shop never triggers the errand (`aiServiceStop` → null,
  `js/autopilot.js:47-52`).
- **Feedback:** a one-line note on request ("On our way to the shop" /
  "Heading to the pump") via the HUD popup text (`hud.popupText`,
  `js/hud.js:233`); at the stop the sim's own prompts take over (REFUELING...
  / REPAIRING..., `tools/sim.py:1463,1503`). The SERVICE button shows a
  pressed/disabled look while an errand is pending or running, so the kid
  gets visible confirmation.

### Refuel reliability hardening (the flaky-fill fixes)

Code-grounded failure modes in the current refuel leg, all `js/autopilot.js`
unless noted:

1. **Interact-hold dead zone (5-8 px/s creep).** The final approach brakes
   when `speed > 5` (`:562-564`) but only holds interact when `speed < 8` —
   a car creeping through that band (pushed by a queue, bumped by traffic,
   on a slope) brakes *without* holding interact and drifts through the bay.
   Fix: **latch the stop sequence once `d < 34`** — brake/handbrake until
   `speed < 1`, then hold interact with hysteresis (release only when fuel is
   full or the car moves > 10 px/s again). The 60 px early interact (`:569`)
   stays, but only inside the latched state.
2. **Overshoot into the bay.** The graduated caps + the -0.4 brake coast can
   overshoot the stop point on a slope or when pushed; today the recovery is
   just re-approach (orbiting). Fix: the latch's handbrake holds the car at
   the point; an overshoot past 60 px backs out and re-approaches once before
   the leg is declared blocked.
3. **Occupied-bay loop.** The 64 px pump radius effectively fits one car; a
   stalled occupant (player or AI) means the AI wedges on it, stuck-recovery
   backs out, re-plans to the same goal → wedge/back-out loop (the same shape
   as the 2026-12-10 showroom wedge, `:542-553`). Fix: approach-leg blocked
   detection (the stuck counter, or 8 s without progress toward the stop
   point) → **wait at distance ~150 px back along the approach axis**,
   mirroring the server AI's queue standoff (`AI_QUEUE_STANDOFF`,
   `server.py:1068`), retrying; bay still occupied after 30 s → give up
   (patrol + "Pump is busy" note); the fuel threshold re-triggers the errand
   later. Same treatment for MECH.
4. **Assist interplay (no code change):** the sim's speed ≤ 45 gate
   (`tools/sim.py:1457`) keeps refuelling correct while the player brakes;
   the latch only arms in kid mode.
5. **Tow hand-off:** fuel ≤ 0 mid-errand → tow mode (`:431-446`) teleports to
   the pump; the refuel finishes in place — the `ai.svc` queue survives the
   tow (cleared only on completion or give-up). Ordering: the tow's own
   in-place refuel (`ai.mode = 'refuel'` on the position jump, `:499-506`)
   runs first; the done branch then resumes the remaining queue — a surviving
   `['mech','gas']` continues to MECH after the in-place fill.

### Edge cases / decisions

- **Any phase, no grace interaction:** the errand works in free roam and
  during races (the autopilot already patrols while a race is up); during
  stage/countdown the request simply waits for GO — it never moves the car
  on its own, so the stage-grace work is untouched.
- **Race cost:** leaving the course mid-race to refuel costs the race —
  allowed, same as today's automatic errands (the sim has no penalty).
- **Perfect-car tap drives anyway (user decision 2026-12-18):** SERVICE on a
  full, undamaged car still queues `['gas']` and makes the trip — the button
  always behaves identically, no special-cased refusal. The pump's own
  TANK IS FULL prompt shows and the done branch ends the errand at once.
- **No server change, no parity impact:** client input generation only; the
  sim's pump/shop gates, rates and prompts are untouched. Parity stays 17/17.

### Test plan

- **`tests/service-probe.spec.js`** (new; dedicated server on a fresh port
  ~8252, the `ai-driver-probe` harness — `joinGame` / `adminLogin` /
  `adminTeleport` with speed kick + `local.ai = null` reset,
  `DustHandling.setMode(0, 'kid')`):
  1. Happy path: low-fuel car placed on the loop, press SERVICE (keyboard
     `KeyG` and the touch button) → the car leaves patrol, stops within 34 px
     of the GAS stop, fuel climbs to ≥ 0.999, then it resumes patrol.
  2. Damaged + low fuel → MECH first (damage → ≤ 0.004), then GAS.
  3. Request during stage/countdown (race started from the dock) → held,
     consumed at GO.
  4. Request while already refuelling → no-op, no re-route.
  5. Occupied bay: a second car parked inside the pump radius → the requester
     waits at distance and refuels once the bay clears; assert no
     wedge/back-out oscillation around the bay (position variance bound).
  6. Manual mode: request leaves the car alone (inert button).
  7. Rebind: the CONTROLS panel renders the service row (keyboard + pad
     cells); rebinding `service` to another key fires the errand on the
     new key (white-box `_assign` + press).
- **Gates:** `tools/check-parity.mjs` (17/17 — no sim code touched), full
  Playwright suite (the five baseline reds excepted), `node --check` on every
  changed js, live check on :8000 at the next restart (probes never disrupt
  the user's active session — dedicated ports only).

### Rollout

1. `js/keys.js` + `index.html` + `js/touch.js`: action, SERVICE button, tap
   wiring.
2. `js/main.js`: press-queue consumption → `DustAutopilot.requestService`.
3. `js/autopilot.js`: request consumption, `ai.svc` queue, stop latch +
   hysteresis, occupied-bay wait/give-up, notes.
4. Probe + gates, then the usual commit pattern (feature commit with the
   claim row in progress, docs commit flipping it to shipped).

---

## 55. Control-set assignment — a seat picks its input device `[x]`

User decision (2026-12-18): §29's press-to-claim gamepad model goes — a pad
should not grab whichever seat the allocator hands it on first press. Each
seat declares its input device at login (KEYBOARD or GAMEPAD), and a GAMEPAD
seat is driven only by the controller assigned to it in CONTROLS. Unassigned
pads do nothing (a toast points at CONTROLS); there is no press-to-claim
fallback and no persisted pairing.

### Design

- **Per-seat device mode (`js/keys.js`):** `KeybindManager` gains an
  in-memory `deviceMode` pair — `'keyboard'` (default) or `'gamepad'`, per
  seat, with `deviceMode(seat)` / `setDeviceMode(seat, mode)`. Session-only:
  nothing is written to localStorage, a reload goes back to keyboard, and the
  join overlay (which reappears after a reload) is where it is set.
- **Keyboard gating:** `isDown(playerIdx, action)` keeps its two paths
  separate — the virtual path (touch/pad feeds) is untouched, the physical
  `keyState[bind.code]` path counts only while the seat's mode is
  `'keyboard'`. `_handleKeyDown` skips press-queueing for gamepad-mode seats
  so ability/car-key one-shots can't leak in either. `keyState` itself stays
  raw and global — gating happens at read time, so flipping the mode mid-game
  never leaves stale held state behind.
- **Assignment replaces claim (`js/gamepad.js`):** `claim()` and the
  `anyInput → claim` branch are removed. The pad→seat map is now fed by an
  explicit assignment set from CONTROLS (session-only, in-memory; the pad
  bind table keeps persisting as §29 built it). Feed rule: a pad drives a
  seat only when that seat's assignment names the pad's index AND the seat's
  device mode is `'gamepad'` — a keyboard-mode seat ignores pads entirely,
  even an assigned one. An unassigned pad with input raises the toast
  `'GAMEPAD N — ASSIGN IT IN CONTROLS'` (rate-limited per pad); no seat is
  ever taken by a stray press. Disconnect drops the pad's holds as today and
  clears the assignment pointing at it — a reconnecting pad must be
  reassigned (no sticky pairing). `padListening` rebind capture and the
  panel/dock input-ownership hold-drop are unchanged.
- **CONTROLS panel (`js/keys.js`):** a `GAMEPAD ASSIGNMENT` group after the
  pad binds — per seat, a row cycling the assignment through the currently
  connected pads ('—' → GAMEPAD 1 → GAMEPAD 2 → … → '—'), re-rendering on
  each click. RESET DEFAULTS clears the assignments alongside the binds.
  The panel's per-seat tabs scope the row like every other setting.
- **Login toggle (`index.html` + `js/net.js`):** an `INPUT DEVICE` row in
  the join form — one toggle per seat (the seat-2 toggle lives inside
  `p2Row`, shown/hidden with the seat count like the P2 name row). The
  button shows the current mode and cycles KEYBOARD ↔ GAMEPAD, writing
  straight into `DustKeys.setDeviceMode`. Offline mode gets the same toggle
  for free (device mode is seat state, not connection state).
- **Touch stays automatic:** the touch overlay keeps feeding the virtual map
  regardless of device mode (§3/§23 untouched) — a seat can have thumbs and
  a declared device at once, same merged-virtual corner §29 already accepts
  for pad+touch.

### Edge cases / decisions

- **Assignment is session-only (user decision 2026-12-18):** the wiring of
  controllers to seats is a per-session decision; the button map is the
  per-seat setting that persists. Nothing about pairing survives a reload.
- **Mode wins over assignment:** a seat set to KEYBOARD drives off the
  keyboard even if a pad is assigned to it — the declaration picked at login
  is the contract.
- **Gamepad-mode seat with no pad assigned:** the car is simply still; pad
  presses toast the CONTROLS hint. There is no silent fallback to keyboard
  (the seat declared otherwise) and no automatic seat grab.
- **Two pads, one seat:** only the assigned pad feeds; the other is unassigned
  and toasts on input. Two seats each get their own assignment row.
- **Seat-count change at the join screen:** seat 2 starts on keyboard with no
  assignment, like any fresh seat.

### Test plan

- **`tests/gamepad-probe.spec.js`** (rewrite of phase B; the rebind /
  persistence / disconnect phases stay): fake pads stay put until assigned —
  an idle pad claims nothing and feeds nothing; `DustGamepad.assign` (or a
  real CONTROLS assignment-row click) puts a pad on a seat and the pad then
  drives it; an unassigned pad's press raises the toast and drives nothing;
  a gamepad-mode seat ignores its keyboard binds while the assigned pad still
  feeds; reload clears the assignment but keeps the binds (session-only
  pairing); disconnect drops the assignment and the holds.
- **Join toggle:** the probe's join step clicks the seat's device toggle and
  asserts `DustKeys.deviceMode` follows — both online and offline join.
- **Gates:** `tools/check-parity.mjs` 17/17 (no sim/server code touched),
  full Playwright suite (five baseline reds excepted), `node --check` on
  every changed js. Dedicated :8247 probe port unchanged.

### Rollout

1. `js/keys.js`: device-mode state + gating, CONTROLS assignment group,
   reset-defaults clearing.
2. `js/gamepad.js`: claim → assignment, unassigned toast, disconnect drop,
   introspection API (`assign`, `assignmentOf`, `connectedIndices`).
3. `index.html` + `js/net.js`: join-overlay device toggles + wiring.
4. Probe updates + gates, then the usual commit pattern (feature commit with
   the claim row in progress, docs commit flipping it to shipped).

---

## 56. Time attack — auto-timed laps, top-4 board, live deltas `[x]`

User decision (2026-12-21): race mode starts timing itself. A time-attack run
is one lap, started automatically when the car crosses the start/finish line —
no menu, no admin action, any player. Each driver sees only their own time
attack at the top of the HUD, and every checkpoint shows the delta vs the best
run in green (ahead) or red (behind). Persistence keeps the 4 fastest times +
names per course — plus the gate splits of the #1 run, so the delta has
something to compare against. No per-player checkpoint history.

### Design

- **Data model — `timeattacks.json` beside `records.json`** (COURSES_DIR):

  ```json
  {
    "dust-valley": {
      "board": [
        {"ms": 61234, "name": "ALICE", "splits": [12340, 25100, 38700, 51200, 61234]},
        {"ms": 62890, "name": "BOB"}
      ]
    }
  }
  ```

  - `board`: the 4 fastest lap times per course, fastest first. Only entry
    #0 carries `splits` — cumulative ms at each checkpoint in crossing order,
    last element = the total. A new #1 replaces the entry and its splits; the
    other three keep time + name only (no per-checkpoint storage anywhere
    else).
  - Keyed by course alone, not per car (§19's best-lap is per car — a time is
    a time regardless of the car).
  - `_load_timeattacks` / `_save_timeattacks` mirror the `_load_bestlaps` /
    `_save_bestlaps` helpers: missing/unreadable/corrupt file means "no
    records yet", never a dead server; atomic temp-file + same-directory
    rename; ms > 0 validation.

- **Server timing (race mode only).** Per-player run state: `ta_start`,
  `ta_splits`, `ta_awaiting_line`, reset in `_reset_race_fields`. The server's
  monotonic clock is the only clock (§19 rule — no client clock anywhere).
  - **Run start = gate-0 crossing.** Lap 1: the grid sits behind the finish
    line with gate preset to 1 (§19), so the car crosses gate 0's line within
    seconds of GO — the crossing loop additionally tests gate 0's line while
    `ta_awaiting_line` is armed (set at race start), and on the crossing sets
    `ta_start = now`. Later laps: the finish-line crossing that ends lap N
    starts lap N+1's run (`ta_start = now`, splits cleared) — every lap after
    the first begins exactly on a line crossing, as asked.
  - **Checkpoints:** every gate crossing during a run appends
    `now - ta_start` to `ta_splits`.
  - **Finish:** the gate-0 crossing finalizes the run — `lap_ms` is already
    computed there. Insert into the board if it beats the 4th (or the board
    isn't full yet); a new #1 stores its splits; save + broadcast.
  - **Protocol:** `{t:'ta_info', board, splits}` on join (alongside
    `bestlaps`) and on mode start/restart; `{t:'ta_run'}` to the driver on
    the crossing that starts a run; `{t:'ta_split', i, ms, delta}` to
    the crossing driver only (checkpoint index, cumulative ms, delta vs
    `best_splits[i]` — null when there is no best yet); `{t:'ta_finish', ms,
    delta, board, splits}` to the finisher (total + delta vs the best total),
    plus a `{t:'ta_board', board}` broadcast to everyone when the board moves.

- **Client HUD — local seat only ("they see their own").** At the top of the
  seat's viewport: the live running time (fmtLapMs-style formatting), shown
  while a run is active. At each checkpoint: the delta vs the best split —
  `-0.38` in green when ahead, `+0.08` in red when behind, held ~2.5 s then
  faded (the reference image's look). Below it: the best time + holder and the
  top-4 board. Per-seat HUD dicts (`scene.huds`, the ping-182a7f pattern), so
  split-screen seats each see their own run. Phase 1 is the times + colored
  ±delta numbers; the reference image's route map is a phase-2 stretch.

  **Resolutions (2026-12-21, locked before building):**

  - **Run-start signal — `{t:'ta_run'}`.** The client cannot infer the run
    start on its own: it lands 2–4 s after GO (§30/§19 windows), and
    inferring it from the first `ta_split` would leave the live clock blank
    between the line crossing and the first checkpoint — seconds of dead
    air every run. So the server signals the crossing that starts a run
    (the first one after GO and each later lap's) and the client starts a
    local display clock on arrival — the §19 `goAtMs` precedent, display
    only; the server's monotonic clock stays the sole authority for every
    recorded time.
  - **Widget spot — top-centre, under the mode strip, per-seat.** The
    stack (live time → ±delta flash → BEST + holder → top-4 board) sits
    directly below the §19 lap line: top-left belongs to the standings
    (§37) and seat-0's online indicators, top-right to the minimap / seat
    tag, centre-bottom to the countdown — the band under the mode strip is
    the only free column in every layout (1P, 2P compact, touch). Shown
    for the whole race mode (stage → results, so the target board is
    readable before GO); the live clock only while a run is active in the
    racing phase. Split-screen seats each watch their own driver: the
    ta_run/ta_split/ta_finish stream rides each seat's own connection.

### Edge cases / decisions

- **The first crossing lands inside the existing windows:** START_GRACE (2 s,
  §30) and GATE_MIN_GAP (1.2 s) mean the line crossing arrives ~2–4 s after
  GO — well inside detection. The extra gate-0 test runs only while
  `ta_awaiting_line` is armed, and clears on crossing or race end.
- **Backward crossings / re-staging:** the existing `_crossed_gate` direction
  test governs; a run that never reaches the line simply keeps counting.
- **Disconnect mid-run:** the run is discarded — completed laps are already
  recorded, so nothing is lost.
- **§37 race close:** in-progress runs are discarded; finishes already folded
  into the board.
- **Tag/dance are untouched** — time attack is race-mode state only.
- **Solo race (§57) gets the same HUD** — each lap timed, own time at the top.

### Test plan

- **Dedicated :8266 probe only** (never :8000 while the user is driving):
  `tests/time-attack-probe.spec.js` — private COURSES_DIR with a SEEDED
  4-entry board, join → race → paced gate hops; asserts ta_info on join,
  ta_run on the line crossing without gate/lap movement, ta_split deltas
  exact vs the seeded #1, ta_finish totals/delta/board/splits, the 4-cap
  ordering + demotion strip, a slow run refused with the file untouched, and
  the run clock zeroed at modeEnd (RED before implementation, GREEN after).
- **Board insertion checks:** 4-entry cap, fastest-first ordering, splits on
  #1 only, #1 replacement carries new splits.
- **Gates:** `node --check` on changed js, `ast.parse` on server.py; the
  parity suite is untouched (no sim change).

### Rollout

1. `server.py`: store + helpers, per-player run state, crossing hooks,
   `ta_info`/`ta_split`/`ta_finish`/`ta_board` protocol.
2. `js/net.js` + `js/main.js`: ta message handlers + the per-seat HUD widget
   (live time, checkpoint delta flash, best + board).
3. Probe + the usual commit pattern (feature commit with the claim row in
   progress, docs commit flipping it to shipped).

---

## 57. Solo race — race mode for a single driver `[x]`

User decision (2026-12-21): allow the regular race mode with a single player —
they race, finish their laps, and the race ends. The 2+-driver rules currently
stranding them are removed (tag keeps its requirement).

### Design

- **`_start_race` (server.py):** the `if len(racers) < 2: return` gate becomes
  an empty-room guard (`if not racers: return`) — a solo racer gets a stage
  slot, the convoy walk, and GO like anyone else, and a marshal still can't
  stage a race nobody is in.
- **Admin start (server.py):** `mode != "dance" and len(racers) < 2` becomes a
  tag-only rule (`mode == "tag"`, message "tag needs 2+ players") — race
  starts solo, tag still refuses.
- **Tick auto-end (server.py):** the mode tick's `mode != "dance" and
  len(joined_players()) < 2` auto-end — the gate this spec had missed — would
  end a solo race on its first tick. It becomes tag-only (`mode == "tag" and
  < 2`) plus a race-with-zero-humans rule (`mode == "race" and not
  joined_players()`): a race whose last driver left ends instead of running on
  with no one to close it. A two-driver race that loses one now continues for
  the remaining driver (§37's needed = 1) instead of ending — an improvement
  in the same spirit.
- **Finish condition — no change needed:** `needed = max(1, min(3,
  len(racers) - 1))` (§37) is already `1` for a single racer, so the race
  closes the moment they finish (LAPS = 3).
- **Fountain menu (`fountainItemState`, js/main.js + the tools/sim.py
  mirror):** the `online < 2` gate currently blocks RACE, TAG and RESTART.
  RACE (i === 0) and RESTART (i === 3) move ahead of the gate behind an
  `online >= 1` check — a joined solo driver starts their own race, while
  offline (online = 0, no race mode exists to start) the `NEED 2+ DRIVERS`
  hint stands — and keep the hint for TAG (i === 1). STOP and DANCE are
  already solo-OK (§14). The sim mirror grows the identical branch (parity
  runs build with `onlineCount = 0`, so their behaviour is unchanged). When
  §59 lands, LAPS (i === 5) joins this relaxation list — setting the lap
  count solo is a core single-driver use case. RESTART re-runs whatever is
  running, including a solo race.
- **`handle_mode` / `_handle_fountain_action` have no count gate** (they just
  call `_start_race`/`_start_tag`), so the fountain path is covered by the
  server change; the client hint is the only other blocker.
- **Time attack rides along:** a solo race shows the §56 HUD — own time at the
  top, per-checkpoint deltas, laps on the board.

### Test plan

- **tests/solo-race-probe.spec.js (new — dedicated :8247 + a private courses
  dir, the solo race writes records.json):** solo join → TAG refuses solo →
  RACE fires → stage → GO → three gate-hop laps (the bestlap probe's
  two-hop teleport) → the race ends on the solo finish (results with one
  racer, three timed laps, then modeEnd — no stranding); the admin dock
  starts and stops a solo race; a solo race auto-ends when the last human
  leaves mid-race.
- **tests/fountain-probe.spec.js:** the solo-gating expectations updated to
  the §57 contract — the solo strip lights RACE + DANCE, TAG refuses with
  `NEED 2+ DRIVERS`, RESTART refuses with `NO MODE RUNNING` (past the driver
  gate, failing the mode-state check). The two-driver phases are unchanged.
- **RED/GREEN on the gate removal:** the probe run against the pre-change
  server refused the solo RACE with `NEED 2+ DRIVERS` (RED, commit-before
  run); the same probe passes after the change (GREEN).

### Rollout

1. `server.py`: the three gates (`_start_race` guard, admin tag-only, tick
   auto-end).
2. `js/main.js` + `tools/sim.py`: the identical `fountainItemState` branch.
3. Probe + commit pattern as §56.

## 58. Car schemes — drive as any baked AI paintway `[x]`

User request (2026-12-21): "a button to swap car variants so you can be any
of the AI cars in the 64 depth bake." The bake = the baked sprite table
`js/car-sprites.js` (generated by `tools/bake-car-sprites.mjs` from the
cars-v2 depth-model assets, review verdict 2026-12-19): it holds the six
roster cars plus the eight AI scheme variants — four models × two approved
colourways. This feature makes all eight drivable as paintways of their
models.

### Design

- **A scheme is cosmetic, not a new roster entry.** The seat's car stays a
  roster entry (car_comet…car_blaze): stats, abilities, per-car fuel/damage
  gauges and best-lap records are untouched. A new per-seat `scheme` overlay
  swaps the sprite texture onto the baked `ai_*` key. Physics needs zero
  changes: footprint (cars.js `carHalf`), fuel drain (trafficbrain.js) and
  audio (audio.js scheme-variant resolution) already resolve `ai_*` keys back
  onto the model's canonical base.
- **The eight drivable paintways** (display names from
  review/cars-v2/tools/review-sheet.py SCHEMES — the canonical key carries
  scheme A, the `_<label>` key scheme B): Comet Gunmetal (`ai_comet`) / Soot
  (`ai_comet_soot`) · Boulder Rust (`ai_boulder`) / Dust (`ai_boulder_dust`)
  · Mosey Steel (`ai_mosey`) / Moss (`ai_mosey_moss`) · Ridge Pine
  (`ai_ridge`) / Scout (`ai_ridge_scout`). Sparkle and Blaze have review
  schemes but no baked AI variants — the button refuses them with a hint.
- **Cycle, not a picker.** Per model: STOCK (roster paint) → scheme A →
  scheme B → STOCK. One cycling button follows the §18 CYCLE pattern; a full
  variant-picker menu is rejected (more UI surface for eight options a cycle
  covers, and the shop gate already owns the swap flow).
- **Button + key.** Touch: a `data-touch="scheme"` button beside CYCLE in
  #tcTop/#tcTop2 (index.html markup + the width rules, including the
  narrow-viewport ones). Its label reads out the active paintway
  (STOCK/GUNMETAL/…), synced like syncCycleLabel syncs the car name.
  Keyboard: a new `scheme` action in KEYBOARD_ACTIONS ('World & Cars'),
  default **KeyX** — free on both seats' defaults — rebindable, one-shot
  press. Gamepad: optional follow-up; the §29 remappable pad binds pick the
  action up for free.
- **Shop gate, same as the car swap.** Near the mechanic, speed ≤ 45;
  otherwise the refusal hints ("SCHEME AT THE SHOP" / "STOP AT THE SHOP").
- **Ability state survives.** Unlike switchCar (which wipes per-car ability
  state), a scheme change is the same car: no cooldown/ability/flying reset.
- **A car swap clears the scheme.** A scheme belongs to a model; switchCar
  lands on the new car's STOCK paint (client and sim alike). Per-car scheme
  memory is rejected — extra state for little gain, and "new car, fresh
  paint" is predictable.
- **The sim owns it online (§50).** tools/sim.py: `Local.scheme`; the shop
  block consumes the `scheme` press exactly like car1-6 — including the
  off-gate drain loop and the fountain early-return zone, so a press can
  never leak out of the shop/plaza areas. `switch_car` clears it.
- **Server.** New `Player.scheme` slot; a `_SCHEMES_BY_CAR` map derived from
  `_AI_SCHEMES` (`car_X` → its `ai_X*` variant list; sparkle/blaze → empty);
  join validates `scheme` against the seat's car and falls back to STOCK (the
  car-validation pattern). The mirror copies `loc.scheme` → `player.scheme`;
  `public()` carries `"sc"` and welcome carries `"scheme"`. Records and the
  crash relay are untouched — `player.car` stays the roster key.
- **Remote visibility.** Rows carry `sc`; remote.js retextures proxies and
  the local seat's own car when it changes. A player in Gunmetal Comet reads
  as traffic — that's the point.
- **Persistence.** Cookies `dv_scheme`/`dv_scheme2` beside dv_car; join
  re-sends on reconnect; a mid-mode joiner gets it from welcome.

### Test plan

- **Dedicated-port probe (:8267 scheme-probe):** offline — at the shop the
  key/tap cycles STOCK→GUNMETAL→SOOT→STOCK on Comet (texture-key assertion);
  Sparkle refuses with the hint; an ability cooldown survives a scheme
  change; a 1-6 car switch resets to STOCK; away from the shop it refuses.
  Online :8268 two-tab — seat 0 cycles at the shop, seat 1's proxy
  retextures; a junk/invalid scheme (e.g. `ai_comet_soot` on Sparkle) falls
  back to STOCK; reload restores the scheme from the cookie.
- **RED/GREEN:** the button is a no-op before the fix, cycles after.
- `node --check` on touched JS; py_compile on server.py + tools/sim.py;
  check-parity unaffected (the sim change is additive — recorded replays
  carry no `scheme` press); check:roster unaffected (roster.json unchanged).
- **Final probe shape (as shipped, 9818e6e):** the :8267/:8268 pair
  collapsed into ONE dedicated server (:8267) — the offline page never opens
  a socket, so it cannot interfere with the online world. The two-tab check
  asserts the wire rather than the proxy sprite (remote.js's player map is
  closure-private): the watcher's `remotes.row(id).sc` follows the host's
  cycle, the swap lands `sc` null + the new car key, and the refusal hint
  reaches the host's `huds[0].prompt`. Join validation runs through raw
  WebSocket joins straight from the page (unknown / off-model / empty-pair
  keys -> STOCK; a valid key rides through).

### Rollout

1. `js/world.js` (carSchemeKeys + SCHEME_NAMES), `js/cars.js` (cycleScheme +
   scheme-aware switchCar), `js/main.js` (offline press + popup),
   `js/touch.js` + `index.html` (the button), `js/remote.js` (`sc` rows),
   `js/keys.js`, `js/net.js` (join/cookie/validation).
2. `tools/sim.py` (Local.scheme, shop consumption + drains, switch clear)
   and `server.py` (slot, validation, mirror, `sc`/welcome fields).
3. Probe + commit pattern as §56/§57. Client-only parts land on :8000 after
   a hard refresh; sim + server land on the next restart.

---

## 59. Race laps — settable at the fountain `[x]`

User request (marshal ping ping-f61a90, 2026-12-18 batch): "Allow setting the
number of laps at the fountain." Laps is a module constant today — `LAPS = 3`
(server.py:227) with the finish gate at server.py:3373 (`if p.lap > LAPS`) —
and the client HUD hard-codes the total (`'LAP ' + ... + '/3'`, js/hud.js:482).
This feature makes the lap count a per-room setting that cycles at the fountain
before a race starts.

### Design

- **The sixth fountain item rides the car6 key.** A car6 press while the
  fountain menu is open is already drained and dropped by both authorities
  (tools/sim.py:1396, js/main.js:1011 — "drained so it can't leak into a
  swap"), and the offline car6 swap is gated at the mechanic shop, so car6 at
  the plaza is a dead slot in every mode: no new keybind (KeyX scheme from §58
  stays untouched), no conflict. The menu grows from five items to six in all
  three renderers: the js/main.js keyboard strip loop, the index.html touch
  panel (new `.fm-item` data-idx=5, key 6, label LAPS) and the
  tools/sim.py `update_fountain_menu` loop.
- **A cycling item, not a numeric entry.** Each press cycles the room's laps
  through `LAPS_CHOICES = (1, 3, 5)` (new constant beside `LAPS = 3`, which
  stays the default). The item's label always shows the current value
  (`LAPS 5`), so the strip/panel reads as its own status and a mis-set room is
  visible at a glance.
- **Server owns the value (§50).** `Room.race_laps`, initialized per course
  from a new `laps.json` beside records.json (`{"dust-valley": 5}`) via
  `_load_laps`/`_save_laps` mirroring `_load_bestlaps`/`_save_bestlaps`
  (atomic temp + same-directory rename; missing/unreadable/corrupt, or a value
  outside `LAPS_CHOICES`, means the default — never a dead server). The finish
  gate reads `self.race_laps`. Persistence matters because the family restarts
  :8000 often — a chosen 5-lap race shouldn't silently revert to 3.
- **Refused while a race runs** (any phase: stage/countdown/racing/results)
  with the hint `FINISH THE RACE FIRST` — a mid-race rules change is chaos
  (5→1 would finish everyone instantly), and a total that's static for the
  whole race means one mode-message field suffices. Tag/dance don't care about
  laps: setting during them is allowed and applies to the next race or RESTART
  (which re-stages with the current value).
- **A non-closing item.** Firing any other item closes the menu and sets the
  2 s cooldown; LAPS keeps the menu open so rapid presses cycle fast
  (special-cased in both fire paths — js/main.js `fireFountainItem` and
  tools/sim.py `fire_fountain_item`). The label updating IS the confirmation
  (plus the usual 880 Hz fire blip); no hint spam.
- **Wire.** The join payload gains `"laps"` (always, beside `bestlaps` —
  mid-race joiners see the total too); the race-stage mode broadcast gains
  `"laps"`; a new `{"t":"laps","laps":N}` broadcasts on every change. The
  client caches `scene.raceLaps` (init 3) from all three sources.
- **Client rendering.** js/hud.js:482 reads the cached total (`'LAP ' +
  Math.min(row.lap || 1, total) + '/' + total`); the strip's i === 5 label is
  `'LAPS ' + scene.raceLaps`; the touch panel's LAPS label live-updates inside
  renderFountainMenu with the same textContent guard as the hint line.
- **Sim mirror byte-identical.** tools/sim.py `fountain_item_state` /
  `fire_fountain_item` grow the same branch; the state signature grows a
  `racing` bool derived from the `scene.modeInfo` kind exactly like the
  existing `dancing` bool, on both sides.
- **Rides §57's solo relaxation.** LAPS (i === 5) joins the `online >= 1`
  branch beside RACE and RESTART — setting the lap count solo is a core
  single-driver use case (§57 shipped, so the branch exists). Offline
  (online = 0) keeps the `NEED 2+ DRIVERS` hint: there is no room to set.
  Parity runs build with `onlineCount = 0`, so the branch never fires in the
  port — parity stays untouched.
- **AI/autopilot untouched.** FM_LABELS stays five entries — LAPS is not a
  mode action, and the autopilot's `FM_LABELS.indexOf` lookup never matches
  it.
- **§19/§56 interactions.** Best laps are per-lap records — unchanged. §56
  time attack times every lap of a race, so the chosen lap count is the number
  of timed runs one race produces; a LAPS = 1 race is a one-run time attack.

### Test plan

- **tests/laps-probe.spec.js (new — dedicated :8248 + a private courses dir:
  a laps race writes records.json and the cycle writes laps.json):** solo
  join → cycle LAPS 3→5→1→3 with the menu staying open (non-closing) and the
  strip label reading the live value → a mid-race refusal (teleport the car
  back to the plaza during a race, press LAPS, expect FINISH THE RACE FIRST
  and the total unchanged; STOP, then a press cycles again) → a LAPS=1 race
  finishing on its single lap (the finish gate honors the total — pinned at 3
  it would never end) with the HUD reading /5 → laps.json round-trips across
  a server restart and a corrupt file falls back to 3 → the touch panel's
  sixth item queues car6 and its label live-updates.
- **Touch:** the sixth panel item queues car6 and its label live-updates.
- **RED/GREEN:** before, there is no sixth item and the total is pinned at 3;
  after, it cycles and the race honors it.
- **Gates:** `node --check` on touched js, `py_compile` on server.py +
  tools/sim.py; check-parity + roadlines golden untouched (no geometry/band
  edits); full suite deferred while the user plays.

### Rollout

1. `server.py`: `LAPS_CHOICES` + `Room.race_laps` + the laps.json helpers, the
   fountain action branch, the finish gate, the wire fields.
2. `tools/sim.py` mirror; `js/main.js` (mirror branch, strip, cache + message
   handlers), `js/net.js` (the `laps` case), `js/hud.js` (the total),
   `index.html` (panel item + live label).
3. Probe + commit pattern as §56/§57/§58. Server-side lands on the next :8000
   restart; client after a hard refresh.

---

## 60. Race entry — press E to join, nobody is conscripted `[x]`

User ask (2026-12-21, after the ping-5033db "Race mode still has lots of
circling for players" triage): race mode must not force players to the start.
They press **E** to join before the race starts, and the win conditions take
into account only the players in the active race.

### Current state (verified against the code)

- `_start_race` (server.py:2907) conscripts **every joined player**: a random
  grid slot each (`stage_slots`), phase `stage`, STAGE_TIMEOUT 20 s.
- Every seat gets a convoy driver: the `{"t":"stage","slots":...}` broadcast
  (server.py:2936) arms `local.stageTarget` for every seat (js/main.js:2143)
  and the point-to-point convoy driver (js/main.js:737-796) walks each car to
  the grid — the player's pedals are replaced (§50 input generator).
- A mid-race joiner (§6.3, server.py:2606-2620) is **auto-enrolled**: handed a
  free grid slot, `arrived=True` — they flow into the running race unprompted.
- `_racers()` (server.py:2807-2812) already scopes everything that matters —
  the §37 finish quorum (server.py:3693-3696, `needed = max(1, min(3,
  len(racers) - 1))`), live standings and the `raceEnd` results — to
  `stage_slots` members during a race. The win-condition plumbing is already
  enrollment-shaped; what's wrong is that enrollment is compulsory.
- **E** is service-only today (refuel / eat / repair, js/main.js:1090-1260);
  no join wire message exists.

### Design

**1. Enrollment, not conscription.** `_start_race` starts with
`stage_slots = {}` — the mode/phase broadcast, the §56 TA board hand-off and
the stage deadline are unchanged. Nobody holds a slot until they ask.
Unenrolled seats get no `stageTarget`: they free-roam on their own pedals,
exactly like the pre-race town.

**2. E to join — stage + countdown window only.** A new client→server message
`{"t":"race_enter"}`. The client sends it when the mode is race, the phase is
`stage`/`countdown`, the seat is unenrolled, and E isn't being consumed by a
service interaction (pump / burger / mechanic keep priority — E at the gas
station still refuels). It rides the existing `interact` action, so
keyboard / touch / gamepad all work with **no new keybind** (§59's no-new-
keybind philosophy).

Server handler (`race_enter`):

- not racing / phase outside stage+countdown → refusal ack with the reason
  (`RACE NOT STAGING` / `RACE ALREADY STARTED`);
- grid full → refusal (`GRID FULL`);
- otherwise: first free slot (the same free scan as the §6.3 block),
  `_reset_race_fields`, `arrived=False`, `STAGE_PHASE_GRACE` armed on that
  seat's sim Local (the add_player:2602-2605 mirror), ack
  `{"t":"race_enter_ack","ok":true,"slot":n}`, and the `{"t":"stage","slots":...}`
  broadcast re-sent — the existing `onNetStage` handler arms the new seat's
  convoy driver and leaves everyone else alone (idempotent full re-broadcast;
  the roster is small).

**3. A stage deadline with zero enrollees aborts the race.** `_tick_stage`
(server.py:3559-3576) counts pending arrivals among `_racers()` — with an
empty grid that count is trivially 0 and `pending == 0` would fire the
countdown with nobody on it. New rule: at STAGE_TIMEOUT, empty `stage_slots`
→ `_end_mode` + a `NO DRIVERS JOINED` broadcast; non-empty → countdown as
today (the arrival check is enrollment-scoped through `_racers()` already).
Enrolling mid-countdown stays allowed — the window is "before the race
starts" and GO closes it. Solo (§57) still works: one enrollee is a race;
zero is an abort, consistent with §57's "the race needs its own driver".

**4. Win conditions count the active race only.** `_racers()` already filters
by `stage_slots`, so the quorum, standings and results scope to enrollees
automatically. The real change is removing auto-enrollment:

- the §6.3 mid-race auto-slot block (server.py:2606-2620) comes out — a
  late joiner during `racing` free-roams: no slot, no laps, no quorum vote,
  absent from `raceEnd`. (Welcome still carries the mode state, so their HUD
  shows a live race — they just aren't in it.)
- disconnects unchanged: `remove_player` pops `stage_slots` and the quorum
  recomputes live (§37 behavior preserved).

**5. Client UX.** During stage/countdown, unenrolled → a HUD banner
"RACE STARTING — PRESS E TO JOIN" with the countdown digit (the §37 standings
roster's pooled-Text treatment); enrolled → the banner confirms ("YOU'RE IN")
and the convoy engages via the stage re-broadcast. The results screen needs no
change — `raceEnd` results are already enrollment-scoped.

**6. Untouched.** Tag (no staging) and dance (no staging) — `_start_tag` /
`_start_dance` clear `stage_slots` and never read enrollment. The offline sim
keeps the convoy (a local game has no room to opt out of; this is an online-
room feature). §56 TA runs arm per-enrolled-racer at GO — code unchanged,
scope narrowed by enrollment. **Parity untouched**: enrollment is room
bookkeeping plus a wire message, no physics — tools/sim.py and
check-parity.mjs are not touched.

### Open questions (defaults recommended)

- **Does START auto-enroll the initiator?** Default **no** — pure E-enrollment;
  whoever fires the start presses E like everyone else. (Alternative:
  auto-enroll the seat that fired it — kinder for solo play, but it muddies
  "the race needs its own driver".)
- **Enrolling during countdown?** Default **yes** — the window covers
  stage + countdown.
- **Re-enrollment after a disconnect/rejoin inside the same race?** Default
  **yes** — a new joiner presses E within the window like anyone else.

### Test plan

- **tests/race-enter-probe.spec.js (new — dedicated :8273):** two tabs join;
  the marshal starts the race. Seat B does not enroll → stays put (no
  `stageTarget`, its position moves only under its own inputs) while seat A's
  convoy walks to the grid; seat B presses E (virtual interact) → ack, slot
  assigned, convoy engages, the `stage` re-broadcast observed. Zero-enrollment
  race → the stage deadline aborts with `NO DRIVERS JOINED` (mode ends, no
  countdown broadcast). Mid-race joiner → roams, absent from the `raceEnd`
  results, and the §37 bar doesn't move (two enrollees + one roamer end on the
  second finisher). E at the pump during the window still refuels (service
  priority).
- **RED/GREEN:** before, every joiner is conscripted (stageTarget armed at
  stage, mid-race joiners auto-slotted); after, enrollment is opt-in and the
  quorum/results see enrollees only.
- **Gates:** `node --check` on touched js, `py_compile` on server.py; parity +
  roadlines golden untouched (no geometry/sim edits); full suite deferred
  while the user plays.

### Rollout

1. `server.py`: the `race_enter` message case + handler, `_start_race`'s
   empty-grid start, `_tick_stage`'s zero-enrollment abort, the §6.3 block
   removal, the ack + stage re-broadcast.
2. `js/net.js` (the `race_enter_ack` case), `js/main.js` (the enrollment
   branch on the interact path + banner + `stageTarget` from the re-broadcast),
   `js/hud.js` (banner text).
3. Probe + commit pattern as §56-§59: feature commit → docs commit → push.
   Server-side lands on the next :8000 restart; client after a hard refresh.

---

## 61. AI routing redesign — drive the road, not the nodes `[x]`

User ask (2026-12-22, after the course #2 design discussion): "Let's redesign
the routing. I want it dynamic based on the road and handle the jump… Since
it's driving towards the corners of the map, it will frequently drive on the
dirt and go slow and gradually get back on the road. If we simply have it try
to drive on the road instead, it would get back on track faster. I want the
nodes on the corner re-thought." Agreed process (2026-12-22): **measure
first, then spec**; jump policy = **always commit**. This spec is the
prerequisite for course #2 (§62: figure-8 map, per-course spawn layer,
NASCAR pits) — the derived route and local lane frame are what make
non-rectangular loop topologies and angled bands possible at all.

### Measurement first (2026-12-22)

New headless probe, `tools/corner-measure.py` (no server/browser/player; steps
the real `server.Game.update_ai` — the same tick the live room runs — and
attributes every dirt exit to the mechanisms live at the exit tick). Isolation
mode: fuel topped, damage zeroed, all four cars at full cruise. Baseline
(600 s, dust-valley, 63 laps; the numbers below are the durable record —
re-run the tool for a fresh dump):

- **228 dirt exits = 3.62/lap.** Per car: a0 3.74/lap (10.4% of the run
  off-road, 20.7% in adhesion merge crawl), a2 5.20, a3 3.94, a1 1.23 —
  exits scale with speed.
- **88.2% of exits happen at the four map corners** (BL 60 / TL 58 / BR 57 /
  TR 53, evenly split). Mean heading error at exit 0.65-0.74 rad (37-42°);
  80% leave from the ring's OUTSIDE edge — understeer overshoot, not drift.
- **The corner brake never fires: 0/228 exits.** The brake is gated on
  `ai["cruise"] > AI_CORNER_SPEED` (330 px/s, server.py:4329) but the roster
  cruises at 184-280. All 199 exits inside the brake zone were ineligible —
  and even if it fired, its target interpolates cruise→330, a no-op below
  330. Cars enter every corner at ~full cruise (exit/cruise p50 = 1.00,
  200/228 exits ≥ 0.90).
- **The frame-flip hypothesis is dead**: the nearest-band frame switch
  coincides with 2.2% of exits. Avoidance bulge: 11% of exits, 9.3% of dirt
  time. (Both measured, not assumed — this is why we measured.)
- Recovery is individually fast (1.5-1.8 s per exit) but relentless: at
  3.6 exits/lap the fastest car spends a fifth of its run inside the
  ≤170 px/s adhesion crawl. That is the visible "gradually get back on the
  road".

Root-cause chain: no brake for this roster → full-speed corner entry → 1.9
rad/s turn rate can't rotate in time → 40° heading error → plow off the
outside edge → adhesion crawl → repeat. Prevention beats recovery, exactly as
the user's instinct said — but the fix is curvature-aware speed control plus
road-following pursuit, not a faster recovery.

### Current state (verified against the code)

- Patrol is pure pursuit on sparse hand-placed loop nodes: steer at
  `waypoints[wp]`, switch within 60 px (server.py:4309-4320). Dust Valley's
  loop is 9 nodes on a 3200×2400 map; the four corners carry the whole of
  corner handling.
- Corner braking (server.py:4327-4339) is gated on cruise > 330 and targets
  330 — dead for the current roster (measured above).
- Lane following measures the lateral offset in the frame of the NEAREST ring
  band (`_ring_frame`, server.py:4411-4424) — a global ring frame, not local
  to the road being driven.
- Road adhesion (server.py:4341-4397, 4595-4605) is the recovery backstop:
  sticky latch, 140 px loop-lookahead merge aim, AI_ADHERE_SPEED cap, strict
  release (lat < 18, align < 0.55, on-road).
- Client mirrors: js/roadgraph.js (`RoadGraph.compile`), js/trafficbrain.js
  (TRAF_CORNER_* patrol), js/cars.js (`updateTraffic`, TRAF_ADHERE_SPEED).
  Parity: tools/check-parity.mjs compares effective geometry.
- Jumps: the course file carries a `ramps` layer — point entities
  (x, y, angle), §6.4 corner-jump ramp physics (launch cooldown + rampFly
  flight), parsed server-side (server.py:802-812) and client-side. Nothing
  routes to them; they are obstacles the AI happens to roll over.

### Design

**1. The route IS the road — a dense centerline derived at compile time.**
Both parsers (the server's course compile, `_course_ldtk` → `Course`, and
js/roadgraph.js `RoadGraph.compile`) derive an ordered route polyline from
the ring bands' centerlines: walk each band's centerline in the traffic
direction, sample every S px, keep band-end vertices (corners), order the
bands into the cycle. The route is derived, never stored — the course file
format is unchanged and parity is automatic (both sides derive from the same
band list).

**2. Pure pursuit with speed-scaled lookahead.** Patrol steers at the route
point L(v) = L0 + k·v px ahead of the car's projection (defaults L0 = 40 px,
k = 0.35 s — tuned via corner-measure). Lookahead grows with speed → smooth
arcs through corners instead of chords; shrinks at low speed → tight control.
Node-to-node chord steering is gone.

**3. Curvature speed profile replaces the dead brake gate.** At compile time
each route sample carries its curvature κ (heading change per px). Per tick,
the car's speed cap is min(cruise, margin·ω/κ) — ω the AI's turn rate
(1.9 rad/s; margin default 0.9). Brake where the road bends, proportional to
the bend, per car — no absolute-330 gate, no binary sharp-node brake. The
existing brake-zone easing shape is kept (the cap eases over the remaining
brake distance) so deceleration stays gradual.

**4. Local lane frame.** The lane offset / lane-keeper measures against the
nearest ROUTE segment (local right frame), not the nearest global band. Kills
the corner frame-flip class outright (minor today — 2.2% — but it is the
prerequisite for figure-8/theta topologies and angled bands) and makes lane
following valid on any loop shape.

**5. Jumps: commit segments.** A ramp pad within the approach corridor of a
route segment marks that segment a commit segment: the AI maintains ≥ the
§6.4 launch speed through the approach (never brakes inside it), launches,
and the existing rampFly physics plays out — the adhesion backstop covers the
landing. Always-commit (user decision 2026-12-22): the AI never routes around
a ramp and never brakes for one. Compile-time validation: the landing point
must sit on-route and be reachable at cruise (unlandable pads fail loudly at
compile, same style as the graph validator). Player cars are untouched —
§6.4 physics already handles players.

**6. The graph keeps its real jobs.** Single-cycle validation, service
anchors + errand BFS (`route_from_name`), spawn attachments, gate order and
the no-pass/merge windows are unchanged. Service errands ride the route for
their ring leg; driveways stay spur edges. Adhesion stays exactly as-is —
cannon knocks, spin-outs and gusts still need a recovery backstop; it just
stops being routine.

**7. Corner nodes, re-thought.** The measured data says the nodes were never
the root cause — the dead brake gate and the missing curvature control were.
They leave the steering path (the route replaces them) but stay in the graph
as service/errand/spawn anchors, and the no-pass corner radius keeps keying
off them (lane decisions, not speed). "Driving towards the corners" stops
being a dirt event: the speed profile slows the car where the road bends and
the pursuit arc follows the bend.

### Open questions (defaults recommended)

- **Sample spacing S?** Default 120 px (corners carry vertices regardless).
- **Lookahead law?** Default L = 40 + 0.35·v px (tuned via corner-measure).
- **Curvature margin?** Default 0.9·ω/κ.
- **Commit-segment approach corridor width?** Default: band half-width +
  40 px.
- **AI_CORNER_* constants?** Default: the brake gate/target goes;
  AI_CORNER_HOLD_DIST / AI_NO_PASS_CORNER stay (lane decisions — working as
  measured). Client TRAF_CORNER_* mirrors move with them.

### Test plan

- **corner-measure before/after (the instrument built for this):** baseline
  numbers above; targets after: exits ≤ 1.0/lap, off-road time ≤ 2% per car,
  adhesion-crawl share ≤ 5%, heading error at any exit < 0.3 rad *(restated
  2026-12-22 after measurement — see follow-up: median < 0.5 / worst < 0.9;
  the instant-of-exit reading catches mid-turn rotation)*. Re-run at
  600 s isolation + a --live pass.
- **sim-ai all four scenarios green** (patrol/damaged/convoy/fuelout) —
  errand/queue/merge behaviour must not regress.
- **check-parity** with the route dump added (the route is effective geometry
  — client and server samples must match exactly).
- **RED/GREEN:** before, 3.62 exits/lap with 0% brake eligibility; after, the
  curvature profile demonstrably caps corner speed (corner-measure exit-speed
  ratio distribution shifts down at the four corners).

### Rollout

1. `server.py`: route derivation in the course compile; `update_ai`
   pursuit/speed-profile/local-frame/commit segments; ramp commit-segment
   marking. `_graph_validate` untouched.
2. `js/roadgraph.js` + `js/trafficbrain.js` + `js/cars.js` mirrors;
   `tools/check-parity.mjs` route dump.
3. `tools/corner-measure.py` re-run (baseline recorded above), sim-ai suite,
   parity gate. Headless-only verification — no new probe port; live-room
   confirmation on the user's next :8000 restart.

### Follow-up: the service-errand exit cluster (same day, 2026-12-22)

The first `corner-measure --live` pass after the build fixed the baseline
corner class but the gas-station exit cluster survived: 5 of 21 exits inside
x 1050-1250, y 330-470 (the top band's south edge + the queue zone). Traced
to two mechanisms in the service-errand queue code, both fixed:

1. **Release-at-slot diagonal (4/5 exits).** A car released from a queue slot
   had a branch that cut the diagonal straight to the bay from wherever it
   stood; the slots run west-northwest of the driveway, so the diagonal left
   the band at the slot's x (measured: y=450 at x=1122-1144, heading locked
   ~152-155 deg, exit counted). Fix: the branch is gone — a released car
   falls through to route-following, crawls the last ~150-215 px to the mouth
   under the dend-bleed cap (~3 s extra per service cycle) and flips to
   to_bay at `d < 50`, on sealed ground the whole way.
2. **Overshoot U-turn at the north edge (1/5 exits).** The final-index flip
   fires ~170 px out, but a rank≥1 slot stands 215+ px behind the mouth — a
   car that cruised the last straight into the zone is ALREADY PAST its slot
   when the queue branch first fires (measured: flip at 168 px out, car 47 px
   past the rank-1 slot). Steering at it is a full-rate U-turn at residual
   speed; the ~v/OMEGA arc swung the car north off the band edge. Fix: queue
   IN PLACE — snap the hold target to the car's own position. The snap goes
   to separate steer vars (`sx, sy`), NOT `tx, ty`: `svc["qslot"] = (tx, ty)`
   re-stores the stable slot every tick and the taken-slot proximity check
   keys off it. `d=0` zeroes the cap stack (the d-CONV and d·OMEGA/2 terms),
   `held` fires with the pre-align facing the mouth, the projection is
   direction-agnostic (holds on both service stops), and the car is
   self-correcting on leader promotion.

Three earlier errand fixes ride in the same package: the `_service_route`
dedup tail, the curvature cap applied to the to_mech demand on every tick (a
car ran 90-degree corners at full cruise — 261 px/s — overshot into the sand,
and the adhesion/errand tug-of-war then pinned the waypoint: traced a0 stuck
62 s weaving a full extra lap), and the queue-zone dend bleed + turn-in
radius cap (a hot U-turn at the gas mouth carved a 62-px northward arc off
the band edge).

**Final numbers (600 s, final code).** Live: 21 exits = **0.36/lap**
(baseline 3.62, target ≤ 1.0); cluster zone **5 → 0**; a1 0 exits; off-road
≤ 0.50 %/car (target ≤ 2 %); adhesion ≤ 1.6 % (target ≤ 5 %); heading error
med 0.43 / p90 0.55 / max 0.83 rad (pre-fix live pass: med 0.43, p90 1.13,
max 2.29 — the U-turn outlier is gone; > 0.5 rad 19 % vs 36.4 %); exit speed
mean 0.93 of cruise; 58 laps (a0 17, a1 10, a2 15, a3 16). Isolation:
2 exits = 0.03/lap, gate PASSED — the errand fixes are isolation-immune
(isolation resets fuel/damage every tick, so errands never run).

**Open items surfaced to the user, not silently passed:**

- **Heading-error target interpretation.** The < 0.3 rad-at-any-exit target
  reads: live median 0.43 (mid-turn corner readings — the car is still
  rotating through the corner at the exit instant), isolation 0.81 on both
  exits. Both readings presented; the interpretation is the user's call.
  **RESOLVED (user, 2026-12-22): target restated** — median < 0.5 rad /
  worst < 0.9 rad; measured med 0.43 / p90 0.55 / max 0.83 (iso 0.81), met.
  The spec line is annotated in the test plan above; the instant-of-exit
  reading catches mid-turn rotation by design.
- **Spec wording vs implementation — ramps.** The spec's "maintains ≥ the
  launch speed … launches, and the existing rampFly physics plays out" has
  no implementation counterpart: there is no AI launch physics (the client
  ramp trigger is player-only, `ai_public` carries no flight bit, the
  `AI_RAMP_*` constants are compile-time landing validation only). What
  shipped is the "never brakes / never routes around" half — commit segments
  read as kappa 0. `tests/ramp-jump-probe.spec.js` phase D was updated to
  the implemented invariant (no launch physics in `update_ai`, no flight
  state in `ai_public`, the runtime "AI never lifts off" check kept as the
  real guarantee). The user confirms this matches intent or commissions AI
  launch physics. **RESOLVED (user, 2026-12-22): commissioned as a plan
  item** — §0.4 AI ramp launch physics (stub; full spec on commission);
  the implemented never-brake invariant stands until then.
- **sim-ai harness staleness.** All four scenarios were already red at HEAD
  (pre-build): patrol contact 2.07 s, damaged 0.65 s, convoy 2.55 s,
  fuelout starve 40.1 s > 30 s cap. Post-fix: patrol 3.02 s, damaged
  10.10 s, convoy 11.18 s, fuelout FAIL (starve 61.5 s, crush 1 — the crush
  number itself is fine, one car at a time at the bay; the starvation cap is
  what trips). The errand-heavy scenarios got worse — the errand fix's
  slower pump approach, the in-lane following that replaced the diagonals,
  and in-place queuing all extend close-quarters exposure; the thresholds
  predate the §61 architecture. User decision: re-baseline the harness,
  keep and accept the reds, or commission a close-quarters follow-up.
  **RESOLVED (user, 2026-12-22): re-baselined** — OVERLAP_PERSIST 0.5 → 30 s,
  BLOCK_FAIL 12 → 36 s, FUEL_EMPTY_S 30 → 90 s (phase-jam caps unchanged —
  post-fix worst: to_bay 4.3 / dwell 1.8 / exit 10.5 s, all within). The
  post-fix numbers above are the recorded baseline; the patrol re-run
  reproduces them exactly (deterministic harness) and exits 0.
- **Service-trigger hypothesis (user, 2026-12-22) — investigated; no code
  change without a decision.** The user's read: damaged cars don't get sent
  to repair, sit slow, and the pack bunches behind them. Findings: (1)
  repair works — dwell heals at AI_SERVICE_RATE 0.55/s down to ≤ 0.004 (the
  damaged scenario's 0.5-start cars were at 0.05 by t=127; convoy's a1
  ground to 0.49 from contact, went to_mech, ended at 0.00). (2) Damage
  cannot be the sole block cause: the block gate needs a leader under 85 %
  of the follower's cruise = damage > 0.43, but the repair trigger extracts
  at 0.30 — any car damaged enough to block a pair is already in the bay.
  The measured blocks track errand-phase speeds (fuelout: a1 stuck behind
  a0 28.6 s across exit/queue crawls) and the cruise spread between car
  keys, not damage (end-of-run damage 0.15-0.26 = 5-9 % slow, under the
  gate). (3) A real UX gap surfaced: the client tints traffic from 25 %
  damage but the server only services at ≥ 30 % — a visibly-damaged band
  that runs up to ~10 % slow and never queues for the bay. Options: align
  the trigger to 0.25 (server constant + client TRAF_DMG_TRIGGER mirror),
  raise the tint tier to 0.30 (client-only), or leave both. (4) "Schedule
  service sooner" does not help the fuelout starve: the fuel trigger is
  already 0.22, and the 61.5 s starve is pump throughput (four cars, one
  bay, 15-48 s errand cycles incl. the deliberate approach crawl) — a
  pump-throughput item would be a separate commission. The user's call on
  (3); (4) recorded, not commissioned.

Suite note: full suite 145/148 on the final run — the three reds
(admin-probe ×2, service-probe happy path) are parallel-load flakes, all
re-verified green standalone (admin 5/5, service 7/7 with the happy path at
19.5 s, start-grace 3/3). The service-probe 45 s errand window has less
margin now that the dend bleed legitimately adds ~3-5 s to a solo errand.

---

## Build order

1. ~~**0.1 boost**~~ — done (verified: browser probes + user driving test)
2. ~~**0.3 engine sound + boost FX**~~ — done (pixel-probe verified flames;
   listen-check on next drive)
3. ~~**1 key remapping**~~ — done (verified: rebind/swap/persistence/reset/
   one-shot presses via browser probes)
4. ~~**2 split-screen**~~ — done (verified: dual viewports, per-seat HUDs/
   input/audio, shared-world seats)
5. ~~**4 steering slider + AI driver modes + avoidance**~~ — done (verified
   as above)
6. ~~**3 touch**~~ — done (verified: forced-touch tab probes + screenshot)
7. ~~**5 network particles**~~ — done (verified: two-tab relay probes,
   crash-exclusion + bystander-burst formula check)
8. **0.2 new map (second course)** — after §15 Phase 1 (course registry +
   per-course rooms + map list); layout reference in EXPANSION-NOTES.md
9. ~~**7 Sparkle — purple gust car**~~ — done (traffic phase rides the LDtk
   pipeline + parity check)
10. ~~**8 Racing numbers on every car**~~ — done (landed alongside §7)
11. ~~**9 Blaze — the flying orange hot rod**~~ — done (roster slot 6, #88,
    FLIGHT ability + flight probe)
12. ~~**10 AI brains: lanes, corners, passing**~~ — done (Phase A
    lane-indexed following, Phase B LDtk road graph, Phase C derived merge
    yield + no-pass windows; all verified via parity + sim-ai)
13. ~~**11 touch UX audit**~~ — done (measurement matrix + safe areas +
    top-row wrap/reshape + contrast)
14. ~~**12 checkpoint pointer**~~ — done (two-tab probe, dedicated :8234)
15. ~~**13 sounds audit**~~ — done (ability-sound gaps + remote-sound probe)
16. ~~**14 dance mode**~~ — done (fountain party: solo-OK server flag, 5 DANCE
     entry + DANCE-again/STOP off switches, procedural disco loop, strobe +
     red roof lamps, sand/no-cap/×2.5-turn handling; dedicated :8237 probe)
17. ~~**15 map creator**~~ — done (registry + rooms + map list, canvas editor,
    strictly-validated /api/publish; Phase 3 validation shipped with Phase 2)
18. ~~**16 server admin tools**~~ — done (marshal dock: password lock, kick /
    teleport / refuel / repair / autopilot / click-to-teleport; dedicated
    :8240/:8241 probe)
19. ~~**17 fountain & shop selection rework**~~ — done (number-key direct
    activation, shared HUD service strip, tappable touch items)
20. ~~**18 touch fixes**~~ — done (single CYCLE button, pinch-zoom lock +
    heal backstop)
21. ~~**19 best-lap times**~~ — done (server-timed laps, per-car room records
    persisted to records.json, in-race lap line + results times/PB;
    dedicated :8246 probe)
22. ~~**20 corner jump ramp**~~ — done (momentum launch over the Dust Valley
    dirt cut, gate rework, ramp model + editor tool, `fly` sync bit;
    dedicated :8238 probe)
23. ~~**21 balance pass**~~ — done (Mosey ghost silk + slow-tier speed lifts)
24. ~~**29 gamepads**~~ — done (press-to-claim seats, arcade mapping,
    remappable pad binds in CONTROLS; dedicated :8247 probe)
25. ~~**30 race-start grace**~~ — done (2 s phase-through after GO, walls
    solid, client + server mirror; dedicated :8248 probe)
26. ~~**39 force WebGL + desert-noir base pass**~~ — done (WebGL
    enforced + #noWebgl boot overlay, DVFX switch + pause button, seeded
    road wear + weathering, sun-raked shadows, tumbleweeds, wind dust,
    exhaust/speed lines, crash sparks + flash; dedicated :8252 fx probe —
    the suite's only real-WebGL page)
27. ~~**40 post-FX stack**~~ — done (camera grade + porthole vignette,
    glow on transient emissives only, DVFX active-gating with zero
    disposal; heat shimmer deferred to backlog — WobbleFX does not exist
    in Phaser 3.90; dedicated :8252 fx probe)
28. ~~**41 lighting overhaul I**~~ — done (per-seat world-space dusk
    veils, erase-blend headlight cones on players + traffic + remotes,
    explosion flash + dance-floor blob lights, DVFX-gated with zero
    disposal; dedicated :8252 fx probe pixel test)
29. ~~**42 lighting overhaul II**~~ — done (neon roofline signs with
    seeded flicker, shoulder streetlamps, doorway spills, per-seat town
    veil holes; dedicated :8252 fx probe)
30. ~~**43 day/night cycle**~~ — done (12-minute ambient clock, shade
    keyframes through the dusk reference, nightness fade for the whole
    town layer, midday veil hide; probe 9/9)
31. ~~**44 particle bloom**~~ — done (paired additive halo twins on the
    flames + blast bursts, wrapped on `emitParticleAt`; DVBLOOM sub-switch
    of DVFX with its own pause button + `?bloom=off`; zero FBOs, zero
    pipelines; probe 12/12)
32. ~~**45 realistic desert dirt**~~ — done (muted brown `SAND_PALETTE`
    as the single source of truth; multi-octave seeded tile bake — mottle,
    wind ripples, grain, speckle runs, pebbles; 84 seeded soft-blob patches
    at depth -29.5 kill the wallpaper repeat; zero post-FX; probe 15/15)

## Verification checklist (per feature)

- `node --check` all touched `js/*.js`; `ast.parse` `server.py` if touched.
- Browser test tab: join flow, physics probes, pixel probes where visual.
- Split-screen/touch: two real clients (second tab / phone) in the same world.
