// tools/check-parity.mjs
// Course-parity check: client vs server over one course file from
// assets/courses/ (the registry in courses.json — PLAN.md §15 Phase 1).
//
// The two LDtk parsers — js/ldtk.js (client, applied by world.js
// applyCourse) and server.py _course_ldtk() (via the Course class) — are
// deliberately tolerant and independent, so a hand edit in the LDtk editor
// can satisfy one parser's expectations and break the other's. When that
// happens the client and the server silently disagree about the same course:
// gates the server races on but the client draws elsewhere, AI spawns that
// exist on one side only, a fountain gate radius that differs, a world size
// that clips one side's walls.
//
// This script parses the file on both sides and diffs the EFFECTIVE geometry:
//   client   DustLdk.parse() -> applyCourse() -> world() constants
//   server   import server   -> Course (tools/dump-course-state.py)
//
// Since §50 it also covers the collision surface the server-authoritative
// physics simulates against: buildings, ramp angles, gate posts, services
// interact points, parked cars and the fountain basin.
//
// Since §50 steps 3–4 it gates the physics itself: the real client sim
// (tools/simharness.mjs) and the server's port (tools/sim.py) replay the same
// recorded input stream through the fixture ladder and their trajectories
// must agree within last-ulp noise — the gate the authority flip waits on.
//
// Exit code 1 when any check disagrees — including when either side silently
// fell back to its built-in constants, which is the same drift shape.
//
// Usage:  node tools/check-parity.mjs [--course <id>]
//         (or npm run check:course; npm test runs it first. Without
//         --course the first manifest entry is checked.)

import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import vm from 'node:vm';
import { runClientTrajectory, parseCourse, LADDER_COURSE } from './simharness.mjs';

// Python interpreter for the parity scripts: every tools/*.py shebangs
// python3, so that is the default; Windows names it python. Override with
// $PYTHON if your environment exposes neither name on PATH.
const PY = process.env.PYTHON || (process.platform === 'win32' ? 'python' : 'python3');

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// §15 Phase 1: courses are registered in assets/courses/courses.json;
// --course <id> picks one, the default is the first manifest entry.
function argValue(flag) {
  const i = process.argv.indexOf(flag);
  return i >= 0 && i + 1 < process.argv.length ? process.argv[i + 1] : null;
}
// Both parsers do the same arithmetic on the same JSON doubles, so values
// should match exactly; this is only a safety net for representation noise.
const EPS = 1e-6;

const read = (rel) => readFileSync(path.join(ROOT, rel), 'utf8');
const show = (v) => (typeof v === 'number' ? String(v) : JSON.stringify(v));
const close = (a, b) => Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) <= EPS;
const fmtPt = (p) => `(${p[0]}, ${p[1]})`;
const fmtRect = (r) => `(${r[0]}, ${r[1]}, ${r[2]}x${r[3]})`;
const byRect = (rs) => [...rs].sort((a, b) =>
  a[0] - b[0] || a[1] - b[1] || a[2] - b[2] || a[3] - b[3]);

const manifest = JSON.parse(read('assets/courses/courses.json'));
const wantedId = argValue('--course');
const entry = wantedId
  ? manifest.courses.find((c) => c.id === wantedId)
  : manifest.courses[0];
if (!entry) {
  console.error(`course parity: unknown course ${JSON.stringify(wantedId)} —` +
    ` registered: ${manifest.courses.map((c) => c.id).join(', ')}`);
  process.exit(1);
}
const COURSE = `assets/courses/${entry.file}`;

// ------------------------------------------------------------------- client
// js/ldtk.js and js/world.js are classic browser scripts with no exports —
// run them in a bare vm context the way tools/make-course-ldtk.mjs does.
// ldtk.js assigns window.DustLdk, so the context gets a window shim.
// world.js compiles its road graph at load (RoadGraph is a classic-script
// global from js/roadgraph.js), so that loads into the same context first.
function loadClient(json) {
  const ldtk = vm.createContext({ console, Math, window: {} });
  vm.runInNewContext(read('js/ldtk.js'), ldtk, { filename: 'js/ldtk.js' });
  const parsed = ldtk.window.DustLdk.parse(json);
  if (!parsed) throw new Error('DustLdk.parse() returned null (no levels)');
  // applyCourse() is the client's own acceptance gate — main.js bootGame()
  // calls it the same way, and on a throw the boot falls back to the
  // built-in world.js constants. Fresh context per run: a partial apply
  // must not leak into the fallback measurement.
  const worldSrc = read('js/world.js');
  const roadSrc = read('js/roadgraph.js');
  const linesSrc = read('js/roadlines.js');
  const gateSrc = read('js/gate-snap.js');
  const runWorld = (tail) => {
    const ctx = vm.createContext({ console, Math, __course: parsed });
    vm.runInNewContext(roadSrc, ctx, { filename: 'js/roadgraph.js' });
    // roadlines.js before gate-snap.js: the snap derives its guide paths
    // from RoadLines.compute (top-level const, shared across scripts)
    vm.runInNewContext(linesSrc, ctx, { filename: 'js/roadlines.js' });
    vm.runInNewContext(gateSrc, ctx, { filename: 'js/gate-snap.js' });
    return vm.runInNewContext(
      `${worldSrc}\n${tail}`,
      ctx,
      { filename: 'js/world.js' },
    );
  };
  // The rim elements ride along: the ramp strips cut the inner rim between
  // two gates (ping-fc8c66), so gate_lines alone can never catch a
  // client/server rim divergence — diff the elements themselves (the
  // server's _snap_closest tie-breaks are first-wins over scan order).
  const rimTail = `const __g = world();
__g.RIM_ELEMENTS = RoadLines.compute(roadBands(), { ramps: rampStripBoxes(RAMPS) }).rim;
__g`;
  try {
    return { parsed, geometry: runWorld(`applyCourse(__course);\n${rimTail}`), applied: true, error: null };
  } catch (err) {
    return { parsed, geometry: runWorld(rimTail), applied: false, error: err.message };
  }
}

// ------------------------------------------------------------------- server
// tools/dump-course-state.py imports the real server.py (real Course parse)
// and prints the course geometry it ended up using as one JSON object.
function loadServer(courseId) {
  const out = execFileSync(PY, [path.join(ROOT, 'tools', 'dump-course-state.py'),
    '--course', courseId], {
    cwd: ROOT, encoding: 'utf8', timeout: 60000,
  });
  return JSON.parse(out);
}

// ------------------------------------------------------------------- checks
function compare({ parsed, geometry, applied, error }, server) {
  const results = [];
  const add = (name, problems, summary) => results.push({ name, problems, summary });

  // ---- world size + wall: exact, ints straight off the same JSON ----
  const cw = geometry.WORLD;
  const worldProblems = [];
  if (cw.width !== server.world_w) worldProblems.push(`width: client ${show(cw.width)} vs server ${show(server.world_w)}`);
  if (cw.height !== server.world_h) worldProblems.push(`height: client ${show(cw.height)} vs server ${show(server.world_h)}`);
  if (cw.wall !== server.wall) worldProblems.push(`wall: client ${show(cw.wall)} vs server ${show(server.wall)}`);
  add('world', worldProblems, `${cw.width}x${cw.height}, wall ${cw.wall}`);

  // ---- gates: sorted by index, compared as (x, y) lists ----
  const gateProblems = [];
  const gatePts = geometry.RACE_GATES.map((g) => [g.x, g.y]);
  // Indexes must be 0..n-1 exactly once: the client sorts stably by index
  // while the server breaks ties by (x, y), so duplicates would order the
  // two sides differently.
  if (!parsed.gates.map((e) => e.index).every((i, k) => i === k)) {
    gateProblems.push(`gates indexes are not 0..${parsed.gates.length - 1} in order — duplicate indexes would order the client (file order) and the server (x, y tie-break) differently`);
  }
  if (gatePts.length !== server.gates.length) gateProblems.push(`count: client ${gatePts.length} vs server ${server.gates.length}`);
  for (let i = 0; i < Math.min(gatePts.length, server.gates.length); i++) {
    if (!close(gatePts[i][0], server.gates[i][0]) || !close(gatePts[i][1], server.gates[i][1])) {
      gateProblems.push(`#${i}: client ${fmtPt(gatePts[i])} vs server ${fmtPt(server.gates[i])}`);
    }
  }
  add('gates', gateProblems, `${gatePts.length} by index`);

  // ---- gate lines: the snapped race geometry both sides credit with. Each
  // line's endpoints snap to the white guide paths (js/gate-snap.js vs
  // server.py _snap_gate_lines) and nx/ny is the forward normal the server's
  // crossing test measures against — divergence means one side grants gate
  // passes the other doesn't (or credits the wrong side of a corner gate).
  const lineProblems = [];
  const cl = geometry.GATE_LINES;
  const sl = server.gate_lines || [];
  if (cl.length !== sl.length) {
    lineProblems.push(`count: client ${cl.length} vs server ${sl.length}`);
  }
  for (let i = 0; i < Math.min(cl.length, sl.length); i++) {
    const c = [cl[i].x1, cl[i].y1, cl[i].x2, cl[i].y2, cl[i].nx, cl[i].ny];
    const s = sl[i];
    if (!c.every((v, k) => close(v, s[k]))) {
      const fmt = (a) => `(${a.map((v) => v.toFixed(2)).join(', ')})`;
      lineProblems.push(`#${i}: client ${fmt(c)} vs server ${fmt(s.map(Number))}`);
    }
  }
  add('gate-lines', lineProblems, `${cl.length} snapped lines + normals`);

  // ---- rim elements (ping-fc8c66): the mouth-broken inner rim itself —
  // the client's RoadLines.compute rim (with the ramp strip boxes) vs the
  // server's _snap_rim_elements mirror, element for element IN ORDER (the
  // server's _snap_closest tie-breaks are first-wins over scan order, so a
  // reordering moves a gate line even when every span matches). The §34
  // turnout mouth sits between gates far enough that no gate line touches
  // the cut — gate_lines above can never catch a divergence here ----
  const rimProblems = [];
  const fmtElem = (e) => e[0] === 'seg'
    ? `seg ${fmtPt(e[1])}->${fmtPt(e[2])}`
    : `arc ${fmtPt(e[1])} r${fmtNum(e[2])} ${fmtNum(e[3])}..${fmtNum(e[4])}`;
  const cRim = (geometry.RIM_ELEMENTS || []).map((e) => e.kind === 'seg'
    ? ['seg', [e.a[0], e.a[1]], [e.b[0], e.b[1]]]
    : ['arc', [e.cx, e.cy], e.r, e.a0, e.a1]);
  const sRim = server.rim_elements || [];
  if (cRim.length !== sRim.length) rimProblems.push(`count: client ${cRim.length} vs server ${sRim.length}`);
  for (let i = 0; i < Math.min(cRim.length, sRim.length); i++) {
    const c = cRim[i], s = sRim[i];
    if (c[0] !== s[0]) {
      rimProblems.push(`#${i}: kind: client ${c[0]} vs server ${s[0]}`);
    } else if (c[0] === 'seg'
        ? !(close(c[1][0], s[1][0]) && close(c[1][1], s[1][1])
            && close(c[2][0], s[2][0]) && close(c[2][1], s[2][1]))
        : !(close(c[1][0], s[1][0]) && close(c[1][1], s[1][1])
            && close(c[2], s[2]) && close(c[3], s[3]) && close(c[4], s[4]))) {
      rimProblems.push(`#${i}: client ${fmtElem(c)} vs server ${fmtElem(s)}`);
    }
  }
  add('rim-elements', rimProblems, `${cRim.length} rim segs+arcs, in order`);

  // ---- road graph (Phase B): the AI routing backbone. js/roadgraph.js and
  // the server.py port must derive the SAME patrol loop, route table and
  // exit routes from the same file — any divergence means the two brains
  // drive the cars differently. Also compare the graph SOURCE: one side
  // silently routing on built-in defaults while the other reads the file is
  // the exact drift shape this gate exists for. ----
  const graphProblems = [];
  const cg = geometry.AI_GRAPH;
  const cSource = parsed.graph.nodes.length ? 'file' : 'default';
  if (cSource !== server.graph_source) {
    graphProblems.push(`graph source: client ${cSource} vs server ${server.graph_source}`);
  }
  if (cg.nodes.length !== server.loop.length) {
    graphProblems.push(`loop length: client ${cg.nodes.length} vs server ${server.loop.length}`);
  }
  for (let i = 0; i < Math.min(cg.nodes.length, server.loop.length); i++) {
    const c = cg.nodes[i];
    const s = server.loop[i];
    if (c.name !== s[0]) graphProblems.push(`loop #${i}: client node '${c.name}' vs server '${s[0]}'`);
    else if (!close(c.x, s[1]) || !close(c.y, s[2])) {
      graphProblems.push(`loop #${i} '${c.name}': client ${fmtPt([c.x, c.y])} vs server ${fmtPt([s[1], s[2]])}`);
    }
  }
  // Route table: every loop node -> every service node, directed BFS path
  // (node names in order). Exits: mouth / rejoin per service node.
  const srvRoute = server.routes || {};
  for (const from of server.loop.map((n) => n[0])) {
    const row = srvRoute[from] || {};
    for (const goal of Object.keys(row)) {
      const cPath = cg.routeFromName(from, goal);
      const sPath = row[goal];
      if (cPath.length !== sPath.length) {
        graphProblems.push(`route ${from}->${goal}: client ${cPath.join('>')} (${cPath.length}) vs server ${sPath.join('>')} (${sPath.length})`);
      } else if (cPath.some((n, k) => n !== sPath[k])) {
        graphProblems.push(`route ${from}->${goal}: client ${cPath.join('>')} vs server ${sPath.join('>')}`);
      }
    }
  }
  for (const [svcName, sExit] of Object.entries(server.exits || {})) {
    const cExit = cg.exitRoute(svcName);
    if (!cExit && !sExit) continue;
    if (!cExit || !sExit) {
      graphProblems.push(`exit ${svcName}: client ${cExit ? 'has one' : 'none'} vs server ${sExit ? 'has one' : 'none'}`);
      continue;
    }
    if (cExit.mouth.name !== sExit.mouth || cExit.rejoin.name !== sExit.rejoin
        || cExit.rejoinIdx !== sExit.rejoinIdx) {
      graphProblems.push(`exit ${svcName}: client ${cExit.mouth.name}->${cExit.rejoin.name} (idx ${cExit.rejoinIdx}) vs server ${sExit.mouth}->${sExit.rejoin} (idx ${sExit.rejoinIdx})`);
    }
  }
  // Phase C: merge points + sharp-corner flags — the no-pass windows the two
  // lane brains key off. Divergence means one side freezes lane changes where
  // the other doesn't, or yields at a merge the other never derived.
  const cMerges = cg.merges || [];
  const sMerges = server.merges || [];
  if (cMerges.length !== sMerges.length) {
    graphProblems.push(`merge points: client ${show(cMerges)} vs server ${show(sMerges)}`);
  } else {
    for (let i = 0; i < cMerges.length; i++) {
      if (cMerges[i] !== sMerges[i]) {
        graphProblems.push(`merge point #${i}: client '${cMerges[i]}' vs server '${sMerges[i]}'`);
        break;
      }
    }
  }
  const cSharp = cg.sharp || [];
  const sSharp = server.sharp || [];
  if (cSharp.length !== sSharp.length) {
    graphProblems.push(`sharp flags: client ${cSharp.length} vs server ${sSharp.length}`);
  } else {
    for (let i = 0; i < cSharp.length; i++) {
      if (!!cSharp[i] !== !!sSharp[i]) {
        const nm = cg.nodes[i] ? cg.nodes[i].name : `#${i}`;
        graphProblems.push(`loop '${nm}': sharp client ${show(cSharp[i])} vs server ${show(sSharp[i])}`);
        break;
      }
    }
  }
  // Adhesion merge aim (ringAhead): the point the off-road recovery steers
  // toward, 140 px forward along the loop. Sampled at every loop node and at
  // every leg midpoint pushed 80 px toward the ring's OUTSIDE (off-road — the
  // projection cases adhesion actually runs). Divergence means the two
  // adhesion blocks merge cars onto different centerlines.
  const ringSamples = cg.nodes.map((n) => [n.x, n.y]);
  for (let i = 0; i < cg.nodes.length; i++) {
    const a = cg.nodes[i], b = cg.nodes[(i + 1) % cg.nodes.length];
    const dx = b.x - a.x, dy = b.y - a.y;
    const ln = Math.hypot(dx, dy) || 1;
    ringSamples.push([(a.x + b.x) / 2 + (dy / ln) * 80,
                      (a.y + b.y) / 2 - (dx / ln) * 80]);
  }
  const sRing = server.ring_ahead || [];
  if (ringSamples.length !== sRing.length) {
    graphProblems.push(`ringAhead samples: client ${ringSamples.length} vs server ${sRing.length}`);
  } else {
    ringSamples.forEach((p, i) => {
      const c = cg.ringAhead(p[0], p[1], 140);
      if (!close(c.x, sRing[i][0]) || !close(c.y, sRing[i][1])) {
        graphProblems.push(`ringAhead #${i} at ${fmtPt(p.map((v) => v.toFixed(1)))}: client ${fmtPt([c.x, c.y])} vs server ${fmtPt(sRing[i])}`);
      }
    });
  }
  // Service nodes themselves: name / goal / position must match (the route
  // and exit tables above are only comparable when the stops agree).
  const cServices = cg.g.nodes
    .filter((n) => n.kind === 'service')
    .map((n) => [n.name, n.goal, n.x, n.y]);
  if (cServices.length !== server.services.length) {
    graphProblems.push(`service nodes: client ${cServices.length} vs server ${server.services.length}`);
  }
  for (let i = 0; i < Math.min(cServices.length, server.services.length); i++) {
    const c = cServices[i];
    const s = server.services[i];
    if (c[0] !== s[0] || c[1] !== s[1]) {
      graphProblems.push(`service #${i}: client ${show(c[0])}/${show(c[1])} vs server ${show(s[0])}/${show(s[1])}`);
    } else if (!close(c[2], s[2]) || !close(c[3], s[3])) {
      graphProblems.push(`service '${c[0]}': client ${fmtPt([c[2], c[3]])} vs server ${fmtPt([s[2], s[3]])}`);
    }
  }
  add('graph', graphProblems,
    `source ${cSource}, loop ${cg.nodes.length}, services ${cServices.length}, exits ${Object.keys(server.exits || {}).length}, merges ${sMerges.length}, sharp ${sSharp.filter(Boolean).length}`);

  // ---- §61 derived centerline route: the line both patrol brains drive.
  // Samples (x, y, s, kappa, commit, half, band) + query probes at fixed
  // inputs (project / ahead / curv_cap — deterministic, identical both sides).
  // Divergence means the two AI steer the cars differently: one braking where
  // the other doesn't, one lane-keeping off a different centerline. ----
  const routeProblems = [];
  const croute = geometry.AI_ROUTE;
  const sroute = server.route || {};
  if (!croute || !sroute.samples) {
    routeProblems.push(`route missing: client ${croute ? 'has one' : 'none'} vs server ${sroute.samples ? 'has one' : 'none'}`);
  } else {
    if (!close(croute.total, sroute.total)) routeProblems.push(`total: client ${show(croute.total)} vs server ${show(sroute.total)}`);
    if (croute.samples.length !== sroute.samples.length) {
      routeProblems.push(`samples: client ${croute.samples.length} vs server ${sroute.samples.length}`);
    }
    for (let i = 0; i < Math.min(croute.samples.length, sroute.samples.length); i++) {
      const c = croute.samples[i], s = sroute.samples[i];
      if (!close(c.x, s[0]) || !close(c.y, s[1]) || !close(c.s, s[2])
          || !close(c.kappa, s[3]) || !!c.commit !== !!s[4]
          || !close(c.half, s[5]) || c.band !== s[6]) {
        routeProblems.push(`sample #${i}: client ${show([c.x, c.y, c.s, c.kappa, c.commit, c.half, c.band])} vs server ${show(s)}`);
      }
    }
    // query probes at the dump's fixed inputs (offsets from each sample)
    for (let i = 0; i < Math.min(croute.samples.length, sroute.samples.length); i++) {
      const sm = croute.samples[i];
      for (const [k, px, py] of [[0, sm.x + 37, sm.y - 21], [1, sm.x - 19, sm.y + 53]]) {
        const c = croute.project(px, py), s = sroute.project[i][k];
        if (c.idx !== s.idx || !close(c.s, s.s) || !close(c.lat, s.lat)
            || !close(c.dist, s.dist) || !close(c.half, s.half)) {
          routeProblems.push(`project[${i}][${k}] at ${fmtPt([px.toFixed(1), py.toFixed(1)])}: client ${show([c.idx, c.s, c.lat, c.dist, c.half])} vs server ${show([s.idx, s.s, s.lat, s.dist, s.half])}`);
        }
      }
      const ca = croute.ahead(sm.s, 150), sa = sroute.ahead[i];
      if (!close(ca.x, sa[0]) || !close(ca.y, sa[1])) {
        routeProblems.push(`ahead[${i}] s=${show(sm.s)} +150: client ${fmtPt([ca.x, ca.y])} vs server ${fmtPt(sa)}`);
      }
      const cc0 = croute.curvCap(croute.project(sm.x + 37, sm.y - 21), 80, 115);
      const cc1 = croute.curvCap(croute.project(sm.x - 19, sm.y + 53), 175, 175);
      if (!close(cc0, sroute.curv_cap[i][0]) || !close(cc1, sroute.curv_cap[i][1])) {
        routeProblems.push(`curv_cap[${i}]: client (${show(cc0)}, ${show(cc1)}) vs server (${show(sroute.curv_cap[i][0])}, ${show(sroute.curv_cap[i][1])})`);
      }
    }
  }
  add('route', routeProblems,
    croute && sroute.samples ? `${croute.samples.length} samples, total ${show(croute.total)}` : 'missing');

  // ---- road bands: multiset of (x, y, w, h, size, dir) rows — the server
  // drops the band names, but size/dir (road-paving plan §4) must agree:
  // the client derives them in toBand() (explicit file value else the
  // geometry preset / 'auto'), the server in _course_ldtk the same way, so
  // a mismatch means the two parsers read the fields differently. The
  // client also requires the four ring bands — applyCourse enforces it,
  // assert the parse carries them. ----
  const bandProblems = [];
  const missing = ['top', 'bottom', 'left', 'right'].filter((n) => !parsed.bands.some((b) => b.band === n));
  if (missing.length) bandProblems.push(`client parse missing ring band(s) ${missing.join(', ')} — applyCourse would refuse the course`);
  const fmtBand = (r) => `${fmtRect(r)} ${r[4]}/${r[5]}`;
  const cb = byRect(geometry.roadBands().map((b) => [b.x, b.y, b.w, b.h, b.size, b.dir]));
  const sb = byRect((server.bands || []).map((r, i) => {
    const meta = (server.band_meta || [])[i] || [];
    return [...r, meta[0], meta[1]];
  }));
  if (cb.length !== sb.length) bandProblems.push(`count: client ${cb.length} vs server ${sb.length}`);
  for (let i = 0; i < Math.max(cb.length, sb.length); i++) {
    const c = cb[i];
    const s = sb[i];
    if (!c || !s) bandProblems.push(`${i + 1}. rect: ${c ? `client-only ${fmtBand(c)}` : `server-only ${fmtBand(s)}`}`);
    else if (!c.slice(0, 4).every((v, k) => close(v, s[k]))) bandProblems.push(`${i + 1}. rect: client ${fmtRect(c)} vs server ${fmtRect(s)}`);
    else if (c[4] !== s[4] || c[5] !== s[5]) bandProblems.push(`${i + 1}. size/dir: client ${fmtBand(c)} vs server ${fmtBand(s)}`);
  }
  add('bands', bandProblems,
    `${cb.length} rects, ring bands ${missing.length ? `MISSING ${missing.join('/')}` : 'present'}`);

  // ---- AI spawns: file order on both sides; server ids must be a0..aN ----
  const spawnProblems = [];
  const cs = geometry.AI_SPAWN;
  if (cs.length !== server.ai_defs.length) spawnProblems.push(`count: client ${cs.length} vs server ${server.ai_defs.length}`);
  for (let i = 0; i < Math.min(cs.length, server.ai_defs.length); i++) {
    const c = cs[i];
    const s = server.ai_defs[i];
    const label = `AI #${i} (${s.key ?? c.key})`;
    if (s.id !== `a${i}`) spawnProblems.push(`${label}: server id is "${s.id}" — ids must be a0..aN in file order`);
    if (c.key !== s.key) spawnProblems.push(`${label}: key client ${show(c.key)} vs server ${show(s.key)}`);
    if (c.name !== s.name) spawnProblems.push(`${label}: name client ${show(c.name)} vs server ${show(s.name)}`);
    for (const f of ['x', 'y', 'heading']) {
      if (!close(c[f], s[f])) spawnProblems.push(`${label}: ${f} client ${show(c[f])} vs server ${show(s[f])}`);
    }
    for (const f of ['cruise', 'wp']) {
      if (c[f] !== s[f]) spawnProblems.push(`${label}: ${f} client ${show(c[f])} vs server ${show(s[f])}`);
    }
  }
  add('spawns', spawnProblems, `${cs.length} AI defs, ids a0..a${cs.length - 1}`);

  // ---- corner-jump ramps: file order on both sides (client RAMPS vs
  // server Course.ramps as (x, y, angle) triples). §50: the server's physics
  // port launches and lands cars off them, so position AND strip angle must
  // agree — a divergence means one side launches where the other doesn't see
  // the pad (or aims the flight differently) ----
  const rampProblems = [];
  const cr = geometry.RAMPS || [];
  const sr = server.ramps || [];
  if (cr.length !== sr.length) rampProblems.push(`count: client ${cr.length} vs server ${sr.length}`);
  for (let i = 0; i < Math.min(cr.length, sr.length); i++) {
    if (!close(cr[i].x, sr[i][0]) || !close(cr[i].y, sr[i][1])
        || !close(cr[i].angle ?? 0, sr[i][2])) {
      rampProblems.push(`#${i}: client ${fmtPt([cr[i].x, cr[i].y])} a${show(cr[i].angle ?? 0)} vs server ${fmtPt(sr[i].slice(0, 2))} a${show(sr[i][2])}`);
    }
  }
  add('ramps', rampProblems, `${cr.length} launch pads`);

  // ---- ramp clips (ping-77c705): the hidden-geometry rule's per-ramp
  // half-space clips [axis, limit, side], derived from the band rectangles
  // on both sides — the client's world.js deriveRampClips vs sim.py's
  // ramp_clips run over the server's own parsed bands/ramps by
  // tools/dump-course-state.py. A divergence means one side launches cars
  // off a pad the other hides under the asphalt. Compared per ramp as
  // sorted triples (bands-style multiset) ----
  const clipProblems = [];
  const clipCmp = (a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
  const fmtClip = (c) => `${c[0] === 0 ? 'x' : 'y'}${c[2] > 0 ? ' > ' : ' < '}${fmtNum(c[1])}`;
  const cClips = (geometry.RAMPS_CLIPS || []).map((r) => r.slice().sort(clipCmp));
  const sClips = (server.ramp_clips || []).map((r) => r.slice().sort(clipCmp));
  if (cClips.length !== sClips.length) clipProblems.push(`count: client ${cClips.length} vs server ${sClips.length}`);
  for (let i = 0; i < Math.max(cClips.length, sClips.length); i++) {
    const cc = cClips[i] || [];
    const sc = sClips[i] || [];
    if (cc.length !== sc.length) clipProblems.push(`#${i}: count: client ${cc.length} vs server ${sc.length}`);
    for (let k = 0; k < Math.max(cc.length, sc.length); k++) {
      const a = cc[k], b = sc[k];
      if (!a || !b) {
        clipProblems.push(`#${i}.${k + 1}: ${a ? `client-only ${fmtClip(a)}` : `server-only ${fmtClip(b)}`}`);
      } else if (a[0] !== b[0] || a[2] !== b[2] || !close(a[1], b[1])) {
        clipProblems.push(`#${i}.${k + 1}: client ${fmtClip(a)} vs server ${fmtClip(b)}`);
      }
    }
  }
  add('rampClips', clipProblems,
      `${cClips.reduce((n, r) => n + r.length, 0)} hidden-pad clips over ${cClips.length} pads`);

  // ---- buildings (§50): axis-aligned boxes the server's physics collides
  // with (js/cars.js collideBuildings vs the port). Compared as a multiset —
  // both sides stable-sort by (x, y) and parse in file order, so same-(x, y)
  // ties keep file order — with label/key/service flags riding along because
  // a kind swap is the same drift shape ----
  const buildingProblems = [];
  const fmtB = (b) => `${fmtRect(b.slice(0, 4))} ${show(b[4])}/${show(b[5])}${b[6] ? ' refuel' : ''}${b[7] ? ' repair' : ''}${b[8] ? ' food' : ''}`;
  const cB = [...geometry.BUILDINGS]
    .map((b) => [b.x, b.y, b.w, b.h, b.label ?? null, b.key ?? null,
                 !!b.refuel, !!b.repair, !!b.food]);
  const sB = (server.buildings || []).map((b) => [...b]);
  const sortB = (a, b) => a[0] - b[0] || a[1] - b[1];
  cB.sort(sortB);
  sB.sort(sortB);
  if (cB.length !== sB.length) buildingProblems.push(`count: client ${cB.length} vs server ${sB.length}`);
  for (let i = 0; i < Math.max(cB.length, sB.length); i++) {
    const c = cB[i];
    const s = sB[i];
    if (!c || !s) buildingProblems.push(`${i + 1}. box: ${c ? `client-only ${fmtB(c)}` : `server-only ${fmtB(s)}`}`);
    else if (!c.slice(0, 4).every((v, k) => close(v, s[k]))) buildingProblems.push(`${i + 1}. box: client ${fmtB(c)} vs server ${fmtB(s)}`);
    else if (c[4] !== s[4] || c[5] !== s[5] || c[6] !== s[6] || c[7] !== s[7] || c[8] !== s[8]) {
      buildingProblems.push(`${i + 1}. box: client ${fmtB(c)} vs server ${fmtB(s)} (label/key/service flags)`);
    }
  }
  add('buildings', buildingProblems, `${cB.length} boxes`);

  // ---- gate posts: one solid post per line endpoint, pushed radially
  // outside the ring (js/world.js gatePostsFor vs server _gate_posts). Same
  // derivation order both sides (per line, endpoint 1 then endpoint 2), so
  // they compare element-wise; the half-size r = GATE_POST_R is a constant on
  // both sides. Divergence means cars collide with posts one side doesn't
  // have (or the other aims a bounce at) ----
  const postProblems = [];
  const cp = geometry.GATE_POSTS || [];
  const sp = server.posts || [];
  if (cp.length !== sp.length) postProblems.push(`count: client ${cp.length} vs server ${sp.length}`);
  for (let i = 0; i < Math.min(cp.length, sp.length); i++) {
    if (!close(cp[i].x, sp[i][0]) || !close(cp[i].y, sp[i][1])) {
      postProblems.push(`#${i}: client ${fmtPt([cp[i].x, cp[i].y])} vs server ${fmtPt(sp[i])}`);
    }
  }
  add('gate-posts', postProblems, `${cp.length} posts`);

  // ---- services interact points (services layer, keyed by kind — gas /
  // mechanic / burger / fountain): client INTERACT vs the server's interact
  // dict. A kind present on only one side means the service interaction
  // fires on one side and not the other; x/y/r drift moves the trigger ----
  const interactProblems = [];
  const ci = geometry.INTERACT || {};
  const si = server.interact || {};
  const kinds = [...new Set([...Object.keys(ci), ...Object.keys(si)])].sort();
  for (const kind of kinds) {
    const c = ci[kind];
    const s = si[kind];
    if (!c || !s) {
      interactProblems.push(`${kind}: ${c ? 'client-only' : 'server-only'}`);
    } else if (!close(c.x, s[0]) || !close(c.y, s[1]) || !close(c.r, s[2])
        || ((c.label ?? null) !== (s[3] ?? null))) {
      interactProblems.push(`${kind}: client ${fmtPt([c.x, c.y])} r${show(c.r)}${show(c.label)} vs server ${fmtPt([s[0], s[1]])} r${show(s[2])}${show(s[3])}`);
    }
  }
  add('interact', interactProblems, `${kinds.length} kinds`);

  // ---- parked cars (cars layer): solid OBB obstacles (js/cars.js
  // collideCars vs the §50 server physics). Multiset compare, stable-sorted
  // by (x, y) like buildings; the box rides the key + rotation ----
  const parkedProblems = [];
  const fmtP = (p) => `${fmtPt([p[0], p[1]])} rot ${show(p[2])} ${show(p[3])}`;
  const cP = [...geometry.PARKED_CARS]
    .map((p) => [p.x, p.y, p.rotation ?? 0, p.key ?? null]);
  const sP = (server.parked || []).map((p) => [...p]);
  const sortP = (a, b) => a[0] - b[0] || a[1] - b[1];
  cP.sort(sortP);
  sP.sort(sortP);
  if (cP.length !== sP.length) parkedProblems.push(`count: client ${cP.length} vs server ${sP.length}`);
  for (let i = 0; i < Math.max(cP.length, sP.length); i++) {
    const c = cP[i];
    const s = sP[i];
    if (!c || !s) parkedProblems.push(`${i + 1}. car: ${c ? `client-only ${fmtP(c)}` : `server-only ${fmtP(s)}`}`);
    else if (!close(c[0], s[0]) || !close(c[1], s[1]) || !close(c[2], s[2]) || c[3] !== s[3]) {
      parkedProblems.push(`${i + 1}. car: client ${fmtP(c)} vs server ${fmtP(s)}`);
    }
  }
  add('parked', parkedProblems, `${cP.length} parked cars`);

  // ---- fountain basin (misc layer Fountain): the bowl cars bounce off
  // (js/world.js FOUNTAIN vs the server's basin) — NOT the services plaza
  // gate checked below. Divergence means one side bounces cars off a bowl
  // that sits elsewhere or has a different radius ----
  const basinProblems = [];
  const cbasin = geometry.FOUNTAIN;
  const sbasin = server.basin || [];
  if (!close(cbasin.x, sbasin[0]) || !close(cbasin.y, sbasin[1])
      || !close(cbasin.r, sbasin[2])) {
    basinProblems.push(`client ${fmtPt([cbasin.x, cbasin.y])} r${show(cbasin.r)} vs server ${fmtPt(sbasin.slice(0, 2))} r${show(sbasin[2])}`);
  }
  add('basin', basinProblems, `${fmtPt([cbasin.x, cbasin.y])} r${cbasin.r}`);

  // ---- fountain gate: server FOUNTAIN_X/Y/R vs the client's services-layer
  // kind='fountain' InteractPoint — NOT the misc-layer visual basin ----
  const fountainProblems = [];
  const cf = geometry.INTERACT.fountain;
  const sf = server.fountain;
  if (!cf) {
    fountainProblems.push(`client course has no services kind='fountain' — the server gate is ${fmtPt([sf[0], sf[1]])} r${sf[2]} but the client has no plaza gate at all (main.js would throw on INTERACT.fountain.r)`);
  } else {
    if (!close(cf.x, sf[0])) fountainProblems.push(`x: client ${show(cf.x)} vs server ${show(sf[0])}`);
    if (!close(cf.y, sf[1])) fountainProblems.push(`y: client ${show(cf.y)} vs server ${show(sf[1])}`);
    if (!close(cf.r, sf[2])) fountainProblems.push(`radius: client ${show(cf.r)} vs server ${show(sf[2])}`);
  }
  add('fountain', fountainProblems, cf ? `${fmtPt([cf.x, cf.y])} r${cf.r}` : 'client has no fountain service point');

  // ---- sources: either side falling back to built-ins is the drift shape,
  // even when the fallback constants happen to agree ----
  const sourceProblems = [];
  if (!applied) sourceProblems.push(`client fell back to built-in constants (applyCourse threw: ${error})`);
  if (!server.source.course) sourceProblems.push('server fell back to built-in constants (_course_ldtk rejected the file)');
  if (!server.source.bands) sourceProblems.push('server ignored the roads layer (missing/incomplete ring) — built-in default bands in force');
  if (!server.source.spawns) sourceProblems.push('server ignored the traffic layer (no AiSpawn entities) — built-in default AI spawns in force');
  if (!server.source.ramps) sourceProblems.push('server ignored the ramps layer (no Ramp entities) — built-in default ramps in force');
  if (!server.source.fountain) sourceProblems.push('server ignored the services fountain (missing/malformed) — built-in default plaza in force');
  add('sources', sourceProblems,
    sourceProblems.length ? 'fallbacks in force' : 'both sides read the file');

  return results;
}

// ---------------------------------------------------------------- §50 physics
// Server-authoritative parity (§50 steps 3–4). tools/simharness.mjs runs the
// REAL client scripts in a vm through the fixture ladder — warps and set
// commands pin every drill precondition and the recorded holds are the input
// stream — and tools/sim.py, the server's physics port, replays the same
// stream blind. The two trajectories must agree within last-ulp noise: JS
// Math.exp and Python math.exp differ in the last ulp and the gap compounds
// over the ladder, so positions/velocities get ~1 px, heading ~1e-3 rad,
// gauges and timers ~1e-6. The authority flip (step 5+) waits on this row.
const TRAJ_TICKS = 3000;
const TRAJ_SEATS = [{ seat: 0, carIndex: 0 }, { seat: 1, carIndex: 0 }];
// Tolerances are noise budgets, not physics slack: a real divergence shows up
// as a whole-order-of-magnitude gap and localizes to the first tick that
// breaks. Anything looser hides drift; anything tighter fails on representation
// noise alone.
const TRAJ_TOL = {
  x: 1, y: 1, vx: 1, vy: 1, speed: 1, gkx: 1, gky: 1,
  heading: 1e-3,
  fuel: 1e-6, damage: 1e-6, boost: 1e-6, abilityCd: 1e-6, abilityActive: 1e-6,
  rampFly: 1e-6, rampCd: 1e-6, crashCooldown: 1e-6, chargeGrace: 1e-6,
  startGrace: 1e-6, spin: 1e-6, towTimer: 1e-6,
};
const TRAJ_EXACT = ['terrain', 'current', 'carKey', 'boostActive', 'flying',
  'ghost', 'drifting', 'sliding', 'fmOpen'];
const fmtNum = (n) => (typeof n === 'number' ? String(Math.round(n * 1e6) / 1e6) : show(n));

async function trajectoryParity() {
  const name = 'physics';
  const summary = `${TRAJ_TICKS} ticks × ${TRAJ_SEATS.length} seats — client sim vs tools/sim.py`;
  if (entry.id !== LADDER_COURSE) {
    return {
      name, skipped: true, problems: [],
      summary: `skipped — the fixture ladder targets ${LADDER_COURSE}`,
    };
  }
  const problems = [];
  let hidden = 0;
  const add = (msg) => {
    if (problems.length < 20) problems.push(msg);
    else hidden += 1;
  };
  const cmpRow = (tag, a, b) => {
    for (const f of TRAJ_EXACT) {
      if (a[f] !== b[f]) add(`${tag} ${f}: client ${fmtNum(a[f])} vs python ${fmtNum(b[f])}`);
    }
    for (const [f, tol] of Object.entries(TRAJ_TOL)) {
      const d = Math.abs(a[f] - b[f]);
      if (!(d <= tol)) add(`${tag} ${f}: client ${fmtNum(a[f])} vs python ${fmtNum(b[f])} (d ${fmtNum(d)})`);
    }
  };

  let run;
  try {
    run = await runClientTrajectory({
      course: parseCourse(COURSE), seats: TRAJ_SEATS, seed: 7, ticks: TRAJ_TICKS,
    });
  } catch (err) {
    add(`simharness failed: ${err.message}`);
    return { name, problems, hidden, summary: 'the harness failed to run' };
  }
  let sim;
  try {
    const input = {
      geometry: run.geometry, roster: run.roster, frames: run.frames,
      sets: run.sets, warps: run.warps, seats: TRAJ_SEATS, ticks: TRAJ_TICKS,
    };
    const out = execFileSync(PY, [path.join(ROOT, 'tools', 'sim.py')],
      { input: JSON.stringify(input), maxBuffer: 128 * 1024 * 1024 });
    sim = JSON.parse(out.toString());
  } catch (err) {
    const detail = [err.stdout, err.stderr].filter(Boolean).join('\n').trim() || err.message;
    for (const line of detail.split('\n').slice(0, 5)) add(`tools/sim.py failed: ${line}`);
    return { name, problems, hidden, summary: 'sim.py failed to run' };
  }

  if (run.initialState.length !== sim.initialState.length) {
    add(`initialState: client ${run.initialState.length} seats vs python ${sim.initialState.length}`);
  }
  run.initialState.forEach((row, i) => {
    if (sim.initialState[i]) cmpRow(`initial s${i}`, row, sim.initialState[i]);
  });
  if (run.trajectory.length !== sim.trajectory.length) {
    add(`trajectory length: client ${run.trajectory.length} ticks vs python ${sim.trajectory.length}`);
  }
  const n = Math.min(run.trajectory.length, sim.trajectory.length);
  for (let t = 0; t < n; t++) {
    const a = run.trajectory[t], b = sim.trajectory[t];
    if (a.tick !== b.tick) add(`t${t}: tick ${a.tick} vs python ${b.tick}`);
    if (a.projectiles !== b.projectiles) {
      add(`t${t} projectiles: client ${a.projectiles} vs python ${b.projectiles}`);
    }
    for (let s = 0; s < a.seats.length; s++) {
      if (b.seats[s]) cmpRow(`t${t} s${s}`, a.seats[s], b.seats[s]);
    }
  }
  // the two hidden-geometry derivations (js/world.js vs tools/sim.py
  // ramp_clips) ran on the identical geometry this trajectory replayed —
  // diff them directly, so a divergent clip fails here even when no ladder
  // phase drives through the clipped stretch (ping-77c705)
  const clipCmp = (a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
  const rc = (run.rampClips || []).map((r) => r.slice().sort(clipCmp));
  const rs = (sim.rampClips || []).map((r) => r.slice().sort(clipCmp));
  if (rc.length !== rs.length) add(`rampClips count: client ${rc.length} vs python ${rs.length}`);
  for (let i = 0; i < Math.max(rc.length, rs.length); i++) {
    const a = rc[i] || [], b = rs[i] || [];
    if (a.length !== b.length) add(`rampClips #${i} count: client ${a.length} vs python ${b.length}`);
    for (let k = 0; k < Math.max(a.length, b.length); k++) {
      if (!a[k] || !b[k]) {
        add(`rampClips #${i}.${k + 1}: ${a[k] ? 'client-only' : 'python-only'}`);
        continue;
      }
      if (a[k][0] !== b[k][0] || a[k][2] !== b[k][2]
          || !(Math.abs(a[k][1] - b[k][1]) <= 1e-6)) {
        add(`rampClips #${i}.${k + 1}: client [${a[k]}] vs python [${b[k]}]`);
      }
    }
  }
  return { name, problems, hidden, summary };
}

async function main() {
  let json;
  try {
    json = JSON.parse(read(COURSE));
  } catch (err) {
    console.error(`course parity: cannot read ${COURSE}: ${err.message}`);
    process.exitCode = 1;
    return;
  }
  let client;
  try {
    client = loadClient(json);
  } catch (err) {
    console.error(`course parity: client side failed: ${err.message}`);
    process.exitCode = 1;
    return;
  }
  let server;
  try {
    server = loadServer(entry.id);
  } catch (err) {
    const detail = [err.stdout, err.stderr].filter(Boolean).join('\n').trim() || err.message;
    console.error('course parity: server side failed (importing server.py):');
    for (const line of detail.split('\n')) console.error(`  ${line}`);
    process.exitCode = 1;
    return;
  }

  const results = compare(client, server);
  results.push(await trajectoryParity());
  const failed = results.filter((r) => r.problems.length);
  console.log(`course parity — ${entry.id} (${COURSE})`);
  console.log('  client   js/ldtk.js DustLdk.parse -> js/world.js applyCourse -> world()');
  console.log('  server   server.py Course (tools/dump-course-state.py)');
  console.log('  physics  tools/simharness.mjs (client sim) vs tools/sim.py (server port)');
  console.log('');
  for (const r of results) {
    const mark = r.skipped ? 'skip' : (r.problems.length ? 'FAIL' : 'ok  ');
    console.log(`  ${mark}  ${r.name.padEnd(9)} ${r.summary}`);
    for (const p of r.problems) console.log(`          - ${p}`);
    if (r.hidden) console.log(`          - … and ${r.hidden} more mismatches`);
  }
  console.log('');
  if (failed.length) {
    console.log(`course parity FAILED: ${failed.length} of ${results.length} checks disagree —`);
    console.log('the client and the server do not see the same course. Fix the file (or the');
    console.log('parser tolerance) and re-run: npm run check:course');
    process.exitCode = 1;
  } else {
    const checked = results.filter((r) => !r.skipped).length;
    const skipped = results.length - checked;
    console.log(`course parity OK: client and server agree on all ${checked} checks` +
      (skipped ? ` (${skipped} skipped).` : '.'));
  }
}

main();
