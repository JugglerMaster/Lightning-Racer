// js/gate-snap.js
// Gate-line snapping (§6.4 rework): the geometry of every race gate line is
// DERIVED from the gate's point location alone, so the editor only places a
// point and the line lands exactly where it must. The two endpoints are the
// closest points on the two white guide paths the road-line engine
// (js/roadlines.js) paints:
//
//   - the OUTER edge line: the rounded rect just inside the road rim
//     (INSET inside the rim, corner radius OUTER_R),
//   - the INNER rim: the loop hole's rim, filleted (INNER_R) and broken at
//     the mouths — the appendage bands that open onto it.
//
// The guide paths come from RoadLines.compute — the same engine call the
// renderer (js/main.js) makes — so a gate line touches exactly the white
// lines that are on screen: straight legs get a perpendicular chord, corner
// gates a diagonal that ends ON the curved lines instead of off in the sand —
// and the gantry posts (js/main.js) / colliders (js/cars.js) sit on those
// endpoints.
//
// Each line also carries a unit FORWARD NORMAL (nx, ny): the perpendicular
// pointing along the race direction. It is chosen by the chord rule — the
// perpendicular whose dot with (next gate - this gate) is positive — so the
// server's crossing test credits a car only when it crosses the gate interior
// in the right direction (prev relayed position behind, current on or ahead).
//
// Load order: js/roadlines.js before this file (the top-level const is the
// shared global, exactly like js/roadgraph.js), this file before js/world.js.
// server.py mirrors the derivation exactly (_snap_gate_lines) and
// tools/check-parity.mjs diffs the result on both sides — any divergence
// means the two sides disagree about which cars get credit.

const GateSnap = (() => {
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

  // ---- the guide paths ----
  // The ring bands (road.top/bottom/left/right — the engine finds them by
  // name; world.js's constants, the LDtk parse and the editor's raw bands all
  // carry it) first, then every driveway / fountain spur as an appendage.
  // Plaza clamping and centre dashes are renderer concerns: the snap only
  // reads outer + rim. `ramps` — the visible turnout strip boxes (world.js
  // rampStripBoxes) — join the rim's mouth cuts (ping-fc8c66): a strip that
  // breaks the rim opens a mouth there, and a gate line ending on the cut
  // edge lands ON the mouth instead of the line running over it. Omitted =
  // the pre-ramp-cut geometry.
  function guideLines(road, driveways, fountainRoad, ramps) {
    return RoadLines.compute(
      [road.top, road.bottom, road.left, road.right]
        .concat(driveways, fountainRoad),
      { ramps: ramps || [] },
    );
  }

  // Endpoint 1 is the closest point on the outer edge line, endpoint 2 the
  // closest on the (mouth-broken) inner rim — outer to inner at every gate.
  function lineFor(gate, lines) {
    const outer = closestOnElements(lines.outer, gate.x, gate.y);
    const rim = closestOnElements(lines.rim, gate.x, gate.y);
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

  // All gate lines with forward normals: the guide lines are computed ONCE
  // for the whole course, then closest-point + chord rule per gate.
  function all(gates, road, driveways, fountainRoad, ramps) {
    const lines = guideLines(road, driveways, fountainRoad, ramps);
    return gates.map((g, i) => {
      const ln = lineFor(g, lines);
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