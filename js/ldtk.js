// js/ldtk.js
// Minimal LDtk importer for the course file (assets/courses/*.ldtk, §15).
//
// LDtk stores everything in one project JSON: defs (definitions) + levels
// (instance data). Course geometry lives in entity layers; each entity
// instance carries px (top-left), width/height, __pivot and a
// fieldInstances array of {__identifier, __value, __type}.
//
// The parser is deliberately tolerant: it reads only the keys it needs and
// tolerates missing/extra fields, so hand edits in the LDtk editor (and
// future format drift) keep working. world.js calls DustLdk.parse() at boot
// and feeds the result into applyCourse(); if the file is missing or broken
// the built-in constants in world.js are used instead.

window.DustLdk = (function () {
  // Centre of an entity instance: px + pivot * size.
  function centre(inst) {
    const w = inst.width || 32;
    const h = inst.height || 32;
    const p = inst.__pivot || [0, 0];
    return { x: inst.px[0] + w * p[0], y: inst.px[1] + h * p[1], w, h };
  }

  function fieldValue(inst, name) {
    const f = (inst.fieldInstances || []).find((fi) => fi.__identifier === name);
    return f ? f.__value : undefined;
  }

  function boolField(inst, name) {
    return fieldValue(inst, name) === true;
  }

  function parse(json) {
    if (!json || !Array.isArray(json.levels)) return null;
    // First level wins: the project ships exactly one (DustValley).
    const level = json.levels[0];
    if (!level || !Array.isArray(level.layerInstances)) return null;

    const layers = {};
    for (const li of level.layerInstances) {
      if (li && li.__identifier) layers[li.__identifier] = li.entityInstances || [];
    }
    const ents = (name) => layers[name] || [];

    // ---- world size + level fields ----
    const world = {
      width: level.pxWid || 3200,
      height: level.pxHei || 2400,
      wall: 150,
    };
    for (const f of level.fieldInstances || []) {
      if (f.__identifier === 'wall' && typeof f.__value === 'number') world.wall = f.__value;
    }

    // ---- road bands (roads layer) ----
    // Every band carries a `surface` (what it is painted as — the registry is
    // ROAD_SURFACES in js/world.js). Course files may set it explicitly; a
    // missing one defaults by band kind: the race loop is asphalt, the
    // driveways and plaza spurs light pavement. Unknown names are NOT
    // validated here — world.js applyCourse() checks them against the
    // registry (this file runs standalone in tools/check-parity.mjs).
    const RING_BANDS = new Set(['top', 'bottom', 'left', 'right']);
    const bands = [];
    for (const inst of ents('roads')) {
      const c = centre(inst);
      const name = fieldValue(inst, 'band') || 'driveway';
      const band = {
        band: name,
        surface: fieldValue(inst, 'surface') || (RING_BANDS.has(name) ? 'asphalt' : 'pavement'),
        pad: boolField(inst, 'pad'),
        x: c.x, y: c.y, w: c.w, h: c.h,
      };
      // size/dir (road-paving plan): optional course fields — undefined when
      // the file predates them, and world.js toBand()/roadSizeOf() derive
      // them from the geometry; the editor shows and re-saves them as-is
      const size = fieldValue(inst, 'size');
      if (size !== undefined) band.size = size;
      const dir = fieldValue(inst, 'dir');
      if (dir !== undefined) band.dir = dir;
      bands.push(band);
    }

    // ---- race gates (gates layer, ordered by index field) ----
    const gates = ents('gates')
      .map((inst) => {
        const c = centre(inst);
        return {
          index: fieldValue(inst, 'index') || 0,
          kind: fieldValue(inst, 'kind') || 'checkpoint',
          x: c.x, y: c.y,
        };
      })
      .sort((a, b) => a.index - b.index);

    // ---- town furniture ----
    const buildings = ents('buildings').map((inst) => {
      const c = centre(inst);
      const b = { key: fieldValue(inst, 'key'), x: c.x, y: c.y, w: c.w, h: c.h, label: fieldValue(inst, 'label') };
      if (boolField(inst, 'refuel')) b.refuel = true;
      if (boolField(inst, 'repair')) b.repair = true;
      if (boolField(inst, 'food')) b.food = true;
      return b;
    });
    const props = ents('props').map((inst) => {
      const c = centre(inst);
      return { key: fieldValue(inst, 'key'), x: c.x, y: c.y };
    });
    const cars = ents('cars').map((inst) => {
      const c = centre(inst);
      return { key: fieldValue(inst, 'key'), x: c.x, y: c.y, rotation: fieldValue(inst, 'rotation') || 0 };
    });
    // corner-jump ramps: point entities with an optional `angle` field (the
    // strip axis in radians; 0 = E-W). `undefined` when the layer is missing
    // (an old file keeps world.js's built-in ramp list, exactly like the
    // roadgraph layer); an empty layer is a map that genuinely has no ramps.
    const ramps = layers.ramps
      ? ents('ramps').map((inst) => {
          const c = centre(inst);
          return { x: c.x, y: c.y, angle: fieldValue(inst, 'angle') || 0 };
        })
      : undefined;
    const services = {};
    for (const inst of ents('services')) {
      const c = centre(inst);
      const kind = fieldValue(inst, 'kind');
      if (kind) services[kind] = { x: c.x, y: c.y, r: fieldValue(inst, 'radius') || 64, label: fieldValue(inst, 'label') };
    }

    // ---- traffic ----
    const spawns = [];
    for (const inst of ents('traffic')) {
      if (inst.__identifier === 'AiSpawn') {
        const c = centre(inst);
        spawns.push({
          key: fieldValue(inst, 'key'), name: fieldValue(inst, 'name'),
          x: c.x, y: c.y,
          heading: fieldValue(inst, 'heading') || 0,
          cruise: fieldValue(inst, 'cruise') || 120,
          // wp indexes the patrol loop DERIVED from the roadgraph layer
          wp: fieldValue(inst, 'wp'),
        });
      }
    }

    // ---- road graph (Phase B): the AI routing backbone ----
    // RoadNodes are named points on road centrelines; RoadEdges are directed
    // connections (through = patrol loop, else waypoint-only road). Position
    // is decorative for edges (the fields carry the topology); nodes carry
    // the routing coordinates. An absent / empty layer yields empty arrays —
    // world.js then keeps its built-in default graph.
    const graph = { nodes: [], edges: [] };
    for (const inst of ents('roadgraph')) {
      if (inst.__identifier === 'RoadNode') {
        const c = centre(inst);
        graph.nodes.push({
          name: fieldValue(inst, 'name'),
          kind: fieldValue(inst, 'kind'),
          goal: fieldValue(inst, 'goal'),
          x: c.x, y: c.y,
        });
      } else if (inst.__identifier === 'RoadEdge') {
        graph.edges.push({
          from: fieldValue(inst, 'from'),
          to: fieldValue(inst, 'to'),
          through: !!fieldValue(inst, 'through'),
        });
      }
    }

    // ---- fountain ----
    let fountain = null;
    for (const inst of ents('misc')) {
      if (inst.__identifier === 'Fountain') {
        const c = centre(inst);
        fountain = { x: c.x, y: c.y, r: fieldValue(inst, 'radius') || 45 };
      }
    }

    return { world, bands, gates, buildings, props, cars, services, graph, spawns, ramps, fountain };
  }

  return { parse };
})();