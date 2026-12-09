# tools/dump-course-state.py
# The server half of tools/check-parity.mjs: import the real server.py (with
# its real _course_ldtk() parse of assets/course.ldtk) and print the course
# geometry it ended up using as one JSON object — RACE_GATES, AI_WAYPOINTS,
# world size/wall, ROAD_BANDS, AI_DEFS, FOUNTAIN_X/Y/R — plus which of those
# came from the file and which are the built-in fallbacks (source: false).
# Import-time "[course]" chatter is swallowed so stdout stays pure JSON.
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

print(json.dumps({
    "gates": server.RACE_GATES,
    "waypoints": server.AI_WAYPOINTS,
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
