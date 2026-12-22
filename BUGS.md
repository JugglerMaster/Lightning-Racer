# Bugs

Running list of known bugs and fix notes. Add new items at the top.

## Fixed

- **"Two players on one PC: missing mini map + seat order by first key
  press"** (reported in play 2026-12-18 via marshal ping ping-97c22e; closed
  2026-12-22 — superseded by §55 + user decision, no code change): three
  items, all resolved. **(1) mini map** — intentional, not a regression:
  split-screen HUDs go compact and the map only draws when not compact ("no
  room for it in split-screen", `js/hud.js:585` / `js/main.js:2271`); a
  design call, no action taken. **(2) seat order** — first-press-wins no
  longer exists: §55 (commit f410b8a, user decision 2026-12-18) removed
  press-to-claim entirely; each seat declares its input device at login
  (join-overlay INPUT DEVICE toggle — KEYBOARD default, GAMEPAD optional)
  and a pad drives only its assigned seat (the CONTROLS GAMEPAD ASSIGNMENT
  row), so no stray press can take a seat. **(3) persist the player→seat
  order** — decided against by that same decision: §55 made the wiring
  session-only by design ("nothing about pairing survives a reload"; the
  per-seat button table keeps persisting as §29 built it); the user
  confirmed the close on 2026-12-22. Evidence:
  `reports/20261218-inc-20261218-202932-144619.md` + its addendum.

- **"Move car 4,5,6 to the right and handle the road under"** (marshal ping
  ping-62e032, 2026-12-18 batch, layout request; fixed 2026-12-21): the user
  pointed at car 4 (Ridge) — parked at x 1345, y 1584, half-on the mechanic
  driveway: the pavement strip is x 1250–1350, so Ridge's stall [1330,1360]
  straddled the band's east edge and its painted side line (x≈1348.5), while
  cars 5/6 (Sparkle/Blaze at 1405/1465) sat on bare sand east of the lot. Fix:
  cars 4/5/6 shifted 60 px right (Ridge 1345→1405, Sparkle 1405→1465, Blaze
  1465→1525) in BOTH the js/world.js PARKED_CARS defaults and the authoritative
  ldtk cars layer (regenerated with tools/make-course-ldtk.mjs; the server reads
  the same file and tools/sim.py gets geometry injected — no separate literal).
  No band change: the garage driveway mouth (x1250–1350) must stay separate from
  the fountain spur mouth (x1550–1650) — gate G4 (1400,1800) snaps to the
  unbroken bottom rim between the two mouths (js/world.js:104-107), so extending
  the driveway east would merge the mouths and destroy that segment. What the
  shift buys: Ridge's stall is 40 px clear of the driveway edge; the repair
  queue gap widens 92→152 px (Mosey holds its west edge at 1223, the service
  queue spot (1300,1610) stays on the driveway); the auto-sized showroom lot
  slab (js/main.js — "course files may move the cars, the lot follows") grows to
  x[1050,1558] y[1532,1632], so the moved cars sit on the paved-looking lot and
  the bay lines + floor labels (drawn car-relative) follow automatically; the
  slab's 8 px overlap onto the spur's west edge hides the spur's side line under
  the slab exactly like it already hides the driveway's (slab paints above the
  road lines — same pavement family). The autopilot's parked-row scan and
  tight-spot crawl cap are distance-based (scene.parked), so they follow the new
  positions unchanged. Verified: tools/check-parity.mjs 17/17 OK (3000-tick
  client-vs-sim physics + parked agreement); tools/roadlines-golden.mjs OK
  (mouths bottom 2 unchanged — rim/gate geometry identical); RED/GREEN geometry
  check (Temp verify-ping-62e032.mjs, js/world.js in a vm): HEAD fails (Ridge
  stall straddles the driveway edge, 92 px gap), working tree passes 13/13
  (stall clearances, 152 px gap, slab extents). Lands on the user's next :8000
  restart (ldtk) / hard refresh (world.js).

- **"Cannon should throw them back more"** (marshal ping ping-b6aad4,
  2026-12-18 batch, tuning request; fixed 2026-12-21): the cannon blast's
  knockback was a 120 px/s impulse on the decaying gk field — total shove
  ≈ 120/3.5 ≈ 35 px, a tap rather than a throw. The same 120 was mirrored on
  every knock path: the player blast (tools/sim.py `apply_blast`, also the
  online server's sim scene), the offline client (js/cars.js player + traffic
  branches), and the server's AI-traffic relay (server.py). Fix: one tunable
  constant, `CANNON_KNOCK = 240`, added to all three files and wired into all
  four knock application sites (sim player blast; cars.js player + traffic;
  server.py AI relay) — the low end of the 240-300 range the ping implied, so
  a hit now throws ~69-71 px instead of ~35 px (2x) without over-tuning. The
  gk decay (exp(-3.5·dt)) and the 40 px blast radius are unchanged. Verified
  by loading HEAD's sim.py and the working tree side by side and running the
  REAL `apply_blast` on each (verify-knock.py): RED (HEAD) impulse 120 px/s →
  35.3 px shove; GREEN impulse 240 px/s → 70.5 px shove (analytic v0/3.5 =
  68.6, the 60 Hz discrete sum lands ~70.8), direction away from the blast,
  shooter skipped, damage +0.22 unchanged. py_compile + node --check clean, no
  stray `* 120` knock left. Server-side files (sim.py, server.py): land on the
  next :8000 restart; cars.js is the offline path — live after a hard refresh.

- **"Random car lights here"** (marshal ping ping-632caf, 2026-12-18 batch,
  cone-pool-churn half; fixed 2026-12-21): the dusk veil's headlight cones were
  re-poured every frame into a fixed pool of DUSK_LIGHT_CAP = 10 slots, sorted
  nearest-first. When the candidate set shifted (cars crossing, entering/leaving
  the viewport) the distance order changed and a slot's cone image jumped from
  one car to the next — lights visibly popping/teleporting at the viewport edge.
  The silk-ghost half of this ping landed earlier with ping-371dfa; this is the
  slot-jumping half. Fix (client-only, js/main.js): persistent slot ownership —
  updateDuskSeat now keeps a `duskSlotOwner[seat]` (slot -> car id) and reuses
  the slot a car already holds instead of re-pouring by distance; new keys take
  a free slot, and when the cap is full the farthest non-local is evicted (an
  edge pop is far less noticeable than a mid-screen teleport). Car ids come from
  a new stable `id` on the remote player/AI box feeds (js/remote.js). Verified on
  a private :8233 with a headless probe that stubs aiBoxes with three cars and
  swaps two of them across the distance order: RED, two cars' cone slots jumped
  (1->3, 3->1); GREEN, every car kept its slot. The hidden-traffic/silk ghost
  filter re-checked clean. Client-only: live on :8000 after a hard refresh.

- **"When another player refuels, I get the words on my screen"** (marshal
  ping ping-182a7f, 2026-12-18 batch; fixed 2026-12-21): the online HUD prompt
  table aliased. server.py built `scene.huds = [{"prompt": ""}] * max_players`
  — N references to ONE dict (Python `*` aliasing) — so the sim's per-seat
  prompt writes went into the shared dict and were mirrored onto EVERY seat's
  row (server.py `player.prompt = sim_scene.huds[seat].get("prompt","")`), and
  the client — which online only mirrors the row — showed the other player's
  'REFUELING...' / 'TANK IS FULL' on your own screen. Fix (server.py, one line):
  build an independent dict per seat, `[{"prompt": ""} for _ in range(
  self.max_players)]` — the shape tools/sim.py already uses offline. Verified on
  a private :8233 with two headless tabs (the watcher joins first, the refueler
  second, so his write lands last in seat order): RED, the watcher's row AND HUD
  carried the refueler's 'REFUELING...'; GREEN, the refueler still sees his own
  prompt while the watcher's row + HUD stay ''. Server-side: lands on the next
  :8000 restart.

- **"Cannon also goes through objects after it explodes. Should die when it
  explodes"** (marshal ping ping-e2d598, 2026-12-18 batch; fixed 2026-12-21):
  the cosmetic shell outlived the real one. The sim owns the real projectile and
  pops it the instant it eats a car, but each tab also draws a cosmetic shell per
  snapshot row that flew its OWN copy of the path and only died on its own
  range/wall clock (js/remote.js spawnShell/applyShots) — so when the real shell
  detonated early on a car mid-flight, the row vanished but the cosmetic kept
  flying straight past the burst. Fix (client-only, js/remote.js): applyShots now
  reconciles — every cosmetic shell records its owner at spawn, and after
  processing a snapshot any shell whose nearest same-owner row is farther than
  60 px is destroyed with its row (60 px is >2x the ~25 px worst case of 33 ms
  snapshot staleness at 600 px/s, so a live shell never blinks out). Verified on
  a private :8233 (headless; admin-teleport behind a slowed AI car, fire Ridge):
  RED, the shell outlived its row by 234 ms; GREEN, it died with the row 4 ms
  after detonation. Client-only: live on :8000 after a hard refresh.

- **A first load with a stale cache got yanked mid-play 30 s in**
  (user ask: "fix it so it doesn't do that for a first load of the page… catch
  the stale load immediate and force a refresh before it gets in" — applies to
  every device; fixed 2026-12-21): the stale-build handshake's first check ran
  30 s after load, so a page that reached the browser stale — a cache entry
  that predated the no-cache headers, or a bfcache resume that revalidated
  nothing — played fine and then took the toast-and-reload while the player
  was driving. The stamp itself was never the problem (the id handed at load
  matches the server at that instant); what was wrong was WHEN the check ran.
  Fix (client-only, `js/buildcheck.js`): the first check runs at load — a page
  that just came off the server matches by construction and falls straight
  into the 30 s cycle (fresh first loads never wave); a stale one is caught
  before the player is in (the reload lands during boot, measured +1.6 s);
  and a `pageshow` listener re-checks bfcache resumes immediately instead of
  trusting the frozen timer. §26 preserved: tabs left open across a redeploy
  still wave on the 30 s cycle. Verified on a private :8233 with a mock
  (:8234) that doctored the first load's stamp — the "cache lied" case: RED,
  the old code caught nothing at boot and the wave arrived +34.6 s; GREEN,
  boot catch +1.6 s, the reloaded page quiet for 35 s (no loop), fresh loads
  single-nav with no toast, `pageshow(persisted)` re-checks, and an open tab
  still waves on an edit (+28.6 s).

- **Restarting the server forced every open tab to reload 10-20 s in**
  (user-reported: "when I restart the python server, it always makes users
  refresh the game after about 10-20 seconds into it"; fixed 2026-12-21):
  the stale-build handshake's id was frozen at server startup —
  `BUILD_ID = _compute_build_id()` ran once in module scope — while the
  server serves code live from disk. After any edit between startup and a
  restart, the restart minted a brand-new id out of thin air: every open tab
  saw drift on its next 30 s poll and took the buildcheck reload wave 10-20 s
  in (depending on poll phase) — even tabs that had loaded the post-edit code
  and were already current. Evidence: the live :8000 server (started 11:25:29,
  before the 11:33/11:42 js edits) served `c17f5087af` while a fresh server
  computed `a26e548a2c`. The reconnect path itself was ruled out first with
  two headless two-player repros on a private :8233 (kill + restart under
  both pages: rejoin ~2.6 s, cars responsive, zero navigations, no errors).
  Fix: `current_build_id()` computes the id per request — two passes must
  agree, so a file caught mid-write can't fake a drift — making restarts with
  no new edits id-stable (no wave) and letting an edit reach open tabs within
  one poll without any restart. `race_debug.py`'s incident capture imports
  the function instead of the frozen global. Verified on a private :8233:
  poll stability, edit-propagates-without-restart and restart-inertness all
  pass, plus a two-player end-to-end run (no wave, rejoin 2.7 s, responsive
  cars). Server-side: lands on the next :8000 restart — that restart waves
  every tab once (the adoption wave: open tabs are stamped with the pre-fix
  id), after which restarts are quiet.

- **Sets of "random headlights" with no cars under them** (reported via
  marshal ping ping-6bf315 + the in-game report "like 4 sets of headlights, I
  wonder if this is where the cars spawn"; fixed 2026-12-21): the dusk veil
  was lighting for hidden traffic. Online the local traffic set is hidden at
  join (`onNetWelcome` — the server drives the AI, the remote proxies render
  instead) and `updateTraffic` never runs for it (gated on `!this.multiplayer`
  at both call sites), so the four containers sit frozen wherever attract-mode
  left them, still in `this.traffic`. `updateDuskSeat` pushed every traffic
  container into the headlight-cone pool regardless of visibility: four
  glowing cone-shaped holes punched through the dusk veil with no car sprite
  underneath, sitting around the AI spawn ring. Evidence: 4 sets = the 4
  hidden cars; the ping's pre-snapshot rules out a real car (no AI within
  300 px, Dad's inputs all zero) while the ping point (2432, 1741) sits on
  the spawn ring — ~70 px from Mosey's spawn grid point (2480, 1792), and the
  probe run's frozen `ai_mosey_moss` at (2392, 1729) was ~42 px from the ping
  point with a ~150 px cone reach. Fix: `updateDuskSeat` skips hidden
  containers; the leave path re-shows the set, so offline dusk keeps its
  beams. Verified with a headless probe on a private :8233 server (warp next
  to a frozen spawn, force one dusk pass, match erased cones against hidden
  containers): negative control RED — a cone sat exactly on hidden
  `ai_mosey_moss`; fix GREEN — no ghosts. Client-only — live immediately, no
  restart needed. Evidence: `reports/20261221-inc-20261221-121625-8a9544.md`.

- **Hits deal damage but feel dead online: no crunch sound, no particles, no
  shake** (ping-9e4f33 FX follow-up; found while triaging the ping-a715df
  "no damage" re-file after the damage parity fix landed; fixed 2026-12-21):
  `crash()` — the crunch sound, particle burst, camera shake and CRUNCH!
  popup — is gated on `player.crashCooldown`. Offline, `updatePlayer` decays
  it every frame; online (since §50) `updatePlayer` never runs for joined
  seats, and `onNetWelcome` arms a 0.6 s spawn grace nothing decrements — so
  `crash()` returned at the gate on every online hit since join. Damage still
  climbed (the server mirror owns the gauge), so the re-file read as "no
  damage" when the gauge was actually moving. Fix: the remote tick's
  local-seat interpolation loop decays the timer each frame (same unclamped
  `-= dt` as the offline line). Coverage gap that let it through: the prod
  smoke asserted the gauge, not the feel — it now asserts the crunch sound +
  particle burst fire on the ram and that `crashCooldown` decays past zero (a
  stuck 0.6 join grace would fail). Verified on a private :8233 server: sound
  x1, burst x1, `crashCooldown` -0.033 at assertion time, own damage 0.000 →
  0.200, AI damage climbing, traffic:true relay present. Client-only — live
  immediately, no restart needed. Evidence:
  `reports/20261221-inc-20261221-121625-b9e9d5.md` — the ping-a715df re-file's
  own watch window is clean (dmg 0 through all 132 rows, no crash event in the
  ring), so the re-file described the silent-hit feel, not a server eating
  damage.

- **Traffic hits deal no damage to the player car** (reported via marshal ping
  ping-9e4f33; fixed 2026-12-20): one-sided damage — the hit relay fired (the
  client's TRAFFIC HIT toast, "traffic hit" at the top of the screen) and the
  AI took its damage bump, but the player took nothing. The ping's watch rows
  prove it: Dad accelerating into traffic at 435 px/s with dmg stuck at 0 for
  the whole 21 s window while ai_comet held 0.2 and ai_ridge 0.29. Mechanism:
  since §50 the server sim owns the gauges — the client's `onNetHit` runs its
  local `crash()` for the FX, but the next snapshot overwrites that local
  damage with the sim's value (0), so the bar never moved. Offline parity is
  the spec: `collideAI` crashes the player car on every landed hit over
  80 px/s (js/cars.js). Fix: both player↔AI hit paths — the solid-contact
  pass and the §38 phase-through stage/countdown pass — now land a
  player-side crash server-side: `_get_sim_local(player)` →
  `simmod.crash(..., emit=False)` + mirror `player.dmg` back so this tick's
  snapshot carries it (the §50 pair-loop pattern). Boulder charge and
  silk/flight phase-through stay ability-protected (unchanged). The coverage
  gap that let it through: prod-smoke only *printed* own damage — it now
  asserts own damage climbs off a traffic:true relay. Verified on a private
  :8233 server: negative control (fix stashed) reproduced the bug live —
  impact-310 traffic relay, own damage 0.000 → 0.000; with the fix,
  0.000 → 0.190 (§50 formula). Needs a :8000 restart to land (server.py).
- **Hitting cars does no damage: seat-vs-seat crashes relay pre-crash gauges,
  AI hits are invisible below the 25% tint** (reported via marshal ping
  ping-1cb022; fixed 2026-12-20): two stacked mechanisms. (1) The rammer's
  damage never reached anyone: since §50 the server sim is the authority, and
  `tick_once` mirrors sim→player BEFORE `resolve_contacts` runs — so the pair
  loop's `crash()` writes the fresh crash damage into the SIM cars, but
  `_sync_players_to_sim` then copies the stale `player.dmg` (mirrored pre-
  contact) back over them, and the same-tick broadcast relays the pre-crash
  row. Instrumented proof: the sim applied 0.000→0.133 with every i-frame
  gate at zero (the chargeGrace hypothesis was wrong), the client saw 0.000;
  AI damage escaped only because it lives in the `ai["damage"]` dict, not the
  sim car. Fix: the pair loop carries the post-crash gauge onto the Player
  rows so this tick's snapshot is fresh, and `_sync_players_to_sim` stops
  copying fuel/damage/boost back — the sim owns the gauges (the only
  intentional Player→sim writers are `_sync_player_to_sim` join/warp and
  `_sim_admin_gauges`, which already write both sides). (2) The AI side read
  as "no damage" too: server damage was climbing (live room 0.07..0.33) but
  remote AI rows only tinted past 25% and there was no per-hit feedback, so
  the first hits were invisible. Fix: the player↔AI hit relay carries
  `traffic: true`, `onNetHit` pops TRAFFIC HIT like the offline `collideAI`
  pass, and remote AI rows tint on any landed hit (the >0.25 tier is now the
  grime step toward 0.6). Verified with a headless two-tab repro: charger
  0→0.120, struck 0→0.120 at impact 192.5, sustained chase does not re-fire
  (closing<80). Needs a :8000 restart to land (server.py).

- **Invisible Mosey keeps casting a headlight cone through the dusk veil**
  (reported via marshal ping ping-371dfa, repeat of the pinned ping-20765d
  root cause; fixed 2026-12-20): silk-ride hides the Mosey with
  `entity.container.setAlpha(0)`, but the dusk headlight cones are world-space
  entries outside the car container and `updateDuskSeat` pushed a cone per
  `playerBoxes()` entry without checking the silk state — every other seat
  saw a ~150 px light hole where an invisible car was. Fix: `playerBoxes()`
  grows an explicit `silk` bit (ability up + car_mosey, distinct from
  `phasing` which also covers ramp flight) and the cone collector skips silk
  ghosts; locals keep their cones, Blaze flight/ramp boxes stay lit, traffic
  untouched. Client-only — live immediately, no restart needed.

- **Race start: cars circle the start line instead of sitting in the grid**
  (reported in play 2026-12-18 via marshal ping ping-c742c9; evidence:
  `reports/20261218-inc-20261218-154418-2dadfa.md` + its addendum; fixed
  2026-12-18): the cars circled once around the start line instead of
  turning and sitting in their exact grid slots. Root cause: since §50,
  staging is server-authoritative — the client's staging driver only chases
  the slot in a straight line (no reverse, no in-place spin, no pathing;
  `js/main.js:745-786`) while the server sim kept statics solid through the
  stage/countdown window even though the client phases through everything in
  that same window (`STAGE_PHASE_GRACE`, `js/cars.js:123-132`). A car
  clipped by a static couldn't dock and the straight-line chase circled the
  obstacle until the 20 s stage timeout. Pre-§50 the local magnet-glide +
  in-place spin (`js/main.js:789-804`) is what made the car "turn and sit in
  the exact spot". Fix: the server-mirrored `STAGE_PHASE_GRACE = 30.0`
  (armed at `_start_race` and for stage/countdown joiners, zeroed in
  `_end_mode`; GO re-arm unchanged) — probe test 3 verified pre-fix RED /
  post-fix GREEN, parity 17/17. The capture-time auto-diagnosis
  ("sand_speed_cap") is the room state after the race had ended, not the
  bug. Known residual: the AI idle ring (34 px) is wider than the server
  arrival ring (30 px) — a 4 px deadband where a stopped car waits out the
  timeout; follow-up to align the rings. The live :8000 server picks the fix
  up at its next restart.

- **AI fuel-out pileup at the gas pump: queued cars lock into a 16-second
  grind while an exiting car crawls through them** (reported via marshal
  ping 2026-12-17 ping-34cafd "AI stuck — stuck hitting each other";
  root cause verified 2026-12-17 with the new `tools/sim-ai.py fuelout`
  scenario; fixed 2026-12-18): all four AI ran dry at once and converged
  on the single pump. The live room showed every car at fuel 0 — a2 mosey
  0.08 and a3 ridge 0.12 stopped dead at the pump, a0 comet (dmg 0.96)
  and a1 boulder (dmg 0.83) still coasting in at 52.8 / 32.9 px/s — a
  transient pileup that self-healed. The headless repro (four cars
  staggered along the pump approach at fuel 0.05, the clustered shape)
  turns the transient into a measurable jam: **16.1 s of continuous
  contact** between two queued cars at the stand-off (fail threshold 0.5
  s), **16.3 s** of mutual block time (a1↔a2 pressing each other, neither
  advancing), queued cars starving below 0.10 fuel for up to **32.9 s**,
  and a car entering the bay at ~100 px/s taking **0.24 collision
  damage** grinding through the cluster. A distributed spawn (cars
  running dry across the map, arriving staggered) drains the same queue
  cleanly — max contact 0.27 s — so the jam is cluster-dependent, which
  is why it is intermittent in live play. Mechanism: every queuer
  targets the SAME stand-off point and holds within 55 px of it with no
  spacing rule between them, so steering convergence fights the 42 px
  MTV separation floor and settles into a grinding equilibrium at ~32-38
  px; the hold radius keeps them 130 px from the mouth, so the d < 50
  advance check never fires while busy; meanwhile the exiting car's
  merge yield counts the held queuers as loop traffic (they sit within
  ~130 px of the mouth, AI_MERGE_R) and crawls at the 12 % cap through
  the same zone, extending the cluster until AI_MERGE_MAX = 4 s forces
  the merge and the exit car physically pushes through. Fix
  (server-only queue rework + corner hold; the lane-keeper mirrors in
  js/cars.js): the busy-hold queue became a real stand-off queue — when
  busy, every queuer retargets unconditionally to a ranked slot along
  the approach (rank 0 nearest the mouth, `AI_QUEUE_GAP` spacing,
  alternating `AI_QUEUE_LAT` lateral so a stopped follower never sits in
  the stopped leader's lane; `AI_QUEUE_STANDOFF` keeps rank 0 outside
  `AI_MERGE_R` so the exit's merge yield never sees the queue), a
  distance-scaled cap + `AI_QUEUE_CREEP` crawl + `AI_QUEUE_CONV` servo
  walk each car onto its exact slot point, slot assignment is stable
  until release, release is rank-gated (the old list-order rule let a
  farther car jump the queue — measured: a0 took the bay at 8.2 s while
  the true front car, a2, sat at its slot for 24 s), cars inside the
  merge zone back out to a slot, and busy frees only when the exiting
  car has passed the mouth waypoint AND cleared it by `AI_EXIT_CLEAR`
  (the old release fired 128 px BEFORE the mouth — the head-on
  symptom). The to_bay crawl got a tangential-capture guard (a ~100
  px/s orbit has a ~53 px turn radius, wider than the ~50 px slot
  distance — the cap halves when the slot is off the nose), an
  alignment-ramped unlock curve, dwell `face` pre-alignment, and a
  coast-bite that cuts the throttle once the remaining coast lands
  inside the ring. The "cars hitting each other" half was lane
  compression at sharp nodes (~43 px of separation vs the 42 px contact
  floor): the follow-drag window is role-based now (a faster car ahead
  is overtaking, not leading) and a 270 px corner approach hold
  pace-matches any slower leader ahead through the compression zone —
  both mirrored in js/cars.js. The fuelout repro's own 18 px spawn step
  put every pair inside the 42 px floor at t=0; it is 27 px now, with a
  uniform spawn speed. Result (fuelout 120 s): exit 0 verdict ok —
  contact 16.1 → 0.42 s, starvation 32.9 → 29.0 s (cap 30), block 16.3 →
  2.6 s; a 132 s lockstep replay holds every pair under 0.5 s. Details
  in the AGENT_NOTES claim row.

- **Invisible gate posts crashed cars between races** (reported via marshal
  ping 2026-12-17 — "hitting object that's invisible"; fixed 2026-12-17):
  the §50 physics port (`tools/sim.py`) collides cars against the gantry
  posts (`collide_gate_posts`), gated on `scene.gateGantry['visible']` —
  but `Scene.__init__` hardcodes the flag True (the parity fixtures never
  flip it) and `server.py` never set it either, while the client only
  *draws* the gantry while a race is up (`js/main.js` `updateGateFx`:
  race mode, any phase except staging). Between races the posts were
  invisible but solid: driving around the map crashed cars against
  nothing at the gate lines — the ping's crash cluster ((2628,1748)
  impact 298, (2611,1729) impact 107, (2589,1776) impact 89) sits exactly
  on G3/G4's posts. `tick_once` now mirrors the client's rule every tick:
  `visible = mode == 'race' and mode_phase != 'stage'` — solid during
  countdown/racing/results (the client draws them then too), inert during
  staging, tag, dance and free roam. Repro (private :8251 server, raw-WS
  driver): driving at a G0 post at 350 px/s crashed twice (impact 315 +
  81.5) and wedged at speed 1 before the fix; after it, zero crashes and
  the car drives through at full speed.

- **AI traffic cars orbited corners and stalled at gates** (reported in
  play 2026-12-16; fixed 2026-12-16): loop traffic ground to a halt at
  corners and gate lines — worse the faster it went (the marshal dock's
  `ai_speed` knob made it obvious) — instead of turning through. The
  lookahead was clamped per road band: a car near a band's end had its
  aim point pinned to that edge and circled the corner chasing an aim
  that could never advance (an orbit deadlock). Fixed with **cyclic
  arc-length aim**: `ring_ahead(x, y, dist)` (server.py) / `ringAhead`
  (js/roadgraph.js) project the car onto the cyclic loop polyline and
  advance `dist` px along it in the traffic direction, wrapping corners
  and the loop end, so the aim point always points down the road. The
  `adhereBand` latch that compounded the deadlock is removed —
  continuous aim supersedes it; the adhesion trigger, the release check
  against the NEAREST band's centerline + canonical direction
  (`lat < 18 && align_err < 0.55 && on-road`), the adhering turn-rate
  bump (2.6 vs 1.9), avoidance zeroed while adhering and the absolute
  adherence speed cap with its diff term stay. Sharp-corner braking
  (330 px/s target, `max(240, speed x 1.1 s)` brake zone) keeps the
  turning circle inside the corner instead of overshooting onto the
  sand at pace. Mirrored exactly in `server.py` `update_ai` and
  `js/cars.js` / `js/trafficbrain.js` (parity rule);
  `tools/check-parity.mjs` + `tools/dump-course-state.py` now sample
  both ring-ahead implementations (18 samples, EPS 1e-6). Repro clean
  at 100/120/150/200% paces; `tools/sim-ai.py` patrol strictly
  improved (the damaged/convoy failures are pre-existing at baseline).

- **Kid autopilot wedged at the start gate and corners** (reported in
  play 2026-12-16; fixed 2026-12-16): two stacked brake wedges, both
  rooted in the 40 px `stopDist` floor braking with no way out.
  (1) *Phantom closing*: remote vehicles were scanned with
  `vx = 0, vy = 0`, so a pace-matched lead read as fully stopped — the
  floor braked the car to a standstill, the lane pass (closing ≥ 18
  px/s) could never arm, and `if (avoided) ai.stuck = 0` zeroed the
  stuck counter every frame so the recovery never fired: a permanent
  brake deadlock. `aiTrackVehV` now tracks per-proxy velocities
  (frame-to-frame diff, 300 px teleport guard, 0.25 lerp). (2) *The
  gate-post pin*: a gate post dead-ahead braked at the same floor, but
  posts (`veh: false`) never set the wedge flag, so the same
  `avoided && !wedge` reset pinned the car against the G0 posts for
  12–20 s at 100% pace — with no speed there is no steering authority
  to funnel around the post. The wedge flag is now set for ANY close
  dead-ahead obstacle (`ahead < 70`): `update()` keeps the escalating
  reverse armed, the car backs out and re-approaches with room to
  steer. Safe at speed — a car moving ≥ 20 px/s resets `ai.stuck`
  every frame, so the flag only bites when the car is genuinely slow.
  (3) The lane pass's flank choice counted flank obstacles instead of
  room and tied to the road edge when one gate post stood off each
  side of the lead (the car then oscillated post/edge); it now commits
  to the flank whose nearest crowding obstacle is farthest
  (`lClear`/`rClear`). Verified: grid + corner lead wedges escape, the
  100% GO launch clears the gate in ~2 s and cruises at ~290 px/s, 200%
  pace clean, `tests/ai-driver-probe.spec.js` 2/2.

- **Six-gameplay-fix sweep** (reported in play, fixed 2026-12-09): (1)
  Ridge's CANNON was invisible and ineffective in MP — `main.js` never
  registered the server's `blast` handler and there was no way for a remote
  seat to see the shell at all: the shooter now relays a `shot` (origin +
  velocity), the server clamps it within 60 px of the shooter and relays it,
  and the receiving tabs spawn a visual-only shell that flies and expires
  silently; detonation stays shooter-authoritative and the blast knockback
  rides a new `gkx/gky` impulse field (a plain vx/vy impulse gets swallowed
  by grip/clamp before it can move the target). (2) Race staging circled
  past the start line — the grid columns started *past* the line (x
  1435/1470 vs the 1384–1416 start band) and the approach never braked, so
  at full throttle the turn radius was wider than the arrival zone: the grid
  moved in front of the line (front noses ~20 px short of it), approach speed
  is now capped by `clamp(dist*2, 45, 260)`, and the ≤ 55 px dock phase
  magnet-glides onto the exact slot and rotates the heading directly
  (steering needs speed and a stopped car can't pivot) with the handbrake
  held. (3) The fountain menu fired on a 5 s E hold — now a single fresh
  press activates it; presses that landed before the panel opened are
  drained, so a driver walking up already holding E doesn't fire the
  selected item the instant the menu appears, and the progress-bar DOM/CSS
  is gone. (4) Mosey's SILK RIDE / Blaze's FLIGHT still didn't phase through
  *players* online — the server's player↔player contact loop was the last
  contact authority and shoved phasing cars out of every seat they tried to
  pass; pairs involving a `PHASING_CARS` seat with `ab` up are now skipped
  entirely (no push, no impulse, no bump/hit/spin relay, no tag record).
  (5) Tag landed on proximity, not contact — a 60 px radius + 0.15 s dwell
  meant simply driving past IT tagged you. The role now swaps only when a
  runner physically collides with IT: `resolve_contacts` records the hit and
  `_tick_tag` arbitrates with a 1.5 s per-pair cooldown (a sustained contact
  can't flip-flop the role); phasing cars never make contact so they can't
  tag, and two charging Boulders pass through each other without one.
  (6) Tag carried a 90 s round timer that reset IT back onto itself — the
  timer is gone end to end (server constants + welcome/broadcast payloads,
  client `tagUntil`, HUD countdown); the banner now just reads "IT — NAME".

- **Online collision trio + CHARGE redesign** (reported in play, fixed
  2026-12-09): (1) Mosey's SILK RIDE / Blaze's FLIGHT stopped phasing
  through AI cars online — the client skips traffic collisions while
  multiplayer, so the server's player↔AI push was the only contact
  authority and shoved phasing cars out of every car they tried to phase
  through; `resolve_contacts` now skips player↔AI contact entirely for
  `PHASING_CARS`. (2) Ridge's CANNON detonated ~80 px before contact — the
  5x shell-size overhaul (`53c0ad7`) grew the *hit* radii 5x too; hit
  detection is circle-vs-circle at the shell's own size (20 + 14 px) now,
  the 350 px blast area unchanged. (3) Boulder's CHARGE redesigned by
  decision: it plows through AI traffic and other seats (the struck car is
  spun and damaged, the charger keeps his line and takes no damage), and
  only solid map contact — buildings, parked cars, the fountain, walls —
  ends it, with a 0.2 s crash-damage grace after the burst ends.

- **Blind merges at driveway mouths** (Phase C, landed 2026-12-09): service
  cars exiting the bay / pump merged into loop traffic with no knowledge of
  the merge — a car mid-lane-change clipped the merge, and an exiting car
  waited on nothing. Merge points are now *derived* from the roadgraph layer
  (loop nodes touched by non-through edges: TC_GAS + BC on the current
  course), so any map gets them automatically — no authored fields. Exiting
  cars creep at the mouth while loop traffic is within 130 px, bounded to 4 s
  so the bay queue can never deadlock (the bay takes one car at a time);
  lane changes freeze within 150 px of a merge point / 110 px of a sharp
  corner (the no-pass window), so a merging car always meets a lane-stable
  wall. Fixed along the way: a critical-fuel re-route mid exit-drive left
  `postService` stale, applying the exit crawl cap + merge yield to the new
  errand leg.

- **sim-ai flagged clean lane-change passes as overlap** (found while
  landing Phase B, 2026-12-09): the convoy scenario's "<42 px frame count"
  criterion failed at 0.79% against a 0.5% contract, suggesting the road
  graph port had reintroduced convoy-riding. Trace comparison of old vs
  new code showed the *same* transient passes in both (a fast car stepping
  into the oncoming lane; the lanes sit 52 px apart so mid-change the
  lateral gap legitimately dips under the 42 px floor for a few frames) —
  the frame-count criterion was measuring geometry, not the bug. No AI
  code regression. Replaced with **sustained per-pair contact**: fail only
  when a pair stays inside the floor for > 0.5 s continuous (measured worst
  across patrol/convoy/damaged is ≤ 0.23 s — 2x margin). Block-time
  criterion (fail > 12 s) unchanged.

- **AI traffic convoy-rides** (reported 2026-12-08, online play; fixed
  2026-12-09): the pack no longer overlaps — gap-keeping following and 42 px
  separation put ~66 px between cars — but a fast car behind a slow one used
  to trail it at that gap forever, because the only overtaking tool (the
  obstacle swerve) is dropped when `room < 34` on the narrow 100 px band.
  Fixed with **lane-indexed following** (Phase A): each car holds a lateral
  lane at ±26 px from the band centerline (right of travel = ring-inside is
  home), and a faster car stuck behind a slower one in the same lane steps
  to the other lane — 2.5 s commit timer against flapping, both lanes must
  be clear before returning home, and the lane-keeper steering term is
  never dropped by the `room < 34` swerve check, so overtaking actually
  happens. Follow-slowdown now applies same-lane only; lane blockers are
  lane-centric so a merge-in still flags the lane it is converging on.
  Skipped while on a service errand, mid-adhesion merge, or off the ring.
  Mirrored exactly in `server.py` `update_ai` and `js/cars.js`
  `updateTraffic` (parity rule); `tools/sim-ai.py` now tracks per-pair
  block time — the convoy symptom dies in ≤ 2.4 s instead of riding forever
  (patrol/convoy/damaged scenarios all pass, overlap ≤ 0.3%).

- **Damage "ticks" on the car body** (reported 2026-12-08): as a car took
  damage, white/dark line segments ("ticks") were drawn across the body,
  one more tier per damage step. These were the `drawScratches()` graphics
  in `js/cars.js`. Removed entirely — damage now reads as particles only:
  `damageSmoke` ramps with the damage bar (thin wisp from ~25%, thick
  plume at 100%), for local cars (`js/cars.js`), remote players and AI
  traffic (`js/remote.js`). The HUD damage bar is unchanged.

## Open

- **Marshal-ping triage queue** — the 2026-12-18 evening batch of 8 user-reported
  pings (local 20:41–20:51, room dust-valley, all by Dad). The ring is RAM-only,
  so the evidence below is the surviving copy; triage from the top — five root
  causes are now fixed (ping-20765d, ping-182a7f, ping-e2d598, ping-632caf,
  ping-b6aad4 — write-ups at the top), the layout request is fixed too
  (ping-62e032 — write-up at the top), one feature remains (ping-f61a90), and
  one was dropped (ping-00bd1d — user decision 2026-12-21, ambiguous re-ping,
  no follow-up wanted):
  - **fixed** ping-182a7f — "when another player refuels, I get the words on my
    screen" (fixed 2026-12-21 — full write-up at the top). server.py:2212 built
    the HUD prompt table as `scene.huds = [{"prompt": ""}] * self.max_players` —
    N references to ONE shared dict (Python aliasing), so the sim's per-seat
    prompt writes mirrored onto EVERY seat's row. Fixed with per-seat dicts;
    RED/GREEN verified on a private :8233 (watcher row + HUD stay '' while the
    refueler sees his own prompt). Server-side: lands on the next :8000 restart.
  - **fixed** ping-20765d — "When mosey goes invisible, I still see the
    headlights, make that go away" (fixed 2026-12-20 via the ping-371dfa fix
    at the top: explicit `silk` bit + cone-candidate skip). Silk-ride Mosey is
    hidden with `entity.container.setAlpha(0)` (js/remote.js:510-512), but the
    dusk headlight cones are world-space RT entries outside the car container
    (js/main.js buildDusk :2684-2753) and the cone collector updateDuskSeat
    pushes a cone per playerBoxes() entry without checking the silk state
    (js/main.js:2852-2855) — even though playerBoxes already computes a
    `phasing` bit the cone pass ignores (js/remote.js:974-983). Invisible Mosey
    keeps casting a ~150 px cone. Fix: skip silk ghosts in the cone candidates
    (an explicit `silk` bit on playerBoxes, or skip `b.key === 'car_mosey' &&
    b.phasing`); Blaze's flight/ramp boxes stay lit — only Mosey's silk hides
    the car.
  - **fixed** ping-632caf — "random car lights here" (fixed 2026-12-21 — full
    write-up at the top). Same dusk-cone family as ping-20765d. Two mechanisms:
    (a) unfiltered silk ghosts — fixed with the ping-371dfa silk filter, and
    (b) cone-pool churn — candidates were re-sorted by distance every frame and
    poured into the fixed DUSK_LIGHT_CAP pool, so when the order shifted a slot's
    cone image jumped from one car to the next (the visible pop/teleport). Fixed
    (b) with persistent slot ownership keyed by car id. RED/GREEN verified on a
    private :8233 (two controlled cars swapping distance order: slots jumped
    before, stayed put after); the ghost filter re-checked clean. Client-side:
    live on :8000 after a hard refresh.
  - **fixed** ping-e2d598 — "cannon also goes through objects after it explodes.
    Should die when it explodes" (fixed 2026-12-21 — full write-up at the top).
    The real shell is sim-owned and dies on range/car/AI/wall hit, but each tab's
    cosmetic shell flew its OWN copy of the path and only died on its own
    range/wall clock, so an early detonation left the cosmetic flying past the
    burst. Fixed with proximity reconciliation in applyShots (owner recorded at
    spawn; shells farther than 60 px from their nearest same-owner row are
    destroyed); RED/GREEN verified on a private :8233 (shell outlived its row by
    234 ms before, died with it 4 ms after). Client-side: live on :8000 after a
    hard refresh.
  - **fixed** ping-b6aad4 — "cannon should throw them back more" (tuning
    request, fixed 2026-12-21 — full write-up at the top). The 120 px/s gk
    impulse (~35 px shove) became a single `CANNON_KNOCK = 240` constant across
    tools/sim.py + server.py + js/cars.js, wired into all four knock paths —
    ~70 px shove, 2x. RED/GREEN verified by running the real `apply_blast` from
    HEAD's and the working tree's sim.py side by side. Server-side: lands on the
    next :8000 restart.
  - **fixed** ping-62e032 — "Move car 4,5,6 to the right and handle the road
    under" (layout request, fixed 2026-12-21 — full write-up at the top).
    Cars 4/5/6 (Ridge/Sparkle/Blaze) shifted 60 px right in the js/world.js
    defaults + the regenerated ldtk cars layer; the auto-sized showroom lot
    slab follows the cars, so the moved stalls sit on the paved-looking lot,
    the queue gap widens to 152 px and the driveway is clear of cars. No band
    change — extending the driveway east would merge its mouth with the
    fountain spur's and destroy the unbroken bottom rim gate G4 snaps to.
    Parity 17/17 + roadlines golden OK; RED/GREEN geometry check guards the
    shift.
  - **fixed** ping-f61a90 — "Allow setting the number of laps at the fountain"
    (feature request, shipped 2026-12-21 as PLAN.md §59, commit ceb00e4). The
    sixth fountain item rides the car6 key (a dead slot at the plaza in both
    authorities), cycling the room's race total through LAPS_CHOICES (1,3,5)
    with the label showing the live value. Server-owned per course in
    laps.json beside records.json (atomic temp+rename; corrupt/out-of-range ->
    default 3), refused mid-race with FINISH THE RACE FIRST, non-closing item
    so rapid presses cycle fast. Wire: welcome + race-stage mode msg +
    {t:'laps'} broadcast; the client caches scene.raceLaps and js/hud.js reads
    it instead of the hard-coded '/3'. Solo-legal from day one (§57's
    relaxation); offline keeps NEED 2+ DRIVERS. Guarded by
    tests/laps-probe.spec.js + the six-item fountain probe contract.
  - **dropped** ping-00bd1d — "trying to hit something now" (user decision
    2026-12-21: ambiguous re-pings are dropped, no follow-up wanted — evidence
    preserved below in case it resurfaces). Evidence: Dad's car (seat 0) parked at
    ~(1399,1667) with ZERO seat-0 inputs across the whole evidence window while
    seat 1 raced past at 189–315 px/s; he pointed at (1144,1741), the bottom
    road west of the garage; a crash cluster near the garage row just before
    (impacts 81–168 at (1208–1367, 1526–1552), t 295073–295088). The display
    cars ARE solid server-side (parked OBB colliders, server.py:833-842) and the
    mechanic shop too (buildings), so ramming them registers crashes — candidate
    readings: (a) he wants the showroom cars knockable/destructible rather than
    solid, (b) he's trying to hit the other player's car, (c) seat-0 input not
    registering — cross-ref the first-press-wins seat-order bug above
    (ping-97c22e — superseded by §55, entry closed 2026-12-22). The watch
    ring shows no AI cars near him, so it's not traffic.

- **Driving view judders; worse since the §50 server-authoritative rewrite**
  (reported in play 2026-12-17): the user sees a jittery screen while driving
  — some jitter existed before the upgrade, but it is worse now. Candidate
  layers (post-§50 the server owns the sim at `TICK_HZ = 60` and broadcasts a
  snapshot per tick; the client renders interpolated positions, `js/remote.js`
  `k = 1 - exp(-dt*18)`): **(a)** the server tick loop overrunning 16.7 ms
  (sim.step + AI + contacts + broadcast on a busy machine) so snapshots arrive
  slower than 60 Hz, **(b)** network/websocket delivery gaps, **(c)** the
  browser tab failing to hold 60 fps (CPU/GPU saturation, software-GL
  fallback, GC stalls) so the interpolation `dt` fluctuates. A smoke test on
  a loaded machine showed the server ticking at only ~45 Hz (uniform ~22 ms
  snapshot gaps) while frames held 58 fps — evidence (a) is real under CPU
  contention. Triage tooling added: a `?jitter=1`-gated overlay (`js/jitter.js`,
  started for seat 0 by `enableSeat`) reports fps + frame-time p95/max,
  snapshot-arrival rate + gap p95/max, long-task count, renderer type, and a
  verdict line separating the three layers (frames judder → browser CPU;
  snapshots judder → server tick or network). Next step: the user drives with
  the overlay on, and the server-side cadence is confirmed with the MCP tick
  ring (`get_recent_events kind='ticks'`). Cause not yet identified.

- **Marshal-ping triage queue** — the 2026-12-17 batch of 12 user-reported
  pings. The ring is RAM-only (bounded per room) and the :8000 restart
  wiped the live records, so this list is the surviving copy; triage from
  the top (the batch is fully triaged and now closed — the one id-lost ping
  was dropped 2026-12-22 by user decision, no re-ping wanted):
  - **fixed** ping-f3b6bb — fountain menu missing (three parts: online seats
    never got the strip rendered, the server's fountain dispatch branched on
    the pre-flip action vocabulary, and `sim_scene.modeInfo` was never synced
    so the sim's gating always saw no mode — details in the AGENT_NOTES
    claim row)
  - **fixed** ping-952773 — slow acceleration (not physics at all: Windows
    quantizes asyncio timer waits to the ~15.6 ms system tick, so the tick
    loop's `sleep(TICK_DT - elapsed)` really slept 15.5 or 31 ms and the sim
    ran at 0.54–0.73× real time — measured 0→300 px/s took ~2.2 s instead of
    1.33 s. Fixed by raising the process timer resolution to 1 ms via
    `winmm.timeBeginPeriod(1)` in `main()`; tick ring now median 17.0 ms,
    sim at 0.96× real time, details in the AGENT_NOTES claim row)
  - **fixed** ping-2856a6 — cannon shoots through things (the §50 port of
    update_projectiles in tools/sim.py dropped the shell-vs-AI hit test the
    client has: shells flew through patrollers and only burst at their 240 px
    range or a wall, leaving the blast ring short of the car that "ate" it.
    The room now hangs its live ai list off the sim scene (scene.aiCars),
    the port hit-tests shells against it with the same 14 + SHELL_R hitbox
    as js/cars.js — damage stays with the existing blast relay — and a new
    cannon-probe test covers shell-vs-AI end to end, details in the
    AGENT_NOTES claim row)
  - **fixed** ping-e03d00 — jump not showing that I'm jumping/flying (two
    parts: `applyLocalPlayer` never wrote `lr.fly` from the row's fly bit, so
    the local seat's flight arc in `localVisuals` — tint, sprite scale-up,
    shadow detach — was dead code online and the JUMP! popup + whoosh the
    fly 0->1 edge owns never fired; and the ramp probe itself was pre-§50,
    seeding client physics the authoritative server ignores. Fixed the
    mirror + edge presentation, and rewrote the probe entirely on the
    marshal admin teleport channel with the presentation assertions the
    note asked for — details in the AGENT_NOTES claim row)
  - **fixed** ping-35e008 — cars drift left/right when steering (fixed in
    b2712ec together with ping-f9201e — one root cause: the steer-hold charge
    gate was a float equality written for binary ±1 steering, so analog axes
    never charged and the car understeered wide in both directions; fixed
    with a same-direction comparison. This row was filed late — the fix
    commit only touched the queue pointer — details in the AGENT_NOTES
    claim row)
  - **fixed** ping-f9201e — steering too slow (fixed in b2712ec together with
    ping-35e008 — same steer-hold charge defect: analog axes never charged,
    so a jittered 90° sweep ran ~50% longer than keyboard; post-fix measured
    1860 → 1520 ms ≈ constant 1505 ms. New :8263 steer-charge probe with a
    negative control, details in the AGENT_NOTES claim row)
  - **fixed** ping-c3f28a — Blaze wings missing when flying (the "missing"
    half was the ping-e03d00 defect window: applyLocalPlayer never wrote
    lr.fly, so the local seat's whole flight presentation — wings included —
    was dead code online, restored by 89746db; a two-tab proof on a private
    :8264 server shows the ability path working end to end, 244/244 flight
    frames with wings up on both seats. Triage then found the remaining
    defect: the remote proxy's Blaze gate checked the car key only, never
    the ab bit, so a Blaze RAMP launch (fly=1, ab=0) grew the proxy wings
    every other seat hides — "a ramp launch is a jump, not a flight
    ability" — and ran the 1.5 s ramp arc at the 3 s ability duration; the
    gate now mirrors the local seat's (car_blaze && ab). New :8265 wings
    probe pins both halves, negative control verified pre-fix: 95/95 ramp
    frames wore proxy wings. Details in the AGENT_NOTES claim row)
  - **fixed** ping-77c705 — phantom jump away from the spring pad (the pad's
    trigger footprint is wider than the visible pad: the OBB + 10 px grace
    stretched ~50 px past the right band's west edge onto the asphalt, where
    the §34 turnout's stub + pad body are tucked under the band — a car
    racing the right straight clipped the invisible pad and launched away
    from it. Fixed with the hidden-geometry rule: hidden road can't affect
    the road above it. world.js derives per-ramp half-space clips at the band
    edge facing the pad centre plus the grace (`deriveRampClips` →
    `RAMPS_CLIPS`; live pad clips at x > 2910), tools/sim.py mirrors them
    field-for-field (`ramp_clips`) and the trigger skips a ramp wherever a
    clip silences it — inside-line drivers (x ≤ 2910) still catch and fly the
    corner, the centre line no longer launches. The parity gate now diffs
    both derivations (16 checks), and ramp-jump-probe phase 0 pins the
    silence with three negative seeds driving through the whole phantom
    stretch before any launch. Details in the AGENT_NOTES claim row)
  - **fixed** ping-fc8c66 — white line over the ramp turnout mouth (the
    user-reported marshal ping): the ring's continuous white inner rim line
    at x=2900 (the right band's inner edge) ran across the §34 turnout's
    mouth where the strip emerges from under the band — §34's own docs
    called that continuity intended, and that WAS the bug. Fixed with rim
    cuts: RoadLines.compute takes opts.ramps (the visible strip's oriented
    boxes, world.js rampStripBoxes), a generic OBB↔axis-line slab
    intersection merges the covered span into the existing
    mouths/subtractSpans flow and cuts ALL FOUR rim sides — omitting ramps
    leaves the output byte-identical. The gate snap threads the boxes too
    (no gate sits near the mouth — no line moves); the parity gate now diffs
    the rim elements themselves in order (17 checks), golden category 8
    derives the mouth spans independently of the slab test, and
    ramp-rim-probe (:8272) pins the PAINTED rim: two right-side segs
    splitting at [1229.3, 1370.7], the same compute without the boxes
    unbroken, GATE_LINES unchanged. Details in the AGENT_NOTES claim row)
  - **fixed** ping-1bf5d9 + ping-c91cc1 — Motel/Diner signs off their
    buildings (one root cause, user-reported marshal pings): §42 placed the
    roofline sign sheets with their BOTTOM edge on the roofline (origin
    (0.5, 1), `sy = b.y - b.h / 2`), but the 160×72 bake keeps the tube +
    halo in the upper part of the sheet — measured off the live texture,
    visible-alpha rows 7..60, bright core 21..48 — so the 12 px empty band
    under the halo put the whole light ~6 world px clear of the roof at
    1/TEX_SCALE: both signs read as floating above their buildings. Fixed
    with `SIGN_SINK` = 8 world px (main.js): the halo's faint edge lands
    2 px onto the roof band, the tube core ~4 px above the roofline —
    mounted, not floating; chosen by a live visual sweep (sink 0 = the
    reported float, 8 = mounted, 14 = sunk into the roof). The GAS facade
    sign (repositioned onto the wall in b942114, "a real facade sign, not
    one floating over the pump") is exempt — same complaint lineage.
    fx-noir-probe gains a mount test: per sign the sheet sits at roofline +
    sink (roofline signs) or `b.y - 6` (facade), centred on the building's
    x, and the halo's bottom row measured off the baked pixels lands within
    3 px of the roofline — verified red at sink 0, green at 8. Details in
    the AGENT_NOTES claim row)
  - **dropped** (id lost in the restart wipe) — one earlier ping from the
    same batch; user decision 2026-12-22: no re-ping wanted, entry closed
    without triage (the ring record was already gone in the wipe, so there
    was nothing live to delete)
  - **fixed** ping-34cafd — AI stuck / cars hitting each other (the
    fuel-out pileup entry above, now in Fixed): the busy-hold queue had
    no spacing rule, the release fired 128 px short of the mouth, and the
    exit yield counted the parked queue — rebuilt as a real stand-off
    queue (ranked slots along the approach, lateral stagger, rank-gated
    release, exit-clear gate past the mouth). The road-contact half was
    lane compression at sharp nodes (~43 px vs the 42 px floor): a
    role-based follow-drag fix plus a 270 px corner approach hold keep
    passing cars out of the compression zone. fuelout sim: contact 16.1 →
    0.42 s, starvation 32.9 → 29.0 s, exit 0. Details in the AGENT_NOTES
    claim row)
  - **fixed** ping-1deb73 — invisible gate posts (8d6db1b)
