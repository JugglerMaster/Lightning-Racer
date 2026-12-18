// js/roadlines.js
// Generic road-line engine: the single source of truth for every painted road
// marking — outer edge line, mouth-broken inner rim, corner fillets/sand cuts,
// appendage side lines and centre dashes — so the renderer (js/main.js), the
// editor live preview and the gate-line snap (js/gate-snap.js, mirrored by
// server.py) all agree on one geometry.
//
// The model (road-paving plan §3):
//   - Every band is a rect {x, y, w, h} plus optional name / dir / pad.
//   - The four bands named top/bottom/left/right form the RING (required —
//     AI steering and gate-0 anchoring depend on the names). The ring's outer
//     boundary is one rounded rect (rim + INSET, corner radius OUTER_R); its
//     hole rim is the four inner sides at the rim, filleted (INNER_R) and
//     broken wherever another band covers a side with positive-length overlap
//     (a MOUTH — the openings the white lines must not cross).
//   - Every other non-pad band is an APPENDAGE (driveway, spur, generic
//     painted band): the two sides perpendicular to its marking axis get inset
//     side lines, broken where other bands cover them and clamped at the plaza
//     circle. dir ('h'/'v', default auto = the longer dimension) picks the
//     axis; a square band with no dir has no axis — no side lines, no dashes
//     (junction tile / plaza).
//   - The band containing the plaza point is the plaza: no side lines (the
//     renderer paints it as a circle) and side-line ends inside its circle are
//     clamped to the circle edge.
//
// Coverage is tested against the painted line position (the inset side line,
// the rim line itself), not the band edge: a band tangent to a side from
// outside never breaks it, one overlapping it with positive length does.
// Generalisation over the old hand-rolled filters: left/right rim sides get
// mouths too (dust-valley has none — parity holds), and a band straddling the
// rim from inside breaks it (the old top-rim filter needed d.y === iy0
// exactly; no dust-valley band does that).
//
// Parity: for dust-valley every output below is the geometry the old
// hand-rolled renderer produced, segment for segment — tools/roadlines-golden.mjs
// diffs the engine against a frozen transcription of js/main.js + js/gate-snap.js.
// Element order of outer/rim matches js/gate-snap.js exactly (its closest-point
// scan tie-breaks depend on scan order).
//
// Classic script: the top-level const is the global later scripts see (this
// is how js/gate-snap.js and js/main.js reach it, exactly like js/roadgraph.js
// and js/gate-snap.js), loaded before them in index.html / editor.html; the
// window property mirrors it for consumers that grab window.RoadLines and for
// the Node vm tooling. Pure geometry — no DOM, no Phaser.

const RoadLines = (function () {
  'use strict';

  const INSET = 1.5;      // guide lines sit half a line width inside the rim
  const OUTER_R = 90;     // outer edge line corner radius (main.js strokeRoundedRect)
  const INNER_R = 50;     // inner rim corner fillet radius (main.js)
  const DASH_LEN = 26;
  const DASH_GAP = 26;
  const EPS = 1e-9;
  const HALF = Math.PI / 2;
  const PI = Math.PI;
  const RING_NAMES = ['top', 'bottom', 'left', 'right'];

  // ---- span arithmetic (same semantics as js/gate-snap.js subtractSpans) ----
  // Cut intervals (sorted; may overlap / stick out) from [lo, hi].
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

  function bandName(b) {
    return b.name || b.band || null;
  }

  // Marking axis: explicit dir wins, else the longer dimension. A square band
  // with no dir has no axis — no side lines and no centre dashes.
  function axisOf(b) {
    if (b.dir === 'h' || b.dir === 'v') return b.dir;
    if (b.w > b.h) return 'h';
    if (b.h > b.w) return 'v';
    return null;
  }

  // Portion of the line {cross = lineCoord, along in [spanLo, spanHi]} covered
  // by band O's CLOSED rect, or null. horiz picks the axis: a horizontal line
  // (constant y) is covered when O.y contains lineCoord and O's x range
  // overlaps [spanLo, spanHi] with positive length; vertical mirrors.
  function lineCoveredBy(lineCoord, spanLo, spanHi, O, horiz) {
    if (horiz) {
      if (!(O.y <= lineCoord && lineCoord <= O.y + O.h)) return null;
      const lo = Math.max(spanLo, O.x), hi = Math.min(spanHi, O.x + O.w);
      return hi - lo > EPS ? [lo, hi] : null;
    }
    if (!(O.x <= lineCoord && lineCoord <= O.x + O.w)) return null;
    const lo = Math.max(spanLo, O.y), hi = Math.min(spanHi, O.y + O.h);
    return hi - lo > EPS ? [lo, hi] : null;
  }

  // Portion of the line {cross = lineCoord, along in [spanLo, spanHi]} covered
  // by an ORIENTED box O {x, y, angle, hl, hw} (centred at (x, y), half-length
  // hl along its angle axis, half-width hw across it), or null — same covered-
  // span semantics as lineCoveredBy. The slab method walks the line in its own
  // parameter and clips each box axis's interval; a line axis parallel to a box
  // axis is satisfied everywhere or nowhere on that axis. server.py's
  // _line_covered_by_box mirrors this arithmetic op-for-op (check-parity diffs
  // the resulting rim elements).
  function lineCoveredByBox(lineCoord, spanLo, spanHi, O, horiz) {
    const ca = Math.cos(O.angle || 0), sa = Math.sin(O.angle || 0);
    let aU, bU, aV, bV;   // along-axis / across-axis coefficients of the
                          // point offset from the box centre: a*t + b
    if (horiz) {
      const dy = lineCoord - O.y;
      aU = ca;  bU = dy * sa - O.x * ca;
      aV = -sa; bV = O.x * sa + dy * ca;
    } else {
      const dx = lineCoord - O.x;
      aU = sa;  bU = dx * ca - O.y * sa;
      aV = ca;  bV = -dx * sa - O.y * ca;
    }
    let lo = spanLo, hi = spanHi;
    const clip = (a, b, half) => {
      if (Math.abs(a) < EPS) return Math.abs(b) <= half;  // parallel axis
      let t0 = (-half - b) / a, t1 = (half - b) / a;
      if (t0 > t1) { const s = t0; t0 = t1; t1 = s; }
      lo = Math.max(lo, t0);
      hi = Math.min(hi, t1);
      return true;
    };
    if (!clip(aU, bU, O.hl) || !clip(aV, bV, O.hw)) return null;
    return hi - lo > EPS ? [lo, hi] : null;
  }

  // ---- appendage side lines ----
  // Each span after coverage subtraction + plaza clamping becomes one entry;
  // bandIndex points back at the input band (the renderer looks up its
  // surface for the line colour).
  function pushSide(out, horiz, coord, lo, hi, plaza, bi) {
    if (plaza) {
      const d = horiz ? coord - plaza.y : coord - plaza.x;
      const rr = plaza.r * plaza.r - d * d;
      if (rr > 0) {
        const half = Math.sqrt(rr);
        const center = horiz ? plaza.x : plaza.y;
        const ends = [lo, hi];
        for (let i = 0; i < 2; i++) {
          const off = ends[i] - center;
          if (off * off < rr) {           // strictly inside the circle
            ends[i] = off < 0 ? center - half : center + half;
          }
        }
        lo = ends[0];
        hi = ends[1];
      }
    }
    if (hi - lo <= EPS) return;
    out.push(horiz
      ? { ax: lo, ay: coord, bx: hi, by: coord, bandIndex: bi }
      : { ax: coord, ay: lo, bx: coord, by: hi, bandIndex: bi });
  }

  function sideLines(bands, ringIdx, plazaBand, plaza) {
    const out = [];
    bands.forEach((b, bi) => {
      if (ringIdx.has(bi)) return;        // the ring is drawn by outer/rim
      if (b.pad) return;                  // pads get no side lines (main.js)
      if (b === plazaBand) return;        // the plaza is painted as a circle
      const axis = axisOf(b);
      if (!axis) return;                  // square + auto: junction tile
      const sides = axis === 'v' ? ['left', 'right'] : ['top', 'bottom'];
      for (const side of sides) {
        const horiz = axis === 'h';       // the line itself runs along x
        let coord, lo, hi;
        if (side === 'left') { coord = b.x + INSET; lo = b.y; hi = b.y + b.h; }
        else if (side === 'right') { coord = b.x + b.w - INSET; lo = b.y; hi = b.y + b.h; }
        else if (side === 'top') { coord = b.y + INSET; lo = b.x; hi = b.x + b.w; }
        else { coord = b.y + b.h - INSET; lo = b.x; hi = b.x + b.w; }
        // break the line wherever other bands cover it
        const cuts = [];
        bands.forEach((O, oi) => {
          if (oi === bi) return;
          const cov = lineCoveredBy(coord, lo, hi, O, horiz);
          if (cov) cuts.push(cov);
        });
        cuts.sort((p, q) => p[0] - q[0]);
        for (const [a, c] of subtractSpans(lo, hi, cuts)) {
          pushSide(out, horiz, coord, a, c, plaza, bi);
        }
      }
    });
    return out;
  }

  // ---- the engine ----
  // bands: [{x, y, w, h, name?, dir?, pad?}, ...] (name may arrive as `band`,
  // the LDtk field name). opts.plaza: {x, y, r} plaza circle or null;
  // opts.dash: whether the ring surface calls for centre dashes.
  // opts.ramps: oriented boxes {x, y, angle, hl, hw} whose strips cut the rim
  // (the §34 turnout mouths — ping-fc8c66); omit them and the output is
  // byte-identical to the pre-ramp-cut engine.
  function compute(bands, opts) {
    opts = opts || {};
    const plaza = opts.plaza || null;
    const wantDash = !!opts.dash;
    const ramps = opts.ramps || [];

    // split the ring out (first band of each ring name wins; duplicates fall
    // through as appendages)
    const ring = {};
    const ringIdx = new Set();
    bands.forEach((b, i) => {
      const n = bandName(b);
      if (n && RING_NAMES.indexOf(n) >= 0 && !ring[n]) {
        ring[n] = b;
        ringIdx.add(i);
      }
    });
    const hasRing = RING_NAMES.every((n) => !!ring[n]);

    const res = {
      outer: [],                                        // ring outer edge line
      rim: [],                                          // ring inner rim (broken)
      mouths: { top: [], bottom: [], left: [], right: [] },
      spandrels: [],                                    // inner corner fills
      cuts: [],                                         // outer corner sand cuts
      sides: [],                                        // appendage side lines
      dashes: [],                                       // ring centre dashes
    };

    // plaza band: the appendage whose rect holds the plaza point (it is
    // painted as a circle, never as side lines)
    let plazaBand = null;
    if (plaza) {
      for (const b of bands) {
        if (ringIdx.has(bands.indexOf(b))) continue;
        if (plaza.x >= b.x && plaza.x <= b.x + b.w &&
            plaza.y >= b.y && plaza.y <= b.y + b.h) { plazaBand = b; break; }
      }
    }

    // appendage side lines (always — even when the ring is incomplete)
    res.sides = sideLines(bands, ringIdx, plazaBand, plaza);

    if (!hasRing) return res;

    const top = ring.top, bottom = ring.bottom;
    const left = ring.left, right = ring.right;
    const ix0 = left.x + left.w, iy0 = top.y + top.h;
    const ix1 = right.x, iy1 = bottom.y;

    // ---- mouths: what breaks the rim sides ----
    // A non-pad appendage whose closed rect contains a rim side line with
    // positive-length overlap breaks it. (The old code's mouth sources were
    // the non-pad driveways + fountain spurs; the plaza band qualifies the
    // same way if it ever reaches a rim.) The ramp strips break the rims too
    // (ping-fc8c66 — the §34 turnout's mouth): their boxes join the same cut
    // list, on every side, so a strip crossing any rim line opens it.
    const mouthSources = bands.filter((b, i) => !ringIdx.has(i) && !b.pad);
    const rimSide = (horiz, coord, lo, hi) => {
      const cuts = [];
      for (const O of mouthSources) {
        const cov = lineCoveredBy(coord, lo, hi, O, horiz);
        if (cov) cuts.push(cov);
      }
      for (const r of ramps) {
        const cov = lineCoveredByBox(coord, lo, hi, r, horiz);
        if (cov) cuts.push(cov);
      }
      cuts.sort((p, q) => p[0] - q[0]);
      return cuts;
    };
    res.mouths.top = rimSide(true, iy0, ix0, ix1);
    res.mouths.bottom = rimSide(true, iy1, ix0, ix1);
    res.mouths.left = rimSide(false, ix0, iy0, iy1);
    res.mouths.right = rimSide(false, ix1, iy0, iy1);

    // ---- inner rim: four filleted sides, top/bottom split by the mouths ----
    const segs = [];
    for (const [lo, hi] of subtractSpans(ix0 + INNER_R, ix1 - INNER_R, res.mouths.top)) {
      segs.push({ kind: 'seg', a: [lo, iy0], b: [hi, iy0] });
    }
    for (const [lo, hi] of subtractSpans(iy0 + INNER_R, iy1 - INNER_R, res.mouths.right)) {
      segs.push({ kind: 'seg', a: [ix1, lo], b: [ix1, hi] });
    }
    for (const [lo, hi] of subtractSpans(ix0 + INNER_R, ix1 - INNER_R, res.mouths.bottom)) {
      segs.push({ kind: 'seg', a: [lo, iy1], b: [hi, iy1] });
    }
    for (const [lo, hi] of subtractSpans(iy0 + INNER_R, iy1 - INNER_R, res.mouths.left)) {
      segs.push({ kind: 'seg', a: [ix0, lo], b: [ix0, hi] });
    }
    segs.push({ kind: 'arc', cx: ix1 - INNER_R, cy: iy0 + INNER_R, r: INNER_R, a0: -HALF, a1: 0 });
    segs.push({ kind: 'arc', cx: ix1 - INNER_R, cy: iy1 - INNER_R, r: INNER_R, a0: 0, a1: HALF });
    segs.push({ kind: 'arc', cx: ix0 + INNER_R, cy: iy1 - INNER_R, r: INNER_R, a0: HALF, a1: PI });
    segs.push({ kind: 'arc', cx: ix0 + INNER_R, cy: iy0 + INNER_R, r: INNER_R, a0: PI, a1: PI * 1.5 });
    res.rim = segs;

    // ---- outer edge line: one rounded rect just inside the rim ----
    const x0 = top.x + INSET, y0 = top.y + INSET;
    const w = top.w - 2 * INSET, h = bottom.y + bottom.h - top.y - 2 * INSET;
    const r = OUTER_R;
    res.outer = [
      { kind: 'seg', a: [x0 + r, y0], b: [x0 + w - r, y0] },
      { kind: 'arc', cx: x0 + w - r, cy: y0 + r, r, a0: -HALF, a1: 0 },
      { kind: 'seg', a: [x0 + w, y0 + r], b: [x0 + w, y0 + h - r] },
      { kind: 'arc', cx: x0 + w - r, cy: y0 + h - r, r, a0: 0, a1: HALF },
      { kind: 'seg', a: [x0 + w - r, y0 + h], b: [x0 + r, y0 + h] },
      { kind: 'arc', cx: x0 + r, cy: y0 + h - r, r, a0: HALF, a1: PI },
      { kind: 'seg', a: [x0, y0 + h - r], b: [x0, y0 + r] },
      { kind: 'arc', cx: x0 + r, cy: y0 + r, r, a0: PI, a1: PI * 1.5 },
    ];

    // ---- corner decorations ----
    // Spandrels fill between the sharp hole corner and the rim fillet; sand
    // cuts take back the outer corner so the road follows the rounded line
    // (arc radius = line path radius + half line width).
    res.spandrels = [
      { cx: ix0, cy: iy0, ax: ix0, ay: iy0 + INNER_R, fx: ix0 + INNER_R, fy: iy0 + INNER_R, a0: PI, a1: PI * 1.5 },
      { cx: ix1, cy: iy0, ax: ix1 - INNER_R, ay: iy0, fx: ix1 - INNER_R, fy: iy0 + INNER_R, a0: -HALF, a1: 0 },
      { cx: ix1, cy: iy1, ax: ix1, ay: iy1 - INNER_R, fx: ix1 - INNER_R, fy: iy1 - INNER_R, a0: 0, a1: HALF },
      { cx: ix0, cy: iy1, ax: ix0 + INNER_R, ay: iy1, fx: ix0 + INNER_R, fy: iy1 - INNER_R, a0: HALF, a1: PI },
    ];
    const R = OUTER_R + INSET;   // 91.5 — the old hardcoded corner-cut radius
    res.cuts = [
      { cx: top.x, cy: top.y, dx: R, dy: 0, ox: R, oy: R, a0: PI * 1.5, a1: PI, ccw: true },
      { cx: top.x + top.w, cy: top.y, dx: -R, dy: 0, ox: -R, oy: R, a0: -HALF, a1: 0, ccw: false },
      { cx: top.x + top.w, cy: bottom.y + bottom.h, dx: 0, dy: -R, ox: -R, oy: -R, a0: 0, a1: HALF, ccw: false },
      { cx: left.x, cy: bottom.y + bottom.h, dx: R, dy: 0, ox: R, oy: -R, a0: HALF, a1: PI, ccw: false },
    ];

    // ---- centre dashes along the loop centreline ----
    // The dash path is a rounded rect inset half a band width from the outer
    // rim, corner arcs concentric with the outer edge line's (radius R -
    // inset). Only surfaces that call for them (opts.dash) get dashes.
    if (wantDash) {
      const inset = left.w / 2;
      const cr = R - inset;
      const rx0 = top.x + inset, ry0 = top.y + inset;
      const rx1 = top.x + top.w - inset, ry1 = bottom.y + bottom.h - inset;
      const path = [];
      const addLine = (ax, ay, bx, by) =>
        path.push({ kind: 'l', ax, ay, bx, by, len: Math.hypot(bx - ax, by - ay) });
      const addArc = (cx, cy, a0, a1) =>
        path.push({ kind: 'a', cx, cy, a0, a1, len: Math.abs(a1 - a0) * cr });
      addLine(rx0 + cr, ry0, rx1 - cr, ry0);
      addArc(rx1 - cr, ry0 + cr, -HALF, 0);
      addLine(rx1, ry0 + cr, rx1, ry1 - cr);
      addArc(rx1 - cr, ry1 - cr, 0, HALF);
      addLine(rx1 - cr, ry1, rx0 + cr, ry1);
      addArc(rx0 + cr, ry1 - cr, HALF, PI);
      addLine(rx0, ry1 - cr, rx0, ry0 + cr);
      addArc(rx0 + cr, ry0 + cr, PI, PI * 1.5);
      const at = (t) => {
        for (const s of path) {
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
      const total = path.reduce((a, s) => a + s.len, 0);
      for (let t = 0; t + DASH_LEN <= total; t += DASH_LEN + DASH_GAP) {
        const p = at(t), q = at(t + DASH_LEN);
        if (!p || !q) break;
        res.dashes.push({ ax: p.x, ay: p.y, bx: q.x, by: q.y });
      }
    }

    return res;
  }

  return {
    compute,
    INSET, OUTER_R, INNER_R, DASH_LEN, DASH_GAP,
  };
})();

// window mirror: in the browser the page global is the top-level const above
// (the classic-script scope js/gate-snap.js and js/main.js share); this also
// serves the Node vm tooling, which grabs window.RoadLines.
if (typeof window !== 'undefined') window.RoadLines = RoadLines;