// js/ldtk-export.js
// The course-file SERIALIZER (§15 Phase 2): turns an editable course document
// — the shape js/ldtk.js parse() produces — back into an LDtk project JSON,
// the format both parsers read (client js/ldtk.js, server server.py Course).
//
// This is the single source of truth for the .ldtk layout. The editor page
// (editor.html / js/editor.js) uses it to Save / Publish any map; the
// migration tool (tools/make-course-ldtk.mjs) runs it in a vm to regenerate
// dust-valley from the js/world.js constants. The uid / iid counter scheme is
// deterministic and matches the original hand-rolled generator, so
// regenerating dust-valley is byte-identical (git diff stays empty).
//
// Load order: standalone classic script — no dependencies (doc values carry
// everything; the serializer never consults ROAD_SURFACES or the graph).
//
// Document shape (== DustLdk.parse output):
//   { world: {width, height, wall},
//     bands: [{band, surface, pad, size?, dir?, x, y, w, h}],
//     gates: [{index, kind, x, y}],
//     buildings: [{key, x, y, w, h, label, refuel?, repair?, food?}],
//     props: [{key, x, y}],
//     cars: [{key, x, y, rotation}],
//     services: { gas|mechanic|burger|fountain: {x, y, r, label}, ... },
//     graph: { nodes: [{name, kind, goal, x, y}], edges: [{from, to, through}] },
//     spawns: [{key, name, x, y, heading, cruise, wp}],
//     ramps: [{x, y, angle}],
//     fountain: {x, y, r} | null }

const LdtkExport = (() => {
  const GRID = 16;

  // ---- entity / field definitions (uid scheme: fields from 1000, entities
  // from 2000; creation order fixes the uids — keep it stable) ----
  let fieldUid = 1000;
  function field(identifier, type, doc) {
    return { identifier, uid: String(++fieldUid), __type: type, doc, isArray: false, canBeNull: false };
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

  function buildDefs() {
    fieldUid = 1000;
    entUid = 2000;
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
    ENT.Ramp = entityDef('Ramp', { pivot: [0.5, 0.5], color: '#b08050', fields: [
      // angle: the strip axis in radians (0 = E-W, PI*0.75 = SW) — look and
      // footprint only; the launch is momentum-only (the half-extents,
      // trigger grace, launch speed and flight time stay js/world.js constants)
      field('angle', 'Float', 'radians'),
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
    // size/dir (road-paving plan): appended at the END of RoadBand's field
    // list AFTER every legacy field uid has been consumed, so the existing
    // uids (1001+) stay untouched. Parsers read fields by identifier, so
    // old files keep working and new ones carry the extra defs.
    ENT.RoadBand.fieldDefs.push(
      field('size', 'String', "road width preset: main (100) | service (70) | custom; missing = derived from w/h"),
      field('dir', 'String', "marking axis: auto | h | v; missing = auto (the longer dimension)"),
    );
    return ENT;
  }

  const LAYER_IDS = [
    'roads', 'gates', 'ramps', 'buildings', 'props', 'cars', 'services',
    'roadgraph', 'traffic', 'misc',
  ];

  // Build the full LDtk project JSON from a course document.
  // opts: { identifier (level name, default 'Course'), createdBy (string) }.
  function buildProject(doc, opts = {}) {
    if (!doc || !doc.world) throw new Error('buildProject: missing doc.world');
    const identifier = opts.identifier || 'Course';
    const createdBy = opts.createdBy || 'Lightning Racer map editor';

    // deterministic ids (stable diffs when regenerating)
    let uidCounter = 100;
    const uid = () => String(++uidCounter);
    let iidCounter = 0;
    const iid = () => `course-iid-${String(++iidCounter).padStart(4, '0')}`;

    const ENT = buildDefs();
    const LAYERS = LAYER_IDS.map((id) => ({ uid: uid(), identifier: id }));
    const LAYER = Object.fromEntries(LAYERS.map((l) => [l.identifier, l]));

    // ---- entity instances (creation order fixes the iid sequence) ----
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
    const point = (def, x, y, values) => instance(def, x, y, 32, 32, values);
    const rect = (def, x, y, w, h, values) => instance(def, x, y, w, h, values);

    const layerEntities = Object.fromEntries(LAYER_IDS.map((id) => [id, []]));
    const RING_BANDS = new Set(['top', 'bottom', 'left', 'right']);

    for (const b of doc.bands || []) {
      const surface = b.surface || (RING_BANDS.has(b.band) ? 'asphalt' : 'pavement');
      const values = [['band', b.band], ['surface', surface], ['pad', !!b.pad]];
      // size/dir ride along only when they differ from the defaults the two
      // parsers derive themselves (size from w/h via roadSizeOf, dir 'auto')
      // — a file without the fields round-trips without them (road-paving
      // plan §4: dust-valley's regeneration stays byte-identical)
      if (b.size && b.size !== 'main') values.push(['size', b.size]);
      if (b.dir && b.dir !== 'auto') values.push(['dir', b.dir]);
      layerEntities.roads.push(rect(ENT.RoadBand, b.x, b.y, b.w, b.h, values));
    }
    const gates = [...(doc.gates || [])].sort((a, b) => (a.index || 0) - (b.index || 0));
    for (const g of gates) {
      layerEntities.gates.push(point(ENT.Gate, g.x, g.y, [
        ['kind', g.kind || 'checkpoint'], ['index', g.index || 0],
      ]));
    }
    for (const r of doc.ramps || []) {
      layerEntities.ramps.push(point(ENT.Ramp, r.x, r.y, [['angle', r.angle || 0]]));
    }
    for (const b of doc.buildings || []) {
      layerEntities.buildings.push(rect(ENT.Building, b.x, b.y, b.w, b.h, [
        ['key', b.key], ['label', b.label || ''],
        ['refuel', !!b.refuel], ['repair', !!b.repair], ['food', !!b.food],
      ]));
    }
    for (const p of doc.props || []) {
      layerEntities.props.push(point(ENT.Prop, p.x, p.y, [['key', p.key]]));
    }
    for (const c of doc.cars || []) {
      layerEntities.cars.push(point(ENT.ParkedCar, c.x, c.y, [
        ['key', c.key], ['rotation', c.rotation || 0],
      ]));
    }
    for (const kind of Object.keys(doc.services || {})) {
      const it = doc.services[kind];
      layerEntities.services.push(point(ENT.InteractPoint, it.x, it.y, [
        ['kind', kind], ['label', it.label || ''], ['radius', it.r || 64],
      ]));
    }
    const graph = doc.graph || { nodes: [], edges: [] };
    const graphById = Object.fromEntries((graph.nodes || []).map((n) => [n.name, n]));
    for (const n of graph.nodes || []) {
      layerEntities.roadgraph.push(point(ENT.RoadNode, n.x, n.y, [
        ['name', n.name], ['kind', n.kind || 'junction'], ['goal', n.goal || ''],
      ]));
    }
    for (const e of graph.edges || []) {
      const a = graphById[e.from], b = graphById[e.to];
      // edge position is the midpoint of its endpoints — decorative; the
      // from/to/through fields carry the topology
      const ex = a && b ? (a.x + b.x) / 2 : (a ? a.x : b ? b.x : 0);
      const ey = a && b ? (a.y + b.y) / 2 : (a ? a.y : b ? b.y : 0);
      layerEntities.roadgraph.push(point(ENT.RoadEdge, ex, ey, [
        ['from', e.from], ['to', e.to], ['through', !!e.through],
      ]));
    }
    for (const s of doc.spawns || []) {
      layerEntities.traffic.push(point(ENT.AiSpawn, s.x, s.y, [
        ['key', s.key || 'ai_comet'], ['name', s.name || ''],
        ['cruise', s.cruise || 120], ['wp', s.wp || 0], ['heading', s.heading || 0],
      ]));
    }
    if (doc.fountain) {
      layerEntities.misc.push(point(ENT.Fountain, doc.fountain.x, doc.fountain.y,
        [['radius', doc.fountain.r || 45]]));
    }

    // ---- level + project scaffolding (iid consumption order matters:
    // entities above, then the level, then one iid per layer, then project) ----
    const level = {
      identifier, iid: iid(), worldX: 0, worldY: 0, worldDepth: 0,
      pxWid: doc.world.width, pxHei: doc.world.height,
      __bgColor: '#1a1410', bgColor: '#1a1410',
      useAutoIdentifier: false,
      fieldInstances: [
        { __identifier: 'wall', __value: doc.world.wall, __type: 'Int', defUid: 100 },
      ],
      layerInstances: LAYERS.map((l) => ({
        __identifier: l.identifier, __type: 'Entities', iid: iid(),
        levelId: Number(uid()), layerDefUid: Number(l.uid),
        __cWid: Math.ceil(doc.world.width / GRID), __cHei: Math.ceil(doc.world.height / GRID),
        __gridSize: GRID, visible: true, opacity: 1,
        pxOffsetX: 0, pxOffsetY: 0, seed: 0,
        entityInstances: layerEntities[l.identifier],
      })),
    };

    return {
      __header: {
        fileType: 'LDtk Project JSON', app: 'LDtk',
        createdBy,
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
  }

  return { buildProject, LAYER_IDS };
})();
