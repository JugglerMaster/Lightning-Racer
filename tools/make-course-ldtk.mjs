// tools/make-course-ldtk.mjs
// Regenerates assets/courses/dust-valley.ldtk from the built-in constants in
// js/world.js (including its default road graph — the roadgraph layer the AI
// brains derive the patrol loop and errand routes from).
//
// The .ldtk file is the single source of truth for course geometry: the game
// (js/ldtk.js + js/world.js) and the server (server.py Course) both read it,
// via the registry in assets/courses/courses.json (PLAN.md §15). This script
// is the one-time migration tool AND the "reset to defaults" tool: run it
// whenever js/world.js constants change and you want the .ldtk to match.
// After that, edit the course in the LDtk editor instead.
//
// Usage:  node tools/make-course-ldtk.mjs

import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import vm from 'node:vm';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// world.js is a classic browser script: top-level consts plus a world()
// factory. Run it in a bare vm context and grab the factory's result.
// roadgraph.js loads first — world.js compiles its default road graph at
// boot (the graph the roadgraph layer is generated from).
const ctx = vm.createContext({ console, Math });
vm.runInNewContext(readFileSync(path.join(ROOT, 'js', 'roadgraph.js'), 'utf8'), ctx,
  { filename: 'js/roadgraph.js' });
const src = readFileSync(path.join(ROOT, 'js', 'world.js'), 'utf8');
const W = vm.runInNewContext(`${src}\n;({ ...world(), ROAD_GRAPH_DEFAULT });`, ctx,
  { filename: 'js/world.js' });

// ---- deterministic ids (stable diffs when regenerating) ----
let uidCounter = 100;
const uid = () => String(++uidCounter);
let iidCounter = 0;
const iid = () => `course-iid-${String(++iidCounter).padStart(4, '0')}`;

const GRID = 16;

// ---- entity / field definitions ----
// Fields carry a doc string instead of enums: keeps the file free of enum
// defs while the editor tooltip still lists the allowed values.
let fieldUid = 1000;
function field(identifier, type, doc, extra = {}) {
  return { identifier, uid: String(++fieldUid), __type: type, doc, isArray: false, canBeNull: false, ...extra };
}
let entUid = 2000;
function entityDef(identifier, { pivot = [0, 0], resizable = false, fields = [], w = 32, h = 32, color = '#c04040' } = {}) {
  return {
    identifier, uid: String(++entUid), fieldDefs: fields,
    resizableX: resizable, resizableY: resizable,
    width: w, height: h, pivotX: pivot[0], pivotY: pivot[1],
    color, tags: [], showName: false, showLabels: false,
  };
}

const ENT = {};
ENT.RoadBand = entityDef('RoadBand', {
  pivot: [0, 0], resizable: true, color: '#8a6a3a',
  fields: [
    field('band', 'String', 'top|bottom|left|right|driveway|fountain'),
    field('surface', 'String', 'asphalt|pavement — ROAD_SURFACES key; missing = ring asphalt, others pavement'),
    field('pad', 'Bool', 'true for aprons/pads that cars park on'),
  ],
});
ENT.Gate = entityDef('Gate', { pivot: [0.5, 0.5], color: '#e8c34a', fields: [
  field('kind', 'String', 'finish|checkpoint|corner'),
  field('index', 'Int', 'race gate order, 0 = finish/start line'),
] });
ENT.Building = entityDef('Building', { pivot: [0.5, 0.5], resizable: true, color: '#7a8a9a', fields: [
  field('key', 'String', 'texture key'),
  field('label', 'String', 'HUD label'),
  field('refuel', 'Bool', 'refuelling point'),
  field('repair', 'Bool', 'repair point'),
  field('food', 'Bool', 'food point'),
] });
ENT.Prop = entityDef('Prop', { pivot: [0.5, 0.5], color: '#6a8a4a', fields: [
  field('key', 'String', 'cactus|rock'),
] });
ENT.ParkedCar = entityDef('ParkedCar', { pivot: [0.5, 0.5], color: '#c04040', fields: [
  field('key', 'String', 'car or parked_car texture key'),
  field('rotation', 'Float', 'radians'),
] });
ENT.InteractPoint = entityDef('InteractPoint', { pivot: [0.5, 0.5], color: '#4aa8c0', fields: [
  field('kind', 'String', 'gas|mechanic|burger|fountain'),
  field('label', 'String', 'interaction label'),
  field('radius', 'Int', 'interaction radius in px'),
] });
ENT.RoadNode = entityDef('RoadNode', { pivot: [0.5, 0.5], color: '#8a4ac0', fields: [
  field('name', 'String', 'unique node name; RoadEdges reference it'),
  field('kind', 'String', 'junction (loop / routing) | service (errand stop)'),
  field('goal', 'String', 'refuel|repair — service nodes only'),
] });
ENT.RoadEdge = entityDef('RoadEdge', { pivot: [0.5, 0.5], color: '#c0c040', fields: [
  field('from', 'String', 'source node name'),
  field('to', 'String', 'target node name'),
  field('through', 'Bool', 'true = patrol loop edge; false = waypoint-only road'),
] });
ENT.AiSpawn = entityDef('AiSpawn', { pivot: [0.5, 0.5], color: '#c08040', fields: [
  field('key', 'String', 'ai car texture key'),
  field('name', 'String', 'driver name'),
  field('cruise', 'Int', 'cruise speed px/s'),
  field('wp', 'Int', 'patrol loop index this AI follows (derived from roadgraph)'),
  field('heading', 'Float', 'spawn heading in radians'),
] });
ENT.Fountain = entityDef('Fountain', { pivot: [0.5, 0.5], color: '#60a0c0', fields: [
  field('radius', 'Int', 'fountain circle radius in px'),
] });

const LAYERS = [
  { uid: uid(), identifier: 'roads' },
  { uid: uid(), identifier: 'gates' },
  { uid: uid(), identifier: 'buildings' },
  { uid: uid(), identifier: 'props' },
  { uid: uid(), identifier: 'cars' },
  { uid: uid(), identifier: 'services' },
  { uid: uid(), identifier: 'roadgraph' },
  { uid: uid(), identifier: 'traffic' },
  { uid: uid(), identifier: 'misc' },
];
const LAYER = Object.fromEntries(LAYERS.map((l) => [l.identifier, l]));

// ---- entity instances ----
const fieldUidOf = (ent, name) => ent.fieldDefs.find((f) => f.identifier === name).uid;
function instance(def, x, y, w, h, values) {
  const [px, py] = [x - w * def.pivotX, y - h * def.pivotY];
  return {
    iid: iid(), defUid: Number(def.uid), __identifier: def.identifier,
    px: [px, py], __worldX: px, __worldY: py,
    __grid: [Math.round(px / GRID), Math.round(py / GRID)],
    __pivot: [def.pivotX, def.pivotY], __tags: [],
    fieldInstances: values.map((v) => ({
      __identifier: v[0], __value: v[1],
      __type: def.fieldDefs.find((f) => f.identifier === v[0]).__type,
      defUid: Number(fieldUidOf(def, v[0])),
    })),
    width: w, height: h,
  };
}
// point entities (pivot 0.5): default 32x32 box centred on (x, y)
const point = (def, x, y, values) => instance(def, x, y, 32, 32, values);
// rect entities (pivot 0): top-left (x, y), size w x h
const rect = (def, x, y, w, h, values) => instance(def, x, y, w, h, values);

const layerEntities = Object.fromEntries(LAYERS.map((l) => [l.identifier, []]));

for (const key of ['top', 'bottom', 'left', 'right']) {
  const b = W.ROAD[key];
  layerEntities.roads.push(rect(ENT.RoadBand, b.x, b.y, b.w, b.h,
    [['band', key], ['surface', b.surface || 'asphalt'], ['pad', false]]));
}
for (const b of W.DRIVEWAYS) {
  layerEntities.roads.push(rect(ENT.RoadBand, b.x, b.y, b.w, b.h,
    [['band', 'driveway'], ['surface', b.surface || 'pavement'], ['pad', !!b.pad]]));
}
for (const b of W.FOUNTAIN_ROAD) {
  layerEntities.roads.push(rect(ENT.RoadBand, b.x, b.y, b.w, b.h,
    [['band', 'fountain'], ['surface', b.surface || 'pavement'], ['pad', false]]));
}

const GATE_KINDS = ['finish', 'corner', 'corner', 'checkpoint', 'corner', 'corner'];
W.RACE_GATES.forEach((g, i) => {
  layerEntities.gates.push(point(ENT.Gate, g.x, g.y, [['kind', GATE_KINDS[i]], ['index', i]]));
});

for (const b of W.BUILDINGS) {
  layerEntities.buildings.push(rect(ENT.Building, b.x, b.y, b.w, b.h, [
    ['key', b.key], ['label', b.label],
    ['refuel', !!b.refuel], ['repair', !!b.repair], ['food', !!b.food],
  ]));
}
for (const p of W.DESERT_PROPS) {
  layerEntities.props.push(point(ENT.Prop, p.x, p.y, [['key', p.key]]));
}
for (const c of W.PARKED_CARS) {
  layerEntities.cars.push(point(ENT.ParkedCar, c.x, c.y, [['key', c.key], ['rotation', c.rotation]]));
}
for (const kind of ['gas', 'mechanic', 'burger', 'fountain']) {
  const it = W.INTERACT[kind];
  layerEntities.services.push(point(ENT.InteractPoint, it.x, it.y, [
    ['kind', kind], ['label', it.label], ['radius', it.r],
  ]));
}
// road graph: nodes sit ON road centrelines (so routing waypoints stick to
// sealed ground by construction); edges are directed. Edge position is the
// midpoint — decorative; the from/to/through fields carry the topology.
const graphNodes = W.ROAD_GRAPH_DEFAULT.nodes;
const graphById = Object.fromEntries(graphNodes.map((n) => [n.name, n]));
for (const n of graphNodes) {
  layerEntities.roadgraph.push(point(ENT.RoadNode, n.x, n.y, [
    ['name', n.name], ['kind', n.kind], ['goal', n.goal || ''],
  ]));
}
for (const e of W.ROAD_GRAPH_DEFAULT.edges) {
  const a = graphById[e.from], b = graphById[e.to];
  layerEntities.roadgraph.push(point(ENT.RoadEdge, (a.x + b.x) / 2, (a.y + b.y) / 2, [
    ['from', e.from], ['to', e.to], ['through', !!e.through],
  ]));
}
for (const s of W.AI_SPAWN) {
  layerEntities.traffic.push(point(ENT.AiSpawn, s.x, s.y, [
    ['key', s.key], ['name', s.name], ['cruise', s.cruise], ['wp', s.wp], ['heading', s.heading],
  ]));
}
layerEntities.misc.push(point(ENT.Fountain, W.FOUNTAIN.x, W.FOUNTAIN.y, [['radius', W.FOUNTAIN.r]]));

const level = {
  identifier: 'DustValley', iid: iid(), worldX: 0, worldY: 0, worldDepth: 0,
  pxWid: W.WORLD.width, pxHei: W.WORLD.height,
  __bgColor: '#1a1410', bgColor: '#1a1410',
  useAutoIdentifier: false,
  fieldInstances: [
    { __identifier: 'wall', __value: W.WORLD.wall, __type: 'Int', defUid: 100 },
  ],
  layerInstances: LAYERS.map((l) => ({
    __identifier: l.identifier, __type: 'Entities', iid: iid(),
    levelId: Number(uid()), layerDefUid: Number(l.uid),
    __cWid: Math.ceil(W.WORLD.width / GRID), __cHei: Math.ceil(W.WORLD.height / GRID),
    __gridSize: GRID, visible: true, opacity: 1,
    pxOffsetX: 0, pxOffsetY: 0, seed: 0,
    entityInstances: layerEntities[l.identifier],
  })),
};

const project = {
  __header: {
    fileType: 'LDtk Project JSON', app: 'LDtk',
    createdBy: 'Lightning Racer tools/make-course-ldtk.mjs',
  },
  iid: iid(), jsonVersion: '1.3.0', worldLayout: 'Free',
  nextUid: uidCounter + 1,
  defaultGridSize: GRID, defaultEntityWidth: 32, defaultEntityHeight: 32,
  externalLevels: false, tutorialDesc: null,
  defs: {
    tilesets: [],
    levelFields: [
      { identifier: 'wall', uid: '100', __type: 'Int', doc: 'canyon wall thickness in px', isArray: false, canBeNull: false },
    ],
    enums: [], externalEnums: [],
    layers: LAYERS.map((l) => ({
      uid: Number(l.uid), type: 'Entities', identifier: l.identifier, gridSize: GRID,
    })),
    entities: Object.values(ENT),
  },
  levels: [level],
};

const out = path.join(ROOT, 'assets', 'courses', 'dust-valley.ldtk');
mkdirSync(path.dirname(out), { recursive: true });
writeFileSync(out, JSON.stringify(project, null, '\t') + '\n');
const n = Object.values(layerEntities).reduce((a, l) => a + l.length, 0);
console.log(`wrote ${path.relative(ROOT, out)}: ${n} entity instances across ${LAYERS.length} layers`);