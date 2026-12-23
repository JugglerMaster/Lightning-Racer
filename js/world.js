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
// any band any surface without touching code. Ring bands also carry their
// course `name` (top/bottom/left/right), which the road-line engine uses to
// find the ring.
const ROAD = {
  top:    { x: 300, y: 350,  w: 2700, h: 100, surface: 'asphalt', name: 'top' },
  bottom: { x: 300, y: 1750, w: 2700, h: 100, surface: 'asphalt', name: 'bottom' },
  left:   { x: 300, y: 350,  w: 100,  h: 1400, surface: 'asphalt', name: 'left' },
  right:  { x: 2900, y: 350, w: 100,  h: 1400, surface: 'asphalt', name: 'right' },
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

// Standard road widths (road-paving plan): the editor's band tool paints at
// one of these widths and stamps the name onto the band; toBand() derives
// `size` from w/h for course files that predate the field. A width matching
// neither standard is 'custom' — legal (legacy maps, junction tiles), but
// the editor warns about it rather than refusing it.
const ROAD_SIZES = { main: 100, service: 70 };

// The size name a (w, h) band carries: the first standard width matching
// either dimension wins (main before service), else 'custom'.
function roadSizeOf(w, h) {
  for (const k of Object.keys(ROAD_SIZES)) {
    if (w === ROAD_SIZES[k] || h === ROAD_SIZES[k]) return k;
  }
  return 'custom';
}

// Light-pavement drives that link the loop to the gas pump, mechanic bay and
// Burger Dog
let DRIVEWAYS = [
  { x: 1250, y: 450,  w: 100, h: 350, surface: 'pavement', name: 'driveway' }, // top road -> gas pump (100 wide,
                                        // matching the apron below — a narrow
                                        // driveway left a sand notch at its
                                        // east edge that U-turning cars caught)
  { x: 1250, y: 780,  w: 100, h: 90, pad: true, surface: 'pavement', name: 'driveway' }, // gas pump apron
  { x: 1250, y: 1560, w: 100, h: 200, surface: 'pavement', name: 'driveway' }, // mechanic bay -> bottom road
  { x: 2165, y: 450,  w: 70,  h: 430, surface: 'pavement', name: 'driveway' }, // top road -> Burger Dog counter
];

// Fountain plaza (§6.1): spurs from the top and bottom roads plus a square
// band around the fountain. Joined into roadBands() so terrain, minimap and
// pathing pick them up for free. main.js draws the plaza band as a circle.
let FOUNTAIN_ROAD = [
  { x: 1550, y: 450,  w: 100, h: 640, surface: 'pavement', name: 'fountain' }, // top road -> plaza
  { x: 1550, y: 1310, w: 100, h: 440, surface: 'pavement', name: 'fountain' }, // bottom road -> plaza
  { x: 1490, y: 1090, w: 220, h: 220, surface: 'pavement', name: 'fountain' }, // plaza band around the fountain
];

const FOUNTAIN = { x: 1600, y: 1200, r: 45 };
// The plaza band paints as a circle of this radius around the fountain in the
// world (js/main.js) and the minimap mirrors the circle instead of the band's
// square rect — one geometry, both readers.
const PLAZA_R = 150;

function roadBands() {
  return [ROAD.top, ROAD.bottom, ROAD.left, ROAD.right]
    .concat(DRIVEWAYS, FOUNTAIN_ROAD);
}

// Race course gates (§6.4): the existing dirt loop, clockwise, 7 gates.
// G2 (2950, 1100) sits on the road-graph node MR, ~240 px NORTH of the
// corner-jump ramp (js/cars.js RAMPS): the racing line earns it on the
// ground before the pad is ever reached. A launch flies on to G3 (2600,
// 1800) — the "after the landing" checkpoint: a full-speed pad launch lands
// ~(2860, 1854-1940) at the BR corner, and G3 sits 260 px west along the
// bottom road (aimed at, its line crossed airborne mid-flight) — forward
// progress, no backtrack through the pad for a checkpoint already cleared.
let RACE_GATES = [
  { x: 1400, y: 400, kind: 'finish' },  // G0 finish / start
  { x: 2950, y: 400, kind: 'checkpoint' },
  // node MR on the right straight — north of the pad, earned on the ground
  // before it is reached (see the comment above)
  { x: 2950, y: 1100, kind: 'checkpoint' },
  // the bottom road past the hairpin
  { x: 2600, y: 1800, kind: 'checkpoint' },
  // clear of the fountain spur mouth (1550..1650) and the mechanic driveway
  // (1250..1350): the snapped line lands on the unbroken bottom rim between
  // the two mouths, so the gantry posts never block either mouth
  { x: 1400, y: 1800, kind: 'checkpoint' },
  { x: 350,  y: 1800, kind: 'checkpoint' },
  { x: 350,  y: 400, kind: 'checkpoint' },
];

// Corner-jump ramps (§6.4, diagonal rework §27): launch pads hugging the
// inside (west) edge of the right straight. A grounded car whose centre is
// inside a pad's rotated footprint (RAMPS_HALF_L/W plus RAMPS_TRIGGER_PAD
// grace), moving faster than RAMPS_MIN_SPEED, gets launched: velocity scaled
// along the current heading, 1.5 s of flight (momentum only — no re-aim),
// steering live, then a soft landing. AI traffic ignores ramps. Coordinates
// and the strip's angle are tunable in the map editor; the pad texture is
// baked in js/textures.js (key 'ramp') — a one-sided turnout strip (the stub
// throat tucked under the band + the 100 px-wide pad body) the renderer
// rotates by `angle` and anchors through RAMP_TEX.
let RAMPS = [
  // Diagonal pad: a turnout switched off the right straight's west edge
  // (x 2900) — a 64 px stub throat tucked under the band plus a 100 px-wide
  // strip (the road's width) running south-west into the sand, lip down.
  // angle is the strip axis in radians (PI*0.75 = SW). The footprint trigger
  // is wider than the visible pad — it reaches past the band's west edge
  // onto the asphalt — so the hidden-geometry clips (RAMPS_CLIPS, derived
  // below) silence the trigger on the road above the tucked-under stretch:
  // inside-line drivers still catch it at the mouth, cars racing the road
  // above the hidden part don't (ping-77c705)
  { x: 2858, y: 1342, angle: Math.PI * 0.75 },
];
const RAMPS_HALF_L = 60;      // px — half the pad length along its axis
const RAMPS_HALF_W = 50;      // px — half the pad width: 100 px, the road's width
const RAMPS_TRIGGER_PAD = 10; // px — grace around the footprint (car-size clip)
const RAMPS_MIN_SPEED = 40; // px/s — below this the car just rolls over
const RAMPS_FLY_DUR = 1.5; // s of flight
const RAMPS_CD = 7;       // s per-car cooldown between launches
const RAMPS_KICK_MULT = 1.3; // launch speed = max(speed * this, RAMPS_KICK_MIN)
const RAMPS_KICK_MIN = 340;  // px/s floor — a slow car still clears the corner

// Hidden-geometry clips (ping-77c705): hidden road can't affect the road
// above it. A pad whose body is tucked under a road band is invisible there,
// and its trigger must not fire on the asphalt above the hidden stretch.
// Per band overlapping a pad's body OBB: when the pad centre lies strictly
// outside the band on an axis, the band edge facing the centre — plus the
// trigger grace (a car half-width, so a car whose body still overlaps the
// mouth catches) — becomes a half-space clip [axis, limit, side]: the
// trigger skips the ramp when side * car[axis] > side * limit. Empty list
// when no band overlaps the pad (or the pad centre sits inside the band on
// every axis — a fully buried pad is a course-design choice, not a phantom).
// Derived at load and re-derived whenever applyCourse swaps the ramps or
// the bands; tools/sim.py's ramp_clips mirrors this derivation field-for-field.
function deriveRampClips() {
  const bands = roadBands();
  return RAMPS.map((r) => {
    const ra = r.angle || 0;
    const ux = Math.cos(ra), uy = Math.sin(ra);   // the strip's axis
    const vx = -Math.sin(ra), vy = Math.cos(ra);  // across the strip
    const clips = [];
    for (const b of bands) {
      const hw = b.w / 2, hh = b.h / 2;
      const dx = r.x - (b.x + hw), dy = r.y - (b.y + hh);
      // OBB (pad body) vs AABB (band) overlap — SAT over the pad's two axes
      // plus the two world axes
      const padU = RAMPS_HALF_L * Math.abs(ux) + RAMPS_HALF_W * Math.abs(uy);
      const padV = RAMPS_HALF_L * Math.abs(vx) + RAMPS_HALF_W * Math.abs(vy);
      const padX = RAMPS_HALF_L * Math.abs(ux) + RAMPS_HALF_W * Math.abs(vx);
      const padY = RAMPS_HALF_L * Math.abs(uy) + RAMPS_HALF_W * Math.abs(vy);
      const bandU = hw * Math.abs(ux) + hh * Math.abs(uy);
      const bandV = hw * Math.abs(vx) + hh * Math.abs(vy);
      if (Math.abs(dx * ux + dy * uy) > padU + bandU) continue;
      if (Math.abs(dx * vx + dy * vy) > padV + bandV) continue;
      if (Math.abs(dx) > padX + hw) continue;
      if (Math.abs(dy) > padY + hh) continue;
      // the pad centre lies strictly outside the band on an axis: clip at
      // the band edge facing the centre, plus the grace
      if (r.x < b.x) clips.push([0, b.x + RAMPS_TRIGGER_PAD, 1]);
      else if (r.x > b.x + b.w) clips.push([0, b.x + b.w - RAMPS_TRIGGER_PAD, -1]);
      if (r.y < b.y) clips.push([1, b.y + RAMPS_TRIGGER_PAD, 1]);
      else if (r.y > b.y + b.h) clips.push([1, b.y + b.h - RAMPS_TRIGGER_PAD, -1]);
    }
    clips.sort((p, q) => p[0] - q[0] || p[1] - q[1] || p[2] - q[2]);
    return clips;
  });
}
let RAMPS_CLIPS = deriveRampClips();

// The visible turnout strip's oriented box (ping-fc8c66): what js/roadlines.js
// cuts the rim lines with where the strip emerges from under a band. Constants
// mirror js/textures.js drawRampPad — the baked 196x112 strip runs stubL 6 ..
// padR 190 along the angle axis and padT 6 .. padB 106 across it — so the box
// is half the VISIBLE strip: hl = (190-6)/2, hw = (106-6)/2, centred
// (6+190)/2 - 130 = -32 px back from the pad entity along the axis (the
// texture's anchor ax = 130 is the pad body's centre, where the entity sits).
// Hardcoded rather than read from RAMP_TEX: world.js loads before textures.js
// (index.html / editor.html order), and server.py hardcodes the same mirror.
function rampStripBoxes(ramps) {
  const DX = (6 + 190) / 2 - 130;   // -32: entity -> strip centre along the axis
  const HL = (190 - 6) / 2;         // 92
  const HW = (106 - 6) / 2;         // 50
  return ramps.map((r) => {
    const a = r.angle || 0;
    return {
      x: r.x + DX * Math.cos(a),
      y: r.y + DX * Math.sin(a),
      angle: a,
      hl: HL,
      hw: HW,
    };
  });
}

// Course markings (§6.4 rework): each gate line is DERIVED from its point by
// js/gate-snap.js — the endpoints snap to the outer edge line and the
// mouth-broken inner rim (the white paths main.js paints), so every line
// touches the white lines on both sides of the road and the cars drive under
// the gantry whose posts stand on the endpoints. nx/ny is the unit forward
// normal (chord rule: the perpendicular pointing along the race direction)
// the server's crossing test credits with. Recomputed by applyCourse whenever
// a course file swaps the gates or the road bands. The ramp strip boxes cut
// the rims the lines snap to (ping-fc8c66), so they ride along.
let GATE_LINES = GateSnap.all(RACE_GATES, ROAD, DRIVEWAYS, FOUNTAIN_ROAD,
  rampStripBoxes(RAMPS));

// Finish band: ~one car thick (the sprite is 22x36) spanning the snapped G0
// line — a checkered strip of alternating dark/pale cells (finishBandFor).
let FINISH_BAND = finishBandFor(GATE_LINES[
  Math.max(0, RACE_GATES.findIndex((g) => g.kind === 'finish'))]);

// Gantry posts (§6.4 rework): one solid post per line endpoint, standing on
// the SAND side of the white line — radially away from the loop's centre, so
// the post's inner face meets the white line exactly and the drivable road
// stays clear (cars collide with the posts in js/cars.js; a corner-cutter or
// a car hugging the edge finds them solid). r is the half-size of the square
// collider; the posts never overlap a driveway / spur mouth (the gate points
// are placed clear of them, and the snap keeps the lines on unbroken rim).
const GATE_POST_R = 7;
function gatePostsFor(lines, road) {
  const cx = (road.left.x + road.right.x + road.right.w) / 2;
  const cy = (road.top.y + road.bottom.y + road.bottom.h) / 2;
  const posts = [];
  for (const ln of lines) {
    for (const [px, py] of [[ln.x1, ln.y1], [ln.x2, ln.y2]]) {
      const dx = px - cx, dy = py - cy;
      const m = Math.hypot(dx, dy) || 1;
      posts.push({ x: px + dx / m * GATE_POST_R, y: py + dy / m * GATE_POST_R, r: GATE_POST_R });
    }
  }
  return posts;
}
let GATE_POSTS = gatePostsFor(GATE_LINES, ROAD);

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
  // (1300, 1610) must stay clear: AI cars queue there for service and exit
  // onto the bottom road, and a solid row across it walls the driveway off.
  // Mosey (1223) holds the queue gap's west edge; Ridge/Sparkle/Blaze sit
  // east of the driveway (ping-62e032: Ridge used to straddle its east edge
  // line at 1350, half-on the pavement) — the shift widens the gap to ~150 px.
  // The showroom lot slab (js/main.js) sizes itself to the stalls and follows
  // these positions; the outer ones sit 60 px apart so the floor labels below
  // each car (name on the ground, swap number above) never collide — the
  // widest, SPARKLE, is ~56 px at the 8 px HUD face.
  // Mirrored by the cars layer in assets/courses/dust-valley.ldtk.
  { x: 1083, y: 1584, rotation: 0, key: 'car_comet' },
  { x: 1143, y: 1584, rotation: 0, key: 'car_boulder' },
  { x: 1223, y: 1584, rotation: 0, key: 'car_mosey' },
  { x: 1405, y: 1584, rotation: 0, key: 'car_ridge' },
  { x: 1465, y: 1584, rotation: 0, key: 'car_sparkle' },
  { x: 1525, y: 1584, rotation: 0, key: 'car_blaze' },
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

// AI traffic colourways (cars v2, review verdict 2026-12-19): each AI model
// has two approved schemes, baked as sprites by tools/bake-car-sprites.mjs --
// the canonical key carries scheme A, the _<label> key scheme B (the hexes are
// review/cars-v2/tools/review-sheet.py SCHEMES). Each game rolls one scheme
// per car: offline traffic rolls at creation (cars.js createTraffic), rooms
// roll per car at room start (server.py _AI_SCHEMES, the rolled key rides the
// snapshot). AI_SPAWN itself keeps the canonical keys so the course-file
// mirror (and check:course parity) stays exact. Variants resolve back onto
// the model's canonical key for footprints (cars.js carHalf), fuel drain
// (trafficbrain.js), sprite shapes (textures.js) and car audio (audio.js).
const AI_SCHEME_KEYS = {
  ai_comet: ['ai_comet', 'ai_comet_soot'],
  ai_boulder: ['ai_boulder', 'ai_boulder_dust'],
  ai_mosey: ['ai_mosey', 'ai_mosey_moss'],
  ai_ridge: ['ai_ridge', 'ai_ridge_scout'],
};
const AI_SCHEME_VARIANT_TO_BASE = {};
for (const [base, keys] of Object.entries(AI_SCHEME_KEYS)) {
  for (const k of keys) AI_SCHEME_VARIANT_TO_BASE[k] = base;
}

// §58 car schemes: the drivable paintways — each roster car's two baked AI
// colourways (canonical key = scheme A, the _<label> key = scheme B; the same
// eight keys AI_SCHEME_KEYS carries). Sparkle and Blaze have review schemes
// but no baked AI variants: an empty pair makes the scheme button refuse them.
const CAR_SCHEME_KEYS = {
  car_comet: ['ai_comet', 'ai_comet_soot'],
  car_boulder: ['ai_boulder', 'ai_boulder_dust'],
  car_mosey: ['ai_mosey', 'ai_mosey_moss'],
  car_ridge: ['ai_ridge', 'ai_ridge_scout'],
  car_sparkle: [],
  car_blaze: [],
};
// readout labels for the touch SCHEME button (review/cars-v2/tools/
// review-sheet.py SCHEMES — the canonical key carries scheme A's name)
const CAR_SCHEME_NAMES = {
  ai_comet: 'GUNMETAL', ai_comet_soot: 'SOOT',
  ai_boulder: 'RUST', ai_boulder_dust: 'DUST',
  ai_mosey: 'STEEL', ai_mosey_moss: 'MOSS',
  ai_ridge: 'PINE', ai_ridge_scout: 'SCOUT',
};

function aiSchemeKey(key) {
  // Roll one of the model's two schemes; unknown keys pass through unchanged.
  const pair = AI_SCHEME_KEYS[key];
  return pair ? pair[Math.floor(Math.random() * pair.length)] : key;
}

let AI_SPAWN = [
  // wp = index into the derived patrol loop, chosen as the loop node nearest
  // the spawn point so the four cars start spread around the loop
  { x: 900, y: 400, heading: Math.PI / 2, key: 'ai_comet', name: 'Comet', cruise: 175, wp: AI_GRAPH.nearestIdx(900, 400) },
  { x: 2950, y: 700, heading: Math.PI, key: 'ai_boulder', name: 'Boulder', cruise: 115, wp: AI_GRAPH.nearestIdx(2950, 700) },
  { x: 2500, y: 1800, heading: -Math.PI / 2, key: 'ai_mosey', name: 'Mosey', cruise: 140, wp: AI_GRAPH.nearestIdx(2500, 1800) },
  { x: 350, y: 1200, heading: 0, key: 'ai_ridge', name: 'Ridge', cruise: 150, wp: AI_GRAPH.nearestIdx(350, 1200) },
];

// §61 the route IS the road: the dense centerline polyline the patrol brain
// drives (RoadGraph.deriveRoute — mirror of server.py _derive_route, derived
// at course load and NEVER stored: the server derives the same route from the
// same file and tools/check-parity.mjs diffs the samples + query probes).
// Derived from the built-in constants at load and re-derived by applyCourse()
// whenever the bands, ramps or spawn cruises swap. Fails loudly on an
// unchainable ring or an unlandable ramp pad — a course without a valid route
// cannot boot (no fallback, PLAN.md §61): the boot gate's catch logs the
// error and the built-in constants stand.
let AI_ROUTE = RoadGraph.deriveRoute(
  [ROAD.top, ROAD.bottom, ROAD.left, ROAD.right],
  WORLD.width, WORLD.height, RAMPS, AI_SPAWN.map((s) => s.cruise));

// ---------------------------------------------------------------- LDtk course
// The course file (assets/courses/*.ldtk, §15 registry) is the source of
// truth for the geometry above; js/ldtk.js parses it and main.js calls
// applyCourse() at boot, before the first scene runs.
// tools/make-course-ldtk.mjs regenerates dust-valley from these constants.
// If the fetch or parse fails, the constants above stand on their own.

// Checkered finish strip spanning the finish gate's snapped line: ~one car
// thick (the sprite is 22x36) across it, so the checkerwork runs exactly
// between the white lines. A diagonal line (a corner gate used as the finish)
// has no axis to span — it falls back to a car-thick box on the line's
// midpoint, the old off-band default.
function finishBandFor(ln) {
  const vert = Math.abs(ln.x2 - ln.x1) < 0.01;
  const horiz = Math.abs(ln.y2 - ln.y1) < 0.01;
  if (vert) {
    const y0 = Math.min(ln.y1, ln.y2), y1 = Math.max(ln.y1, ln.y2);
    return { x: ln.x1 - 16, y: y0, w: 32, h: y1 - y0, cellW: 16, cellH: 20 };
  }
  if (horiz) {
    const x0 = Math.min(ln.x1, ln.x2), x1 = Math.max(ln.x1, ln.x2);
    return { x: x0, y: ln.y1 - 16, w: x1 - x0, h: 32, cellW: 20, cellH: 16 };
  }
  const mx = (ln.x1 + ln.x2) / 2, my = (ln.y1 + ln.y2) / 2;
  return { x: mx - 16, y: my - 50, w: 32, h: 100, cellW: 16, cellH: 20 };
}

function toBand(b) {
  const out = { x: b.x, y: b.y, w: b.w, h: b.h };
  if (b.pad) out.pad = true;
  // unknown surface names fall back to pavement rather than an invisible road
  out.surface = ROAD_SURFACES[b.surface] ? b.surface : 'pavement';
  // the band's course name rides along: the road-line engine (js/roadlines.js)
  // identifies the ring — top/bottom/left/right — by name
  if (b.band) out.name = b.band;
  // size + dir: the standard-width name and the marking axis. Course files
  // that predate the fields derive them here, so every consumer sees the
  // same shape (the ldtk exporter omits default-valued fields, keeping
  // dust-valley's regeneration byte-identical).
  out.size = b.size || roadSizeOf(b.w, b.h);
  out.dir = b.dir || 'auto';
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

  // ramps layer: a file that carries it replaces the built-in ramp list; a
  // file without it keeps the defaults above (an old course still boots,
  // exactly like the roadgraph layer). Swapped BEFORE the gate lines below —
  // the ramp strip boxes cut the rim lines the gate lines snap to
  // (ping-fc8c66), so deriving the lines from the old list would snap the
  // gates to rims a course's own ramps should have broken.
  if (Array.isArray(c.ramps)) {
    RAMPS = c.ramps.map((r) => ({ x: r.x, y: r.y, angle: r.angle || 0 }));
  }
  // the hidden-geometry clips follow the ramps AND the bands (both swapped
  // above) — re-derive from the new geometry (ping-77c705)
  RAMPS_CLIPS = deriveRampClips();

  GATE_LINES = GateSnap.all(c.gates, ROAD, DRIVEWAYS, FOUNTAIN_ROAD,
    rampStripBoxes(RAMPS));
  GATE_POSTS = gatePostsFor(GATE_LINES, ROAD);
  const finishIdx = c.gates.findIndex((g) => g.kind === 'finish');
  if (finishIdx >= 0) FINISH_BAND = finishBandFor(GATE_LINES[finishIdx]);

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
  // §61 re-derive the route from the swapped geometry — bands (ROAD above),
  // ramps and spawn cruises all updated by now. Same failure style as the
  // rest of applyCourse: a throw fails the course and the boot gate falls
  // back to the built-in constants.
  AI_ROUTE = RoadGraph.deriveRoute(
    [ROAD.top, ROAD.bottom, ROAD.left, ROAD.right],
    WORLD.width, WORLD.height, RAMPS, AI_SPAWN.map((s) => s.cruise));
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
    RACE_GATES, GATE_LINES, GATE_POSTS, FINISH_BAND, PARKED_CARS, DESERT_PROPS,
    RAMPS, RAMPS_CLIPS, AI_GRAPH, AI_WAYPOINTS, AI_SPAWN, AI_ROUTE,
    terrainAt, roadBands,
  };
}
