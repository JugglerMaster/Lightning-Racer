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
    sel: null,            // {kind, ref, key?} — key only for services
    view: { x: 0, y: 0, scale: 1 },
    snap: true,
    labels: true,
    edgeFrom: null,       // pending edge source node (node tool flow)
    drag: null,           // {ent, kind, startWX, startWY, ox, oy, moved}
    bandDrag: null,       // {x0, y0, x1, y1} rubber band while painting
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
        { band: 'left',   surface: 'asphalt', pad: false, x: 200,  y: 200,  w: 100, h: 1200 },
        { band: 'right',  surface: 'asphalt', pad: false, x: 2100, y: 200,  w: 100, h: 1200 },
        { band: 'top',    surface: 'asphalt', pad: false, x: 200,  y: 200,  w: 2000, h: 100 },
        { band: 'bottom', surface: 'asphalt', pad: false, x: 200,  y: 1300, w: 2000, h: 100 },
      ],
      gates: [
        { index: 0, kind: 'finish', x: 1200, y: 250 },
        { index: 1, kind: 'checkpoint', x: 2150, y: 800 },
      ],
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

    // road bands
    for (const b of doc.bands) {
      ctx.fillStyle = surfaceColor(b.surface);
      ctx.fillRect(b.x, b.y, b.w, b.h);
      ctx.strokeStyle = 'rgba(0,0,0,0.25)';
      ctx.lineWidth = line(1);
      ctx.strokeRect(b.x, b.y, b.w, b.h);
      // centre-line dashes on the ring bands (matches the in-game look)
      if (['top', 'bottom', 'left', 'right'].includes(b.band)) {
        ctx.strokeStyle = 'rgba(233,231,222,0.55)';
        ctx.lineWidth = line(2);
        ctx.setLineDash([line(18), line(14)]);
        ctx.beginPath();
        if (b.w >= b.h) {
          const cy = b.y + b.h / 2;
          ctx.moveTo(b.x + 6, cy); ctx.lineTo(b.x + b.w - 6, cy);
        } else {
          const cx = b.x + b.w / 2;
          ctx.moveTo(cx, b.y + 6); ctx.lineTo(cx, b.y + b.h - 6);
        }
        ctx.stroke();
        ctx.setLineDash([]);
      }
    }

    // buildings / props / cars (decor carried through round-trips)
    for (const b of doc.buildings) {
      ctx.fillStyle = '#7a8a9a';
      ctx.fillRect(b.x - b.w / 2, b.y - b.h / 2, b.w, b.h);
      ctx.strokeStyle = 'rgba(0,0,0,0.3)';
      ctx.lineWidth = line(1);
      ctx.strokeRect(b.x - b.w / 2, b.y - b.h / 2, b.w, b.h);
    }
    for (const p of doc.props) {
      ctx.fillStyle = '#6a8a4a';
      ctx.beginPath(); ctx.arc(p.x, p.y, line(7), 0, Math.PI * 2); ctx.fill();
    }
    for (const c of doc.cars) {
      ctx.fillStyle = '#c04040';
      ctx.save();
      ctx.translate(c.x, c.y);
      ctx.rotate(c.rotation || 0);
      ctx.fillRect(-line(9), -line(5), line(18), line(10));
      ctx.restore();
    }

    // services (interaction radii)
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

    // road graph: edges first (under nodes)
    const byName = {};
    for (const n of doc.graph.nodes) byName[n.name] = n;
    for (const e of doc.graph.edges) {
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
    for (const n of doc.graph.nodes) {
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
    for (const s of doc.spawns) {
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

    // gates: diamonds, index label, finish flagged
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

    // hover affordance: with Select, outline what a click would grab
    if (state.tool === 'select' && !state.drag && !state.resize &&
        !state.edgeDrag && !state.bandDrag && !state.pan) {
      const hov = hitTest(state.hover.x, state.hover.y);
      if (hov && !(state.sel && hov.ref === state.sel.ref)) drawHover(hov);
    }

    // selection highlight
    if (state.sel) drawSelection(state.sel);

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
    if (state.bandDrag) {
      const b = normRect(state.bandDrag);
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = line(2);
      ctx.setLineDash([line(8), line(6)]);
      ctx.strokeRect(b.x, b.y, b.w, b.h);
      ctx.setLineDash([]);
    }

    // labels in screen space (constant size at any zoom)
    if (state.labels) drawLabels(dpr);

    ctx.setTransform(1, 0, 0, 1, 0, 0);
  }

  function drawSelection(sel) {
    const line = (px) => px / state.view.scale;
    const pad = line(6);
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = line(2);
    ctx.setLineDash([line(6), line(4)]);
    const r = sel.ref;
    if (sel.kind === 'band') {
      ctx.strokeRect(r.x - pad, r.y - pad, r.w + pad * 2, r.h + pad * 2);
    } else if (sel.kind === 'building') {
      ctx.strokeRect(r.x - r.w / 2 - pad, r.y - r.h / 2 - pad, r.w + pad * 2, r.h + pad * 2);
    } else if (sel.kind === 'service') {
      ctx.beginPath(); ctx.arc(r.x, r.y, (r.r || 64) + pad, 0, Math.PI * 2); ctx.stroke();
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
    for (const g of doc.gates) if (near(g.x, g.y)) return { kind: 'gate', ref: g };
    for (const n of doc.graph.nodes) if (near(n.x, n.y)) return { kind: 'node', ref: n };
    for (const s of doc.spawns) if (near(s.x, s.y)) return { kind: 'spawn', ref: s };
    for (const kind of Object.keys(doc.services)) {
      const s = doc.services[kind];
      if (near(s.x, s.y)) return { kind: 'service', ref: s, key: kind };
    }
    if (doc.fountain && near(doc.fountain.x, doc.fountain.y)) return { kind: 'fountain', ref: doc.fountain };
    for (const p of doc.props) if (near(p.x, p.y)) return { kind: 'prop', ref: p };
    for (const c of doc.cars) if (near(c.x, c.y)) return { kind: 'car', ref: c };
    // rectangles
    for (const b of doc.buildings) {
      if (wx >= b.x - b.w / 2 - tol && wx <= b.x + b.w / 2 + tol &&
          wy >= b.y - b.h / 2 - tol && wy <= b.y + b.h / 2 + tol) {
        return { kind: 'building', ref: b };
      }
    }
    // edges (point-to-segment)
    const byName = {};
    for (const n of doc.graph.nodes) byName[n.name] = n;
    for (const e of doc.graph.edges) {
      const a = byName[e.from], b = byName[e.to];
      if (!a || !b) continue;
      if (distToSegment(wx, wy, a.x, a.y, b.x, b.y) <= tol + 3) return { kind: 'edge', ref: e };
    }
    for (const band of doc.bands) {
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

  function handlePositions(b) {
    const mx = (b.left + b.right) / 2, my = (b.top + b.bottom) / 2;
    return [
      ['nw', b.left, b.top], ['n', mx, b.top], ['ne', b.right, b.top],
      ['w', b.left, my], ['e', b.right, my],
      ['sw', b.left, b.bottom], ['s', mx, b.bottom], ['se', b.right, b.bottom],
    ];
  }

  // what a Select-tool click on a handle would start; handles sit on top of
  // plain hit testing (the edge-end tolerance is smaller than the node's, so
  // a plain click that misses the handle still selects the node)
  function handleHit(wx, wy) {
    const sel = state.sel;
    if (!sel || state.tool !== 'select') return null;
    const tol = 8 / state.view.scale + 2;
    if (sel.kind === 'band' || sel.kind === 'building') {
      const b = boundsOf(sel);
      for (const [name, hx, hy] of handlePositions(b)) {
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
      const b = boundsOf(sel);
      for (const [, hx, hy] of handlePositions(b)) {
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
  function setTool(tool) {
    state.tool = tool;
    state.edgeFrom = null;
    for (const btn of document.querySelectorAll('#palette .tool')) {
      btn.classList.toggle('active', btn.dataset.tool === tool);
    }
    $('bandOpts').style.display = tool === 'band' ? 'flex' : 'none';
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
    const x = snap(wx), y = snap(wy);
    snapshot(`place ${tool}`);
    if (tool === 'gate') {
      const g = { index: doc.gates.length, kind: doc.gates.length ? 'checkpoint' : 'finish', x, y };
      doc.gates.push(g);
      state.sel = { kind: 'gate', ref: g };
    } else if (tool === 'node') {
      let i = 1;
      const names = new Set(doc.graph.nodes.map((n) => n.name));
      while (names.has('n' + i)) i += 1;
      const n = { name: 'n' + i, kind: 'junction', goal: '', x, y };
      doc.graph.nodes.push(n);
      state.sel = { kind: 'node', ref: n };
    } else if (tool === 'spawn') {
      const s = { key: 'ai_comet', name: 'AI', x, y, heading: 0, cruise: 120, wp: 0 };
      doc.spawns.push(s);
      state.sel = { kind: 'spawn', ref: s };
    } else if (tool === 'service') {
      const kind = $('serviceKind').value;
      doc.services[kind] = { x, y, r: 64, label: kind.toUpperCase() };
      state.sel = { kind: 'service', ref: doc.services[kind], key: kind };
    } else if (tool === 'fountain') {
      doc.fountain = { x, y, r: 45 };
      doc.services.fountain = { x, y, r: 130, label: 'FOUNTAIN PLAZA' };
      state.sel = { kind: 'fountain', ref: doc.fountain };
    } else if (tool === 'building') {
      const key = $('buildingKind').value || 'gas_station';
      const def = BUILDING_DEFAULTS[key] || { w: 64, h: 48 };
      const b = { key, x, y, w: def.w, h: def.h, label: $('buildingLabel').value.trim() };
      if ($('buildingRefuel').checked) b.refuel = true;
      if ($('buildingRepair').checked) b.repair = true;
      if ($('buildingFood').checked) b.food = true;
      doc.buildings.push(b);
      state.sel = { kind: 'building', ref: b };
    } else if (tool === 'prop') {
      const p = { key: $('propKind').value, x, y };
      doc.props.push(p);
      state.sel = { kind: 'prop', ref: p };
    } else if (tool === 'car') {
      const c = { key: $('carKind').value, rotation: Number($('carRotation').value) || 0, x, y };
      doc.cars.push(c);
      state.sel = { kind: 'car', ref: c };
    }
    markDirty();
    renderProps();
    validate();
    draw();
  }

  function deleteSel() {
    const sel = state.sel;
    if (!sel) return;
    snapshot(`delete ${sel.kind}`);
    const doc = state.doc;
    const ref = sel.ref;
    if (sel.kind === 'gate') doc.gates.splice(doc.gates.indexOf(ref), 1);
    else if (sel.kind === 'node') {
      doc.graph.nodes.splice(doc.graph.nodes.indexOf(ref), 1);
      // edges referencing the node die with it
      doc.graph.edges = doc.graph.edges.filter(
        (e) => e.from !== ref.name && e.to !== ref.name);
    } else if (sel.kind === 'edge') doc.graph.edges.splice(doc.graph.edges.indexOf(ref), 1);
    else if (sel.kind === 'spawn') doc.spawns.splice(doc.spawns.indexOf(ref), 1);
    else if (sel.kind === 'service') delete doc.services[sel.key];
    else if (sel.kind === 'fountain') {
      doc.fountain = null;
      delete doc.services.fountain;
    } else if (sel.kind === 'prop') doc.props.splice(doc.props.indexOf(ref), 1);
    else if (sel.kind === 'car') doc.cars.splice(doc.cars.indexOf(ref), 1);
    else if (sel.kind === 'building') doc.buildings.splice(doc.buildings.indexOf(ref), 1);
    else if (sel.kind === 'band') doc.bands.splice(doc.bands.indexOf(ref), 1);
    state.sel = null;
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
    const sel = state.sel;
    if (!sel) return;
    const list = listFor(sel.kind);
    if (!list) { setMsg(`can't duplicate a ${sel.kind}`, 'var(--dim)'); return; }
    const copy = structuredClone(sel.ref);
    copy.x += 20;
    copy.y += 20;
    if (sel.kind === 'node') copy.name = uniqueNodeName(sel.ref.name);
    snapshot(`duplicate ${sel.kind}`);
    list.push(copy);
    state.sel = { kind: sel.kind, ref: copy, key: sel.key };
    markDirty();
    renderProps();
    validate();
    draw();
    setMsg(`duplicated ${sel.kind}`, '#7ab86a');
  }

  function copySel() {
    const sel = state.sel;
    if (!sel) return;
    if (!listFor(sel.kind)) { setMsg(`can't copy a ${sel.kind}`, 'var(--dim)'); return; }
    state.clip = { kind: sel.kind, key: sel.key || null, data: structuredClone(sel.ref) };
    setMsg(`copied ${sel.kind} — Ctrl+V pastes at the cursor`, '#9ad0e0');
  }

  function pasteClip() {
    const clip = state.clip;
    if (!clip) { setMsg('clipboard is empty', 'var(--dim)'); return; }
    const list = listFor(clip.kind);
    if (!list) { state.clip = null; return; }
    const copy = structuredClone(clip.data);
    if (hoverSeen) {
      copy.x = snap(state.hover.x);
      copy.y = snap(state.hover.y);
    } else {
      copy.x += 40;
      copy.y += 40;
    }
    if (clip.kind === 'node') copy.name = uniqueNodeName(copy.name);
    snapshot(`paste ${clip.kind}`);
    list.push(copy);
    state.sel = { kind: clip.kind, ref: copy, key: clip.key || undefined };
    markDirty();
    renderProps();
    validate();
    draw();
    setMsg(`pasted ${clip.kind}`, '#7ab86a');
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
      state.sel = hit;
      if (hit) {
        const r = hit.ref;
        state.drag = {
          sel: hit,
          startWX: wx, startWY: wy,
          ox: r.x - wx, oy: r.y - wy,
          moved: false,
        };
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
    if (['gate', 'node', 'spawn', 'service', 'fountain',
      'building', 'prop', 'car'].includes(tool)) {
      placeAt(tool, wx, wy);
      return;
    }
    if (tool === 'delete') {
      const hit = hitTest(wx, wy);
      if (hit) {
        state.sel = hit;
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
      if (!d.moved) { d.moved = true; snapshot(`move ${d.sel.kind}`); }
      const r = d.sel.ref;
      if (d.sel.kind === 'service' || d.sel.kind === 'band' || d.sel.kind === 'building' ||
          d.sel.kind === 'gate' || d.sel.kind === 'node' || d.sel.kind === 'spawn' ||
          d.sel.kind === 'fountain' || d.sel.kind === 'prop' || d.sel.kind === 'car') {
        r.x = snap(wpt.x + d.ox);
        r.y = snap(wpt.y + d.oy);
        syncFountainPair(d.sel);
        markDirty();
        renderProps();
        draw();
      }
      return;
    }
    if (state.bandDrag) {
      state.bandDrag.x1 = snap(wpt.x);
      state.bandDrag.y1 = snap(wpt.y);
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
        if (n) { state.sel = { kind: 'node', ref: n }; renderProps(); }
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
    if (state.bandDrag) {
      const b = normRect(state.bandDrag);
      state.bandDrag = null;
      if (b.w >= SNAP && b.h >= SNAP) {
        snapshot('draw band');
        const band = {
          band: $('bandName').value,
          surface: $('bandSurface').value,
          pad: $('bandPad').checked,
          x: b.x, y: b.y, w: b.w, h: b.h,
        };
        state.doc.bands.push(band);
        state.sel = { kind: 'band', ref: band };
        markDirty();
        renderProps();
        validate();
      }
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
      snapshot(`nudge ${state.sel.kind}`, `nudge:${entityId(state.sel.ref)}:${dx},${dy}`);
      state.sel.ref.x += dx * step;
      state.sel.ref.y += dy * step;
      syncFountainPair(state.sel);
      markDirty();
      renderProps();
      validate();
      draw();
      return;
    }
    const toolKeys = { v: 'select', b: 'band', g: 'gate', n: 'node', e: 'edge',
      t: 'spawn', s: 'service', f: 'fountain', h: 'building', p: 'prop', c: 'car',
      x: 'delete' };
    const tool = toolKeys[e.key.toLowerCase()];
    if (tool) { setTool(tool); return; }
    if (e.key === 'Delete' || e.key === 'Backspace') { deleteSel(); return; }
    if (e.key === 'Escape') {
      state.edgeFrom = null;
      state.sel = null;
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
      case 'node': return [
        { key: 'name', label: 'name', type: 'text', get: () => r.name, set: (v) => { renameNode(r, v); } },
        { key: 'kind', label: 'kind', type: 'select', options: ['junction', 'service'], get: () => r.kind, set: (v) => { r.kind = v; if (v !== 'service') r.goal = ''; } },
        { key: 'goal', label: 'goal', type: 'select', options: ['', 'refuel', 'repair'], get: () => r.goal || '', set: (v) => { r.goal = v; } },
        { key: 'x', label: 'x', type: 'num', get: () => r.x, set: (v) => { r.x = v; } },
        { key: 'y', label: 'y', type: 'num', get: () => r.y, set: (v) => { r.y = v; } },
      ];
      case 'edge': return [
        { key: 'from', label: 'from', type: 'text', readonly: true, get: () => r.from, set: () => {} },
        { key: 'to', label: 'to', type: 'text', readonly: true, get: () => r.to, set: () => {} },
        { key: 'through', label: 'loop edge', type: 'check', get: () => !!r.through, set: (v) => { r.through = v; } },
      ];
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

  function renderProps() {
    const box = $('props');
    box.textContent = '';
    const sel = state.sel;
    if (!sel) {
      const div = document.createElement('div');
      div.className = 'none';
      div.textContent = 'click something with Select';
      box.append(div);
      return;
    }
    const head = document.createElement('div');
    head.style.cssText = 'margin-bottom:8px;font-size:12px;color:var(--accent);text-transform:uppercase;letter-spacing:1px;';
    let headText = sel.kind;
    if (sel.kind === 'gate') headText = `gate ${sel.ref.index}`;
    else if (sel.kind === 'node') headText = `node '${sel.ref.name}'`;
    else if (sel.kind === 'spawn') headText = `spawn '${sel.ref.name || sel.ref.key}'`;
    else if (sel.key) headText = `${sel.kind} (${sel.key})`;
    head.textContent = headText;
    box.append(head);
    for (const row of propRows(sel)) {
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
        // one undo step per edited field: consecutive edits of the same
        // property on the same entity coalesce, anything else starts a new step
        snapshot(`edit ${sel.kind} ${row.label}`, `prop:${entityId(sel.ref)}:${row.key}`);
        row.set(v);
        markDirty();
        validate();
        draw();
        if (sel.kind === 'node') renderProps();
      });
      div.append(input);
      box.append(div);
    }
  }

  // ----------------------------------------------------------- validation
  function validate() {
    const doc = state.doc;
    const issues = [];
    const err = (m) => issues.push({ level: 'error', m });
    const warn = (m) => issues.push({ level: 'warn', m });

    const w = doc.world;
    if (!(w.width >= 800 && w.width <= 8000)) err('world width must be 800–8000 px');
    if (!(w.height >= 800 && w.height <= 8000)) err('world height must be 800–8000 px');
    if (!(w.wall >= 40 && w.wall <= 400)) err('wall must be 40–400 px');

    for (const name of ['top', 'bottom', 'left', 'right']) {
      if (!doc.bands.some((b) => b.band === name)) err(`missing ring band '${name}' — the game requires all four`);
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
          err(`gate index ${g.index} is used twice — indices must be unique 0..N-1 (use "Renumber gates")`);
          break;
        }
        seen.add(g.index);
      }
    }

    // unknown texture keys render as nothing in-game — surface them now
    for (const b of doc.buildings) {
      if (!BUILDING_DEFAULTS[b.key]) warn(`building '${b.label || b.key}' uses unknown texture key '${b.key}'`);
    }
    for (const p of doc.props) {
      if (!PROP_KEYS.includes(p.key)) warn(`a prop uses unknown texture key '${p.key}'`);
    }
    for (const c of doc.cars) {
      if (!CAR_KEYS.includes(c.key)) warn(`a parked car uses unknown texture key '${c.key}'`);
    }
    for (const s of doc.spawns) {
      if (!AI_KEYS.includes(s.key)) warn(`spawn '${s.name || s.key}' uses unknown traffic key '${s.key}'`);
    }

    const g = doc.graph;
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
            warn(`spawn '${s.name}' loop wp ${s.wp} is outside the ${compiled.nodes.length}-node loop`);
          }
        }
      }
    }

    const onRoad = (x, y) => doc.bands.some(
      (b) => x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h);
    for (const gt of doc.gates) if (!onRoad(gt.x, gt.y)) warn(`gate ${gt.index} is off-road`);
    for (const n of g.nodes) if (!onRoad(n.x, n.y)) warn(`node '${n.name}' is off-road`);
    for (const s of doc.spawns) if (!onRoad(s.x, s.y)) warn(`spawn '${s.name}' is off-road`);

    const inBounds = (x, y) => x >= 0 && x <= w.width && y >= 0 && y <= w.height;
    for (const e of [
      ...doc.gates.map((x) => [x.x, x.y]),
      ...g.nodes.map((x) => [x.x, x.y]),
      ...doc.spawns.map((x) => [x.x, x.y]),
      ...Object.values(doc.services).map((x) => [x.x, x.y]),
      ...(doc.fountain ? [[doc.fountain.x, doc.fountain.y]] : []),
    ]) {
      if (!inBounds(e[0], e[1])) { err(`an entity sits outside the world bounds`); break; }
    }

    state.issues = issues;
    renderIssues();
    $('publishBtn').disabled = issues.some((i) => i.level === 'error');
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
      state.sel = null;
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
    state.sel = null;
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
  $('publishBtn').addEventListener('click', publish);

  // ---------------------------------------------------------- .ldtk import
  $('importBtn').addEventListener('click', () => $('importFile').click());
  $('importFile').addEventListener('change', async () => {
    const input = $('importFile');
    const file = input.files && input.files[0];
    if (!file) return;
    if (!confirmDiscard()) { input.value = ''; return; }
    try {
      const json = JSON.parse(await file.text());
      const doc = window.DustLdk.parse(json);
      if (!doc) throw new Error('not a Lightning Racer course file');
      state.doc = doc;
      const base = file.name.replace(/\.(ldtk|json)$/i, '') || 'imported';
      state.meta = { id: slug(base), name: base, author: '', max: '', preview: '#d4a56a' };
      syncMetaInputs();
      syncWorldInputs();
      state.sel = null;
      state.dirty = false;
      clearDraft();
      resetHistory();
      fitView();
      renderProps();
      validate();
      setMsg(`imported '${base}' — give it an id, then Publish`, '#9ad0e0');
    } catch (e) {
      setMsg(`import failed: ${e.message}`, '#d05545');
    }
    input.value = ''; // allow re-importing the same file after an edit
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
  kindSel('carKind', CAR_KEYS);
  $('buildingKind').value = 'gas_station';
  $('carKind').value = CAR_KEYS[0];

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
    deleteSel,
    duplicateSel,
    copySel,
    pasteClip,
    renumberGates,
  };
})();
