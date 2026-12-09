// js/world.js
// World geometry: ~3200x2400, canyon walls, dirt road loop, desert town.
// Terrain affects handling: dirt road = grip and speed; open sand = slow/slidey.

const WORLD = {
  width: 3200,
  height: 2400,
  wall: 150,
};

// Dirt road ring (rectangular loop around town).
// Top/bottom extend across the full width of the side bands so the four
// corners overlap and the loop is continuous to drive and to render.
const ROAD = {
  top:    { x: 300, y: 350,  w: 2700, h: 100 },
  bottom: { x: 300, y: 1750, w: 2700, h: 100 },
  left:   { x: 300, y: 350,  w: 100,  h: 1400 },
  right:  { x: 2900, y: 350, w: 100,  h: 1400 },
};

// Dirt drives that link the loop to the gas pump, mechanic bay and Burger Dog
const DRIVEWAYS = [
  { x: 1250, y: 450,  w: 100, h: 350 }, // top road -> gas pump (100 wide,
                                        // matching the apron below — a narrow
                                        // driveway left a sand notch at its
                                        // east edge that U-turning cars caught)
  { x: 1250, y: 780,  w: 100, h: 90, pad: true }, // gas pump apron
  { x: 1250, y: 1560, w: 100, h: 200 }, // mechanic bay -> bottom road
  { x: 2165, y: 450,  w: 70,  h: 430 }, // top road -> Burger Dog counter
];

// Fountain plaza (§6.1): spurs from the top and bottom roads plus a square
// band around the fountain. Joined into roadBands() so terrain, minimap and
// pathing pick them up for free. main.js draws the plaza band as a circle.
const FOUNTAIN_ROAD = [
  { x: 1550, y: 450,  w: 100, h: 640 }, // top road -> plaza
  { x: 1550, y: 1310, w: 100, h: 440 }, // bottom road -> plaza
  { x: 1490, y: 1090, w: 220, h: 220 }, // plaza band around the fountain
];

const FOUNTAIN = { x: 1600, y: 1200, r: 45 };

function roadBands() {
  return [ROAD.top, ROAD.bottom, ROAD.left, ROAD.right]
    .concat(DRIVEWAYS, FOUNTAIN_ROAD);
}

// Race course gates (§6.4): the existing dirt loop, clockwise, 6 gates.
const RACE_GATES = [
  { x: 1400, y: 400 },  // G0 finish / start
  { x: 2950, y: 400 },
  { x: 2950, y: 1800 },
  { x: 1600, y: 1800 },
  { x: 350,  y: 1800 },
  { x: 350,  y: 400 },
];

// Course markings (§6.4): each gate is drawn as a straight marking across the
// road instead of a ring. Mid-leg gates (G0 finish, G3 checkpoint) run
// perpendicular to travel across the full road band; corner gates (G1, G2,
// G4, G5) are diagonal bands cutting across the 100x100 corner overlap,
// outer corner to inner corner, so every leg is crossed exactly once.
const GATE_LINES = [
  { x1: 1400, y1: 350,  x2: 1400, y2: 450  }, // G0 finish: across the top road
  { x1: 3000, y1: 350,  x2: 2900, y2: 450  }, // G1: top-right corner diagonal
  { x1: 3000, y1: 1850, x2: 2900, y2: 1750 }, // G2: bottom-right corner diagonal
  { x1: 1600, y1: 1750, x2: 1600, y2: 1850 }, // G3: across the bottom road
  { x1: 300,  y1: 1850, x2: 400,  y2: 1750 }, // G4: bottom-left corner diagonal
  { x1: 300,  y1: 350,  x2: 400,  y2: 450  }, // G5: top-left corner diagonal
];

// Finish band: ~one car thick (the sprite is 22x36) spanning the road width,
// centred on the G0 line — a checkered strip of alternating dark/pale cells
const FINISH_BAND = { x: 1384, y: 350, w: 32, h: 100, cellW: 16, cellH: 20 };

// 0,0 is centred on each building's texture.
const BUILDINGS = [
  { key: 'gas_station',   x: 1300, y: 880,  w: 96, h: 64, label: 'GAS STATION',   refuel: true },
  { key: 'mechanic_shop', x: 1300, y: 1500, w: 96, h: 64, label: 'MECHANIC SHOP', repair: true },
  { key: 'diner',         x: 900,  y: 1200, w: 80, h: 48, label: 'DINER' },
  { key: 'motel',         x: 2000, y: 1200, w: 80, h: 48, label: 'MOTEL' },
  { key: 'water_tower',   x: 1800, y: 900,  w: 48, h: 48, label: 'WATER TOWER' },
  { key: 'shop',          x: 1000, y: 1000, w: 64, h: 48, label: 'SHOPS' },
  { key: 'shop',          x: 1700, y: 1000, w: 64, h: 48, label: 'SHOPS' },
  { key: 'burger_dog',    x: 2200, y: 880,  w: 80, h: 48, label: 'BURGER DOG', food: true },
];

// Interaction points (pump / service bay)
const INTERACT = {
  gas:      { x: 1300, y: 806,  r: 64, label: 'GAS STATION' },
  mechanic: { x: 1300, y: 1592, r: 68, label: 'MECHANIC SHOP' },
  burger:   { x: 2200, y: 812,  r: 64, label: 'BURGER DOG' },
  fountain: { x: 1600, y: 1200, r: 130, label: 'FOUNTAIN PLAZA' },
};

const PARKED_CARS = [
  // showroom row outside the garage: all four drivable models on display
  { x: 1148, y: 1600, rotation: 0, key: 'car_comet' },
  { x: 1216, y: 1600, rotation: 0, key: 'car_boulder' },
  { x: 1384, y: 1600, rotation: 0, key: 'car_mosey' },
  { x: 1452, y: 1600, rotation: 0, key: 'car_ridge' },
  { x: 1180, y: 850,  rotation: 0,    key: 'parked_car' },
  { x: 1420, y: 850,  rotation: 0,    key: 'parked_car' },
  { x: 960,  y: 1250, rotation: 1.57, key: 'parked_car' },
  { x: 2010, y: 1250, rotation: 1.57, key: 'parked_car' },
];

const DESERT_PROPS = [
  { key: 'cactus', x: 400,  y: 300 },
  { key: 'rock',   x: 500,  y: 300 },
  { key: 'cactus', x: 2700, y: 300 },
  { key: 'rock',   x: 2800, y: 300 },
  { key: 'cactus', x: 400,  y: 2100 },
  { key: 'rock',   x: 500,  y: 2100 },
  { key: 'cactus', x: 2700, y: 2100 },
  { key: 'rock',   x: 2800, y: 2100 },
  { key: 'cactus', x: 1450, y: 600 },  // was 1600 — moved off the fountain spur
  { key: 'rock',   x: 2000, y: 600 },
  { key: 'cactus', x: 1200, y: 1700 },
  { key: 'rock',   x: 2200, y: 1700 },
  { key: 'cactus', x: 700,  y: 900 },
  { key: 'rock',   x: 2400, y: 1450 },
  { key: 'cactus', x: 1500, y: 1950 },
  { key: 'rock',   x: 2300, y: 800 },
  { key: 'cactus', x: 700,  y: 1450 },
  { key: 'rock',   x: 850,  y: 700 },
  { key: 'cactus', x: 2450, y: 950 },
  { key: 'rock',   x: 1500, y: 1050 },
  { key: 'cactus', x: 2100, y: 1600 },
  { key: 'rock',   x: 620,  y: 1900 },
  { key: 'cactus', x: 2600, y: 1450 },
  { key: 'rock',   x: 1050, y: 1650 },
];

// AI traffic loop (road centres)
const AI_WAYPOINTS = [
  { x: 350,  y: 400 },
  { x: 2950, y: 400 },
  { x: 2950, y: 1800 },
  { x: 350,  y: 1800 },
];

const AI_SPAWN = [
  { x: 900,  y: 400,  heading: Math.PI / 2,  key: 'ai_comet',   name: 'Comet',   cruise: 175, wp: 1 },
  { x: 2950, y: 700,  heading: Math.PI,      key: 'ai_boulder', name: 'Boulder', cruise: 115, wp: 2 },
  { x: 2500, y: 1800, heading: -Math.PI / 2, key: 'ai_mosey',   name: 'Mosey',   cruise: 140, wp: 3 },
  { x: 350,  y: 1200, heading: 0,            key: 'ai_ridge',   name: 'Ridge',   cruise: 150, wp: 0 },
];

// Terrain sampling: 'wall' | 'road' | 'sand'
function terrainAt(x, y) {
  const w = WORLD.wall;
  if (x < w || y < w || x > WORLD.width - w || y > WORLD.height - w) return 'wall';
  for (const band of roadBands()) {
    if (x >= band.x && x <= band.x + band.w && y >= band.y && y <= band.y + band.h) {
      return 'road';
    }
  }
  return 'sand';
}

function world() {
  return {
    WORLD, ROAD, DRIVEWAYS, FOUNTAIN_ROAD, FOUNTAIN, BUILDINGS, INTERACT,
    RACE_GATES, GATE_LINES, FINISH_BAND, PARKED_CARS, DESERT_PROPS, AI_WAYPOINTS, AI_SPAWN,
    terrainAt, roadBands,
  };
}
