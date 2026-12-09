# Bugs

Running list of known bugs and fix notes. Add new items at the top.

## Fixed

- **Damage "ticks" on the car body** (reported 2026-12-08): as a car took
  damage, white/dark line segments ("ticks") were drawn across the body,
  one more tier per damage step. These were the `drawScratches()` graphics
  in `js/cars.js`. Removed entirely — damage now reads as particles only:
  `damageSmoke` ramps with the damage bar (thin wisp from ~25%, thick
  plume at 100%), for local cars (`js/cars.js`), remote players and AI
  traffic (`js/remote.js`). The HUD damage bar is unchanged.

## Open

- **AI traffic still convoy-rides** (reported 2026-12-08, online play;
  partially fixed in `24ac6ca`, kept open deliberately): the pack no longer
  overlaps — gap-keeping following (`slow = clamp((dist-24)/64, 0.35, 1)`)
  and 42 px separation put ~66 px between cars — but a fast car behind a
  slow one now just trails it at that gap forever. Remaining work: lateral
  lane offsets so traffic can spread across the 100 px band and pass (the
  lane-aware swerve is currently dropped when `room < 34`, so there is no
  overtaking on the ring). Check with `tools/sim-ai.py` after any change to
  `update_ai` / `updateTraffic` — they must stay in parity.
