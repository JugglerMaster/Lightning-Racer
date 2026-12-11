// js/world.js
// World geometry: ~3200x2400, canyon walls, asphalt road loop, desert town.
// Terrain affects handling: paved road = grip and speed; open sand = slow/slidey.

const WORLD = {
  width: 3200,
  height: 2400,
  wall: 150,
};

// Asphalt road ring (rectangular loop around town — the race line).
// Top/bottom extend across the full width of the side bands so the four
// corners overlap and the loop is continuous to drive and to render.
// Every band carries a `surface` name — what it is painted as; the renderer
// and the minimap look it up in ROAD_SURFACES, so a course file can paint
// any band any surface without touching code.
const ROAD = {
  top:    { x: 300, y: 350,  w: 2700, h: 100, surface: 'asphalt' },
  bottom: { x: 300, y: 1750, w: 2700, h: 100, surface: 'asphalt' },
  left:   { x: 300, y: 350,  w: 100,  h: 1400, surface: 'asphalt' },
  right:  { x: 2900, y: 350, w: 100,  h: 1400, surface: 'asphalt' },
};

// Surface registry: what each road-surface name renders as — texture key,
// the graphics fills matching its base/grain (spandrels, plaza, pads), the
// paint-line colours the guide lines use (line = edge lines, dash = optional
// centre dashes) and the minimap colour. A future map gets a new surface by
// adding a row here plus its texture in js/textures.js; course files then
// paint any band with any of these names. Unknown names are normalised to
// pavement by the ldtk parser, so consumers can index this table directly.
const ROAD_SURFACES = {
  asphalt:  { tex: 'road',       base: 0x57575c, grain: 0x4c4c51, minimap: 0x55555a,
              line: 0xe9e7de, dash: 0xe9e7de },
  pavement: { tex: 'road_light', base: 0xa5a29a, grain: 0x98958d, minimap: 0x9a978f,
              line: 0xdcd9cf },
};

// Light-pavement drives that link the loop to the gas pump, mechanic bay and
// Burger Dog
let DRIVEWAYS = [
  { x: 1250, y: 450,  w: 100, h: 350, surface: 'pavement' }, // top road -> gas pump (100 wide,
                                        // matching the apron below — a narrow
                                        // driveway left a sand notch at its
                                        // east edge that U-turning cars caught)
  { x: 1250, y: 780,  w: 100, h: 90, pad: true, surface: 'pavement' }, // gas pump apron
  { x: 1250, y: 1560, w: 100, h: 200, surface: 'pavement' }, // mechanic bay -> bottom road
  { x: 2165, y: 450,  w: 70,  h: 430, surface: 'pavement' }, // top road -> Burger Dog counter
];

// Fountain plaza (§6.1): spurs from the top and bottom roads plus a square
// band around the fountain. Joined into roadBands() so terrain, minimap and
// pathing pick them up for free. main.js draws the plaza band as a circle.
let FOUNTAIN_ROAD = [
  { x: 1550, y: 450,  w: 100, h: 640, surface: 'pavement' }, // top road -> plaza
  { x: 1550, y: 1310, w: 100, h: 440, surface: 'pavement' }, // bottom road -> plaza
  { x: 1490, y: 1090, w: 220, h: 220, surface: 'pavement' }, // plaza band around the fountain
];

const FOUNTAIN = { x: 1600, y: 1200, r: 45 };

function roadBands() {
  return [ROAD.top, ROAD.bottom, ROAD.left, ROAD.right]
    .concat(DRIVEWAYS, FOUNTAIN_ROAD);
}

// Race course gates (§6.4): the existing dirt loop, clockwise, 6 gates.
let RACE_GATES = [
  { x: 1400, y: 400, kind: 'finish' },  // G0 finish / start
  { x: 2950, y: 400, kind: 'checkpoint' },
  { x: 2950, y: 1800, kind: 'checkpoint' },
  { x: 1600, y: 1800, kind: 'checkpoint' },
  { x: 350,  y: 1800, kind: 'checkpoint' },
  { x: 350,  y: 400, kind: 'checkpoint' },
];

// Course markings (§6.4): each gate is drawn as a straight marking across the
// road instead of a ring. Mid-leg gates (G0 finish, G3 checkpoint) run
// perpendicular to travel across the full road band; corner gates (G1, G2,
// G4, G5) are diagonal bands cutting across the 100x100 corner overlap,
// outer corner to inner corner, so every leg is crossed exactly once.
let GATE_LINES = [
  { x1: 1400, y1: 350,  x2: 1400, y2: 450  }, // G0 finish: across the top road
  { x1: 3000, y1: 350,  x2: 2900, y2: 450  }, // G1: top-right corner diagonal
  { x1: 3000, y1: 1850, x2: 2900, y2: 1750 }, // G2: bottom-right corner diagonal
  { x1: 1600, y1: 1750, x2: 1600, y2: 1850 }, // G3: across the bottom road
  { x1: 300,  y1: 1850, x2: 400,  y2: 1750 }, // G4: bottom-left corner diagonal
  { x1: 300,  y1: 350,  x2: 400,  y2: 450  }, // G5: top-left corner diagonal
];

// Finish band: ~one car thick (the sprite is 22x36) spanning the road width,
// centred on the G0 line — a checkered strip of alternating dark/pale cells
let FINISH_BAND = { x: 1384, y: 350, w: 32, h: 100, cellW: 16, cellH: 20 };

// 0,0 is centred on each building's texture.
let BUILDINGS = [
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
let INTERACT = {
  gas:      { x: 1300, y: 806,  r: 64, label: 'GAS STATION' },
  mechanic: { x: 1300, y: 1592, r: 68, label: 'MECHANIC SHOP' },
  burger:   { x: 2200, y: 812,  r: 64, label: 'BURGER DOG' },
  fountain: { x: 1600, y: 1200, r: 130, label: 'FOUNTAIN PLAZA' },
};

let PARKED_CARS = [
  // showroom outside the garage: all six drivable models on display in two
  // clusters that flank the garage driveway — the repair queue spot
  // (1300, 1610) between Mosey and Ridge must stay clear: AI cars queue
  // there for service and exit onto the bottom road, and a solid row across
  // it walls the driveway off. Mosey (1223) and Ridge (1345) hold the queue
  // gap and must not move; the outer ones sit 60 px apart so the floor
  // labels below each car (name on the ground, swap number above) never
  // collide — the widest, SPARKLE, is ~56 px at the 8 px HUD face.
  // Mirrored by the cars layer in assets/courses/dust-valley.ldtk.
  { x: 1083, y: 1584, rotation: 0, key: 'car_comet' },
  { x: 1143, y: 1584, rotation: 0, key: 'car_boulder' },
  { x: 1223, y: 1584, rotation: 0, key: 'car_mosey' },
  { x: 1345, y: 1584, rotation: 0, key: 'car_ridge' },
  { x: 1405, y: 1584, rotation: 0, key: 'car_sparkle' },
  { x: 1465, y: 1584, rotation: 0, key: 'car_blaze' },
  { x: 1180, y: 850,  rotation: 0,    key: 'parked_car' },
  { x: 1420, y: 850,  rotation: 0,    key: 'parked_car' },
  { x: 960,  y: 1250, rotation: 1.57, key: 'parked_car' },
  { x: 2010, y: 1250, rotation: 1.57, key: 'parked_car' },
];

let DESERT_PROPS = [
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

// AI routing backbone (Phase B of the AI-brain work). The patrol loop and
// every errand route are DERIVED from this road graph — a directed network
// of RoadNodes on road centrelines and RoadEdges (through = the patrol loop
// through traffic drives; non-through = waypoint-only roads like driveways
// that the loop never shortcuts through). No ring or corner-count assumed:
// any topology works, and the course file's roadgraph layer overrides
// this default. js/roadgraph.js holds the shared derivation; server.py
// mirrors it exactly (parity rule).
const ROAD_GRAPH_DEFAULT = {
  nodes: [
    // loop junctions (road centrelines), clockwise on screen
    { name: 'TL', x: 350, y: 400, kind: 'junction' },
    { name: 'TC_GAS', x: 1300, y: 400, kind: 'junction' },
    { name: 'TC_BURGER', x: 2200, y: 400, kind: 'junction' },
    { name: 'TR', x: 2950, y: 400, kind: 'junction' },
    { name: 'MR', x: 2950, y: 1100, kind: 'junction' },
    { name: 'BR', x: 2950, y: 1800, kind: 'junction' },
    { name: 'BC', x: 1300, y: 1800, kind: 'junction' },
    { name: 'BL', x: 350, y: 1800, kind: 'junction' },
    { name: 'ML', x: 350, y: 1100, kind: 'junction' },
    // errand stops: dead ends off the loop (service node = stop point)
    { name: 'GAS', x: 1300, y: 788, kind: 'service', goal: 'refuel' },
    { name: 'MECH', x: 1300, y: 1610, kind: 'service', goal: 'repair' },
  ],
  edges: [
    // the through loop (traffic flows clockwise on screen)
    { from: 'TL', to: 'TC_GAS', through: true },
    { from: 'TC_GAS', to: 'TC_BURGER', through: true },
    { from: 'TC_BURGER', to: 'TR', through: true },
    { from: 'TR', to: 'MR', through: true },
    { from: 'MR', to: 'BR', through: true },
    { from: 'BR', to: 'BC', through: true },
    { from: 'BC', to: 'BL', through: true },
    { from: 'BL', to: 'ML', through: true },
    { from: 'ML', to: 'TL', through: true },
    // waypoint-only roads: driveways / errand spurs
    { from: 'TC_GAS', to: 'GAS', through: false },
    { from: 'BC', to: 'MECH', through: false },
  ],
};

// The compiled active graph (RoadGraph.compile output): .nodes is the
// ordered patrol loop, .route/.exitRoute/.aheadIdx/.nearestIdx do the
// routing. applyCourse() swaps in the file's graph; the default stands
// until then. (Not named ROAD — that's the road-band rect object above.)
let AI_GRAPH = RoadGraph.compile(ROAD_GRAPH_DEFAULT);
let AI_WAYPOINTS = AI_GRAPH.nodes.map((n) => ({ x: n.x, y: n.y }));

let AI_SPAWN = [
  // wp = index into the derived patrol loop, chosen as the loop node nearest
  // the spawn point so the four cars start spread around the loop
  { x: 900, y: 400, heading: Math.PI / 2, key: 'ai_comet', name: 'Comet', cruise: 175, wp: AI_GRAPH.nearestIdx(900, 400) },
  { x: 2950, y: 700, heading: Math.PI, key: 'ai_boulder', name: 'Boulder', cruise: 115, wp: AI_GRAPH.nearestIdx(2950, 700) },
  { x: 2500, y: 1800, heading: -Math.PI / 2, key: 'ai_mosey', name: 'Mosey', cruise: 140, wp: AI_GRAPH.nearestIdx(2500, 1800) },
  { x: 350, y: 1200, heading: 0, key: 'ai_ridge', name: 'Ridge', cruise: 150, wp: AI_GRAPH.nearestIdx(350, 1200) },
];

// ---------------------------------------------------------------- LDtk course
// The course file (assets/courses/*.ldtk, §15 registry) is the source of
// truth for the geometry above; js/ldtk.js parses it and main.js calls
// applyCourse() at boot, before the first scene runs.
// tools/make-course-ldtk.mjs regenerates dust-valley from these constants.
// If the fetch or parse fails, the constants above stand on their own.

// Straight marking across the road at a gate (see the GATE_LINES notes):
// mid-leg gates run perpendicular to travel across the full road band,
// corner gates cut diagonally across the corner overlap, outer to inner.
function gateLineFor(g) {
  const vBand = [ROAD.left, ROAD.right].find((b) => g.x >= b.x && g.x <= b.x + b.w);
  const hBand = [ROAD.top, ROAD.bottom].find((b) => g.y >= b.y && g.y <= b.y + b.h);
  if (g.kind === 'corner' && vBand && hBand) {
    const leftSide = vBand.x + vBand.w / 2 < WORLD.width / 2;
    const topSide = hBand.y + hBand.h / 2 < WORLD.height / 2;
    const outerX = leftSide ? vBand.x : vBand.x + vBand.w;
    const innerX = leftSide ? vBand.x + vBand.w : vBand.x;
    const outerY = topSide ? hBand.y : hBand.y + hBand.h;
    const innerY = topSide ? hBand.y + hBand.h : hBand.y;
    return { x1: outerX, y1: outerY, x2: innerX, y2: innerY };
  }
  if (hBand) return { x1: g.x, y1: hBand.y, x2: g.x, y2: hBand.y + hBand.h };
  if (vBand) return { x1: vBand.x, y1: g.y, x2: vBand.x + vBand.w, y2: g.y };
  return { x1: g.x - 50, y1: g.y, x2: g.x + 50, y2: g.y };
}

// Checkered finish strip centred on the finish gate, spanning its road band.
function finishBandFor(g) {
  const hBand = [ROAD.top, ROAD.bottom].find((b) => g.y >= b.y && g.y <= b.y + b.h);
  const vBand = [ROAD.left, ROAD.right].find((b) => g.x >= b.x && g.x <= b.x + b.w);
  if (hBand) return { x: g.x - 16, y: hBand.y, w: 32, h: hBand.h, cellW: 16, cellH: 20 };
  if (vBand) return { x: vBand.x, y: g.y - 16, w: vBand.w, h: 32, cellW: 20, cellH: 16 };
  return { x: g.x - 16, y: g.y - 50, w: 32, h: 100, cellW: 16, cellH: 20 };
}

function toBand(b) {
  const out = { x: b.x, y: b.y, w: b.w, h: b.h };
  if (b.pad) out.pad = true;
  // unknown surface names fall back to pavement rather than an invisible road
  out.surface = ROAD_SURFACES[b.surface] ? b.surface : 'pavement';
  return out;
}

// Overwrite every geometry constant from a parsed course file (js/ldtk.js).
// Throws if the file is missing a piece the game needs, so the boot gate can
// fall back to the built-in constants instead of half-applying it.
function applyCourse(c) {
  if (!c || !c.world || !Array.isArray(c.bands) || !Array.isArray(c.gates)) {
    throw new Error('course file incomplete');
  }
  const band = (name) => c.bands.find((b) => b.band === name);
  if (!band('top') || !band('bottom') || !band('left') || !band('right')) {
    throw new Error('course file missing a road band');
  }
  if (!c.gates.length) throw new Error('course file missing gates');
  // The road graph is required when the file carries one (the single source
  // of truth for AI routing): an invalid graph throws so the boot gate falls
  // back to the built-in constants instead of half-applying the course. A
  // file with no roadgraph layer at all keeps the defaults above (an old
  // file still boots); the parity gate fails if the two sides disagree
  // about which source was used.
  if (c.graph && c.graph.nodes.length) {
    const check = RoadGraph.validate(c.graph);
    if (!check.ok) throw new Error(`course roadgraph invalid: ${check.error}`);
    AI_GRAPH = RoadGraph.compile(c.graph);
  }
  AI_WAYPOINTS = AI_GRAPH.nodes.map((n) => ({ x: n.x, y: n.y }));

  WORLD.width = c.world.width;
  WORLD.height = c.world.height;
  WORLD.wall = c.world.wall;

  // the ring bands keep their parsed surface; an unknown name (the registry
  // lives in this file, so only applyCourse can validate it) falls back to
  // pavement rather than an invisible road
  const ring = (name) => toBand(band(name));
  ROAD.top = ring('top');
  ROAD.bottom = ring('bottom');
  ROAD.left = ring('left');
  ROAD.right = ring('right');
  DRIVEWAYS = c.bands.filter((b) => b.band === 'driveway').map(toBand);
  FOUNTAIN_ROAD = c.bands.filter((b) => b.band === 'fountain').map(toBand);

  // kind rides along so screen-space renderers (the minimap's gate ticks)
  // can tell the finish line from a checkpoint on any course
  RACE_GATES = c.gates.map((g) => ({ x: g.x, y: g.y, kind: g.kind || 'checkpoint' }));
  GATE_LINES = c.gates.map(gateLineFor);
  const finish = c.gates.find((g) => g.kind === 'finish');
  if (finish) FINISH_BAND = finishBandFor(finish);

  BUILDINGS = c.buildings.map((b) => {
    const out = { key: b.key, x: b.x, y: b.y, w: b.w, h: b.h, label: b.label };
    if (b.refuel) out.refuel = true;
    if (b.repair) out.repair = true;
    if (b.food) out.food = true;
    return out;
  });
  INTERACT = {};
  for (const kind of Object.keys(c.services)) {
    const s = c.services[kind];
    INTERACT[kind] = { x: s.x, y: s.y, r: s.r, label: s.label };
  }
  PARKED_CARS = c.cars.map((p) => ({ x: p.x, y: p.y, rotation: p.rotation, key: p.key }));
  DESERT_PROPS = c.props.map((p) => ({ key: p.key, x: p.x, y: p.y }));
  AI_SPAWN = c.spawns.map((s) => ({
    x: s.x, y: s.y, heading: s.heading, key: s.key, name: s.name, cruise: s.cruise,
    // wp indexes the DERIVED loop; an old file without the field falls back
    // to the loop node nearest the spawn point
    wp: Number.isInteger(s.wp) ? s.wp : AI_GRAPH.nearestIdx(s.x, s.y),
  }));
  if (c.fountain) {
    FOUNTAIN.x = c.fountain.x;
    FOUNTAIN.y = c.fountain.y;
    FOUNTAIN.r = c.fountain.r;
  }
}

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
    RACE_GATES, GATE_LINES, FINISH_BAND, PARKED_CARS, DESERT_PROPS,
    AI_GRAPH, AI_WAYPOINTS, AI_SPAWN,
    terrainAt, roadBands,
  };
}
