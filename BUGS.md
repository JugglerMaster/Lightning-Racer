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

(none)
