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
// After that, edit the course in the map editor (editor.html) or the LDtk
// editor directly.
//
// The serialization itself lives in js/ldtk-export.js — the same module the
// in-page editor uses to Save / Publish maps — so the two can never drift
// apart. This script only builds the course DOCUMENT from the world constants.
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
// boot (the graph the roadgraph layer is generated from). ldtk-export.js
// loads last and provides buildProject (its top-level const is visible to
// later scripts in the same context, exactly like browser script tags).
const ctx = vm.createContext({ console, Math });
vm.runInNewContext(readFileSync(path.join(ROOT, 'js', 'roadgraph.js'), 'utf8'), ctx,
  { filename: 'js/roadgraph.js' });
// roadlines.js + gate-snap.js load before world.js (classic-script order):
// world.js derives its default GATE_LINES from GateSnap at load, and the snap
// derives its guide paths from RoadLines.compute
vm.runInNewContext(readFileSync(path.join(ROOT, 'js', 'roadlines.js'), 'utf8'), ctx,
  { filename: 'js/roadlines.js' });
vm.runInNewContext(readFileSync(path.join(ROOT, 'js', 'gate-snap.js'), 'utf8'), ctx,
  { filename: 'js/gate-snap.js' });
const src = readFileSync(path.join(ROOT, 'js', 'world.js'), 'utf8');
const W = vm.runInNewContext(`${src}\n;({ ...world(), ROAD_GRAPH_DEFAULT });`, ctx,
  { filename: 'js/world.js' });
vm.runInNewContext(readFileSync(path.join(ROOT, 'js', 'ldtk-export.js'), 'utf8'), ctx,
  { filename: 'js/ldtk-export.js' });
const { buildProject } = vm.runInNewContext('LdtkExport', ctx);

// ---- build the course document from the constants (the shape js/ldtk.js
// parse() produces — see js/ldtk-export.js for the contract) ----
// Kind per gate, kept in sync with the RACE_GATES table in js/world.js
// (corner = on a bend of the loop, checkpoint = straight run).
const GATE_KINDS = ['finish', 'corner', 'checkpoint', 'checkpoint', 'checkpoint', 'corner', 'corner'];

const doc = {
  world: { width: W.WORLD.width, height: W.WORLD.height, wall: W.WORLD.wall },
  bands: [],
  gates: W.RACE_GATES.map((g, i) => ({ index: i, kind: GATE_KINDS[i], x: g.x, y: g.y })),
  buildings: [],
  props: [],
  cars: [],
  services: {},
  graph: { nodes: [], edges: [] },
  spawns: [],
  ramps: W.RAMPS.map((r) => ({ x: r.x, y: r.y, angle: r.angle || 0 })),
  fountain: { x: W.FOUNTAIN.x, y: W.FOUNTAIN.y, r: W.FOUNTAIN.r },
};
for (const key of ['top', 'bottom', 'left', 'right']) {
  const b = W.ROAD[key];
  doc.bands.push({ band: key, surface: b.surface || 'asphalt', pad: false,
    x: b.x, y: b.y, w: b.w, h: b.h });
}
for (const b of W.DRIVEWAYS) {
  doc.bands.push({ band: 'driveway', surface: b.surface || 'pavement', pad: !!b.pad,
    x: b.x, y: b.y, w: b.w, h: b.h });
}
for (const b of W.FOUNTAIN_ROAD) {
  doc.bands.push({ band: 'fountain', surface: b.surface || 'pavement', pad: false,
    x: b.x, y: b.y, w: b.w, h: b.h });
}
for (const b of W.BUILDINGS) {
  doc.buildings.push({ key: b.key, x: b.x, y: b.y, w: b.w, h: b.h, label: b.label,
    refuel: !!b.refuel, repair: !!b.repair, food: !!b.food });
}
for (const p of W.DESERT_PROPS) {
  doc.props.push({ key: p.key, x: p.x, y: p.y });
}
for (const c of W.PARKED_CARS) {
  doc.cars.push({ key: c.key, x: c.x, y: c.y, rotation: c.rotation });
}
for (const kind of ['gas', 'mechanic', 'burger', 'fountain']) {
  const it = W.INTERACT[kind];
  doc.services[kind] = { x: it.x, y: it.y, r: it.r, label: it.label };
}
for (const n of W.ROAD_GRAPH_DEFAULT.nodes) {
  doc.graph.nodes.push({ name: n.name, kind: n.kind, goal: n.goal || '', x: n.x, y: n.y });
}
for (const e of W.ROAD_GRAPH_DEFAULT.edges) {
  doc.graph.edges.push({ from: e.from, to: e.to, through: !!e.through });
}
for (const s of W.AI_SPAWN) {
  doc.spawns.push({ key: s.key, name: s.name, x: s.x, y: s.y,
    heading: s.heading, cruise: s.cruise, wp: s.wp });
}

const project = buildProject(doc, {
  identifier: 'DustValley',
  createdBy: 'Lightning Racer tools/make-course-ldtk.mjs',
});

const out = path.join(ROOT, 'assets', 'courses', 'dust-valley.ldtk');
mkdirSync(path.dirname(out), { recursive: true });
writeFileSync(out, JSON.stringify(project, null, '\t') + '\n');
const layers = project.levels[0].layerInstances;
const n = layers.reduce((a, l) => a + l.entityInstances.length, 0);
console.log(`wrote ${path.relative(ROOT, out)}: ${n} entity instances across ${layers.length} layers`);
