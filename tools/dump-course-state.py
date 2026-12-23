# tools/dump-course-state.py
# The server half of tools/check-parity.mjs: import the real server.py (with
# its real Course parse of the course file) and print the course geometry it
# ended up using as one JSON object — gates, their snapped lines, the
# mouth-broken rim elements (ping-fc8c66), the derived road-graph loop +
# route tables, world size/wall, road bands, AI defs, ramps (with angles) +
# their hidden-geometry clips, buildings, services interact points, parked
# cars, the fountain basin and the derived gantry posts — plus which of those
# came from the file and which are the built-in fallbacks (source: false).
# Import-time "[course]" chatter is swallowed so stdout stays pure JSON.
#
# Usage:  python tools/dump-course-state.py [--course <id>]
import argparse
import contextlib
import io
import json
import math
import sys
from pathlib import Path

_TOOLS = Path(__file__).resolve().parent
sys.path.insert(0, str(_TOOLS))         # tools/ — for `import sim`
sys.path.insert(0, str(_TOOLS.parent))  # repo root — for `import server`

with contextlib.redirect_stdout(io.StringIO()):
    import server  # noqa: E402
    # the parity reference simulator: its ramp_clips derives the hidden-pad
    # clips over the server's OWN parsed geometry below (ping-77c705)
    import sim  # noqa: E402

parser = argparse.ArgumentParser(
    description="Dump one course's effective server-side geometry as JSON "
                "(the server half of tools/check-parity.mjs).")
parser.add_argument("--course", default="dust-valley",
                    help="course id from assets/courses/courses.json")
args = parser.parse_args()

if args.course not in server.COURSE_BY_ID:
    known = ", ".join(sorted(server.COURSE_BY_ID))
    sys.exit(f"unknown course {args.course!r} (registered: {known})")

course = server.COURSE_BY_ID[args.course]

# Road-graph derivations (Phase B parity surface): the ordered patrol loop,
# the directed BFS route table (every loop node -> every service node) and
# the post-service exit routes. Phase C adds the merge points and sharp-corner
# flags the no-pass windows derive from. Both sides must derive these
# identically.
_graph = course.graph
_services = [n for n in _graph["g"]["nodes"] if n.get("kind") == "service"]
routes = {
    n["name"]: {
        s["name"]: _graph["routeFromName"](n["name"], s["name"])
        for s in _services
    }
    for n in _graph["nodes"]
}
exits = {}
for s in _services:
    ex = _graph["exitRoute"](s["name"])
    exits[s["name"]] = None if ex is None else {
        "mouth": ex["mouth"]["name"],
        "rejoin": ex["rejoin"]["name"],
        "rejoinIdx": ex["rejoinIdx"],
    }

# Adhesion merge aim (ringAhead): the point the off-road recovery steers
# toward, `dist` px forward along the loop. Sampled at every loop node and at
# every leg midpoint pushed `off` px toward the ring's OUTSIDE (right of
# travel is the ring's inside on a clockwise loop, so outside =
# (dir_y, -dir_x)) — the off-road projection cases adhesion actually runs.
# Both sides must derive identical points or the two adhesion blocks merge
# cars onto different centerlines.
_dist, _off = 140.0, 80.0
_ring_samples = [list(_graph["ringAhead"](n["x"], n["y"], _dist))
                 for n in _graph["nodes"]]
for _i in range(len(_graph["nodes"])):
    _a = _graph["nodes"][_i]
    _b = _graph["nodes"][(_i + 1) % len(_graph["nodes"])]
    _dx, _dy = _b["x"] - _a["x"], _b["y"] - _a["y"]
    _ln = math.hypot(_dx, _dy) or 1.0
    _ring_samples.append(
        list(_graph["ringAhead"]((_a["x"] + _b["x"]) / 2 + _dy / _ln * _off,
                                 (_a["y"] + _b["y"]) / 2 - _dx / _ln * _off,
                                 _dist)))

print(json.dumps({
    "course": course.id,
    "gates": course.gates,
    # the snapped race geometry: each line's endpoints (on the white guide
    # paths) + the forward normal _tick_race's crossing test credits with
    # (mirror of js/gate-snap.js — check-parity diffs the client's GATE_LINES)
    "gate_lines": course.gate_lines,
    # rim elements (ping-fc8c66): the mouth-broken inner rim itself — the
    # white-line geometry the gate snap's endpoint 2 reads. The §34 turnout
    # mouth sits between gates far enough that no gate line touches the cut,
    # so gate_lines alone can never catch a client/server rim divergence;
    # check-parity diffs these elements IN ORDER against the client's
    # RoadLines.compute rim (the server's _snap_closest tie-breaks are
    # first-wins over scan order).
    "rim_elements": [
        list(e) for e in server._snap_rim_elements(
            course.band_full, server._ramp_strip_boxes(course.ramps))
    ],
    "waypoints": course.waypoints,
    "graph_source": course.graph_source,
    "loop": [[n["name"], n["x"], n["y"]] for n in _graph["nodes"]],
    "services": [[s["name"], s.get("goal"), s["x"], s["y"]] for s in _services],
    "routes": routes,
    "exits": exits,
    # Phase C parity surface: merge points (loop nodes touched by non-through
    # edges — spur roads meet the patrol loop here) and the per-loop-node
    # sharp-corner flags. Both sides must derive these identically: the two
    # lane brains freeze lane changes inside their no-pass windows, so
    # divergence means one side changes lanes where the other doesn't (or
    # yields at a merge the other never made).
    "merges": _graph["merges"],
    "sharp": _graph["sharp"],
    # Adhesion merge aim samples: [x, y] pairs, ringAhead at each loop node
    # then each leg midpoint pushed 80 px ring-outside (off-road).
    "ring_ahead": _ring_samples,
    "world_w": course.w,
    "world_h": course.h,
    "wall": course.wall,
    "bands": course.bands,
    # size/dir tail of each band in bands order (road-paving plan §4): the
    # file's explicit value or the derived preset, mirroring js/world.js
    # toBand() — check-parity diffs them against the client's band objects
    "band_meta": [[b[6], b[7]] for b in course.band_full],
    "ai_defs": course.ai_defs,
    # (x, y, angle) triples: the §50 physics port launches/lands off them
    "ramps": course.ramps,
    # hidden-geometry clips (ping-77c705): sim.py's ramp_clips run over the
    # server's OWN parsed bands/ramps — the same schema _build_sim_scene
    # feeds sim.build_scene (band_full[:6]) — check-parity diffs them against
    # the client's world() RAMPS_CLIPS
    "ramp_clips": sim.ramp_clips(
        [[float(r[0]), float(r[1]), float(r[2])] for r in course.ramps],
        [[float(b[0]), float(b[1]), float(b[2]), float(b[3]),
          b[4] if len(b) > 4 else None, b[5] if len(b) > 5 else 0.0]
         for b in course.band_full[:6]],
    ),
    # §61 the derived centerline route — the line both patrol brains drive.
    # Samples (x, y, s, kappa, commit, half, band) plus query probes at fixed
    # inputs (project / ahead / curv_cap, deterministic and identical both
    # sides): check-parity diffs them against the client's RoadGraph.deriveRoute
    # mirror, so the two AI must steer identically or the gate fails.
    "route": {
        "total": course.route.total,
        "samples": [
            [sm["x"], sm["y"], sm["s"], sm["kappa"], sm["commit"],
             sm["half"], sm["band"]]
            for sm in course.route.samples
        ],
        "project": [
            [course.route.project(sm["x"] + 37.0, sm["y"] - 21.0),
             course.route.project(sm["x"] - 19.0, sm["y"] + 53.0)]
            for sm in course.route.samples
        ],
        "ahead": [
            list(course.route.ahead(sm["s"], 150.0))
            for sm in course.route.samples
        ],
        "curv_cap": [
            [course.route.curv_cap(
                course.route.project(sm["x"] + 37.0, sm["y"] - 21.0),
                80.0, 115.0),
             course.route.curv_cap(
                 course.route.project(sm["x"] - 19.0, sm["y"] + 53.0),
                 175.0, 175.0)]
            for sm in course.route.samples
        ],
    },
    "fountain": list(course.fountain),
    # §50 server-side geometry for the player physics. Buildings and parked
    # cars are sorted by (x, y) so check-parity compares them as multisets —
    # both sides parse in file order and sort stably, so same-(x, y) ties keep
    # file order on both sides and a reorder can't mask a missing/duplicated
    # box. The interact points are the services layer keyed by kind (gas /
    # mechanic / burger / fountain); basin is the misc layer's Fountain bowl
    # (the collision target, NOT the fountain plaza gate above); posts are
    # the derived gantry posts in line order.
    "buildings": sorted(
        [
            [b["x"], b["y"], b["w"], b["h"], b["label"], b["key"],
             b["refuel"], b["repair"], b["food"]]
            for b in course.buildings
        ],
        key=lambda b: (b[0], b[1]),
    ),
    "interact": {
        kind: [s["x"], s["y"], s["r"], s["label"]]
        for kind, s in course.interact.items()
    },
    "parked": sorted(
        [
            [p["x"], p["y"], p["rotation"], p["key"]]
            for p in course.parked
        ],
        key=lambda p: (p[0], p[1]),
    ),
    "basin": list(course.basin),
    "posts": [list(p) for p in course.gate_posts],
    # false = that piece is the built-in fallback, not the parsed file
    "source": course.source,
}))
