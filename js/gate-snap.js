// js/gate-snap.js
// Gate-line snapping (§6.4 rework): the geometry of every race gate line is
// DERIVED from the gate's point location alone, so the editor only places a
// point and the line lands exactly where it must. The two endpoints are the
// closest points on the two white guide paths main.js paints (depth -28.9):
//
//   - the OUTER edge line: the rounded rect just inside the road rim
//     (ROAD.top + 1.5 inset, corner radius 90 — half the 3 px line width),
//   - the INNER rim: the loop hole's rim (left.x + left.w, top.y + top.h,
//     right.x, bottom.y) with 50 px corner fillets, broken at the driveway /
//     fountain-spur mouths exactly like the painted rim (same filters, same
//     pad exclusion, top/bottom rims only).
//
// A gate line therefore touches the white lines on both sides of the road at
// every gate — straight legs get a perpendicular chord, corner gates a
// diagonal that ends ON the curved lines instead of off in the sand — and the
// gantry posts (js/main.js) / colliders (js/cars.js) sit on those endpoints.
//
// Each line also carries a unit FORWARD NORMAL (nx, ny): the perpendicular
// pointing along the race direction. It is chosen by the chord rule — the
// perpendicular whose dot with (next gate - this gate) is positive — so the
// server's crossing test credits a car only when it crosses the gate interior
// in the right direction (prev relayed position behind, current on or ahead).
//
// Load order: before js/world.js (classic script; the top-level const is
// shared across scripts in the page, like js/roadgraph.js). server.py mirrors
// the derivation exactly (_snap_gate_lines) and tools/check-parity.mjs diffs
// the result on both sides — any divergence means the two sides disagree
// about which cars get credit.

const GateSnap = (() => {
  const INSET = 1.5;     // guide lines sit half a line width inside the rim
  const OUTER_R = 90;    // outer edge line corner radius (main.js)
  const FIL = 50;        // inner rim corner fillet radius (main.js)
  const HALF = Math.PI / 2;
  const EPS = 1e-9;

  // ---- closest point on a straight segment ----
  function closestOnSeg(ax, ay, bx, by, px, py) {
    const dx = bx - ax, dy = by - ay;
    const len2 = dx * dx + dy * dy;
    if (len2 < EPS) return [ax, ay];
    let t = ((px - ax) * dx + (py - ay) * dy) / len2;
    if (t < 0) t = 0; else if (t > 1) t = 1;
    return [ax + dx * t, ay + dy * t];
  }

  // ---- closest point on a circular arc (sweep <= pi) ----
  // Radial projection when the point's angle falls inside the sweep, else
  // the nearer of the two arc ends.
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

  // Elements of the outer edge line: four straight edges + four corner arcs,
  // the same rounded rect main.js strokes (strokeRoundedRect).
  function outerElements(road) {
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

  // Mouths that break the inner rim, mirroring main.js exactly: non-pad
  // driveways and fountain spurs that open onto the top rim (y === iy0) or
  // reach the bottom rim (y < iy1 && y + h >= iy1). Left/right rims get no
  // breaks (main.js has none), and the plaza band itself is not a mouth.
  function mouthSpans(road, driveways, fountainRoad) {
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

  // Cut [lo, hi] by the cut intervals (sorted, may overlap / stick out).
  function subtractSpans(lo, hi, cuts) {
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

  // Elements of the inner rim: the four filleted corner arcs plus the four
  // straight edges, the top/bottom ones split into sub-segments by the
  // driveway / spur mouths (the painted rim is broken there).
  function rimElements(road, driveways, fountainRoad) {
    const ix0 = road.left.x + road.left.w;
    const iy0 = road.top.y + road.top.h;
    const ix1 = road.right.x;
    const iy1 = road.bottom.y;
    const { top, bottom } = mouthSpans(road, driveways, fountainRoad);
    const span = (list) => list.map((d) => [d.x, d.x + d.w]);
    const elems = [];
    for (const [lo, hi] of subtractSpans(ix0 + FIL, ix1 - FIL, span(top))) {
      elems.push({ kind: 'seg', a: [lo, iy0], b: [hi, iy0] });
    }
    elems.push({ kind: 'seg', a: [ix1, iy0 + FIL], b: [ix1, iy1 - FIL] });
    for (const [lo, hi] of subtractSpans(ix0 + FIL, ix1 - FIL, span(bottom))) {
      elems.push({ kind: 'seg', a: [lo, iy1], b: [hi, iy1] });
    }
    elems.push({ kind: 'seg', a: [ix0, iy1 - FIL], b: [ix0, iy0 + FIL] });
    elems.push({ kind: 'arc', cx: ix1 - FIL, cy: iy0 + FIL, r: FIL, a0: -HALF, a1: 0 });
    elems.push({ kind: 'arc', cx: ix1 - FIL, cy: iy1 - FIL, r: FIL, a0: 0, a1: HALF });
    elems.push({ kind: 'arc', cx: ix0 + FIL, cy: iy1 - FIL, r: FIL, a0: HALF, a1: Math.PI });
    elems.push({ kind: 'arc', cx: ix0 + FIL, cy: iy0 + FIL, r: FIL, a0: Math.PI, a1: Math.PI * 1.5 });
    return elems;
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

  // ---- the snap itself ----
  // Endpoint 1 is the closest point on the outer edge line, endpoint 2 the
  // closest on the (mouth-broken) inner rim — outer to inner at every gate.
  function lineFor(gate, road, driveways, fountainRoad) {
    const outer = closestOnElements(outerElements(road), gate.x, gate.y);
    const rim = closestOnElements(rimElements(road, driveways, fountainRoad), gate.x, gate.y);
    return { x1: outer[0], y1: outer[1], x2: rim[0], y2: rim[1] };
  }

  // Travel direction for gate i: towards the next gate, falling back to the
  // previous / next-next when a neighbour coincides (a degenerate course),
  // and finally east when every gate sits on one point.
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

  // All gate lines with forward normals: lineFor per gate, then the chord
  // rule picks the perpendicular pointing along the race direction.
  function all(gates, road, driveways, fountainRoad) {
    return gates.map((g, i) => {
      const ln = lineFor(g, road, driveways, fountainRoad);
      const [tx, ty] = travelDir(gates, i);
      const lx = ln.x2 - ln.x1, ly = ln.y2 - ln.y1;
      let nx = -ly, ny = lx;
      if (nx * tx + ny * ty < 0) { nx = -nx; ny = -ny; }
      const m = Math.hypot(nx, ny) || 1;
      return { x1: ln.x1, y1: ln.y1, x2: ln.x2, y2: ln.y2,
               nx: nx / m, ny: ny / m };
    });
  }

  return { lineFor, all };
})();
