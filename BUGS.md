# Bugs

Running list of known bugs and fix notes. Add new items at the top.

## Fixed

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

(none)
