// js/editor.js
// The in-page map editor (§15 Phase 2): a canvas editor over the same course
// document the game boots from. Load any registered map (fork it), paint road
// bands, place gates / graph nodes + edges / traffic spawns / services / the
// fountain, watch the road graph validate as you draw, then Save a .ldtk file
// or Publish it to the server (which re-validates and registers it).
//
// Dependencies (loaded by editor.html): js/ldtk.js (DustLdk.parse),
// js/roadgraph.js (RoadGraph.validate/compile), js/world.js (ROAD_SURFACES),
// js/ldtk-export.js (LdtkExport.buildProject).
//
// The working document has exactly the shape DustLdk.parse() returns, so any
// registered course opens here unchanged and round-trips through
// LdtkExport.buildProject into a file both parsers accept.

(() => {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const cv = $('cv');
  const ctx = cv.getContext('2d');

  // ---------------------------------------------------------------- state
  const state = {
    doc: null,
    meta: { id: '', name: 'New Map', author: '', max: '', preview: '#d4a56a' },
    tool: 'select',
    sel: null,            // {kind, ref, key?} — key only for services (primary)
    sels: [],             // multi-selection; includes primary when present
    view: { x: 0, y: 0, scale: 1 },
    snap: true,
    snapEntity: false,
    labels: true,
    showAiPath: true,
    showTextures: true,
    layers: { bands: true, decor: true, graph: true, gates: true, ramps: true, spawns: true, services: true },
    edgeFrom: null,       // pending edge source node (node tool flow)
    drag: null,           // {ent, kind, startWX, startWY, ox, oy, moved, items?}
    bandDrag: null,       // {x0, y0, x1, y1} rubber band while painting
    marquee: null,        // {x0,y0,x1,y1, additive} select-tool box selection
    pan: null,            // {startX, startY, vx, vy}
    spaceDown: false,
    hover: { x: 0, y: 0 },
    issues: [],
    dirty: false,
    history: { past: [], future: [] }, // undo/redo doc snapshots
    coalesce: null,       // consecutive nudges/edits of one kind share a snapshot
    clip: null,           // {kind, key, data} clipboard for copy/paste/duplicate
    resize: null,         // {sel, handle, orig, startWX, startWY, moved} band/building handles
    edgeDrag: null,       // {edge, end, wx, wy, moved} selected-edge endpoint re-route
  };

  const SNAP = 10;
  const snap = (v) => (state.snap ? Math.round(v / SNAP) * SNAP : Math.round(v));
  function snapPoint(x, y, excludeRef) {
    let sx = snap(x), sy = snap(y);
    if (!state.snapEntity) return { x: sx, y: sy };
    const tol = 12 / state.view.scale;
    let best = null;
    const consider = (px, py) => {
      const d = Math.hypot(px - x, py - y);
      if (d <= tol && (!best || d < best.d)) best = { x: px, y: py, d };
    };
    const doc = state.doc;
    for (const n of doc.graph.nodes) if (n !== excludeRef) consider(n.x, n.y);
    for (const g of doc.gates) if (g !== excludeRef) consider(g.x, g.y);
    for (const s of doc.spawns) if (s !== excludeRef) consider(s.x, s.y);
    for (const k of Object.keys(doc.services)) { const s = doc.services[k]; if (s !== excludeRef) consider(s.x, s.y); }
    if (doc.fountain && doc.fountain !== excludeRef) consider(doc.fountain.x, doc.fountain.y);
    for (const b of doc.buildings) if (b !== excludeRef) consider(b.x, b.y);
    for (const p of doc.props) if (p !== excludeRef) consider(p.x, p.y);
    for (const c of doc.cars) if (c !== excludeRef) consider(c.x, c.y);
    return best ? { x: best.x, y: best.y } : { x: sx, y: sy };
  }

  // ----------------------------------------------------------- key registries
  // The textures the game can render, so palette dropdowns and property
  // selects never offer a key the renderer would silently miss (a typo'd
  // building key ships a map with an invisible building).
  const BUILDING_DEFAULTS = {
    gas_station: { w: 96, h: 64 },
    mechanic_shop: { w: 96, h: 64 },
    diner: { w: 80, h: 48 },
    motel: { w: 80, h: 48 },
    water_tower: { w: 48, h: 48 },
    shop: { w: 64, h: 48 },
    burger_dog: { w: 80, h: 48 },
  };
  const PROP_KEYS = ['cactus', 'rock'];
  const CAR_KEYS = ['car_comet', 'car_boulder', 'car_mosey', 'car_ridge',
    'car_sparkle', 'car_blaze', 'parked_car'];
  // trafficbrain renders exactly these four ai_ sprites (js/textures.js)
  const AI_KEYS = ['ai_comet', 'ai_boulder', 'ai_mosey', 'ai_ridge'];
  // keep a stray key selectable instead of silently resetting it to the first option
  const withCurrent = (list, cur) => (list.includes(cur) ? list : [cur, ...list]);

  // ---------------------------------------------------------- texture previews
  // Pure-canvas previews (no Phaser). Procedural building/prop art reuses the
  // draw* functions from js/textures.js; car art uses baked CAR_SPRITE_PIXELS.
  const PREVIEW_CACHE = new Map();
  function makeCanvasLocal(w, h) {
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    return c;
  }
  function decodeBakedSprite(key, w, h) {
    if (typeof CAR_SPRITE_PIXELS === 'undefined' || !CAR_SPRITE_PIXELS[key]) return null;
    const scale = (typeof CAR_SPRITE_SCALE === 'number' && CAR_SPRITE_SCALE > 0) ? CAR_SPRITE_SCALE : 1;
    const bin = atob(CAR_SPRITE_PIXELS[key]);
    const data = new Uint8ClampedArray(bin.length);
    for (let i = 0; i < bin.length; i++) data[i] = bin.charCodeAt(i);
    const cw = w * scale, ch = h * scale;
    const c = makeCanvasLocal(cw, ch);
    const cctx = c.getContext('2d');
    const img = cctx.createImageData(cw, ch);
    img.data.set(data);
    cctx.putImageData(img, 0, 0);
    return c;
  }
  function drawProcedural(key, w, h) {
    const c = makeCanvasLocal(w, h);
    const cctx = c.getContext('2d');
    cctx.imageSmoothingEnabled = false;
    const fn = {
      cactus: typeof drawCactus === 'function' ? drawCactus : null,
      rock: typeof drawRock === 'function' ? drawRock : null,
      gas_station: typeof drawGasStation === 'function' ? drawGasStation : null,
      mechanic_shop: typeof drawMechanic === 'function' ? drawMechanic : null,
      diner: typeof drawDiner === 'function' ? drawDiner : null,
      motel: typeof drawMotel === 'function' ? drawMotel : null,
      water_tower: typeof drawWaterTower === 'function' ? drawWaterTower : null,
      shop: typeof drawShop === 'function' ? drawShop : null,
      burger_dog: typeof drawBurgerDog === 'function' ? drawBurgerDog : null,
    }[key];
    if (fn) { fn(cctx, w, h); return c; }
    // generic fallback so unknown-but-placed keys still preview as a box
    cctx.fillStyle = '#7a8a9a';
    cctx.fillRect(0, 0, w, h);
    cctx.strokeStyle = '#333';
    cctx.strokeRect(0.5, 0.5, w - 1, h - 1);
    return c;
  }
  // Baked ramp-pad texture for the WYSIWYG canvas and the inspector preview
  // (§31): drawRampPad (js/textures.js, global via the same script tag) at
  // the game's bake size, at 2x so it stays crisp when the editor is zoomed
  // in. Cached — the pad never changes at runtime.
  let RAMP_PAD = null;
  function rampPadTexture() {
    if (RAMP_PAD !== null) return RAMP_PAD;
    RAMP_PAD = null;
    if (typeof drawRampPad !== 'function') return null;
    const w = RAMP_TEX.w, h = RAMP_TEX.h, s = 2;
    const canvas = makeCanvasLocal(w * s, h * s);
    const cctx = canvas.getContext('2d');
    cctx.scale(s, s);
    drawRampPad(cctx, w, h);
    RAMP_PAD = { canvas, w, h };
    return RAMP_PAD;
  }
  function previewFor(kind, key) {
    const cacheKey = kind + ':' + key;
    if (PREVIEW_CACHE.has(cacheKey)) return PREVIEW_CACHE.get(cacheKey);
    let canvas = null, w = 0, h = 0, label = key;
    if (kind === 'building') {
      const def = BUILDING_DEFAULTS[key] || { w: 64, h: 48 };
      w = def.w; h = def.h;
      canvas = drawProcedural(key, w, h);
      if (!canvas) {
        canvas = makeCanvasLocal(w, h);
        const cctx = canvas.getContext('2d');
        cctx.fillStyle = '#7a8a9a'; cctx.fillRect(0, 0, w, h);
        cctx.strokeStyle = '#333'; cctx.strokeRect(0.5, 0.5, w - 1, h - 1);
      }
      label = `${key} (${w}×${h})`;
    } else if (kind === 'prop') {
      w = 16; h = 16;
      canvas = drawProcedural(key, w, h) || makeCanvasLocal(w, h);
      label = `${key} (${w}×${h})`;
    } else if (kind === 'car') {
      const base = key === 'parked_car' ? 'parked_car' : key;
      const dims = key === 'car_blaze' ? [11, 36] : [22, 36];
      w = dims[0]; h = dims[1];
      canvas = decodeBakedSprite(base, w, h);
      if (!canvas) {
        // procedural fallback via drawCarShape when bake missing
        const scale = (typeof CAR_SPRITE_SCALE === 'number' && CAR_SPRITE_SCALE > 0) ? CAR_SPRITE_SCALE : 1;
        canvas = makeCanvasLocal(w * scale, h * scale);
        const cctx = canvas.getContext('2d');
        cctx.imageSmoothingEnabled = false;
        cctx.scale(scale, scale);
        const palette = { outline:'#2a2a2a', body:'#c04040', stripe:'#f0d8a8', window:'#3d5d6b', tire:'#1a1a1a', headlight:'#f8f0a0' };
        if (typeof drawCarShape === 'function') drawCarShape(cctx, w, h, palette, 'sedan');
        else { cctx.fillStyle = '#c04040'; cctx.fillRect(0,0,w,h); }
      }
      label = `${key} (${w}×${h})`;
    } else if (kind === 'spawn') {
      const dims = key === 'ai_blaze' ? [11, 36] : [22, 36];
      w = dims[0]; h = dims[1];
      const bakedKey = key; // ai_* keys exist in baked pixels
      canvas = decodeBakedSprite(bakedKey, w, h) || decodeBakedSprite('car_' + key.slice(3), w, h);
      if (!canvas) {
        canvas = makeCanvasLocal(w, h);
        const cctx = canvas.getContext('2d'); cctx.fillStyle = '#c08040'; cctx.fillRect(0,0,w,h);
      }
      label = `${key} (${w}×${h})`;
    } else if (kind === 'ramp') {
      // the corner-jump pad: the real baked art (js/textures.js drawRampPad),
      // same size the game bakes at
      w = RAMP_TEX.w; h = RAMP_TEX.h;
      const tex = rampPadTexture();
      canvas = tex ? tex.canvas : null;
      label = `ramp (${w}×${h})`;
    }
    const out = { canvas, w, h, label };
    PREVIEW_CACHE.set(cacheKey, out);
    return out;
  }
  function renderPreviewBox(container, kind, key) {
    if (!container) return;
    container.textContent = '';
    const info = previewFor(kind, key);
    if (info && info.canvas) {
      const thumb = makeCanvasLocal(Math.max(1, info.canvas.width), Math.max(1, info.canvas.height));
      const tctx = thumb.getContext('2d');
      tctx.imageSmoothingEnabled = false;
      tctx.drawImage(info.canvas, 0, 0);
      // scale down for UI
      const max = 56;
      const s = Math.min(1, max / Math.max(thumb.width, thumb.height));
      thumb.style.width = Math.round(thumb.width * s) + 'px';
      thumb.style.height = Math.round(thumb.height * s) + 'px';
      container.append(thumb);
    }
    const meta = document.createElement('div');
    meta.className = 'meta';
    meta.textContent = info ? info.label : key;
    container.append(meta);
  }
  // hover memo: the canvas redraws only when the hovered entity actually changes
  let hoverRef = null;
  let hoverSeen = false;

  // ------------------------------------------------------- undo / autosave
  // The doc is plain JSON, so a structuredClone snapshot per mutating gesture
  // is cheap and total: undo restores the whole document, not per-entity
  // deltas. past/future are capped so a long session can't leak memory.
  const HISTORY_CAP = 100;
  const DRAFT_KEY = 'lr-editor-draft';
  let autosaveTimer = null;

  // transient identity per entity object, so coalesced edit/nudge keys can't
  // merge changes to two different entities into one undo step
  const entityIds = new WeakMap();
  let nextEntityId = 1;
  function entityId(ref) {
    let id = entityIds.get(ref);
    if (id === undefined) { id = nextEntityId; nextEntityId += 1; entityIds.set(ref, id); }
    return id;
  }

  function snapshot(label, coalesceKey) {
    if (coalesceKey && state.coalesce === coalesceKey) return;
    state.coalesce = coalesceKey || null;
    state.history.past.push({ doc: structuredClone(state.doc), label: label || '' });
    if (state.history.past.length > HISTORY_CAP) state.history.past.shift();
    state.history.future.length = 0;
  }

  function resetHistory() {
    state.history.past.length = 0;
    state.history.future.length = 0;
    state.coalesce = null;
  }

  function undo() {
    const top = state.history.past.pop();
    if (!top) { setMsg('nothing to undo', 'var(--dim)'); return; }
    state.history.future.push({ doc: structuredClone(state.doc), label: top.label });
    state.doc = top.doc;
    state.coalesce = null;
    state.sel = null;
    state.sels = [];
    state.resize = null;
    state.edgeDrag = null;
    syncWorldInputs();
    renderProps();
    validate();
    draw();
    markDirty();
    setMsg(`undid: ${top.label || 'change'}`, '#9ad0e0');
  }

  function redo() {
    const top = state.history.future.pop();
    if (!top) { setMsg('nothing to redo', 'var(--dim)'); return; }
    state.history.past.push({ doc: structuredClone(state.doc), label: top.label });
    state.doc = top.doc;
    state.coalesce = null;
    state.sel = null;
    state.sels = [];
    state.resize = null;
    state.edgeDrag = null;
    syncWorldInputs();
    renderProps();
    validate();
    draw();
    markDirty();
    setMsg(`redid: ${top.label || 'change'}`, '#9ad0e0');
  }

  // A draft in localStorage keeps work across refreshes (the editor has no
  // server-side save slot); it is cleared once the map is saved or published.
  function scheduleAutosave() {
    if (autosaveTimer) clearTimeout(autosaveTimer);
    autosaveTimer = setTimeout(() => {
      autosaveTimer = null;
      try {
        localStorage.setItem(DRAFT_KEY, JSON.stringify({
          meta: state.meta, doc: state.doc, at: Date.now(),
        }));
      } catch { /* private mode / quota: the draft is a nicety, not a feature */ }
    }, 800);
  }

  function clearDraft() {
    if (autosaveTimer) clearTimeout(autosaveTimer);
    autosaveTimer = null;
    try { localStorage.removeItem(DRAFT_KEY); } catch { /* ignore */ }
  }

  function restoreDraft() {
    let raw = null;
    try { raw = localStorage.getItem(DRAFT_KEY); } catch { return false; }
    if (!raw) return false;
    let draft;
    try { draft = JSON.parse(raw); } catch { clearDraft(); return false; }
    if (!draft || !draft.doc || !draft.doc.world ||
        !Array.isArray(draft.doc.bands) || !Array.isArray(draft.doc.gates) ||
        !draft.doc.graph || !Array.isArray(draft.doc.graph.nodes)) {
      clearDraft();
      return false;
    }
    state.doc = draft.doc;
    // drafts saved before the ramps layer landed have no ramp list
    if (!Array.isArray(state.doc.ramps)) state.doc.ramps = [];
    const m = draft.meta && typeof draft.meta === 'object' ? draft.meta : {};
    state.meta = {
      id: String(m.id || ''), name: String(m.name || 'New Map'),
      author: String(m.author || ''),
      max: m.max != null ? String(m.max) : '',
      preview: /^#/.test(String(m.preview || '')) ? String(m.preview) : '#d4a56a',
    };
    syncMetaInputs();
    syncWorldInputs();
    return true;
  }

  // ------------------------------------------------------------- template
  // A minimal but immediately playable ring map: four ring bands, a four-node
  // patrol loop, a finish gate + checkpoint, a plaza fountain and one AI spawn.
  function newTemplate() {
    const W = 2400, H = 1600, wall = 120;
    const doc = {
      world: { width: W, height: H, wall },
      bands: [
        { band: 'left',   surface: 'asphalt', pad: false, size: 'main', x: 200,  y: 200,  w: 100, h: 1200 },
        { band: 'right',  surface: 'asphalt', pad: false, size: 'main', x: 2100, y: 200,  w: 100, h: 1200 },
        { band: 'top',    surface: 'asphalt', pad: false, size: 'main', x: 200,  y: 200,  w: 2000, h: 100 },
        { band: 'bottom', surface: 'asphalt', pad: false, size: 'main', x: 200,  y: 1300, w: 2000, h: 100 },
      ],
      gates: [
        { index: 0, kind: 'finish', x: 1200, y: 250 },
        { index: 1, kind: 'checkpoint', x: 2150, y: 800 },
      ],
      ramps: [],
      buildings: [], props: [], cars: [],
      services: {
        fountain: { x: 1200, y: 800, r: 130, label: 'FOUNTAIN PLAZA' },
      },
      graph: {
        nodes: [
          { name: 'n1', kind: 'junction', goal: '', x: 250,  y: 250 },
          { name: 'n2', kind: 'junction', goal: '', x: 2150, y: 250 },
          { name: 'n3', kind: 'junction', goal: '', x: 2150, y: 1350 },
          { name: 'n4', kind: 'junction', goal: '', x: 250,  y: 1350 },
        ],
        edges: [
          { from: 'n1', to: 'n2', through: true },
          { from: 'n2', to: 'n3', through: true },
          { from: 'n3', to: 'n4', through: true },
          { from: 'n4', to: 'n1', through: true },
        ],
      },
      spawns: [
        { key: 'ai_comet', name: 'Rex', x: 600, y: 250, heading: 0, cruise: 120, wp: 0 },
      ],
      fountain: { x: 1200, y: 800, r: 45 },
    };
    return doc;
  }

  // ------------------------------------------------------------ view maths
  function toScreen(wx, wy) {
    return { x: (wx - state.view.x) * state.view.scale, y: (wy - state.view.y) * state.view.scale };
  }
  function toWorld(sx, sy) {
    return { x: sx / state.view.scale + state.view.x, y: sy / state.view.scale + state.view.y };
  }
  function fitView() {
    // CSS px, not device px: draw() maps world→device px through scale*dpr
    // on a clientWidth*dpr backing store, so the visible world width is
    // clientWidth / scale — the dpr cancels. Dividing here would half-fit
    // the map on every HiDPI display.
    const cw = cv.clientWidth, ch = cv.clientHeight;
    const w = state.doc.world;
    const scale = Math.min(cw / (w.width + 200), ch / (w.height + 200));
    state.view.scale = scale;
    state.view.x = w.width / 2 - cw / (2 * scale);
    state.view.y = w.height / 2 - ch / (2 * scale);
    draw();
  }

  function resizeCanvas() {
    const dpr = window.devicePixelRatio || 1;
    cv.width = Math.max(1, Math.round(cv.clientWidth * dpr));
    cv.height = Math.max(1, Math.round(cv.clientHeight * dpr));
    draw();
  }

  // ---------------------------------------------------------------- colors
  const hex = (n) => '#' + (n >>> 0).toString(16).padStart(6, '0').slice(-6);
  function surfaceColor(name) {
    const s = ROAD_SURFACES[name];
    return s ? hex(s.minimap) : hex(ROAD_SURFACES.pavement.minimap);
  }

  // Engine options for the editor's marking render: the loop surface's dash
  // flag (the surface of the first 'top' band, as main.js reads ROAD.top) and
  // the plaza circle — the game's plazaR around the fountain point, only when
  // a fountain band holds it (main.js's plazaBand). `extra` folds in the
  // band-tool preview band so the options match the bands being computed.
  function editorEngineOpts(extra) {
    const bands = extra ? state.doc.bands.concat(extra) : state.doc.bands;
    const top = bands.find((b) => b.band === 'top');
    const loopSurf = ROAD_SURFACES[top && top.surface] || ROAD_SURFACES.asphalt;
    let plaza = null;
    const f = state.doc.fountain;
    if (f) {
      const holds = bands.some((b) => b.band === 'fountain' &&
        f.x >= b.x && f.x <= b.x + b.w && f.y >= b.y && f.y <= b.y + b.h);
      if (holds) plaza = { x: f.x, y: f.y, r: 150 };
    }
    // The doc's ramp strips cut the rim exactly like the committed map
    // (ping-fc8c66), so the editor shows the turnout mouths before saving.
    return { dash: !!loopSurf.dash, plaza,
             ramps: rampStripBoxes(state.doc.ramps || []) };
  }

  // ----------------------------------------------------------------- draw
  function draw() {
    const dpr = window.devicePixelRatio || 1;
    const scale = state.view.scale;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, cv.width, cv.height);
    ctx.fillStyle = '#14100c';
    ctx.fillRect(0, 0, cv.width, cv.height);
    // world transform: world px -> device px
    ctx.setTransform(scale * dpr, 0, 0, scale * dpr,
      -state.view.x * scale * dpr, -state.view.y * scale * dpr);

    const w = state.doc.world;
    const line = (px) => px / scale; // constant-on-screen width helper

    // ground: sand inside the world, canyon wall margin, void outside
    ctx.fillStyle = '#c2a878';
    ctx.fillRect(0, 0, w.width, w.height);
    ctx.fillStyle = '#6a5138';
    const wall = w.wall;
    ctx.fillRect(0, 0, w.width, wall);
    ctx.fillRect(0, w.height - wall, w.width, wall);
    ctx.fillRect(0, 0, wall, w.height);
    ctx.fillRect(w.width - wall, 0, wall, w.height);

    // grid (100 px, only when it would not turn into moiré)
    if (scale > 0.12) {
      ctx.strokeStyle = 'rgba(0,0,0,0.10)';
      ctx.lineWidth = line(1);
      ctx.beginPath();
      for (let x = 0; x <= w.width; x += 100) { ctx.moveTo(x, 0); ctx.lineTo(x, w.height); }
      for (let y = 0; y <= w.height; y += 100) { ctx.moveTo(0, y); ctx.lineTo(w.width, y); }
      ctx.stroke();
    }

    const doc = state.doc;

    // corner-jump ramp pads (§31 WYSIWYG): the real baked pad texture, at
    // world size and rotated by the angle field — drawn BEFORE the band block
    // so bands and road markings paint over it, the same stack main.js uses
    // (pad under asphalt, lines win every overlap).
    if (state.layers.ramps && state.showTextures) {
      const pad = rampPadTexture();
      if (pad) for (const r of doc.ramps) {
        ctx.save();
        ctx.translate(r.x, r.y);
        ctx.rotate(r.angle || 0);
        // RAMP_TEX anchor, not the middle: the turnout stub extends one-sided
        // toward the road, so the pad body stays under the entity (main.js
        // anchors the same way — WYSIWYG)
        ctx.drawImage(pad.canvas,
          -pad.w * RAMP_TEX.ax / RAMP_TEX.w, -pad.h * RAMP_TEX.ay / RAMP_TEX.h,
          pad.w, pad.h);
        ctx.restore();
      }
    }

    // road bands
    if (state.layers.bands) {
      // fills: committed bands, plus the band-tool preview rect when a drag
      // is live (the palette's surface, dimmed so the sand shows through)
      for (const b of doc.bands) {
        ctx.fillStyle = surfaceColor(b.surface);
        ctx.fillRect(b.x, b.y, b.w, b.h);
        ctx.strokeStyle = 'rgba(0,0,0,0.25)';
        ctx.lineWidth = line(1);
        ctx.strokeRect(b.x, b.y, b.w, b.h);
      }
      let prev = null;
      if (state.bandDrag) {
        const g = bandDragRect(state.bandDrag);
        prev = {
          band: $('bandName').value,
          surface: $('bandSurface').value,
          pad: $('bandPad').checked,
          dir: $('bandDir').value,
          x: g.x, y: g.y, w: g.w, h: g.h,
        };
        ctx.globalAlpha = 0.8;
        ctx.fillStyle = surfaceColor(prev.surface);
        ctx.fillRect(g.x, g.y, g.w, g.h);
        ctx.globalAlpha = 1;
      }

      // Markings straight off the generic engine (js/roadlines.js) — the same
      // geometry main.js paints and gate-snap reads — so the editor shows
      // exactly what the committed map will look like, the preview band
      // included. Spandrel/cut corner fills and the plaza circle are renderer
      // dressing and stay out of the editor.
      const engBands = prev ? doc.bands.concat(prev) : doc.bands;
      const eng = RoadLines.compute(engBands, editorEngineOpts(prev));
      const topBand = engBands.find((b) => b.band === 'top');
      const loopSurf = ROAD_SURFACES[topBand && topBand.surface] || ROAD_SURFACES.asphalt;
      const strokeElems = (elems) => {
        ctx.beginPath();
        for (const e of elems) {
          if (e.kind === 'seg') {
            ctx.moveTo(e.a[0], e.a[1]);
            ctx.lineTo(e.b[0], e.b[1]);
          } else {
            // step to the arc's start point so the sub-path stays continuous
            ctx.moveTo(e.cx + Math.cos(e.a0) * e.r, e.cy + Math.sin(e.a0) * e.r);
            ctx.arc(e.cx, e.cy, e.r, e.a0, e.a1, false);
          }
        }
        ctx.stroke();
      };
      ctx.strokeStyle = hex(loopSurf.line);
      ctx.lineWidth = line(2);
      strokeElems(eng.outer);
      strokeElems(eng.rim);
      if (loopSurf.dash && eng.dashes.length) {
        ctx.strokeStyle = hex(loopSurf.dash);
        ctx.globalAlpha = 0.9;
        ctx.beginPath();
        for (const d of eng.dashes) { ctx.moveTo(d.ax, d.ay); ctx.lineTo(d.bx, d.by); }
        ctx.stroke();
        ctx.globalAlpha = 1;
      }
      for (const s of eng.sides) {
        const surf = ROAD_SURFACES[engBands[s.bandIndex].surface] || ROAD_SURFACES.pavement;
        ctx.strokeStyle = hex(surf.line);
        ctx.lineWidth = line(2);
        ctx.beginPath();
        ctx.moveTo(s.ax, s.ay);
        ctx.lineTo(s.bx, s.by);
        ctx.stroke();
      }

      // the live drag's outline on top: the snapped rect the commit produces
      if (state.bandDrag) {
        const g = bandDragRect(state.bandDrag);
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = line(2);
        ctx.setLineDash([line(8), line(6)]);
        ctx.strokeRect(g.x, g.y, g.w, g.h);
        ctx.setLineDash([]);
      }
    }

    // buildings / props / cars (decor carried through round-trips)
    if (state.layers.decor) {
      for (const b of doc.buildings) {
        const info = state.showTextures ? previewFor('building', b.key) : null;
        if (info && info.canvas) {
          ctx.drawImage(info.canvas, b.x - b.w / 2, b.y - b.h / 2, b.w, b.h);
        } else {
          ctx.fillStyle = '#7a8a9a';
          ctx.fillRect(b.x - b.w / 2, b.y - b.h / 2, b.w, b.h);
        }
        ctx.strokeStyle = 'rgba(0,0,0,0.35)';
        ctx.lineWidth = line(1);
        ctx.strokeRect(b.x - b.w / 2, b.y - b.h / 2, b.w, b.h);
      }
      for (const p of doc.props) {
        const info = state.showTextures ? previewFor('prop', p.key) : null;
        if (info && info.canvas) {
          ctx.drawImage(info.canvas, p.x - info.w / 2, p.y - info.h / 2, info.w, info.h);
        } else {
          ctx.fillStyle = '#6a8a4a';
          ctx.beginPath(); ctx.arc(p.x, p.y, line(7), 0, Math.PI * 2); ctx.fill();
        }
      }
      for (const c of doc.cars) {
        const info = state.showTextures ? previewFor('car', c.key) : null;
        ctx.save();
        ctx.translate(c.x, c.y);
        ctx.rotate(c.rotation || 0);
        if (info && info.canvas) {
          ctx.drawImage(info.canvas, -info.w / 2, -info.h / 2, info.w, info.h);
        } else {
          ctx.fillStyle = '#c04040';
          ctx.fillRect(-line(9), -line(5), line(18), line(10));
        }
        ctx.restore();
      }
    }

    // services (interaction radii)
    if (state.layers.services) {
      for (const kind of Object.keys(doc.services)) {
        const s = doc.services[kind];
        ctx.strokeStyle = 'rgba(74,168,192,0.7)';
        ctx.lineWidth = line(1.5);
        ctx.setLineDash([line(8), line(8)]);
        ctx.beginPath(); ctx.arc(s.x, s.y, s.r || 64, 0, Math.PI * 2); ctx.stroke();
        ctx.setLineDash([]);
        ctx.fillStyle = '#4aa8c0';
        ctx.beginPath(); ctx.arc(s.x, s.y, line(7), 0, Math.PI * 2); ctx.fill();
      }
      if (doc.fountain) {
        ctx.fillStyle = '#60a0c0';
        ctx.beginPath(); ctx.arc(doc.fountain.x, doc.fountain.y, doc.fountain.r, 0, Math.PI * 2); ctx.fill();
      }
    }

    // road graph: edges first (under nodes)
    const byName = {};
    for (const n of doc.graph.nodes) byName[n.name] = n;
    let compiled = null;
    if (state.showAiPath) {
      const check = RoadGraph.validate(doc.graph);
      if (check.ok) { try { compiled = RoadGraph.compile(doc.graph); } catch { compiled = null; } }
    }
    if (state.layers.graph) for (const e of doc.graph.edges) {
      const a = byName[e.from], b = byName[e.to];
      if (!a || !b) continue;
      const isSel = state.sel && state.sel.kind === 'edge' && state.sel.ref === e;
      ctx.strokeStyle = isSel ? '#ffffff' : (e.through ? '#c0c040' : '#9a9a8a');
      ctx.lineWidth = line(e.through ? 3 : 1.5);
      ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
      // arrowhead at 70% along the edge
      const t = 0.7;
      const px = a.x + (b.x - a.x) * t, py = a.y + (b.y - a.y) * t;
      const ang = Math.atan2(b.y - a.y, b.x - a.x);
      const hs = line(7);
      ctx.fillStyle = ctx.strokeStyle;
      ctx.beginPath();
      ctx.moveTo(px + Math.cos(ang) * hs, py + Math.sin(ang) * hs);
      ctx.lineTo(px + Math.cos(ang + 2.5) * hs, py + Math.sin(ang + 2.5) * hs);
      ctx.lineTo(px + Math.cos(ang - 2.5) * hs, py + Math.sin(ang - 2.5) * hs);
      ctx.closePath(); ctx.fill();
    }

    // AI driving path overlay: compiled through-loop order + spawn attachments
    if (state.layers.graph && compiled && compiled.nodes && compiled.nodes.length) {
      ctx.save();
      ctx.strokeStyle = 'rgba(80, 220, 140, 0.85)';
      ctx.lineWidth = line(4);
      ctx.setLineDash([line(10), line(8)]);
      ctx.beginPath();
      for (let i = 0; i < compiled.nodes.length; i++) {
        const n = compiled.nodes[i];
        if (i === 0) ctx.moveTo(n.x, n.y); else ctx.lineTo(n.x, n.y);
      }
      ctx.closePath();
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = 'rgba(80, 220, 140, 0.95)';
      ctx.font = `bold ${12 / scale}px ui-monospace, monospace`;
      for (let i = 0; i < compiled.nodes.length; i++) {
        const n = compiled.nodes[i];
        ctx.fillStyle = '#111';
        ctx.beginPath(); ctx.arc(n.x, n.y, line(10), 0, Math.PI * 2); ctx.fill();
        ctx.strokeStyle = 'rgba(80,220,140,0.95)';
        ctx.lineWidth = line(1.5);
        ctx.stroke();
        ctx.fillStyle = '#7ff0b0';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(String(i), n.x, n.y);
      }
      // spawn -> nearest/wp node link
      for (const s of doc.spawns) {
        const idx = (Number.isInteger(s.wp) && s.wp >= 0 && s.wp < compiled.nodes.length)
          ? s.wp : compiled.nearestIdx(s.x, s.y);
        const n = compiled.nodes[idx];
        if (!n) continue;
        ctx.strokeStyle = 'rgba(255,180,90,0.8)';
        ctx.lineWidth = line(1.5);
        ctx.setLineDash([line(5), line(5)]);
        ctx.beginPath(); ctx.moveTo(s.x, s.y); ctx.lineTo(n.x, n.y); ctx.stroke();
        ctx.setLineDash([]);
        ctx.fillStyle = 'rgba(255,180,90,0.9)';
        ctx.beginPath(); ctx.arc(n.x, n.y, line(3), 0, Math.PI * 2); ctx.fill();
      }
      ctx.restore();
    }
    if (state.layers.graph) for (const n of doc.graph.nodes) {
      const isSel = state.sel && state.sel.kind === 'node' && state.sel.ref === n;
      ctx.beginPath();
      ctx.arc(n.x, n.y, line(8), 0, Math.PI * 2);
      if (n.kind === 'service') {
        ctx.fillStyle = '#1a1410';
        ctx.fill();
        ctx.strokeStyle = isSel ? '#ffffff' : '#8a4ac0';
        ctx.lineWidth = line(2.5);
        ctx.stroke();
      } else {
        ctx.fillStyle = isSel ? '#ffffff' : '#8a4ac0';
        ctx.fill();
      }
    }

    // traffic spawns
    if (state.layers.spawns) for (const s of doc.spawns) {
      const isSel = state.sel && state.sel.kind === 'spawn' && state.sel.ref === s;
      ctx.fillStyle = isSel ? '#ffffff' : '#c08040';
      ctx.beginPath(); ctx.arc(s.x, s.y, line(7), 0, Math.PI * 2); ctx.fill();
      ctx.strokeStyle = '#c08040';
      ctx.lineWidth = line(1.5);
      ctx.beginPath();
      ctx.moveTo(s.x, s.y);
      ctx.lineTo(s.x + Math.cos(s.heading || 0) * line(16), s.y + Math.sin(s.heading || 0) * line(16));
      ctx.stroke();
    }

    // corner-jump ramps (§6.4, §27 rework, §31 WYSIWYG): with textures on the
    // pad is already drawn as its real texture under the bands (see the ramp
    // loop above draw()), so only the selection highlight rides on top here.
    // With textures off the marker stays compact like the other point
    // entities (asphalt-tinted, tilted to match the strip's axis).
    if (state.layers.ramps) for (const r of doc.ramps) {
      const isSel = state.sel && state.sel.kind === 'ramp' && state.sel.ref === r;
      const ra = r.angle || 0;
      if (state.showTextures) {
        if (!isSel) continue;
        ctx.save();
        ctx.translate(r.x, r.y);
        ctx.rotate(ra);
        ctx.strokeStyle = '#e8c34a';
        ctx.lineWidth = line(2);
        ctx.setLineDash([line(6), line(4)]);
        ctx.strokeRect(-60, -50, 120, 100);
        ctx.setLineDash([]);
        ctx.restore();
        continue;
      }
      ctx.fillStyle = isSel ? '#e8c34a' : '#5a5a60';
      ctx.beginPath();
      ctx.ellipse(r.x, r.y, line(12), line(7), ra, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = '#3f3f45';
      ctx.lineWidth = line(1.5);
      ctx.stroke();
      ctx.strokeStyle = '#74747a';
      ctx.lineWidth = line(1);
      ctx.beginPath();
      ctx.ellipse(r.x, r.y, line(7), line(4), ra, 0, Math.PI * 2);
      ctx.stroke();
    }

    // gates: diamonds, index label, finish flagged — plus the snapped
    // gantry preview. The game derives every line from the gate point alone
    // (js/gate-snap.js), so the preview shows exactly where a placed point
    // lands: the line on the white edge paths, post dots on their sand side,
    // crossbar hoisted above. Placement stays point-only — the geometry is
    // never stored, only drawn.
    if (state.layers.gates) {
      const ringB = (n) => doc.bands.find((b) => b.band === n);
      const snapRoad = {
        top: ringB('top'), bottom: ringB('bottom'),
        left: ringB('left'), right: ringB('right'),
      };
      if (snapRoad.top && snapRoad.bottom && snapRoad.left && snapRoad.right) {
        const snap = GateSnap.all(
          doc.gates, snapRoad,
          doc.bands.filter((b) => b.band === 'driveway'),
          doc.bands.filter((b) => b.band === 'fountain'),
          rampStripBoxes(doc.ramps || []),
        );
        const posts = gatePostsFor(snap, snapRoad);
        for (let i = 0; i < snap.length; i++) {
          const ln = snap[i];
          const isFinish = doc.gates[i].kind === 'finish';
          ctx.strokeStyle = isFinish ? '#f2ead0' : '#e8c34a';
          ctx.lineWidth = line(isFinish ? 2 : 1.5);
          ctx.beginPath();
          ctx.moveTo(ln.x1, ln.y1);
          ctx.lineTo(ln.x2, ln.y2);
          ctx.stroke();
          const p1 = posts[i * 2], p2 = posts[i * 2 + 1];
          if (p1 && p2) {
            ctx.strokeStyle = '#3d2c22';
            ctx.lineWidth = line(2.5);
            ctx.beginPath();
            ctx.moveTo(p1.x, p1.y - 6);
            ctx.lineTo(p2.x, p2.y - 6);
            ctx.stroke();
            ctx.fillStyle = '#3d2c22';
            for (const p of [p1, p2]) {
              ctx.beginPath();
              ctx.arc(p.x, p.y, p.r * 0.8, 0, Math.PI * 2);
              ctx.fill();
            }
          }
        }
      }
      for (const g of doc.gates) {
        const isSel = state.sel && state.sel.kind === 'gate' && state.sel.ref === g;
        const s = line(11);
        ctx.fillStyle = isSel ? '#ffffff' : (g.kind === 'finish' ? '#f2ead0' : '#e8c34a');
        ctx.beginPath();
        ctx.moveTo(g.x, g.y - s); ctx.lineTo(g.x + s, g.y);
        ctx.lineTo(g.x, g.y + s); ctx.lineTo(g.x - s, g.y);
        ctx.closePath(); ctx.fill();
        ctx.strokeStyle = '#7a5a1a';
        ctx.lineWidth = line(1.5);
        ctx.stroke();
      }
    }

    // hover affordance: with Select, outline what a click would grab
    if (state.tool === 'select' && !state.drag && !state.resize &&
        !state.edgeDrag && !state.bandDrag && !state.pan) {
      const hov = hitTest(state.hover.x, state.hover.y);
      if (hov && !(state.sel && hov.ref === state.sel.ref)) drawHover(hov);
    }

    // selection highlight
    for (const s of selectedList()) drawSelection(s);

    // resize + edge-endpoint handles (Select tool only)
    if (state.tool === 'select' && !state.drag && !state.resize && !state.pan) {
      drawHandles(dpr);
    }

    // pending edge + band rubber band (screen-space-free: world space)
    if (state.edgeFrom) {
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = line(2);
      ctx.setLineDash([line(8), line(6)]);
      ctx.beginPath();
      ctx.moveTo(state.edgeFrom.x, state.edgeFrom.y);
      ctx.lineTo(state.hover.x, state.hover.y);
      ctx.stroke();
      ctx.setLineDash([]);
    }
    if (state.edgeDrag && state.edgeDrag.wx != null) {
      const e = state.edgeDrag.edge;
      const byName = {};
      for (const n of doc.graph.nodes) byName[n.name] = n;
      const fixed = byName[e.from === state.edgeDrag.end ? e.to : e.from];
      if (fixed) {
        ctx.strokeStyle = '#d4a56a';
        ctx.lineWidth = line(2);
        ctx.setLineDash([line(8), line(6)]);
        ctx.beginPath();
        ctx.moveTo(fixed.x, fixed.y);
        ctx.lineTo(state.edgeDrag.wx, state.edgeDrag.wy);
        ctx.stroke();
        ctx.setLineDash([]);
      }
    }
    if (state.marquee) {
      const m = state.marquee;
      const x = Math.min(m.x0,m.x1), y = Math.min(m.y0,m.y1), w = Math.abs(m.x1-m.x0), h = Math.abs(m.y1-m.y0);
      ctx.fillStyle = 'rgba(212,165,106,0.12)';
      ctx.fillRect(x, y, w, h);
      ctx.strokeStyle = '#d4a56a';
      ctx.lineWidth = line(1.5);
      ctx.setLineDash([line(6), line(4)]);
      ctx.strokeRect(x, y, w, h);
      ctx.setLineDash([]);
    }

    // on-canvas error/warn markers (click issue list to focus; markers show where)
    for (const issue of state.issues) {
      const t = issue.target;
      if (!t || !t.ref) continue;
      const r = t.ref;
      let x = r.x, y = r.y;
      if (t.kind === 'edge') {
        const byNameE = {};
        for (const n of doc.graph.nodes) byNameE[n.name] = n;
        const a = byNameE[r.from], b = byNameE[r.to];
        if (!a || !b) continue;
        x = (a.x + b.x) / 2; y = (a.y + b.y) / 2;
      }
      if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
      ctx.save();
      ctx.strokeStyle = issue.level === 'error' ? 'rgba(255,80,70,0.95)' : 'rgba(255,210,80,0.9)';
      ctx.lineWidth = line(2);
      ctx.beginPath(); ctx.arc(x, y, line(13), 0, Math.PI * 2); ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(x - line(6), y - line(6)); ctx.lineTo(x + line(6), y + line(6));
      ctx.moveTo(x + line(6), y - line(6)); ctx.lineTo(x - line(6), y + line(6));
      ctx.stroke();
      ctx.restore();
    }

    // labels in screen space (constant size at any zoom)
    if (state.labels) drawLabels(dpr);

    ctx.setTransform(1, 0, 0, 1, 0, 0);
  }

  function drawSelection(sel) {
    const line = (px) => px / state.view.scale;
    const pad = line(6);
    const r = sel.ref;
    const isPrimary = state.sel && state.sel.ref === sel.ref;
    ctx.strokeStyle = isPrimary ? '#ffffff' : '#ffd070';
    ctx.lineWidth = line(isPrimary ? 2 : 1.5);
    ctx.setLineDash([line(6), line(4)]);
    if (sel.kind === 'band') {
      ctx.strokeRect(r.x - pad, r.y - pad, r.w + pad * 2, r.h + pad * 2);
    } else if (sel.kind === 'building') {
      ctx.strokeRect(r.x - r.w / 2 - pad, r.y - r.h / 2 - pad, r.w + pad * 2, r.h + pad * 2);
    } else if (sel.kind === 'service') {
      ctx.beginPath(); ctx.arc(r.x, r.y, (r.r || 64) + pad, 0, Math.PI * 2); ctx.stroke();
    } else if (sel.kind === 'edge') {
      const byName = {};
      for (const n of state.doc.graph.nodes) byName[n.name] = n;
      const a = byName[r.from], b = byName[r.to];
      if (a && b) { ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke(); }
    } else if (sel.kind === 'ramp') {
      // the mound marker is an angled ellipse, so the selection ring follows it
      ctx.beginPath();
      ctx.ellipse(r.x, r.y, line(13) + pad, line(11) + pad, r.angle || 0, 0, Math.PI * 2);
      ctx.stroke();
    } else if (sel.kind === 'fountain' || sel.kind === 'node' || sel.kind === 'spawn' ||
               sel.kind === 'prop' || sel.kind === 'car' || sel.kind === 'gate') {
      ctx.beginPath(); ctx.arc(r.x, r.y, line(16) + pad, 0, Math.PI * 2); ctx.stroke();
    }
    ctx.setLineDash([]);
  }

  function drawLabels(dpr) {
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.font = '11px "Segoe UI", sans-serif';
    ctx.textAlign = 'center';
    const label = (text, wx, wy, color) => {
      const p = toScreen(wx, wy);
      ctx.fillStyle = 'rgba(20,16,12,0.75)';
      const wdt = ctx.measureText(text).width;
      ctx.fillRect(p.x - wdt / 2 - 3, p.y - 16, wdt + 6, 13);
      ctx.fillStyle = color;
      ctx.fillText(text, p.x, p.y - 6);
    };
    const doc = state.doc;
    for (const g of doc.gates) {
      label(`G${g.index}${g.kind === 'finish' ? ' ✓' : ''}`, g.x, g.y, '#e8c34a');
    }
    for (const n of doc.graph.nodes) {
      label(n.name + (n.kind === 'service' ? ` (${n.goal || '?'})` : ''), n.x, n.y, '#c8a0e8');
    }
    for (const s of doc.spawns) label(s.name || s.key, s.x, s.y, '#e8b080');
    for (const b of doc.buildings) if (b.label) label(b.label, b.x, b.y, '#c8d4e0');
    for (const kind of Object.keys(doc.services)) {
      const s = doc.services[kind];
      label(kind.toUpperCase(), s.x, s.y, '#9ad0e0');
    }
  }

  // ------------------------------------------------------------- hit test
  function hitTest(wx, wy) {
    const tol = 10 / state.view.scale;
    const near = (x, y) => Math.hypot(wx - x, wy - y) <= tol + 4;
    const doc = state.doc;
    // point entities first (topmost by draw order, reversed)
    if (state.layers.gates) for (const g of doc.gates) if (near(g.x, g.y)) return { kind: 'gate', ref: g };
    if (state.layers.ramps) for (const r of doc.ramps) if (near(r.x, r.y)) return { kind: 'ramp', ref: r };
    if (state.layers.graph) for (const n of doc.graph.nodes) if (near(n.x, n.y)) return { kind: 'node', ref: n };
    if (state.layers.spawns) for (const s of doc.spawns) if (near(s.x, s.y)) return { kind: 'spawn', ref: s };
    if (state.layers.services) for (const kind of Object.keys(doc.services)) {
      const s = doc.services[kind];
      if (near(s.x, s.y)) return { kind: 'service', ref: s, key: kind };
    }
    if (state.layers.services && doc.fountain && near(doc.fountain.x, doc.fountain.y)) return { kind: 'fountain', ref: doc.fountain };
    if (state.layers.decor) for (const p of doc.props) if (near(p.x, p.y)) return { kind: 'prop', ref: p };
    if (state.layers.decor) for (const c of doc.cars) if (near(c.x, c.y)) return { kind: 'car', ref: c };
    // rectangles
    if (state.layers.decor) for (const b of doc.buildings) {
      if (wx >= b.x - b.w / 2 - tol && wx <= b.x + b.w / 2 + tol &&
          wy >= b.y - b.h / 2 - tol && wy <= b.y + b.h / 2 + tol) {
        return { kind: 'building', ref: b };
      }
    }
    // edges (point-to-segment)
    if (state.layers.graph) {
      const byName = {};
      for (const n of doc.graph.nodes) byName[n.name] = n;
      for (const e of doc.graph.edges) {
        const a = byName[e.from], b = byName[e.to];
        if (!a || !b) continue;
        if (distToSegment(wx, wy, a.x, a.y, b.x, b.y) <= tol + 3) return { kind: 'edge', ref: e };
      }
    }
    if (state.layers.bands) for (const band of doc.bands) {
      if (wx >= band.x && wx <= band.x + band.w && wy >= band.y && wy <= band.y + band.h) {
        return { kind: 'band', ref: band };
      }
    }
    return null;
  }

  function distToSegment(px, py, x1, y1, x2, y2) {
    const dx = x2 - x1, dy = y2 - y1;
    const len2 = dx * dx + dy * dy;
    let t = len2 ? ((px - x1) * dx + (py - y1) * dy) / len2 : 0;
    t = Math.max(0, Math.min(1, t));
    return Math.hypot(px - (x1 + dx * t), py - (y1 + dy * t));
  }

  function normRect(d) {
    return {
      x: Math.min(d.x0, d.x1), y: Math.min(d.y0, d.y1),
      w: Math.abs(d.x1 - d.x0), h: Math.abs(d.y1 - d.y0),
    };
  }

  // Cross-axis lock for a sized band: { axis, size } when one of the band's
  // dimensions is a standard road width — the axis holding it is the width
  // (locked while resizing), the other is the length (free). dir picks the
  // axis when set; a square band with no dir has no width, so it resizes
  // freely (and lands back on a standard width as soon as one dimension
  // stretches). null for custom widths — those resize freely, as before.
  function sizeLockFor(r) {
    const wStd = r.w === ROAD_SIZES.main || r.w === ROAD_SIZES.service;
    const hStd = r.h === ROAD_SIZES.main || r.h === ROAD_SIZES.service;
    if (r.dir === 'h') return hStd ? { axis: 'h', size: r.h } : null;
    if (r.dir === 'v') return wStd ? { axis: 'w', size: r.w } : null;
    if (wStd && !hStd) return { axis: 'w', size: r.w };
    if (hStd && !wStd) return { axis: 'h', size: r.h };
    return null;
  }

  // The band the band tool's live drag would commit: the cross axis is locked
  // to the palette's road size and centred on the cursor's line (cursor =
  // centreline), the length follows the drag and is at least one size long;
  // a bare click — no grid cell crossed — places one size×size tile centred
  // on the snapped click point.
  function bandDragRect(d) {
    const size = ROAD_SIZES[$('bandSize').value] || ROAD_SIZES.main;
    const dx = d.x1 - d.x0, dy = d.y1 - d.y0;
    if (Math.abs(dx) < SNAP && Math.abs(dy) < SNAP) {
      const cx = snap(d.x0), cy = snap(d.y0);
      return { x: cx - size / 2, y: cy - size / 2, w: size, h: size };
    }
    if (Math.abs(dx) >= Math.abs(dy)) {
      const x = Math.min(d.x0, d.x1);
      const w = Math.max(Math.abs(dx), size);
      const cy = snap(d.y1);
      return { x, y: cy - size / 2, w, h: size };
    }
    const y = Math.min(d.y0, d.y1);
    const h = Math.max(Math.abs(dy), size);
    const cx = snap(d.x1);
    return { x: cx - size / 2, y, w: size, h };
  }

  // Setting a band's size re-sizes it to that standard width: a square band
  // stays square (both dimensions), a road segment's cross axis changes
  // around the top-left anchor (the band convention), the axis picked by dir,
  // else by geometry. 'custom' only relabels — the w/h inputs stay the truth.
  function setBandSize(r, v) {
    r.size = v;
    const s = ROAD_SIZES[v];
    if (!s) return;
    if (r.w === r.h) { r.w = s; r.h = s; return; }
    const horiz = r.dir === 'h' || (r.dir !== 'v' && r.w > r.h);
    if (horiz) r.h = s; else r.w = s;
  }

  // ------------------------------------------- selection handles (resize, reroute)
  // Bands are top-left anchored, buildings centre anchored; both resize from
  // eight on-screen handles. A selected edge gets endpoint handles instead —
  // dragging one re-routes the edge onto whichever node it lands on.
  const RESIZE_CURSORS = {
    nw: 'nwse-resize', se: 'nwse-resize',
    ne: 'nesw-resize', sw: 'nesw-resize',
    n: 'ns-resize', s: 'ns-resize',
    w: 'ew-resize', e: 'ew-resize',
  };
  const HANDLE_MIN = 10;

  function boundsOf(sel) {
    const r = sel.ref;
    if (sel.kind === 'building') {
      return { left: r.x - r.w / 2, top: r.y - r.h / 2, right: r.x + r.w / 2, bottom: r.y + r.h / 2 };
    }
    return { left: r.x, top: r.y, right: r.x + r.w, bottom: r.y + r.h };
  }

  function handlePositions(sel) {
    const b = boundsOf(sel);
    const mx = (b.left + b.right) / 2, my = (b.top + b.bottom) / 2;
    const all = [
      ['nw', b.left, b.top], ['n', mx, b.top], ['ne', b.right, b.top],
      ['w', b.left, my], ['e', b.right, my],
      ['sw', b.left, b.bottom], ['s', mx, b.bottom], ['se', b.right, b.bottom],
    ];
    // a sized band locks its cross axis: only the length-axis handles are
    // offered, so a handle that would drag nothing never appears
    if (sel.kind === 'band') {
      const lock = sizeLockFor(sel.ref);
      if (lock) {
        const len = lock.axis === 'h' ? ['w', 'e'] : ['n', 's'];
        return all.filter(([name]) => len.some((L) => name.includes(L)));
      }
    }
    return all;
  }

  // what a Select-tool click on a handle would start; handles sit on top of
  // plain hit testing (the edge-end tolerance is smaller than the node's, so
  // a plain click that misses the handle still selects the node)
  function handleHit(wx, wy) {
    const sel = state.sel;
    if (!sel || state.tool !== 'select') return null;
    const tol = 8 / state.view.scale + 2;
    if (sel.kind === 'band' || sel.kind === 'building') {
      for (const [name, hx, hy] of handlePositions(sel)) {
        if (Math.hypot(wx - hx, wy - hy) <= tol) return { type: 'resize', handle: name };
      }
      return null;
    }
    if (sel.kind === 'edge') {
      const byName = {};
      for (const n of state.doc.graph.nodes) byName[n.name] = n;
      for (const end of ['from', 'to']) {
        const n = byName[sel.ref[end]];
        if (n && Math.hypot(wx - n.x, wy - n.y) <= tol) return { type: 'edge-end', end };
      }
    }
    return null;
  }

  function applyResize(rs, wx, wy) {
    const o = rs.orig;
    let left = o.left, top = o.top, right = o.right, bottom = o.bottom;
    const h = rs.handle;
    if (h.includes('w')) left = snap(wx);
    if (h.includes('e')) right = snap(wx);
    if (h.includes('n')) top = snap(wy);
    if (h.includes('s')) bottom = snap(wy);
    if (right - left < HANDLE_MIN) {
      if (h.includes('w')) left = right - HANDLE_MIN; else right = left + HANDLE_MIN;
    }
    if (bottom - top < HANDLE_MIN) {
      if (h.includes('n')) top = bottom - HANDLE_MIN; else bottom = top + HANDLE_MIN;
    }
    const r = rs.sel.ref;
    if (rs.sel.kind === 'band') {
      const lock = sizeLockFor(r);
      if (lock) {
        // sized band: only the length axis changes — restore the cross span
        // to its original (standard-width) position. The handles offered for
        // a locked band only drag the length axis; this also strips the cross
        // component a corner handle would otherwise leak in.
        if (lock.axis === 'h') { top = o.top; bottom = o.bottom; }
        else { left = o.left; right = o.right; }
      }
      r.x = left; r.y = top; r.w = right - left; r.h = bottom - top;
    } else {
      r.w = right - left;
      r.h = bottom - top;
      r.x = (left + right) / 2;
      r.y = (top + bottom) / 2;
    }
  }

  function drawHover(hov) {
    const line = (px) => px / state.view.scale;
    const pad = line(4);
    ctx.strokeStyle = 'rgba(212, 165, 106, 0.85)';
    ctx.lineWidth = line(1.5);
    const r = hov.ref;
    if (hov.kind === 'band') {
      ctx.strokeRect(r.x - pad, r.y - pad, r.w + pad * 2, r.h + pad * 2);
    } else if (hov.kind === 'building') {
      ctx.strokeRect(r.x - r.w / 2 - pad, r.y - r.h / 2 - pad, r.w + pad * 2, r.h + pad * 2);
    } else if (hov.kind === 'service') {
      ctx.beginPath(); ctx.arc(r.x, r.y, (r.r || 64) + pad, 0, Math.PI * 2); ctx.stroke();
    } else if (hov.kind === 'edge') {
      const byName = {};
      for (const n of state.doc.graph.nodes) byName[n.name] = n;
      const a = byName[r.from], b = byName[r.to];
      if (a && b) { ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke(); }
    } else if (hov.kind === 'ramp') {
      ctx.beginPath();
      ctx.ellipse(r.x, r.y, line(13) + pad, line(11) + pad, 0, 0, Math.PI * 2);
      ctx.stroke();
    } else if (typeof r.x === 'number') {
      ctx.beginPath(); ctx.arc(r.x, r.y, line(14) + pad, 0, Math.PI * 2); ctx.stroke();
    }
  }

  function drawHandles(dpr) {
    const sel = state.sel;
    if (!sel) return;
    const hs = 5.5; // half-size, screen px
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    if (sel.kind === 'band' || sel.kind === 'building') {
      for (const [, hx, hy] of handlePositions(sel)) {
        const p = toScreen(hx, hy);
        ctx.fillStyle = '#1a1410';
        ctx.fillRect(p.x - hs, p.y - hs, hs * 2, hs * 2);
        ctx.strokeStyle = '#d4a56a';
        ctx.lineWidth = 1.5;
        ctx.strokeRect(p.x - hs, p.y - hs, hs * 2, hs * 2);
      }
    } else if (sel.kind === 'edge') {
      const byName = {};
      for (const n of state.doc.graph.nodes) byName[n.name] = n;
      for (const end of ['from', 'to']) {
        const n = byName[sel.ref[end]];
        if (!n) continue;
        const p = toScreen(n.x, n.y);
        ctx.beginPath();
        ctx.arc(p.x, p.y, hs + 1.5, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(26, 20, 16, 0.9)';
        ctx.fill();
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 2;
        ctx.stroke();
      }
    }
    ctx.setTransform(1, 0, 0, 1, 0, 0);
  }

  // ---------------------------------------------------------------- tools
  function sameSel(a, b) {
    return !!(a && b && a.kind === b.kind && a.ref === b.ref && (a.key || null) === (b.key || null));
  }
  function setSelection(sel, additive = false) {
    if (!sel) { state.sel = null; state.sels = []; return; }
    if (!additive) { state.sel = sel; state.sels = [sel]; return; }
    const idx = state.sels.findIndex((s) => sameSel(s, sel));
    if (idx >= 0) {
      state.sels.splice(idx, 1);
      state.sel = state.sels[state.sels.length - 1] || null;
    } else {
      state.sels.push(sel);
      setSelection(sel);
    }
  }
  function selectedList() { return state.sels.length ? state.sels : (state.sel ? [state.sel] : []); }
  function isSelected(ref) { return selectedList().some((s) => s.ref === ref); }
  function primarySel() { return state.sel; }

  function setTool(tool) {
    state.tool = tool;
    state.edgeFrom = null;
    for (const btn of document.querySelectorAll('#palette .tool')) {
      btn.classList.toggle('active', btn.dataset.tool === tool);
    }
    $('bandOpts').style.display = tool === 'band' ? 'flex' : 'none';
    $('bandSizeOpts').style.display = tool === 'band' ? 'flex' : 'none';
    $('bandDirOpts').style.display = tool === 'band' ? 'flex' : 'none';
    $('surfaceOpts').style.display = tool === 'band' ? 'flex' : 'none';
    $('padOpt').style.display = tool === 'band' ? 'flex' : 'none';
    $('serviceOpts').style.display = tool === 'service' ? 'flex' : 'none';
    $('throughOpt').style.display = tool === 'edge' ? 'flex' : 'none';
    $('buildingOpts').style.display = tool === 'building' ? 'flex' : 'none';
    $('propOpts').style.display = tool === 'prop' ? 'flex' : 'none';
    $('carOpts').style.display = tool === 'car' ? 'flex' : 'none';
    cv.style.cursor = tool === 'select' ? 'default' : 'crosshair';
    draw();
  }

  function placeAt(tool, wx, wy) {
    const doc = state.doc;
    const p = snapPoint(wx, wy);
    const x = p.x, y = p.y;
    snapshot(`place ${tool}`);
    if (tool === 'gate') {
      const g = { index: doc.gates.length, kind: doc.gates.length ? 'checkpoint' : 'finish', x, y };
      doc.gates.push(g);
      setSelection({ kind: 'gate', ref: g });
    } else if (tool === 'ramp') {
      // corner-jump launch pad (§6.4): a point entity like a gate — the
      // angle field aims the strip (look + footprint); the momentum launch
      // still flies along the car's own heading
      const r = { x, y, angle: 0 };
      doc.ramps.push(r);
      setSelection({ kind: 'ramp', ref: r });
    } else if (tool === 'node') {
      let i = 1;
      const names = new Set(doc.graph.nodes.map((n) => n.name));
      while (names.has('n' + i)) i += 1;
      const n = { name: 'n' + i, kind: 'junction', goal: '', x, y };
      doc.graph.nodes.push(n);
      setSelection({ kind: 'node', ref: n });
    } else if (tool === 'spawn') {
      const s = { key: 'ai_comet', name: 'AI', x, y, heading: 0, cruise: 120, wp: 0 };
      doc.spawns.push(s);
      setSelection({ kind: 'spawn', ref: s });
    } else if (tool === 'service') {
      const kind = $('serviceKind').value;
      doc.services[kind] = { x, y, r: 64, label: kind.toUpperCase() };
      setSelection({ kind: 'service', ref: doc.services[kind], key: kind });
    } else if (tool === 'fountain') {
      doc.fountain = { x, y, r: 45 };
      doc.services.fountain = { x, y, r: 130, label: 'FOUNTAIN PLAZA' };
      setSelection({ kind: 'fountain', ref: doc.fountain });
    } else if (tool === 'building') {
      const key = $('buildingKind').value || 'gas_station';
      const def = BUILDING_DEFAULTS[key] || { w: 64, h: 48 };
      const b = { key, x, y, w: def.w, h: def.h, label: $('buildingLabel').value.trim() };
      if ($('buildingRefuel').checked) b.refuel = true;
      if ($('buildingRepair').checked) b.repair = true;
      if ($('buildingFood').checked) b.food = true;
      doc.buildings.push(b);
      setSelection({ kind: 'building', ref: b });
    } else if (tool === 'prop') {
      const p = { key: $('propKind').value, x, y };
      doc.props.push(p);
      setSelection({ kind: 'prop', ref: p });
    } else if (tool === 'car') {
      const c = { key: $('carKind').value, rotation: Number($('carRotation').value) || 0, x, y };
      doc.cars.push(c);
      setSelection({ kind: 'car', ref: c });
    }
    markDirty();
    renderProps();
    validate();
    draw();
  }

  function deleteSel() {
    const sels = selectedList();
    if (!sels.length) return;
    snapshot(sels.length > 1 ? `delete ${sels.length} items` : `delete ${sels[0].kind}`);
    const doc = state.doc;
    const seen = new Set();
    for (const sel of sels) {
      const ref = sel.ref;
      if (!ref || seen.has(ref)) continue;
      seen.add(ref);
      if (sel.kind === 'gate') { const i = doc.gates.indexOf(ref); if (i >= 0) doc.gates.splice(i, 1); }
      else if (sel.kind === 'ramp') { const i = doc.ramps.indexOf(ref); if (i >= 0) doc.ramps.splice(i, 1); }
      else if (sel.kind === 'node') {
        const i = doc.graph.nodes.indexOf(ref);
        if (i >= 0) doc.graph.nodes.splice(i, 1);
        doc.graph.edges = doc.graph.edges.filter((e) => e.from !== ref.name && e.to !== ref.name);
      } else if (sel.kind === 'edge') { const i = doc.graph.edges.indexOf(ref); if (i >= 0) doc.graph.edges.splice(i, 1); }
      else if (sel.kind === 'spawn') { const i = doc.spawns.indexOf(ref); if (i >= 0) doc.spawns.splice(i, 1); }
      else if (sel.kind === 'service') { if (sel.key) delete doc.services[sel.key]; }
      else if (sel.kind === 'fountain') { doc.fountain = null; delete doc.services.fountain; }
      else if (sel.kind === 'prop') { const i = doc.props.indexOf(ref); if (i >= 0) doc.props.splice(i, 1); }
      else if (sel.kind === 'car') { const i = doc.cars.indexOf(ref); if (i >= 0) doc.cars.splice(i, 1); }
      else if (sel.kind === 'building') { const i = doc.buildings.indexOf(ref); if (i >= 0) doc.buildings.splice(i, 1); }
      else if (sel.kind === 'band') { const i = doc.bands.indexOf(ref); if (i >= 0) doc.bands.splice(i, 1); }
    }
    setSelection(null);
    markDirty();
    renderProps();
    validate();
    draw();
  }

  // ------------------------------------------------------ clipboard / clone
  // List-based entities only: services are keyed by kind (one per map) and
  // edges reference nodes by name — neither can live on a clipboard.
  function listFor(kind) {
    const doc = state.doc;
    switch (kind) {
      case 'gate': return doc.gates;
      case 'ramp': return doc.ramps;
      case 'node': return doc.graph.nodes;
      case 'spawn': return doc.spawns;
      case 'prop': return doc.props;
      case 'car': return doc.cars;
      case 'building': return doc.buildings;
      case 'band': return doc.bands;
      default: return null;
    }
  }

  function uniqueNodeName(base) {
    const names = new Set(state.doc.graph.nodes.map((n) => n.name));
    if (!names.has(base)) return base;
    let i = 1;
    while (names.has(`${base}-${i}`)) i += 1;
    return `${base}-${i}`;
  }

  // the fountain is two entities at one point: the services-layer plaza
  // (gameplay radius, read by the server) and the visual basin (read by the
  // client). Moving either one moves both, so a published map can't ship
  // with the plaza and basin apart.
  function syncFountainPair(sel) {
    if (sel.kind === 'service' && sel.key === 'fountain' && state.doc.fountain) {
      state.doc.fountain.x = sel.ref.x;
      state.doc.fountain.y = sel.ref.y;
    } else if (sel.kind === 'fountain' && state.doc.services.fountain) {
      state.doc.services.fountain.x = sel.ref.x;
      state.doc.services.fountain.y = sel.ref.y;
    }
  }

  function duplicateSel() {
    const sels = selectedList();
    if (!sels.length) return;
    const movable = sels.filter((s) => listFor(s.kind));
    if (!movable.length) { setMsg(`can't duplicate selection`, 'var(--dim)'); return; }
    snapshot(movable.length > 1 ? `duplicate ${movable.length} items` : `duplicate ${movable[0].kind}`);
    const copies = [];
    for (const sel of movable) {
      const list = listFor(sel.kind);
      const copy = structuredClone(sel.ref);
      if (typeof copy.x === 'number') copy.x += 20;
      if (typeof copy.y === 'number') copy.y += 20;
      if (sel.kind === 'node') copy.name = uniqueNodeName(sel.ref.name);
      list.push(copy);
      copies.push({ kind: sel.kind, ref: copy, key: sel.key });
    }
    state.sels = copies;
    state.sel = copies[copies.length - 1] || null;
    markDirty();
    renderProps();
    validate();
    draw();
    setMsg(`duplicated ${copies.length} item${copies.length === 1 ? '' : 's'}`, '#7ab86a');
  }

  function alignSelection(axis) {
    const sels = selectedList().filter((s) => s.ref && typeof s.ref.x === 'number');
    if (sels.length < 2) { setMsg('select 2+ items to align', 'var(--dim)'); return; }
    snapshot(`align ${axis}`);
    const target = sels[sels.length - 1].ref;
    for (const s of sels) {
      if (axis === 'left') s.ref.x = target.x;
      if (axis === 'top') s.ref.y = target.y;
      syncFountainPair(s);
    }
    markDirty(); renderProps(); validate(); draw();
  }

  function distributeSelection(axis) {
    const sels = selectedList().filter((s) => s.ref && typeof s.ref.x === 'number');
    if (sels.length < 3) { setMsg('select 3+ items to distribute', 'var(--dim)'); return; }
    snapshot(`distribute ${axis}`);
    const sorted = sels.slice().sort((a, b) => (axis === 'h' ? a.ref.x - b.ref.x : a.ref.y - b.ref.y));
    const first = sorted[0].ref, last = sorted[sorted.length - 1].ref;
    const span = axis === 'h' ? (last.x - first.x) : (last.y - first.y);
    for (let i = 1; i < sorted.length - 1; i++) {
      const t = i / (sorted.length - 1);
      if (axis === 'h') sorted[i].ref.x = Math.round(first.x + span * t);
      else sorted[i].ref.y = Math.round(first.y + span * t);
      syncFountainPair(sorted[i]);
    }
    markDirty(); renderProps(); validate(); draw();
  }

  function reorderSelection(dir) {
    const sels = selectedList().filter((s) => listFor(s.kind));
    if (!sels.length) return;
    // group by list identity; reorder each selected item within its own list
    const byList = new Map();
    for (const s of sels) {
      const list = listFor(s.kind);
      if (!list) continue;
      let arr = byList.get(list);
      if (!arr) { arr = []; byList.set(list, arr); }
      arr.push(s.ref);
    }
    if (!byList.size) { setMsg(`can't reorder selection`, 'var(--dim)'); return; }
    snapshot(`${dir} ${sels.length} item${sels.length === 1 ? '' : 's'}`);
    for (const [list, refs] of byList.entries()) {
      const uniq = refs.filter((r, i) => refs.indexOf(r) === i);
      if (dir === 'front') {
        // move in ascending index order so relative order preserved
        const ordered = uniq.slice().sort((a,b) => list.indexOf(a) - list.indexOf(b));
        for (const ref of ordered) {
          const i = list.indexOf(ref); if (i < 0 || i >= list.length - 1) continue;
          list.splice(i, 1); list.splice(i + 1, 0, ref);
        }
      } else {
        const ordered = uniq.slice().sort((a,b) => list.indexOf(a) - list.indexOf(b));
        for (const ref of ordered) {
          const i = list.indexOf(ref); if (i <= 0) continue;
          list.splice(i, 1); list.splice(i - 1, 0, ref);
        }
      }
    }
    markDirty(); draw();
  }

  function copySel() {
    const sels = selectedList().filter((s) => listFor(s.kind));
    if (!sels.length) { setMsg(`can't copy selection`, 'var(--dim)'); return; }
    state.clip = { multi: true, items: sels.map((sel) => ({ kind: sel.kind, key: sel.key || null, data: structuredClone(sel.ref) })) };
    setMsg(`copied ${sels.length} item${sels.length === 1 ? '' : 's'} - Ctrl+V pastes at the cursor`, '#9ad0e0');
  }

  function pasteClip() {
    const clip = state.clip;
    if (!clip) { setMsg('clipboard is empty', 'var(--dim)'); return; }
    const items = clip.multi ? (clip.items || []) : [{ kind: clip.kind, key: clip.key || null, data: clip.data }];
    if (!items.length) { setMsg('clipboard is empty', 'var(--dim)'); return; }
    snapshot(`paste ${items.length} item${items.length === 1 ? '' : 's'}`);
    let dx = 40, dy = 40;
    const first = items[0].data || {};
    if (hoverSeen && typeof first.x === 'number' && typeof first.y === 'number') {
      dx = snap(state.hover.x) - first.x;
      dy = snap(state.hover.y) - first.y;
    }
    const pasted = [];
    for (const it of items) {
      const list = listFor(it.kind);
      if (!list || !it.data) continue;
      const copy = structuredClone(it.data);
      if (typeof copy.x === 'number') copy.x = snap(copy.x + dx);
      if (typeof copy.y === 'number') copy.y = snap(copy.y + dy);
      if (it.kind === 'node') copy.name = uniqueNodeName(copy.name);
      list.push(copy);
      pasted.push({ kind: it.kind, ref: copy, key: it.key || undefined });
    }
    if (!pasted.length) return;
    state.sels = pasted;
    state.sel = pasted[pasted.length - 1];
    markDirty();
    renderProps();
    validate();
    draw();
    setMsg(`pasted ${pasted.length} item${pasted.length === 1 ? '' : 's'}`, '#7ab86a');
  }

  // ------------------------------------------------------------- pointer
  function canvasPos(e) {
    const rect = cv.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  }

  cv.addEventListener('mousedown', (e) => {
    const pos = canvasPos(e);
    const wpt = toWorld(pos.x, pos.y);
    if (e.button === 1 || (e.button === 0 && state.spaceDown)) {
      state.pan = { startX: pos.x, startY: pos.y, vx: state.view.x, vy: state.view.y };
      cv.classList.add('panning');
      e.preventDefault();
      return;
    }
    if (e.button !== 0) return;
    const wx = wpt.x, wy = wpt.y;
    const tool = state.tool;

    if (tool === 'select') {
      // handles first: resizing a selected band/building or re-routing a
      // selected edge's endpoint beats grabbing the thing underneath
      const hh = handleHit(wx, wy);
      if (hh) {
        if (hh.type === 'resize') {
          state.resize = {
            sel: state.sel,
            handle: hh.handle,
            orig: boundsOf(state.sel),
            startWX: wx, startWY: wy,
            moved: false,
          };
          return;
        }
        if (hh.type === 'edge-end') {
          state.edgeDrag = {
            edge: state.sel.ref,
            end: hh.end,
            startWX: wx, startWY: wy,
            wx: null, wy: null,
            moved: false,
          };
          return;
        }
      }
      const hit = hitTest(wx, wy);
      if (e.shiftKey) {
        if (hit) setSelection(hit, true);
        renderProps();
        draw();
        return;
      }
      if (hit) {
        // if clicking an already-selected item in a multi-selection, keep group
        if (!isSelected(hit.ref)) setSelection(hit, false);
        const items = selectedList().filter((s) => s.ref && typeof s.ref.x === 'number' && typeof s.ref.y === 'number');
        const r = hit.ref;
        state.drag = {
          sel: hit,
          items: items.map((s) => ({ sel: s, ox: s.ref.x - wx, oy: s.ref.y - wy })),
          startWX: wx, startWY: wy,
          ox: r.x - wx, oy: r.y - wy,
          moved: false,
        };
      } else {
        if (!e.shiftKey) setSelection(null, false);
        state.marquee = { x0: wx, y0: wy, x1: wx, y1: wy, additive: !!e.shiftKey };
      }
      renderProps();
      draw();
      return;
    }
    if (tool === 'band') {
      state.bandDrag = { x0: snap(wx), y0: snap(wy), x1: snap(wx), y1: snap(wy) };
      draw();
      return;
    }
    if (tool === 'edge') {
      const node = doc_graphNodeAt(wx, wy);
      if (node) {
        if (!state.edgeFrom) {
          state.edgeFrom = node;
        } else if (node !== state.edgeFrom) {
          const exists = state.doc.graph.edges.some(
            (e) => e.from === state.edgeFrom.name && e.to === node.name);
          if (!exists) {
            snapshot('add edge');
            state.doc.graph.edges.push({
              from: state.edgeFrom.name, to: node.name,
              through: $('edgeThrough').checked,
            });
            markDirty();
          }
          state.edgeFrom = null;
          validate();
        }
      } else {
        state.edgeFrom = null;
      }
      draw();
      return;
    }
    if (['gate', 'ramp', 'node', 'spawn', 'service', 'fountain',
      'building', 'prop', 'car'].includes(tool)) {
      placeAt(tool, wx, wy);
      return;
    }
    if (tool === 'delete') {
      const hit = hitTest(wx, wy);
      if (hit) {
        setSelection(hit);
        deleteSel();
      }
    }
  });

  window.addEventListener('mousemove', (e) => {
    const pos = canvasPos(e);
    const wpt = toWorld(pos.x, pos.y);
    state.hover = wpt;
    hoverSeen = true;
    $('coord').textContent = `${Math.round(wpt.x)}, ${Math.round(wpt.y)}`;

    if (state.pan) {
      state.view.x = state.pan.vx - (pos.x - state.pan.startX) / state.view.scale;
      state.view.y = state.pan.vy - (pos.y - state.pan.startY) / state.view.scale;
      draw();
      return;
    }
    if (state.resize) {
      const rs = state.resize;
      if (!rs.moved) {
        if (Math.hypot(wpt.x - rs.startWX, wpt.y - rs.startWY) * state.view.scale < 3) return;
        rs.moved = true;
        snapshot(`resize ${rs.sel.kind}`);
      }
      applyResize(rs, wpt.x, wpt.y);
      markDirty();
      renderProps();
      draw();
      return;
    }
    if (state.edgeDrag) {
      const ed = state.edgeDrag;
      ed.wx = wpt.x;
      ed.wy = wpt.y;
      if (!ed.moved &&
          Math.hypot(wpt.x - ed.startWX, wpt.y - ed.startWY) * state.view.scale >= 3) {
        ed.moved = true;
      }
      draw();
      return;
    }
    if (state.drag) {
      const d = state.drag;
      if (!d.moved && Math.hypot(wpt.x - d.startWX, wpt.y - d.startWY) * state.view.scale < 3) return;
      if (!d.moved) { d.moved = true; snapshot(`move ${d.items && d.items.length > 1 ? 'selection' : d.sel.kind}`); }
      const primary = d.sel;
      const pr = primary.ref;
      if (pr && typeof pr.x === 'number' && typeof pr.y === 'number') {
        const sp = snapPoint(wpt.x + d.ox, wpt.y + d.oy, pr);
        const dx = sp.x - pr.x;
        const dy = sp.y - pr.y;
        const items = (d.items && d.items.length) ? d.items : [{ sel: d.sel }];
        for (const it of items) {
          const r = it.sel.ref;
          if (!r || typeof r.x !== 'number' || typeof r.y !== 'number') continue;
          r.x += dx;
          r.y += dy;
          syncFountainPair(it.sel);
        }
      }
      markDirty();
      renderProps();
      draw();
      return;
    }
    if (state.bandDrag) {
      state.bandDrag.x1 = snap(wpt.x);
      state.bandDrag.y1 = snap(wpt.y);
      draw();
      return;
    }
    if (state.marquee) {
      state.marquee.x1 = wpt.x;
      state.marquee.y1 = wpt.y;
      draw();
      return;
    }
    if (state.tool === 'edge' && state.edgeFrom) draw();
    // Select-tool affordances: resize/reroute cursors on handles, a move
    // cursor over grabbable items, and the hover outline (redrawn only when
    // the hovered entity actually changes)
    if (state.tool === 'select' && !state.drag && !state.resize &&
        !state.edgeDrag && !state.bandDrag) {
      const hh = handleHit(wpt.x, wpt.y);
      const hov = hh ? null : hitTest(wpt.x, wpt.y);
      let cur = 'default';
      if (hh) {
        cur = hh.type === 'edge-end' ? 'crosshair' : (RESIZE_CURSORS[hh.handle] || 'default');
      } else if (hov) {
        cur = 'move';
      }
      if (cv.style.cursor !== cur) cv.style.cursor = cur;
      const ref = hov ? hov.ref : null;
      if (ref !== hoverRef) {
        hoverRef = ref;
        draw();
      }
    }
  });

  window.addEventListener('mouseup', (e) => {
    hoverRef = null; // force the hover outline to redraw once gestures end
    if (state.pan) {
      state.pan = null;
      cv.classList.remove('panning');
    }
    if (state.resize) {
      const rs = state.resize;
      state.resize = null;
      if (rs.moved) validate();
      draw();
      return;
    }
    if (state.edgeDrag) {
      const ed = state.edgeDrag;
      state.edgeDrag = null;
      if (!ed.moved) {
        // a plain click on an endpoint handle: fall back to selecting the
        // node at that end so the handle never feels dead
        const byName = {};
        for (const n of state.doc.graph.nodes) byName[n.name] = n;
        const n = byName[ed.edge[ed.end]];
        if (n) { setSelection({ kind: 'node', ref: n }); renderProps(); }
      } else if (ed.wx != null) {
        const node = doc_graphNodeAt(ed.wx, ed.wy);
        const e2 = ed.edge;
        const byName = {};
        for (const n of state.doc.graph.nodes) byName[n.name] = n;
        const other = byName[e2.from === ed.end ? e2.to : e2.from];
        if (node && node !== other && e2[ed.end] !== node.name) {
          const newFrom = ed.end === 'from' ? node.name : e2.from;
          const newTo = ed.end === 'from' ? e2.to : node.name;
          const dup = state.doc.graph.edges.some(
            (x) => x !== e2 && x.from === newFrom && x.to === newTo);
          if (!dup) {
            snapshot('reroute edge');
            e2[ed.end] = node.name;
            markDirty();
            renderProps();
            validate();
          }
        }
      }
      draw();
      return;
    }
    if (state.drag) {
      if (state.drag.moved) validate();
      state.drag = null;
      draw();
      return;
    }
    if (state.marquee) {
      const m = state.marquee;
      state.marquee = null;
      const box = { x: Math.min(m.x0,m.x1), y: Math.min(m.y0,m.y1), x2: Math.max(m.x0,m.x1), y2: Math.max(m.y0,m.y1) };
      if (Math.abs(box.x2-box.x) > 2 || Math.abs(box.y2-box.y) > 2) {
        const hits = [];
        const add = (kind, ref, key) => { if (ref && Number.isFinite(ref.x) && Number.isFinite(ref.y) && ref.x>=box.x && ref.x<=box.x2 && ref.y>=box.y && ref.y<=box.y2) hits.push({kind,ref,key}); };
        const doc = state.doc;
        if (state.layers.gates) for (const g of doc.gates) add('gate', g);
        if (state.layers.graph) for (const n of doc.graph.nodes) add('node', n);
        if (state.layers.spawns) for (const s of doc.spawns) add('spawn', s);
        if (state.layers.services) for (const k of Object.keys(doc.services)) add('service', doc.services[k], k);
        if (state.layers.services && doc.fountain) add('fountain', doc.fountain);
        if (state.layers.decor) for (const p of doc.props) add('prop', p);
        if (state.layers.decor) for (const c of doc.cars) add('car', c);
        if (state.layers.decor) for (const b of doc.buildings) { if (b.x>=box.x && b.x<=box.x2 && b.y>=box.y && b.y<=box.y2) hits.push({kind:'building',ref:b}); }
        if (state.layers.bands) for (const b of doc.bands) { const cx=b.x+b.w/2, cy=b.y+b.h/2; if (cx>=box.x&&cx<=box.x2&&cy>=box.y&&cy<=box.y2) hits.push({kind:'band',ref:b}); }
        if (m.additive) {
          for (const h of hits) { if (!isSelected(h.ref)) state.sels.push(h); }
          state.sel = state.sels[state.sels.length-1] || state.sel;
        } else {
          state.sels = hits;
          state.sel = hits[hits.length-1] || null;
        }
        renderProps();
      }
      draw();
      return;
    }
    if (state.bandDrag) {
      const g = bandDragRect(state.bandDrag);
      state.bandDrag = null;
      snapshot('draw band');
      const band = {
        band: $('bandName').value,
        surface: $('bandSurface').value,
        pad: $('bandPad').checked,
        size: $('bandSize').value,
        dir: $('bandDir').value,
        x: g.x, y: g.y, w: g.w, h: g.h,
      };
      state.doc.bands.push(band);
      setSelection({ kind: 'band', ref: band });
      markDirty();
      renderProps();
      validate();
      draw();
    }
  });

  cv.addEventListener('wheel', (e) => {
    e.preventDefault();
    const pos = canvasPos(e);
    const before = toWorld(pos.x, pos.y);
    const factor = e.deltaY > 0 ? 1 / 1.15 : 1.15;
    state.view.scale = Math.max(0.04, Math.min(8, state.view.scale * factor));
    const after = toWorld(pos.x, pos.y);
    state.view.x += before.x - after.x;
    state.view.y += before.y - after.y;
    $('zoomLabel').textContent = Math.round(state.view.scale * 100) + '%';
    draw();
  }, { passive: false });

  cv.addEventListener('contextmenu', (e) => e.preventDefault());

  function doc_graphNodeAt(wx, wy) {
    const tol = 12 / state.view.scale;
    for (const n of state.doc.graph.nodes) {
      if (Math.hypot(wx - n.x, wy - n.y) <= tol) return n;
    }
    return null;
  }

  // ------------------------------------------------------------ keyboard
  window.addEventListener('keydown', (e) => {
    if (e.target && /^(INPUT|SELECT|TEXTAREA)$/.test(e.target.tagName)) return;
    if (e.code === 'Space' && !state.spaceDown) {
      state.spaceDown = true;
      e.preventDefault();
      return;
    }
    const k = e.key.toLowerCase();
    if ((e.ctrlKey || e.metaKey) && k === 's') {
      e.preventDefault();
      saveFile();
      return;
    }
    if ((e.ctrlKey || e.metaKey) && k === 'z') {
      e.preventDefault();
      if (e.shiftKey) redo(); else undo();
      return;
    }
    if ((e.ctrlKey || e.metaKey) && k === 'y') { e.preventDefault(); redo(); return; }
    if ((e.ctrlKey || e.metaKey) && k === 'd') { e.preventDefault(); duplicateSel(); return; }
    if ((e.ctrlKey || e.metaKey) && k === 'c') { e.preventDefault(); copySel(); return; }
    if ((e.ctrlKey || e.metaKey) && k === 'v') { e.preventDefault(); pasteClip(); return; }
    // arrow-key nudge: 1 px, Shift for a snap step; a run of same-direction
    // presses coalesces into a single undo step
    const NUDGE = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
    if (NUDGE[e.key] && state.sel && typeof state.sel.ref.x === 'number') {
      e.preventDefault();
      const step = e.shiftKey ? SNAP : 1;
      const [dx, dy] = NUDGE[e.key];
      const sels = selectedList().filter((ss) => ss.ref && typeof ss.ref.x === 'number');
      snapshot(`nudge ${sels.length > 1 ? 'selection' : state.sel.kind}`, `nudge:${sels.map((ss)=>entityId(ss.ref)).join(',')}:${dx},${dy}`);
      for (const ss of sels) { ss.ref.x += dx * step; ss.ref.y += dy * step; syncFountainPair(ss); }
      markDirty();
      renderProps();
      validate();
      draw();
      return;
    }
    const toolKeys = { v: 'select', b: 'band', g: 'gate', n: 'node', e: 'edge',
      t: 'spawn', s: 'service', f: 'fountain', h: 'building', p: 'prop', c: 'car',
      j: 'ramp', x: 'delete' };
    const tool = toolKeys[e.key.toLowerCase()];
    if (tool) { setTool(tool); return; }
    if (e.key === 'Delete' || e.key === 'Backspace') { deleteSel(); return; }
    if (e.key === '?' || (e.shiftKey && e.code === 'Slash')) {
      e.preventDefault();
      const help = $('helpModal');
      if (help && help.classList.contains('open')) closeModal('helpModal'); else openHelp();
      return;
    }
    if (e.key === 'Escape') {
      if ($('assetBrowser').classList.contains('open')) { closeModal('assetBrowser'); return; }
      if ($('helpModal').classList.contains('open')) { closeModal('helpModal'); return; }
      state.edgeFrom = null;
      setSelection(null);
      state.resize = null;
      state.edgeDrag = null;
      renderProps();
      draw();
    }
  });
  window.addEventListener('keyup', (e) => {
    if (e.code === 'Space') state.spaceDown = false;
  });

  // -------------------------------------------------------- properties UI
  function propRows(sel) {
    const r = sel.ref;
    switch (sel.kind) {
      case 'band': return [
        { key: 'band', label: 'band', type: 'select', options: ['top', 'bottom', 'left', 'right', 'driveway', 'fountain'], get: () => r.band, set: (v) => { r.band = v; } },
        { key: 'surface', label: 'surface', type: 'select', options: Object.keys(ROAD_SURFACES), get: () => r.surface, set: (v) => { r.surface = v; } },
        { key: 'size', label: 'size', type: 'select', options: withCurrent(Object.keys(ROAD_SIZES).concat('custom'), r.size || roadSizeOf(r.w, r.h)), get: () => r.size || roadSizeOf(r.w, r.h), set: (v) => { setBandSize(r, v); } },
        { key: 'dir', label: 'dir', type: 'select', options: ['auto', 'h', 'v'], get: () => r.dir || 'auto', set: (v) => { r.dir = v; } },
        { key: 'pad', label: 'pad', type: 'check', get: () => !!r.pad, set: (v) => { r.pad = v; } },
        { key: 'x', label: 'x', type: 'num', get: () => r.x, set: (v) => { r.x = v; } },
        { key: 'y', label: 'y', type: 'num', get: () => r.y, set: (v) => { r.y = v; } },
        { key: 'w', label: 'width', type: 'num', get: () => r.w, set: (v) => { r.w = v; } },
        { key: 'h', label: 'height', type: 'num', get: () => r.h, set: (v) => { r.h = v; } },
      ];
      case 'gate': return [
        { key: 'kind', label: 'kind', type: 'select', options: ['finish', 'checkpoint', 'corner'], get: () => r.kind, set: (v) => { r.kind = v; } },
        { key: 'index', label: 'index', type: 'num', get: () => r.index, set: (v) => { r.index = v; } },
        { key: 'x', label: 'x', type: 'num', get: () => r.x, set: (v) => { r.x = v; } },
        { key: 'y', label: 'y', type: 'num', get: () => r.y, set: (v) => { r.y = v; } },
      ];
      case 'ramp': return [
        // no kind/rotation: the pad is direction-agnostic (the launch keeps
        // the car's heading) — position is the only knob
        { key: 'x', label: 'x', type: 'num', get: () => r.x, set: (v) => { r.x = v; } },
        { key: 'y', label: 'y', type: 'num', get: () => r.y, set: (v) => { r.y = v; } },
      ];
      case 'node': return [
        { key: 'name', label: 'name', type: 'text', get: () => r.name, set: (v) => { renameNode(r, v); } },
        { key: 'kind', label: 'kind', type: 'select', options: ['junction', 'service'], get: () => r.kind, set: (v) => { r.kind = v; if (v !== 'service') r.goal = ''; } },
        { key: 'goal', label: 'goal', type: 'select', options: ['', 'refuel', 'repair'], get: () => r.goal || '', set: (v) => { r.goal = v; } },
        { key: 'x', label: 'x', type: 'num', get: () => r.x, set: (v) => { r.x = v; } },
        { key: 'y', label: 'y', type: 'num', get: () => r.y, set: (v) => { r.y = v; } },
      ];
      case 'edge': {
        const nodeNames = state.doc.graph.nodes.map((n) => n.name);
        return [
          { key: 'from', label: 'from', type: 'select', options: withCurrent(nodeNames, r.from), get: () => r.from, set: (v) => { r.from = v; } },
          { key: 'to', label: 'to', type: 'select', options: withCurrent(nodeNames, r.to), get: () => r.to, set: (v) => { r.to = v; } },
          { key: 'through', label: 'loop edge', type: 'check', get: () => !!r.through, set: (v) => { r.through = v; } },
        ];
      }
      case 'spawn': return [
        { key: 'key', label: 'car key', type: 'select', options: withCurrent(AI_KEYS, r.key), get: () => r.key, set: (v) => { r.key = v; } },
        { key: 'name', label: 'name', type: 'text', get: () => r.name, set: (v) => { r.name = v; } },
        { key: 'cruise', label: 'cruise', type: 'num', get: () => r.cruise, set: (v) => { r.cruise = v; } },
        { key: 'wp', label: 'loop wp', type: 'num', get: () => r.wp, set: (v) => { r.wp = v; } },
        { key: 'heading', label: 'heading', type: 'num', step: 0.05, get: () => r.heading, set: (v) => { r.heading = v; } },
        { key: 'x', label: 'x', type: 'num', get: () => r.x, set: (v) => { r.x = v; } },
        { key: 'y', label: 'y', type: 'num', get: () => r.y, set: (v) => { r.y = v; } },
      ];
      case 'service': return [
        { key: 'kind', label: 'kind', type: 'text', readonly: true, get: () => sel.key, set: () => {} },
        { key: 'label', label: 'label', type: 'text', get: () => r.label, set: (v) => { r.label = v; } },
        { key: 'r', label: 'radius', type: 'num', get: () => r.r, set: (v) => { r.r = v; } },
        { key: 'x', label: 'x', type: 'num', get: () => r.x, set: (v) => { r.x = v; } },
        { key: 'y', label: 'y', type: 'num', get: () => r.y, set: (v) => { r.y = v; } },
      ];
      case 'building': return [
        { key: 'key', label: 'texture', type: 'select', options: withCurrent(Object.keys(BUILDING_DEFAULTS), r.key), get: () => r.key, set: (v) => { r.key = v; } },
        { key: 'label', label: 'label', type: 'text', get: () => r.label, set: (v) => { r.label = v; } },
        { key: 'refuel', label: 'refuel', type: 'check', get: () => !!r.refuel, set: (v) => { r.refuel = v; } },
        { key: 'repair', label: 'repair', type: 'check', get: () => !!r.repair, set: (v) => { r.repair = v; } },
        { key: 'food', label: 'food', type: 'check', get: () => !!r.food, set: (v) => { r.food = v; } },
        { key: 'x', label: 'x', type: 'num', get: () => r.x, set: (v) => { r.x = v; } },
        { key: 'y', label: 'y', type: 'num', get: () => r.y, set: (v) => { r.y = v; } },
        { key: 'w', label: 'width', type: 'num', get: () => r.w, set: (v) => { r.w = v; } },
        { key: 'h', label: 'height', type: 'num', get: () => r.h, set: (v) => { r.h = v; } },
      ];
      case 'prop': return [
        { key: 'key', label: 'texture', type: 'select', options: withCurrent(PROP_KEYS, r.key), get: () => r.key, set: (v) => { r.key = v; } },
        { key: 'x', label: 'x', type: 'num', get: () => r.x, set: (v) => { r.x = v; } },
        { key: 'y', label: 'y', type: 'num', get: () => r.y, set: (v) => { r.y = v; } },
      ];
      case 'car': return [
        { key: 'key', label: 'texture', type: 'select', options: withCurrent(CAR_KEYS, r.key), get: () => r.key, set: (v) => { r.key = v; } },
        { key: 'rotation', label: 'rotation', type: 'num', step: 0.05, get: () => r.rotation, set: (v) => { r.rotation = v; } },
        { key: 'x', label: 'x', type: 'num', get: () => r.x, set: (v) => { r.x = v; } },
        { key: 'y', label: 'y', type: 'num', get: () => r.y, set: (v) => { r.y = v; } },
      ];
      case 'fountain': return [
        { key: 'x', label: 'x', type: 'num', get: () => r.x, set: (v) => { r.x = v; } },
        { key: 'y', label: 'y', type: 'num', get: () => r.y, set: (v) => { r.y = v; } },
        { key: 'r', label: 'radius', type: 'num', get: () => r.r, set: (v) => { r.r = v; } },
      ];
      default: return [];
    }
  }

  // Renaming a node must follow through every edge that references it.
  function renameNode(node, next) {
    const old = node.name;
    if (next === old || !next) return;
    if (state.doc.graph.nodes.some((n) => n !== node && n.name === next)) return;
    node.name = next;
    for (const e of state.doc.graph.edges) {
      if (e.from === old) e.from = next;
      if (e.to === old) e.to = next;
    }
  }

  function graphStats() {
    const doc = state.doc;
    const byName = {};
    for (const n of doc.graph.nodes) byName[n.name] = n;
    let loopEdges = 0, spurEdges = 0, badEdges = 0, serviceNodes = 0;
    const used = new Set();
    for (const e of doc.graph.edges) {
      if (e.through) loopEdges++; else spurEdges++;
      if (!byName[e.from] || !byName[e.to]) badEdges++;
      used.add(e.from); used.add(e.to);
    }
    let orphanNodes = 0;
    for (const n of doc.graph.nodes) {
      if (n.kind === 'service') serviceNodes++;
      if (!used.has(n.name)) orphanNodes++;
    }
    let loopCount = 0;
    try {
      const rg = RoadGraph.compile(doc.graph);
      loopCount = (rg && rg.nodes && rg.nodes.length) ? 1 : 0;
    } catch { loopCount = 0; }
    return { nodes: doc.graph.nodes.length, edges: doc.graph.edges.length, loopEdges, spurEdges, badEdges, serviceNodes, loopCount, orphanNodes };
  }

  function renderGraphStats() {
    const el = $('graphStats');
    if (!el) return;
    const gs = graphStats();
    el.textContent = '';
    const lines = [
      `nodes: ${gs.nodes} (${gs.serviceNodes} service, ${gs.orphanNodes} orphan)`,
      `edges: ${gs.edges} (${gs.loopEdges} loop / ${gs.spurEdges} spur)`,
      `compiled loops: ${gs.loopCount}`,
      `bad edge refs: ${gs.badEdges}`,
    ];
    for (const line of lines) {
      const d = document.createElement('div');
      d.textContent = line;
      if (line.includes('bad edge refs') && gs.badEdges > 0) d.style.color = '#d05545';
      el.append(d);
    }
    renderGraphInspect();
  }

  // Inspector for the selected node/edge: degree, loop membership, edge
  // length and loop-leg position. Pure read-only derivations from the same
  // RoadGraph.compile the AI overlay uses, so what the editor shows here is
  // exactly what the brains will route on.
  function renderGraphInspect() {
    const el = $('graphInspect');
    if (!el) return;
    el.textContent = '';
    const sel = state.sel;
    if (!sel || (sel.kind !== 'node' && sel.kind !== 'edge')) return;
    const doc = state.doc;
    const byName = {};
    for (const n of doc.graph.nodes) byName[n.name] = n;
    let compiled = null;
    try {
      if (RoadGraph.validate(doc.graph).ok) compiled = RoadGraph.compile(doc.graph);
    } catch { compiled = null; }
    const lines = [];
    if (sel.kind === 'node') {
      const n = sel.ref;
      const outE = doc.graph.edges.filter((e) => e.from === n.name);
      const inE = doc.graph.edges.filter((e) => e.to === n.name);
      lines.push(`node '${n.name}' — ${n.kind}${n.kind === 'service' ? ` · goal ${n.goal || '?'}` : ''}`);
      lines.push(`degree: ${outE.length} out / ${inE.length} in`);
      if (compiled && compiled.loopIdx[n.name] !== undefined) {
        const i = compiled.loopIdx[n.name];
        const flags = [];
        if (compiled.sharp[i]) flags.push('sharp corner');
        if (compiled.merges.includes(n.name)) flags.push('merge point');
        lines.push(`loop: #${i} of ${compiled.nodes.length}${flags.length ? ' · ' + flags.join(' · ') : ''}`);
      } else {
        lines.push('loop: not on the patrol loop');
      }
      if (!outE.length && !inE.length) lines.push('⚠ no edges touch this node');
    } else {
      const e = sel.ref;
      const a = byName[e.from], b = byName[e.to];
      lines.push(`edge ${e.from} -> ${e.to}`);
      lines.push(`type: ${e.through ? 'through (loop)' : 'spur (waypoint-only)'}`);
      if (a && b) lines.push(`length: ${Math.round(Math.hypot(b.x - a.x, b.y - a.y))} px`);
      else lines.push('⚠ endpoint missing');
      if (compiled && compiled.loopIdx[e.from] !== undefined) {
        lines.push(`loop leg: #${compiled.loopIdx[e.from]} -> #${(compiled.loopIdx[e.from] + 1) % compiled.nodes.length}`);
      }
    }
    for (const line of lines) {
      const d = document.createElement('div');
      d.textContent = line;
      if (line.startsWith('⚠')) d.style.color = '#d05545';
      el.append(d);
    }
  }

  function selectGraphEdges(predicate, label) {
    const hits = [];
    for (const e of state.doc.graph.edges) {
      if (predicate(e)) hits.push({ kind: 'edge', ref: e });
    }
    if (!hits.length) { setMsg(`no ${label} edges`, 'var(--dim)'); return; }
    state.sels = hits;
    state.sel = hits[hits.length - 1];
    renderProps();
    draw();
    setMsg(`selected ${hits.length} ${label} edge${hits.length === 1 ? '' : 's'}`, '#9ad0e0');
  }

  function focusSelection() {
    const sels = selectedList();
    if (!sels.length) { setMsg('nothing selected', 'var(--dim)'); return; }
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    let found = false;
    const addPt = (x, y, pad = 0) => { minX = Math.min(minX, x - pad); minY = Math.min(minY, y - pad); maxX = Math.max(maxX, x + pad); maxY = Math.max(maxY, y + pad); found = true; };
    for (const s of sels) {
      const r = s.ref;
      if (!r) continue;
      if (s.kind === 'band') { addPt(r.x, r.y); addPt(r.x + r.w, r.y + r.h); }
      else if (s.kind === 'building') { addPt(r.x - r.w / 2, r.y - r.h / 2); addPt(r.x + r.w / 2, r.y + r.h / 2); }
      else if (typeof r.x === 'number' && typeof r.y === 'number') { addPt(r.x, r.y, Math.max(20, r.r || 0)); }
      else if (s.kind === 'edge') {
        const byName = {}; for (const n of state.doc.graph.nodes) byName[n.name] = n;
        const a = byName[r.from], b = byName[r.to];
        if (a) addPt(a.x, a.y, 10); if (b) addPt(b.x, b.y, 10);
      }
    }
    if (!found) return;
    const pad = 60;
    const cx = (minX + maxX) / 2;
    const cy = (minY + maxY) / 2;
    const w = Math.max(120, (maxX - minX) + pad * 2);
    const h = Math.max(120, (maxY - minY) + pad * 2);
    const scale = Math.min(cv.clientWidth / w, cv.clientHeight / h, 2);
    state.view.scale = Math.max(0.04, Math.min(8, scale));
    state.view.x = cx - (cv.clientWidth / state.view.scale) / 2;
    state.view.y = cy - (cv.clientHeight / state.view.scale) / 2;
    $('zoomLabel').textContent = Math.round(state.view.scale * 100) + '%';
    draw();
  }

  function selectByType(kind) {
    const doc = state.doc;
    const hits = [];
    if (kind === 'gate') for (const g of doc.gates) hits.push({ kind: 'gate', ref: g });
    else if (kind === 'ramp') for (const r of doc.ramps) hits.push({ kind: 'ramp', ref: r });
    else if (kind === 'spawn') for (const s of doc.spawns) hits.push({ kind: 'spawn', ref: s });
    else if (kind === 'prop') for (const p of doc.props) hits.push({ kind: 'prop', ref: p });
    else if (kind === 'building') for (const b of doc.buildings) hits.push({ kind: 'building', ref: b });
    else if (kind === 'car') for (const c of doc.cars) hits.push({ kind: 'car', ref: c });
    else if (kind === 'node') for (const n of doc.graph.nodes) hits.push({ kind: 'node', ref: n });
    else if (kind === 'band') for (const b of doc.bands) hits.push({ kind: 'band', ref: b });
    else if (kind === 'edge') for (const e of doc.graph.edges) hits.push({ kind: 'edge', ref: e });
    if (!hits.length) { setMsg(`no ${kind} items`, 'var(--dim)'); return; }
    state.sels = hits;
    state.sel = hits[hits.length - 1];
    renderProps();
    draw();
    setMsg(`selected ${hits.length} ${kind}${hits.length === 1 ? '' : 's'}`, '#9ad0e0');
  }

  function renderProps() {
    const box = $('props');
    box.textContent = '';
    const sels = selectedList();
    const sel = state.sel;
    renderGraphInspect();
    if (!sel) {
      const div = document.createElement('div');
      div.className = 'none';
      div.textContent = 'click something with Select';
      box.append(div);
      const gs = graphStats();
      const g = document.createElement('div');
      g.style.cssText = 'margin-top:10px;font-size:11px;color:var(--dim);line-height:1.7;';
      g.innerHTML = `<div style="color:var(--accent);margin-bottom:4px;">Road graph</div>
        <div>nodes: ${gs.nodes} (${gs.serviceNodes} service)</div>
        <div>edges: ${gs.edges} (${gs.loopEdges} loop / ${gs.spurEdges} spur)</div>
        <div>compiled loops: ${gs.loopCount}</div>
        <div>bad edge refs: ${gs.badEdges}</div>
        <div style="margin-top:6px;color:#8a8278;">Tip: drag box to multi-select. Shift-click toggles.</div>`;
      box.append(g);
      return;
    }
    const head = document.createElement('div');
    head.style.cssText = 'margin-bottom:8px;font-size:12px;color:var(--accent);text-transform:uppercase;letter-spacing:1px;';
    let headText = sel.kind;
    if (sel.kind === 'gate') headText = `gate ${sel.ref.index}`;
    else if (sel.kind === 'node') headText = `node '${sel.ref.name}'`;
    else if (sel.kind === 'edge') headText = `edge ${sel.ref.from} -> ${sel.ref.to}`;
    else if (sel.kind === 'spawn') headText = `spawn '${sel.ref.name || sel.ref.key}'`;
    else if (sel.key) headText = `${sel.kind} (${sel.key})`;
    if (sels.length > 1) headText = `${sels.length} items selected (primary: ${headText})`;
    head.textContent = headText;
    box.append(head);
    // preview for texture-bearing entities
    // preview for texture-bearing entities (ramps carry no key field — the
    // 'pad' label just names the shared art)
    const previewKind = (sel.kind === 'building' || sel.kind === 'prop' || sel.kind === 'car' || sel.kind === 'spawn' || sel.kind === 'ramp') ? sel.kind : null;
    const previewKey = sel.kind === 'ramp' ? 'pad' : (previewKind ? sel.ref.key : null);
    if (previewKind && previewKey) {
      const pv = document.createElement('div');
      pv.className = 'assetPreview';
      pv.style.marginBottom = '8px';
      renderPreviewBox(pv, previewKind, previewKey);
      box.append(pv);
    }
    const sameKind = sels.length > 1 && sels.every((s) => s.kind === sel.kind);
    if (sameKind) {
      const note = document.createElement('div');
      note.style.cssText = 'margin:0 0 8px;font-size:11px;color:var(--dim);';
      note.textContent = 'Batch edit applies to all selected items of this kind (name/index excluded).';
      box.append(note);
    }
    const batchSkip = new Set(['name', 'index', 'from', 'to', 'kind_service']);
    for (const row of propRows(sel)) {
      if (sameKind && (batchSkip.has(row.key) || row.readonly)) continue;
      const div = document.createElement('div');
      div.className = 'row';
      const lbl = document.createElement('label');
      lbl.textContent = row.label;
      div.append(lbl);
      let input;
      if (row.type === 'select') {
        input = document.createElement('select');
        for (const opt of row.options) {
          const o = document.createElement('option');
          o.value = opt;
          o.textContent = opt === '' ? '(none)' : opt;
          input.append(o);
        }
        input.value = row.get() ?? '';
      } else if (row.type === 'check') {
        input = document.createElement('input');
        input.type = 'checkbox';
        input.checked = !!row.get();
      } else {
        input = document.createElement('input');
        input.type = row.type === 'num' ? 'number' : 'text';
        if (row.type === 'num') {
          if (row.step) input.step = String(row.step);
          input.value = String(row.get() ?? 0);
        } else {
          input.value = String(row.get() ?? '');
        }
        if (row.readonly) input.readOnly = true;
      }
      input.addEventListener('change', () => {
        const v = row.type === 'check' ? input.checked
          : row.type === 'num' ? Number(input.value)
            : input.value;
        const targets = (sameKind ? sels.filter((s) => s.kind === sel.kind) : [sel]);
        // one undo step per edited field: consecutive edits of the same
        // property on the same entity coalesce, anything else starts a new step
        snapshot(`edit ${sel.kind} ${row.label}${targets.length>1 ? ` (${targets.length})` : ''}`, `prop:${sameKind ? sel.kind : entityId(sel.ref)}:${row.key}`);
        for (const t of targets) {
          // re-resolve row for target so setters act on the right ref
          const tRows = propRows(t);
          const tr = tRows.find((rr) => rr.key === row.key && rr.label === row.label);
          if (tr) tr.set(v);
          syncFountainPair(t);
        }
        markDirty();
        validate();
        draw();
        if (sel.kind === 'node' || sameKind) renderProps();
      });
      div.append(input);
      box.append(div);
    }
  }

  // ----------------------------------------------------------- validation
  function validate() {
    const doc = state.doc;
    const issues = [];
    const err = (m, target) => issues.push({ level: 'error', m, target });
    const warn = (m, target) => issues.push({ level: 'warn', m, target });

    const w = doc.world;
    if (!(w.width >= 800 && w.width <= 8000)) err('world width must be 800–8000 px');
    if (!(w.height >= 800 && w.height <= 8000)) err('world height must be 800–8000 px');
    if (!(w.wall >= 40 && w.wall <= 400)) err('wall must be 40–400 px');

    for (const name of ['top', 'bottom', 'left', 'right']) {
      if (!doc.bands.some((b) => b.band === name)) err(`missing ring band '${name}' — the game requires all four`);
    }
    for (const b of doc.bands) {
      if (b.pad) continue;
      if (roadSizeOf(b.w, b.h) === 'custom') {
        warn(`band at (${b.x}, ${b.y}) is ${b.w}×${b.h} px — not a standard road width (main ${ROAD_SIZES.main} / service ${ROAD_SIZES.service})`, { kind: 'band', ref: b });
      }
    }
    if (doc.gates.length < 2) {
      err('a race course needs at least two gates — gate 0 is the start/finish line, plus at least one checkpoint');
    }
    else if (!doc.gates.some((g) => g.kind === 'finish')) {
      warn('no finish gate — set one gate\'s kind to "finish" (gate 0 anchors the grid)');
    }
    {
      const seen = new Set();
      for (const g of doc.gates) {
        if (seen.has(g.index)) {
          // the server refuses duplicates on publish, so this is an error
          // here too — the editor should never offer a map it would reject
          err(`gate index ${g.index} is used twice — indices must be unique 0..N-1 (use "Renumber gates")`, { kind: 'gate', ref: g });
          break;
        }
        seen.add(g.index);
      }
    }

    // unknown texture keys render as nothing in-game — surface them now
    for (const b of doc.buildings) {
      if (!BUILDING_DEFAULTS[b.key]) warn(`building '${b.label || b.key}' uses unknown texture key '${b.key}'`, { kind: 'building', ref: b });
    }
    for (const p of doc.props) {
      if (!PROP_KEYS.includes(p.key)) warn(`a prop uses unknown texture key '${p.key}'`, { kind: 'prop', ref: p });
    }
    for (const c of doc.cars) {
      if (!CAR_KEYS.includes(c.key)) warn(`a parked car uses unknown texture key '${c.key}'`, { kind: 'car', ref: c });
    }
    for (const s of doc.spawns) {
      if (!AI_KEYS.includes(s.key)) warn(`spawn '${s.name || s.key}' uses unknown traffic key '${s.key}'`, { kind: 'spawn', ref: s });
    }

    const g = doc.graph;
    const byName = {};
    for (const n of g.nodes) byName[n.name] = n;
    if (!g.nodes.length) {
      err('no roadgraph — AI traffic would fall back to Dust Valley\'s graph; draw a loop (Node + Edge tools)');
    } else {
      const check = RoadGraph.validate(g);
      if (!check.ok) {
        err(`roadgraph: ${check.error}`);
      } else {
        const compiled = RoadGraph.compile(g);
        for (const s of doc.spawns) {
          if (s.wp >= compiled.nodes.length) {
            warn(`spawn '${s.name}' loop wp ${s.wp} is outside the ${compiled.nodes.length}-node loop`, { kind: 'spawn', ref: s });
          }
        }
        // service nodes with missing goal targets
        for (const n of g.nodes) {
          if (n.kind === 'service' && n.goal && !doc.services[n.goal]) {
            warn(`service node '${n.name}' targets missing service '${n.goal}'`, { kind: 'node', ref: n });
          }
        }
      }
    }

    const onRoad = (x, y) => doc.bands.some(
      (b) => x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h);
    for (const gt of doc.gates) if (!onRoad(gt.x, gt.y)) warn(`gate ${gt.index} is off-road`, { kind: 'gate', ref: gt });
    for (const n of g.nodes) if (!onRoad(n.x, n.y)) warn(`node '${n.name}' is off-road`, { kind: 'node', ref: n });
    for (const s of doc.spawns) if (!onRoad(s.x, s.y)) warn(`spawn '${s.name}' is off-road`, { kind: 'spawn', ref: s });

    // deeper drivability lint
    for (let i = 0; i < g.edges.length; i++) {
      const e = g.edges[i];
      const a = byName[e.from], b = byName[e.to];
      if (!a || !b) continue;
      const samples = 12;
      let off = 0;
      for (let k = 1; k < samples; k++) {
        const t = k / samples;
        const x = a.x + (b.x - a.x) * t;
        const y = a.y + (b.y - a.y) * t;
        if (!onRoad(x, y)) off++;
      }
      if (off > 0) warn(`edge ${e.from}->${e.to} crosses off-road for ${off}/${samples - 1} sample points`, { kind: 'edge', ref: e });
      const len = Math.hypot(b.x - a.x, b.y - a.y);
      if (len < 40) warn(`edge ${e.from}->${e.to} is very short (${Math.round(len)}px)`, { kind: 'edge', ref: e });
    }
    for (const s of doc.spawns) {
      if (doc.graph.nodes.length) {
        let best = Infinity;
        for (const n of doc.graph.nodes) best = Math.min(best, Math.hypot(n.x - s.x, n.y - s.y));
        if (best > 260) warn(`spawn '${s.name}' is far from the road graph (${Math.round(best)}px)`, { kind: 'spawn', ref: s });
      }
    }

    const inBounds = (x, y) => x >= 0 && x <= w.width && y >= 0 && y <= w.height;
    const boundsTargets = [
      ...doc.gates.map((x) => ({ kind: 'gate', ref: x, x: x.x, y: x.y })),
      ...g.nodes.map((x) => ({ kind: 'node', ref: x, x: x.x, y: x.y })),
      ...doc.spawns.map((x) => ({ kind: 'spawn', ref: x, x: x.x, y: x.y })),
      ...Object.entries(doc.services).map(([key, x]) => ({ kind: 'service', ref: x, key, x: x.x, y: x.y })),
      ...(doc.fountain ? [{ kind: 'fountain', ref: doc.fountain, x: doc.fountain.x, y: doc.fountain.y }] : []),
      ...doc.buildings.map((x) => ({ kind: 'building', ref: x, x: x.x, y: x.y })),
      ...doc.props.map((x) => ({ kind: 'prop', ref: x, x: x.x, y: x.y })),
      ...doc.cars.map((x) => ({ kind: 'car', ref: x, x: x.x, y: x.y })),
    ];
    for (const e of boundsTargets) {
      if (!inBounds(e.x, e.y)) { err(`a ${e.kind} sits outside the world bounds`, e); break; }
    }

    state.issues = issues;
    renderIssues();
    renderGraphStats();
    $('publishBtn').disabled = issues.some((i) => i.level === 'error');
  }

  function locateIssue(issue) {
    if (!issue || !issue.target) return;
    const t = issue.target;
    // resolve stale refs by matching coordinates/name as fallback
    let sel = t;
    if (t.kind === 'edge') {
      const found = state.doc.graph.edges.find((e) => e === t.ref || (e.from === t.ref.from && e.to === t.ref.to));
      if (found) sel = { kind: 'edge', ref: found };
      else return;
    } else if (t.kind === 'service') {
      const key = t.key || Object.keys(state.doc.services).find((k) => state.doc.services[k] === t.ref);
      const ref = (key && state.doc.services[key]) || t.ref;
      sel = { kind: 'service', ref, key };
    } else {
      const list = listFor(t.kind);
      const ref = (list && list.includes(t.ref)) ? t.ref : t.ref;
      sel = { kind: t.kind, ref };
    }
    setSelection(sel);
    // pan to target if it has coordinates
    const r = sel.ref;
    if (r && Number.isFinite(r.x) && Number.isFinite(r.y)) {
      const cw = cv.clientWidth, ch = cv.clientHeight;
      state.view.x = r.x - cw / (2 * state.view.scale);
      state.view.y = r.y - ch / (2 * state.view.scale);
    } else if (sel.kind === 'edge') {
      const byName = {};
      for (const n of state.doc.graph.nodes) byName[n.name] = n;
      const a = byName[sel.ref.from], b = byName[sel.ref.to];
      if (a && b) {
        const cx = (a.x + b.x) / 2, cy = (a.y + b.y) / 2;
        state.view.x = cx - cv.clientWidth / (2 * state.view.scale);
        state.view.y = cy - cv.clientHeight / (2 * state.view.scale);
      }
    }
    renderProps();
    draw();
  }

  function renderIssues() {
    const box = $('issues');
    box.textContent = '';
    if (!state.issues.length) {
      const div = document.createElement('div');
      div.className = 'clean';
      div.textContent = '✓ ready to publish';
      box.append(div);
      return;
    }
    for (const issue of state.issues) {
      const div = document.createElement('div');
      div.className = 'issue ' + issue.level;
      div.textContent = (issue.level === 'error' ? '✗ ' : '⚠ ') + issue.m;
      if (issue.target) {
        div.title = 'Click to locate';
        div.addEventListener('click', () => locateIssue(issue));
      }
      box.append(div);
    }
  }

  // ------------------------------------------------------- save / publish
  function markDirty() {
    if (!state.dirty) {
      state.dirty = true;
      setMsg('unsaved changes', '#e8c34a');
    }
    scheduleAutosave();
  }

  // Fill in the derived bits a hand-drawn map leaves blank: spawn loop index
  // (nearest loop node, the same fallback the game applies) and service-node
  // goal cleanup.
  function normalize() {
    const doc = state.doc;
    if (doc.graph.nodes.length) {
      const check = RoadGraph.validate(doc.graph);
      if (check.ok) {
        const compiled = RoadGraph.compile(doc.graph);
        for (const s of doc.spawns) {
          if (!Number.isInteger(s.wp) || s.wp < 0 || s.wp >= compiled.nodes.length) {
            s.wp = compiled.nearestIdx(s.x, s.y);
          }
        }
      }
    }
    for (const n of doc.graph.nodes) {
      if (n.kind !== 'service') n.goal = '';
    }
    // the fountain is two entities at one point (services plaza + visual
    // basin); if a path other than the paired drag ever moved one alone —
    // the props panel, say — re-sync the basin to the plaza so a saved or
    // published map can't ship them apart
    if (doc.fountain && doc.services.fountain) {
      doc.fountain.x = doc.services.fountain.x;
      doc.fountain.y = doc.services.fountain.y;
    }
  }

  function buildProjectJson() {
    normalize();
    return LdtkExport.buildProject(state.doc, {
      identifier: state.meta.name || 'Course',
      createdBy: 'Lightning Racer map editor',
    });
  }

  function saveFile() {
    try {
      const project = buildProjectJson();
      const blob = new Blob([JSON.stringify(project, null, '\t') + '\n'], { type: 'application/json' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      const id = slug(state.meta.id) || 'course';
      a.download = `${id}.ldtk`;
      a.click();
      URL.revokeObjectURL(a.href);
      state.dirty = false;
      clearDraft();
      setMsg(`saved ${id}.ldtk`, '#7ab86a');
    } catch (e) {
      setMsg('save failed: ' + e.message, '#d05545');
    }
  }

  function testDrive() {
    validate();
    if (state.issues.some((i) => i.level === 'error')) {
      setMsg('fix the errors before test driving', '#d05545');
      return;
    }
    try {
      const project = buildProjectJson();
      localStorage.setItem('lr-editor-testdrive-course', JSON.stringify(project));
      const w = window.open('/sandbox.html?testdrive=1', '_blank');
      if (!w) setMsg('popup blocked - allow popups or open /sandbox.html manually', '#d05545');
      else setMsg('opened local sandbox test drive', '#7ab86a');
    } catch (e) {
      setMsg('test drive failed: ' + e.message, '#d05545');
    }
  }

  async function publish() {
    validate();
    if (state.issues.some((i) => i.level === 'error')) {
      setMsg('fix the errors before publishing', '#d05545');
      return;
    }
    const id = slug(state.meta.id);
    if (!id) { setMsg('give the map an id first', '#d05545'); return; }
    const btn = $('publishBtn');
    btn.disabled = true;
    setMsg('publishing…', '#e8c34a');
    try {
      const payload = {
        id,
        name: state.meta.name || id,
        author: state.meta.author || '',
        max: state.meta.max ? Number(state.meta.max) : undefined,
        preview: state.meta.preview || '#d4a56a',
        ldtk: buildProjectJson(),
      };
      const res = await fetch('/api/publish', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const out = await res.json().catch(() => null);
      if (res.ok && out && out.ok) {
        state.dirty = false;
        clearDraft();
        setMsg(`published '${out.id}' — reload the game to drive it`, '#7ab86a');
      } else {
        setMsg('publish refused: ' + ((out && out.error) || `HTTP ${res.status}`), '#d05545');
      }
    } catch (e) {
      setMsg('publish failed: ' + e.message, '#d05545');
    }
    btn.disabled = false;
    validate();
  }

  function slug(s) {
    return String(s || '').toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 32);
  }

  let msgTimer = null;
  function setMsg(text, color) {
    const el = $('msg');
    el.textContent = text;
    el.style.color = color || 'var(--text)';
    if (msgTimer) clearTimeout(msgTimer);
    if (text !== 'unsaved changes') {
      msgTimer = setTimeout(() => { el.textContent = ''; }, 6000);
    }
  }

  // ----------------------------------------------------------------- load
  async function loadManifest() {
    const select = $('loadSelect');
    let entries = [];
    try {
      const res = await fetch('assets/courses/courses.json');
      const manifest = await res.json();
      entries = (Array.isArray(manifest.courses) ? manifest.courses : [])
        .filter((c) => c && c.id && c.file);
    } catch {
      entries = [];
    }
    select.textContent = '';
    const placeholder = document.createElement('option');
    placeholder.value = '';
    placeholder.textContent = 'load map…';
    select.append(placeholder);
    for (const entry of entries) {
      const opt = document.createElement('option');
      opt.value = entry.id;
      opt.textContent = `${entry.name || entry.id} (${entry.author || 'unknown'})`;
      select.append(opt);
    }
    select.addEventListener('change', () => {
      if (select.value) loadCourse(select.value, entries);
    });
    const wanted = new URLSearchParams(location.search).get('course');
    if (wanted && entries.some((e) => e.id === wanted)) {
      select.value = wanted;
      await loadCourse(wanted, entries);
    }
  }

  async function loadCourse(id, entries) {
    const entry = (entries || []).find((e) => e.id === id);
    if (!entry) return;
    if (!confirmDiscard()) return;
    try {
      // absolute under /assets/ — a bare entry.file would resolve against
      // /editor.html and miss the static route
      const res = await fetch('assets/courses/' + entry.file);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = await res.json();
      const doc = window.DustLdk.parse(json);
      if (!doc) throw new Error('unparseable course file');
      // course files written before the ramps layer landed parse without one
      if (!Array.isArray(doc.ramps)) doc.ramps = [];
      state.doc = doc;
      state.meta = {
        id: entry.id,
        name: entry.name || entry.id,
        author: entry.author || '',
        max: entry.max != null ? String(entry.max) : '',
        preview: /^#/.test(String(entry.preview || '')) ? String(entry.preview) : '#d4a56a',
      };
      syncMetaInputs();
      syncWorldInputs();
      setSelection(null);
      state.dirty = false;
      clearDraft();
      resetHistory();
      fitView();
      renderProps();
      validate();
      setMsg(`loaded '${entry.id}' — editing forks it (publish under a new id)`, '#9ad0e0');
    } catch (e) {
      setMsg(`load failed: ${e.message}`, '#d05545');
    }
  }

  function newMap() {
    if (!confirmDiscard()) return;
    clearDraft();
    state.doc = newTemplate();
    state.meta = { id: '', name: 'New Map', author: '', max: '', preview: '#d4a56a' };
    setSelection(null);
    state.dirty = false;
    resetHistory();
    syncMetaInputs();
    syncWorldInputs();
    fitView();
    renderProps();
    validate();
    setMsg('new map — give it an id, then Publish', '#9ad0e0');
  }

  // ------------------------------------------------------------- top bar
  // Replacing the map (New / load / import) is the one place work can be
  // lost on purpose — ask first whenever there is anything unsaved.
  function confirmDiscard() {
    if (!state.dirty) return true;
    return window.confirm(
      'This map has unsaved changes.\n\n' +
      'A draft is autosaved in your browser, but the map is not saved or published.\n\n' +
      'Discard the current map and continue?');
  }

  function syncMetaInputs() {
    $('metaId').value = state.meta.id;
    $('metaName').value = state.meta.name;
    $('metaAuthor').value = state.meta.author;
    $('metaMax').value = state.meta.max;
    $('metaPreview').value = state.meta.preview;
  }
  function syncWorldInputs() {
    $('worldW').value = state.doc.world.width;
    $('worldH').value = state.doc.world.height;
    $('worldWall').value = state.doc.world.wall;
  }

  $('metaId').addEventListener('input', () => { state.meta.id = $('metaId').value; });
  $('metaName').addEventListener('input', () => { state.meta.name = $('metaName').value; });
  $('metaAuthor').addEventListener('input', () => { state.meta.author = $('metaAuthor').value; });
  $('metaMax').addEventListener('input', () => { state.meta.max = $('metaMax').value; });
  $('metaPreview').addEventListener('input', () => { state.meta.preview = $('metaPreview').value; });

  $('worldW').addEventListener('change', () => {
    snapshot('resize world');
    state.doc.world.width = Math.max(0, Number($('worldW').value) || 0);
    markDirty(); validate(); draw();
  });
  $('worldH').addEventListener('change', () => {
    snapshot('resize world');
    state.doc.world.height = Math.max(0, Number($('worldH').value) || 0);
    markDirty(); validate(); draw();
  });
  $('worldWall').addEventListener('change', () => {
    snapshot('resize world');
    state.doc.world.wall = Math.max(0, Number($('worldWall').value) || 0);
    markDirty(); validate(); draw();
  });

  $('newBtn').addEventListener('click', newMap);
  $('saveBtn').addEventListener('click', saveFile);
  const testDriveBtn = $('testDriveBtn');
  if (testDriveBtn) testDriveBtn.addEventListener('click', testDrive);
  $('publishBtn').addEventListener('click', publish);

  // ---------------------------------------------------------- .ldtk import
  async function importFileObject(file) {
    if (!file) return;
    if (!confirmDiscard()) return;
    try {
      const json = JSON.parse(await file.text());
      const doc = window.DustLdk.parse(json);
      if (!doc) throw new Error('not a Lightning Racer course file');
      state.doc = doc;
      const base = file.name.replace(/\.(ldtk|json)$/i, '') || 'imported';
      state.meta = { id: slug(base), name: base, author: '', max: '', preview: '#d4a56a' };
      syncMetaInputs();
      syncWorldInputs();
      setSelection(null);
      state.dirty = false;
      clearDraft();
      resetHistory();
      fitView();
      renderProps();
      validate();
      setMsg(`imported '${base}' - give it an id, then Publish`, '#9ad0e0');
    } catch (e) {
      setMsg(`import failed: ${e.message}`, '#d05545');
    }
  }
  $('importBtn').addEventListener('click', () => $('importFile').click());
  $('importFile').addEventListener('change', async () => {
    const input = $('importFile');
    const file = input.files && input.files[0];
    await importFileObject(file);
    input.value = ''; // allow re-importing the same file after an edit
  });
  // drag-and-drop .ldtk import
  const wrap = $('canvasWrap');
  wrap.addEventListener('dragover', (e) => { e.preventDefault(); wrap.classList.add('dragover'); });
  wrap.addEventListener('dragleave', () => wrap.classList.remove('dragover'));
  wrap.addEventListener('drop', async (e) => {
    e.preventDefault();
    wrap.classList.remove('dragover');
    const file = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
    if (file) await importFileObject(file);
  });

  // gate indices must be unique 0..N-1; renumber reassigns them in the
  // order the gates currently sit on the map (ties keep file order)
  function renumberGates() {
    const doc = state.doc;
    if (doc.gates.length < 2) { setMsg('need at least two gates to renumber', 'var(--dim)'); return; }
    snapshot('renumber gates');
    const order = doc.gates.map((g, i) => ({ g, i }))
      .sort((a, b) => (a.g.index - b.g.index) || (a.i - b.i));
    order.forEach((item, pos) => { item.g.index = pos; });
    markDirty();
    renderProps();
    validate();
    draw();
    setMsg('gate indices renumbered 0..N-1', '#7ab86a');
  }
  $('renumberBtn').addEventListener('click', renumberGates);

  for (const btn of document.querySelectorAll('#palette .tool')) {
    btn.addEventListener('click', () => setTool(btn.dataset.tool));
  }
  $('snapChk').addEventListener('change', () => { state.snap = $('snapChk').checked; });
  $('labelsChk').addEventListener('change', () => { state.labels = $('labelsChk').checked; draw(); });

  // surface options from the ROAD_SURFACES registry (js/world.js)
  const surfaceSel = $('bandSurface');
  for (const name of Object.keys(ROAD_SURFACES)) {
    const opt = document.createElement('option');
    opt.value = name;
    opt.textContent = name;
    surfaceSel.append(opt);
  }
  surfaceSel.value = 'pavement';

  // road-size options from the ROAD_SIZES registry — the same presets the
  // property panel offers, so painting and editing agree on widths
  const sizeSel = $('bandSize');
  for (const [name, px] of Object.entries(ROAD_SIZES)) {
    const opt = document.createElement('option');
    opt.value = name;
    opt.textContent = `${name} (${px})`;
    sizeSel.append(opt);
  }
  sizeSel.value = 'main';

  // palette dropdowns come from the same registries the property panel uses,
  // so a key offered here is always a key the game renders
  const kindSel = (id, keys) => {
    const sel = $(id);
    for (const k of keys) {
      const opt = document.createElement('option');
      opt.value = k;
      opt.textContent = k;
      sel.append(opt);
    }
  };
  kindSel('buildingKind', Object.keys(BUILDING_DEFAULTS));
  kindSel('propKind', PROP_KEYS);
  kindSel('carKind', CAR_KEYS);
  $('buildingKind').value = 'gas_station';
  $('propKind').value = PROP_KEYS[0];
  $('carKind').value = CAR_KEYS[0];
  const refreshPreviews = () => {
    renderPreviewBox($('buildingPreview'), 'building', $('buildingKind').value);
    renderPreviewBox($('propPreview'), 'prop', $('propKind').value);
    renderPreviewBox($('carPreview'), 'car', $('carKind').value);
  };
  $('buildingKind').addEventListener('change', refreshPreviews);
  $('propKind').addEventListener('change', refreshPreviews);
  $('carKind').addEventListener('change', refreshPreviews);
  refreshPreviews();

  // view toggles
  $('snapEntityChk').addEventListener('change', () => { state.snapEntity = $('snapEntityChk').checked; });
  $('aiPathChk').addEventListener('change', () => { state.showAiPath = $('aiPathChk').checked; draw(); });
  $('texturesChk').addEventListener('change', () => { state.showTextures = $('texturesChk').checked; draw(); });
  const bindLayer = (id, key) => $(id).addEventListener('change', () => { state.layers[key] = $(id).checked; draw(); });
  bindLayer('layerBands', 'bands');
  bindLayer('layerDecor', 'decor');
  bindLayer('layerGraph', 'graph');
  bindLayer('layerGates', 'gates');
  bindLayer('layerRamps', 'ramps');
  bindLayer('layerSpawns', 'spawns');
  bindLayer('layerServices', 'services');

  // asset browser
  function openAssetBrowser() {
    const body = $('assetBrowserBody');
    body.textContent = '';
    const groups = [
      { title: 'Buildings', kind: 'building', keys: Object.keys(BUILDING_DEFAULTS), apply: (k) => { setTool('building'); $('buildingKind').value = k; refreshPreviews(); } },
      { title: 'Props', kind: 'prop', keys: PROP_KEYS, apply: (k) => { setTool('prop'); $('propKind').value = k; refreshPreviews(); } },
      { title: 'Parked cars', kind: 'car', keys: CAR_KEYS, apply: (k) => { setTool('car'); $('carKind').value = k; refreshPreviews(); } },
      { title: 'AI spawn vehicles', kind: 'spawn', keys: AI_KEYS, apply: (k) => { setTool('spawn'); /* spawn key chosen in property panel */ setMsg(`spawn tool active — pick key '${k}' in selection panel after placing`, '#9ad0e0'); } },
    ];
    for (const g of groups) {
      const sec = document.createElement('div');
      sec.className = 'assetGroup';
      const h = document.createElement('h4'); h.textContent = g.title; sec.append(h);
      const grid = document.createElement('div'); grid.className = 'assetGrid';
      for (const key of g.keys) {
        const card = document.createElement('div');
        card.className = 'assetCard';
        card.dataset.kind = g.kind;
        card.dataset.key = key;
        card.title = key;
        const info = previewFor(g.kind, key);
        if (info && info.canvas) {
          const thumb = makeCanvasLocal(info.canvas.width, info.canvas.height);
          const tctx = thumb.getContext('2d');
          tctx.imageSmoothingEnabled = false;
          tctx.drawImage(info.canvas, 0, 0);
          const max = 96;
          const s = Math.min(1, max / Math.max(thumb.width, thumb.height));
          thumb.style.width = Math.round(thumb.width * s) + 'px';
          thumb.style.height = Math.round(thumb.height * s) + 'px';
          card.append(thumb);
        }
        const name = document.createElement('div'); name.className = 'name'; name.textContent = key;
        const dim = document.createElement('div'); dim.className = 'dim';
        dim.textContent = info ? `${info.w}×${info.h}` : '';
        card.append(name, dim);
        card.addEventListener('click', () => { g.apply(key); closeModal('assetBrowser'); });
        grid.append(card);
      }
      sec.append(grid);
      body.append(sec);
    }
    openModal('assetBrowser');
  }
  function openModal(id) { const el = $(id); if (el) { el.classList.add('open'); el.setAttribute('aria-hidden', 'false'); } }
  function closeModal(id) { const el = $(id); if (el) { el.classList.remove('open'); el.setAttribute('aria-hidden', 'true'); } }
  $('assetBrowserBtn').addEventListener('click', openAssetBrowser);
  $('assetBrowserClose').addEventListener('click', () => closeModal('assetBrowser'));
  $('assetBrowser').addEventListener('click', (e) => { if (e.target === $('assetBrowser')) closeModal('assetBrowser'); });

  // shortcuts/help
  function openHelp() {
    const body = $('helpBody');
    body.textContent = '';
    const items = [
      ['V', 'Select tool'], ['B', 'Paint band'], ['G', 'Place gate'], ['J', 'Place ramp'], ['N', 'Node tool'], ['E', 'Edge tool'],
      ['T', 'Traffic spawn'], ['S', 'Service marker'], ['F', 'Fountain'],
      ['Arrow keys', 'Nudge selection (1px)'], ['Shift + Arrow', 'Nudge selection (10px)'],
      ['Ctrl/Cmd + Z', 'Undo'], ['Ctrl/Cmd + Y / Shift+Z', 'Redo'],
      ['Ctrl/Cmd + D', 'Duplicate selection'], ['Ctrl/Cmd + C', 'Copy selection'], ['Ctrl/Cmd + V', 'Paste at cursor'],
      ['Delete / Backspace', 'Delete selection'], ['Space drag / middle drag', 'Pan view'], ['Mouse wheel', 'Zoom'],
      ['?', 'Toggle this help'],
      ['Drag .ldtk onto canvas', 'Import a course file'],
      ['Test Drive', 'Open current draft in local offline sandbox'],
      ['Click issue', 'Locate/focus the entity'],
      ['Shift + click', 'Add/remove from multi-selection'],
      ['Align/Distribute buttons', 'Batch-align selected items (2+/3+)'],
      ['Send back / Bring front', 'Reorder selected band/decor item'],
      ['Layers checkboxes', 'Show/hide bands/decor/graph/gates/ramps/spawns/services'],
      ['Graph panel', 'Select loop/spurs/bad edges, reverse selected edge(s)'],
      ['Select type / Focus', 'Bulk-select entity type or focus current selection'],
      ['Graph inspector', 'Node/edge degree, loop membership and edge length'],
    ];
    for (const [k, v] of items) {
      const row = document.createElement('div');
      const kb = document.createElement('kbd'); kb.textContent = k;
      row.append(kb, document.createTextNode(' — ' + v));
      body.append(row);
    }
    openModal('helpModal');
  }
  $('helpBtn').addEventListener('click', openHelp);
  $('helpClose').addEventListener('click', () => closeModal('helpModal'));
  $('helpModal').addEventListener('click', (e) => { if (e.target === $('helpModal')) closeModal('helpModal'); });

  // selection batch actions
  $('alignLeftBtn').addEventListener('click', () => alignSelection('left'));
  $('alignTopBtn').addEventListener('click', () => alignSelection('top'));
  $('distributeHBtn').addEventListener('click', () => distributeSelection('h'));
  $('distributeVBtn').addEventListener('click', () => distributeSelection('v'));
  $('zBackBtn').addEventListener('click', () => reorderSelection('back'));
  $('zFrontBtn').addEventListener('click', () => reorderSelection('front'));
  $('focusSelBtn').addEventListener('click', focusSelection);
  $('selectTypeBtn').addEventListener('click', () => selectByType($('selectType').value));
  $('frameAllBtn').addEventListener('click', () => {
    // frame all visible content (fallback to fitView)
    const doc = state.doc;
    const pts = [];
    for (const g of doc.gates) pts.push([g.x, g.y, 12]);
    for (const n of doc.graph.nodes) pts.push([n.x, n.y, 10]);
    for (const s of doc.spawns) pts.push([s.x, s.y, 12]);
    for (const p of doc.props) pts.push([p.x, p.y, 16]);
    for (const c of doc.cars) pts.push([c.x, c.y, 16]);
    for (const b of doc.buildings) { pts.push([b.x - b.w/2, b.y - b.h/2, 0]); pts.push([b.x + b.w/2, b.y + b.h/2, 0]); }
    for (const b of doc.bands) { pts.push([b.x, b.y, 0]); pts.push([b.x + b.w, b.y + b.h, 0]); }
    for (const k of Object.keys(doc.services || {})) { const it = doc.services[k]; pts.push([it.x, it.y, it.r || 20]); }
    if (!pts.length) { fitView(); return; }
    let minX=Infinity,minY=Infinity,maxX=-Infinity,maxY=-Infinity;
    for (const [x,y,pad] of pts) { minX=Math.min(minX,x-pad); minY=Math.min(minY,y-pad); maxX=Math.max(maxX,x+pad); maxY=Math.max(maxY,y+pad); }
    const pad = 80; const w=Math.max(200,(maxX-minX)+pad*2); const h=Math.max(200,(maxY-minY)+pad*2);
    const cx=(minX+maxX)/2, cy=(minY+maxY)/2;
    const scale=Math.min(cv.clientWidth/w, cv.clientHeight/h, 2);
    state.view.scale=Math.max(0.04,Math.min(8,scale));
    state.view.x=cx-(cv.clientWidth/state.view.scale)/2;
    state.view.y=cy-(cv.clientHeight/state.view.scale)/2;
    $('zoomLabel').textContent=Math.round(state.view.scale*100)+'%';
    draw();
  });

  // graph helpers
  $('selLoopBtn').addEventListener('click', () => selectGraphEdges((e) => !!e.through, 'loop'));
  $('selSpursBtn').addEventListener('click', () => selectGraphEdges((e) => !e.through, 'spur'));
  $('selBadEdgesBtn').addEventListener('click', () => {
    const byName = {};
    for (const n of state.doc.graph.nodes) byName[n.name] = n;
    selectGraphEdges((e) => !byName[e.from] || !byName[e.to], 'bad');
  });
  $('selectIssueTargetsBtn').addEventListener('click', () => {
    const hits = [];
    const seen = new Set();
    for (const issue of state.issues) {
      if (!issue.target || !issue.target.ref) continue;
      const id = entityId(issue.target.ref);
      if (seen.has(id)) continue;
      seen.add(id);
      hits.push({ kind: issue.target.kind, ref: issue.target.ref, key: issue.target.key });
    }
    if (!hits.length) { setMsg('no locatable issue targets', 'var(--dim)'); return; }
    state.sels = hits;
    state.sel = hits[hits.length - 1];
    renderProps();
    draw();
    setMsg(`selected ${hits.length} issue target${hits.length === 1 ? '' : 's'}`, '#9ad0e0');
  });
  $('selOrphansBtn').addEventListener('click', () => {
    const used = new Set();
    for (const e of state.doc.graph.edges) { used.add(e.from); used.add(e.to); }
    const hits = state.doc.graph.nodes.filter((n) => !used.has(n.name)).map((n) => ({ kind: 'node', ref: n }));
    if (!hits.length) { setMsg('no orphan nodes', 'var(--dim)'); return; }
    state.sels = hits; state.sel = hits[hits.length - 1];
    renderProps(); draw();
    setMsg(`selected ${hits.length} orphan node${hits.length === 1 ? '' : 's'}`, '#9ad0e0');
  });
  $('selConnectedBtn').addEventListener('click', () => {
    const names = new Set();
    for (const s of selectedList()) {
      if (s.kind === 'node') names.add(s.ref.name);
      if (s.kind === 'edge') { names.add(s.ref.from); names.add(s.ref.to); }
    }
    if (!names.size) { setMsg('select a node or edge first', 'var(--dim)'); return; }
    const hits = [];
    for (const e of state.doc.graph.edges) {
      if (names.has(e.from) || names.has(e.to)) hits.push({ kind: 'edge', ref: e });
    }
    for (const n of state.doc.graph.nodes) {
      if (names.has(n.name)) hits.push({ kind: 'node', ref: n });
    }
    if (!hits.length) { setMsg('no connected graph items', 'var(--dim)'); return; }
    state.sels = hits;
    state.sel = hits[hits.length - 1];
    renderProps(); draw();
    setMsg(`selected ${hits.length} connected item${hits.length === 1 ? '' : 's'}`, '#9ad0e0');
  });
  $('reverseEdgeBtn').addEventListener('click', () => {
    const edges = selectedList().filter((s) => s.kind === 'edge');
    if (!edges.length) { setMsg('select one or more edges to reverse', 'var(--dim)'); return; }
    snapshot(`reverse ${edges.length} edge${edges.length === 1 ? '' : 's'}`);
    for (const s of edges) {
      const t = s.ref.from; s.ref.from = s.ref.to; s.ref.to = t;
    }
    markDirty(); validate(); draw(); renderProps();
    setMsg(`reversed ${edges.length} edge${edges.length === 1 ? '' : 's'}`, '#7ab86a');
  });

  // ----------------------------------------------------------------- init
  window.addEventListener('resize', resizeCanvas);
  const hasCourseParam = !!new URLSearchParams(location.search).get('course');
  if (!hasCourseParam && restoreDraft()) {
    // a draft beats a blank template: refresh lands you back where you left off
    state.dirty = true;
    setMsg('restored unsaved draft from your browser', '#e8c34a');
  } else {
    state.doc = newTemplate();
  }
  syncMetaInputs();
  syncWorldInputs();
  resizeCanvas();
  fitView();
  setTool('select');
  renderProps();
  validate();
  loadManifest();

  // leaving with unsaved work is the one loss refresh can't take back —
  // webdriver (Playwright) navigates deliberately, so never block it there
  window.addEventListener('beforeunload', (e) => {
    if (!state.dirty || navigator.webdriver) return;
    e.preventDefault();
    e.returnValue = '';
  });

  // test hook (tests/editor.spec.js): drive the editor headlessly
  window.__editor = {
    state,
    setTool,
    placeAt,
    hitTest,
    validate,
    buildProjectJson,
    newMap,
    loadCourse,
    toWorld,
    toScreen: (wx, wy) => ({
      x: (wx - state.view.x) * state.view.scale,
      y: (wy - state.view.y) * state.view.scale,
    }),
    fitView,
    undo,
    redo,
    renderProps,
    setSelection,
    draw,
    graphStats,
    redo,
    deleteSel,
    duplicateSel,
    copySel,
    pasteClip,
    renumberGates,
  };
})();
