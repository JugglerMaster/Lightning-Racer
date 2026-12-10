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
  };

  const SNAP = 10;
  const snap = (v) => (state.snap ? Math.round(v / SNAP) * SNAP : Math.round(v));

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

    // selection highlight
    if (state.sel) drawSelection(state.sel);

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
    cv.style.cursor = tool === 'select' ? 'default' : 'crosshair';
    draw();
  }

  function placeAt(tool, wx, wy) {
    const doc = state.doc;
    const x = snap(wx), y = snap(wy);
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
    }
    markDirty();
    renderProps();
    validate();
    draw();
  }

  function deleteSel() {
    const sel = state.sel;
    if (!sel) return;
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
    if (['gate', 'node', 'spawn', 'service', 'fountain'].includes(tool)) {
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
    $('coord').textContent = `${Math.round(wpt.x)}, ${Math.round(wpt.y)}`;

    if (state.pan) {
      state.view.x = state.pan.vx - (pos.x - state.pan.startX) / state.view.scale;
      state.view.y = state.pan.vy - (pos.y - state.pan.startY) / state.view.scale;
      draw();
      return;
    }
    if (state.drag) {
      const d = state.drag;
      if (!d.moved && Math.hypot(wpt.x - d.startWX, wpt.y - d.startWY) * state.view.scale < 3) return;
      d.moved = true;
      const r = d.sel.ref;
      if (d.sel.kind === 'service' || d.sel.kind === 'band' || d.sel.kind === 'building' ||
          d.sel.kind === 'gate' || d.sel.kind === 'node' || d.sel.kind === 'spawn' ||
          d.sel.kind === 'fountain' || d.sel.kind === 'prop' || d.sel.kind === 'car') {
        r.x = snap(wpt.x + d.ox);
        r.y = snap(wpt.y + d.oy);
        // the fountain is two entities at one point: the services-layer
        // plaza (gameplay radius, read by the server) and the visual basin
        // (read by the client). Dragging either one moves both, so a
        // published map can't ship with the plaza and basin apart.
        if (d.sel.kind === 'service' && d.sel.key === 'fountain' && state.doc.fountain) {
          state.doc.fountain.x = r.x;
          state.doc.fountain.y = r.y;
        } else if (d.sel.kind === 'fountain' && state.doc.services.fountain) {
          state.doc.services.fountain.x = r.x;
          state.doc.services.fountain.y = r.y;
        }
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
  });

  window.addEventListener('mouseup', (e) => {
    if (state.pan) {
      state.pan = null;
      cv.classList.remove('panning');
    }
    if (state.drag) {
      if (state.drag.moved) { validate(); }
      state.drag = null;
      return;
    }
    if (state.bandDrag) {
      const b = normRect(state.bandDrag);
      state.bandDrag = null;
      if (b.w >= SNAP && b.h >= SNAP) {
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
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
      e.preventDefault();
      saveFile();
      return;
    }
    const toolKeys = { v: 'select', b: 'band', g: 'gate', n: 'node', e: 'edge',
      t: 'spawn', s: 'service', f: 'fountain', x: 'delete' };
    const tool = toolKeys[e.key.toLowerCase()];
    if (tool) { setTool(tool); return; }
    if (e.key === 'Delete' || e.key === 'Backspace') { deleteSel(); return; }
    if (e.key === 'Escape') { state.edgeFrom = null; state.sel = null; renderProps(); draw(); }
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
        { key: 'key', label: 'car key', type: 'text', get: () => r.key, set: (v) => { r.key = v; } },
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
        { key: 'key', label: 'texture', type: 'text', get: () => r.key, set: (v) => { r.key = v; } },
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
        { key: 'key', label: 'texture', type: 'select', options: ['cactus', 'rock'], get: () => r.key, set: (v) => { r.key = v; } },
        { key: 'x', label: 'x', type: 'num', get: () => r.x, set: (v) => { r.x = v; } },
        { key: 'y', label: 'y', type: 'num', get: () => r.y, set: (v) => { r.y = v; } },
      ];
      case 'car': return [
        { key: 'key', label: 'texture', type: 'text', get: () => r.key, set: (v) => { r.key = v; } },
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
    head.textContent = sel.kind + (sel.key ? ` (${sel.key})` : '');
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
        if (seen.has(g.index)) { warn(`gate index ${g.index} is used twice — gates must be numbered 0..N-1`); break; }
        seen.add(g.index);
      }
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
      fitView();
      renderProps();
      validate();
      setMsg(`loaded '${entry.id}' — editing forks it (publish under a new id)`, '#9ad0e0');
    } catch (e) {
      setMsg(`load failed: ${e.message}`, '#d05545');
    }
  }

  function newMap() {
    state.doc = newTemplate();
    state.meta = { id: '', name: 'New Map', author: '', max: '', preview: '#d4a56a' };
    state.sel = null;
    state.dirty = false;
    syncMetaInputs();
    syncWorldInputs();
    fitView();
    renderProps();
    validate();
    setMsg('new map — give it an id, then Publish', '#9ad0e0');
  }

  // ------------------------------------------------------------- top bar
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
    state.doc.world.width = Math.max(0, Number($('worldW').value) || 0);
    markDirty(); validate(); draw();
  });
  $('worldH').addEventListener('change', () => {
    state.doc.world.height = Math.max(0, Number($('worldH').value) || 0);
    markDirty(); validate(); draw();
  });
  $('worldWall').addEventListener('change', () => {
    state.doc.world.wall = Math.max(0, Number($('worldWall').value) || 0);
    markDirty(); validate(); draw();
  });

  $('newBtn').addEventListener('click', newMap);
  $('saveBtn').addEventListener('click', saveFile);
  $('publishBtn').addEventListener('click', publish);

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

  // ----------------------------------------------------------------- init
  window.addEventListener('resize', resizeCanvas);
  state.doc = newTemplate();
  syncMetaInputs();
  syncWorldInputs();
  resizeCanvas();
  fitView();
  setTool('select');
  renderProps();
  validate();
  loadManifest();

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
    fitView,
  };
})();
