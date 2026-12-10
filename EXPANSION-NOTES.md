# §0.2 Map expansion — build notes

> **Direction change (2026-12-10):** the expansion ships as a **new map**
> (a second course in the §15 registry), not an in-place doubling of Dust
> Valley. Everything below is the old in-place plan, kept only as reference
> for one candidate layout of the new map — the coordinate scheme, world size
> and "nothing moves" constraints do **not** carry over.

Working notes for the live edit. The plan's open question ("design questions
about look/layout still open") is answered below with concrete decisions.

## Decisions

- **Keep the existing town as-is** and append a new region to the east + south
  so `WORLD` grows 3200×2400 → **6400×4800** and all current coordinates keep
  their meaning (town center stays at ~1600,1200 of the new map; nothing moves).
- Two new dirt **access roads** from the existing loop:
  - East spur: loop right edge (3000,1100) → new fuel farm.
  - South spur: loop bottom edge (1600,1850) → new junkyard/depot.
- New landmarks (all interact-capable or scenery):
  - **Fuel farm** (east): second gas station — fuel is the scarcest resource,
    so a second pump across the map matters once the world doubles.
  - **Junkyard** (south): salvage piles = scenery hazards; a second mechanic
    would duplicate the bay, so junkyard is scenery-only for now.
  - **Burger Dog** already exists (top road, x≈2200); expansion keeps it.
- AI: one extra traffic car (a4) on the extended loop; the extended AI loop
  waypoints run around the new landmarks so autopilot still circles the map.
- Server: `WORLD_W/H` 3200/2400 → 6400/4800; the server only clamps, so no
  other server logic changes.

## Coordinate plan (new 6400×4800)

Existing loop stays at its current coordinates (top y 350-450, bottom
y 1750-1850, left x 300-400, right x 2900-3000).

- Loop extension (east): right column moves from x 2900 → 6000.
  - `ROAD.right`: { x: 6000, y: 350, w: 100, h: 3000 } (was h 1400).
  - Top/bottom rows widen: w 2700 → 5800 (x 300..6100).
- New spur roads:
  - East: { x: 3000, y: 1050, w: 3000, h: 70 }? No — spur should leave the
    loop at the right column, so it runs from (3000,1065) east to the fuel
    farm apron at x≈4300: { x: 3000, y: 1065, w: 1450, h: 70 } + apron.
  - South: from loop bottom (y 1850) down to the junkyard at y≈3100:
    { x: 1565, y: 1850, w: 70, h: 1200 } + apron.
- Fuel farm: apron { x: 4300, y: 960, w: 220, h: 240 }; pump at (4390,1080).
  Second `INTERACT.gas2`? Simpler: reuse INTERACT.gas semantics by making
  `gas` an array of pads. Decide at implementation time — leaning toward
  `INTERACT.gas` staying the town pump and adding `INTERACT.fuelFarm`.
- Junkyard: apron { x: 1450, y: 2980, w: 340, h: 260 }; scenery = 4-5 rock
  variants (reuse 'rock' sprite) + junk sprite if one exists.

## Implementation checklist

- [ ] `js/world.js`: WORLD 6400×4800; ROAD loop widen; spurs; new
      landmarks/scenery; minimap `mapPoint` scaling (check hud.js uses
      WORLD.width/height dynamically — confirm).
- [ ] `js/main.js`: any hard-coded 3200/2400 (spawn points, camera bounds).
- [ ] `server.py`: WORLD_W/H.
- [ ] `js/cars.js` AI spawn/waypoints; add a4 traffic car.
- [ ] `js/hud.js` minimap rect math + fuel/marker placement (uses INTERACT).
- [ ] `js/autopilot.js`: waypoint route should include the new loop.
- [ ] Verify: drive the full loop incl. spurs, refuel at new pump, minimap
      shows the doubled world, remote players clamp correctly.