// js/roadgraph.js
// The AI routing backbone (Phase B of the AI-brain work): the course's road
// network as a directed graph, authored in the course file's roadgraph
// layer. server.py mirrors every derivation here exactly (the BUGS.md parity
// rule) and tools/check-parity.mjs diffs the derived loop + route tables on
// both sides, so the two brains can never disagree about where roads go.
//
// Two entity types carry the graph:
//   RoadNode — a named point authored ON a road centreline: kind 'junction'
//     (loop / routing waypoint) or 'service' (a dead-end errand stop with
//     goal 'refuel' | 'repair'). Because nodes sit on road centrelines,
//     routing waypoints stick to sealed ground by construction.
//   RoadEdge — a directed connection {from, to, through}. through=true edges
//     form the patrol loop that through traffic drives; through=false edges
//     are waypoint-only roads (driveways, service spurs) that the loop never
//     shortcuts through.
//
// Nothing here assumes a ring or a fixed corner count. The patrol loop is
// DERIVED by walking the through subgraph (validated as a single directed
// cycle), errand routing is a directed BFS over every edge (so a car never
// routes against traffic), and corner-slow flags come from the turn angle
// between consecutive legs. A future map with no distinct corners — a city
// grid, a figure-eight, a straight drag strip — works unchanged.
//
// Phase C adds two more derivations from the same layer: merge points (loop
// nodes that non-through spur edges touch, where exiting service cars join
// the loop) and sharp corners (turn angle > SLOW_TURN between meeting legs).
// Both feed the no-pass windows that freeze lane changes near them, so
// merges get a predictable wall of traffic — no authored fields, no map
// assumptions.
//
// Load order: before js/world.js (classic script; top-level const is shared
// across scripts in the page). Determinism: edges are normalised (sorted by
// from/to) before adjacency is built, and the loop walk starts at the
// lexicographically smallest through node, so client and server derive
// identical orders from the same file.

const RoadGraph = (() => {
  const SLOW_TURN = 0.85; // rad of heading change that counts as a sharp corner

  function wrapAngle(a) {
    while (a > Math.PI) a -= Math.PI * 2;
    while (a < -Math.PI) a += Math.PI * 2;
    return a;
  }

  // Validate a parsed graph; returns { ok, error }.
  function validate(g) {
    if (!g || !Array.isArray(g.nodes) || !Array.isArray(g.edges)) {
      return { ok: false, error: 'graph missing nodes/edges' };
    }
    const byName = {};
    for (const n of g.nodes) {
      if (!n || typeof n.name !== 'string' || !n.name) {
        return { ok: false, error: 'node without a name' };
      }
      if (byName[n.name]) return { ok: false, error: `duplicate node name '${n.name}'` };
      if (!Number.isFinite(n.x) || !Number.isFinite(n.y)) {
        return { ok: false, error: `node '${n.name}' has no position` };
      }
      if (n.kind !== 'junction' && n.kind !== 'service') {
        return { ok: false, error: `node '${n.name}' has kind '${n.kind}' (want junction|service)` };
      }
      if (n.kind === 'service' && n.goal !== 'refuel' && n.goal !== 'repair') {
        return { ok: false, error: `service node '${n.name}' has goal '${n.goal}' (want refuel|repair)` };
      }
      byName[n.name] = n;
    }
    // Through subgraph: exactly one outgoing and one incoming through edge
    // per through node, forming a single cycle. A fork or a second loop
    // would need a choice rule this simple model doesn't have — fail loudly
    // (parity gate) instead of routing differently on one side.
    const out = {}, inn = {};
    for (const e of g.edges) {
      if (!e || typeof e.from !== 'string' || typeof e.to !== 'string') {
        return { ok: false, error: 'edge missing from/to' };
      }
      if (!byName[e.from] || !byName[e.to]) {
        return { ok: false, error: `edge '${e.from}'->'${e.to}' references a missing node` };
      }
      if (e.from === e.to) return { ok: false, error: `self-edge at '${e.from}'` };
      if (!e.through) continue;
      if (byName[e.from].kind === 'service' || byName[e.to].kind === 'service') {
        return { ok: false, error: `through edge '${e.from}'->'${e.to}' touches a service node` };
      }
      if (out[e.from]) return { ok: false, error: `node '${e.from}' has two through edges out` };
      if (inn[e.to]) return { ok: false, error: `node '${e.to}' has two through edges in` };
      out[e.from] = e.to;
      inn[e.to] = e.from;
    }
    const through = new Set();
    for (const e of g.edges) {
      if (e.through) { through.add(e.from); through.add(e.to); }
    }
    if (!through.size) {
      return { ok: false, error: 'roadgraph has no through loop (no through edges)' };
    }
    for (const nm of through) {
      if (!out[nm] || !inn[nm]) {
        return { ok: false, error: `through node '${nm}' is not a closed cycle` };
      }
    }
    // Single-cycle check: the walk from the smallest name must cover every
    // through node (two disjoint cycles would each pass in/out above).
    let start = null;
    for (const nm of through) if (start === null || nm < start) start = nm;
    let cur = start;
    let steps = 0;
    do {
      cur = out[cur];
      steps += 1;
    } while (cur !== start && steps <= through.size);
    if (cur !== start) {
      return { ok: false, error: 'through subgraph has more than one cycle' };
    }
    return { ok: true, error: null };
  }

  // Compile a validated graph into the query object the brains use.
  // Returns null when validation fails (callers validate first for the
  // error message; compile re-checks cheaply so it can never be misused).
  function compile(g) {
    if (!validate(g).ok) return null;

    const byName = {};
    for (const n of g.nodes) byName[n.name] = n;

    // ---- the patrol loop: walk the through cycle ----
    const out = {};
    for (const e of g.edges) if (e.through) out[e.from] = e.to;
    const through = new Set();
    for (const e of g.edges) {
      if (e.through) { through.add(e.from); through.add(e.to); }
    }
    let start = null;
    for (const nm of through) if (start === null || nm < start) start = nm;
    const names = [];
    let cur = start;
    do { names.push(cur); cur = out[cur]; } while (cur !== start && names.length <= through.size);
    const loop = names.map((nm) => ({ name: nm, x: byName[nm].x, y: byName[nm].y }));
    const loopIdx = {};
    loop.forEach((n, i) => { loopIdx[n.name] = i; });

    // Cumulative px along the loop from its first node (for aheadIdx).
    const loopS = [0];
    for (let i = 1; i < loop.length; i++) {
      loopS.push(loopS[i - 1] + Math.hypot(loop[i].x - loop[i - 1].x, loop[i].y - loop[i - 1].y));
    }

    // ---- Phase C: merge points + sharp corners (no-pass windows) ----
    // A merge point is a loop node a non-through (spur) edge touches: that
    // is where road traffic that is not on the loop — a service exit, a
    // future side road — joins the patrol loop. A sharp corner is a loop
    // node whose heading changes by more than SLOW_TURN between the legs
    // meeting there. Both are DERIVED from the graph (no authored fields):
    // the lane logic freezes lane changes inside their no-pass windows so a
    // merging car always meets a predictable, lane-stable wall of traffic,
    // and a lane change never swings a car wide of a corner onto the sand.
    // mergeNames is sorted so the parity dump compares a stable order.
    const mergeNames = [];
    for (const e of g.edges) {
      if (e.through) continue;
      if (loopIdx[e.from] !== undefined && !mergeNames.includes(e.from)) mergeNames.push(e.from);
      if (loopIdx[e.to] !== undefined && !mergeNames.includes(e.to)) mergeNames.push(e.to);
    }
    mergeNames.sort();
    const sharp = loop.map((n, i) => {
      const p = loop[(i - 1 + loop.length) % loop.length];
      const q = loop[(i + 1) % loop.length];
      const a1 = Math.atan2(n.y - p.y, n.x - p.x);
      const a2 = Math.atan2(q.y - n.y, q.x - n.x);
      return Math.abs(wrapAngle(a2 - a1)) > SLOW_TURN;
    });

    // ---- adjacency over ALL edges, normalised for determinism ----
    // Sorted so BFS tie-breaks (two equal-length paths) match on both
    // sides regardless of file order.
    const byEnds = (a, b) =>
      a.from !== b.from ? (a.from < b.from ? -1 : 1)
        : a.to !== b.to ? (a.to < b.to ? -1 : 1) : 0;
    const adj = {};
    for (const e of [...g.edges].sort(byEnds)) {
      (adj[e.from] || (adj[e.from] = [])).push(e.to);
    }

    const compiled = {
      g,
      nodes: loop,          // the ordered patrol loop [{name, x, y}]
      loopS,
      adj,
      byName,
      loopIdx,
      merges: mergeNames,   // Phase C: loop nodes where spur roads meet the loop
      sharp,                // Phase C: per-loop-node sharp-corner flags

      // A service stop node for an errand goal, or null when the map has
      // none (a map without a gas pump simply never refuels).
      serviceNode(goal) {
        return g.nodes.find((n) => n.kind === 'service' && n.goal === goal) || null;
      },

      // Nearest loop node (post-service rejoin for the player autopilot,
      // spawn placement).
      nearestIdx(x, y) {
        let best = 0, bestD = Infinity;
        loop.forEach((n, i) => {
          const d = (n.x - x) * (n.x - x) + (n.y - y) * (n.y - y);
          if (d < bestD) { bestD = d; best = i; }
        });
        return best;
      },

      // Phase C no-pass windows: distance (px) from (x, y) to the nearest
      // merge point / sharp corner. Infinity when the map has none, so the
      // lane logic's zone tests simply never fire.
      mergeDist(x, y) {
        let best = Infinity;
        for (const nm of mergeNames) {
          const n = byName[nm];
          const d = Math.hypot(n.x - x, n.y - y);
          if (d < best) best = d;
        }
        return best;
      },

      sharpDist(x, y) {
        let best = Infinity;
        loop.forEach((n, i) => {
          if (!sharp[i]) return;
          const d = Math.hypot(n.x - x, n.y - y);
          if (d < best) best = d;
        });
        return best;
      },

      // The index of the next loop node AHEAD of (x, y) in the traffic
      // direction: route starts and patrol targets must come from here —
      // starting from the NEAREST node when it sits behind the car makes
      // the first leg a U-turn that fights the road adhesion. The
      // projection clamps to the nearest loop segment, so a car anywhere
      // near the loop (corners, driveway mouths, slightly off-road) maps
      // to a sensible along-loop distance.
      aheadIdx(x, y) {
        const n = loop.length;
        let bestS = 0, bestD = Infinity;
        for (let i = 0; i < n; i++) {
          const a = loop[i], b = loop[(i + 1) % n];
          const dx = b.x - a.x, dy = b.y - a.y;
          const len2 = dx * dx + dy * dy;
          let t = len2 ? ((x - a.x) * dx + (y - a.y) * dy) / len2 : 0;
          t = Math.max(0, Math.min(1, t));
          const d = Math.hypot(x - (a.x + dx * t), y - (a.y + dy * t));
          if (d < bestD) {
            bestD = d;
            bestS = loopS[i] + Math.sqrt(len2) * t;
          }
        }
        for (let i = 0; i < n; i++) {
          if (loopS[i] > bestS + 1) return i; // 1 px: on the node -> go to the next
        }
        return 0; // wrapped past the last node: the first node lies ahead
      },

      // The point on the patrol-loop centerline `dist` px AHEAD of (x, y) in
      // the traffic direction — the road-adhesion merge aim (updateTraffic in
      // js/cars.js). Projects onto the nearest loop segment (the same
      // projection aheadIdx uses), then walks `dist` px forward ALONG the
      // loop, wrapping around corners and the loop's end onto the next legs.
      // A per-band lookahead clamped to the band span points BACKWARD for a
      // car knocked off-road past a band end: at the top-right corner at
      // 150% pace a fast car overshot onto the sand 25 px past the top band's
      // end, the clamp aimed it back the way it came while the release
      // condition demanded the canonical (eastbound) heading, and it
      // full-lock orbited the clamp for 20+ s instead of merging. Walking the
      // loop instead always aims forward — into the corner and onto the next
      // band — and the aim is continuous around corners, so it cannot hop
      // between the two bands meeting at a corner. Mirrored by ring_ahead in
      // server.py _graph_compile.
      ringAhead(x, y, dist) {
        const n = loop.length;
        const seg = [];
        let bestI = 0, bestT = 0, bestD = Infinity;
        for (let i = 0; i < n; i++) {
          const a = loop[i], b = loop[(i + 1) % n];
          const dx = b.x - a.x, dy = b.y - a.y;
          const len2 = dx * dx + dy * dy;
          const segLen = Math.sqrt(len2);
          let t = len2 ? ((x - a.x) * dx + (y - a.y) * dy) / len2 : 0;
          t = Math.max(0, Math.min(1, t));
          const d = Math.hypot(x - (a.x + dx * t), y - (a.y + dy * t));
          if (d < bestD) { bestD = d; bestI = i; bestT = t; }
          seg.push([segLen, a, b]);
        }
        let total = 0;
        for (const s of seg) total += s[0];
        if (n < 2 || total <= 0) return { x: loop[0].x, y: loop[0].y };
        const sPos = (loopS[bestI] + seg[bestI][0] * bestT + dist) % total;
        for (let i = 0; i < n; i++) {
          if (sPos < loopS[i] + seg[i][0] || i === n - 1) {
            const [segLen, a, b] = seg[i];
            const t = segLen ? (sPos - loopS[i]) / segLen : 0;
            return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
          }
        }
        return { x: loop[0].x, y: loop[0].y };
      },

      // Directed BFS over all edges; returns the node-name path from->to
      // inclusive, or [from] when unreachable (the goal node is a dead end,
      // so an unreachable goal just means "no route" — callers treat a
      // single-name route as already arrived).
      routeFromName(fromName, goalName) {
        if (fromName === goalName) return [fromName];
        const prev = { [fromName]: null };
        const q = [fromName];
        while (q.length) {
          const nm = q.shift();
          for (const m of adj[nm] || []) {
            if (m in prev) continue;
            prev[m] = nm;
            if (m === goalName) {
              const path = [];
              for (let c = m; c; c = prev[c]) path.unshift(c);
              return path;
            }
            q.push(m);
          }
        }
        return [fromName];
      },

      // The full errand route contract the brains consume: waypoint list
      // ({name, x, y, slow}) plus a per-waypoint "slow here" flag for sharp
      // turns (the next leg turns by more than SLOW_TURN rad, e.g. a
      // driveway mouth or a 90-degree ring corner), starting from the loop
      // node ahead of (x, y) in the traffic direction — never a node behind
      // the car, which would route against traffic.
      route(x, y, goalName) {
        const names = compiled.routeFromName(loop[compiled.aheadIdx(x, y)].name, goalName);
        const route = names.map((nm) => {
          const n = byName[nm];
          return { name: nm, x: n.x, y: n.y, slow: false };
        });
        for (let i = 1; i < route.length - 1; i++) {
          const a1 = Math.atan2(route[i].y - route[i - 1].y, route[i].x - route[i - 1].x);
          const a2 = Math.atan2(route[i + 1].y - route[i].y, route[i + 1].x - route[i].x);
          if (Math.abs(wrapAngle(a2 - a1)) > SLOW_TURN) route[i].slow = true;
        }
        // the final waypoint is always a service stop point — creep in,
        // never arrive at speed (an overshoot could end up behind a
        // building); the waypoint right before it is the driveway mouth:
        // mark it slow so the lookahead blend doesn't pull the car toward
        // the service node while it is still on the wide ring road (which
        // cuts the corner onto the sand) and so the car lines up on the
        // mouth before committing to the turn.
        if (route.length > 1) route[route.length - 1].slow = true;
        if (route.length >= 2) route[route.length - 2].slow = true;
        // standing on the start node: don't steer back to it
        let wp = 0;
        if (route.length && Math.hypot(x - route[0].x, y - route[0].y) < 130) wp = 1;
        return { route, wp, goal: goalName, wpTime: 0 };
      },

      // Post-service exit: from a service stop node, crawl out to the loop
      // node the errand edge left from (the driveway mouth), then continue
      // the loop from there — never the nearest loop node, which from the
      // mouth can face against traffic. Returns { mouth, rejoin, rejoinIdx,
      // route } or null when the graph gives no mouth for the service node.
      exitRoute(serviceName) {
        const into = g.edges.filter((e) => e.to === serviceName).sort(byEnds);
        if (!into.length) return null;
        const mouthIdx = loopIdx[into[0].from];
        if (mouthIdx === undefined) return null; // mouth not on the loop: bad graph
        const rejoinIdx = (mouthIdx + 1) % loop.length;
        return {
          mouth: loop[mouthIdx],
          rejoin: loop[rejoinIdx],
          rejoinIdx,
          route: [
            { name: loop[mouthIdx].name, x: loop[mouthIdx].x, y: loop[mouthIdx].y, slow: false },
            { name: loop[rejoinIdx].name, x: loop[rejoinIdx].x, y: loop[rejoinIdx].y, slow: false },
          ],
        };
      },
    };
    return compiled;
  }

  // ---- §61: the derived centerline route (server.py _derive_route / _Route)
  // The road as an ordered polyline the patrol brain drives: the four ring
  // bands chained into the cycle starting at the top band, sampled every
  // TRAF_ROUTE_S px, with per-sample curvature, ramp-commit flags and band
  // half-widths. Derived at course load (js/world.js), NEVER stored: server.py
  // derives the same route from the same file and tools/check-parity.mjs
  // diffs the samples + query probes, so the two brains drive the same line.
  // Fails loudly (throws) on an unchainable ring or an unlandable ramp pad —
  // a course without a valid route cannot boot (no fallback, PLAN.md §61).

  // §61 route derivation (server.py AI_ROUTE_*): sample spacing + the commit
  // corridor pad past the band half-width. A sample within (half + pad) of a
  // ramp strip box is a commit segment — curvCap reads it as kappa 0, so the
  // AI never brakes for a jump (§6.4 always-commit).
  const TRAF_ROUTE_S = 120;
  const TRAF_ROUTE_COMMIT_PAD = 40;

  // §61 curvature speed profile (server.py AI_CURV_*): the patrol cap is
  // min(cruise, MARGIN*OMEGA/κ) over the sharpest point inside the brake
  // window — brake where the road bends, proportional to the bend, per car.
  const TRAF_CURV_MARGIN = 0.9;    // turn-rate margin: cap = margin * omega / kappa
  const TRAF_CURV_OMEGA = 1.9;     // rad/s: the patrol turn rate
  const TRAF_CURV_BRAKE_T = 1.1;   // s of travel: brake window scales with speed

  // §6.4 launch physics, ported verbatim from the client for the compile-time
  // landing validation (server.py AI_RAMP_*): js/world.js RAMPS_KICK_MULT /
  // RAMPS_KICK_MIN / RAMPS_FLY_DUR and js/cars.js FLIGHT_DRAG. Mirrored here
  // (not read from world.js — this script loads first, and deriveRoute runs
  // at world.js load time, before world.js's own consts exist).
  const TRAF_RAMP_KICK_MULT = 1.3;  // world.js RAMPS_KICK_MULT (mirror)
  const TRAF_RAMP_KICK_MIN = 340;   // world.js RAMPS_KICK_MIN (mirror)
  const TRAF_RAMP_FLY_DUR = 1.5;    // world.js RAMPS_FLY_DUR (mirror)
  const TRAF_RAMP_DRAG = 0.18;      // cars.js FLIGHT_DRAG (mirror)

  // Traffic pace knob (server.py AI_SPEED_REF / AI_SPEED_DEFAULT): the
  // landing validation tests every roster cruise at 100% and at the
  // default-pace scale; the knob's live extremes are a user choice, not a
  // course defect, so the full 10-200% range is deliberately out of scope.
  const TRAF_SPEED_REF = 350;       // server.py AI_SPEED_REF (mirror)
  const TRAF_SPEED_DEFAULT = 80;    // server.py AI_SPEED_DEFAULT (mirror)

  // Intersection of the INFINITE lines through p0-p1 and q0-q1, as the
  // (t, u) parameters on each segment (p0 + t*(p1-p0) = q0 + u*(q1-q0)), or
  // null when parallel — mirror of server.py _line_intersection. Bands
  // overshoot the corner vertices by half the band width, so the caller
  // accepts t/u a little outside [0, 1] (the 80 px overshoot tolerance).
  function lineIntersection(p0, p1, q0, q1) {
    const rx = p1[0] - p0[0], ry = p1[1] - p0[1];
    const sx = q1[0] - q0[0], sy = q1[1] - q0[1];
    const denom = rx * sy - ry * sx;
    if (Math.abs(denom) < 1e-9) return null;
    const t = ((q0[0] - p0[0]) * sy - (q0[1] - p0[1]) * sx) / denom;
    const u = ((q0[0] - p0[0]) * ry - (q0[1] - p0[1]) * rx) / denom;
    return [t, u];
  }

  // Distance from (px, py) to the oriented box {..., angle, hl, hw} — 0 when
  // inside — mirror of server.py _point_box_dist (slab method, same geometry
  // as the ramp trigger in js/cars.js).
  function pointBoxDist(px, py, box) {
    const ca = Math.cos(box.angle || 0), sa = Math.sin(box.angle || 0);
    const dx = px - box.x, dy = py - box.y;
    const u = dx * ca + dy * sa;          // along the strip's long axis
    const v = -dx * sa + dy * ca;         // across it
    const du = Math.max(Math.abs(u) - box.hl, 0);
    const dv = Math.max(Math.abs(v) - box.hw, 0);
    return Math.hypot(du, dv);
  }

  // The oriented strip box of one ramp pad — mirror of js/world.js
  // rampStripBoxes (same constants) and server.py _ramp_strip_boxes.
  function rampStripBox(r) {
    const DX = (6 + 190) / 2 - 130;   // -32: entity -> strip centre along the axis
    const HL = (190 - 6) / 2;         // 92
    const HW = (106 - 6) / 2;         // 50
    const a = r.angle || 0;
    return {
      x: r.x + DX * Math.cos(a),
      y: r.y + DX * Math.sin(a),
      angle: a,
      hl: HL,
      hw: HW,
    };
  }

  // The route object (server.py _Route): samples + the segment table + the
  // query methods project / ahead / segDir / curvCap. Python's % wraps
  // negative operands into [0, m); JS's does not — every modulo below of a
  // possibly-negative operand is pre-normalised so the two sides compute the
  // identical value.
  function makeRoute(samples, total) {
    // segment table: [arc start, length, unit dir, anchor x/y]. Tiles
    // [0, total) exactly; the last segment wraps onto the first.
    const segs = [];
    const n = samples.length;
    for (let i = 0; i < n; i++) {
      const a = samples[i], b = samples[(i + 1) % n];
      const dx = b.x - a.x, dy = b.y - a.y;
      const seglen = Math.hypot(dx, dy);
      if (seglen < 1e-9) throw new Error('route: degenerate segment (duplicate samples)');
      segs.push([a.s, seglen, dx / seglen, dy / seglen, a.x, a.y]);
    }
    // Route heading at arc length s (forward = (sin h, -cos h), the game's
    // convention), mod-wrapped.
    function headingAt(s) {
      const target = ((s % total) + total) % total;
      for (const seg of segs) {
        const rel = ((target - seg[0]) % total + total) % total;
        if (rel < seg[1]) return Math.atan2(seg[2], -seg[3]);
      }
      return Math.atan2(1, 0); // unreachable: segments tile the loop
    }
    // per-sample curvature: |heading change| over a 200 px central-difference
    // window centered on the sample. A 90-degree corner lands inside the
    // window of the corner sample AND of the sample 80 px before it.
    for (const sm of samples) {
      const h0 = headingAt(sm.s - 100);
      const h1 = headingAt(sm.s + 100);
      sm.kappa = Math.abs(wrapAngle(h1 - h0)) / 200;
    }
    return {
      samples,
      total,
      // Nearest point on the route: {idx, s, lat, dist, half}. lat is the
      // signed offset to the RIGHT of travel (right = (-dir_y, dir_x) — for
      // a clockwise ring that is ring-inside on every band), the same
      // convention as the old ringFrame lane offsets.
      project(x, y) {
        let best = null;
        for (let i = 0; i < n; i++) {
          const a = samples[i], b = samples[(i + 1) % n];
          const dx = b.x - a.x, dy = b.y - a.y;
          const seglen = Math.hypot(dx, dy);
          let t = ((x - a.x) * dx + (y - a.y) * dy) / (seglen * seglen);
          t = Math.max(0, Math.min(1, t));
          const fx = a.x + dx * t, fy = a.y + dy * t;
          const d = Math.hypot(x - fx, y - fy);
          if (best === null || d < best.dist) {
            const ux = dx / seglen, uy = dy / seglen;
            best = {
              idx: i,
              s: (a.s + seglen * t) % total,
              lat: (x - fx) * -uy + (y - fy) * ux,
              dist: d,
              half: a.half,
            };
          }
        }
        return best;
      },
      // The route point dist px ahead of arc length s (walking the samples,
      // wrapping) — the pure-pursuit steer point.
      ahead(s, dist) {
        const target = (s + dist) % total;
        for (const seg of segs) {
          const rel = ((target - seg[0]) % total + total) % total;
          if (rel < seg[1]) return { x: seg[4] + seg[2] * rel, y: seg[5] + seg[3] * rel };
        }
        return { x: samples[0].x, y: samples[0].y };
      },
      // Unit direction of segment idx (the one starting at samples[idx]).
      segDir(idx) {
        const a = samples[idx], b = samples[(idx + 1) % n];
        const seglen = Math.hypot(b.x - a.x, b.y - a.y);
        if (seglen < 1e-9) return [1, 0];
        return [(b.x - a.x) / seglen, (b.y - a.y) / seglen];
      },
      // §61 curvature speed cap: the sharpest kappa inside the brake window
      // [s, s + speed*TRAF_CURV_BRAKE_T] sets vmax = MARGIN*OMEGA/kappa,
      // eased linearly from cruise at the zone edge down to vmax at the
      // corner. Committed samples read as kappa 0 — the AI never brakes for
      // a ramp. Returns a multiplier on cruise in (0, 1]; 1.0 when nothing
      // bends inside the window or the corner already fits the turning
      // budget (vmax >= cruise).
      curvCap(proj, speed, cruise) {
        const win = speed * TRAF_CURV_BRAKE_T;
        let bestK = 0, bestD = 0;
        for (const sm of samples) {
          const d = ((sm.s - proj.s) % total + total) % total;
          if (d > win) continue;
          const k = sm.commit ? 0 : sm.kappa;
          if (k > bestK) { bestK = k; bestD = d; }
        }
        if (bestK <= 0) return 1;
        const vmax = TRAF_CURV_MARGIN * TRAF_CURV_OMEGA / bestK;
        if (vmax >= cruise) return 1;
        const t = Math.max(0, Math.min(1, bestD / win));
        return (vmax + (cruise - vmax) * t) / cruise;
      },
    };
  }

  // Derive the dense centerline route from the four ring bands (§61).
  // bands4: [{x, y, w, h}, ...] in (top, bottom, left, right) order — the
  // server's bands[:4] tuples unpacked to the same fields. Each band's
  // centerline runs in its canonical traffic direction (the ringFrame rule:
  // top->east, bottom->west, left->north, right->south). The four lines are
  // chained into the cycle starting at the top band: at each step the
  // remaining band whose infinite-line intersection lies FURTHEST along the
  // current band wins, accepting t_cur in [-0.001, 1 + 80/len_a] and t_next
  // in [-80/len_b, 1.001] — the 80 px overshoot tolerance, because the bands
  // overshoot the corner vertices by half the band width. Each band's
  // stretch then runs previous-corner -> next-corner, sampled every
  // TRAF_ROUTE_S px FROM ITS START CORNER (the corner is the first sample of
  // the stretch it opens; across a corner the spacing is the leftover).
  function deriveRoute(bands4, worldW, worldH, ramps, cruises) {
    // ---- directed centerlines: the ringFrame traffic rule, per band ----
    const lines = [];
    for (const b of bands4) {
      if (b.w >= b.h) {
        const y = b.y + b.h / 2;
        lines.push(b.y < worldH / 2
          ? [[b.x, y], [b.x + b.w, y]]        // top band: east
          : [[b.x + b.w, y], [b.x, y]]);      // bottom band: west
      } else {
        const x = b.x + b.w / 2;
        lines.push(b.x < worldW / 2
          ? [[x, b.y + b.h], [x, b.y]]        // left band: north
          : [[x, b.y], [x, b.y + b.h]]);      // right band: south
      }
    }

    // ---- chain the four lines into the cycle, starting at the top band ----
    let start = null;
    for (let i = 0; i < bands4.length; i++) {
      const b = bands4[i];
      if (b.w >= b.h && (start === null || b.y < bands4[start].y)) start = i;
    }
    if (start === null) throw new Error('route: ring has no horizontal band to start from');
    const order = [start];
    const used = new Set([start]);
    const over = 80;
    while (order.length < 4) {
      const a0 = lines[order[order.length - 1]][0];
      const a1 = lines[order[order.length - 1]][1];
      const la = Math.hypot(a1[0] - a0[0], a1[1] - a0[1]);
      let best = null;
      for (let j = 0; j < 4; j++) {
        if (used.has(j)) continue;
        const b0 = lines[j][0], b1 = lines[j][1];
        const lb = Math.hypot(b1[0] - b0[0], b1[1] - b0[1]);
        const hit = lineIntersection(a0, a1, b0, b1);
        if (hit === null) continue;
        const tCur = hit[0], tNext = hit[1];
        if (-1e-3 <= tCur && tCur <= 1 + over / la
            && -over / lb <= tNext && tNext <= 1 + 1e-3) {
          if (best === null || tCur > best[0]) best = [tCur, j];
        }
      }
      if (best === null) {
        throw new Error(
          `route: ring cannot be chained past band ${order[order.length - 1]} ` +
          `(no remaining band meets it ahead)`);
      }
      order.push(best[1]);
      used.add(best[1]);
    }

    // ---- corners: band order[k]'s stretch runs corner[k-1] -> corner[k],
    // corner[k] = intersection of order[k]'s line with order[k+1]'s line ----
    const corners = [];
    for (let k = 0; k < 4; k++) {
      const a0 = lines[order[k]][0], a1 = lines[order[k]][1];
      const b0 = lines[order[(k + 1) % 4]][0], b1 = lines[order[(k + 1) % 4]][1];
      const hit = lineIntersection(a0, a1, b0, b1);
      if (hit === null) throw new Error('route: parallel bands cannot form a ring');
      const t = hit[0];
      corners.push([a0[0] + (a1[0] - a0[0]) * t, a0[1] + (a1[1] - a0[1]) * t]);
    }

    // ---- sample every stretch from its start corner ----
    const samples = [];
    let sAcc = 0;
    for (let k = 0; k < 4; k++) {
      const bi = order[k];
      const b = bands4[bi];
      const half = (b.w >= b.h ? b.h : b.w) / 2;  // lateral half-width
      const prev = corners[(k + 3) % 4];          // corner[k-1]
      const x0 = prev[0], y0 = prev[1];
      const x1 = corners[k][0], y1 = corners[k][1];
      const stretch = Math.hypot(x1 - x0, y1 - y0);
      if (stretch < 1e-9) throw new Error(`route: degenerate stretch on band ${bi}`);
      const count = Math.floor(stretch / TRAF_ROUTE_S) + 1;
      for (let j = 0; j < count; j++) {
        const t = j * TRAF_ROUTE_S / stretch;
        samples.push({
          x: x0 + (x1 - x0) * t,
          y: y0 + (y1 - y0) * t,
          s: sAcc + j * TRAF_ROUTE_S,
          half,
          band: bi,
          commit: false,
        });
      }
      sAcc += stretch;
    }
    const route = makeRoute(samples, sAcc);

    // ---- commit segments: ramp approach corridors (§6.4 always-commit). A
    // sample within (band half-width + TRAF_ROUTE_COMMIT_PAD) of a ramp strip
    // box is a commit segment — curvCap reads it as kappa 0, so the AI never
    // brakes into a jump. Over-committing is the safe direction. ----
    const boxes = (ramps || []).map(rampStripBox);
    if (boxes.length) {
      for (const sm of samples) {
        const pad = sm.half + TRAF_ROUTE_COMMIT_PAD;
        sm.commit = boxes.some((box) => pointBoxDist(sm.x, sm.y, box) <= pad);
      }
    }

    // ---- compile-time landing validation (§6.4): every ramp pad must launch
    // a car far enough to land on a DIFFERENT ring band's road. Ports the
    // client launch physics (js/cars.js flight: momentum kick along the
    // heading, at least RAMPS_KICK_MIN; FLIGHT_DRAG glide): closed form
    // D = v0 * (1 - e^(-drag*T)) / drag, which matches the client's
    // per-frame drag-then-move loop to well under a pixel over the flight.
    // Speeds: every roster cruise at 100% and at the default-pace scale. ----
    const kickSpan = (1 - Math.exp(-TRAF_RAMP_DRAG * TRAF_RAMP_FLY_DUR)) / TRAF_RAMP_DRAG;
    const maxBase = cruises && cruises.length ? Math.max(...cruises) : 0;
    const pace = maxBase > 0 ? (TRAF_SPEED_DEFAULT / 100 * TRAF_SPEED_REF) / maxBase : 1;
    for (const r of ramps) {
      // fly from the pad along the route direction at the pad: the nearest
      // sample's segment direction (a car on the route arrives pointing that
      // way — the client kicks along the heading, never re-aims)
      let near = 0, nearD = Infinity;
      for (let i = 0; i < samples.length; i++) {
        const d = (samples[i].x - r.x) ** 2 + (samples[i].y - r.y) ** 2;
        if (d < nearD) { nearD = d; near = i; }
      }
      const a = samples[near];
      const b = samples[(near + 1) % samples.length];
      const seglen = Math.hypot(b.x - a.x, b.y - a.y);
      const ux = seglen ? (b.x - a.x) / seglen : 1;
      const uy = seglen ? (b.y - a.y) / seglen : 0;
      for (const c of cruises) {
        for (const scale of [1, pace]) {
          const v0 = Math.max(c * scale * TRAF_RAMP_KICK_MULT, TRAF_RAMP_KICK_MIN);
          const dist = v0 * kickSpan;
          const lx = r.x + ux * dist;
          const ly = r.y + uy * dist;
          let landed = false;
          for (let k = 0; k < bands4.length && !landed; k++) {
            const bb = bands4[k];
            if (k !== a.band && bb.x <= lx && lx <= bb.x + bb.w
                && bb.y <= ly && ly <= bb.y + bb.h) landed = true;
          }
          if (!landed) {
            throw new Error(
              `route: ramp at (${r.x.toFixed(0)}, ${r.y.toFixed(0)}) lands off-road at ` +
              `(${lx.toFixed(0)}, ${ly.toFixed(0)}) — unlandable pad`);
          }
        }
      }
    }

    return route;
  }

  return { validate, compile, deriveRoute, SLOW_TURN };
})();
