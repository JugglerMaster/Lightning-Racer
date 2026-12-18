// tools/roadlines-golden.mjs
// Road-line engine golden check (road-paving plan §3 / build step 1).
//
// js/roadlines.js is the new generic edge-detection engine that every painted
// road marking will come from. This script proves it reproduces the OLD
// hand-rolled geometry EXACTLY, segment for segment, on a registered course
// (default: the first manifest entry, dust-valley), before anything is swapped
// onto it:
//
//   - the frozen transcriptions below are the pure-geometry parts of
//     js/main.js buildWorld() (spandrels, sand cuts, rim path, driveway /
//     spur side lines, centre dashes) and js/gate-snap.js (outer / rim
//     element lists, closest-point scan) — copied verbatim, NOT imported, so
//     a later edit to main.js / gate-snap.js cannot quietly move the goal
//     posts. When the engine ships and the old renderers are deleted, this
//     reference becomes the regression fixture.
//   - the gate-line end-to-end check runs the REAL js/gate-snap.js (loaded in
//     a vm) against a closest-point scan over the engine's own outer/rim
//     elements — element order included, because gate-snap's tie-breaks
//     (closestOnElements' strict <) depend on scan order.
//   - category 8 checks the ramp-mouth cuts (ping-fc8c66): the visible
//     turnout strips break the inner rim where they emerge from under a
//     band, with the expected spans derived independently of the engine's
//     slab intersection.
//
// Inputs are built the way main.js boot builds them: DustLdk.parse ->
// applyCourse -> world() constants, so the engine and the old code see the
// identical ROAD / DRIVEWAYS / FOUNTAIN_ROAD / FOUNTAIN objects.
//
// Usage:  node tools/roadlines-golden.mjs [--course <id>]

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import vm from 'node:vm';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => readFileSync(path.join(ROOT, rel), 'utf8');
// Same tolerance as tools/check-parity.mjs: both sides do the same arithmetic
// on the same doubles, so this is only a safety net for representation noise.
const EPS = 1e-6;

function argValue(flag) {
  const i = process.argv.indexOf(flag);
  return i >= 0 && i + 1 < process.argv.length ? process.argv[i + 1] : null;
}
const manifest = JSON.parse(read('assets/courses/courses.json'));
const wantedId = argValue('--course');
const entry = wantedId
  ? manifest.courses.find((c) => c.id === wantedId)
  : manifest.courses[0];
if (!entry) {
  console.error(`roadlines golden: unknown course ${JSON.stringify(wantedId)} —` +
    ` registered: ${manifest.courses.map((c) => c.id).join(', ')}`);
  process.exit(1);
}
const COURSE = `assets/courses/${entry.file}`;

// ------------------------------------------------------------------- inputs
// Parse the course file and run applyCourse exactly like main.js bootGame():
// the engine and the frozen old code must see the same geometry objects.
const json = JSON.parse(read(COURSE));
const parseCtx = vm.createContext({ console, Math, window: {} });
vm.runInNewContext(read('js/ldtk.js'), parseCtx, { filename: 'js/ldtk.js' });
const parsed = parseCtx.window.DustLdk.parse(json);
if (!parsed) throw new Error('DustLdk.parse() returned null (no levels)');

const ctx = vm.createContext({ console, Math, window: {}, __course: parsed });
vm.runInNewContext(read('js/roadlines.js'), ctx, { filename: 'js/roadlines.js' });
vm.runInNewContext(read('js/roadgraph.js'), ctx, { filename: 'js/roadgraph.js' });
// gate-snap.js and world.js are classic scripts whose top-level const lives in
// the shared global lexical scope (that is how world.js sees GateSnap); the
// tails publish the two values this script needs back out.
vm.runInNewContext(`${read('js/gate-snap.js')}\n;window.GateSnap = GateSnap;`,
  ctx, { filename: 'js/gate-snap.js' });
vm.runInNewContext(`${read('js/world.js')}\n;window.__SURFACES = ROAD_SURFACES;`,
  ctx, { filename: 'js/world.js' });
vm.runInNewContext('applyCourse(__course);', ctx, { filename: 'applyCourse' });
const w = vm.runInNewContext('world();', ctx, { filename: 'world()' });

const RoadLines = ctx.window.RoadLines;
const GateSnap = ctx.window.GateSnap;
const SURFACES = ctx.window.__SURFACES;
const { ROAD, DRIVEWAYS, FOUNTAIN_ROAD, FOUNTAIN, RACE_GATES } = w;

// Engine input: exactly what js/main.js buildWorld() passes — roadBands()
// (ring bands carry their names via toBand now, so the engine can identify
// the ring the same way applyCourse does).
const engineBands = vm.runInNewContext('roadBands();', ctx, { filename: 'roadBands()' });
const plazaBand = FOUNTAIN_ROAD.find((f) =>
  FOUNTAIN.x >= f.x && FOUNTAIN.x <= f.x + f.w &&
  FOUNTAIN.y >= f.y && FOUNTAIN.y <= f.y + f.h);
const loopSurf = SURFACES[ROAD.top.surface] || SURFACES.asphalt;
const engine = RoadLines.compute(engineBands, {
  plaza: plazaBand ? { x: FOUNTAIN.x, y: FOUNTAIN.y, r: 150 } : null,
  dash: !!loopSurf.dash,
});

// ------------------------------------------------------------------- frozen
// Reference geometry — verbatim copies of the pre-engine renderers. DO NOT
// "improve" these; they are the old output, not a second implementation.

// js/gate-snap.js outerElements() / rimElements() (the snapped white paths).
function oldOuterElements(road) {
  const INSET = 1.5, OUTER_R = 90, HALF = Math.PI / 2;
  const x0 = road.top.x + INSET;
  const y0 = road.top.y + INSET;
  const w = road.top.w - 2 * INSET;
  const h = road.bottom.y + road.bottom.h - road.top.y - 2 * INSET;
  const r = OUTER_R;
  return [
    { kind: 'seg', a: [x0 + r, y0], b: [x0 + w - r, y0] },
    { kind: 'arc', cx: x0 + w - r, cy: y0 + r, r, a0: -HALF, a1: 0 },
    { kind: 'seg', a: [x0 + w, y0 + r], b: [x0 + w, y0 + h - r] },
    { kind: 'arc', cx: x0 + w - r, cy: y0 + h - r, r, a0: 0, a1: HALF },
    { kind: 'seg', a: [x0 + w - r, y0 + h], b: [x0 + r, y0 + h] },
    { kind: 'arc', cx: x0 + r, cy: y0 + h - r, r, a0: HALF, a1: Math.PI },
    { kind: 'seg', a: [x0, y0 + h - r], b: [x0, y0 + r] },
    { kind: 'arc', cx: x0 + r, cy: y0 + r, r, a0: Math.PI, a1: Math.PI * 1.5 },
  ];
}

function oldMouthSpans(road, driveways, fountainRoad) {
  const iy0 = road.top.y + road.top.h;
  const iy1 = road.bottom.y;
  const spurs = fountainRoad.filter((f) =>
    !f.pad && (f.y === iy0 || (f.y < iy1 && f.y + f.h >= iy1)));
  const top = driveways
    .filter((d) => !d.pad && d.y === iy0)
    .concat(spurs.filter((f) => f.y === iy0))
    .sort((a, b) => a.x - b.x);
  const bottom = driveways
    .filter((d) => !d.pad && d.y < iy1 && d.y + d.h >= iy1)
    .concat(spurs.filter((f) => f.y < iy1 && f.y + f.h >= iy1))
    .sort((a, b) => a.x - b.x);
  return { top, bottom };
}

function oldSubtractSpans(lo, hi, cuts) {
  const out = [];
  let cur = lo;
  for (const c of cuts) {
    if (c[1] <= lo || c[0] >= hi) continue;
    const a = Math.max(c[0], lo), b = Math.min(c[1], hi);
    if (a > cur) out.push([cur, a]);
    cur = Math.max(cur, b);
  }
  if (cur < hi) out.push([cur, hi]);
  return out;
}

function oldRim(road, driveways, fountainRoad) {
  const INSET = 1.5, FIL = 50, HALF = Math.PI / 2;
  const ix0 = road.left.x + road.left.w;
  const iy0 = road.top.y + road.top.h;
  const ix1 = road.right.x;
  const iy1 = road.bottom.y;
  const { top, bottom } = oldMouthSpans(road, driveways, fountainRoad);
  const span = (list) => list.map((d) => [d.x, d.x + d.w]);
  const elems = [];
  for (const [lo, hi] of oldSubtractSpans(ix0 + FIL, ix1 - FIL, span(top))) {
    elems.push({ kind: 'seg', a: [lo, iy0], b: [hi, iy0] });
  }
  elems.push({ kind: 'seg', a: [ix1, iy0 + FIL], b: [ix1, iy1 - FIL] });
  for (const [lo, hi] of oldSubtractSpans(ix0 + FIL, ix1 - FIL, span(bottom))) {
    elems.push({ kind: 'seg', a: [lo, iy1], b: [hi, iy1] });
  }
  elems.push({ kind: 'seg', a: [ix0, iy1 - FIL], b: [ix0, iy0 + FIL] });
  elems.push({ kind: 'arc', cx: ix1 - FIL, cy: iy0 + FIL, r: FIL, a0: -HALF, a1: 0 });
  elems.push({ kind: 'arc', cx: ix1 - FIL, cy: iy1 - FIL, r: FIL, a0: 0, a1: HALF });
  elems.push({ kind: 'arc', cx: ix0 + FIL, cy: iy1 - FIL, r: FIL, a0: HALF, a1: Math.PI });
  elems.push({ kind: 'arc', cx: ix0 + FIL, cy: iy0 + FIL, r: FIL, a0: Math.PI, a1: Math.PI * 1.5 });
  return elems;
}

// js/main.js buildWorld() painted geometry (lines 84-264).
function oldPaint(road, driveways, fountainRoad, fountain) {
  const ix0 = road.left.x + road.left.w;
  const iy0 = road.top.y + road.top.h;
  const ix1 = road.right.x;
  const iy1 = road.bottom.y;
  const FIL = 50;
  const HALF = Math.PI / 2;
  const R = 91.5;

  const spandrels = [
    [ix0, iy0, ix0, iy0 + FIL, ix0 + FIL, iy0 + FIL, Math.PI, Math.PI * 1.5],
    [ix1, iy0, ix1 - FIL, iy0, ix1 - FIL, iy0 + FIL, -Math.PI / 2, 0],
    [ix1, iy1, ix1, iy1 - FIL, ix1 - FIL, iy1 - FIL, 0, HALF],
    [ix0, iy1, ix0 + FIL, iy1, ix0 + FIL, iy1 - FIL, HALF, Math.PI],
  ];

  const cuts = [
    [road.top.x, road.top.y, R, 0, R, R, Math.PI * 1.5, Math.PI, true],
    [road.top.x + road.top.w, road.top.y, -R, 0, -R, R, -Math.PI / 2, 0, false],
    [road.top.x + road.top.w, road.bottom.y + road.bottom.h, 0, -R, -R, -R, 0, HALF, false],
    [road.left.x, road.bottom.y + road.bottom.h, R, 0, R, -R, HALF, Math.PI, false],
  ];

  // Rim path walk (main.js lines 156-187): the top rim is drawn left-to-right
  // with a break at each mouth (lineTo to the mouth's left edge, moveTo past
  // its right edge), the bottom rim right-to-left. Collected here as drawn
  // spans + the four corner arcs, in path order.
  const spurs = fountainRoad.filter((f) =>
    !f.pad && (f.y === iy0 || (f.y < iy1 && f.y + f.h >= iy1)));
  const topDrives = driveways
    .filter((d) => !d.pad && d.y === iy0)
    .concat(spurs.filter((f) => f.y === iy0))
    .sort((a, b) => a.x - b.x);
  const bottomDrives = driveways
    .filter((d) => !d.pad && d.y < iy1 && d.y + d.h >= iy1)
    .concat(spurs.filter((f) => f.y < iy1 && f.y + f.h >= iy1))
    .sort((a, b) => a.x - b.x);
  const rim = [];
  let cur = ix0 + FIL;
  for (const d of topDrives) {
    if (d.x > cur) rim.push({ kind: 'seg', a: [cur, iy0], b: [d.x, iy0] });
    cur = d.x + d.w;
  }
  if (cur < ix1 - FIL) rim.push({ kind: 'seg', a: [cur, iy0], b: [ix1 - FIL, iy0] });
  rim.push({ kind: 'seg', a: [ix1, iy0 + FIL], b: [ix1, iy1 - FIL] });
  rim.push({ kind: 'arc', cx: ix1 - FIL, cy: iy0 + FIL, r: FIL, a0: -HALF, a1: 0 });
  rim.push({ kind: 'arc', cx: ix1 - FIL, cy: iy1 - FIL, r: FIL, a0: 0, a1: HALF });
  cur = ix1 - FIL;
  for (let i = bottomDrives.length - 1; i >= 0; i--) {
    const d = bottomDrives[i];
    if (cur > d.x + d.w) rim.push({ kind: 'seg', a: [d.x + d.w, iy1], b: [cur, iy1] });
    cur = d.x;
  }
  if (cur > ix0 + FIL) rim.push({ kind: 'seg', a: [ix0 + FIL, iy1], b: [cur, iy1] });
  rim.push({ kind: 'seg', a: [ix0, iy1 - FIL], b: [ix0, iy0 + FIL] });
  rim.push({ kind: 'arc', cx: ix0 + FIL, cy: iy1 - FIL, r: FIL, a0: HALF, a1: Math.PI });
  rim.push({ kind: 'arc', cx: ix0 + FIL, cy: iy0 + FIL, r: FIL, a0: Math.PI, a1: Math.PI * 1.5 });

  // Driveway side lines (main.js lines 234-248): rim-clamped, pad-clamped.
  const sides = [];
  for (const d of driveways) {
    if (d.pad) continue;
    let y0 = d.y, y1 = d.y + d.h;
    if (d.y < iy0 && d.y + d.h > iy0) y0 = iy0;
    if (d.y < iy1 && d.y + d.h > iy1) y1 = iy1;
    for (const p of driveways) {
      if (p.pad && p.x < d.x + d.w && p.x + p.w > d.x &&
          p.y < y1 && p.y + p.h > d.y) {
        y1 = Math.min(y1, p.y);
      }
    }
    if (Math.abs(y1 - y0) > EPS) {
      sides.push({ ax: d.x + 1.5, ay: y0, bx: d.x + 1.5, by: y1 });
      sides.push({ ax: d.x + d.w - 1.5, ay: y0, bx: d.x + d.w - 1.5, by: y1 });
    }
  }
  // Fountain spur side lines (main.js lines 250-264): rim to plaza circle.
  const plazaR = 150;
  for (const spur of spurs) {
    for (const lx of [spur.x + 1.5, spur.x + spur.w - 1.5]) {
      const dx = lx - fountain.x;
      const dy = Math.sqrt(Math.max(0, plazaR * plazaR - dx * dx));
      if (spur.y < fountain.y) {
        sides.push({ ax: lx, ay: iy0, bx: lx, by: fountain.y - dy });
      } else {
        sides.push({ ax: lx, ay: iy1, bx: lx, by: fountain.y + dy });
      }
    }
  }

  // Centre dashes (main.js lines 193-230), only for dash surfaces.
  const dashes = [];
  if (loopSurf.dash) {
    const inset = road.left.w / 2;
    const cr = R - inset;
    const rx0 = road.top.x + inset, ry0 = road.top.y + inset;
    const rx1 = road.top.x + road.top.w - inset, ry1 = road.bottom.y + road.bottom.h - inset;
    const segs = [];
    const addLine = (ax, ay, bx, by) =>
      segs.push({ kind: 'l', ax, ay, bx, by, len: Math.hypot(bx - ax, by - ay) });
    const addArc = (cx, cy, a0, a1) =>
      segs.push({ kind: 'a', cx, cy, a0, a1, len: Math.abs(a1 - a0) * cr });
    addLine(rx0 + cr, ry0, rx1 - cr, ry0);
    addArc(rx1 - cr, ry0 + cr, -HALF, 0);
    addLine(rx1, ry0 + cr, rx1, ry1 - cr);
    addArc(rx1 - cr, ry1 - cr, 0, HALF);
    addLine(rx1 - cr, ry1, rx0 + cr, ry1);
    addArc(rx0 + cr, ry1 - cr, HALF, Math.PI);
    addLine(rx0, ry1 - cr, rx0, ry0 + cr);
    addArc(rx0 + cr, ry0 + cr, Math.PI, Math.PI * 1.5);
    const at = (t) => {
      for (const s of segs) {
        if (t > s.len) { t -= s.len; continue; }
        if (s.kind === 'l') {
          const u = s.len ? t / s.len : 0;
          return { x: s.ax + (s.bx - s.ax) * u, y: s.ay + (s.by - s.ay) * u };
        }
        const a = s.a0 + (s.a1 - s.a0) * (t / s.len);
        return { x: s.cx + Math.cos(a) * cr, y: s.cy + Math.sin(a) * cr };
      }
      return null;
    };
    const total = segs.reduce((a, s) => a + s.len, 0);
    const DASH_LEN = 26, DASH_GAP = 26;
    for (let t = 0; t + DASH_LEN <= total; t += DASH_LEN + DASH_GAP) {
      const p = at(t), q = at(t + DASH_LEN);
      dashes.push({ ax: p.x, ay: p.y, bx: q.x, by: q.y });
    }
  }

  return { spandrels, cuts, rim, sides, dashes };
}

// js/gate-snap.js closest-point scan (lines 39-64, 146-165, 169-194) — the
// engine-side gate lines run this over the engine's own elements.
function closestOnSeg(ax, ay, bx, by, px, py) {
  const dx = bx - ax, dy = by - ay;
  const len2 = dx * dx + dy * dy;
  if (len2 < EPS) return [ax, ay];
  let t = ((px - ax) * dx + (py - ay) * dy) / len2;
  if (t < 0) t = 0; else if (t > 1) t = 1;
  return [ax + dx * t, ay + dy * t];
}
function closestOnArc(cx, cy, r, a0, a1, px, py) {
  const dx = px - cx, dy = py - cy;
  if (dx * dx + dy * dy < EPS) {
    return [cx + Math.cos(a0) * r, cy + Math.sin(a0) * r];
  }
  let a = Math.atan2(dy, dx);
  while (a < a0) a += 2 * Math.PI;
  if (a <= a1) return [cx + Math.cos(a) * r, cy + Math.sin(a) * r];
  const e0 = [cx + Math.cos(a0) * r, cy + Math.sin(a0) * r];
  const e1 = [cx + Math.cos(a1) * r, cy + Math.sin(a1) * r];
  const d0 = (px - e0[0]) ** 2 + (py - e0[1]) ** 2;
  const d1 = (px - e1[0]) ** 2 + (py - e1[1]) ** 2;
  return d0 <= d1 ? e0 : e1;
}
function closestOnElements(elems, px, py) {
  let best = null, bestD = Infinity;
  for (const e of elems) {
    const q = e.kind === 'seg'
      ? closestOnSeg(e.a[0], e.a[1], e.b[0], e.b[1], px, py)
      : closestOnArc(e.cx, e.cy, e.r, e.a0, e.a1, px, py);
    const d = (q[0] - px) ** 2 + (q[1] - py) ** 2;
    if (d < bestD) { bestD = d; best = q; }
  }
  return best;
}
function travelDir(gates, i) {
  const n = gates.length;
  const g = gates[i];
  for (const k of [1, -1, 2, -2, 3, -3]) {
    const o = gates[((i + k) % n + n) % n];
    const dx = o.x - g.x, dy = o.y - g.y;
    if (dx * dx + dy * dy > EPS) return [dx, dy];
  }
  return [1, 0];
}
function engineGateLines(gates) {
  return gates.map((g, i) => {
    const outer = closestOnElements(engine.outer, g.x, g.y);
    const rim = closestOnElements(engine.rim, g.x, g.y);
    const [tx, ty] = travelDir(gates, i);
    const lx = rim[0] - outer[0], ly = rim[1] - outer[1];
    let nx = -ly, ny = lx;
    if (nx * tx + ny * ty < 0) { nx = -nx; ny = -ny; }
    const m = Math.hypot(nx, ny) || 1;
    return { x1: outer[0], y1: outer[1], x2: rim[0], y2: rim[1],
             nx: nx / m, ny: ny / m };
  });
}

// ------------------------------------------------------------------- diffing
const close = (a, b) => Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) <= EPS;
const fmt = (v) => (typeof v === 'number' ? v.toFixed(3) : JSON.stringify(v));

// Canonical segment form: endpoints sorted lexicographically, so a line drawn
// in either direction compares equal (the old rim path walks some sides
// right-to-left; geometry is direction-free).
function canonSeg(s) {
  const [ax, ay] = s.a || [s.ax, s.ay];
  const [bx, by] = s.b || [s.bx, s.by];
  return ay < by || (ay === by && ax <= bx)
    ? [ax, ay, bx, by]
    : [bx, by, ax, ay];
}
function segClose(x, y) {
  return x.length === y.length && x.every((v, i) => close(v, y[i]));
}
function elemKey(e) {
  return e.kind === 'seg'
    ? `seg ${canonSeg(e).map(fmt).join(',')}`
    : `arc (${fmt(e.cx)}, ${fmt(e.cy)}) r${fmt(e.r)} ${fmt(e.a0)}..${fmt(e.a1)}`;
}

// Compare two ordered element lists (outer / rim): same count, same order,
// same geometry per slot — gate-snap's closest-point tie-breaks depend on
// both.
function diffElements(name, got, want, issues) {
  if (got.length !== want.length) {
    issues.push(`${name}: count ${got.length} vs old ${want.length}` +
      (got.length === want.length + 1 || want.length === got.length + 1
        ? ` — extra/missing slot: got [${got.map(elemKey).join(' | ')}]` +
          ` old [${want.map(elemKey).join(' | ')}]`
        : ''));
    return;
  }
  for (let i = 0; i < got.length; i++) {
    const g = got[i], o = want[i];
    if (g.kind !== o.kind) {
      issues.push(`${name} #${i}: kind ${g.kind} vs old ${o.kind} — got [${got.map(elemKey).join(' | ')}]`);
      continue;
    }
    if (g.kind === 'seg') {
      if (!segClose(canonSeg(g), canonSeg(o))) {
        issues.push(`${name} #${i}: ${elemKey(g)} vs old ${elemKey(o)}`);
      }
    } else if (!close(g.cx, o.cx) || !close(g.cy, o.cy) ||
               !close(g.r, o.r) || !close(g.a0, o.a0) || !close(g.a1, o.a1)) {
      issues.push(`${name} #${i}: ${elemKey(g)} vs old ${elemKey(o)}`);
    }
  }
}

// Canonical multiset of side lines / dash runs (order-free: the old renderer
// draws them as independent lineBetween calls).
function segListKey(list) {
  return list.map(canonSeg).map((c) => c.map(fmt).join(',')).sort();
}
function diffSegList(name, got, want, issues) {
  const gk = segListKey(got), wk = segListKey(want);
  if (gk.length !== wk.length) {
    issues.push(`${name}: count ${got.length} vs old ${want.length}`);
  }
  for (let i = 0; i < Math.max(gk.length, wk.length); i++) {
    if (gk[i] !== wk[i]) {
      issues.push(`${name} #${i}: got ${gk[i] ?? '—'} vs old ${wk[i] ?? '—'}`);
    }
  }
}

function diffTuples(name, got, want, issues) {
  if (got.length !== want.length) {
    issues.push(`${name}: count ${got.length} vs old ${want.length}`);
    return;
  }
  // booleans compare strictly; numbers within EPS
  const eq = (a, b) =>
    (typeof a === 'boolean' || typeof b === 'boolean') ? a === b : close(a, b);
  for (let i = 0; i < got.length; i++) {
    const a = got[i], b = want[i];
    for (let k = 0; k < a.length; k++) {
      if (!eq(a[k], b[k])) {
        issues.push(`${name} #${i} field ${k}: ${fmt(a[k])} vs old ${fmt(b[k])}`);
        break;
      }
    }
  }
}

// ------------------------------------------------------------------- checks
const results = [];
const add = (name, issues, summary) => results.push({ name, issues, summary });

const oldOuterElems = oldOuterElements(ROAD);
const oldRimElems = oldRim(ROAD, DRIVEWAYS, FOUNTAIN_ROAD);
const old = oldPaint(ROAD, DRIVEWAYS, FOUNTAIN_ROAD, FOUNTAIN);

// 1. outer edge line — ordered elements (gate-snap order preserved)
{
  const issues = [];
  diffElements('outer', engine.outer, oldOuterElems, issues);
  add('outer', issues, `${engine.outer.length} elements (rounded rect)`);
}

// 2. inner rim — ordered elements, same slot order as gate-snap's rimElements
//    (its closest-point tie-breaks depend on scan order)
{
  const issues = [];
  diffElements('rim', engine.rim, oldRimElems, issues);
  add('rim', issues, `${engine.rim.length} elements (filleted, mouth-broken)`);
}

// 3. mouths — the old code only ever broke the top/bottom rims; the engine
//    computes all four sides, so left/right must come out empty on this
//    course (a band crossing them would be a deliberate generalisation, not
//    parity). Spans clamped to the fillet-trimmed rim range on both sides —
//    subtractSpans clamps anyway; this just makes the comparison well-defined.
{
  const issues = [];
  const ix0 = ROAD.left.x + ROAD.left.w, iy0 = ROAD.top.y + ROAD.top.h;
  const ix1 = ROAD.right.x, iy1 = ROAD.bottom.y;
  const lo = ix0 + 50, hi = ix1 - 50;
  const clamp = (spans) => spans
    .map(([a, b]) => [Math.max(a, lo), Math.min(b, hi)])
    .filter(([a, b]) => b - a > EPS)
    .sort((p, q) => p[0] - q[0]);
  const spans = (list) => list.map((d) => [d.x, d.x + d.w]);
  const want = oldMouthSpans(ROAD, DRIVEWAYS, FOUNTAIN_ROAD);
  for (const side of ['top', 'bottom']) {
    const gk = clamp(engine.mouths[side]).map((c) => c.map(fmt).join(',')).sort();
    const wk = clamp(spans(want[side])).map((c) => c.map(fmt).join(',')).sort();
    if (gk.length !== wk.length) issues.push(`${side} rim mouths: ${gk.length} vs old ${wk.length}`);
    for (let i = 0; i < Math.max(gk.length, wk.length); i++) {
      if (gk[i] !== wk[i]) issues.push(`${side} rim mouth #${i}: got ${gk[i] ?? '—'} vs old ${wk[i] ?? '—'}`);
    }
  }
  if (engine.mouths.left.length) issues.push(`left rim mouths: engine breaks ${engine.mouths.left.length}, old code has none`);
  if (engine.mouths.right.length) issues.push(`right rim mouths: engine breaks ${engine.mouths.right.length}, old code has none`);
  add('mouths', issues, `top ${engine.mouths.top.length}, bottom ${engine.mouths.bottom.length}, sides 0`);
}

// 4. spandrels + sand cuts — ordered tuples (draw order is fixed)
{
  const issues = [];
  diffTuples('spandrels', engine.spandrels.map((s) =>
    [s.cx, s.cy, s.ax, s.ay, s.fx, s.fy, s.a0, s.a1]), old.spandrels, issues);
  diffTuples('cuts', engine.cuts.map((c) =>
    [c.cx, c.cy, c.dx, c.dy, c.ox, c.oy, c.a0, c.a1, !!c.ccw]),
    old.cuts, issues);
  add('corners', issues, `${engine.spandrels.length} spandrels, ${engine.cuts.length} sand cuts`);
}

// 5. appendage side lines — canonical multiset
{
  const issues = [];
  diffSegList('sides', engine.sides, old.sides, issues);
  add('sides', issues, `${engine.sides.length} side lines`);
}

// 6. centre dashes — ordered (both sides walk the same path from t = 0)
{
  const issues = [];
  diffSegList('dashes', engine.dashes, old.dashes, issues);
  add('dashes', issues, `${engine.dashes.length} dash runs${loopSurf.dash ? '' : ' (no dash surface)'}`);
}

// 7. gate lines end-to-end: the REAL js/gate-snap.js vs a closest-point scan
//    over the engine's own outer/rim elements. This is the property step 3
//    (gate-snap rebuilt on the engine) relies on — endpoints AND forward
//    normals, in gate order.
{
  const issues = [];
  const real = GateSnap.all(RACE_GATES, ROAD, DRIVEWAYS, FOUNTAIN_ROAD);
  const got = engineGateLines(RACE_GATES);
  if (real.length !== got.length) issues.push(`count: ${got.length} vs gate-snap ${real.length}`);
  for (let i = 0; i < Math.min(real.length, got.length); i++) {
    const r = real[i], g = got[i];
    const vals = [g.x1, g.y1, g.x2, g.y2, g.nx, g.ny];
    const wants = [r.x1, r.y1, r.x2, r.y2, r.nx, r.ny];
    const names = ['x1', 'y1', 'x2', 'y2', 'nx', 'ny'];
    for (let k = 0; k < vals.length; k++) {
      if (!close(vals[k], wants[k])) {
        issues.push(`gate #${i} ${names[k]}: engine ${fmt(vals[k])} vs gate-snap ${fmt(wants[k])}`);
      }
    }
  }
  add('gate-lines', issues, `${real.length} lines + normals vs real js/gate-snap.js`);
}

// 8. ramp mouths (ping-fc8c66): the visible turnout strips cut the inner rim
//    where they emerge from under a band. The expected spans are derived here
//    INDEPENDENTLY of the engine's slab intersection: the strip's four edges,
//    walked as segments, cross the rim line at (at most) two points, and the
//    interval between them — clipped to the side's span — is the mouth. The
//    engine's mouths must be exactly the union of the band mouths (categories
//    3/6 proved those against the old renderer) and the strip spans; sides the
//    strips don't cut, and every arc, must not move a byte; and the gate
//    lines — no gate sits near the §34 mouth — must be unchanged.
{
  const issues = [];
  const boxes = vm.runInNewContext('rampStripBoxes(RAMPS);', ctx,
    { filename: 'rampStripBoxes(RAMPS)' });
  const withRamps = RoadLines.compute(engineBands, {
    plaza: plazaBand ? { x: FOUNTAIN.x, y: FOUNTAIN.y, r: 150 } : null,
    dash: !!loopSurf.dash,
    ramps: boxes,
  });

  const ix0 = ROAD.left.x + ROAD.left.w, iy0 = ROAD.top.y + ROAD.top.h;
  const ix1 = ROAD.right.x, iy1 = ROAD.bottom.y;
  // Independent box-vs-line span: walk the strip's four edges as segments and
  // collect where each crosses the side's line — a line crossing a convex box
  // transversally hits exactly two edges, which bound the span (a line
  // touching one vertex registers the same point twice → zero-length → no
  // cut, matching the engine's positive-length rule). Deliberately a
  // different algorithm from the engine's slab test: same answer, independent
  // code path.
  const boxSpanOnLine = (horiz, coord, lo, hi, B) => {
    const ca = Math.cos(B.angle || 0), sa = Math.sin(B.angle || 0);
    const corners = [];
    for (const [su, sv] of [[1, 1], [1, -1], [-1, -1], [-1, 1]]) {
      corners.push([
        B.x + su * B.hl * ca - sv * B.hw * sa,
        B.y + su * B.hl * sa + sv * B.hw * ca,
      ]);
    }
    const at = [];
    for (let i = 0; i < 4; i++) {
      const [x0, y0] = corners[i], [x1, y1] = corners[(i + 1) % 4];
      const d = horiz ? y1 - y0 : x1 - x0;
      if (Math.abs(d) < EPS) continue;      // edge parallel to the line
      const t = horiz ? (coord - y0) / d : (coord - x0) / d;
      if (t < 0 || t > 1) continue;         // crossing outside the edge
      at.push(horiz ? x0 + t * (x1 - x0) : y0 + t * (y1 - y0));
    }
    if (at.length < 2) return null;
    const a = Math.max(lo, Math.min(...at));
    const b = Math.min(hi, Math.max(...at));
    return b - a > EPS ? [a, b] : null;
  };
  // The merge the engine performs: band mouths + strip spans, unioned and
  // sorted by start (cloned — the merge mutates the spans).
  const mergeSpans = (spans) => {
    const s = spans.filter(Boolean).map(([a, b]) => [a, b])
      .sort((p, q) => p[0] - q[0]);
    const out = [];
    for (const [a, b] of s) {
      const last = out[out.length - 1];
      if (last && a <= last[1]) last[1] = Math.max(last[1], b);
      else out.push([a, b]);
    }
    return out;
  };
  // Which rim elements belong to which side (the arcs never move).
  const sideOf = (e, side) => {
    if (e.kind !== 'seg') return false;
    if (side === 'top') return e.a[1] === iy0;
    if (side === 'bottom') return e.a[1] === iy1;
    if (side === 'left') return e.a[0] === ix0;
    return e.a[0] === ix1;                      // right
  };
  const key = (e) => e.kind === 'seg'
    ? `s${fmt(e.a[0])},${fmt(e.a[1])},${fmt(e.b[0])},${fmt(e.b[1])}`
    : `a${fmt(e.cx)},${fmt(e.cy)},${fmt(e.r)},${fmt(e.a0)},${fmt(e.a1)}`;

  const sides = [
    ['top', true, iy0, ix0, ix1],
    ['right', false, ix1, iy0, iy1],
    ['bottom', true, iy1, ix0, ix1],
    ['left', false, ix0, iy0, iy1],
  ];
  // The sides the strips actually cut — the only sides whose segs may
  // legitimately differ between the two computes (that split itself is
  // verified above via mouths + seg endpoints)
  const rampCut = sides
    .filter(([, horiz, coord, lo, hi]) =>
      boxes.some((B) => boxSpanOnLine(horiz, coord, lo, hi, B)))
    .map(([name]) => name);
  for (const [name, horiz, coord, lo, hi] of sides) {
    const want = mergeSpans([
      ...engine.mouths[name],
      ...boxes.map((B) => boxSpanOnLine(horiz, coord, lo, hi, B)),
    ]);
    const got = withRamps.mouths[name];
    if (want.length !== got.length) {
      issues.push(`${name} rim mouths: ${got.length} vs ${want.length} expected`);
      continue;
    }
    for (let k = 0; k < want.length; k++) {
      if (!close(got[k][0], want[k][0]) || !close(got[k][1], want[k][1])) {
        issues.push(`${name} rim mouth #${k}: engine [${fmt(got[k][0])}, ${fmt(got[k][1])}] vs expected [${fmt(want[k][0])}, ${fmt(want[k][1])}]`);
      }
    }
    if (got.length) {
      // the rim splits at every mouth: both bounds must appear as endpoints
      // of that side's segs
      const along = (e) => (horiz ? [e.a[0], e.b[0]] : [e.a[1], e.b[1]]);
      const ends = withRamps.rim.filter((e) => sideOf(e, name)).flatMap(along);
      for (const [a, b] of got) {
        if (!ends.some((v) => close(v, a)) || !ends.some((v) => close(v, b))) {
          issues.push(`${name} rim segs don't split at mouth [${fmt(a)}, ${fmt(b)}]`);
        }
      }
    }
    // every side the strips don't cut, and every arc: byte-identical to the
    // ramps-less engine
    const rest = (rim) => rim.filter((e) => !sideOf(e, name)
      && !rampCut.some((s) => sideOf(e, s))).map(key);
    const wr = rest(engine.rim), gr = rest(withRamps.rim);
    if (wr.length !== gr.length) {
      issues.push(`${name}: other rim elements: ${gr.length} vs ${wr.length}`);
    } else {
      for (let k = 0; k < wr.length; k++) {
        if (wr[k] !== gr[k]) issues.push(`${name}: other rim element #${k}: ${gr[k]} vs ${wr[k]}`);
      }
    }
  }

  // gate lines: endpoint 2 snaps to the rim — the §34 mouth sits between
  // gates far enough that the cut must not move any line
  const plain = GateSnap.all(RACE_GATES, ROAD, DRIVEWAYS, FOUNTAIN_ROAD);
  const ramped = GateSnap.all(RACE_GATES, ROAD, DRIVEWAYS, FOUNTAIN_ROAD, boxes);
  if (plain.length !== ramped.length) {
    issues.push(`gate lines with ramps: ${ramped.length} vs ${plain.length}`);
  } else {
    for (let i = 0; i < plain.length; i++) {
      const a = [plain[i].x1, plain[i].y1, plain[i].x2, plain[i].y2, plain[i].nx, plain[i].ny];
      const b = [ramped[i].x1, ramped[i].y1, ramped[i].x2, ramped[i].y2, ramped[i].nx, ramped[i].ny];
      if (!a.every((v, k) => close(v, b[k]))) issues.push(`gate #${i} moved by the ramp cut`);
    }
  }
  add('ramp-mouths', issues,
    `${boxes.length} strip boxes, cut on ${rampCut.length} side(s)`
    + (rampCut.length ? ` (${rampCut.join(', ')})` : '')
    + ', gate lines stable');
}

// ------------------------------------------------------------------- report
console.log(`roadlines golden — ${entry.id} (${COURSE})`);
console.log('  engine   js/roadlines.js RoadLines.compute (vm)');
console.log('  old      frozen transcription of js/main.js + js/gate-snap.js,');
console.log('           plus the real GateSnap.all for the gate-line end-to-end');
console.log('');
let failed = 0;
for (const r of results) {
  const ok = !r.issues.length;
  if (!ok) failed++;
  console.log(`  ${ok ? 'ok  ' : 'FAIL'}  ${r.name.padEnd(10)} ${r.summary}`);
  for (const p of r.issues) console.log(`          - ${p}`);
}
console.log('');
if (failed) {
  console.log(`roadlines golden FAILED: ${failed} of ${results.length} categories disagree.`);
  console.log('The engine does not reproduce the old hand-rolled geometry — fix');
  console.log('js/roadlines.js (or, if the old renderer was wrong on purpose, the');
  console.log('transcriptions here) and re-run: node tools/roadlines-golden.mjs');
  process.exitCode = 1;
} else {
  console.log(`roadlines golden OK: engine reproduces the old geometry (plus the ramp-mouth cuts) on all ${results.length} categories.`);
}