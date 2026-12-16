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

  return { validate, compile, SLOW_TURN };
})();
