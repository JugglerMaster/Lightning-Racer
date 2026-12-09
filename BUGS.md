# Bugs

Running list of known bugs and fix notes. Add new items at the top.

## Fixed

- **All AI cars in a clump** (reported 2026-12-08, online play): the traffic
  pack formed a conga train and rode the loop stacked for the rest of the
  session. Two causes, both fixed on the server (`server.py update_ai`) and
  mirrored in the offline brain (`js/cars.js updateTraffic`):
  1. *No gap-keeping.* The follower's slowdown floor was `0.45 + dist/120`,
     so a fast car (Comet 175) sat 30 px off a slow one (Boulder 115) at
     74% throttle — noses inside tails, and only AI↔AI separation (28 px)
     kept them from merging. Now the follower matches the leader's pace at
     a bumper-clearing gap (`slow = clamp((dist-24)/64, 0.35, 1)`,
     equilibrium ~66 px) and separation is 42 px — cars are 22x36 px, the
     old radii interleaved bumpers.
  2. Verified headless with `tools/sim-ai.py` (steps the real `update_ai`):
     before — stacked from t≈40 s, minpair pinned at ~34 px; after —
     0/18001 overlap frames on patrol, 8 transient in an all-damaged run,
     spawn clumps self-resolve in 0.2 s.
- **Damage "ticks" on the car body** (reported 2026-12-08): as a car took
  damage, white/dark line segments ("ticks") were drawn across the body,
  one more tier per damage step. These were the `drawScratches()` graphics
  in `js/cars.js`. Removed entirely — damage now reads as particles only:
  `damageSmoke` ramps with the damage bar (thin wisp from ~25%, thick
  plume at 100%), for local cars (`js/cars.js`), remote players and AI
  traffic (`js/remote.js`). The HUD damage bar is unchanged.

## Open

(none)
