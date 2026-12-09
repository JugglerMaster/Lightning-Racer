# tools/dump-course-state.py
# The server half of tools/check-parity.mjs: import the real server.py (with
# its real _course_ldtk() parse of assets/course.ldtk) and print the course
# geometry it ended up using as one JSON object — RACE_GATES, the derived
# road-graph loop + route tables, world size/wall, ROAD_BANDS, AI_DEFS,
# FOUNTAIN_X/Y/R — plus which of those came from the file and which are the
# built-in fallbacks (source: false). Import-time "[course]" chatter is
# swallowed so stdout stays pure JSON.
#
# Usage:  python tools/dump-course-state.py
import contextlib
import io
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

with contextlib.redirect_stdout(io.StringIO()):
    import server  # noqa: E402

# Road-graph derivations (Phase B parity surface): the ordered patrol loop,
# the directed BFS route table (every loop node -> every service node) and
# the post-service exit routes. Phase C adds the merge points and sharp-corner
# flags the no-pass windows derive from. Both sides must derive these
# identically.
_graph = server.AI_GRAPH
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

print(json.dumps({
    "gates": server.RACE_GATES,
    "waypoints": server.AI_WAYPOINTS,
    "graph_source": server.AI_GRAPH_SOURCE,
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
    "world_w": server.WORLD_W,
    "world_h": server.WORLD_H,
    "wall": server.WALL,
    "bands": server.ROAD_BANDS,
    "ai_defs": server.AI_DEFS,
    "fountain": [server.FOUNTAIN_X, server.FOUNTAIN_Y, server.FOUNTAIN_R],
    # false = that piece is the built-in fallback, not the parsed file
    "source": {
        "course": server._course is not None,
        "bands": server._ldtk_bands is not None,
        "spawns": server._ldtk_spawns is not None,
        "fountain": server._ldtk_fountain is not None,
    },
}))