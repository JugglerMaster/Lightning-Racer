"""Dust Valley multiplayer server.

Serves the static game and a WebSocket endpoint at /ws on the same port.

§50: the server is the SOLE simulation authority for player cars. tools/sim.py
(the Python port of the client's player physics) is imported in-process and
driven at TICK_HZ; clients send inputs (~60 Hz) and render interpolated
snapshots — no local prediction, no client-sim state reports. The server
still owns AI traffic and every collision (walls, buildings, gate posts,
fountain basin, cars, AI). Assist behaviors (kid autopilot, staging convoy,
assistant driver) stay client-side as input generators: their seats' pedals
arrive folded into the same input messages.

Run:
    python server.py
"""

from __future__ import annotations

import argparse
import asyncio
import hashlib
import hmac
import importlib.util
import json
import math
import os
import random
import re
import secrets
import socket
import sys
import time
import traceback
from contextlib import suppress
from pathlib import Path

from aiohttp import WSMsgType, web

import race_debug

BASE = Path(__file__).resolve().parent


def _compute_build_id() -> str:
    """Stamp for the stale-build handshake (§26 addendum): a short hash of the
    code this server serves. A tab that opened before a redeploy keeps running
    its old JS forever — Cache-Control: no-cache only helps the NEXT page load,
    never an open one. The client polls /api/build and self-reloads when this
    drifts. Content+mtime over the served code (js/, index.html, server.py):
    catches every edit, needs no git, stable for a given checkout."""
    h = hashlib.sha1()
    paths = sorted((BASE / "js").glob("*.js")) + [BASE / "index.html", BASE / "server.py"]
    for p in paths:
        try:
            st = p.stat()
            h.update(f"{p.name}:{st.st_mtime_ns}:{st.st_size}\n".encode())
        except OSError:
            pass
    return h.hexdigest()[:10]


def current_build_id() -> str:
    """The build id served at /api/build and stamped into pages, computed PER
    REQUEST rather than frozen at startup.

    Freezing it meant a plain restart after ANY edit minted a new id out of
    thin air: every open tab — even ones that had loaded the post-edit code —
    got the buildcheck reload wave 10-20 s in ("restarting the server always
    makes users refresh", reported from live play). Per request, the id tracks
    the code actually on disk: a restart with no new edits is id-stable (no
    wave), and an edit reaches open tabs within one 30 s poll without any
    restart at all. Two passes must agree so a file caught mid-write can't
    fake a drift and reload a healthy tab."""
    prev = None
    for _ in range(3):
        cur = _compute_build_id()
        if cur == prev:
            return cur
        prev = cur
    return prev

# Built-in defaults: every course overrides these from its file (geometry) or
# its manifest entry (max players) — see the Course class below. They are the
# fallback a missing/corrupt course file boots on, exactly like the pre-registry
# single-course server did.
WORLD_W = 3200
WORLD_H = 2400
WALL = 150
MAX_PLAYERS = 10
TICK_HZ = 60          # §50: the sim runs at the client's physics rate
TICK_DT = 1.0 / TICK_HZ

# Wall / teleport clamp radius (kept circular — a conservative bound for
# the course walls, not a car-to-car hitbox).
PLAYER_RADIUS = 14
# Car roster manifest: generated from js/cars.js (ROSTER + CAR_HALF) by
# tools/dump-car-roster.mjs — the server can't import the client's JS, so
# the validated car lists below derive from this checked-in manifest (the
# assets/courses/courses.json pattern) instead of hand-copied constants
# that drift. `npm run check:roster` fails the suite on a stale manifest.
# Regenerate by hand after editing ROSTER: node tools/dump-car-roster.mjs
_CARS_PATH = BASE / "assets" / "cars" / "roster.json"
try:
    _ROSTER_MANIFEST = json.loads(_CARS_PATH.read_text("utf-8"))["cars"]
except (OSError, ValueError, KeyError, TypeError) as _exc:
    raise SystemExit(
        f"car roster manifest unreadable ({_CARS_PATH}): {_exc} — "
        "run: node tools/dump-car-roster.mjs")

# Car footprints: every car bakes to a 22 x 36 world grid and Blaze alone
# is half-width 11 x 36 (js/car-sprites.js header). Car-to-car contact is
# an oriented box matching the sprite exactly — nose to tail, bumper to
# bumper. The old circle model (radius sum 28) let a follower's nose sit
# INSIDE the leader's tail (seen online: four AI ~30 px apart, bumpers
# interleaved); the tuned 42 px AI_RR circle hack that papered over it for
# AI pairs goes with the boxes. Mirrors CAR_HALF + obbMTV in js/cars.js.
CAR_HW_DEFAULT = 11.0   # half-width (22 px grid)
CAR_HL_DEFAULT = 18.0   # half-length along the heading
CAR_HALF_BY_KEY = {}    # car_* and ai_* keys -> (half-width, half-length)
for _c in _ROSTER_MANIFEST:
    _half = _c["half"]
    _extents = (float(_half["hw"]), float(_half["hl"]))
    CAR_HALF_BY_KEY[_c["key"]] = _extents
    _ai_key = "ai_" + _c["key"][len("car_"):]
    CAR_HALF_BY_KEY[_ai_key] = _extents
CAR_REACH = max((math.hypot(hw, hl) for hw, hl in CAR_HALF_BY_KEY.values()),
                default=math.hypot(CAR_HW_DEFAULT, CAR_HL_DEFAULT))  # worst-case corner reach

# AI traffic colourways (cars v2, review verdict 2026-12-19): each AI model
# has two approved schemes, baked as sprites by tools/bake-car-sprites.mjs --
# the canonical key carries scheme A, the _<label> key scheme B (the hexes are
# review/cars-v2/tools/review-sheet.py SCHEMES). A room rolls one at random
# per car at room start (Game.__init__); the rolled key rides the snapshot
# (ai_public) and the client renders it verbatim. Physics extents and fuel
# drain resolve variant keys back through _AI_VARIANT_TO_BASE. Mirror of
# js/world.js aiSchemeKey() for offline traffic.
_AI_SCHEMES = {
    "ai_comet": ["ai_comet", "ai_comet_soot"],
    "ai_boulder": ["ai_boulder", "ai_boulder_dust"],
    "ai_mosey": ["ai_mosey", "ai_mosey_moss"],
    "ai_ridge": ["ai_ridge", "ai_ridge_scout"],
}
_AI_VARIANT_TO_BASE = {
    v: base for base, variants in _AI_SCHEMES.items() for v in variants
}

# §58 drivable paintways: the AI colourways keyed by the player car model
# (mirrors js/world.js CAR_SCHEME_KEYS and tools/sim.py _CAR_SCHEMES). A seat
# at the mechanic shop cycles its own car through its model's baked variants;
# the join validates the requested scheme against the pair (Sparkle and Blaze
# carry no baked variants — empty/missing pair means STOCK only).
_SCHEMES_BY_CAR = {
    "car_" + base[3:]: list(variants) for base, variants in _AI_SCHEMES.items()
}


def _valid_scheme(car: str, scheme):
    """§58: the seat's paintway — one of the car's baked AI colourways, or
    None (STOCK paint). Anything else (unknown key, off-model key, a car with
    no baked variants) falls back to STOCK."""
    pair = _SCHEMES_BY_CAR.get(car)
    if not pair or not isinstance(scheme, str):
        return None
    return scheme if scheme in pair else None


def _car_half(key):
    """(half-width, half-length) of a car key — player cars arrive car_*,
    AI traffic ai_* (scheme variants like ai_comet_soot resolve through
    their model's canonical key, _AI_VARIANT_TO_BASE); unknown keys get the
    default 22 x 36 footprint."""
    k = str(key or "")
    k = _AI_VARIANT_TO_BASE.get(k, k)
    return CAR_HALF_BY_KEY.get(k, (CAR_HW_DEFAULT, CAR_HL_DEFAULT))


def car_hw(key) -> float:
    """Half-width of a car key."""
    return _car_half(key)[0]


def car_hl(key) -> float:
    """Half-length of a car key."""
    return _car_half(key)[1]


def _obb_proj_radius(h, hw, hl, ax, ay):
    s, c = math.sin(h), math.cos(h)
    return abs(c * ax + s * ay) * hw + abs(s * ax - c * ay) * hl


def _obb_mtv(a, b):
    """Least-penetration vector pushing box b out of box a (SAT), or None
    when clear. Boxes are (x, y, heading, half-width, half-length); the
    heading follows the client convention — nose at (sin h, -cos h)."""
    ah, bh = a[2], b[2]
    axes = (
        (math.cos(ah), math.sin(ah)),
        (math.sin(ah), -math.cos(ah)),
        (math.cos(bh), math.sin(bh)),
        (math.sin(bh), -math.cos(bh)),
    )
    dx, dy = b[0] - a[0], b[1] - a[1]
    best = None
    for ux, uy in axes:
        depth = (_obb_proj_radius(ah, a[3], a[4], ux, uy)
                 + _obb_proj_radius(bh, b[3], b[4], ux, uy)
                 - abs(dx * ux + dy * uy))
        if depth <= 0:
            return None
        if best is None or depth < best[2]:
            best = (ux, uy, depth)
    ux, uy, depth = best
    if dx * ux + dy * uy < 0:
        ux, uy = -ux, -uy
    return (ux * depth, uy * depth)


CRASH_RADIUS = 650

# ---- fountain plaza modes (§6 of PLAN.md) ----
# Fallback plaza gate; a course file's services layer overrides it when present.
FOUNTAIN_X, FOUNTAIN_Y, FOUNTAIN_R = 1600, 1200, 130
# Fallback basin for the misc layer's Fountain entity — the r 45 bowl cars
# bounce off (js/world.js FOUNTAIN, js/cars.js collideFountain), NOT the
# plaza gate FOUNTAIN_R above (the mode menu's INTERACT radius). A course
# file's misc Fountain overrides it when present.
FOUNTAIN_BASIN_R = 45
# Gantry posts (§6.4 rework): one solid square post per gate-line endpoint,
# pushed radially outward from the ring's centre by its own half-size so the
# inner face meets the white line (mirror of js/world.js GATE_POST_R /
# gatePostsFor). Course derives them so the §50 physics port can collide
# with them; tools/check-parity.mjs diffs them against the client's.
GATE_POST_R = 7
# the dirt loop, clockwise — gate 0 is the finish / start line. G2 sits at
# (2950, 1100), the road-graph node MR on the right straight, well NORTH of
# the launch pad (2858, 1342): the racing line earns it on the ground before
# the pad is ever reached, and a launch flies on to G3 (2600, 1800), the
# checkpoint past the landing zone — no backtracking through the pad to
# re-earn a checkpoint that's already cleared. G4 sits at (1400, 1800) on the unbroken
# bottom rim between the mechanic driveway mouth (1250..1350) and the
# fountain spur mouth (1550..1650), so its gantry posts never block either
# mouth. Mirrors js/world.js RACE_GATES.
_RACE_GATES_DEFAULT = [(1400, 400), (2950, 400), (2950, 1100), (2600, 1800), (1400, 1800), (350, 1800), (350, 400)]
LAPS = 3                # default race length (§59)
# §59 race laps: the fountain's LAPS item cycles the room's race total through
# these (the label shows the current value); the choice is server-owned,
# persisted per course in laps.json, and honored by the finish gate below.
LAPS_CHOICES = (1, 3, 5)
GATE_MIN_GAP = 1.2      # seconds — anti-teleport sanity between gate passes
STAGE_TIMEOUT = 20.0    # seconds to fill the grid before the countdown runs
STAGE_ARRIVE_R = 30
COUNTDOWN_STEP = 1.0
# Tag arbitration (§6.5): no round timer and no proximity rule — the role only
# changes hands when a runner physically collides with IT (resolve_contacts
# records the hit, _tick_tag arbitrates). The per-pair cooldown below stops a
# sustained contact from flipping the role back and forth every tick.
TAG_SWAP_CD = 1.5
# §6.6 rework: the cannon burst is a compact cannon-sized pop — the server's
# AI-traffic damage check uses this radius (mirrors BLAST_R in js/cars.js)
CANNON_BLAST_R = 40.0
# cannon knockback impulse on AI traffic (px/s on the decaying kx/ky field;
# total shove ≈ CANNON_KNOCK/3.5 px). ping-b6aad4: raised 120 -> 240 to match
# the player knock (mirrors CANNON_KNOCK in tools/sim.py + js/cars.js)
CANNON_KNOCK = 240.0
# Boulder spin-out (§6.6): a car struck while Boulder's CHARGE is up loses
# steering and whips around for this long at this rate (matches the client)
SPIN_TIME = 0.9
SPIN_RATE = 11.0
RACE_RESULT_HOLD = 6.0  # seconds the results stay up before free roam
# Race-start grace (user-requested 2026-12-15): for this many seconds after
# GO the dynamic contacts are skipped entirely — no push-outs, no impulses,
# no bump/hit relays — so the packed grid drives off clean instead of
# grinding each other apart until it can move. Mirrors START_GRACE in
# js/cars.js (the client phases for the same window). go_at is only set by
# a race GO, so tag / dance / free roam never see the grace. Static world
# contact (walls, buildings, the fountain) is client-side and unaffected.
# §38 extends the same phase-through BACKWARD from GO: from the race mode
# message (stage) through the countdown nobody is shoved either — see the
# phase-through window gate at the top of resolve_contacts.
START_GRACE = 2.0
# §38 static mirror (user bug 2026-12-18: "when the race mode starts, players
# don't drive through objects and get stuck"): the client arms STAGE_PHASE_GRACE
# (js/cars.js, 30 s) across the whole stage/countdown window, but online the
# client's phase is inert (§50 — joined seats skip updatePlayer) and the sim's
# STATIC stack (collide_buildings / posts / basin / parked cars) is gated only
# on player.phase, which the server armed only at GO. Meanwhile the convoy
# driver walks every seat car in a straight line across the town's buildings,
# so a staging car pins against the first static it crosses while the convoy
# floors the throttle. This is the server-side mirror of the client window:
# armed on every seat's sim Local at _start_race (and for a mid-stage joiner),
# zeroed in _end_mode; GO still re-arms the short START_GRACE. 30 s covers
# stage + countdown (STAGE_TIMEOUT 20 s + COUNTDOWN_STEP x3 ~= 23 s) with
# margin, and the sim decrements it every step, so the window self-expires.
STAGE_PHASE_GRACE = 30.0
# Traffic pace knob (§35): ai_speed_pct is a percentage of the FASTEST player
# car's top speed (AI_SPEED_REF — the Comet at 350 px/s), NOT of each AI's own
# cruise. Every AI car shares one scale factor, so their spread (Boulder slow,
# Comet quick) survives while the whole room rides together: 100% puts the
# fastest traffic car at exactly player pace (hard to pass), the default 80%
# leaves a reachable lead. 10% crawls, 200% turns them into rockets. Tuned
# live from the marshal dock (admin cmd ai_speed, room-wide).
AI_SPEED_REF = 350.0
AI_SPEED_DEFAULT = 80.0
AI_SPEED_MIN = 10.0
AI_SPEED_MAX = 200.0
# Cars whose active ability phases them through traffic (§6.6 Mosey SILK
# RIDE, §9 Blaze FLIGHT): the server skips all player <-> AI and player <->
# player contact for them, mirroring the client's collideCars early-return on
# player.phase. Derived from the roster manifest: a car phases while an
# ability of a kind listed here is up. A brand-new ability kind still needs
# its own server-side contact rules, so the kind mapping lives beside the
# server behaviour it encodes rather than in the client's roster.
PHASING_ABILITIES = frozenset({"silk", "flight"})
PHASING_CARS = frozenset(
    _c["key"] for _c in _ROSTER_MANIFEST
    if _c.get("abilityKind") in PHASING_ABILITIES)
# Sparkle's GUST wind corridor (§7): a sustained push on AI traffic while a
# Sparkle window is up, replacing the old one-shot gust relay. These mirror
# the client constants in js/cars.js (GUST_REACH / GUST_HALF_W / GUST_ACC /
# GUST_KMAX) — keep the two in step.
AI_GUST_REACH = 175      # px ahead of Sparkle's centre: past the cloud's 128
                         # px visual so its far end still takes a real push
AI_GUST_HALF_W = 34      # half the corridor width (68 px across ≈ three cars)
AI_GUST_ACC = 900        # peak push acceleration at the nose, px/s² on kx/ky
AI_GUST_KMAX = 1100      # safety ceiling on the kx field, px/s — must clear the
                         # §26 blow plus a few frames of wind build-up (the wind
                         # equilibrium is AI_GUST_ACC/3.5 ≈ 257, so this only
                         # ever binds on dt spikes / pile-ups)
AI_GUST_BLOW = 900       # §26 one-shot throw on first cloud contact: the AI is
                         # flung ~AI_GUST_BLOW/3.5 ≈ 260 px down the lane


def _gust_scale(sx, sy, heading, x, y):
    """Corridor membership for a Sparkle gust (§7): 0 outside the cloud line,
    else the forward falloff (full strength at the nose, zero at the reach
    edge). Mirrored client-side by gustScaleAt in js/cars.js — keep in step."""
    hfx = math.sin(heading)
    hfy = -math.cos(heading)
    relx = x - sx
    rely = y - sy
    fwd = relx * hfx + rely * hfy
    if fwd <= 0 or fwd > AI_GUST_REACH:
        return 0.0
    lat = relx * -hfy + rely * hfx
    if abs(lat) > AI_GUST_HALF_W:
        return 0.0
    return 1 - fwd / AI_GUST_REACH


# ---------------------------------------------------------------- road graph
# The AI routing backbone (Phase B of the AI-brain work): the course's road
# network as a directed graph, authored in the course file's roadgraph layer
# (RoadNode / RoadEdge entities — see js/ldtk.js). This is an exact
# Python port of js/roadgraph.js (the BUGS.md parity rule): the patrol loop
# is DERIVED by walking the through subgraph, errand routing is a directed
# BFS over every edge (so a car never routes against traffic), and corner
# slow flags come from the turn angle between consecutive legs. Determinism:
# edges are normalised (sorted by from/to) before adjacency is built, and the
# loop walk starts at the lexicographically smallest through node, so client
# and server derive identical orders from the same file.
# tools/check-parity.mjs diffs the derived loop + route tables on both sides.

_SLOW_TURN = 0.85  # rad of heading change that counts as a sharp corner


def _graph_wrap_angle(a):
    while a > math.pi:
        a -= 2 * math.pi
    while a < -math.pi:
        a += 2 * math.pi
    return a


# Built-in default graph — mirrors js/world.js ROAD_GRAPH_DEFAULT exactly
# (same node names, positions, kinds, goals and edges). Used when the .ldtk
# file carries no roadgraph layer (an old file still boots).
_ROAD_GRAPH_DEFAULT = {
    "nodes": [
        # loop junctions (road centrelines), clockwise on screen
        {"name": "TL", "x": 350, "y": 400, "kind": "junction", "goal": ""},
        {"name": "TC_GAS", "x": 1300, "y": 400, "kind": "junction", "goal": ""},
        {"name": "TC_BURGER", "x": 2200, "y": 400, "kind": "junction", "goal": ""},
        {"name": "TR", "x": 2950, "y": 400, "kind": "junction", "goal": ""},
        {"name": "MR", "x": 2950, "y": 1100, "kind": "junction", "goal": ""},
        {"name": "BR", "x": 2950, "y": 1800, "kind": "junction", "goal": ""},
        {"name": "BC", "x": 1300, "y": 1800, "kind": "junction", "goal": ""},
        {"name": "BL", "x": 350, "y": 1800, "kind": "junction", "goal": ""},
        {"name": "ML", "x": 350, "y": 1100, "kind": "junction", "goal": ""},
        # errand stops: dead ends off the loop (service node = stop point)
        {"name": "GAS", "x": 1300, "y": 788, "kind": "service", "goal": "refuel"},
        {"name": "MECH", "x": 1300, "y": 1610, "kind": "service", "goal": "repair"},
    ],
    "edges": [
        # the through loop (traffic flows clockwise on screen)
        {"from": "TL", "to": "TC_GAS", "through": True},
        {"from": "TC_GAS", "to": "TC_BURGER", "through": True},
        {"from": "TC_BURGER", "to": "TR", "through": True},
        {"from": "TR", "to": "MR", "through": True},
        {"from": "MR", "to": "BR", "through": True},
        {"from": "BR", "to": "BC", "through": True},
        {"from": "BC", "to": "BL", "through": True},
        {"from": "BL", "to": "ML", "through": True},
        {"from": "ML", "to": "TL", "through": True},
        # waypoint-only roads: driveways / errand spurs
        {"from": "TC_GAS", "to": "GAS", "through": False},
        {"from": "BC", "to": "MECH", "through": False},
    ],
}


def _graph_validate(g):
    """Port of js/roadgraph.js validate(): returns (ok, error)."""
    if not isinstance(g, dict) or not isinstance(g.get("nodes"), list) \
            or not isinstance(g.get("edges"), list):
        return False, "graph missing nodes/edges"
    by_name = {}
    for n in g["nodes"]:
        if not isinstance(n, dict):
            return False, "node without a name"
        name = n.get("name")
        if not isinstance(name, str) or not name:
            return False, "node without a name"
        if name in by_name:
            return False, f"duplicate node name '{name}'"
        if not isinstance(n.get("x"), (int, float)) or not isinstance(n.get("y"), (int, float)):
            return False, f"node '{name}' has no position"
        if n.get("kind") not in ("junction", "service"):
            return False, f"node '{name}' has kind '{n.get('kind')}' (want junction|service)"
        if n.get("kind") == "service" and n.get("goal") not in ("refuel", "repair"):
            return False, f"service node '{name}' has goal '{n.get('goal')}' (want refuel|repair)"
        by_name[name] = n
    # Through subgraph: exactly one outgoing and one incoming through edge
    # per through node, forming a single cycle. A fork or a second loop
    # would need a choice rule this simple model doesn't have — fail loudly
    # (parity gate) instead of routing differently on one side.
    out, inn = {}, {}
    for e in g["edges"]:
        if not isinstance(e, dict) or not isinstance(e.get("from"), str) \
                or not isinstance(e.get("to"), str):
            return False, "edge missing from/to"
        if e["from"] not in by_name or e["to"] not in by_name:
            return False, f"edge '{e['from']}'->'{e['to']}' references a missing node"
        if e["from"] == e["to"]:
            return False, f"self-edge at '{e['from']}'"
        if not e.get("through"):
            continue
        if by_name[e["from"]].get("kind") == "service" \
                or by_name[e["to"]].get("kind") == "service":
            return False, f"through edge '{e['from']}'->'{e['to']}' touches a service node"
        if e["from"] in out:
            return False, f"node '{e['from']}' has two through edges out"
        if e["to"] in inn:
            return False, f"node '{e['to']}' has two through edges in"
        out[e["from"]] = e["to"]
        inn[e["to"]] = e["from"]
    through = set()
    for e in g["edges"]:
        if e.get("through"):
            through.add(e["from"])
            through.add(e["to"])
    if not through:
        return False, "roadgraph has no through loop (no through edges)"
    for nm in through:
        if nm not in out or nm not in inn:
            return False, f"through node '{nm}' is not a closed cycle"
    # Single-cycle check: the walk from the smallest name must cover every
    # through node (two disjoint cycles would each pass in/out above).
    start = min(through)
    cur, steps = start, 0
    while True:
        cur = out[cur]
        steps += 1
        if cur == start or steps > len(through):
            break
    if cur != start:
        return False, "through subgraph has more than one cycle"
    return True, None


def _graph_compile(g):
    """Port of js/roadgraph.js compile(): the query object the brains use
    (same camelCase API as the client's compiled graph). None when validation
    fails — callers validate first for the error message; compile re-checks
    cheaply so it can never be misused."""
    ok, _err = _graph_validate(g)
    if not ok:
        return None

    by_name = {n["name"]: n for n in g["nodes"]}

    # ---- the patrol loop: walk the through cycle ----
    out = {e["from"]: e["to"] for e in g["edges"] if e.get("through")}
    through = set()
    for e in g["edges"]:
        if e.get("through"):
            through.add(e["from"])
            through.add(e["to"])
    start = min(through)
    names, cur = [], start
    while True:
        names.append(cur)
        cur = out[cur]
        if cur == start or len(names) > len(through):
            break
    loop = [{"name": nm, "x": by_name[nm]["x"], "y": by_name[nm]["y"]} for nm in names]
    loop_idx = {n["name"]: i for i, n in enumerate(loop)}

    # Cumulative px along the loop from its first node (for ahead_idx).
    loop_s = [0.0]
    for i in range(1, len(loop)):
        loop_s.append(loop_s[i - 1] + math.hypot(loop[i]["x"] - loop[i - 1]["x"],
                                                 loop[i]["y"] - loop[i - 1]["y"]))

    # ---- Phase C: merge points + sharp corners (no-pass windows) ----
    # Mirror of js/roadgraph.js compile(): a merge point is a loop node a
    # non-through (spur) edge touches — where road traffic that is not on the
    # loop joins the patrol loop. A sharp corner is a loop node whose heading
    # changes by more than _SLOW_TURN between the legs meeting there. Both
    # feed the no-pass windows that freeze lane changes near them. merge_names
    # is sorted so the parity dump compares a stable order.
    merge_names = []
    for e in g["edges"]:
        if e.get("through"):
            continue
        if e["from"] in loop_idx and e["from"] not in merge_names:
            merge_names.append(e["from"])
        if e["to"] in loop_idx and e["to"] not in merge_names:
            merge_names.append(e["to"])
    merge_names.sort()
    sharp = []
    for i, n in enumerate(loop):
        p = loop[(i - 1) % len(loop)]
        q = loop[(i + 1) % len(loop)]
        a1 = math.atan2(n["y"] - p["y"], n["x"] - p["x"])
        a2 = math.atan2(q["y"] - n["y"], q["x"] - n["x"])
        sharp.append(abs(_graph_wrap_angle(a2 - a1)) > _SLOW_TURN)

    # ---- adjacency over ALL edges, normalised for determinism ----
    # Sorted so BFS tie-breaks (two equal-length paths) match on both sides
    # regardless of file order.
    adj = {}
    for e in sorted(g["edges"], key=lambda e: (e["from"], e["to"])):
        adj.setdefault(e["from"], []).append(e["to"])

    def service_node(goal):
        """A service stop node for an errand goal, or None when the map has
        none (a map without a gas pump simply never refuels)."""
        for n in g["nodes"]:
            if n.get("kind") == "service" and n.get("goal") == goal:
                return n
        return None

    def nearest_idx(x, y):
        """Nearest loop node (post-service rejoin for the player autopilot,
        spawn placement)."""
        best, best_d = 0, float("inf")
        for i, n in enumerate(loop):
            d = (n["x"] - x) ** 2 + (n["y"] - y) ** 2
            if d < best_d:
                best_d, best = d, i
        return best

    def ahead_idx(x, y):
        """The index of the next loop node AHEAD of (x, y) in the traffic
        direction: route starts and patrol targets must come from here —
        starting from the NEAREST node when it sits behind the car makes the
        first leg a U-turn that fights the road adhesion. The projection
        clamps to the nearest loop segment, so a car anywhere near the loop
        (corners, driveway mouths, slightly off-road) maps to a sensible
        along-loop distance."""
        n = len(loop)
        best_s, best_d = 0.0, float("inf")
        for i in range(n):
            a, b = loop[i], loop[(i + 1) % n]
            dx, dy = b["x"] - a["x"], b["y"] - a["y"]
            len2 = dx * dx + dy * dy
            t = ((x - a["x"]) * dx + (y - a["y"]) * dy) / len2 if len2 else 0.0
            t = max(0.0, min(1.0, t))
            d = math.hypot(x - (a["x"] + dx * t), y - (a["y"] + dy * t))
            if d < best_d:
                best_d = d
                best_s = loop_s[i] + math.sqrt(len2) * t
        for i in range(n):
            if loop_s[i] > best_s + 1:  # 1 px: on the node -> go to the next
                return i
        return 0  # wrapped past the last node: the first node lies ahead

    def ring_ahead(x, y, dist):
        """The point on the patrol-loop centerline `dist` px AHEAD of (x, y)
        in the traffic direction — the road-adhesion merge aim (update_ai).
        Projects onto the nearest loop segment (the same projection
        ahead_idx uses), then walks `dist` px forward ALONG the loop, wrapping
        around corners and the loop's end onto the next legs. A per-band
        lookahead clamped to the band span points BACKWARD for a car knocked
        off-road past a band end: at the top-right corner at 150% pace a 525
        px/s car overshot onto the sand 25 px past the top band's end, the
        clamp aimed it back the way it came while the release condition
        demanded the canonical (eastbound) heading, and it full-lock orbited
        the clamp for 20+ s instead of merging. Walking the loop instead
        always aims forward — into the corner and onto the next band — and
        the aim is continuous around corners, so it cannot hop between the
        two bands meeting at a corner. Mirrored by AI_GRAPH.ringAhead in
        js/roadgraph.js."""
        n = len(loop)
        seg = []
        best_i, best_t, best_d = 0, 0.0, float("inf")
        for i in range(n):
            a, b = loop[i], loop[(i + 1) % n]
            dx, dy = b["x"] - a["x"], b["y"] - a["y"]
            len2 = dx * dx + dy * dy
            seg_len = math.sqrt(len2)
            t = ((x - a["x"]) * dx + (y - a["y"]) * dy) / len2 if len2 else 0.0
            t = max(0.0, min(1.0, t))
            d = math.hypot(x - (a["x"] + dx * t), y - (a["y"] + dy * t))
            if d < best_d:
                best_d, best_i, best_t = d, i, t
            seg.append((seg_len, a, b))
        total = sum(s[0] for s in seg)
        if n < 2 or total <= 0:
            return loop[0]["x"], loop[0]["y"]
        s = (loop_s[best_i] + seg[best_i][0] * best_t + dist) % total
        for i in range(n):
            if s < loop_s[i] + seg[i][0] or i == n - 1:
                seg_len, a, b = seg[i]
                t = (s - loop_s[i]) / seg_len if seg_len else 0.0
                return (a["x"] + (b["x"] - a["x"]) * t,
                        a["y"] + (b["y"] - a["y"]) * t)
        return loop[0]["x"], loop[0]["y"]

    def route_from_name(from_name, goal_name):
        """Directed BFS over all edges; returns the node-name path from->to
        inclusive, or [from] when unreachable (the goal node is a dead end,
        so an unreachable goal just means "no route" — callers treat a
        single-name route as already arrived)."""
        if from_name == goal_name:
            return [from_name]
        prev = {from_name: None}
        q = [from_name]
        while q:
            nm = q.pop(0)
            for m in adj.get(nm, []):
                if m in prev:
                    continue
                prev[m] = nm
                if m == goal_name:
                    path, c = [], m
                    while c:
                        path.append(c)
                        c = prev[c]
                    path.reverse()
                    return path
                q.append(m)
        return [from_name]

    def route(x, y, goal_name):
        """The full errand route contract the brains consume: waypoint list
        ({name, x, y, slow}) plus a per-waypoint "slow here" flag for sharp
        turns (the next leg turns by more than SLOW_TURN rad, e.g. a driveway
        mouth or a 90-degree ring corner), starting from the loop node ahead
        of (x, y) in the traffic direction — never a node behind the car,
        which would route against traffic."""
        rnames = route_from_name(loop[ahead_idx(x, y)]["name"], goal_name)
        rt = [{"name": nm, "x": by_name[nm]["x"], "y": by_name[nm]["y"], "slow": False}
              for nm in rnames]
        for i in range(1, len(rt) - 1):
            a1 = math.atan2(rt[i]["y"] - rt[i - 1]["y"], rt[i]["x"] - rt[i - 1]["x"])
            a2 = math.atan2(rt[i + 1]["y"] - rt[i]["y"], rt[i + 1]["x"] - rt[i]["x"])
            if abs(_graph_wrap_angle(a2 - a1)) > _SLOW_TURN:
                rt[i]["slow"] = True
        # the final waypoint is always a service stop point — creep in, never
        # arrive at speed (an overshoot could end up behind a building); the
        # waypoint right before it is the driveway mouth: mark it slow so the
        # lookahead blend doesn't pull the car toward the service node while
        # it is still on the wide ring road (which cuts the corner onto the
        # sand) and so the car lines up on the mouth before committing to
        # the turn.
        if len(rt) > 1:
            rt[-1]["slow"] = True
        if len(rt) >= 2:
            rt[-2]["slow"] = True
        # standing on the start node: don't steer back to it
        wp = 0
        if rt and math.hypot(x - rt[0]["x"], y - rt[0]["y"]) < 130:
            wp = 1
        return {"route": rt, "wp": wp, "goal": goal_name, "wpTime": 0}

    def exit_route(service_name):
        """Post-service exit: from a service stop node, crawl out to the loop
        node the errand edge left from (the driveway mouth), then continue the
        loop from there — never the nearest loop node, which from the mouth
        can face against traffic. Returns {mouth, rejoin, rejoinIdx, route}
        or None when the graph gives no mouth for the service node."""
        into = sorted((e for e in g["edges"] if e["to"] == service_name),
                      key=lambda e: (e["from"], e["to"]))
        if not into:
            return None
        mouth_idx = loop_idx.get(into[0]["from"])
        if mouth_idx is None:
            return None  # mouth not on the loop: bad graph
        rejoin_idx = (mouth_idx + 1) % len(loop)
        return {
            "mouth": loop[mouth_idx],
            "rejoin": loop[rejoin_idx],
            "rejoinIdx": rejoin_idx,
            "route": [
                {"name": loop[mouth_idx]["name"], "x": loop[mouth_idx]["x"],
                 "y": loop[mouth_idx]["y"], "slow": False},
                {"name": loop[rejoin_idx]["name"], "x": loop[rejoin_idx]["x"],
                 "y": loop[rejoin_idx]["y"], "slow": False},
            ],
        }

    def merge_dist(x, y):
        """Phase C no-pass window: distance (px) to the nearest merge point.
        Infinity when the map has none (the lane logic's zone test never
        fires)."""
        best = float("inf")
        for nm in merge_names:
            n = by_name[nm]
            best = min(best, math.hypot(n["x"] - x, n["y"] - y))
        return best

    def sharp_dist(x, y):
        """Phase C no-pass window: distance (px) to the nearest sharp
        corner. Infinity when the map has none."""
        best = float("inf")
        for i, n in enumerate(loop):
            if sharp[i]:
                best = min(best, math.hypot(n["x"] - x, n["y"] - y))
        return best

    return {
        "g": g,
        "nodes": loop,          # the ordered patrol loop [{name, x, y}]
        "loopS": loop_s,
        "adj": adj,
        "byName": by_name,
        "loopIdx": loop_idx,
        "merges": merge_names,  # Phase C: loop nodes where spur roads meet the loop
        "sharp": sharp,         # Phase C: per-loop-node sharp-corner flags
        "serviceNode": service_node,
        "nearestIdx": nearest_idx,
        "mergeDist": merge_dist,
        "sharpDist": sharp_dist,
        "aheadIdx": ahead_idx,
        "ringAhead": ring_ahead,
        "routeFromName": route_from_name,
        "route": route,
        "exitRoute": exit_route,
    }


def _course_ldtk(path):
    """Read course geometry from one course file — the same file the client
    boots from (see js/ldtk.js and tools/make-course-ldtk.mjs). Entity centres
    are px + size/2 (point entities pivot at 0.5). Returns a dict or None on
    any problem, in which case the built-in constants stay in force for the
    course:

      gates, graph, w, h, wall, bands, spawns, ramps, fountain,
      buildings, interact, parked, basin

    graph is the roadgraph layer's {nodes, edges} or None when the layer is
    missing or empty (the caller then keeps the built-in default graph); an
    INVALID graph rejects the whole file, mirroring the client's applyCourse
    throw — half-applying a course whose routing disagrees between sides is
    worse than falling back. bands is None when the roads layer is missing,
    empty or lacks a full ring — the caller then keeps _ROAD_BANDS_DEFAULT.
    spawns is the traffic layer's AiSpawn entities in file order (empty when
    the layer has none); the caller then keeps _AI_DEFS_DEFAULT. ramps is the
    ramps layer's Ramp entities in file order as (x, y, angle) — angle is the
    strip axis in radians (0 = E-W), §50: the server's physics port launches
    and lands cars off them (empty when the layer has none).
    fountain is the services layer's kind='fountain' InteractPoint as
    (x, y, radius) or None when missing or malformed; the caller then keeps
    FOUNTAIN_X/Y/R. buildings / interact / parked are the buildings /
    services / cars layers parsed the way the client's applyCourse takes
    them UNCONDITIONALLY (an absent layer is an empty town / no interaction
    points / no parked cars on BOTH sides, so there is no fallback path);
    basin is the misc layer's Fountain entity as (x, y, r) or None."""
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        level = data["levels"][0]
        gates, bands, spawns, ramps = [], [], [], []
        ramps_seen = False
        graph = {"nodes": [], "edges": []}
        fountain = None
        basin = None
        buildings, parked = [], []
        interact = {}
        for layer in level.get("layerInstances", []):
            name = layer.get("__identifier")
            for inst in layer.get("entityInstances", []):
                vals = {f.get("__identifier"): f.get("__value")
                        for f in inst.get("fieldInstances", [])}
                cx = inst["px"][0] + inst["width"] / 2
                cy = inst["px"][1] + inst["height"] / 2
                if name == "gates":
                    gates.append((vals.get("index", 0), cx, cy))
                elif name == "ramps":
                    # point entities, pivot 0.5: a launch pad on the sand
                    # (js/world.js RAMPS). ramps_seen tracks whether the
                    # layer was present at all — an empty layer means the
                    # map genuinely has no ramps, a missing one means the file
                    # predates the feature (the caller keeps its defaults).
                    # angle is the strip axis in radians (0 = E-W); a missing
                    # field defaults to 0 exactly like the client's
                    # `fieldValue(inst, 'angle') || 0`.
                    ramps_seen = True
                    ramps.append((cx, cy,
                                  float(vals.get("angle") or 0)))
                elif name == "traffic":
                    kind = inst.get("__identifier")
                    if kind == "AiSpawn":
                        # Float fields can serialize as ints (heading 0);
                        # the defaults mirror js/ldtk.js. wp indexes the
                        # patrol loop DERIVED from the roadgraph layer.
                        spawns.append({
                            "key": vals.get("key") or "ai_comet",
                            "name": vals.get("name") or "",
                            "x": cx, "y": cy,
                            "heading": float(vals.get("heading") or 0),
                            "cruise": int(vals.get("cruise") or 120),
                            "wp": int(vals.get("wp") or 0),
                        })
                elif name == "roadgraph":
                    # The AI routing backbone (Phase B): RoadNodes are named
                    # points on road centrelines; RoadEdges are directed
                    # connections (through = patrol loop, else waypoint-only
                    # road). Position is decorative for edges (the fields
                    # carry the topology); nodes carry the routing coords.
                    kind = inst.get("__identifier")
                    if kind == "RoadNode":
                        graph["nodes"].append({
                            "name": vals.get("name"),
                            "kind": vals.get("kind"),
                            "goal": vals.get("goal") or "",
                            "x": cx, "y": cy,
                        })
                    elif kind == "RoadEdge":
                        graph["edges"].append({
                            "from": vals.get("from"),
                            "to": vals.get("to"),
                            "through": bool(vals.get("through")),
                        })
                elif name == "roads":
                    # RoadBand rects pivot at (0, 0), so px is the top-left
                    # corner: the band is (px, width, height), not centred.
                    # pad marks an apron/pad a car parks on — the gate snap
                    # keeps pads out of the rim-mouth filter. size/dir are
                    # the road-paving plan's optional fields: size names the
                    # width preset (missing = derived from the geometry by
                    # _road_size_of, mirroring js/world.js roadSizeOf), dir
                    # the marking axis (missing = 'auto', the longer
                    # dimension). Both mirror js/ldtk.js parse() so the two
                    # parsers agree field by field.
                    bw, bh = inst["width"], inst["height"]
                    bands.append((inst["px"][0], inst["px"][1], bw, bh,
                                  vals.get("band") or "driveway",
                                  bool(vals.get("pad")),
                                  vals.get("size") or _road_size_of(bw, bh),
                                  vals.get("dir") or "auto"))
                elif name == "services":
                    # Interaction points, keyed by kind — gas / mechanic /
                    # burger drive the service interactions, kind='fountain'
                    # is the plaza gate the mode menu checks (handle_mode
                    # mirrors the same radius). NOT the misc layer's
                    # Fountain entity — that is the visual basin (r 45) the
                    # cars bounce off (js/cars.js). The client keeps every
                    # kind with its `radius || 64` default (js/ldtk.js), so
                    # the mirror does the same; the client's applyCourse
                    # takes the layer unconditionally (an absent layer leaves
                    # INTERACT empty on BOTH sides — no fallback path).
                    kind = vals.get("kind")
                    if kind:
                        interact[kind] = {
                            "x": cx, "y": cy,
                            "r": vals.get("radius") or 64,
                            "label": vals.get("label"),
                        }
                    if kind == "fountain":
                        fountain = (cx, cy, vals.get("radius"))
                elif name == "buildings":
                    # Town furniture (§50): the axis-aligned boxes the
                    # player physics collides with (js/cars.js
                    # collideBuildings). Pivot 0.5, centres like every other
                    # point entity. Taken unconditionally (see services):
                    # an absent layer is an empty town on both sides.
                    buildings.append({
                        "key": vals.get("key"),
                        "x": cx, "y": cy,
                        "w": inst["width"], "h": inst["height"],
                        "label": vals.get("label"),
                        "refuel": vals.get("refuel") is True,
                        "repair": vals.get("repair") is True,
                        "food": vals.get("food") is True,
                    })
                elif name == "cars":
                    # Parked cars (§50): solid OBB obstacles (js/cars.js
                    # collideCars); the box rides the entity's key and
                    # rotation (`rotation || 0` default, js/ldtk.js).
                    # Unconditional like buildings.
                    parked.append({
                        "key": vals.get("key"),
                        "x": cx, "y": cy,
                        "rotation": float(vals.get("rotation") or 0),
                    })
                elif name == "misc":
                    # The fountain basin — the bowl cars bounce off
                    # (js/world.js FOUNTAIN, js/cars.js collideFountain),
                    # NOT the services plaza gate above. Last entity wins,
                    # like the client's loop (js/ldtk.js); the radius
                    # defaults to 45 exactly like the `|| 45` there.
                    if inst.get("__identifier") == "Fountain":
                        basin = (cx, cy, vals.get("radius") or 45)
        gates.sort()
        if not gates:
            return None
        # The road graph is required to be VALID when the file carries one
        # (the single source of truth for AI routing): an invalid graph
        # rejects the whole file, mirroring the client's applyCourse throw,
        # so the two sides can never silently route differently. A file with
        # no roadgraph layer (or an empty one) keeps the built-in default.
        if graph["nodes"]:
            ok, err = _graph_validate(graph)
            if not ok:
                print(f"[course] {path.name} roadgraph invalid, "
                      f"using built-in constants: {err}")
                return None
        else:
            graph = None
        # All four ring bands must be present: update_ai steers by the
        # course's first four bands and the client refuses a course missing
        # any ring band (js/world.js applyCourse), so fall back to the
        # defaults.
        if not all(any(b[4] == n for b in bands)
                   for n in ("top", "bottom", "left", "right")):
            bands = []
        wall = WALL
        for f in level.get("fieldInstances", []):
            if f.get("__identifier") == "wall" and isinstance(f.get("__value"), (int, float)):
                wall = int(f["__value"])
        return {
            "gates": [(g[1], g[2]) for g in gates],
            "graph": graph,
            "w": int(level.get("pxWid", WORLD_W)),
            "h": int(level.get("pxHei", WORLD_H)),
            "wall": wall,
            "bands": bands or None,
            "spawns": spawns,
            "ramps": ramps if ramps_seen else None,
            "fountain": fountain,
            "buildings": buildings,
            "interact": interact,
            "parked": parked,
            "basin": basin,
        }
    except Exception as exc:  # missing/corrupt file: keep the defaults
        print(f"[course] {path.name} unavailable, using built-in constants: {exc}")
        return None

# Service errands (§6 parity with the offline traffic brain): a car that runs
# low on fuel or takes cannon damage breaks off patrol, drives to the gas pump
# or the mechanic bay over the road graph, services there and rejoins the loop
# in the traffic direction. Without the errands, cannon damage is permanent
# and a shot-up car crawls for the rest of the session — and without fuel the
# AI would simply never stop for gas the way the offline brain does. The stop
# point / mouth / queue / exit route all come from the road graph's 'refuel'
# and 'repair' service nodes (Phase B), so a map without a pump simply never
# triggers the refuel errand, a map without a garage never triggers the
# repair one, and a map with differently-shaped errand roads still routes
# correctly.
AI_SERVICE_DAMAGE = 0.30   # damage at which the car heads for the bay (client TRAF_DMG_TRIGGER)
AI_SERVICE_RATE = 0.55     # fuel / damage per second in the bay (client TRAF_SERVICE_RATE)
AI_FUEL_TRIGGER = 0.22     # fuel at which the car heads for the pump (client TRAF_FUEL_TRIGGER)
# Per-second fuel burn, derived from the roster manifest's fuelDrain values
# (js/cars.js ROSTER — ai_comet -> car_comet); unknown car keys get the
# client's trafficFuelDrain fallback.
AI_FUEL_DRAIN = {
    "ai_" + _c["key"][len("car_"):]: _c["fuelDrain"] for _c in _ROSTER_MANIFEST
}
AI_FUEL_DRAIN_DEFAULT = 0.006


def _ai_fuel_drain(key) -> float:
    """Per-second fuel burn for an AI key. AI_FUEL_DRAIN is keyed by the
    canonical ai_* form, so scheme variants (ai_comet_soot) resolve through
    their model's canonical key (_AI_VARIANT_TO_BASE) before the lookup."""
    k = str(key or "")
    k = _AI_VARIANT_TO_BASE.get(k, k)
    return AI_FUEL_DRAIN.get(k, AI_FUEL_DRAIN_DEFAULT)


def _service_geometry(course, goal: str):
    """Stop point / mouth / queue / exit route for one service errand goal,
    all derived from the course's road graph. None when the map has no node for
    the goal, or when its errand edge does not leave the patrol loop (validation
    allows it): the car then keeps its fuel / damage rather than stranding
    itself in a dead-end driveway — the visible lesser evil."""
    stop = course.graph["serviceNode"](goal)
    if stop is None:
        return None
    exit_ = course.graph["exitRoute"](stop["name"])
    if exit_ is None:
        return None
    mouth = exit_["mouth"]
    return {
        "name": stop["name"],
        "bay": (stop["x"], stop["y"]),
        "mouth": (mouth["x"], mouth["y"]),
        # Queue stand-off: 130 px back along the ring segment that ends at the
        # mouth, i.e. behind the mouth on the approach (traffic flows into the
        # mouth along that segment) and clear of an exit's path — a queued car
        # sitting IN the mouth gets shoved by every exiting car.
        "queue": _queue_standoff(course, mouth),
        "exitRoute": [(p["x"], p["y"]) for p in exit_["route"]],
        # Patrol resumes one loop node past the exit route's rejoin point, in
        # the traffic direction (the old hardcoded ring assumed the four-corner
        # map).
        "rejoinWp": (exit_["rejoinIdx"] + 1) % len(course.graph["nodes"]),
    }


def _queue_standoff(course, mouth):
    nodes = course.graph["nodes"]
    prev = nodes[(course.graph["loopIdx"][mouth["name"]] - 1) % len(nodes)]
    qdx = mouth["x"] - prev["x"]
    qdy = mouth["y"] - prev["y"]
    qlen = math.hypot(qdx, qdy) or 1.0
    return (mouth["x"] - qdx / qlen * 130.0,
            mouth["y"] - qdy / qlen * 130.0)

# Lane-indexed following (Phase A of the AI-brain work): cars hold a lateral
# lane inside the ring band instead of stacking on the centerline. Lanes sit
# at +/- the band's lane offset px from the band centerline — on the 100 px
# main roads that is AI_LANE_OFF (car half-width ~11 px leaves a 13 px margin
# to the edge, and the 52 px lane-to-lane gap clears the oriented-box
# footprints of two near-parallel cars, so adjacent-lane cars never shove
# each other). Narrow bands get a proportionate lane: _lane_off() pulls the
# offset in so the car's own half-width plus AI_LANE_MARGIN still fits inside
# the band (a 70 px service road -> 20 px lanes, 40 px apart — still past
# AI_LANE_DIFF, so the two lanes stay distinct). The preferred lane is the
# RIGHT of the traffic direction (the ring runs clockwise, so right =
# ring-inside); a faster car stuck behind a slower one in the same lane
# steps to the other lane to pass, and only returns once both lanes ahead
# are clear. The client (js/cars.js updateTraffic) keeps the fixed main-road
# constants — lanes are server-authoritative and the server relays car state.
AI_LANE_OFF = 26.0        # lateral lane offset on a main (100 px) band
AI_LANE_COMMIT = 2.5      # s a lane change is committed before reconsidering
AI_LANE_MARGIN = 4.0      # px kept between a lane-keeper car's edge and the band edge
AI_LANE_RANGE_PAD = 10.0  # px past the band half-width where lane logic still applies
AI_LANE_DIFF = 34.0       # lateral gap that counts as "same lane"
AI_LANE_SLOW = 0.85       # leader slower than this share of my cruise = blocker


def _lane_off(half_width):
    """Lateral lane offset for a band of the given half-width: the standard
    AI_LANE_OFF lane, pulled in on narrow bands so car + margin fit inside."""
    return min(AI_LANE_OFF, max(0.0, half_width - CAR_HW_DEFAULT - AI_LANE_MARGIN))


def _lane_range(half_width):
    """|lat| within which lane logic applies: the band's half-width plus a
    margin, so a car that drifted past the edge is still steered home."""
    return half_width + AI_LANE_RANGE_PAD

# Phase C no-pass windows: near a merge point (a spur road meets the loop —
# exiting service cars join traffic here) or a sharp corner, lane changes are
# frozen so a merging car always meets a lane-stable wall of traffic and a
# lane change never swings a car wide of a corner onto the sand. Radii in px
# from the derived graph node; mirrored by updateTraffic (js/cars.js).
AI_NO_PASS_MERGE = 150.0
AI_NO_PASS_CORNER = 110.0

# Corner approach hold (ping-34cafd): inside this radius of a sharp node a
# car pace-matches any slower leader ahead instead of drawing alongside it.
# Approaching a sharp node the aims of both lanes converge on the
# on-centerline node, which compresses the lane separation from 2*AI_LANE_OFF
# to ~43 px — barely above the 42 px contact floor — so a fast car closing on
# a slower one from behind reads as contact well before the corner itself
# (traced: a0/a2 entered the hold zone at |dlat| 43.9 / d 52.8 and were at
# d 41.8 0.35 s later, then crawled the corner together for 1.9 s). Holding
# back keeps the pass out of the compression zone: the fast car trails the
# leader through the corner and re-passes on the following straight, where
# the lanes are back at full separation. Mirrored by updateTraffic (js/cars.js).
AI_CORNER_HOLD_DIST = 270.0

# Curvature speed profile (§61): patrol no longer gates on a binary
# sharp-node brake (the old AI_CORNER_* block — dead for the whole roster:
# gated on cruise > 330 px/s, the cars cruise 184-280, 0/228 measured dirt
# exits were brake-eligible). Every route sample carries its curvature κ
# (heading change per px, _derive_route); per tick the cap is
# min(cruise, MARGIN*OMEGA/κ) over the sharpest point inside the brake
# window — brake where the road bends, proportional to the bend, per car.
# The easing keeps the old brake-zone shape: the target ramps linearly from
# cruise at the zone edge to the corner speed at the corner (the zone is
# AI_CURV_BRAKE_T seconds of travel, the same 1.1 s law as the old brake).
# Mirrored by trafficbrain.js (TRAF_CURV_*).
AI_CURV_MARGIN = 0.9       # turn-rate margin: cap = margin * omega / kappa
AI_CURV_OMEGA = 1.9        # rad/s: the patrol turn rate (update_ai steering)
AI_CURV_BRAKE_T = 1.1      # s of travel: brake window scales with speed

# §61 route pursuit: the patrol steer point is the route point L(v) px ahead
# of the car's projection onto the derived centerline route (AI_ROUTE_S
# samples, _derive_route) — pure pursuit, no waypoint chords. The lookahead
# grows with speed so corners arc instead of cutting chords, and shrinks at
# low speed for tight control. Commit corridor: a ramp strip box within
# (band half-width + this pad) of a sample marks it a commit segment — the
# cap reads committed samples as kappa=0, so the car never brakes for a jump
# (§6.4 always-commit). Mirrored by trafficbrain.js (TRAF_ROUTE_*).
AI_ROUTE_LOOK_L0 = 40.0      # px: lookahead at a standstill
AI_ROUTE_LOOK_K = 0.35       # s: lookahead growth per px/s of speed
AI_ROUTE_S = 120.0           # px: route sample spacing
AI_ROUTE_COMMIT_PAD = 40.0   # px past the band half-width: commit corridor

# §6.4 launch physics, ported verbatim from the client for the compile-time
# landing validation (an unlandable ramp pad fails loudly at compile, same
# style as the graph validator): js/world.js RAMPS_KICK_MULT / RAMPS_KICK_MIN
# / RAMPS_FLY_DUR and js/cars.js FLIGHT_DRAG. The client integrates flight
# drag-then-move per frame (js/cars.js:613-617); the closed form below
# matches that loop to well under a pixel over the flight, so validation
# uses the closed form.
AI_RAMP_KICK_MULT = 1.3    # js/world.js RAMPS_KICK_MULT (mirror)
AI_RAMP_KICK_MIN = 340.0   # js/world.js RAMPS_KICK_MIN (mirror)
AI_RAMP_FLY_DUR = 1.5      # js/world.js RAMPS_FLY_DUR (mirror)
AI_RAMP_DRAG = 0.18        # js/cars.js FLIGHT_DRAG (mirror)

# Road-adhesion recovery speed: an absolute cap, not a share of cruise. The
# diff-proportional term alone limit-cycles a fast car: every time it happens
# to point at the clamped centerline aim, diff ~ 0 lifts the target back to
# full cruise, it slingshots past the aim, and the orbit never converges
# (traced at 150% pace: 525 px/s fly-bys around the corner aim point). Capped
# recovery crawls at AI_ADHERE_SPEED (turning circle 65 px at 2.6 rad/s), so
# the merge back onto the band settles instead of orbiting.
# Mirrored by updateTraffic in js/cars.js (TRAF_ADHERE_SPEED).
AI_ADHERE_SPEED = 170.0

# Phase C merge yield: an exiting service car creeps at the mouth while loop
# traffic is alongside it, so the merge waits for a gap — but only for
# AI_MERGE_MAX seconds: an endless hold at the mouth would block the bay
# queue behind it (the bay takes one car at a time). Mirrored by
# trafficbrain.js (TRAF_MERGE_*).
AI_MERGE_R = 130.0        # loop traffic within this of the mouth = yield
AI_MERGE_ZONE = 170.0     # car within this of the mouth is still merging
AI_MERGE_MAX = 4.0        # s: bounded yield — the merge always eventually happens
AI_MERGE_CRAWL = 0.12     # speed cap while yielding

# ping-34cafd pump queue: when the stop is busy, queuers in to_mech
# retarget UNCONDITIONALLY to ranked slots along the approach (rank 0
# nearest the mouth, AI_QUEUE_GAP back per rank, alternating AI_QUEUE_LAT
# lateral). The old rule — hold wherever you are once inside 140 px of
# the mouth — parked every car that arrived before busy flipped INSIDE
# the 130-px merge zone, 32-41 px apart: each exiting car ground through
# the stopped queue, and the next queuer was released 128 px short of
# the mouth and drove head-on down the driveway into the exit car. The
# slots stagger laterally (adjacent slots 52 px apart, clear of
# AI_LANE_DIFF) so a stopped follower never sits in the stopped leader's
# lane, and AI_QUEUE_STANDOFF keeps rank 0 outside AI_MERGE_R so the
# exiting car's merge yield never sees the queue. AI_EXIT_CLEAR is how
# far past the mouth the exit car must travel before the bay frees up:
# the 90-degree turn out of the driveway crawls ~40-60 px, and the next
# queuer still needs ~0.7 s to reach the mouth — 80 px separates them
# with margin (the old 260-px-from-bay release fired 128 px BEFORE the
# mouth, the head-on symptom). Server-only: no queue/errand code exists
# in js/, and AI_MERGE_* semantics are untouched.
AI_QUEUE_STANDOFF = 150.0  # px back along the approach, slot rank 0
AI_QUEUE_GAP = 65.0        # px between slots along the approach axis
AI_QUEUE_LAT = 26.0        # px lateral stagger, alternating per rank
AI_QUEUE_HOLD = 40.0       # px convergence disc at a slot: inside it the
                           # car walks onto the slot point (AI_QUEUE_CONV)
                           # before the generic hold freezes it
AI_QUEUE_CREEP = 100.0     # px/s slot-approach crawl ceiling: the hold
                           # radius absorbs a coast of ~v/2.5 s·px/s, so
                           # this keeps the stop pace-independent
AI_QUEUE_CONV = 8.0        # px servo convergence: inside the hold disc the
                           # car creeps at walk speed onto the exact slot
                           # point before it freezes + pre-aligns, so the
                           # parked column holds its ±AI_QUEUE_LAT stagger
                           # (adjacent slots 52 px apart, lat >= 34 in the
                           # leader's frame) instead of collapsing to the
                           # road centreline wherever the disc fired
AI_EXIT_CLEAR = 80.0       # px past the mouth before the bay frees up


def _service_route(x: float, y: float, course, goal: str = "repair"):
    """Loop route to a service stop's mouth: a directed BFS over the course's
    road graph (never against traffic) starting from the loop node AHEAD of
    (x, y) in the traffic direction — never one behind it, whose first leg
    would be a U-turn fighting the road adhesion — up to but NOT including the
    stop itself (the to_bay phase creeps the last leg in). Mirrors the client's
    aiBuildRoute -> AI_GRAPH.route(); a car anywhere on the loop routes to the
    mouth without the old four-corner modular math."""
    stop = course.service.get(goal)
    if not stop:
        return []
    r = course.graph["route"](x, y, stop["name"])
    raw = [(p["x"], p["y"]) for p in r["route"][:-1]]
    if not raw:
        return [stop["mouth"]]

    # §61: ring legs (both endpoints loop nodes) ride the derived route —
    # uniform k*AI_ROUTE_S samples walked from the first node's route-s, so
    # an errand car follows the centerline instead of cutting chords between
    # nodes. Spur legs and the car->first-node leg stay straight (off-route
    # by definition); no corner detection needed — the route samples carry
    # the corners. The last point is preserved, so the queue/to_bay/exit
    # semantics are unchanged.
    route = course.route
    nodes = course.graph["nodes"]

    def loop_s(pt):
        """route-s if pt is a loop node (within 1e-6), else None."""
        for n in nodes:
            if abs(n["x"] - pt[0]) < 1e-6 and abs(n["y"] - pt[1]) < 1e-6:
                return route.project(n["x"], n["y"])["s"]
        return None

    pts = [raw[0]]
    for i in range(1, len(raw)):
        sa, sb = loop_s(raw[i - 1]), loop_s(raw[i])
        if sa is not None and sb is not None:
            fwd = (sb - sa) % route.total
            for k in range(1, int(fwd // AI_ROUTE_S) + 1):
                pts.append(route.ahead(sa, k * AI_ROUTE_S))
            # Land exactly on the node — but only when the k*S samples did
            # not already: a leg whose length is an exact multiple of
            # AI_ROUTE_S (BL->mouth is 120 px = 1x S) would otherwise get
            # the node twice, and the duplicate pushes it off the LAST
            # index. The errand's `last`/in_bay adhesion suppression then
            # never fires, and a car that overshoots the corner onto the
            # sand fights ring adhesion (which merges it along the ring,
            # AWAY from the errand) for a mouth it can no longer reach —
            # traced: a0 stuck weaving at the BL mouth for 13 s, 38 exits
            # in the live corner-measure run.
            if fwd % AI_ROUTE_S > 1e-6:
                pts.append(route.ahead(sa, fwd))
        else:
            pts.append(raw[i])
    return pts or [stop["mouth"]]


# Built-in spawn table. The traffic layer's AiSpawn entities override it when
# the .ldtk file parses (see _course_ldtk). Either way the ids are "a" + file
# order — network snapshots key AI cars by them (js/remote.js renders them).
# wp indexes the patrol loop derived from the BUILT-IN default graph, exactly
# like js/world.js computes its AI_SPAWN defaults at boot (the file's own
# spawns carry their own loop indices instead).
_DEFAULT_GRAPH = _graph_compile(_ROAD_GRAPH_DEFAULT)
_AI_DEFS_DEFAULT = [
    {"id": "a0", "key": "ai_comet", "name": "Comet", "x": 900, "y": 400, "heading": math.pi / 2, "cruise": 175, "wp": _DEFAULT_GRAPH["nearestIdx"](900, 400)},
    {"id": "a1", "key": "ai_boulder", "name": "Boulder", "x": 2950, "y": 700, "heading": math.pi, "cruise": 115, "wp": _DEFAULT_GRAPH["nearestIdx"](2950, 700)},
    {"id": "a2", "key": "ai_mosey", "name": "Mosey", "x": 2500, "y": 1800, "heading": -math.pi / 2, "cruise": 140, "wp": _DEFAULT_GRAPH["nearestIdx"](2500, 1800)},
    {"id": "a3", "key": "ai_ridge", "name": "Ridge", "x": 350, "y": 1200, "heading": 0, "cruise": 150, "wp": _DEFAULT_GRAPH["nearestIdx"](350, 1200)},
]


def _ldtk_ai_defs(spawns):
    """Spawn dicts from the traffic layer, ids "a" + file order (a0..aN)."""
    return [{"id": f"a{i}", **s} for i, s in enumerate(spawns)]


ROAD_SIZES = {"main": 100, "service": 70}  # mirrors js/world.js ROAD_SIZES


def _road_size_of(w, h):
    """Band width preset: 'service' (70) | 'main' (100) | 'custom' — mirrors
    js/world.js roadSizeOf(): either dimension matching a preset wins
    (a 70x430 driveway is 'service'), dict order gives 'main' precedence."""
    for name, size in ROAD_SIZES.items():
        if w == size or h == size:
            return name
    return "custom"


# Dirt road bands, mirroring js/world.js roadBands() (ring + driveways +
# fountain spurs). Used by the road-adhesion term in update_ai and by
# _snap_gate_lines to derive the gate lines. Built-in fallback; the .ldtk
# roads layer overrides it when it parses (see _course_ldtk). The first four
# entries MUST be the ring bands: update_ai reads the course's first four
# bands for adhesion and lane logic. Tuples are (px, py, w, h, name, pad) —
# the name/pad tail feeds the rim-mouth filter of the gate snap; the
# normalization below appends the size/dir tail the file parser produces
# (size derived from the geometry, dir 'auto') so Course.band_full has one
# shape on both paths.
_ROAD_BANDS_DEFAULT = [
    (300, 350, 2700, 100, "top", False),       # top ring road
    (300, 1750, 2700, 100, "bottom", False),   # bottom ring road
    (300, 350, 100, 1400, "left", False),      # left ring road
    (2900, 350, 100, 1400, "right", False),    # right ring road
    (1250, 450, 100, 350, "driveway", False),  # driveway: top road -> gas pump
    (1250, 780, 100, 90, "driveway", True),    # gas pump apron
    (1250, 1560, 100, 200, "driveway", False), # mechanic bay -> bottom road
    (2165, 450, 70, 430, "driveway", False),   # top road -> Burger Dog
    (1550, 450, 100, 640, "fountain", False),  # fountain spur (top)
    (1550, 1310, 100, 440, "fountain", False), # fountain spur (bottom)
    (1490, 1090, 220, 220, "fountain", False), # plaza band around the fountain
]
_ROAD_BANDS_DEFAULT = [
    tuple(b) + (_road_size_of(b[2], b[3]), "auto") for b in _ROAD_BANDS_DEFAULT
]


def _ldtk_road_bands(parsed):
    """Put the four ring bands (top, bottom, left, right) first, then every
    other band in file order, keeping the full (px, py, w, h, name, pad, size,
    dir) tuples: Course splits them into course.bands (the 4-tuple rects every
    consumer unpacks) and the name/pad tail _snap_gate_lines needs."""
    rings = ("top", "bottom", "left", "right")
    ring = [b for n in rings for b in parsed if b[4] == n]
    rest = [b for b in parsed if b[4] not in rings]
    return ring + rest


# ---- gate snap (mirror of js/gate-snap.js) ----
# Gate-line geometry derives from the gate point alone: the endpoints snap to
# the two white guide paths the road-line engine (js/roadlines.js) paints —
# the outer edge line (the rounded rect inset half a line width inside the
# road rim, corner radius 90) and the inner rim (50 px corner fillets, broken
# wherever a non-pad appendage covers a side with positive-length overlap —
# the mouths). The forward normal comes from the chord rule: the perpendicular
# pointing towards the next gate. _tick_race credits a car only when its
# relayed position crosses a line from behind to front WITHIN the line's span
# — the gate interior, not a radius around the point.
_SNAP_INSET = 1.5
_SNAP_OUTER_R = 90.0
_SNAP_FIL = 50.0


def _closest_on_seg(ax, ay, bx, by, px, py):
    dx, dy = bx - ax, by - ay
    len2 = dx * dx + dy * dy
    if len2 < 1e-18:
        return (ax, ay)
    t = ((px - ax) * dx + (py - ay) * dy) / len2
    t = max(0.0, min(1.0, t))
    return (ax + dx * t, ay + dy * t)


def _closest_on_arc(cx, cy, r, a0, a1, px, py):
    dx, dy = px - cx, py - cy
    if dx * dx + dy * dy < 1e-18:
        return (cx + math.cos(a0) * r, cy + math.sin(a0) * r)
    a = math.atan2(dy, dx)
    while a < a0:
        a += 2 * math.pi
    if a <= a1:
        return (cx + math.cos(a) * r, cy + math.sin(a) * r)
    e0 = (cx + math.cos(a0) * r, cy + math.sin(a0) * r)
    e1 = (cx + math.cos(a1) * r, cy + math.sin(a1) * r)
    d0 = (px - e0[0]) ** 2 + (py - e0[1]) ** 2
    d1 = (px - e1[0]) ** 2 + (py - e1[1]) ** 2
    return e0 if d0 <= d1 else e1


def _snap_outer_elements(bands):
    # bands[0] / bands[1] are the top / bottom ring bands: the outer path is
    # the same rounded rect main.js strokes (strokeRoundedRect)
    tx, ty, tw, _ = bands[0][:4]
    by, bh = bands[1][1], bands[1][3]
    x0, y0 = tx + _SNAP_INSET, ty + _SNAP_INSET
    w = tw - 2 * _SNAP_INSET
    h = by + bh - ty - 2 * _SNAP_INSET
    r = _SNAP_OUTER_R
    half = math.pi / 2
    return [
        ("seg", (x0 + r, y0), (x0 + w - r, y0)),
        ("arc", (x0 + w - r, y0 + r), r, -half, 0.0),
        ("seg", (x0 + w, y0 + r), (x0 + w, y0 + h - r)),
        ("arc", (x0 + w - r, y0 + h - r), r, 0.0, half),
        ("seg", (x0 + w - r, y0 + h), (x0 + r, y0 + h)),
        ("arc", (x0 + r, y0 + h - r), r, half, math.pi),
        ("seg", (x0, y0 + h - r), (x0, y0 + r)),
        ("arc", (x0 + r, y0 + r), r, math.pi, 1.5 * math.pi),
    ]


# The visible turnout strip's oriented box (ping-fc8c66) — mirror of
# rampStripBoxes() in js/world.js. Constants mirror js/textures.js
# drawRampPad (the baked 196x112 strip runs stubL 6 .. padR 190 along the
# angle axis and padT 6 .. padB 106 across it): hl = (190-6)/2, hw = (106-6)/2,
# centred (6+190)/2 - 130 = -32 px back from the pad entity along the axis
# (the texture's anchor is the pad body's centre). Hardcoded rather than read
# from a texture module, exactly like js/world.js.
def _ramp_strip_boxes(ramps):
    dx = (6 + 190) / 2 - 130   # -32: entity -> strip centre along the axis
    hl = (190 - 6) / 2         # 92
    hw = (106 - 6) / 2         # 50
    return [
        {
            "x": x + dx * math.cos(angle or 0.0),
            "y": y + dx * math.sin(angle or 0.0),
            "angle": angle or 0.0,
            "hl": hl,
            "hw": hw,
        }
        for x, y, angle in ramps
    ]


def _line_covered_by_box(line_coord, span_lo, span_hi, box, horiz):
    """Portion of the line {cross = line_coord, along in [span_lo, span_hi]}
    covered by an ORIENTED box {x, y, angle, hl, hw}, or None — op-for-op
    mirror of lineCoveredByBox() in js/roadlines.js (slab method: walk the
    line in its own parameter, clip each box axis's interval; a line axis
    parallel to a box axis is satisfied everywhere or nowhere on it).
    tools/check-parity.mjs diffs the resulting rim elements on both sides."""
    ca, sa = math.cos(box["angle"] or 0.0), math.sin(box["angle"] or 0.0)
    if horiz:
        dy = line_coord - box["y"]
        a_u, b_u = ca, dy * sa - box["x"] * ca
        a_v, b_v = -sa, box["x"] * sa + dy * ca
    else:
        dx = line_coord - box["x"]
        a_u, b_u = sa, dx * ca - box["y"] * sa
        a_v, b_v = ca, -dx * sa - box["y"] * ca
    lo, hi = span_lo, span_hi

    def clip(a, b, half):
        nonlocal lo, hi
        if abs(a) < 1e-9:           # parallel axis: satisfied everywhere or
            return abs(b) <= half   # nowhere (the JS EPS guard, op for op)
        t0, t1 = (-half - b) / a, (half - b) / a
        if t0 > t1:
            t0, t1 = t1, t0
        lo, hi = max(lo, t0), min(hi, t1)
        return True

    if not (clip(a_u, b_u, box["hl"]) and clip(a_v, b_v, box["hw"])):
        return None
    return (lo, hi) if hi - lo > 1e-9 else None


def _snap_rim_elements(bands, ramps=()):
    """The inner rim, mirroring js/roadlines.js exactly: four filleted sides,
    each broken wherever a non-pad appendage (bands[4:]) covers the side line
    with positive-length overlap (a MOUTH — the openings the white lines must
    not cross) — or wherever a ramp strip box (ramps, from _ramp_strip_boxes;
    ping-fc8c66) covers it. The old code only broke the top/bottom rims and filtered the
    mouth sources by name (driveway / fountain); the engine — and therefore
    this mirror — treats every non-pad appendage as a potential mouth, on all
    four sides. Element order matches the engine's (top segs, right segs,
    bottom segs, left segs, then the TR/BR/BL/TL arcs): _snap_closest's
    tie-breaks depend on scan order."""
    tx, ty, tw, th = bands[0][:4]   # top
    lx, ly, lw, lh = bands[2][:4]   # left
    rx = bands[3][0]                # right
    by, bh = bands[1][1], bands[1][3]  # bottom
    ix0, iy0, ix1, iy1 = lx + lw, ty + th, rx, by
    fil = _SNAP_FIL

    def mouths(horiz, coord, lo, hi):
        """Portions of the side line {coord, lo..hi} covered by the CLOSED
        rect of a non-pad appendage, as [(a, b), ...] sorted by start."""
        out = []
        for b in bands[4:]:
            bx, byy, bw, bh2, _name, pad = b[:6]
            if pad:
                continue
            if horiz:
                if not (byy <= coord <= byy + bh2):
                    continue
                a, c = max(lo, bx), min(hi, bx + bw)
            else:
                if not (bx <= coord <= bx + bw):
                    continue
                a, c = max(lo, byy), min(hi, byy + bh2)
            if c - a > 1e-9:
                out.append((a, c))
        # the ramp strip boxes cut the rims too (ping-fc8c66 — the §34
        # turnout mouths): same cut list, same sort, every side
        for box in ramps:
            cov = _line_covered_by_box(coord, lo, hi, box, horiz)
            if cov:
                out.append(cov)
        out.sort()
        return out

    def subtract(lo, hi, cuts):
        out, cur = [], lo
        for a, b in cuts:
            if b <= lo or a >= hi:
                continue
            a, b = max(a, lo), min(b, hi)
            if a > cur:
                out.append((cur, a))
            cur = max(cur, b)
        if cur < hi:
            out.append((cur, hi))
        return out

    elems = []
    for lo, hi in subtract(ix0 + fil, ix1 - fil, mouths(True, iy0, ix0, ix1)):
        elems.append(("seg", (lo, iy0), (hi, iy0)))
    for lo, hi in subtract(iy0 + fil, iy1 - fil, mouths(False, ix1, iy0, iy1)):
        elems.append(("seg", (ix1, lo), (ix1, hi)))
    for lo, hi in subtract(ix0 + fil, ix1 - fil, mouths(True, iy1, ix0, ix1)):
        elems.append(("seg", (lo, iy1), (hi, iy1)))
    for lo, hi in subtract(iy0 + fil, iy1 - fil, mouths(False, ix0, iy0, iy1)):
        elems.append(("seg", (ix0, lo), (ix0, hi)))
    elems.append(("arc", (ix1 - fil, iy0 + fil), fil, -math.pi / 2, 0.0))
    elems.append(("arc", (ix1 - fil, iy1 - fil), fil, 0.0, math.pi / 2))
    elems.append(("arc", (ix0 + fil, iy1 - fil), fil, math.pi / 2, math.pi))
    elems.append(("arc", (ix0 + fil, iy0 + fil), fil, math.pi, 1.5 * math.pi))
    return elems


def _snap_closest(elems, px, py):
    best, best_d = None, float("inf")
    for e in elems:
        if e[0] == "seg":
            q = _closest_on_seg(*e[1], *e[2], px, py)
        else:
            _, c, r, a0, a1 = e
            q = _closest_on_arc(c[0], c[1], r, a0, a1, px, py)
        d = (q[0] - px) ** 2 + (q[1] - py) ** 2
        if d < best_d:
            best_d, best = d, q
    return best


def _snap_gate_lines(gates, bands, ramps=()):
    """Derive every gate line from its point alone (mirror of js/gate-snap.js
    GateSnap.all). gates: [(x, y), ...] in race order; bands: the full
    (px, py, w, h, name, pad) tuples with the four ring bands first; ramps:
    the ramp strip boxes (_ramp_strip_boxes output — ping-fc8c66) that cut
    the rim endpoint 2 snaps to. Returns
    [(x1, y1, x2, y2, nx, ny), ...]: endpoint 1 on the outer edge line,
    endpoint 2 on the mouth-broken inner rim, (nx, ny) the unit forward
    normal (chord rule)."""
    outer = _snap_outer_elements(bands)
    rim = _snap_rim_elements(bands, ramps)
    n = len(gates)
    lines = []
    for i, (gx, gy) in enumerate(gates):
        o = _snap_closest(outer, gx, gy)
        r = _snap_closest(rim, gx, gy)
        lx, ly = r[0] - o[0], r[1] - o[1]
        # travel direction: towards the next gate, falling back to the
        # previous / next-next gates when a neighbour coincides, east when
        # every gate sits on one point
        tx = ty = None
        for k in (1, -1, 2, -2, 3, -3):
            ox, oy = gates[(i + k) % n]
            dx, dy = ox - gx, oy - gy
            if dx * dx + dy * dy > 1e-18:
                tx, ty = dx, dy
                break
        if tx is None:
            tx, ty = 1.0, 0.0
        nx, ny = -ly, lx
        if nx * tx + ny * ty < 0:
            nx, ny = -nx, -ny
        m = math.hypot(nx, ny) or 1.0
        lines.append((o[0], o[1], r[0], r[1], nx / m, ny / m))
    return lines


def _gate_posts(lines, band_full):
    """Derive the gantry posts (mirror of js/world.js gatePostsFor): one solid
    square post per line endpoint, pushed GATE_POST_R px radially AWAY from the
    ring's centre so the post's inner face sits exactly on the endpoint (the
    drivable road stays clear; the §50 physics port collides with them).
    lines: _snap_gate_lines output; band_full: the (px, py, w, h, name, ...)
    tuples — the ring bands are looked up by name, first match, exactly like
    the client's bands.find. Returns [(x, y), ...] in line order (endpoint 1
    then endpoint 2 per line); the client's GATE_POSTS carries the half-size
    r = GATE_POST_R on every post, a constant on both sides."""
    def band(name):
        for b in band_full:
            if b[4] == name:
                return b
        return None

    left, right = band("left"), band("right")
    top, bottom = band("top"), band("bottom")
    if not (left and right and top and bottom):
        return []
    cx = (left[0] + right[0] + right[2]) / 2
    cy = (top[1] + bottom[1] + bottom[3]) / 2
    posts = []
    for x1, y1, x2, y2, _nx, _ny in lines:
        for px, py in ((x1, y1), (x2, y2)):
            dx, dy = px - cx, py - cy
            m = math.hypot(dx, dy) or 1.0
            posts.append((px + dx / m * GATE_POST_R,
                          py + dy / m * GATE_POST_R))
    return posts


def _crossed_gate(line, x0, y0, x1, y1):
    """True when the segment (x0, y0)->(x1, y1) crosses `line` (a
    _snap_gate_lines entry) from behind to front WITHIN the line's span:
    the previous relayed position is strictly behind, the current one on or
    ahead (a teleport landing exactly on the line credits), and the crossing
    point lies on the finite segment — outside the span is off the road, not
    a pass."""
    lx1, ly1, lx2, ly2, nx, ny = line
    ex, ey = lx2 - lx1, ly2 - ly1
    if ex * ex + ey * ey < 1e-18:
        return False
    s0 = (x0 - lx1) * nx + (y0 - ly1) * ny
    s1 = (x1 - lx1) * nx + (y1 - ly1) * ny
    # strictly behind -> on or ahead, with real forward displacement: a car
    # that teleported onto the line (s1 == 0) credits, a car parked ON the
    # line (s0 == s1) does not. The epsilon covers the s=0 noise of a
    # diagonal line's midpoint (atan2/cos round to +-1e-14, not exactly 0)
    if s0 > 1e-9 or s1 < -1e-9 or s1 - s0 <= 1e-9:
        return False
    t = s0 / (s0 - s1)
    qx = x0 + (x1 - x0) * t
    qy = y0 + (y1 - y0) * t
    u = ((qx - lx1) * ex + (qy - ly1) * ey) / (ex * ex + ey * ey)
    return -1e-9 <= u <= 1.0 + 1e-9


def road_at(course, x, y):
    """True when (x, y) sits on one of the course's dirt bands (ring,
    driveways, plaza)."""
    return any(bx <= x <= bx + bw and by <= y <= by + bh
               for bx, by, bw, bh in course.bands)


def _ring_frame(course, x, y):
    """Nearest ring band (course.bands[:4]) and its traffic frame: the nearest
    centerline point, the canonical clockwise travel direction, and the
    distance to it. right = (-dir_y, dir_x) points at the ring's inside
    (clockwise loop + right-hand traffic), which is how the lane offsets are
    measured. Returns None when no ring band is near."""
    best, best_d, cx, cy = None, float("inf"), x, y
    for bx, by, bw, bh in course.bands[:4]:
        horiz = bw >= bh
        pcx = min(max(x, bx), bx + bw) if horiz else bx + bw / 2
        pcy = by + bh / 2 if horiz else min(max(y, by), by + bh)
        d = math.hypot(pcx - x, pcy - y)
        if d < best_d:
            best_d, best, cx, cy = d, (bx, by, bw, bh), pcx, pcy
    if best is None:
        return None
    bx, by, _bw, _bh = best
    horiz = _bw >= _bh
    dir_x = (1 if by < course.h / 2 else -1) if horiz else 0
    dir_y = 0 if horiz else (-1 if bx < course.w / 2 else 1)
    return best, cx, cy, dir_x, dir_y, best_d


# ---------------------------------------------------------------------------
# §61 the route IS the road: a dense centerline polyline derived at compile
# time from the four ring bands. Both parsers derive it from the same band
# list (server: _derive_route below; client: deriveRoute in js/roadgraph.js)
# — the course file format is unchanged and parity is automatic.
# tools/check-parity.mjs diffs the samples + the query probes on both sides.
# Uses ONLY _graph_wrap_angle + math: Course objects are built at import
# time (COURSE_BY_ID), before clamp/wrap_angle are defined lower in the file.
# ---------------------------------------------------------------------------


def _line_intersection(p0, p1, q0, q1):
    """Intersection of the INFINITE lines through p0-p1 and q0-q1, as the
    (t, u) parameters on each segment (p0 + t*(p1-p0) = q0 + u*(q1-q0)), or
    None when parallel. Bands overshoot the corner vertices by half the band
    width, so the true corner sits slightly past one band's end — the caller
    accepts t/u a little outside [0, 1] (the 80 px overshoot tolerance)."""
    rx, ry = p1[0] - p0[0], p1[1] - p0[1]
    sx, sy = q1[0] - q0[0], q1[1] - q0[1]
    denom = rx * sy - ry * sx
    if abs(denom) < 1e-9:
        return None
    t = ((q0[0] - p0[0]) * sy - (q0[1] - p0[1]) * sx) / denom
    u = ((q0[0] - p0[0]) * ry - (q0[1] - p0[1]) * rx) / denom
    return t, u


def _point_box_dist(px, py, box):
    """Distance from (px, py) to the oriented box {..., angle, hl, hw} — 0
    when inside. Slab method, same geometry as the ramp trigger in
    js/cars.js: project onto the box's long/short axes, clamp each axis's
    overshoot, hypot the two overshoots."""
    ca, sa = math.cos(box["angle"] or 0.0), math.sin(box["angle"] or 0.0)
    dx, dy = px - box["x"], py - box["y"]
    u = dx * ca + dy * sa          # along the strip's long axis
    v = -dx * sa + dy * ca         # across it
    du = max(abs(u) - box["hl"], 0.0)
    dv = max(abs(v) - box["hw"], 0.0)
    return math.hypot(du, dv)


class _Route:
    """The derived centerline route (§61): the road as an ordered polyline
    the patrol brain drives. Samples are dicts (x, y, s, kappa, commit,
    half, band) in traffic order: arc-length s px along the loop, per-sample
    curvature kappa (rad of heading change per px), the commit flag (ramp
    approach corridor — the cap reads it as kappa 0, §6.4 always-commit) and
    the band's lateral half-width at that sample (feeds _lane_off/_lane_range).

    Derived at compile time, NEVER stored: js/roadgraph.js deriveRoute mirrors
    this class op-for-op."""

    def __init__(self, samples, total):
        self.samples = samples
        self.total = total
        # segment table: (arc start, length, unit dir, anchor x/y). The
        # segments tile [0, total) exactly; the last one wraps onto the first
        self._segs = []
        n = len(samples)
        for i in range(n):
            a = samples[i]
            b = samples[(i + 1) % n]
            dx, dy = b["x"] - a["x"], b["y"] - a["y"]
            seglen = math.hypot(dx, dy)
            if seglen < 1e-9:
                raise ValueError("route: degenerate segment (duplicate samples)")
            self._segs.append((a["s"], seglen, dx / seglen, dy / seglen,
                               a["x"], a["y"]))
        # per-sample curvature: |heading change| over a 200 px central-
        # difference window centered on the sample. A 90-degree corner lands
        # inside the window of the corner sample AND of the sample 80 px
        # before it (its window still contains the full turn) — on Dust
        # Valley exactly 8 high-kappa samples, kappa = (pi/2)/200.
        for sm in samples:
            h0 = self._heading_at(sm["s"] - 100.0)
            h1 = self._heading_at(sm["s"] + 100.0)
            sm["kappa"] = abs(_graph_wrap_angle(h1 - h0)) / 200.0

    def _heading_at(self, s):
        """Route heading at arc length s (forward = (sin h, -cos h), the
        server's convention), mod-wrapped."""
        target = s % self.total
        for s0, seglen, ux, uy, _ax, _ay in self._segs:
            if (target - s0) % self.total < seglen:
                return math.atan2(ux, -uy)
        return math.atan2(1.0, 0.0)  # unreachable: segments tile the loop

    def project(self, x, y):
        """Nearest point on the route: {idx, s, lat, dist, half}. lat is the
        signed offset to the RIGHT of travel (right = (-dir_y, dir_x) — for a
        clockwise ring that is ring-inside on every band), the same convention
        as the old _ring_frame lane offsets. half is the band half-width at
        the segment start."""
        best = None
        n = len(self.samples)
        for i in range(n):
            a = self.samples[i]
            b = self.samples[(i + 1) % n]
            dx, dy = b["x"] - a["x"], b["y"] - a["y"]
            seglen = math.hypot(dx, dy)
            t = ((x - a["x"]) * dx + (y - a["y"]) * dy) / (seglen * seglen)
            t = max(0.0, min(1.0, t))
            fx = a["x"] + dx * t
            fy = a["y"] + dy * t
            d = math.hypot(x - fx, y - fy)
            if best is None or d < best["dist"]:
                ux, uy = dx / seglen, dy / seglen
                best = {
                    "idx": i,
                    "s": (a["s"] + seglen * t) % self.total,
                    "lat": (x - fx) * -uy + (y - fy) * ux,
                    "dist": d,
                    "half": a["half"],
                }
        return best

    def ahead(self, s, dist):
        """The route point dist px ahead of arc length s (walking the samples,
        wrapping) — the pure-pursuit steer point."""
        target = (s + dist) % self.total
        for s0, seglen, ux, uy, ax, ay in self._segs:
            rel = (target - s0) % self.total
            if rel < seglen:
                return ax + ux * rel, ay + uy * rel
        a = self.samples[0]
        return a["x"], a["y"]

    def seg_dir(self, idx):
        """Unit direction of segment idx (the one starting at samples[idx])."""
        a = self.samples[idx]
        b = self.samples[(idx + 1) % len(self.samples)]
        seglen = math.hypot(b["x"] - a["x"], b["y"] - a["y"])
        if seglen < 1e-9:
            return 1.0, 0.0
        return (b["x"] - a["x"]) / seglen, (b["y"] - a["y"]) / seglen

    def curv_cap(self, proj, speed, cruise):
        """§61 curvature speed cap: the sharpest kappa inside the brake window
        [s, s + speed*AI_CURV_BRAKE_T] sets vmax = MARGIN*OMEGA/kappa, eased
        linearly from cruise at the zone edge down to vmax at the corner (the
        old brake-zone shape, so deceleration stays gradual). Committed
        samples read as kappa 0 — the AI never brakes for a ramp (§6.4
        always-commit). Returns a multiplier on cruise in (0, 1]; 1.0 when
        nothing bends inside the window or the corner already fits the car's
        turning budget (vmax >= cruise)."""
        win = speed * AI_CURV_BRAKE_T
        best_k, best_d = 0.0, 0.0
        for sm in self.samples:
            d = (sm["s"] - proj["s"]) % self.total
            if d > win:
                continue
            k = 0.0 if sm["commit"] else sm["kappa"]
            if k > best_k:
                best_k, best_d = k, d
        if best_k <= 0.0:
            return 1.0
        vmax = AI_CURV_MARGIN * AI_CURV_OMEGA / best_k
        if vmax >= cruise:
            return 1.0
        t = clamp(best_d / win, 0.0, 1.0)
        return (vmax + (cruise - vmax) * t) / cruise


def _derive_route(bands4, world_w, world_h, ramps=(), cruises=()):
    """Derive the dense centerline route from the four ring bands (§61).

    Each band's centerline runs in its canonical traffic direction (the
    _ring_frame rule: top->east, bottom->west, left->north, right->south).
    The four lines are chained into the cycle starting at the top band: at
    each step the remaining band whose infinite-line intersection lies
    FURTHEST along the current band wins, accepting t_cur in [-0.001,
    1 + 80/len_a] and t_next in [-80/len_b, 1.001] — the 80 px overshoot
    tolerance, because the bands overshoot the corner vertices by half the
    band width. Each band's stretch then runs previous-corner ->
    next-corner, sampled every AI_ROUTE_S px FROM ITS START CORNER (the
    corner is the first sample of the stretch it opens; across a corner the
    spacing is the leftover — 80 px on Dust Valley, where every corner-to-
    corner length is 80 mod 120).

    Fails loudly (raise) on any geometric failure — the route IS the road:
    an unchainable ring or an unlandable ramp pad is a broken course, not a
    fallback (the graph validator's style, PLAN.md §61)."""
    # ---- directed centerlines: the _ring_frame traffic rule, per band ----
    lines = []
    for bx, by, bw, bh in bands4:
        if bw >= bh:
            y = by + bh / 2
            if by < world_h / 2:
                lines.append(((bx, y), (bx + bw, y)))    # top band: east
            else:
                lines.append(((bx + bw, y), (bx, y)))    # bottom band: west
        else:
            x = bx + bw / 2
            if bx < world_w / 2:
                lines.append(((x, by + bh), (x, by)))    # left band: north
            else:
                lines.append(((x, by), (x, by + bh)))    # right band: south

    # ---- chain the four lines into the cycle, starting at the top band ----
    start = None
    for i, (bx, by, bw, bh) in enumerate(bands4):
        if bw >= bh and (start is None or by < bands4[start][1]):
            start = i
    if start is None:
        raise ValueError("route: ring has no horizontal band to start from")
    order, used = [start], {start}
    over = 80.0
    while len(order) < 4:
        a0, a1 = lines[order[-1]]
        la = math.hypot(a1[0] - a0[0], a1[1] - a0[1])
        best = None
        for j in range(4):
            if j in used:
                continue
            b0, b1 = lines[j]
            lb = math.hypot(b1[0] - b0[0], b1[1] - b0[1])
            hit = _line_intersection(a0, a1, b0, b1)
            if hit is None:
                continue
            t_cur, t_next = hit
            if (-1e-3 <= t_cur <= 1 + over / la
                    and -over / lb <= t_next <= 1 + 1e-3):
                if best is None or t_cur > best[0]:
                    best = (t_cur, j)
        if best is None:
            raise ValueError(
                f"route: ring cannot be chained past band {order[-1]} "
                f"(no remaining band meets it ahead)")
        order.append(best[1])
        used.add(best[1])

    # ---- corners: band order[k]'s stretch runs corner[k-1] -> corner[k],
    # corner[k] = intersection of order[k]'s line with order[k+1]'s line ----
    corners = []
    for k in range(4):
        a0, a1 = lines[order[k]]
        b0, b1 = lines[order[(k + 1) % 4]]
        hit = _line_intersection(a0, a1, b0, b1)
        if hit is None:
            raise ValueError("route: parallel bands cannot form a ring")
        t = hit[0]
        corners.append((a0[0] + (a1[0] - a0[0]) * t,
                        a0[1] + (a1[1] - a0[1]) * t))

    # ---- sample every stretch from its start corner ----
    samples = []
    s_acc = 0.0
    for k in range(4):
        bi = order[k]
        bx, by, bw, bh = bands4[bi]
        half = (bh if bw >= bh else bw) / 2  # lateral half-width
        x0, y0 = corners[(k - 1) % 4]        # previous corner
        x1, y1 = corners[k]                  # next corner
        stretch = math.hypot(x1 - x0, y1 - y0)
        if stretch < 1e-9:
            raise ValueError(f"route: degenerate stretch on band {bi}")
        for j in range(int(stretch // AI_ROUTE_S) + 1):
            t = j * AI_ROUTE_S / stretch
            samples.append({
                "x": x0 + (x1 - x0) * t,
                "y": y0 + (y1 - y0) * t,
                "s": s_acc + j * AI_ROUTE_S,
                "half": half,
                "band": bi,
                "commit": False,
            })
        s_acc += stretch
    route = _Route(samples, s_acc)

    # ---- commit segments: ramp approach corridors (§6.4 always-commit). A
    # sample within (band half-width + AI_ROUTE_COMMIT_PAD) of a ramp strip
    # box is a commit segment — the cap reads it as kappa 0, so the AI never
    # brakes into a jump. Over-committing is the safe direction.
    boxes = _ramp_strip_boxes(ramps)
    if boxes:
        for sm in samples:
            pad = sm["half"] + AI_ROUTE_COMMIT_PAD
            sm["commit"] = any(
                _point_box_dist(sm["x"], sm["y"], box) <= pad
                for box in boxes)

    # ---- compile-time landing validation (§6.4): every ramp pad must launch
    # a car far enough to land on a DIFFERENT ring band's road. Ports the
    # client launch physics (js/cars.js:755-763 — momentum kick along the
    # heading, at least RAMPS_KICK_MIN; js/cars.js:613-617 — FLIGHT_DRAG
    # glide): closed form D = v0 * (1 - e^(-drag*T)) / drag, which matches
    # the client's per-frame drag-then-move loop to well under a pixel over
    # the flight. Speeds: every roster cruise at 100% and at the default-pace
    # scale ((AI_SPEED_DEFAULT/100) * AI_SPEED_REF / max_base_cruise, 1.6 on
    # Dust Valley) — the knob's extremes are a live user choice, not a course
    # defect (at 200% D ~ 1196 px lands every course off-route, so the full
    # 10-200% range is deliberately out of scope).
    kick_span = ((1.0 - math.exp(-AI_RAMP_DRAG * AI_RAMP_FLY_DUR))
                 / AI_RAMP_DRAG)
    max_base = max(cruises, default=0.0)
    pace = ((AI_SPEED_DEFAULT / 100.0) * AI_SPEED_REF / max_base
            if max_base > 0 else 1.0)
    for rx, ry, _rangle in ramps:
        # fly from the pad along the route direction at the pad: the nearest
        # sample's segment direction (a car on the route arrives pointing
        # that way — the client kicks along the heading, never re-aims)
        near = min(range(len(samples)),
                   key=lambda i: (samples[i]["x"] - rx) ** 2
                                 + (samples[i]["y"] - ry) ** 2)
        a = samples[near]
        b = samples[(near + 1) % len(samples)]
        seglen = math.hypot(b["x"] - a["x"], b["y"] - a["y"])
        ux = (b["x"] - a["x"]) / seglen if seglen else 1.0
        uy = (b["y"] - a["y"]) / seglen if seglen else 0.0
        for v in (c * s for c in cruises for s in (1.0, pace)):
            v0 = max(v * AI_RAMP_KICK_MULT, AI_RAMP_KICK_MIN)
            dist = v0 * kick_span
            lx = rx + ux * dist
            ly = ry + uy * dist
            if any(k != a["band"] and bx <= lx <= bx + bw
                   and by <= ly <= by + bh
                   for k, (bx, by, bw, bh) in enumerate(bands4)):
                continue
            raise ValueError(
                f"route: ramp at ({rx:.0f}, {ry:.0f}) lands off-road at "
                f"({lx:.0f}, {ly:.0f}) — unlandable pad")

    return route


# Built-in staging grid (§6.3): a 2x5 formation on the top road facing east
# (the race direction). Rows sit inside the road band (y 350..450), columns
# are 35 px apart so staged cars never overlap each other's collision radius.
# The whole formation sits BEHIND the start/finish band (x 1384..1416,
# centred on the G0 line at x 1400): the front column's nose stops ~20 px
# short of it, so staged cars line up before the line like a real grid instead
# of straddling it (the old columns at x 1435/1470 started the race past the
# line). A course normally DERIVES its grid from its own gate 0 + ring band
# (Course._derive_grid, PLAN.md §15); this is the fallback formation for a
# course whose gate 0 does not sit on a ring band.
_GRID_DEFAULT = [(1210 + 35 * col, row_y, math.pi / 2)
                 for row_y in (375, 425) for col in range(5)]

# Ten player spawn points spread around the loop, kept clear of the AI spawn
# spots. Hand-picked per course: no course file carries player spawns yet, so
# every course uses this built-in ring until the creator (PLAN.md §15 Phase 2)
# grows its own spawn placement.
_SPAWNS_DEFAULT = [
    (550, 400, math.pi / 2),
    (1300, 400, math.pi / 2),
    (2100, 400, math.pi / 2),
    (2950, 500, math.pi),
    (2950, 1000, math.pi),
    (2950, 1600, math.pi),
    (2000, 1800, -math.pi / 2),
    (1400, 1800, -math.pi / 2),
    (350, 1700, 0),
    (350, 600, 0),
]


class Course:
    """One registered course: its manifest entry + parsed geometry + everything
    derived from it (road graph, service errands, staging grid).

    Built once per course id and cached (ROOMS / get_room), so a room's second
    joiner reuses the same parse instead of re-reading the file. Every field
    mirrors a client world() constant — tools/check-parity.mjs diffs them
    against js/world.js. When the course file is missing, corrupt or partial,
    the built-in defaults stay in force field by field, exactly like the
    pre-registry single-course server did (and for the same reasons: a half-
    applied course whose routing disagrees between sides is worse than
    falling back)."""

    def __init__(self, entry: dict):
        self.id = str(entry["id"])
        self.name = str(entry.get("name") or self.id)
        self.author = str(entry.get("author") or "")
        self.file = str(entry["file"])
        try:
            # capped by the built-in 10-point player-spawn ring (every course
            # seats from _SPAWNS_DEFAULT), so a bigger `max` would only drop
            # the 11th+ joiner on a missing spawn point
            self.max_players = max(1, min(
                int(entry.get("max") or MAX_PLAYERS), len(_SPAWNS_DEFAULT)))
        except (TypeError, ValueError):
            self.max_players = MAX_PLAYERS

        # ---- geometry: the course file when it parses, built-in defaults
        # otherwise (source flags say which side won, for the parity dump)
        self.gates = _RACE_GATES_DEFAULT
        self.w, self.h, self.wall = WORLD_W, WORLD_H, WALL
        # band_full keeps the (px, py, w, h, name, pad, size, dir) tail the
        # gate snap's rim-mouth filter and the parity dump need; bands is the
        # (px, py, w, h) rect view every other consumer (road_at, _ring_frame,
        # update_ai) unpacks
        self.band_full = list(_ROAD_BANDS_DEFAULT)
        self.bands = [b[:4] for b in self.band_full]
        self.ai_defs = _AI_DEFS_DEFAULT
        self.fountain = (FOUNTAIN_X, FOUNTAIN_Y, FOUNTAIN_R)
        # The misc layer's Fountain basin (the bowl cars bounce off); the
        # client keeps its built-in (FOUNTAIN_X/Y, r 45) when the layer is
        # absent, so the same fallback applies here.
        self.basin = (FOUNTAIN_X, FOUNTAIN_Y, FOUNTAIN_BASIN_R)
        # (x, y, angle) triples — the §50 physics port launches and lands
        # cars off them; empty when the file carries no ramps layer.
        self.ramps = []
        # §50 server-side geometry for the player physics: the buildings,
        # services interact points and parked cars come from the file
        # UNCONDITIONALLY (the client's applyCourse overwrites them even
        # when the layers are absent, leaving empty lists / an empty dict),
        # so there is no fallback path and no source flag — a file without
        # the layers simply has an empty town on both sides.
        self.buildings = []
        self.interact = {}
        self.parked = []
        self.source = {"course": False, "bands": False,
                       "spawns": False, "ramps": False, "fountain": False}
        parsed = _course_ldtk(COURSES_DIR / self.file)
        if parsed:
            self.gates = list(parsed["gates"])
            self.w, self.h, self.wall = (parsed["w"], parsed["h"],
                                         parsed["wall"])
            self.source["course"] = True
            bands = parsed["bands"]
            spawns = parsed["spawns"]
            ramps = parsed["ramps"]
            fountain = parsed["fountain"]
            if bands:
                self.band_full = _ldtk_road_bands(bands)
                self.bands = [b[:4] for b in self.band_full]
                self.source["bands"] = True
            if spawns:
                self.ai_defs = _ldtk_ai_defs(spawns)
                self.source["spawns"] = True
            if ramps is not None:
                # the ramps layer was present (empty = a map with no ramps;
                # missing = an old file whose defaults stay in force)
                self.ramps = list(ramps)
                self.source["ramps"] = True
            if fountain:
                # take the parsed gate only when it is complete and its radius
                # coerces cleanly (the field may serialize as int or float);
                # any problem leaves the built-in plaza in force
                try:
                    fx, fy, fr = (int(fountain[0]), int(fountain[1]),
                                  int(float(fountain[2])))
                    self.fountain = (fx, fy, fr)
                    self.source["fountain"] = True
                except (TypeError, ValueError):
                    pass
            self.buildings = list(parsed["buildings"])
            self.interact = {k: dict(v) for k, v
                             in parsed["interact"].items()}
            self.parked = list(parsed["parked"])
            if parsed["basin"]:
                self.basin = tuple(parsed["basin"])
            print(f"[course] {self.file}: {len(self.gates)} gates, "
                  f"world {self.w}x{self.h}")

        # ---- derived: road graph (file's roadgraph layer when valid, the
        # built-in default otherwise), service errands, staging grid
        self.graph = _graph_compile(parsed["graph"]) if parsed and parsed["graph"] \
            else _DEFAULT_GRAPH
        self.graph_source = "file" if parsed and parsed["graph"] else "default"
        self.waypoints = [(n["x"], n["y"]) for n in self.graph["nodes"]]
        # §61 the route IS the road: the dense centerline route derived from
        # the ring bands (never stored — parity is automatic). Fails loudly
        # on an unchainable ring or an unlandable ramp pad: a course without
        # a valid route cannot boot (no fallback, PLAN.md §61).
        self.route = _derive_route(
            self.bands[:4], self.w, self.h, self.ramps,
            [float(d["cruise"]) for d in self.ai_defs])
        self.service = {
            "repair": _service_geometry(self, "repair"),
            "refuel": _service_geometry(self, "refuel"),
        }
        self.grid = self._derive_grid()
        # gate lines: each gate's line snapped to the white guide paths + the
        # forward normal _tick_race's crossing test credits with (mirror of
        # js/gate-snap.js — tools/check-parity.mjs diffs the two). The ramp
        # strip boxes cut the rim the lines snap to (ping-fc8c66), so they
        # ride along — same derivation as js/world.js's applyCourse.
        self.gate_lines = _snap_gate_lines(self.gates, self.band_full,
                                           _ramp_strip_boxes(self.ramps))
        # gantry posts: one solid post per line endpoint, radially outside the
        # ring (mirror of js/world.js gatePostsFor — check-parity diffs them)
        self.gate_posts = _gate_posts(self.gate_lines, self.band_full)
        # Player spawn points: no course file carries them yet (§15 Phase 2
        # grows its own placement), so every course uses the built-in ring.
        self.spawns = _SPAWNS_DEFAULT
        print(f"[course] {self.id}: road graph {self.graph_source}, "
              f"{len(self.graph['nodes'])} loop nodes, "
              f"{len(self.ai_defs)} AI spawns")

    def _derive_grid(self):
        """Staging grid (§6.3), derived from the course's own gate 0 + ring
        band (PLAN.md §15): two rows 25 px either side of the band's centreline
        (inside the 100 px band), five columns 35 px apart along the traffic
        direction BEHIND the start/finish line, the front column's nose ~20 px
        short of it so staged cars line up before the line instead of
        straddling it. Heading is the band's canonical clockwise travel
        direction in the §15 convention (forward = (sin h, -cos h)). Falls
        back to the built-in Dust Valley formation when gate 0 does not sit on
        a ring band."""
        gate = self.gates[0]
        frame = _ring_frame(self, gate[0], gate[1])
        if frame is None:
            return list(_GRID_DEFAULT)
        band, _cx, _cy, dir_x, dir_y, _dist = frame
        bx, by, bw, bh = band
        if bw >= bh:  # horizontal ring road: travel along x, rows across y
            if not (bx <= gate[0] <= bx + bw and by <= gate[1] <= by + bh):
                return list(_GRID_DEFAULT)
            along, centre = gate[0], by + bh / 2
        else:
            if not (by <= gate[1] <= by + bh and bx <= gate[0] <= bx + bw):
                return list(_GRID_DEFAULT)
            along, centre = gate[1], bx + bw / 2
        # front column 50 px short of the line, then one column back per slot
        cols = [along - 50 - 35 * j for j in (4, 3, 2, 1, 0)]
        heading = math.atan2(dir_x, -dir_y)
        return [(x, y, heading) for y in (centre - 25, centre + 25)
                for x in cols]


# ---------------------------------------------------------------- course registry
# assets/courses/: one .ldtk per course + a courses.json manifest
# ({courses: [{id, name, author, file, preview, max?}]}). The manifest is the
# join form's map list (client fetches it too) and the room table's key set;
# an unknown course id is refused at join.
#
# Tests spin probe servers (editor / course-boot) against a PRIVATE courses
# dir via the COURSES_DIR env override, so their publishes can't race the
# shared on-disk manifest while other specs read it. A private dir starts
# empty, so it is seeded with the built-in course to behave exactly like the
# default registry: manifest listing dust-valley + the .ldtk on disk.
COURSES_DIR = Path(os.environ.get("COURSES_DIR") or BASE / "assets" / "courses")

# Best-lap records (§19): one small JSON file next to the manifest in the
# courses dir — {"<course>:<carKey>": {"ms": int, "name": str}}. The server is
# the timing authority, so the record it broadcasts is the one that counts;
# the file makes it survive restarts. Probe servers run against a private
# COURSES_DIR and get their own clean slate, exactly like the manifest.
RECORDS_FILE = COURSES_DIR / "records.json"
# §59 race laps: the per-course race totals the fountain's LAPS item chooses —
# {"<course id>": int}, one entry per course that has ever been cycled. Like
# records.json this lives beside the manifest so a probe server's private
# COURSES_DIR gets its own clean slate.
LAPS_FILE = COURSES_DIR / "laps.json"

# §56 time attack: the per-course top-4 boards — {"<course id>": {"board":
# [{"ms", "name", "splits"?}, ...]}}. Same clean-slate rule: it lives beside
# the manifest so a probe server's private COURSES_DIR gets its own.
TIMEATTACKS_FILE = COURSES_DIR / "timeattacks.json"

BUILTIN_COURSES = [{"id": "dust-valley", "name": "Dust Valley",
                    "author": "Lightning Racer", "file": "dust-valley.ldtk",
                    "preview": "#d4a56a", "max": MAX_PLAYERS}]


def _seed_courses_dir():
    if COURSES_DIR == BASE / "assets" / "courses":
        return
    src = BASE / "assets" / "courses"
    COURSES_DIR.mkdir(parents=True, exist_ok=True)
    manifest = COURSES_DIR / "courses.json"
    if not manifest.exists():
        manifest.write_text(
            json.dumps({"courses": BUILTIN_COURSES}, indent=2) + "\n", "utf-8")
    for entry in BUILTIN_COURSES:
        dst = COURSES_DIR / entry["file"]
        src_file = src / entry["file"]
        if not dst.exists() and src_file.exists():
            dst.write_bytes(src_file.read_bytes())


def _load_manifest():
    """Registry entries from courses.json. A missing/unreadable manifest
    degrades to the single built-in dust-valley entry (the old one-course
    server) rather than refusing every join."""
    try:
        raw = json.loads((COURSES_DIR / "courses.json").read_text("utf-8"))
        entries = [e for e in raw.get("courses", [])
                   if isinstance(e, dict) and e.get("id") and e.get("file")]
        if entries:
            return entries
        print("[courses] manifest lists no courses, using built-in "
              "dust-valley", flush=True)
    except (OSError, ValueError) as exc:
        print(f"[courses] manifest unusable, using built-in dust-valley: "
              f"{exc}", flush=True)
    return [dict(e) for e in BUILTIN_COURSES]


_seed_courses_dir()
COURSES = _load_manifest()
COURSE_BY_ID = {c["id"]: Course(c) for c in COURSES}


# ---- best-lap records (§19) ----

def _load_bestlaps() -> dict:
    """records.json -> {key: {"ms", "name"}}. A missing/unreadable/corrupt
    file simply means no records yet (first run), never a dead server."""
    try:
        raw = json.loads(RECORDS_FILE.read_text("utf-8"))
    except (OSError, ValueError):
        return {}
    out = {}
    if isinstance(raw, dict):
        for key, rec in raw.items():
            if (isinstance(key, str) and isinstance(rec, dict)
                    and isinstance(rec.get("ms"), (int, float))
                    and not isinstance(rec.get("ms"), bool)
                    and rec["ms"] > 0):
                out[key] = {"ms": int(rec["ms"]),
                            "name": str(rec.get("name") or "")}
    return out


def _save_bestlaps():
    """Atomic rewrite: the temp file lands next to the real one so the flush
    is a same-directory rename (no torn file on a crash)."""
    tmp = RECORDS_FILE.with_suffix(".tmp")
    try:
        tmp.write_text(json.dumps(BESTLAPS, indent=2) + "\n", "utf-8")
        tmp.replace(RECORDS_FILE)
    except OSError as exc:
        print(f"[records] best-lap file not saved: {exc}", flush=True)


BESTLAPS: dict[str, dict] = _load_bestlaps()


# ---- time-attack boards (§56) ----

def _load_timeattacks() -> dict:
    """timeattacks.json -> {course id: {"board": [{ms, name, splits?}, ...]}}.
    A missing/unreadable/corrupt file simply means no records yet (first run),
    never a dead server. Entries with a missing/non-positive ms are dropped,
    boards sort fastest-first and trim to the 4-cap, and splits survive on #1
    only — the one place the delta reference is ever read from."""
    try:
        raw = json.loads(TIMEATTACKS_FILE.read_text("utf-8"))
    except (OSError, ValueError):
        return {}
    out = {}
    if isinstance(raw, dict):
        for key, val in raw.items():
            if not isinstance(key, str) or not isinstance(val, dict):
                continue
            board = []
            for entry in val.get("board") or []:
                if (not isinstance(entry, dict)
                        or not isinstance(entry.get("ms"), (int, float))
                        or isinstance(entry.get("ms"), bool)
                        or entry["ms"] <= 0):
                    continue
                row = {"ms": int(entry["ms"]),
                       "name": str(entry.get("name") or "")}
                splits = entry.get("splits")
                if (isinstance(splits, list) and splits
                        and all(isinstance(s, (int, float))
                                and not isinstance(s, bool) and s > 0
                                for s in splits)):
                    row["splits"] = [int(s) for s in splits]
                board.append(row)
            board.sort(key=lambda r: r["ms"])
            del board[4:]
            for i, row in enumerate(board):
                if i > 0:
                    row.pop("splits", None)
            if board:
                out[key] = {"board": board}
    return out


def _save_timeattacks():
    """Atomic rewrite, same temp-and-rename contract as records.json."""
    tmp = TIMEATTACKS_FILE.with_suffix(".tmp")
    try:
        tmp.write_text(json.dumps(TIMEATTACKS, indent=2) + "\n", "utf-8")
        tmp.replace(TIMEATTACKS_FILE)
    except OSError as exc:
        print(f"[timeattack] board file not saved: {exc}", flush=True)


TIMEATTACKS: dict[str, dict] = _load_timeattacks()


# ---- race laps (§59) ----

def _load_laps() -> dict:
    """laps.json -> {course id: race total}. A missing/unreadable/corrupt file
    simply means no course has been cycled yet (the default LAPS stands), and
    a value outside LAPS_CHOICES is dropped for the same reason — a bad file
    must never brick a room."""
    try:
        raw = json.loads(LAPS_FILE.read_text("utf-8"))
    except (OSError, ValueError):
        return {}
    out = {}
    if isinstance(raw, dict):
        for key, val in raw.items():
            if (isinstance(key, str) and isinstance(val, int)
                    and not isinstance(val, bool) and val in LAPS_CHOICES):
                out[key] = val
    return out


def _save_laps():
    """Atomic rewrite, same temp-and-rename contract as records.json."""
    tmp = LAPS_FILE.with_suffix(".tmp")
    try:
        tmp.write_text(json.dumps(LAPS_BY_COURSE, indent=2) + "\n", "utf-8")
        tmp.replace(LAPS_FILE)
    except OSError as exc:
        print(f"[laps] laps file not saved: {exc}", flush=True)


LAPS_BY_COURSE: dict[str, int] = _load_laps()
# Lazy room cache: course id -> Game, built on first join (get_room). Rooms
# outlive empty lobbies so AI traffic keeps patrolling between sessions.
ROOMS: dict[str, "Game"] = {}

# Set by start_background from create_app(dev=...): copied onto every room as
# it is built, enabling the {t:'aidev'} probe hook (see handle_aidev).
DEV_MODE = False

# Server admin (§16): one global password. ADMIN_PASSWORD overrides; unset
# (the default) generates a random one at boot that main() prints to the
# console; explicitly blank (''/'   ') disables the surface entirely —
# admin_login then always answers "admin disabled". Either way no password
# ever reaches the client bundle. Per-connection only: a reconnect re-enters
# the password (no token storage).
_env_admin = os.environ.get("ADMIN_PASSWORD")
if _env_admin is None:
    ADMIN_PASSWORD = secrets.token_hex(4)
    ADMIN_PASSWORD_GENERATED = True
elif _env_admin.strip():
    ADMIN_PASSWORD = _env_admin.strip()
    ADMIN_PASSWORD_GENERATED = False
else:
    ADMIN_PASSWORD = None
    ADMIN_PASSWORD_GENERATED = False
ADMIN_MAX_STRIKES = 5


VALID_CARS = frozenset(_c["key"] for _c in _ROSTER_MANIFEST)
# §52: display names for the marshal's swap note ("swapped your car to
# Blaze") — same manifest the validation set is derived from
_CAR_NAMES = {c["key"]: c.get("name", c["key"]) for c in _ROSTER_MANIFEST}


def clamp(value: float, low: float, high: float) -> float:
    return low if value < low else high if value > high else value


def wrap_angle(angle: float) -> float:
    while angle > math.pi:
        angle -= math.tau
    while angle < -math.pi:
        angle += math.tau
    return angle


def number(value, default: float = 0.0) -> float:
    try:
        result = float(value)
    except (TypeError, ValueError):
        return default
    return result if math.isfinite(result) else default


def sanitize_name(raw) -> str:
    if not isinstance(raw, str):
        raw = ""
    name = "".join(ch for ch in raw if ch.isprintable())
    name = re.sub(r"\s+", " ", name).strip()
    return name[:16].strip() or "Driver"


def unique_name(name: str, used: set[str]) -> str:
    if name.lower() not in used:
        return name
    base = name[:13].rstrip()
    suffix = 2
    while True:
        candidate = f"{base} {suffix}"[:16].rstrip()
        if candidate.lower() not in used:
            return candidate
        suffix += 1


def compact(obj) -> str:
    return json.dumps(obj, separators=(",", ":"))


def crash_car_key(car) -> str:
    """Map AI car keys onto the player car voice used by the client."""
    key = str(car or "car_comet")
    if key.startswith("ai_"):
        key = "car_" + key[3:]
    return key if key in VALID_CARS else "car_comet"


class Player:
    __slots__ = (
        "id", "name", "car", "slot", "ws", "x", "y", "heading", "vx", "vy",
        "joined", "bump_ready", "hit_ready", "sk", "sl", "dmg", "ab", "fly",
        "pos", "gate", "lap", "fin", "ft", "arrived", "last_gate_at",
        "px", "py",
        # admin-teleport hop flag: the mirror skips its px/py reset for one
        # tick after a teleport so _tick_race's crossing segment spans the
        # jump (see _mirror_sim_to_players)
        "tp_pending",
        # §19 best laps: lap clock origin, per-race lap times (ms), PB flag
        "lap_at", "laps", "pb",
        # §56 time attack: run start (0.0 = no run), cumulative checkpoint ms
        # this run, and the armed flag for the gate-0 line start
        "ta_start", "ta_splits", "ta_awaiting_line",
        # server admin (§16): the connection is marked admin by a correct
        # admin_login; strikes count wrong passwords toward the rate limit
        "admin", "admin_strikes",
        # client-relayed gauges for the marshal dock (PLAN.md §16): fuel and
        # boost live in the client roster, the server only mirrors them
        "fuel", "boost",
        # §50: HUD prompt mirrored from the sim's scene.huds[seat]['prompt']
        "prompt",
        # §50: sim-mirrored HUD state for the owning client's local seat
        # (speedometer + engine audio read speed/terrain; the fountain-menu
        # panel opens from fm/fm_hint; the ability dial drains ac; boost
        # flames trail while ba is up)
        "speed", "terrain", "fm", "fm_hint", "ability_cd", "boost_active",
        # §58 car scheme: the seat's paintway overlay — a baked ai_* texture
        # key or None (STOCK). The sim cycles it from scheme presses at the
        # shop; the mirror copies it back for the snapshot's sc field
        "scheme",
    )

    def __init__(self, player_id: str, name: str, car: str, slot: int, ws,
                 course: Course, scheme=None):
        self.id = player_id
        self.name = name
        self.car = car
        # §58: the seat's paintway overlay (a baked ai_* key or None = STOCK)
        self.scheme = scheme
        self.slot = slot
        self.ws = ws
        self.x, self.y, self.heading = course.spawns[slot]
        self.vx = 0.0
        self.vy = 0.0
        self.joined = False
        self.bump_ready = 0.0
        self.hit_ready = 0.0
        # client-relayed cosmetic state for network particles (PLAN.md §5):
        # sk = drifting/handbrake-slipping flag, dmg = damage 0..1
        self.sk = False
        # §50: sim-mirrored slide flag — the slide's own state (cars.js's
        # `sliding`, which sk only covers as a superset), mirrored for the
        # probe's direct parity assertion and any future slide presentation
        self.sl = False
        self.dmg = 0.0
        # marshal dock (§16): fuel / boost mirrors relayed from the client
        # (the roster is authoritative); admin flag + wrong-password strikes
        self.fuel = 1.0
        self.boost = 0.0
        self.admin = False
        self.admin_strikes = 0
        # ability flag (§6.6): 1 while an ability effect is active — the tag
        # logic refuses swaps involving a charging Boulder
        self.ab = False
        # corner-jump ramp flight flag (§6.4): 1 while the client says the car
        # is airborne (ramp launch or flight ability) — a pure visual relay
        # for remote cars plus the phasing exemption below
        self.fly = False
        # fountain mode state (§6.2-6.5), refreshed every tick while racing
        self.pos = 0          # live race position (1-based), 0 when not racing
        self.gate = 0         # index of the next gate to pass
        self.lap = 1          # current lap (1-based)
        self.fin = False      # finished the race
        self.ft = 0.0         # finish time, seconds since GO
        self.arrived = False  # staging: reached the assigned slot
        self.last_gate_at = 0.0  # anti-teleport sanity between gate passes
        # §50: sim-mirrored HUD state (see __slots__ comment)
        self.speed = 0.0
        self.terrain = "road"
        self.fm = False
        self.fm_hint = ""
        self.ability_cd = 0.0
        self.boost_active = False
        # §19 best laps: monotonic time the current lap began (set at GO),
        # completed lap times in ms this race, and the flag the results
        # panel's PB! marker reads (a record was set during this race)
        self.lap_at = 0.0
        self.laps = []
        self.pb = False
        # §56 time attack: GO arms ta_awaiting_line; the first gate-0 crossing
        # (seconds after GO — the grid sits behind the line) sets ta_start and
        # starts run 1. Later laps: the finish-line crossing ends the live run
        # and starts the next one. ta_start 0.0 = no run.
        self.ta_start = 0.0
        self.ta_splits = []
        self.ta_awaiting_line = False
        # last relayed position: _tick_race credits a gate only when the
        # (px, py) -> (x, y) segment crosses the gate line from behind —
        # the gate interior, not a radius around the gate point
        self.px, self.py = self.x, self.y
        # the admin teleport handler sets this: the mirror skips the px/py
        # reset for exactly one tick so the crossing segment spans the
        # teleport hop instead of collapsing to a point before _tick_race
        # ever measures it
        self.tp_pending = False
        # §50: HUD prompt mirrored from the sim's scene.huds[seat]['prompt']
        self.prompt = ""

    def public(self):
        return {
            "id": self.id,
            "name": self.name,
            "car": self.car,
            "x": round(self.x, 1),
            "y": round(self.y, 1),
            "heading": round(self.heading, 3),
            "sk": 1 if self.sk else 0,
            "sl": 1 if self.sl else 0,
            "dmg": round(self.dmg, 2),
            "ab": 1 if self.ab else 0,
            "fly": 1 if self.fly else 0,
            # marshal dock gauges (§16): client-relayed fuel / boost mirrors
            # (fuel isn't a secret — the roster shows it to every player)
            "fu": round(self.fuel, 2),
            "bs": round(self.boost, 2),
            # race view for the owning client's HUD (POS / LAP) — harmless
            # zeroes for everyone else
            "pos": self.pos,
            "gate": self.gate,
            "lap": self.lap,
            "fin": 1 if self.fin else 0,
            "ft": round(self.ft, 2),
            # §50: HUD prompt mirrored from the sim's scene.huds[seat]['prompt']
            "prompt": self.prompt,
            # §50: sim-mirrored HUD state for the owning client
            "speed": round(self.speed, 1),
            "terrain": self.terrain,
            "fm": 1 if self.fm else 0,
            "fm_hint": self.fm_hint,
            "ac": round(self.ability_cd, 2),
            "ba": 1 if self.boost_active else 0,
            # §58: the seat's paintway overlay (null = STOCK) — the client
            # renders it as the car's sprite texture (own seat + proxies)
            "sc": self.scheme,
        }


class Game:
    """One course's room: its own player roster, AI traffic and fountain-mode
    state, all bound to one Course's geometry. Rooms are built lazily by
    get_room on first join and ticked together by rooms_tick_loop."""

    def __init__(self, course: Course):
        self.course = course
        self.max_players = course.max_players
        self.players: dict[str, Player] = {}
        self.ai = []
        # §50: the server is the sole simulation authority for player cars.
        # Each room imports its own tools/sim.py module instance (unique name
        # keyed by course id) so build_scene's global writes don't leak across
        # rooms. The sim runs at TICK_HZ; clients send inputs (~60 Hz) and
        # render interpolated snapshots — no local prediction.
        self.simmod = self._load_sim(course.id)
        self.sim_scene = None  # built in _init_sim_scene() on first join
        self.sim_locals: dict[int, "simmod.Local"] = {}  # seat -> sim Local
        # MCP debug surface (MCP-DEBUG-PLAN.md): ring buffers + audit, bound
        # lazily by race_debug.attach (get_room wires it on room creation)
        self.debug = None
        # copied from DEV_MODE by get_room when the room is built: enables
        # the {t:'aidev'} probe hook (see handle_aidev)
        self.dev = False
        # Traffic pace knob (§35): % of the fastest player car's top speed the
        # AI traffic rides at — see _ai_cruise / AI_SPEED_REF. Room-wide, live
        # adjustable via the marshal dock (admin cmd ai_speed).
        self.ai_speed_pct = AI_SPEED_DEFAULT
        # the fastest base cruise across this room's AiSpawns (an .ldtk can
        # override the built-in 115..175 spread): the reference the pct is
        # scaled against, so the FASTEST traffic car hits exactly
        # pct% * AI_SPEED_REF px/s at any setting.
        self._ai_max_base = max((float(d["cruise"]) for d in course.ai_defs),
                                default=0.0)
        for definition in course.ai_defs:
            ai = dict(definition)
            # cars v2: roll this car's traffic scheme at room start — the
            # canonical key bakes scheme A, the _<label> key scheme B (see
            # _AI_SCHEMES). The rolled key rides ai_public() so the client
            # renders that scheme's sprite; physics/fuel resolve it back.
            _schemes = _AI_SCHEMES.get(ai["key"])
            if _schemes:
                ai["key"] = random.choice(_schemes)
            # Lane-indexed following (Phase A): the spawn's lane width follows
            # the ring band it sits on — a service-road spawn gets the
            # proportionate lane, not the main-road 26 px (update_ai keeps it
            # per-band while driving; this only picks the starting lane).
            spawn_fr = _ring_frame(self.course, float(ai["x"]), float(ai["y"]))
            if spawn_fr is None:
                spawn_lane_off = AI_LANE_OFF
            else:
                _sbw, _sbh = spawn_fr[0][2], spawn_fr[0][3]
                spawn_lane_off = _lane_off((_sbh if _sbw >= _sbh else _sbw) / 2)
            ai.update({
                "x": float(ai["x"]),
                "y": float(ai["y"]),
                "heading": float(ai["heading"]),
                "speed": float(ai["cruise"]) * 0.8 * self._ai_speed_scale(),
                "vx": 0.0,
                "vy": 0.0,
                # cannon knock impulse (the blast-event drain adds to it,
                # update_ai applies + decays it — vx/vy are recomputed from
                # heading every tick, so a plain impulse there would be
                # overwritten)
                "kx": 0.0,
                "ky": 0.0,
                # §26 gust blow-away: one-shot "touched the cloud" flag,
                # re-arms when the car leaves the corridor or the last window
                # closes (update_ai)
                "gustBlown": False,
                # Boulder spin-out (§6.6): seconds left of the whip + direction
                "spin": 0.0,
                "spin_dir": 1,
                "baseCruise": float(ai["cruise"]),
                "damage": 0.0,
                # errand fuel (§6 parity with trafficbrain.js): burns while
                # the car is mobile, the pump tops it back up
                "fuel": 1.0,
                "hit_ready": 0.0,
                # service errand state: None, or {"kind": "refuel"|
                # "repair", "phase", "route", "i", ...} — driven by the
                # errand block in update_ai
                "service": None,
                # Lane-indexed following (Phase A): preferred lateral lane,
                # signed in the ring band's traffic frame (+ = right of
                # travel = ring-inside). Cars start spread across the two
                # lanes; the pass logic in update_ai moves them as needed.
                "laneTarget": (spawn_lane_off if len(self.ai) % 2 == 0
                               else -spawn_lane_off),
                "laneTimer": 0.0,
            })
            # §37: the stored cruise is the SCALED ceiling from the spawn —
            # update_ai eases ai['speed'] toward it every tick, so leaving the
            # raw base value here would drag the whole room down to the raw
            # spread no matter what the dock's pace knob says
            ai["cruise"] = self._ai_cruise(ai)
            self.ai.append(ai)
        self.next_id = 1
        self.used_slots: set[int] = set()
        self.pairs: dict[str, dict[str, float]] = {}
        self.crash_queue: list[tuple[float, float, float, str]] = []

        # ---- fountain plaza mode state (§6.2-6.5, §14) ----
        # None | 'race' | 'tag' | 'dance'; phase: stage / countdown / racing
        # (dance goes straight to 'racing' — no staging, no laps)
        self.mode: str | None = None
        self.mode_phase: str | None = None
        self.mode_at = 0.0          # monotonic time the mode started
        self.stage_slots: dict[str, int] = {}   # player id -> grid index
        self.stage_deadline = 0.0   # 20 s to fill the grid, then countdown
        self.countdown_end = 0.0    # monotonic time of GO
        self.countdown_shown = 0    # last integer broadcast (anti-dup)
        self.go_at = 0.0            # monotonic time of GO (finish times)
        self.results_at = 0.0       # when the results popup closes
        self.it: str | None = None  # tag mode: the player holding "IT"
        # §59 race laps: this room's race total, cycled by the fountain's LAPS
        # item and persisted per course (laps.json). Starts from the stored
        # choice or the default 3; the finish gate reads it, not the constant.
        self.race_laps: int = LAPS_BY_COURSE.get(self.course.id, LAPS)
        # hit-based tag arbitration (§6.5): the runner id of the latest
        # physical IT hit, awaiting arbitration in _tick_tag, plus a per-pair
        # cooldown that stops a sustained contact from flip-flopping the role
        self.tag_hit: str | None = None
        self.tag_pair_cd: dict[str, float] = {}  # "a|b" -> swap cooldown expiry

    # ------------------------------------------------------ §50 sim integration

    def _load_sim(self, course_id: str):
        """Import tools/sim.py as a room-local module. Each room gets its own
        module instance so build_scene's global writes (STEER_SENS merge, scene
        state) don't leak across rooms. The module has a __main__ guard so
        importlib won't run the parity driver."""
        sim_path = (BASE / "tools" / "sim.py").resolve()
        mod_name = f"_sim_room_{course_id}"
        spec = importlib.util.spec_from_file_location(mod_name, sim_path)
        if spec is None or spec.loader is None:
            raise RuntimeError(f"cannot load sim.py from {sim_path}")
        mod = importlib.util.module_from_spec(spec)
        sys.modules[mod_name] = mod
        spec.loader.exec_module(mod)
        return mod

    def _build_sim_scene(self):
        """Build the sim Scene from the course geometry. Called lazily on
        first join so the room can spawn players immediately."""
        sim = self.simmod
        course = self.course
        # geometry injection: match tools/simharness.mjs schema
        geometry = {
            "world_w": course.w,
            "world_h": course.h,
            "wall": course.wall,
            "bands": [
                [b[0], b[1], b[2], b[3], b[4] if len(b) > 4 else None,
                 b[5] if len(b) > 5 else 0.0]
                for b in course.band_full[:6]
            ],
            "ramps": [
                [r[0], r[1], r[2]]
                for r in course.ramps
            ],
            "buildings": [
                [bld["x"], bld["y"], bld["w"], bld["h"],
                 bld.get("label"), bld.get("key"),
                 bld.get("refuel", False), bld.get("repair", False),
                 bld.get("food", False)]
                for bld in course.buildings
            ],
            "interact": {
                k: [v["x"], v["y"], v["r"], v.get("label")]
                for k, v in course.interact.items()
            },
            "parked": [
                [p["x"], p["y"], p["rotation"], p["key"]]
                for p in course.parked
            ],
            "basin": list(course.basin),
            "posts": [
                [x, y, GATE_POST_R]
                for x, y in course.gate_posts
            ],
        }
        # roster injection: null out boostRegen for cars that don't have it
        # (roster.json has boulder=15, mosey=18; client omits → 25 s;
        # sim None → 25 s)
        roster = []
        for spec in _ROSTER_MANIFEST:
            entry = {
                "key": spec["key"],
                "name": spec["name"],
                "maxSpeed": spec["maxSpeed"],
                "accel": spec["accel"],
                "grip": spec["grip"],
                "turn": spec["turn"],
                "fuelDrain": spec["fuelDrain"],
                "damageMult": spec["damageMult"],
                "sandSpeed": spec["sandSpeed"],
                "sandGrip": spec["sandGrip"],
                "ability": spec["ability"],
                "boostRegen": spec.get("boostRegen"),  # None if absent
            }
            roster.append(entry)
        # seats: one per potential player slot (max_players)
        seats = [
            {"seat": i, "carIndex": 0}
            for i in range(self.max_players)
        ]
        data = {
            "geometry": geometry,
            "roster": roster,
            "seats": seats,
        }
        scene = sim.build_scene(data)
        # §50: the server keeps the roster SPECS (dicts) on the scene —
        # Local() consumes them to build each seat's Car list, and
        # _sim_car_index maps a car key to its seat index (spec['key'])
        scene.roster = roster
        # the live AI list rides along (ping-2856a6): update_projectiles
        # hit-tests shells against it. self.ai is only ever created once and
        # appended to, so this reference stays live for the room's lifetime;
        # offline/parity scenes never see it (Scene defaults to [])
        scene.aiCars = self.ai
        # override sim defaults that the server must set each tick
        scene.state["multiplayer"] = True
        # ONE dict per seat, NOT N references to one: `* n` would alias, the
        # sim writes each seat's prompt through huds[seat], and every seat's
        # row would mirror the last writer's string (ping-182a7f — watching
        # someone refuel showed their prompt on every screen). The comprehension
        # is the tools/sim.py:391 offline shape.
        scene.huds = [{"prompt": ""} for _ in range(self.max_players)]
        scene.modeInfo = None
        scene.onlineCount = 0
        return scene

    def _init_sim_scene(self):
        """Build the sim scene and set up the player→sim-Local map. Called
        lazily on first join."""
        if self.sim_scene is not None:
            return
        self.sim_scene = self._build_sim_scene()
        # build_scene pre-created one Local per seat (carIndex 0, sim-default
        # spawns); the server manages its own Locals below — drop the
        # pre-made ones so the sim only ever steps the seats it owns
        self.sim_scene.locals = []
        # pre-create sim Locals for each potential seat (they'll be populated
        # when players join)
        for i in range(self.max_players):
            loc = self.simmod.Local(i, self.sim_scene.roster)
            # override spawn from course.spawns[slot] (sim Player() defaults
            # to seat0 x=500/seat1 x=560, y=400; server uses course grid)
            if i < len(self.course.grid):
                gx, gy, gh = self.course.grid[i]
                loc.player.x = gx
                loc.player.y = gy
                loc.player.heading = gh
            loc.player.vx = 0.0
            loc.player.vy = 0.0
            self.sim_locals[i] = loc
            self.sim_scene.locals.append(loc)

    def _sync_player_to_sim(self, player: Player):
        """Sync a Player's current state into its sim Local. Called when a
        player joins or warps."""
        self._init_sim_scene()
        loc = self.sim_locals.get(player.slot)
        if loc is None:
            # the seat left earlier (remove_player dropped its Local) and
            # rejoined: re-seed a fresh one — the explicit writes below
            # place the car back where the Player says it is
            loc = self.simmod.Local(player.slot, self.sim_scene.roster)
            self.sim_locals[player.slot] = loc
            self.sim_scene.locals.append(loc)
        # §58: the join's validated paintway seeds the sim Local — the sim
        # owns it from here (scheme presses cycle it, switch_car clears it)
        loc.scheme = player.scheme
        loc.player.x = player.x
        loc.player.y = player.y
        loc.player.heading = player.heading
        loc.player.vx = player.vx
        loc.player.vy = player.vy
        loc.player.car = player.car
        # §50: 'current' lives on the sim Local (Local.current) — that's the
        # attribute update_player/trigger_ability read for the seat's car.
        # Writing it on loc.player would be a stray attribute the sim never
        # reads (every seat would silently simulate roster index 0).
        loc.current = self._sim_car_index(player.car)
        # gauges: server owns fuel/damage PER-CAR (sim Car), boost PER-PLAYER
        # (sim Local.player.boost) — mirror from Player for initial sync
        sim_car = loc.roster[loc.current]
        sim_car.fuel = player.fuel
        sim_car.damage = player.dmg
        loc.player.boost = player.boost

    def _sim_car_index(self, car_key: str) -> int:
        """Map a car key to its roster index."""
        for i, spec in enumerate(self.sim_scene.roster):
            if spec['key'] == car_key:
                return i
        return 0

    def _get_sim_local(self, player: Player):
        """Get the sim Local for a Player (None if not in sim)."""
        if self.sim_scene is None:
            return None
        return self.sim_locals.get(player.slot)

    def _sim_admin_gauges(self, target: Player, *, fuel=None, damage=None,
                          boost=None):
        """Write dock-adjusted gauges straight into the seat's sim state
        (§50): fuel and damage live on the sim Car, boost on the sim Player.
        The mirror runs before the admin command could ever land between
        ticks, so writing the Player fields alone would be overwritten —
        the sim is the authority. The next tick's mirror carries the values
        back to the fields the dock reads for its acks."""
        loc = self._get_sim_local(target)
        if loc is None:
            return
        car = loc.roster[loc.current]
        if fuel is not None:
            car.fuel = fuel
        if damage is not None:
            car.damage = damage
        if boost is not None:
            loc.player.boost = boost

    def _sim_warp(self, target: Player, x: float, y: float,
                  heading: float | None = None, speed: float = 0.0):
        """Warp the seat's sim car to (x, y) and kill its momentum (§50):
        a teleport that kept the old velocity would launch the car out of
        the new spot on the first tick after landing. The Player's px/py
        stay where the teleport handler put them — the gate crossing test
        still measures from the pre-teleport spot.

        heading/speed are marshal-tooling extensions (additive — plain
        warps pass neither and behave exactly as before): heading points
        the car (same convention as the client, fx = sin(heading),
        fy = -cos(heading)) and speed seeds a starting velocity along it,
        so a probe can kick a car off without driving it there. The
        teleport handler rejects speed > 0 without a heading."""
        loc = self._get_sim_local(target)
        if loc is None:
            return
        p = loc.player
        p.x, p.y = x, y
        if heading is not None:
            p.heading = heading
        if speed > 0.0:
            p.vx = math.sin(p.heading) * speed
            p.vy = -math.cos(p.heading) * speed
            p.speed = speed
        else:
            p.vx = p.vy = 0.0
            p.speed = 0.0
        p.gkx = p.gky = 0.0

    # ------------------------------------------------------ traffic pace (§35)

    def _ai_speed_scale(self) -> float:
        """The shared scale that maps every AI base cruise onto the room's
        ai_speed_pct pace. 100% would put the fastest traffic car at exactly
        the fastest player car's top speed; the default 80% leaves users a
        reachable lead to defend."""
        if self._ai_max_base <= 0.0:
            return 1.0
        return (self.ai_speed_pct / 100.0) * AI_SPEED_REF / self._ai_max_base

    def _ai_cruise(self, ai: dict) -> float:
        """One AI car's current cruise ceiling: its own base cruise scaled by
        the room pace (§35), then the damage penalty (35% at full damage)
        with a 45 px/s floor that scales with the room too. All four
        damage-recompute sites + the spawn speed go through this, so the
        marshal dock's ai_speed knob is live-adjustable mid-game — update_ai
        eases ai['speed'] toward it at dt*2.5, which is the natural ramp."""
        scale = self._ai_speed_scale()
        if scale <= 0.0:
            return 0.0
        return max(45.0 * scale,
                   ai["baseCruise"] * scale * (1.0 - ai["damage"] * 0.35))

    # ------------------------------------------------------------- roster

    def add_player(self, ws, raw_name, car: str, scheme=None):
        if len(self.players) >= self.max_players:
            return None
        used = {p.name.lower() for p in self.players.values()}
        name = unique_name(sanitize_name(raw_name), used)
        slot = next(i for i in range(self.max_players) if i not in self.used_slots)
        player_id = f"p{self.next_id}"
        self.next_id += 1
        player = Player(player_id, name, car, slot, ws, self.course, scheme)
        self.players[player_id] = player
        self.used_slots.add(slot)
        # debug surface: join time seeds the no_input bookkeeping
        if self.debug is not None:
            self.debug.note_join(slot)
        # §50: sync the player's initial state to the sim
        self._sync_player_to_sim(player)
        # §38 static mirror: a joiner during stage/countdown lands inside the
        # phase-through window too — arm the same long grace on their sim
        # Local (the client arms it in onNetWelcome's convoy branch), or the
        # staging car pins against the first static it crosses.
        if self.mode == "race" and self.mode_phase in ("stage", "countdown"):
            loc = self.sim_locals.get(player.slot)
            if loc is not None:
                loc.player.startGrace = STAGE_PHASE_GRACE
        # §60: mid-race joiners are NOT auto-enrolled — the race is opt-in.
        # A joiner during racing free-roams: no grid slot, no laps, no vote on
        # the §37 finish quorum, absent from the raceEnd results (welcome
        # still carries the live mode state, so their HUD shows the race —
        # they just aren't in it). During the stage/countdown window they
        # press E like everyone else (handle_race_enter).
        return player

    def remove_player(self, player: Player):
        self.players.pop(player.id, None)
        self.used_slots.discard(player.slot)
        self.stage_slots.pop(player.id, None)
        prefix = player.id + "|"
        suffix = "|" + player.id
        for key in [key for key in self.pairs if key.startswith(prefix) or key.endswith(suffix)]:
            self.pairs.pop(key, None)
        for key in [key for key in self.tag_pair_cd if key.startswith(prefix) or key.endswith(suffix)]:
            self.tag_pair_cd.pop(key, None)
        # a pending tag_hit on the leaver is simply dropped by arbitration
        # §50: drop the leaver's sim Local so the ghost car stops being
        # simulated — stale held keys would otherwise keep it driving around
        # the room forever. A rejoin re-seeds a fresh Local through
        # _sync_player_to_sim (add_player runs it on every join).
        if self.sim_scene is not None:
            loc = self.sim_locals.pop(player.slot, None)
            if loc is not None:
                with suppress(ValueError):
                    self.sim_scene.locals.remove(loc)

    def joined_players(self):
        return [p for p in self.players.values() if p.joined]

    def welcome(self, player: Player):
        online = len(self.joined_players()) + (0 if player.joined else 1)
        data = {
            "t": "welcome",
            "id": player.id,
            "name": player.name,
            "car": player.car,
            # §58: the validated paintway the join carried (null = STOCK) —
            # the client restores it onto its seat before the first snapshot
            "scheme": player.scheme,
            "slot": player.slot,
            "course": self.course.id,
            "online": online,
            "max": self.max_players,
            # §59: the room's race total — every joiner's HUD lap line and
            # fountain label read it (the client caches it as scene.raceLaps)
            "laps": self.race_laps,
            "spawn": {
                "x": round(player.x, 1),
                "y": round(player.y, 1),
                "heading": round(player.heading, 3),
            },
            "players": [p.public() for p in self.joined_players() if p is not player],
            "ai": self.ai_public(),
            # §19: the room's best laps for this course — the joiner (and the
            # HUD lap line) starts from the server's records, the only copy
            # that counts (nothing is cached client-side)
            "bestlaps": {k: v for k, v in BESTLAPS.items()
                         if k.startswith(self.course.id + ":")},
        }
        # mid-mode joiner (§6.3): hand them the live mode state so their HUD
        # picks up where the room already is
        if self.mode is not None:
            data["mode"] = self.mode
            data["phase"] = self.mode_phase
            if self.mode == "tag":
                data["it"] = self.it
            elif self.mode == "dance":
                pass  # §14: dance carries no extra state — the flag is all
            else:
                data["stageSlots"] = self.stage_slot_payload()
                if self.mode_phase == "countdown":
                    # welcome() has no `now` in scope — the tick loop's clock
                    # is time.monotonic(), so read it here (a NameError on this
                    # line silently dropped every mid-countdown joiner)
                    data["countdown"] = max(
                        1, math.ceil(self.countdown_end - time.monotonic()))
        return data

    def ai_public(self):
        return [
            {
                "id": ai["id"],
                "key": ai["key"],
                "x": round(ai["x"], 1),
                "y": round(ai["y"], 1),
                "heading": round(ai["heading"], 3),
                "damage": round(ai["damage"], 2),
                "fuel": round(ai["fuel"], 3),
            }
            for ai in self.ai
        ]

    def snapshot(self):
        players = self.joined_players()
        # §50: projectile rows from the sim's projectiles list
        projectiles = []
        if self.sim_scene is not None:
            for proj in self.sim_scene.projectiles:
                # map owner (sim Local) -> seat -> playerId for snapshot rows
                owner_seat = proj.get("owner").seat if proj.get("owner") else None
                owner_player = next((p for p in players if p.slot == owner_seat), None)
                projectiles.append({
                    "x": round(proj["x"], 1),
                    "y": round(proj["y"], 1),
                    "vx": round(proj["vx"], 1),
                    "vy": round(proj["vy"], 1),
                    "travelled": round(proj["travelled"], 1),
                    "range": proj["range"],
                    "owner": owner_player.id if owner_player else None,
                })
        return {
            "t": "snap",
            "online": len(players),
            "players": [p.public() for p in players],
            "ai": self.ai_public(),
            "projectiles": projectiles,
        }

    # ------------------------------------------------------------- messages

    async def send(self, ws, payload):
        if ws is None or ws.closed:
            return
        with suppress(Exception):
            await ws.send_str(compact(payload))

    async def broadcast(self):
        players = self.joined_players()
        if not players:
            return
        message = compact(self.snapshot())
        for player in players:
            if player.ws.closed:
                continue
            with suppress(Exception):
                await player.ws.send_str(message)

    async def broadcast_crash(self, x: float, y: float, impact: float, car: str, exclude=frozenset()):
        """Let nearby players hear a crash they did not cause themselves."""
        if not self.players:
            return
        payload = {
            "t": "crash",
            "x": round(x, 1),
            "y": round(y, 1),
            "impact": round(impact, 1),
            "car": crash_car_key(car),
        }
        message = compact(payload)
        for player in self.joined_players():
            if player.id in exclude or player.ws.closed:
                continue
            if math.hypot(player.x - x, player.y - y) > CRASH_RADIUS:
                continue
            with suppress(Exception):
                await player.ws.send_str(message)

    async def broadcast_msg(self, payload):
        """Send one arbitrary message to every joined player."""
        message = compact(payload)
        for player in self.joined_players():
            if player.ws.closed:
                continue
            with suppress(Exception):
                await player.ws.send_str(message)

    async def send_others(self, player: Player, payload):
        """Send one arbitrary message to every joined player except `player`."""
        message = compact(payload)
        for other in self.joined_players():
            if other.id == player.id or other.ws.closed:
                continue
            with suppress(Exception):
                await other.ws.send_str(message)

    def stage_slot_payload(self):
        """The staged grid as {id,x,y,heading} rows, ordered by slot index."""
        rows = []
        by_index = {}
        for pid, index in self.stage_slots.items():
            by_index.setdefault(index, pid)
        for index in sorted(by_index):
            gx, gy, gh = self.course.grid[index]
            pid = by_index[index]
            rows.append({"id": pid, "x": gx, "y": gy, "heading": gh})
        return rows

    # ------------------------------------------------------- modes (§6 of PLAN)

    def _racers(self):
        """Players taking part in the current mode. Tag has no staging — every
        joined player takes part in the round. A race (§60) is opt-in: only
        enrolled stage-slot members take part, so an EMPTY grid during a race
        means nobody has pressed E yet — not 'everyone'."""
        if self.mode == "race":
            return [p for p in self.joined_players() if p.id in self.stage_slots]
        return self.joined_players()

    def progress(self, p: Player) -> int:
        """Race standing key: laps done, then gates passed this lap. Gate 0 is
        the finish line, so reaching it counts as every gate of the lap."""
        gates = len(self.course.gates)
        return (p.lap - 1) * gates + (gates if p.gate == 0 else p.gate)

    def _reset_race_fields(self, p: Player, now: float):
        # the grid sits behind the start/finish line — preset gate=1 so the
        # finish line can't false-pass before a lap is actually driven
        p.gate = 1
        p.lap = 1
        p.fin = False
        p.ft = 0.0
        p.pos = 0
        p.arrived = False
        p.last_gate_at = now
        # §19: the lap clock starts at GO, not at staging — clear it so a
        # staged-but-not-started car can never clock a lap
        p.lap_at = 0.0
        p.laps = []
        p.pb = False
        # §56: no time-attack run yet — GO arms the line start, the first
        # gate-0 crossing begins the run
        p.ta_start = 0.0
        p.ta_splits = []
        p.ta_awaiting_line = False
        # the crossing test measures from the last relayed position: start
        # the segment at wherever the car is now, not from a stale spot
        p.px, p.py = p.x, p.y

    async def _record_lap(self, p: Player, lap_ms: int):
        """§19: fold a completed lap into the room's best-lap record — keyed
        per CAR (the car is the thing being raced; reconnects change player
        ids, car keys don't), persisted to records.json so it survives
        restarts. Only a lap that beats the record broadcasts, so every tab
        reacts to the same server number — no client clock anywhere in it."""
        key = f"{self.course.id}:{p.car}"
        rec = BESTLAPS.get(key)
        if rec is not None and rec["ms"] <= lap_ms:
            return
        BESTLAPS[key] = {"ms": lap_ms, "name": p.name}
        _save_bestlaps()
        p.pb = True
        await self.broadcast_msg({
            "t": "bestlap", "course": self.course.id, "car": p.car,
            "ms": lap_ms, "name": p.name,
        })

    def ta_info_payload(self):
        """§56: the course's board + the #1 run's splits — the time-attack
        widget's target. Sent on join (right after the welcome) and at every
        race start, so the board is readable before GO."""
        board = TIMEATTACKS.get(self.course.id, {}).get("board", [])
        splits = board[0].get("splits") if board else None
        return {"t": "ta_info", "board": board, "splits": splits}

    async def _ta_finalize(self, p: Player, now: float):
        """§56: fold the live run into the course's top-4 board. The run's
        splits are cumulative ms from the line crossing; the last one (this
        gate-0 crossing) IS the total. A run faster than the standing #4 — or
        any run on an empty board — inserts fastest-first and takes #1's
        splits; the 4-cap trims; splits live on #1 only. The finisher hears
        everything (total, delta vs the PRE-INSERTION best, the board, the
        splits); a ta_board broadcast follows when the board actually moved."""
        store = TIMEATTACKS.setdefault(self.course.id, {"board": []})
        board = store["board"]
        total = int(round((now - p.ta_start) * 1000))
        splits = list(p.ta_splits) + [total]
        best = board[0] if board else None
        delta = (total - best["ms"]) if best else None
        p.ta_start = 0.0
        p.ta_splits = []
        moved = False
        if not board or total < board[-1]["ms"]:
            idx = len(board)
            for i, row in enumerate(board):
                if row["ms"] > total:
                    idx = i
                    break
            board.insert(idx, {"ms": total, "name": p.name, "splits": splits})
            del board[4:]
            for i, row in enumerate(board):
                if i > 0:
                    row.pop("splits", None)
            _save_timeattacks()
            moved = True
        await self.send(p.ws, {
            "t": "ta_finish", "ms": total, "delta": delta,
            "board": board, "splits": splits,
        })
        if moved:
            await self.broadcast_msg({"t": "ta_board", "board": board})

    async def _start_race(self, now: float):
        racers = self.joined_players()
        # §57 solo race: one driver is enough — the race needs its own
        # driver, not two (§37's finish condition is already needed = 1 for
        # a single racer). The empty-room guard stays: a marshal must not be
        # able to stage a race nobody is in.
        if not racers:
            return
        # §60: nobody is conscripted. The race stages an EMPTY grid — drivers
        # opt in by pressing E during the stage/countdown window
        # (handle_race_enter). A stage deadline with zero enrollees aborts
        # (_tick_stage), and the §37 quorum / standings / results scope to the
        # enrollees through _racers(). Enrollees get _reset_race_fields when
        # they enter; the phase reset on mode end covers the rest.
        self.stage_slots = {}
        self.mode = "race"
        self.mode_phase = "stage"
        self.mode_at = now
        self.stage_deadline = now + STAGE_TIMEOUT
        # §38 static mirror: arm the phase-through window on every seat's sim
        # Local — the client arms the same STAGE_PHASE_GRACE in onNetMode, but
        # online the client phase is inert (§50), so without this a staging car
        # pins against the first static the convoy walks it across. GO re-arms
        # the short START_GRACE; the sim decrements the window every step, so
        # it self-expires if the race never reaches GO.
        for loc in self.sim_locals.values():
            loc.player.startGrace = STAGE_PHASE_GRACE
        await self.broadcast_msg({"t": "mode", "mode": "race", "phase": "stage",
                                  "laps": self.race_laps})
        # §56: hand every racer the board + the #1 splits up front — the
        # widget shows the target through stage/countdown/racing
        await self.broadcast_msg(self.ta_info_payload())
        # §60: the slot list carries the phase too — a re-broadcast sent on a
        # mid-countdown enrollment must not knock the client back to the stage
        # readout (the countdown digit rides its own broadcast)
        await self.broadcast_msg({"t": "stage", "slots": self.stage_slot_payload(),
                                  "phase": self.mode_phase})

    async def _start_tag(self, now: float):
        racers = self.joined_players()
        if len(racers) < 2:
            return
        self.stage_slots = {}
        self.mode = "tag"
        self.mode_phase = "racing"
        self.mode_at = now
        self.it = random.choice([p.id for p in racers])
        self.tag_hit = None
        self.tag_pair_cd.clear()
        for p in racers:
            p.gate = 0
            p.lap = 1
            p.fin = False
            p.ft = 0.0
            p.pos = 0
        await self.broadcast_msg({
            "t": "mode", "mode": "tag", "phase": "racing",
            "it": self.it,
        })

    async def _start_dance(self, now: float):
        """§14 DANCE: the fountain party. No staging, no countdown, no laps
        and no 2-player minimum — the mode is a single on/off flag the whole
        room shares, and it ends only when someone at the fountain presses
        STOP (or DANCE again, which the client maps to stop)."""
        self.stage_slots = {}
        self.mode = "dance"
        self.mode_phase = "racing"
        self.mode_at = now
        await self.broadcast_msg({"t": "mode", "mode": "dance", "phase": "racing"})

    async def _end_mode(self, now: float, reason: str = None):
        self.mode = None
        self.mode_phase = None
        self.stage_slots = {}
        self.it = None
        self.tag_hit = None
        for p in self.players.values():
            p.gate = 0
            p.lap = 1
            p.fin = False
            p.ft = 0.0
            p.pos = 0
            p.arrived = False
            p.lap_at = 0.0
            p.laps = []
            p.pb = False
            # §56: the race is over — every run dies with it
            p.ta_start = 0.0
            p.ta_splits = []
            p.ta_awaiting_line = False
        # §38 static mirror: STOP during stage/countdown leaves the cars solid
        # — zero the armed STAGE_PHASE_GRACE on every sim Local (the mirror of
        # onNetModeEnd's zeroing on the client). GO re-arms the short grace.
        for loc in self.sim_locals.values():
            loc.player.startGrace = 0.0
        payload = {"t": "modeEnd"}
        # §60: a mode that ended before GO can carry a reason — the client
        # pops it on every seat (the zero-enrollment abort reads it)
        if reason:
            payload["reason"] = reason
        await self.broadcast_msg(payload)

    async def _restart_mode(self, now: float):
        if self.mode == "race":
            await self._start_race(now)
        elif self.mode == "tag":
            await self._start_tag(now)
        # dance has nothing to restart — it's already running and ends only
        # via stop, so RESTART during a dance is a no-op

    async def handle_mode(self, player: Player, data):
        """{t:'mode', action:'start'|'stop'|'restart', mode} from the fountain."""
        if not player.joined or not isinstance(data, dict):
            return
        action = data.get("action")
        now = time.monotonic()
        # only someone actually at the fountain may drive the modes
        fx, fy, fr = self.course.fountain
        if math.hypot(player.x - fx, player.y - fy) > fr:
            return
        if action == "start":
            if self.mode is not None:
                return
            mode = data.get("mode")
            if mode == "race":
                await self._start_race(now)
            elif mode == "tag":
                await self._start_tag(now)
            elif mode == "dance":
                await self._start_dance(now)
        elif action == "stop":
            if self.mode is not None:
                await self._end_mode(now)
        elif action == "restart":
            if self.mode is not None:
                await self._restart_mode(now)

    async def handle_race_enter(self, player: Player, data):
        """§60: {t:'race_enter'} — the seat opts into the staged race. The
        race stages an empty grid (nobody is conscripted); pressing E during
        the stage/countdown window takes the first free grid slot, resets the
        seat's race fields and arms the phase-through grace on its sim Local
        (the same grace add_player mirrors on a stage join). The answer comes
        back to the requester as race_enter_ack; on success the stage slot
        list is re-broadcast, which arms this seat's convoy driver and leaves
        every other seat alone (the roster is small — a full re-send is
        idempotent). Refusals: not staging, already started, already in,
        grid full."""
        if not player.joined or not isinstance(data, dict):
            return

        async def refuse(reason: str):
            await self.send(player.ws, {
                "t": "race_enter_ack", "ok": False, "reason": reason,
            })

        if self.mode != "race":
            await refuse("RACE NOT STAGING")
            return
        if self.mode_phase not in ("stage", "countdown"):
            await refuse("RACE ALREADY STARTED")
            return
        if player.id in self.stage_slots:
            await refuse("ALREADY RACING")
            return
        used = set(self.stage_slots.values())
        free = [i for i in range(len(self.course.grid)) if i not in used]
        if not free:
            await refuse("GRID FULL")
            return
        now = time.monotonic()
        self.stage_slots[player.id] = free[0]
        self._reset_race_fields(player, now)
        # §38 static mirror: the enrollee joins the phase-through window like
        # everyone staged — without the grace a convoy car pins against the
        # first static it crosses on the walk to the grid
        loc = self.sim_locals.get(player.slot)
        if loc is not None:
            loc.player.startGrace = STAGE_PHASE_GRACE
        await self.send(player.ws, {
            "t": "race_enter_ack", "ok": True, "slot": free[0],
        })
        # the slot list re-broadcast arms the new seat's convoy (client
        # onNetStage arms per-seat off the id list); phase rides along so a
        # mid-countdown enrollment doesn't knock the readout back
        await self.broadcast_msg({"t": "stage",
                                  "slots": self.stage_slot_payload(),
                                  "phase": self.mode_phase})

    async def handle_aidev(self, player: Player, data):
        """Dev-only probe hook (--dev): fast-forward the AI errand state
        instead of waiting out the ~2 minute natural fuel burn.
        {t:'aidev', fuel} sets every AI car's fuel (0..1) — below the 0.22
        trigger that sends them all to the pump, and the ack echoes it back
        with the pump location so a probe can watch the refuel errand end to
        end. Rejected (with a clear error) unless the server runs with
        --dev, so a probe against an unflagged server fails loudly instead
        of silently hanging."""
        if not self.dev:
            await self.send(player.ws, {
                "t": "error", "message": "aidev requires --dev",
            })
            return
        if not player.joined or not isinstance(data, dict):
            return
        fuel = data.get("fuel")
        if not isinstance(fuel, (int, float)) or isinstance(fuel, bool) \
                or not (0.0 <= fuel <= 1.0):
            await self.send(player.ws, {
                "t": "error", "message": "aidev: fuel must be 0..1",
            })
            return
        for ai in self.ai:
            ai["fuel"] = float(fuel)
        refuel = self.course.service["refuel"]
        await self.send(player.ws, {
            "t": "aidev_ack",
            "fuel": float(fuel),
            "pump": list(refuel["bay"]) if refuel else None,
        })

    # ------------------------------------------------------------- admin (§16)

    async def handle_admin_login(self, player: Player, data):
        """{t:'admin_login', password} marks this connection admin (§16).
        One global password: the ADMIN_PASSWORD env var, or a random one
        generated at boot when the var is unset (main() prints it to the
        console); an explicitly blank var makes the surface inert and every
        attempt answers "admin disabled". Wrong passwords count strikes
        toward ADMIN_MAX_STRIKES — at the cap the socket closes (a retry
        starts the count over on a new connection)."""
        if ADMIN_PASSWORD is None:
            await self.send(player.ws, {
                "t": "admin_error", "message": "admin disabled on this server",
            })
            return
        if not player.joined or not isinstance(data, dict):
            return
        supplied = data.get("password")
        ok = isinstance(supplied, str) \
            and hmac.compare_digest(supplied, ADMIN_PASSWORD)
        if ok:
            player.admin = True
            player.admin_strikes = 0
            print(f"[admin] {player.name} ({player.id}) unlocked the "
                  f"marshal dock", flush=True)
            await self.send(player.ws, {
                "t": "admin_ack", "action": "login", "course": self.course.id,
                "ai_speed": self.ai_speed_pct, "mode": self.mode,
            })
            return
        player.admin_strikes += 1
        print(f"[admin] wrong password from {player.name} ({player.id}) — "
              f"strike {player.admin_strikes}/{ADMIN_MAX_STRIKES}", flush=True)
        await self.send(player.ws, {
            "t": "admin_error",
            "message": f"wrong password — strike "
                       f"{player.admin_strikes}/{ADMIN_MAX_STRIKES}",
        })
        if player.admin_strikes >= ADMIN_MAX_STRIKES:
            with suppress(Exception):
                await player.ws.close(code=4001, message=b"admin strikes")

    def _admin_landmark(self, name: str):
        """Teleport landmark coords for a room's own course, or None when the
        map has no such feature: gas/mech = service bays, fountain = the
        fountain's centre, grid = the staging grid's first slot."""
        if name == "gas":
            svc = self.course.service.get("refuel")
            return tuple(svc["bay"]) if svc else None
        if name == "mech":
            svc = self.course.service.get("repair")
            return tuple(svc["bay"]) if svc else None
        if name == "fountain":
            fx, fy, _fr = self.course.fountain
            return fx, fy
        if name == "grid":
            slot = self.course.grid[0]
            return slot[0], slot[1]
        return None

    async def handle_admin(self, player: Player, data):
        """{t:'admin', cmd, ...} — accepted only on admin-marked connections.
        Commands: set (fuel/damage/boost 0..1), teleport (x/y or landmark),
        repair, refuel, autopilot (manual/assist/kid, relayed to the target
        client — the driver mode is client-side input generation), kick,
        ai_speed (room-wide traffic pace %), mode (start/stop/restart
        race/tag/dance), ping (flag a map spot for the AI — opens a bounded
        evidence watch, no race mutation). §50: the seat's sim state is the
        authority, so the gauge commands write straight into it
        (fuel/damage per-car, boost per-player) and the target still gets
        the {t:'admin_apply'} relay plus a subtle {t:'admin_note'} toast.
        Every action is console-logged."""
        if ADMIN_PASSWORD is None or not player.admin:
            await self.send(player.ws, {
                "t": "admin_error", "message": "admin login required",
            })
            return
        if not player.joined or not isinstance(data, dict):
            return
        cmd = data.get("cmd")
        if cmd not in ("set", "teleport", "repair", "refuel", "autopilot",
                       "kick", "ai_speed", "mode", "ping", "car"):
            await self.send(player.ws, {
                "t": "admin_error", "message": f"admin: unknown cmd {cmd!r}",
            })
            return
        # room-wide settings need no target — handled before the lookup below
        if cmd == "ai_speed":
            pct = data.get("pct")
            if not isinstance(pct, (int, float)) or isinstance(pct, bool) \
                    or not (AI_SPEED_MIN <= pct <= AI_SPEED_MAX):
                await self.send(player.ws, {
                    "t": "admin_error",
                    "message": f"admin: pct must be "
                               f"{AI_SPEED_MIN:.0f}..{AI_SPEED_MAX:.0f}",
                })
                return
            self.ai_speed_pct = float(pct)
            # live re-scale (§37): every traffic car's cruise ceiling follows
            # the knob immediately — update_ai eases speed toward it at
            # dt*2.5, so the room ramps to the new pace instead of teleporting
            for ai in self.ai:
                ai["cruise"] = self._ai_cruise(ai)
            print(f"[admin] AI_SPEED {player.name}: "
                  f"{self.ai_speed_pct:.0f}% of player pace", flush=True)
            await self.send(player.ws, {
                "t": "admin_ack", "action": "ai_speed",
                "pct": self.ai_speed_pct,
            })
            return
        # fountain plaza modes from the dock (§37): same arbitration the
        # fountain menu drives, minus the stand-at-the-fountain requirement —
        # the marshal may start/stop/restart any mode from anywhere
        if cmd == "mode":
            action = data.get("action")
            now = time.monotonic()
            if action == "stop":
                if self.mode is None:
                    await self.send(player.ws, {
                        "t": "admin_error",
                        "message": "admin: no mode is running",
                    })
                    return
                await self._end_mode(now)
                await self.send(player.ws, {
                    "t": "admin_ack", "action": "mode", "mode": None,
                })
                return
            if action == "restart":
                if self.mode is None:
                    await self.send(player.ws, {
                        "t": "admin_error",
                        "message": "admin: no mode is running",
                    })
                    return
                await self._restart_mode(now)
                await self.send(player.ws, {
                    "t": "admin_ack", "action": "mode", "mode": self.mode,
                })
                return
            if action == "start":
                mode = data.get("mode")
                if mode not in ("race", "tag", "dance"):
                    await self.send(player.ws, {
                        "t": "admin_error",
                        "message": "admin: mode must be race|tag|dance",
                    })
                    return
                racers = self.joined_players()
                # §57: race starts solo (a driver needs no second driver);
                # only tag keeps the 2+ rule
                if mode == "tag" and len(racers) < 2:
                    await self.send(player.ws, {
                        "t": "admin_error",
                        "message": "admin: tag needs 2+ players",
                    })
                    return
                # START doubles as a switch: a running mode is stopped first
                # so the selected one (or the same one again) takes over
                if self.mode is not None:
                    await self._end_mode(now)
                if mode == "race":
                    await self._start_race(now)
                elif mode == "tag":
                    await self._start_tag(now)
                else:
                    await self._start_dance(now)
                await self.send(player.ws, {
                    "t": "admin_ack", "action": "mode", "mode": self.mode,
                })
                return
            await self.send(player.ws, {
                "t": "admin_error",
                "message": f"admin: unknown mode action {action!r}",
            })
            return
        # marshal ping: flag a spot for the AI to analyze. No target — the
        # ping is room-wide; the server records it and opens a bounded
        # evidence watch at once (MCP-DEBUG-PLAN.md "Marshal ping"). An
        # annotation, not a mutation: nothing about the race changes.
        if cmd == "ping":
            x, y = data.get("x"), data.get("y")
            if not isinstance(x, (int, float)) or not isinstance(y, (int, float)) \
                    or isinstance(x, bool) or isinstance(y, bool):
                await self.send(player.ws, {
                    "t": "admin_error", "message": "admin: ping needs numeric x+y",
                })
                return
            course = self.course
            if not (course.wall <= x <= course.w - course.wall
                    and course.wall <= y <= course.h - course.wall):
                await self.send(player.ws, {
                    "t": "admin_error", "message": "admin: ping is outside the course",
                })
                return
            note = data.get("note")
            note = note if isinstance(note, str) else ""
            rec = race_debug.note_ping(self, player, float(x), float(y), note)
            print(f"[admin] PING {player.name} -> ({rec['x']}, {rec['y']})"
                  + (f": {rec['note']!r}" if rec["note"] else "")
                  + f" (watch {race_debug.PING_WATCH_S:g}s, id {rec['id']})",
                  flush=True)
            await self.send(player.ws, {
                "t": "admin_ack", "action": "ping", "id": rec["id"],
                "x": rec["x"], "y": rec["y"],
                "watch_s": race_debug.PING_WATCH_S,
            })
            return
        target_id = data.get("target")
        target = self.players.get(target_id) \
            if isinstance(target_id, str) else None
        if target is None or not target.joined:
            await self.send(player.ws, {
                "t": "admin_error", "message": "admin: no such player",
            })
            return
        log = f"{player.name} -> {target.name} ({target.id})"

        if cmd == "kick":
            reason = data.get("reason")
            reason = reason if isinstance(reason, str) else ""
            print(f"[admin] KICK {log}: {reason or 'no reason given'}",
                  flush=True)
            await self.send(target.ws, {
                "t": "kicked", "reason": reason or "removed by a marshal",
            })
            with suppress(Exception):
                await target.ws.close(code=4002, message=b"kicked")
            await self.send(player.ws, {
                "t": "admin_ack", "action": "kick", "target": target.id,
            })
            return

        if cmd == "set":
            applied = {}
            note_fields = []
            for key, attr in (("fuel", "fuel"), ("damage", "dmg"),
                              ("boost", "boost")):
                val = data.get(key)
                if val is None:
                    continue
                if not isinstance(val, (int, float)) \
                        or isinstance(val, bool) or not (0.0 <= val <= 1.0):
                    await self.send(player.ws, {
                        "t": "admin_error",
                        "message": f"admin: {key} must be 0..1",
                    })
                    return
                applied[key] = float(val)
                note_fields.append(key)
            if not applied:
                await self.send(player.ws, {
                    "t": "admin_error", "message": "admin: set needs fuel, damage or boost",
                })
                return
            target.fuel = applied.get("fuel", target.fuel)
            target.dmg = applied.get("damage", target.dmg)
            target.boost = applied.get("boost", target.boost)
            # §50: the sim is the authority — write the gauges straight into
            # the seat's sim state (fuel/damage per-car, boost per-player)
            self._sim_admin_gauges(target, fuel=applied.get("fuel"),
                                   damage=applied.get("damage"),
                                   boost=applied.get("boost"))
            print(f"[admin] SET {log}: {applied}", flush=True)
            await self.send(target.ws, {"t": "admin_apply", **applied})
            await self.send(target.ws, {
                "t": "admin_note", "text": "the marshals tuned your car",
            })
            await self.send(player.ws, {
                "t": "admin_ack", "action": "set", "target": target.id,
                "fuel": round(target.fuel, 2),
                "damage": round(target.dmg, 2),
                "boost": round(target.boost, 2),
            })
            return

        if cmd == "car":
            # §52: marshal car swap — hand the target a different car from
            # anywhere. The swap lands in the sim (the authority) with the
            # booth's own call: per-car fuel/damage follow the new car, the
            # ability state + paintway clear with it, position/velocity are
            # untouched. The booth's nearMech/speed gate is deliberately
            # bypassed — the same authority teleport/repair already carry.
            key = data.get("car")
            if not isinstance(key, str) or key not in VALID_CARS:
                await self.send(player.ws, {
                    "t": "admin_error", "message": "admin: unknown car",
                })
                return
            loc = self._get_sim_local(target)
            if loc is not None:
                # same-car is a no-op here (switch_car returns False and
                # changes nothing) — acked like any other swap, not refused
                self.simmod.switch_car(self.sim_scene, loc,
                                       self._sim_car_index(key))
            else:
                # belt-and-braces: every joined seat has a sim Local
                # (add_player syncs one) — with no Local, write the Player
                # mirror and let the next _sync_player_to_sim pick it up
                target.car = key
            print(f"[admin] CAR {log}: {key}", flush=True)
            await self.send(target.ws, {
                "t": "admin_note",
                "text": "the marshals swapped your car to "
                        + _CAR_NAMES.get(key, key),
            })
            await self.send(player.ws, {
                "t": "admin_ack", "action": "car", "target": target.id,
                "car": key,
            })
            return

        if cmd == "teleport":
            course = self.course
            x = data.get("x")
            y = data.get("y")
            if x is not None or y is not None:
                if not isinstance(x, (int, float)) or isinstance(x, bool) \
                        or not isinstance(y, (int, float)) \
                        or isinstance(y, bool):
                    await self.send(player.ws, {
                        "t": "admin_error", "message": "admin: x and y must be numbers",
                    })
                    return
                tx, ty = float(x), float(y)
            else:
                landmark = data.get("landmark")
                spot = self._admin_landmark(landmark) \
                    if isinstance(landmark, str) else None
                if spot is None:
                    await self.send(player.ws, {
                        "t": "admin_error",
                        "message": "admin: teleport needs x+y or a known "
                                   "landmark (gas, mech, fountain, grid)",
                    })
                    return
                tx, ty = float(spot[0]), float(spot[1])
            # marshal-tooling extension (additive): optional heading +
            # starting speed. Plain teleports send neither and behave
            # exactly as before; speed > 0 without a heading would seed a
            # velocity with no direction to point, so it's rejected.
            heading = data.get("heading")
            speed = data.get("speed")
            if heading is not None:
                if not isinstance(heading, (int, float)) \
                        or isinstance(heading, bool) \
                        or not math.isfinite(heading):
                    await self.send(player.ws, {
                        "t": "admin_error",
                        "message": "admin: heading must be a finite number",
                    })
                    return
                heading = float(heading)
            if speed is None:
                speed = 0.0
            else:
                if not isinstance(speed, (int, float)) \
                        or isinstance(speed, bool) \
                        or not math.isfinite(speed) or speed < 0.0:
                    await self.send(player.ws, {
                        "t": "admin_error",
                        "message": "admin: speed must be a non-negative finite number",
                    })
                    return
                speed = float(speed)
                if speed > 0.0 and heading is None:
                    await self.send(player.ws, {
                        "t": "admin_error",
                        "message": "admin: speed needs a heading",
                    })
                    return
            tx = clamp(tx, course.wall + PLAYER_RADIUS,
                       course.w - course.wall - PLAYER_RADIUS)
            ty = clamp(ty, course.wall + PLAYER_RADIUS,
                       course.h - course.wall - PLAYER_RADIUS)
            htxt = f" hdg={heading:.3f}" if heading is not None else ""
            stxt = f" spd={speed:.0f}" if speed else ""
            print(f"[admin] TELEPORT {log}: ({tx:.1f}, {ty:.1f})"
                  f"{htxt}{stxt}", flush=True)
            # keep the pre-teleport spot as the crossing-test's prev: a
            # teleport that hops a gate line counts, same as a relayed drive
            target.px, target.py = target.x, target.y
            target.x, target.y = tx, ty
            if heading is not None:
                target.heading = heading
            # flag the hop: the mirror skips its px/py reset for one tick so
            # _tick_race measures the segment across the jump (without the
            # flag the mirror collapses px/py onto the landing point before
            # the crossing check ever runs)
            target.tp_pending = True
            # §50: warp the sim car too, momentum zeroed (or seeded)
            self._sim_warp(target, tx, ty, heading=heading, speed=speed)
            await self.send(target.ws, {
                "t": "admin_apply", "x": round(tx, 1), "y": round(ty, 1),
            })
            await self.send(target.ws, {
                "t": "admin_note", "text": "the marshals moved your car",
            })
            ack = {
                "t": "admin_ack", "action": "teleport", "target": target.id,
                "x": round(tx, 1), "y": round(ty, 1),
            }
            if heading is not None:
                ack["heading"] = round(heading, 4)
            if speed:
                ack["speed"] = round(speed, 1)
            await self.send(player.ws, ack)
            return

        if cmd == "repair":
            print(f"[admin] REPAIR {log}", flush=True)
            target.dmg = 0.0
            self._sim_admin_gauges(target, damage=0.0)
            await self.send(target.ws, {"t": "admin_apply", "damage": 0.0})
            await self.send(target.ws, {
                "t": "admin_note", "text": "the marshals repaired your car",
            })
            await self.send(player.ws, {
                "t": "admin_ack", "action": "repair", "target": target.id,
                "damage": 0.0,
            })
            return

        if cmd == "refuel":
            print(f"[admin] REFUEL {log}", flush=True)
            target.fuel = 1.0
            self._sim_admin_gauges(target, fuel=1.0)
            await self.send(target.ws, {"t": "admin_apply", "fuel": 1.0})
            await self.send(target.ws, {
                "t": "admin_note", "text": "the marshals refueled your car",
            })
            await self.send(player.ws, {
                "t": "admin_ack", "action": "refuel", "target": target.id,
                "fuel": 1.0,
            })
            return

        # cmd == "autopilot": the driver mode is client-side (DustHandling),
        # so the command relays to the target's client to apply itself
        mode = data.get("mode")
        if mode not in ("manual", "assist", "kid"):
            await self.send(player.ws, {
                "t": "admin_error", "message": "admin: mode must be manual, assist or kid",
            })
            return
        print(f"[admin] AUTOPILOT {log}: {mode}", flush=True)
        await self.send(target.ws, {"t": "force_drive", "mode": mode})
        await self.send(target.ws, {
            "t": "admin_note", "text": f"the marshals set your driver to {mode}",
        })
        await self.send(player.ws, {
            "t": "admin_ack", "action": "autopilot", "target": target.id,
            "mode": mode,
        })

    # ------------------------------------------------------------- mode ticks

    async def update_mode(self, now: float):
        """Per-tick mode arbitration, called from the room tick after
        contacts."""
        # §50: mirror the running mode onto the sim's scene — the sim's
        # fountain gating (fountain_item_state) reads scene.modeInfo to tell
        # 'MODE ALREADY RUNNING' / DANCE-again-as-stop / STOP / RESTART from
        # their blocked variants. Synced from the room's own mode state every
        # tick so every transition (start, phase, restart, end) rides along.
        if self.sim_scene is not None:
            self.sim_scene.modeInfo = (
                {'kind': self.mode, 'phase': self.mode_phase}
                if self.mode is not None else None
            )
        if self.mode is None:
            return
        # §14: dance runs with anyone joined. §57: a solo race runs with its
        # driver alone — tag keeps the <2 auto-end, and a race with zero
        # humans left (the driver left) ends too instead of running on with
        # no one to close it
        if ((self.mode == "tag" and len(self.joined_players()) < 2)
                or (self.mode == "race" and not self.joined_players())):
            # not enough drivers left — free roam again
            await self._end_mode(now)
            return
        if self.mode == "race":
            if self.mode_phase == "stage":
                await self._tick_stage(now)
            elif self.mode_phase == "countdown":
                await self._tick_countdown(now)
            elif self.mode_phase == "racing":
                await self._tick_race(now)
            elif self.mode_phase == "results":
                if now >= self.results_at:
                    await self._end_mode(now)
        elif self.mode == "tag":
            await self._tick_tag(now)

    async def _tick_stage(self, now: float):
        # §60: an empty grid means nobody has pressed E yet. The window stays
        # open until the deadline (a driver may still enroll), but at the
        # deadline the race never had a driver — abort instead of counting
        # down an empty grid (the pending==0 check below would trivially
        # fire with nobody enrolled)
        if not self.stage_slots:
            if now >= self.stage_deadline:
                await self._end_mode(now, reason="NO DRIVERS JOINED")
            return
        racers = self._racers()
        pending = 0
        for p in racers:
            if p.arrived:
                continue
            gx, gy, _ = self.course.grid[self.stage_slots[p.id]]
            if math.hypot(p.x - gx, p.y - gy) <= STAGE_ARRIVE_R:
                p.arrived = True
            else:
                pending += 1
        if pending == 0 or now >= self.stage_deadline:
            self.mode_phase = "countdown"
            self.countdown_end = now + COUNTDOWN_STEP * 3
            self.countdown_shown = 0
            for p in racers:
                p.arrived = True   # timeout cars start anyway
            await self.broadcast_msg({"t": "mode", "mode": "race", "phase": "countdown"})

    async def _tick_countdown(self, now: float):
        remaining = self.countdown_end - now
        n = math.ceil(remaining - 1e-6)   # 3, 2, 1, then GO
        if 1 <= n <= 3 and n != self.countdown_shown:
            self.countdown_shown = n
            await self.broadcast_msg({"t": "countdown", "n": n})
        if remaining <= 0:
            self.mode_phase = "racing"
            self.go_at = now
            for p in self._racers():
                p.gate = 1
                p.lap = 1
                p.fin = False
                p.ft = 0.0
                p.last_gate_at = now
                # §19: lap 1 starts now — every lap after this is measured
                # from its own gate-0 crossing
                p.lap_at = now
                # §56: arm the time-attack line start — the grid sits behind
                # the finish line, so the next gate-0 crossing (seconds after
                # GO) begins run 1
                p.ta_awaiting_line = True
            # §50: race-start grace on the sim players — mirrors the client's
            # START_GRACE phase-through window. resolve_contacts already
            # skips dynamic contacts for the same span (go_at); the sim's
            # own phase gating (buildings, posts, basin) follows along so a
            # packed grid drives off clean on every authority at once.
            for loc in self.sim_locals.values():
                loc.player.startGrace = START_GRACE
            await self.broadcast_msg({"t": "go"})
            await self.broadcast_msg({"t": "mode", "mode": "race", "phase": "racing"})

    async def _tick_race(self, now: float):
        racers = self._racers()
        for p in racers:
            if self.mode_phase != "racing":
                break   # the finish threshold closed the race
            if p.fin or now - p.last_gate_at < GATE_MIN_GAP:
                continue
            # modulo: the gate presets below are 1, which is out of range on a
            # legacy one-gate file and would raise IndexError every tick (a
            # bricked room). Publish now refuses <2 gates; this keeps old
            # files from doing the same damage.
            # credit = the relayed motion crossed THIS line's finite span from
            # behind to front: clipping a corner outside the white lines, or
            # stopping short of the road, passes nothing
            line = self.course.gate_lines[p.gate % len(self.course.gates)]
            if not _crossed_gate(line, p.px, p.py, p.x, p.y):
                # §56: right after GO the grid sits BEHIND the finish line, so
                # the car's first motion crosses gate 0's line — not its
                # current gate's. While the line start is armed, test that line
                # too: a crossing begins the run (ta_start + ta_run on the
                # driver's own connection) and never touches the race's
                # gate/lap bookkeeping or last_gate_at.
                if p.ta_awaiting_line and _crossed_gate(
                        self.course.gate_lines[0], p.px, p.py, p.x, p.y):
                    p.ta_awaiting_line = False
                    p.ta_start = now
                    p.ta_splits = []
                    await self.send(p.ws, {"t": "ta_run"})
                continue
            p.last_gate_at = now
            if p.gate == 0:
                # crossed the finish line: one more lap done (§19: the lap's
                # duration is the server's number — GO-to-line, no client
                # clock involved — and it folds into the record here)
                lap_ms = int(round((now - p.lap_at) * 1000))
                p.lap_at = now
                p.laps.append(lap_ms)
                await self._record_lap(p, lap_ms)
                p.lap += 1
                if p.lap > self.race_laps:
                    p.fin = True
                    p.ft = now - self.go_at
                else:
                    p.gate = 1
                # §56: this same crossing ends the live run — fold it into the
                # board — and, when the race continues, starts the next one on
                # the spot. A 1-lap race gets ONE run (two gate-0 crossings:
                # the start behind the line and the finish); N laps get N.
                if p.ta_start > 0:
                    await self._ta_finalize(p, now)
                elif p.ta_awaiting_line:
                    # rare: the line was crossed inside the GATE_MIN_GAP window
                    # after GO, so no run ever started — stop waiting for one
                    p.ta_awaiting_line = False
                if p.fin:
                    p.ta_start = 0.0
                    p.ta_splits = []
                else:
                    p.ta_start = now
                    p.ta_splits = []
                    await self.send(p.ws, {"t": "ta_run"})
            else:
                p.gate = (p.gate + 1) % len(self.course.gates)
                # §56: a checkpoint crossed during a live run feeds the run's
                # cumulative splits; the delta compares against the board's #1
                # splits AT THIS MOMENT (another run may have taken #1 since
                # the run started), null when the board is empty or short
                if p.ta_start > 0:
                    ms = int(round((now - p.ta_start) * 1000))
                    p.ta_splits.append(ms)
                    i = len(p.ta_splits) - 1
                    board = TIMEATTACKS.get(self.course.id, {}).get("board", [])
                    best = board[0].get("splits") if board else None
                    delta = (ms - best[i]) if best and i < len(best) else None
                    await self.send(p.ws, {
                        "t": "ta_split", "i": i, "ms": ms, "delta": delta,
                    })

        # §37: the race closes once enough drivers have finished — three in a
        # full room, or every driver but one when four or fewer are racing (a
        # two-car duel ends on its first finisher). Counted live each tick, so
        # a mid-race disconnect lowers the bar instead of stranding the room
        # waiting on a driver who left.
        if self.mode_phase == "racing":
            needed = max(1, min(3, len(racers) - 1))
            if sum(1 for p in racers if p.fin) >= needed:
                await self._finish_race(now)

        # live standings: finishers by time, then everyone by progress
        def standing(p):
            if p.fin:
                return (0, p.ft)
            return (1, -self.progress(p))
        ordered = sorted(racers, key=standing)
        for i, p in enumerate(ordered):
            p.pos = i + 1

    async def _finish_race(self, now: float):
        self.mode_phase = "results"
        self.results_at = now + RACE_RESULT_HOLD
        results = []
        for i, p in enumerate(sorted(
                self._racers(),
                key=lambda q: (not q.fin, q.ft if q.fin else 0.0, -self.progress(q)))):
            results.append({
                "id": p.id, "name": p.name, "pos": i + 1,
                "fin": 1 if p.fin else 0, "ft": round(p.ft, 2),
                # §19: per-lap times (ms, in order) + the PB! flag for a row
                # that set the room record during this race
                "laps": list(p.laps), "pb": 1 if p.pb else 0,
            })
        await self.broadcast_msg({"t": "raceEnd", "results": results})

    async def _tick_tag(self, now: float):
        racers = self._racers()
        it = self.players.get(self.it) if self.it else None
        if it is None or not it.joined:
            # the IT left: hand the role to a random remaining driver
            others = [p.id for p in racers if p.id != self.it]
            if not others:
                await self._end_mode(now)
                return
            old_it = self.it
            self.it = random.choice(others)
            self.tag_hit = None
            await self.broadcast_msg({
                "t": "tagged", "from": old_it, "to": self.it,
            })
            return

        # hit-based arbitration (§6.5): no round timer, no proximity rule —
        # the role changes hands only when a runner physically collides with
        # IT. resolve_contacts records every such collision (phasing cars and
        # two charging Boulders excluded there); the per-pair cooldown stops a
        # sustained contact from flip-flopping the role every tick.
        hit = self.tag_hit
        self.tag_hit = None
        if hit is None:
            return
        p = self.players.get(hit)
        if p is None or not p.joined or hit == self.it:
            return
        # exemptions: a charging Boulder plows through (no capture), a
        # phasing car never made contact in the first place, and a car
        # airborne on a ramp launch can't be tagged either
        if p.ab and (p.car == "car_boulder" or p.car in PHASING_CARS):
            return
        if p.fly:
            return
        old_it = self.it
        self.it = hit
        self.tag_pair_cd["|".join(sorted((old_it, hit)))] = now + TAG_SWAP_CD
        await self.broadcast_msg({
            "t": "tagged", "from": old_it, "to": hit,
        })

    async def handle_input(self, player: Player, data):
        """§50: the client sends inputs (~60 Hz), the server drives sim.step
        and mirrors the resulting state back. This method applies the input
        message to the player's sim Local: holds → keys.set_virtual, presses
        → keys.queue_press, analog axes → keys.analog, and injects the
        per-seat HUD display fields (interactName/boostName/touch/swapRange).
        """
        if not player.joined or not isinstance(data, dict):
            return
        self._init_sim_scene()
        loc = self.sim_locals.get(player.slot)
        if loc is None:
            return
        keys = loc.keys
        # holds: {action: bool} → set_virtual (rising edge queues press)
        holds = data.get("holds")
        if isinstance(holds, dict):
            for action, down in holds.items():
                if isinstance(action, str):
                    keys.set_virtual(action, bool(down))
        # presses: [action, ...] → queue_press (one-shot buffer)
        presses = data.get("presses")
        if isinstance(presses, list):
            for action in presses:
                if isinstance(action, str):
                    keys.queue_press(action)
        # analog axes: {throttle: float, steer: float} → keys.analog
        axis = data.get("axis")
        if isinstance(axis, dict):
            throttle = number(axis.get("throttle"), 0.0)
            steer = number(axis.get("steer"), 0.0)
            keys.analog["throttleY"] = clamp(throttle, -1.0, 1.0)
            keys.analog["steerX"] = clamp(steer, -1.0, 1.0)
        # per-seat HUD display fields: injected from the input message so the
        # ported prompt strings name the seat's actual keys
        interact_name = data.get("interactName")
        if isinstance(interact_name, str):
            loc.interactName = interact_name
        boost_name = data.get("boostName")
        if isinstance(boost_name, str):
            loc.boostName = boost_name
        touch_mode = data.get("touch")
        if isinstance(touch_mode, bool):
            loc.touchMode = touch_mode
        swap_range = data.get("swapRange")
        if isinstance(swap_range, str):
            loc.swapRange = swap_range
        # steering sensitivity: client sends per-seat sens, server writes to
        # simmod.STEER_SENS[str(seat)] (default 1.0)
        sens = data.get("sens")
        if sens is not None:
            try:
                sens_val = float(sens)
                if 0.1 <= sens_val <= 3.0:
                    self.simmod.STEER_SENS[str(player.slot)] = sens_val
            except (TypeError, ValueError):
                pass
        # debug surface: bounded input ring + last-input bookkeeping
        if self.debug is not None:
            self.debug.record_input(player, data)

    # ------------------------------------------------------------- AI

    def update_ai(self, dt: float, now: float):
        players = self.joined_players()
        # Sparkle gust sources (§7): joined players with a Sparkle window up.
        # The server applies the same sustained wind corridor the client does,
        # pushing its AI traffic along the decaying kx/ky field — there is no
        # relayed gust event to consume any more.
        gust_sources = [
            (p.x, p.y, p.heading) for p in players
            if p.car == "car_sparkle" and p.ab
        ]
        if not gust_sources:
            # no Sparkle window up: every blow flag re-arms, so the next
            # window's first cloud touch throws again (§26)
            for ai in self.ai:
                ai["gustBlown"] = False

        for ai in self.ai:
            # ---- Boulder spin-out (§6.6): a car struck while a charging
            # Boulder touches it whips around, out of control. Its heading is
            # forced by the spin rate and the normal steering below is skipped;
            # vx/vy are recomputed from the rotating heading, so the car
            # swings out in an arc.
            spinning = ai.get("spin", 0.0) > 0.0
            if spinning:
                ai["spin"] = max(0.0, ai["spin"] - dt)
                ai["heading"] += ai["spin_dir"] * SPIN_RATE * dt
            svc = ai.get("service")
            # ---- fuel burn: the engine drinks while the car is mobile
            # (mirrors trafficbrain.js — a flat per-second drain per car key;
            # a car dwelling at the pump / bay is excluded, it is being
            # serviced). The trigger below sends the car to the pump at 0.22,
            # so fuel <= 0 only happens on a map without a refuel node.
            if svc is None or svc["phase"] != "dwell":
                ai["fuel"] = max(0.0, ai["fuel"]
                                 - _ai_fuel_drain(ai["key"]) * dt)
            # ---- service errand (refuel / repair). Phases: to_mech (graph
            # route to the driveway mouth) -> to_bay (creep in) -> dwell
            # (refuel / heal in place) -> exit (crawl out over the graph's
            # exit route and rejoin the loop in the traffic direction). The
            # stop holds a single car at a time; others queue at ranked
            # slots along the approach (AI_QUEUE_* below).
            # An empty tank strands the car, so fuel wins the errand choice;
            # damage is second (mirrors trafficbrain.js goal picking). A map
            # without the matching service node never triggers that errand.
            if svc is None:
                kind = None
                if ai["fuel"] < AI_FUEL_TRIGGER and self.course.service["refuel"]:
                    kind = "refuel"
                elif ai["damage"] >= AI_SERVICE_DAMAGE and self.course.service["repair"]:
                    kind = "repair"
                if kind is not None:
                    ai["service"] = svc = {
                        "kind": kind,
                        "phase": "to_mech",
                        "route": _service_route(ai["x"], ai["y"], self.course, kind),
                        "i": 0,
                    }
            geom = self.course.service[svc["kind"]] if svc is not None else None
            cap = 1.0        # service speed gate, folded into the target
            hold = False     # brake to a stop near the target (bay / queue)
            holdR = 80.0     # px around the target the hold brakes in
            in_bay = False   # bay manoeuvring: no ring adhesion, tight caps
            face = None      # hold-time alignment bearing (ping-34cafd)
            creep = 0.0      # px/s walk-speed servo onto the slot point
            if svc is not None:
                phase, route = svc["phase"], svc["route"]
                i = svc["i"]
                if phase == "to_mech":
                    tx, ty = route[i]
                    dx, dy = tx - ai["x"], ty - ai["y"]
                    d = math.hypot(dx, dy)
                    last = i == len(route) - 1
                    if last:
                        # The stop takes one car at a time. Busy = another
                        # car on the SAME errand (pump and bay are separate
                        # stops) OCCUPYING the driveway/bay: one in
                        # to_bay/dwell, one still exiting through it (on
                        # the driveway leg, or past the mouth and still
                        # within AI_EXIT_CLEAR of the merge corner), or any
                        # car physically inside the 130-px bay zone. Queued
                        # cars in to_mech never count — a queue must not
                        # block itself (that deadlocked two stand-off cars
                        # facing each other at the mouth). Cars are
                        # processed sequentially within a tick, so the
                        # first queuer to advance flips its phase to to_bay
                        # and every later queuer in the same tick sees it —
                        # no pair ever enters the driveway together.
                        busy = any(
                            o is not ai and o.get("service") is not None
                            and o["service"]["kind"] == svc["kind"]
                            and (o["service"]["phase"] in ("to_bay", "dwell")
                                 or (o["service"]["phase"] == "exit"
                                     and (o["service"]["i"] == 0
                                          or math.hypot(
                                              o["x"] - geom["mouth"][0],
                                              o["y"] - geom["mouth"][1])
                                          < AI_EXIT_CLEAR))
                                 or math.hypot(o["x"] - geom["bay"][0],
                                                o["y"] - geom["bay"][1]) < 130)
                            for o in self.ai)
                        # Rank + distance to mouth for every final-leg
                        # queuer: slots are rank-ordered AND release is
                        # rank-gated (ping-34cafd) — only the front car
                        # takes the bay when it frees. The old list-order
                        # release flipped whoever stood on a release point
                        # first, so a farther car jumped the queue while
                        # rank 0 parked and waited (measured: a0 took the
                        # bay at 8.2 s while a2, the true front, sat at its
                        # slot for 24 s).
                        mx, my = geom["mouth"]
                        dme = math.hypot(ai["x"] - mx, ai["y"] - my)
                        rank = sum(
                            1 for o in self.ai
                            if o is not ai
                            and o.get("service") is not None
                            and o["service"]["kind"] == svc["kind"]
                            and o["service"]["phase"] == "to_mech"
                            and ((math.hypot(o["x"] - mx, o["y"] - my),
                                  o["id"]) < (dme, ai["id"])))
                        if busy or rank > 0:
                            # Stable slot assignment (ping-34cafd): a queuer
                            # takes a slot the first time it queues and KEEPS
                            # it until release. The old rule re-derived the
                            # slot from the current rank every tick, so every
                            # promotion (the car ahead taking the bay) dragged
                            # all the targets 65 px forward toward the mouth —
                            # straight through the neighbour's new target
                            # (measured: cars re-approaching shuffled slots
                            # crossed at 28-38 px, a0~a1 contact up to 1.4 s).
                            # Slots still stand 65 px apart with the ±26
                            # stagger; a car promoted to rank 0 simply
                            # releases from wherever it stands.
                            qax = mx - geom["queue"][0]
                            qay = my - geom["queue"][1]
                            qlen = math.hypot(qax, qay) or 1.0
                            qax, qay = qax / qlen, qay / qlen
                            if "qslot" not in svc:
                                # First queueing: take the rank-ideal slot.
                                # If another queuer already holds that spot
                                # (a car arriving closer to the mouth than an
                                # existing queuer while the bay is busy), step
                                # back a full gap — rank parity flips with
                                # each step so the alternating stagger is
                                # kept. Deterministic and bounded.
                                back = AI_QUEUE_STANDOFF + rank * AI_QUEUE_GAP
                                taken = True
                                while taken and back < AI_QUEUE_STANDOFF \
                                        + 6 * AI_QUEUE_GAP:
                                    taken = False
                                    side = (AI_QUEUE_LAT
                                            if rank % 2 == 0 else -AI_QUEUE_LAT)
                                    tx = mx - qax * back - qay * side
                                    ty = my - qay * back + qax * side
                                    for o in self.ai:
                                        if o is ai or o.get("service") is None:
                                            continue
                                        osvc = o["service"]
                                        if (osvc["kind"] == svc["kind"]
                                                and osvc["phase"] == "to_mech"
                                                and "qslot" in osvc
                                                and math.hypot(
                                                    osvc["qslot"][0] - tx,
                                                    osvc["qslot"][1] - ty
                                                    ) < 20.0):
                                            taken = True
                                            back += AI_QUEUE_GAP
                                            rank += 1
                                            break
                            else:
                                tx, ty = svc["qslot"]
                            # §61 follow-up (exit cluster, mechanism 2):
                            # the final-index flip fires ~170 px out, but a
                            # rank>=1 slot stands STANDOFF+rank*GAP (215+ px)
                            # behind the mouth — a car that cruised the last
                            # straight into the zone is ALREADY PAST its slot
                            # along the queue axis when this branch first
                            # fires (measured: flip at 168 px out, car 47 px
                            # past the rank-1 slot). Steering at it is a
                            # full-rate U-turn at residual speed — the
                            # ~v/OMEGA arc swings the car north off the band
                            # edge (136 deg left at 34 px/s, 0.5 px clip,
                            # exit counted). Queue IN PLACE instead: snap
                            # the hold target to the car's own position.
                            # d=0 zeroes the cap stack below (the d-CONV and
                            # d*OMEGA/2 terms), `held` fires with the pre-
                            # align facing the mouth, and the car stops
                            # where it stands instead of backing up. When
                            # the leaders promote it releases from there
                            # and walks the last stretch to the mouth. The
                            # projection is direction-agnostic, so it holds
                            # on both service stops (the repair queue axis
                            # points the other way). The snap goes to a
                            # separate steer target (sx/sy) — tx/ty stays
                            # the stable slot point, because svc["qslot"]
                            # below re-stores it and the taken-slot check
                            # keys off it.
                            sx, sy = tx, ty
                            over = ((ai["x"] - tx) * qax
                                    + (ai["y"] - ty) * qay)
                            if over > 0.0:
                                sx, sy = ai["x"], ai["y"]
                            dx, dy = sx - ai["x"], sy - ai["y"]
                            d = math.hypot(dx, dy)
                            # Bearing error to the slot — the orbit guard
                            # below reads it.
                            err_s = abs(wrap_angle(
                                math.atan2(dx, -dy) - ai["heading"]))
                            # Distance-scaled cap into the slot: the
                            # generic hold zeroes the target inside the
                            # hold radius, but the dt*2.5 speed easing
                            # carries a car arriving at approach speed
                            # ~v/2.5 px past it — and past the front slot,
                            # toward the mouth. The decel curve leaves the car
                            # crawling by the hold radius; the absolute
                            # AI_QUEUE_CREEP floor keeps that crawl (and
                            # the coast distance it buys) pace-independent.
                            # On top of the curve, a braking-aware cap:
                            # under the dt*2.5 easing, full brake coasts
                            # ~v*0.4 px, so (d - AI_QUEUE_CONV)/0.4 is the
                            # most speed a car this close to the slot may
                            # still carry and stop AT the inner disc
                            # instead of coasting through it. The plain
                            # d/0.4 form let cars cross the 40-px disc at
                            # ~100 px/s — a ~53-px turn radius could not
                            # pivot inside the disc, and they orbited it
                            # (ds 23<->71 px for seconds), never
                            # converging. The freeze below only engages
                            # once it has converged.
                            cap = min(clamp((d - AI_QUEUE_HOLD + 72.0)
                                            / 200.0, 0.35, 1.0),
                                      AI_QUEUE_CREEP
                                      / max(ai["cruise"], 60.0),
                                      max(d - AI_QUEUE_CONV, 0.0) / 0.4
                                      / max(ai["cruise"], 60.0),
                                      # Turn-in radius (§61 follow-up): a
                                      # car needs v/OMEGA of radius to point
                                      # at the slot, so d*OMEGA/2 is the most
                                      # speed it may carry and still turn in
                                      # inside its own distance. The fixed
                                      # tangential halving above only
                                      # approximates this near the crawl;
                                      # measured: a car crossing the 40-px
                                      # hold disc at 88 px/s (the braking
                                      # term above allowed ~90) blew through
                                      # the slot and donuted it (dqs 8<->18
                                      # px, ~4 s of full-heading swing)
                                      # before the walk servo settled. This
                                      # term makes the bleed continuous:
                                      # ~42 px/s at the disc edge, ~16 px/s
                                      # at d=17 — the radius shrinks with
                                      # the distance and the car walks in.
                                      d * AI_CURV_OMEGA / 2.0
                                      / max(ai["cruise"], 60.0))
                            # Tangential-capture guard (ping-34cafd): the
                            # braking cap above still lets a car carrying
                            # ~CREEP speed orbit its slot instead of
                            # converging — a ~53-px turn radius at 100 px/s
                            # exceeds a ~50-px slot distance, so the car
                            # circles tangentially forever (measured: a0
                            # held ds 48-57 px for 6 s, released mid-turn at
                            # v=107 with the wrong heading, and its bay
                            # approach paid a full correction). The distance
                            # terms cannot see this: d never shrinks on an
                            # orbit. When the slot is well off the nose,
                            # halve the crawl cap — the radius shrinks below
                            # the slot distance and the car turns in. A
                            # straight approach carries err_s ~0 and is
                            # unaffected.
                            if err_s > 0.55:
                                cap = min(cap,
                                          AI_QUEUE_CREEP
                                          / max(ai["cruise"], 60.0) * 0.5)
                            hold = True
                            holdR = AI_QUEUE_HOLD
                            svc["qslot"] = (tx, ty)
                            # Slot convergence (ping-34cafd): freeze +
                            # pre-align only once within AI_QUEUE_CONV of
                            # the slot point; inside the disc but not
                            # converged, keep steering AT the slot and walk
                            # onto it (the `creep` term below). Freezing
                            # wherever the 40-px disc fired stopped cars
                            # ~20 px off-slot with the lateral error
                            # uncorrected: the ±26 stagger collapsed to
                            # 8-24 px in the leader's frame and the block
                            # metric read the whole wait as one line.
                            if d < AI_QUEUE_CONV:
                                # Square up to the mouth while parked at
                                # the slot (the held-alignment block below
                                # turns the car toward `face`): a car that
                                # stops mid-slot otherwise keeps whatever
                                # heading it arrived with and pays a full
                                # spin at release.
                                face = geom["mouth"]
                            elif d < AI_QUEUE_HOLD:
                                # Walk-in servo: the d*2.5 walker alone is
                                # an undamped second-order response (zeta
                                # ~0.5) — it re-accelerates any car slower
                                # than the demand, so cars crossing the
                                # disc edge at ~100 px/s blew through the
                                # slot and orbited (ds 23<->71 px). Cap
                                # the demand at the braking-aware ceiling
                                # from the cap term above (+6 px/s walk
                                # floor) so the entry speed bleeds off
                                # monotonically onto the slot point.
                                creep = min(clamp(d * 2.5, 6.0,
                                                  AI_QUEUE_CREEP),
                                            (d - AI_QUEUE_CONV) / 0.4
                                            + 6.0)
                        elif d < 50:
                            svc["phase"] = "to_bay"
                            svc.pop("qslot", None)
                        # §61 follow-up (exit cluster, mechanism 1): the
                        # old "released while standing at the slot: cut the
                        # diagonal to the bay" branch is gone. The diagonal
                        # left the band at the slot's x — the slots run
                        # west-northwest of the driveway, so a car released
                        # from one crossed the top band's south edge
                        # (measured: y=450 at x=1122-1144, heading locked
                        # ~152-155 deg, exit counted). A released car now
                        # falls through to route-following: it crawls the
                        # last ~150-215 px to the mouth under the dend-bleed
                        # cap (~3 s extra per service cycle) and flips to
                        # to_bay at d<50 — on sealed ground the whole way.
                    elif d < 60:
                        svc["i"] = i + 1
                    # §61 follow-up: errand cars corner at patrol speed too.
                    # No cap touched the to_mech demand before, so a car ran
                    # 90-degree corners at full cruise (261 px/s), overshot
                    # into the sand, and the adhesion/errand tug-of-war then
                    # pinned the waypoint: the ring-adhesion merge aims along
                    # the loop while the errand target sits behind the car,
                    # and the car cannot U-turn (every turn attempt leaves the
                    # band, re-latching adhesion). Traced: a0 stuck 62 s at
                    # index 9, weaving a full extra lap before the pin freed.
                    # Same curvature law as patrol — brake where the route
                    # bends. Applied after the queue branch so it can only
                    # tighten that branch's braking-aware cap, never loosen
                    # it; min() with curv_cap=1.0 on a straight band is a
                    # no-op.
                    cap = min(cap, self.course.route.curv_cap(
                        self.course.route.project(ai["x"], ai["y"]),
                        ai["speed"], ai["cruise"]))
                    # §61 follow-up (queue-zone bleed): the queue slot stands
                    # AI_QUEUE_STANDOFF+ px BEHIND the mouth, but the final-
                    # index flip fires ~140 px out — a car that cruises the
                    # last straight into the queue zone arrives PAST its slot
                    # at 130+ px/s and must U-turn. A 180-degree pivot
                    # displaces ~2v/OMEGA px sideways (~140 px at 132 px/s):
                    # measured, a hot U-turn at the gas mouth carved a 62-px
                    # northward arc off the band edge (off-road ~1 s) and
                    # handed the slot a 5-s underdamped orbit. Bleed with
                    # distance-to-route-end so the car walks into the queue
                    # zone at ~40-50 px/s and the turn-around (2*45/1.9 ~ 47
                    # px) stays on the band. Same shape as the slot cap:
                    # distance-scaled with a crawl floor, saturating to 1.0
                    # by ~410 px out so the 0.4-s speed lag has room to bite
                    # early. The mid-route branch is unaffected (dend is
                    # thousands of px there); the unqueued final leg gets a
                    # gentler mouth approach too, which the merge zone wants
                    # anyway.
                    dend = math.hypot(route[-1][0] - ai["x"],
                                      route[-1][1] - ai["y"])
                    cap = min(cap, clamp((dend - 90.0) / 320.0, 0.16, 1.0))
                    # The mouth leg is tight: a knock into the sand there is
                    # recovered by steering back at the mouth point, not by
                    # ring adhesion — which would merge the car along the ring
                    # and away from the errand (the client's orbit failure).
                    in_bay = last
                elif phase == "to_bay":
                    in_bay = True
                    dx, dy = geom["bay"][0] - ai["x"], geom["bay"][1] - ai["y"]
                    d = math.hypot(dx, dy)
                    err = abs(wrap_angle(math.atan2(dx, -dy) - ai["heading"]))
                    if d < 34:
                        # Hard-stop target until actually standing still (a
                        # crawl cap is not braking) — then refuel / heal.
                        if ai["speed"] <= 6:
                            svc["phase"] = "dwell"
                        cap = 0.0
                    elif err > 0.45:
                        # Mid-turn crawl (the 90-degree mouth turn, or the
                        # initial misalignment of a diagonal slot release):
                        # at cruise the turning circle overshoots the
                        # 100-px driveway and swings past the pump. Crawling
                        # through the turn keeps the radius inside it.
                        # Exception: a diagonal slot release carries the
                        # whole driveway still ahead of it (~200-330 px west
                        # of the mouth, measured) and its 50-90-degree
                        # correction does not need a tight circle — a flat
                        # 0.25 crawl through it cost ~1.5 s per car and
                        # serialised the pump chain (four cars, the last one
                        # at the pump 36 s in, past the fuelout fuel clock).
                        # Unlock progressively with alignment while the
                        # junction is still 150+ px away; the crawl stays
                        # for the actual mouth turn, where the radius must
                        # stay inside the driveway. The curve reaches 1.0
                        # exactly at the err=0.45 handoff so there is no
                        # step at the branch boundary.
                        dm = math.hypot(geom["mouth"][0] - ai["x"],
                                        geom["mouth"][1] - ai["y"])
                        cap = 0.25 if dm < 150.0 else \
                            0.25 + 0.75 * clamp((1.35 - err) / 0.9, 0.0, 1.0)
                    else:
                        # Coast-bite approach. The (d-34)/0.4 stopping curve
                        # is the right stopping-distance law (a full brake
                        # under the dt*2.5 easing coasts ~v*0.4 px), but no
                        # car can track it: the curve target decays at v/0.4
                        # px/s
                        # while the easing can only bleed speed at
                        # (target-v)/0.4, so a car arriving hot rides above
                        # the curve the whole way in and punches through the
                        # ring at ~100-150 px/s (measured: a0 crossed d=34
                        # at ~120 px/s and coasted ~1.2 s more before the
                        # hard-stop crawl could trigger dwell). Instead: once the
                        # remaining coast (v/2.5 px at full brake) lands
                        # inside the ring, cut the throttle and let the car
                        # coast to a stop at d ~ 26-31 — inside the ring, so
                        # the hard-stop branch owns the end state and the
                        # curve never re-engages to creep-cycle. Margin 0.9:
                        # 1.0 lands the car on the ring edge (the curve then
                        # re-engages and it creep-cycles), 0.7 stops it
                        # ~20 px short and pays a slow crawl back in.
                        if d < 34.0 + ai["speed"] / 2.5 * 0.9:
                            cap = 0.0
                        else:
                            cap = min(1.0,
                                      (d - 34.0) / 0.4
                                      / max(ai["cruise"], 60.0))
                elif phase == "dwell":
                    in_bay = True
                    hold = True
                    dx, dy = geom["bay"][0] - ai["x"], geom["bay"][1] - ai["y"]
                    # Face the mouth (exit leg 0) while refuelling: the car
                    # creeps in with whatever heading it arrived with, and
                    # without this it burns ~1.5 s spinning in place at
                    # release before the exit cap unlocks (a1's 8.7 s exit
                    # vs the 5.5 s norm — a3 only escaped it by a lucky
                    # dwell orbit).
                    face = geom["mouth"]
                    if ai["speed"] <= 8:
                        if svc["kind"] == "refuel":
                            ai["fuel"] = min(1.0, ai["fuel"]
                                             + AI_SERVICE_RATE * dt)
                            done = ai["fuel"] >= 0.999
                        else:
                            ai["damage"] = max(0.0, ai["damage"] - AI_SERVICE_RATE * dt)
                            ai["cruise"] = self._ai_cruise(ai)
                            done = ai["damage"] <= 0.004
                        if done:
                            # Serviced. The stop is a dead end and the car
                            # faces away from the ring, so rejoining is a
                            # crawling U-turn out of the mouth, then the loop
                            # node that continues the traffic flow from there
                            # (never the nearest loop node: from a mouth that
                            # faces against traffic that would send the car
                            # the wrong way round). The exit route comes from
                            # the road graph — mirrors the client's
                            # post-service exit.
                            svc["phase"] = "exit"
                            svc["route"] = geom["exitRoute"]
                            svc["i"] = 0
                            svc["mergeT"] = 0.0
                else:  # exit
                    tx, ty = route[svc["i"]]
                    dx, dy = tx - ai["x"], ty - ai["y"]
                    d = math.hypot(dx, dy)
                    if d < (45 if svc["i"] == 0 else 60):
                        if svc["i"] == 0:
                            svc["i"] = 1
                        else:
                            # Back on the ring past the mouth: resume the
                            # patrol one loop node past the exit route's
                            # rejoin point, in the traffic direction.
                            ai["wp"] = geom["rejoinWp"]
                            ai["service"] = None
                            svc = None
                    if svc is not None:
                        tx, ty = route[svc["i"]]
                        dx, dy = tx - ai["x"], ty - ai["y"]
                        err = abs(wrap_angle(math.atan2(dx, -dy) - ai["heading"]))
                        cap = 0.25 if err > 0.45 else 1.0
                        # Phase C merge yield (mirror of trafficbrain.js): at
                        # the mouth the exiting car merges into loop traffic —
                        # creep while cars are alongside the mouth so the
                        # merge waits for a gap, but only for AI_MERGE_MAX
                        # seconds: an endless hold would block the bay queue
                        # (one car per bay), and the loop traffic's own
                        # avoidance + second lane clear the creepers anyway.
                        if math.hypot(ai["x"] - geom["mouth"][0],
                                      ai["y"] - geom["mouth"][1]) < AI_MERGE_ZONE:
                            svc["mergeT"] = svc.get("mergeT", 0.0) + dt
                            busy = any(
                                math.hypot(o["x"] - geom["mouth"][0],
                                           o["y"] - geom["mouth"][1]) < AI_MERGE_R
                                for o in self.ai if o is not ai) or any(
                                math.hypot(p.x - geom["mouth"][0],
                                           p.y - geom["mouth"][1]) < AI_MERGE_R
                                for p in players)
                            if busy and svc["mergeT"] < AI_MERGE_MAX:
                                cap = AI_MERGE_CRAWL
                        # Leg 1 runs along the ring: adhesion stays on there.
                        in_bay = svc["i"] == 0
            if svc is None:
                # §61 pure pursuit on the derived route: steer at the route
                # point L(v) = AI_ROUTE_LOOK_L0 + AI_ROUTE_LOOK_K * v px
                # ahead of the car's projection onto the centerline. The
                # lookahead grows with speed, so corners arc instead of
                # cutting chords; node-to-node chord steering is gone.
                route = self.course.route
                proj = route.project(ai["x"], ai["y"])
                look = AI_ROUTE_LOOK_L0 + AI_ROUTE_LOOK_K * ai["speed"]
                ax, ay = route.ahead(proj["s"], look)
                dx = ax - ai["x"]
                dy = ay - ai["y"]
                # Graph-node waypoint bookkeeping stays (mod guards a bad
                # hand-edited wp field): corner-measure's lap count, the
                # service rejoin (ai["wp"] = geom["rejoinWp"]) and the
                # sim-ai convoy setup all key off it — steering no longer
                # does, and the old sharp-node diff damping is gone.
                waypoints = self.course.waypoints
                wp = waypoints[ai["wp"] % len(waypoints)]
                if math.hypot(wp[0] - ai["x"], wp[1] - ai["y"]) < 60:
                    ai["wp"] = (ai["wp"] + 1) % len(waypoints)
                # Curvature speed profile (§61): brake where the road bends,
                # proportional to the bend, per car — replaces the dead
                # AI_CORNER_* brake gate (0/228 measured brake-eligible).
                # Committed (ramp) segments read as straight: the AI never
                # brakes for a jump (§6.4 always-commit).
                cap = min(cap, route.curv_cap(proj, ai["speed"],
                                              ai["cruise"]))

            # Road adhesion (mirrors the client): an avoidance bulge near a
            # corner, or a cannon knock, can push the car onto sand, and a
            # one-shot correction just rides the boundary back out (avoidance
            # pushes it off again the moment the wheels touch dirt). So
            # adhesion is sticky: once triggered it merges the car back along
            # the ring road in the traffic direction, zeroes avoidance and
            # turns harder, and only releases once the car is settled on a
            # band's centerline AND pointing along it.
            if ai.get("adhere") is None:
                ai["adhere"] = False
            if not in_bay and not road_at(self.course, ai["x"], ai["y"]) and ai["speed"] > 20:
                ai["adhere"] = True
            adhering = False
            if ai["adhere"] and not in_bay:
                # Ring bands only (the course's first four bands): driveways
                # and the plaza spurs are road terrain anyway, so a car
                # standing on them never latches, and only the ring has a
                # traffic direction.
                #
                # The aim is a point on the patrol-loop centerline 140 px
                # AHEAD of the car in the traffic direction (graph ringAhead):
                # it projects onto the nearest loop segment and walks forward
                # ALONG the loop, wrapping around corners and the loop's end
                # onto the next legs. Merging back ALONG the road keeps the
                # recovery on sealed ground and ends with a heading that
                # matches it. A per-band lookahead clamped to the band span
                # instead points BACKWARD for a car knocked off-road past a
                # band end — at the top-right corner at 150% pace the clamp
                # aimed the car back the way it came while the release
                # condition demanded the canonical heading, and it full-lock
                # orbited the clamp for 20+ s instead of merging (traced:
                # steady ~2.5 rad/s lock at 53-111 px/s). Walking the loop
                # aims into the corner and onto the next band, and the aim is
                # continuous around corners — no band-hopping orbit either.
                #
                # Release is checked against the NEAREST band's centerline:
                # the merge aim wraps around corners, so the band the car
                # ends up on is not necessarily the one it left the road on.
                near = _ring_frame(self.course, ai["x"], ai["y"])
                if near is not None:
                    _bx, fcx, fcy, fdir_x, fdir_y, _fd = near
                    horiz = _bx[2] >= _bx[3]
                    lat = abs(ai["y"] - fcy) if horiz else abs(ai["x"] - fcx)
                    canon = math.atan2(fdir_x, -fdir_y)
                    align_err = abs(wrap_angle(canon - ai["heading"]))
                    if lat < 18 and align_err < 0.55 and road_at(self.course, ai["x"], ai["y"]):
                        ai["adhere"] = False  # settled back in the lane
                    else:
                        adhering = True
                        ax, ay = self.course.graph["ringAhead"](
                            ai["x"], ai["y"], 140.0)
                        dx, dy = ax - ai["x"], ay - ai["y"]
                        if dx * dx + dy * dy < 1.0:
                            # Degenerate: sitting exactly on the aim point —
                            # atan2(0, 0) would aim due east; fall back to
                            # the nearest band's canonical direction instead.
                            dx, dy = fdir_x, -fdir_y

            diff = wrap_angle(math.atan2(dx, -dy) - ai["heading"])
            avoid = 0.0
            slow = 1.0

            # Lane-indexed following (Phase A): the ring frame for this car —
            # None while on a service errand, mid-adhesion merge, or off the
            # ring band, where lanes do not apply and the old centerline
            # rules govern. lat is the car's signed offset from the band
            # centerline in the traffic frame (+ = right of travel). The lane
            # offset and range are per-band: narrow bands (service roads) get
            # proportionate lanes (_lane_off/_lane_range) instead of the
            # main-road 26 px lanes that would ride their edges.
            frame = None
            lat = 0.0
            lane_off = AI_LANE_OFF
            if svc is None and not adhering:
                # §61 local lane frame: the ROUTE segment under the car, not
                # the nearest global band. Kills the corner frame-flip class
                # (2.2% of baseline dirt exits) and makes lane following valid
                # on any loop shape (figure-8, angled bands). proj/route come
                # from the patrol block above — svc is None means it ran this
                # tick. The 6-tuple shape keeps check()/the lane decision
                # unchanged; slot 0 (the old band rect) is unused. lat is the
                # signed right-of-travel offset, same convention as before.
                half = proj["half"]
                lane_off = _lane_off(half)
                if proj["dist"] <= _lane_range(half):
                    a = route.samples[proj["idx"]]
                    fdir_x, fdir_y = route.seg_dir(proj["idx"])
                    frame = (None, a["x"], a["y"], fdir_x, fdir_y,
                             proj["dist"])
                    lat = proj["lat"]

            blocked_home = False   # slower car in the +lane (ring-inside)
            blocked_away = False   # slower car in the -lane (ring-outside)

            # One sharp-node lookup feeds both the corner approach hold in
            # check() and the no-pass lane freeze below.
            sharp_dist = self.course.graph["sharpDist"](ai["x"], ai["y"])
            corner_hold = sharp_dist < AI_CORNER_HOLD_DIST

            def check(ox, oy, speed):
                nonlocal avoid, slow, blocked_home, blocked_away
                ddx = ox - ai["x"]
                ddy = oy - ai["y"]
                dist = math.hypot(ddx, ddy)
                if dist > 120 or dist < 0.01:
                    return
                fx = math.sin(ai["heading"])
                fy = -math.cos(ai["heading"])
                if ddx * fx + ddy * fy <= 0:
                    return
                side = ddx * math.cos(ai["heading"]) + ddy * math.sin(ai["heading"])
                if dist <= 60:
                    avoid -= (1 if side >= 0 else -1) * (1 - dist / 60) * 0.5
                if frame is None:
                    # Car-following (old rule, off-ring and service errands):
                    # match the leader's pace at a bumper-clearing gap. The
                    # old 0.45 + dist/120 floor let a fast car (Comet 175)
                    # sit 30 px off a slow one (Boulder 115) at 74% throttle
                    # — noses interleaved, and the pack rode the loop as one
                    # clump for the rest of the session. (dist-16)/48 puts
                    # that equilibrium ~45 px apart — bumper-to-bumper
                    # traffic, still clear of the 36 px box length; the 0.35
                    # floor still lets a queued car creep up to a stopped
                    # leader instead of freezing.
                    slow = min(slow, clamp((dist - 16) / 48, 0.35, 1.0))
                    return
                _, fcx, fcy, fdir_x, fdir_y, _ = frame
                lat_o = (ox - fcx) * -fdir_y + (oy - fcy) * fdir_x
                # Lane blockers are lane-centric, not me-centric: a slower
                # leader ahead sitting in either lane flags that lane, even
                # while I am mid-merge between them — a car 35 px off my nose
                # in the lane I am converging on still blocks it (the old
                # position-gated check let merge-ins clip exactly that tail).
                if speed < ai["cruise"] * AI_LANE_SLOW:
                    if abs(lat_o - lane_off) < AI_LANE_DIFF:
                        blocked_home = True
                    if abs(lat_o + lane_off) < AI_LANE_DIFF:
                        blocked_away = True
                # Following drag is position-centric AND role-based: only a
                # leader physically in my lane drags my speed. An adjacent-lane
                # car I am passing (or that is passing me) must not slow me
                # down — and neither does a car ahead that is faster than me:
                # it is overtaking, not leading. Approaching a sharp corner the
                # lanes converge on the on-centerline waypoint, which put the
                # overtaking car inside this window; braking for it held the
                # slower car in the fast car's merge path for the whole pass.
                if (abs(lat_o - lat) < AI_LANE_DIFF
                        and speed <= ai["speed"]):
                    slow = min(slow, clamp((dist - 16) / 48, 0.35, 1.0))
                # Corner approach hold (ping-34cafd): inside the hold radius
                # of a sharp node ANY slower leader ahead drags this car, not
                # just a same-lane one — the lane separation is compressed
                # there (see AI_CORNER_HOLD_DIST), so a pass started in the
                # zone ends in contact. Wider window than the same-lane drag
                # (denominator 96): equilibrium gap ~72 px behind a crawling
                # leader, braking starts ~0.35*v px out, so the closing speed
                # is shed BEFORE the floor (42 px) is reached — the narrow
                # 48-window left only ~1 px of margin and a closing car
                # overshot it into contact (traced: d bottomed at 37.4).
                # (dist-16)/96 < (dist-16)/48 for every dist, so the min()
                # below always lets the hold win inside the zone.
                if corner_hold and speed < ai["cruise"] * AI_LANE_SLOW:
                    slow = min(slow, clamp((dist - 16) / 96, 0.35, 1.0))

            for player in players:
                check(player.x, player.y, math.hypot(player.vx, player.vy))
            for other in self.ai:
                if other is not ai:
                    check(other["x"], other["y"], other["speed"])

            # Lane-aware avoidance (mirrors the client): on the narrow 100 px
            # ring band there is no room to sling around a car ahead — the
            # bulge pushes the follower onto the sand edge, adhesion pulls it
            # back, the bulge starts again: a limit cycle. The bulge direction
            # is sign(avoid) * (cos h, sin h); when the nearest ring band has
            # no room to swerve that way, drop the swerve and let the speed
            # easing hold the distance instead.
            if avoid != 0.0:
                near_band, near_d, near_horiz = None, float("inf"), True
                for bx, by, bw, bh in self.course.bands[:4]:
                    if bw >= bh:
                        cx = min(max(ai["x"], bx), bx + bw)
                        cy = by + bh / 2
                    else:
                        cx = bx + bw / 2
                        cy = min(max(ai["y"], by), by + bh)
                    d = math.hypot(cx - ai["x"], cy - ai["y"])
                    if d < near_d:
                        near_d = d
                        near_band = (bx, by, bw, bh)
                        near_horiz = bw >= bh
                if near_band is not None:
                    s = ((1 if avoid > 0 else -1)
                         * (math.sin(ai["heading"]) if near_horiz
                            else math.cos(ai["heading"])))
                    if near_horiz:
                        room = ((near_band[1] + near_band[3] - ai["y"]) if s > 0
                                else (ai["y"] - near_band[1]))
                    else:
                        room = ((near_band[0] + near_band[2] - ai["x"]) if s > 0
                                else (ai["x"] - near_band[0]))
                    if room < 34:
                        avoid = 0.0

            # Lane decision (Phase A): step aside when this lane holds a
            # slower car, and only return home once both lanes ahead are
            # clear. The commit timer stops flapping; "both lanes clear"
            # stops the ping-pong a pair of slow cars would otherwise cause.
            if frame is not None:
                ai["laneTimer"] = max(0.0, ai["laneTimer"] - dt)
                # Phase C no-pass windows (mirror of cars.js): freeze lane
                # decisions near a merge point or a sharp corner — the car
                # holds its committed lane. The lane-keeper below still
                # steers toward it, so a car mid-change finishes the change
                # instead of freezing between the lanes.
                no_pass = (self.course.graph["mergeDist"](ai["x"], ai["y"]) < AI_NO_PASS_MERGE
                           or sharp_dist < AI_NO_PASS_CORNER)
                if not no_pass:
                    here = blocked_home if ai["laneTarget"] > 0 else blocked_away
                    there = blocked_away if ai["laneTarget"] > 0 else blocked_home
                    if here and not there:
                        ai["laneTarget"] = (-lane_off if ai["laneTarget"] > 0
                                            else lane_off)
                        ai["laneTimer"] = AI_LANE_COMMIT
                    elif not here and not blocked_home and ai["laneTimer"] <= 0.0:
                        ai["laneTarget"] = lane_off
                # Proportional lane-keeper: steer toward laneTarget in the
                # band's right frame. It self-nulls as the car converges
                # (first-order, no overshoot), and |lat| <= lane_off keeps
                # the swing inside the band — so unlike the obstacle bulge
                # above it is never dropped by the room<34 check: that check
                # kills the swerve, the lane term is how the car actually
                # changes lanes on the narrow band.
                shift = clamp((ai["laneTarget"] - lat) / 40.0, -1.0, 1.0)
                avoid += shift * 0.75

            if adhering:
                avoid = 0.0
            turn = 2.6 if adhering else 1.9
            held = hold and math.hypot(dx, dy) < holdR
            if not spinning:
                if held and face is not None:
                    # Pre-alignment while held (ping-34cafd): a held car's
                    # steering target is the point it is already sitting on,
                    # so the bearing noise there freezes the heading at
                    # whatever it arrived with — a2 parked facing 327.6°
                    # (away from the mouth) for 24 s and every release paid
                    # a full in-place spin. Rotate toward the errand's exit
                    # bearing instead (slot: the mouth; bay: the mouth =
                    # exit leg 0), so release needs no spin and the exit
                    # cap unlocks immediately.
                    want = math.atan2(face[0] - ai["x"],
                                       -(face[1] - ai["y"]))
                    ai["heading"] += clamp(
                        wrap_angle(want - ai["heading"]),
                        -turn * dt, turn * dt)
                else:
                    ai["heading"] += clamp(diff + avoid, -turn * dt,
                                           turn * dt)
            target = ai["cruise"] * slow * (1 - ai["damage"] * 0.3) * cap
            if adhering:
                # Absolute recovery cap first (a share of cruise would let a
                # fast car slingshot past the aim whenever it points at it),
                # then the diff term on top: chasing the loop-centerline
                # lookahead with a turning circle larger than the distance to
                # it never converges — the car orbits it (seen at the gas
                # apron edge, and at the bottom-left corner at pace before
                # the corner braking above). Crawling through the turn closes
                # the gap. (Mirror of updateTraffic in js/cars.js.)
                target = min(target, AI_ADHERE_SPEED) \
                    * clamp(1.0 - abs(diff) * 0.7, 0.3, 1.0)
            if held:
                # Queued cars that have not converged onto their slot
                # creep at walk speed onto it (the queue branch sets
                # `creep`); every other hold freezes as before.
                target = creep if creep > 0.0 else 0.0
            ai["speed"] += (target - ai["speed"]) * min(1, dt * 2.5)
            ai["vx"] = math.sin(ai["heading"]) * ai["speed"]
            ai["vy"] = -math.cos(ai["heading"]) * ai["speed"]
            # Sparkle gust wind (§7) + blow-away (§26): every active Sparkle
            # window blows this AI along the corridor — the first cloud touch
            # lands a one-shot AI_GUST_BLOW throw, then continuous acceleration
            # rides the same decaying kx/ky field the cannon knock uses,
            # clamped to the wind cap. Traffic has no ability so nothing is
            # immune, and the shooter is a player, never an AI, so there's no
            # self-push.
            blown_here = False
            for sx, sy, sh in gust_sources:
                scale = _gust_scale(sx, sy, sh, ai["x"], ai["y"])
                if not scale:
                    continue
                hfx = math.sin(sh)
                hfy = -math.cos(sh)
                if not ai.get("gustBlown"):
                    # §26: first touch of the cloud throws the car — a one-shot
                    # impulse on top of the sustained wind
                    ai["kx"] += hfx * AI_GUST_BLOW
                    ai["ky"] += hfy * AI_GUST_BLOW
                    ai["gustBlown"] = True
                blown_here = True
                kx = ai["kx"] + hfx * AI_GUST_ACC * scale * dt
                ky = ai["ky"] + hfy * AI_GUST_ACC * scale * dt
                mag = math.hypot(kx, ky)
                if mag > AI_GUST_KMAX:
                    kx *= AI_GUST_KMAX / mag
                    ky *= AI_GUST_KMAX / mag
                ai["kx"] = kx
                ai["ky"] = ky
            if not blown_here:
                ai["gustBlown"] = False  # out of every line: re-arm (§26)
            ai["x"] += (ai["vx"] + ai["kx"]) * dt
            ai["y"] += (ai["vy"] + ai["ky"]) * dt
            # cannon knock decays quickly; the AI steers itself back onto
            # the loop
            knock = math.exp(-3.5 * dt)
            ai["kx"] *= knock
            ai["ky"] *= knock

        # AI-AI separation and damage
        for index, first in enumerate(self.ai):
            for second in self.ai[index + 1:]:
                dx = second["x"] - first["x"]
                dy = second["y"] - first["y"]
                if dx * dx + dy * dy >= 4 * CAR_REACH * CAR_REACH:
                    continue
                mtv = _obb_mtv(
                    (first["x"], first["y"], first["heading"],
                     car_hw(first["key"]), car_hl(first["key"])),
                    (second["x"], second["y"], second["heading"],
                     car_hw(second["key"]), car_hl(second["key"])),
                )
                if mtv is None:
                    continue
                first["x"] -= mtv[0] * 0.5
                first["y"] -= mtv[1] * 0.5
                second["x"] += mtv[0] * 0.5
                second["y"] += mtv[1] * 0.5

                relative = math.hypot(first["vx"] - second["vx"], first["vy"] - second["vy"])
                if relative <= 100 or (first["hit_ready"] > now and second["hit_ready"] > now):
                    continue
                self.crash_queue.append((
                    (first["x"] + second["x"]) / 2,
                    (first["y"] + second["y"]) / 2,
                    relative,
                    first["key"],
                ))
                for hit in (first, second):
                    hit["hit_ready"] = now + 0.8
                    hit["damage"] = min(1, hit["damage"] + min(0.2, relative / 2600))
                    hit["cruise"] = self._ai_cruise(hit)

    # ------------------------------------------------------------- contacts

    async def resolve_contacts(self, now: float):
        # Race-start grace: for START_GRACE seconds after GO the grid drives
        # off clean — skip every dynamic contact (player <-> player and
        # player <-> AI below are the only contact authorities online; the
        # client mirrors the phase-through via its own START_GRACE)
        if self.go_at > 0.0 and now - self.go_at < START_GRACE:
            return
        # §38 phase-through window: from the race mode message (stage) through
        # the countdown until GO, nobody is shoved — cars drive through each
        # other and through roaming traffic while the grid packs in. The
        # client mirrors the window (js/main.js onNetMode arms
        # STAGE_PHASE_GRACE, js/cars.js). Two carve-outs:
        #   - seat vs seat is skipped entirely: no push, no impulse, no
        #     bump/hit/spin relay (tag arbitration lives outside this mode)
        #   - seat vs AI keeps a damage-only pass below: the hit relay, the AI
        #     damage and the crash broadcast still fire, because AI roams
        #     freely while players wait at the grid and being run into must
        #     still hurt — but no push-out, no impulse, no bump, no spin.
        phase_window = (
            self.mode == "race"
            and self.mode_phase in ("stage", "countdown")
        )
        players = self.joined_players()

        # player <-> player (§38: skipped entirely during the phase window —
        # the pair loop below is the only seat-vs-seat contact authority
        # online, so an empty pair list is the whole skip)
        pairable = () if phase_window else players
        for index, first in enumerate(pairable):
            for second in players[index + 1:]:
                dx = second.x - first.x
                dy = second.y - first.y
                if dx * dx + dy * dy >= 4 * CAR_REACH * CAR_REACH:
                    continue
                mtv = self.simmod.obb_mtv(
                    (first.x, first.y, first.heading, car_hw(first.car), car_hl(first.car)),
                    (second.x, second.y, second.heading, car_hw(second.car), car_hl(second.car)),
                )
                if mtv is None:
                    continue
                key = "|".join(sorted((first.id, second.id)))
                # SILK RIDE / FLIGHT phase-through (§6.6, §9): a phasing player
                # slips straight past the other seat too — no push, no impulse,
                # no bump/hit/spin relay. The client already skips seat-vs-seat
                # collisions while phasing, but online this loop was the last
                # contact authority: its shove + bump relay dragged the silk car
                # out of every player it tried to phase through. Ramp-flying
                # cars phase too — they're above the road, not on it.
                if (first.ab and first.car in PHASING_CARS) \
                        or (second.ab and second.car in PHASING_CARS) \
                        or first.fly or second.fly:
                    continue
                depth = math.hypot(mtv[0], mtv[1])
                ux = mtv[0] / depth
                uy = mtv[1] / depth
                push = depth / 2
                first_charging = first.ab and first.car == "car_boulder"
                second_charging = second.ab and second.car == "car_boulder"
                # tag mode (§6.5): only a real car-to-car hit swaps roles —
                # proximity alone does nothing. This loop is the only place a
                # physical collision is resolved, so it records the runner
                # here and _tick_tag arbitrates. Phasing cars never reach this
                # code (skipped above) and two charging Boulders pass through
                # each other without contact, so neither case tags. The pair
                # cooldown stops a sustained contact from flip-flopping the
                # role every tick.
                if self.mode == "tag" and self.it \
                        and now >= self.tag_pair_cd.get(key, 0.0) \
                        and not (first_charging and second_charging):
                    for a, b in ((first, second), (second, first)):
                        if a.id == self.it:
                            # a charging Boulder runner stays untaggable
                            if not (b.ab and b.car == "car_boulder"):
                                self.tag_hit = b.id
                            break
                # CHARGE plow-through (§6.6): a charging Boulder bulldozes
                # through the other seat too — the struck seat is shoved
                # fully aside, spun and hit, while the charger keeps his line
                # (no push, no impulse, no bump/hit relay to him). Two
                # charging Boulders pass straight through each other.
                if first_charging and not second_charging:
                    second.x += ux * 2 * push
                    second.y += uy * 2 * push
                elif second_charging and not first_charging:
                    first.x -= ux * 2 * push
                    first.y -= uy * 2 * push
                elif not (first_charging or second_charging):
                    first.x -= ux * push
                    first.y -= uy * push
                    second.x += ux * push
                    second.y += uy * push

                closing = -((second.vx - first.vx) * ux + (second.vy - first.vy) * uy)
                if closing > 0 and not (first_charging or second_charging):
                    impulse = closing * 0.7
                    first.vx -= ux * impulse
                    first.vy -= uy * impulse
                    second.vx += ux * impulse
                    second.vy += uy * impulse

                pair = self.pairs.setdefault(key, {"bump": 0.0, "hit": 0.0, "spin": 0.0})
                if now >= pair["bump"]:
                    pair["bump"] = now + 0.1
                    if not first_charging:
                        await self.send(first.ws, {
                            "t": "bump",
                            "x": round(first.x, 1), "y": round(first.y, 1),
                            "vx": round(first.vx, 1), "vy": round(first.vy, 1),
                        })
                    if not second_charging:
                        await self.send(second.ws, {
                            "t": "bump",
                            "x": round(second.x, 1), "y": round(second.y, 1),
                            "vx": round(second.vx, 1), "vy": round(second.vy, 1),
                        })
                if closing > 80 and now >= pair["hit"]:
                    pair["hit"] = now + 0.5
                    # contact point: the midpoint of the two boxes, matching
                    # the client's collideLocals spark placement
                    cx = (first.x + second.x) / 2
                    cy = (first.y + second.y) / 2
                    hit = {"t": "hit", "impact": round(closing, 1), "x": round(cx, 1), "y": round(cy, 1)}
                    if not first_charging:
                        await self.send(first.ws, hit)
                    if not second_charging:
                        await self.send(second.ws, hit)
                    await self.broadcast_crash(
                        cx, cy, closing, first.car, exclude={first.id, second.id}
                    )
                    # §50: apply crash damage to sim cars (mirrors sim's
                    # collide_locals: impactSpeed = max(|closing|, rel*0.35),
                    # charger takes no damage, crash() handles cooldown/
                    # i-frames/damageMult)
                    first_loc = self._get_sim_local(first)
                    second_loc = self._get_sim_local(second)
                    if first_loc and second_loc:
                        # relative velocity for impact speed calculation
                        rel_vx = first.vx - second.vx
                        rel_vy = first.vy - second.vy
                        rel = math.hypot(rel_vx, rel_vy)
                        impact_speed = max(closing, rel * 0.35)
                        # crash both cars (charger takes no damage per design,
                        # but crash() will check cooldown/i-frames anyway)
                        if not first_charging:
                            self.simmod.crash(self.sim_scene, first_loc, first_loc.player,
                                             impact_speed, cx, cy, emit=False)
                        if not second_charging:
                            self.simmod.crash(self.sim_scene, second_loc, second_loc.player,
                                             impact_speed, cx, cy, emit=False)
                        # the mirror ran BEFORE this loop, so carry the crash
                        # damage onto the Player rows now — the snapshot for
                        # this tick would otherwise relay pre-crash values
                        # (and _sync_players_to_sim must not copy them back:
                        # the sim owns the gauges)
                        first.dmg = first_loc.roster[first_loc.current].damage
                        second.dmg = second_loc.roster[second_loc.current].damage

                # Boulder spin-out (§6.6): a charging Boulder whips the other
                # player. §50: the server applies the spin directly to the sim
                # Local's player (no relay message — the sim's heading override
                # flows through the normal snapshot sync). The per-pair cooldown
                # keeps a sustained contact from re-firing every tick. Two
                # charging Boulders plow through each other, so neither is spun.
                if (first_charging or second_charging) and not (first_charging and second_charging) \
                        and now >= pair["spin"]:
                    pair["spin"] = now + 0.5
                    # apply spin to the struck player's sim Local
                    if first_charging:
                        struck_loc = self._get_sim_local(second)
                        if struck_loc:
                            self.simmod.apply_spin(struck_loc.player, first.x, first.y)
                    if second_charging:
                        struck_loc = self._get_sim_local(first)
                        if struck_loc:
                            self.simmod.apply_spin(struck_loc.player, second.x, second.y)

        # player <-> AI
        for player in players:
            # SILK RIDE / FLIGHT phase-through (§6.6, §9): a phasing player
            # slips straight past traffic — no push, no impulse, no contact
            # events. Online the server is the only collision authority for
            # AI cars (the client skips traffic collisions while multiplayer),
            # so without this check a silk/flight car gets shoved out of
            # every car it tries to phase through. Ramp-flying cars phase too.
            if (player.ab and player.car in PHASING_CARS) or player.fly:
                continue
            boulder_charging = player.ab and player.car == "car_boulder"
            for ai in self.ai:
                dx = player.x - ai["x"]
                dy = player.y - ai["y"]
                if dx * dx + dy * dy >= 4 * CAR_REACH * CAR_REACH:
                    continue
                # mtv pushes the AI box out of the player box; negating it
                # gives the unit vector from AI toward the player — the same
                # outward direction the circle model used, so the impulse and
                # plow-through math below keep its signs
                mtv = _obb_mtv(
                    (player.x, player.y, player.heading,
                     car_hw(player.car), car_hl(player.car)),
                    (ai["x"], ai["y"], ai["heading"],
                     car_hw(ai["key"]), car_hl(ai["key"])),
                )
                if mtv is None:
                    continue
                depth = math.hypot(mtv[0], mtv[1])
                ux = -mtv[0] / depth
                uy = -mtv[1] / depth
                push = depth / 2
                if phase_window:
                    # §38 damage-only pass: the seat and the AI phase through
                    # each other — no push-out, no impulse, no bump relay, no
                    # Boulder spin — but a real impact still lands exactly as
                    # it would after GO: the hit relay fires, the AI takes its
                    # damage and the crash broadcast plays. Closing speed is
                    # measured along the same contact normal as the solid pass.
                    closing = -((player.vx - ai["vx"]) * ux + (player.vy - ai["vy"]) * uy)
                    relative = math.hypot(player.vx - ai["vx"], player.vy - ai["vy"])
                    impact_speed = max(closing, relative * 0.35)
                    if impact_speed > 80 and now >= player.hit_ready:
                        player.hit_ready = now + 0.5
                        # contact point: the midpoint of the two boxes, matching
                        # the solid pass below
                        cx = (player.x + ai["x"]) / 2
                        cy = (player.y + ai["y"]) / 2
                        await self.send(player.ws, {
                            "t": "hit",
                            "impact": round(impact_speed, 1),
                            "x": round(cx, 1), "y": round(cy, 1),
                            "traffic": True,
                        })
                        ai["damage"] = min(1, ai["damage"] + min(0.25, impact_speed / 2500))
                        ai["cruise"] = self._ai_cruise(ai)
                        await self.broadcast_crash(
                            cx, cy, impact_speed, player.car, exclude={player.id}
                        )
                        # §50 parity: the struck seat hurts too — offline
                        # collideAI crashes the player car on every landed
                        # hit (js/cars.js, impactSpeed > 80). The sim owns
                        # the gauges, so the server has to land the crash or
                        # the client's local FX-damage is overwritten by the
                        # next snapshot (ping-9e4f33: TRAFFIC HIT toast, no
                        # damage on the player bar).
                        loc = self._get_sim_local(player)
                        if loc:
                            self.simmod.crash(self.sim_scene, loc, loc.player,
                                              impact_speed, cx, cy, emit=False)
                            player.dmg = loc.roster[loc.current].damage
                    continue
                if boulder_charging:
                    # CHARGE plow-through (§6.6): Boulder bulldozes traffic —
                    # the AI is shoved fully aside (the whole penetration) and
                    # spun, but Boulder keeps his line: no push, no impulse,
                    # no bump/hit relay
                    ai["x"] += mtv[0]
                    ai["y"] += mtv[1]
                else:
                    player.x += ux * push
                    player.y += uy * push
                    ai["x"] -= ux * push
                    ai["y"] -= uy * push

                    relative = math.hypot(player.vx - ai["vx"], player.vy - ai["vy"])
                    closing = -((player.vx - ai["vx"]) * ux + (player.vy - ai["vy"]) * uy)
                    if closing > 0:
                        impulse = closing * 0.65
                        player.vx += ux * impulse
                        player.vy += uy * impulse
                        ai["vx"] -= ux * impulse
                        ai["vy"] -= uy * impulse

                # Boulder spin-out (§6.6): a charging Boulder whips any server
                # AI it touches — the AI loses steering and spins out (update_ai
                # forces its heading while the spin timer runs)
                if player.ab and player.car == "car_boulder" and ai["spin"] <= 0.0:
                    ai["spin"] = SPIN_TIME
                    nx = ai["x"] - player.x
                    ny = ai["y"] - player.y
                    cross = nx * ai["vy"] - ny * ai["vx"]
                    ai["spin_dir"] = 1 if cross >= 0 else -1

                if boulder_charging:
                    continue

                if now >= player.bump_ready:
                    player.bump_ready = now + 0.1
                    await self.send(player.ws, {
                        "t": "bump",
                        "x": round(player.x, 1), "y": round(player.y, 1),
                        "vx": round(player.vx, 1), "vy": round(player.vy, 1),
                    })
                # Gate on closing speed (approach along the contact normal), not
                # total relative speed: a solid rear-end into same-direction
                # traffic has a small speed delta but a real closing component,
                # while a fast glancing pass has large relative speed but little
                # closing. The closing threshold matches player-vs-player.
                impact_speed = max(closing, relative * 0.35)
                if impact_speed > 80 and now >= player.hit_ready:
                    player.hit_ready = now + 0.5
                    # contact point: the midpoint of the two boxes, where the
                    # crash sparks belong (was the AI's circle rim)
                    cx = (player.x + ai["x"]) / 2
                    cy = (player.y + ai["y"]) / 2
                    await self.send(player.ws, {
                        "t": "hit",
                        "impact": round(impact_speed, 1),
                        "x": round(cx, 1), "y": round(cy, 1),
                        # traffic hit: the client pops TRAFFIC HIT (the AI
                        # rows only tint past 25% damage, so the first few
                        # hits would otherwise read as "no damage")
                        "traffic": True,
                    })
                    ai["damage"] = min(1, ai["damage"] + min(0.25, impact_speed / 2500))
                    ai["cruise"] = self._ai_cruise(ai)
                    await self.broadcast_crash(
                        cx, cy, impact_speed, player.car, exclude={player.id}
                    )
                    # §50 parity: the struck seat hurts too — offline
                    # collideAI crashes the player car on every landed
                    # hit (js/cars.js, impactSpeed > 80). The sim owns
                    # the gauges, so the server has to land the crash or
                    # the client's local FX-damage is overwritten by the
                    # next snapshot (ping-9e4f33: TRAFFIC HIT toast, no
                    # damage on the player bar).
                    loc = self._get_sim_local(player)
                    if loc:
                        self.simmod.crash(self.sim_scene, loc, loc.player,
                                          impact_speed, cx, cy, emit=False)
                        player.dmg = loc.roster[loc.current].damage

    # ------------------------------------------------------------- loop

    def _mirror_sim_to_players(self):
        """Mirror the sim state back to Player objects for snapshot/broadcast.
        Called after sim.step() so the snapshot carries the sim's authoritative
        state. Also mirrors carKey/abilityActive/flying back to Player for the
        server's own logic (bestlap records, crash_car_key, _tick_tag,
        PHASING_CARS, gust_sources)."""
        if self.sim_scene is None:
            return
        sim = self.simmod
        for seat, loc in self.sim_locals.items():
            # find the Player with this slot
            player = next((p for p in self.players.values() if p.slot == seat), None)
            if player is None or not player.joined:
                continue
            # extract the sim state
            state = sim.extract(loc)
            # mirror position/velocity/heading — teleport hop: the handler
            # keeps px/py at the pre-teleport spot so the next _tick_race's
            # segment spans the jump; consume the flag instead of
            # overwriting px/py back to the landing point
            if player.tp_pending:
                player.tp_pending = False
            else:
                player.px, player.py = player.x, player.y
            player.x = state["x"]
            player.y = state["y"]
            player.heading = state["heading"]
            player.vx = state["vx"]
            player.vy = state["vy"]
            # mirror gauges (per-car fuel/damage, per-player boost)
            sim_car = loc.roster[loc.current]
            player.fuel = sim_car.fuel
            player.dmg = sim_car.damage
            player.boost = loc.player.boost
            # mirror car key / ability / flying
            player.car = sim_car.key
            # §58: the sim owns the paintway overlay (scheme presses at the
            # shop cycle it, switch_car clears it) — mirror it for the
            # snapshot's sc field; the client textures own seat + proxies
            player.scheme = loc.scheme
            player.ab = loc.player.abilityActive > 0
            player.fly = loc.player.flying or loc.player.rampFly
            # drift flag for the remote cars' skid particles (was relayed by
            # the old client state messages; the sim's drifting flag is the
            # same predicate net.js used to send)
            player.sk = loc.player.drifting
            # slide flag for direct parity (sk is drifting, a superset of it)
            player.sl = loc.player.sliding
            # mirror HUD prompt
            if 0 <= seat < len(self.sim_scene.huds):
                player.prompt = self.sim_scene.huds[seat].get("prompt", "")
            # §50: sim-mirrored HUD state for the owning client's HUD/audio
            player.speed = loc.player.speed
            player.terrain = loc.player.terrain
            player.fm = loc.fmOpen
            player.fm_hint = loc.fmHint
            player.ability_cd = loc.player.abilityCd
            player.boost_active = loc.player.boostActive

    async def tick_once(self, now: float):
        """One room's tick: §50 server-authoritative sim. The server drives
        tools/sim.py in-process at TICK_HZ; clients send inputs (~60 Hz) and
        render interpolated snapshots. Order: update_ai → sim.step → mirror →
        drain events → resolve_contacts → sync back → update_mode → broadcast.
        """
        # §50: drive the sim if any players have joined
        if self.sim_scene is not None and self.players:
            # set onlineCount for fire_fountain_item's online>=2 checks
            self.sim_scene.onlineCount = len(self.joined_players())
            # gantry posts are solid exactly when the client draws them — race
            # mode, any phase except staging (mirror of js/main.js updateGateFx:
            # on = kind === 'race' && phase !== 'stage'). sim.py defaults the
            # flag True for the parity fixtures and the server never flipped it,
            # so between races the server crashed cars against posts that were
            # never rendered: the "hitting object that's invisible" crashes at
            # the gate lines (ping-1deb73).
            self.sim_scene.gateGantry["visible"] = (
                self.mode == "race" and self.mode_phase != "stage")
            # drive the sim (contacts=False: the server runs its own seat-vs-seat
            # pair loop in resolve_contacts instead)
            self.simmod.step(self.sim_scene, TICK_DT, contacts=False)
            # mirror sim state back to Player objects for snapshot/broadcast
            self._mirror_sim_to_players()
        # AI traffic (server-owned, unchanged)
        self.update_ai(TICK_DT, now)
        # drain sim events: crash / blast / fountain / tow
        await self._drain_sim_events()
        # crash broadcasts (queued by resolve_contacts or sim events)
        for crash in self.crash_queue:
            await self.broadcast_crash(*crash)
        self.crash_queue.clear()
        # seat-vs-seat + player-vs-AI contacts (server authority)
        await self.resolve_contacts(now)
        # sync mutated rows' x/y/vx/vy back to sim (resolve_contacts may have
        # applied spin/damage/impulse to sim cars)
        self._sync_players_to_sim()
        # mode arbitration (race/tag/dance staging, countdown, GO, laps)
        await self.update_mode(now)
        # snapshot broadcast
        await self.broadcast()
        # debug surface: the bounded tick ring (600 rows = 10 s at 60 Hz)
        # + any open marshal-ping watches accrue their evidence rows here
        if self.debug is not None:
            self.debug.record_tick()
            self.debug.watch_tick()

    async def _drain_sim_events(self):
        """Drain the sim's event log and relay the old messages. Crash events
        become broadcast_crash calls; blast events broadcast to all seats;
        fountain events arbitrate the mode; tow events send a popup to the
        seat that triggered them."""
        if self.sim_scene is None:
            return
        for event in self.sim_scene.events:
            # debug surface: the sim's event stream lands in the room's
            # bounded event ring (crash/blast/fountain/tow + anything the
            # sim adds later); events with coordinates also feed any open
            # marshal-ping watch inside their radius
            if self.debug is not None:
                self.debug.record_event(event)
                self.debug.watch_event(event)
            etype = event.get("t")
            if etype == "crash":
                # relay the crash to bystanders (the seat itself gets FX from
                # the snapshot's car state change)
                seat = event.get("seat")
                x, y = event.get("x", 0.0), event.get("y", 0.0)
                impact = event.get("impact", 0.0)
                # find the player with this seat
                player = next((p for p in self.players.values()
                               if p.slot == seat), None)
                car_key = player.car if player else "car_comet"
                # queue for broadcast (CRASH_RADIUS check in broadcast_crash)
                self.crash_queue.append((x, y, impact, car_key))
            elif etype == "blast":
                # broadcast to ALL seats (FX + sound for everyone)
                bx = event.get("x", 0.0)
                by = event.get("y", 0.0)
                await self.broadcast_msg({
                    "t": "blast",
                    "x": round(bx, 1),
                    "y": round(by, 1),
                    "seat": event.get("seat"),
                })
                # AI traffic eats the blast server-side: damage + a decaying
                # knock impulse (update_ai applies kx/ky on top of the driven
                # velocity, since vx/vy are recomputed from heading every
                # tick). Only AI within the compact blast radius takes the hit
                # (§6.6 rework, mirrors BLAST_R in js/cars.js). The shooter's
                # own sim already applied the blast to the player cars.
                for ai in self.ai:
                    adx = ai["x"] - bx
                    ady = ai["y"] - by
                    d = math.hypot(adx, ady)
                    if d > CANNON_BLAST_R:
                        continue
                    ai["damage"] = min(1, ai["damage"] + 0.22)
                    ai["cruise"] = self._ai_cruise(ai)
                    if d > 1:
                        ai["kx"] = ai["kx"] + adx / d * CANNON_KNOCK
                        ai["ky"] = ai["ky"] + ady / d * CANNON_KNOCK
            elif etype == "fountain":
                # arbitrate the mode (start race/tag, stop, restart, dance)
                seat = event.get("seat")
                action = event.get("action")
                kind = event.get("kind")
                player = next((p for p in self.players.values()
                               if p.slot == seat), None)
                if player is not None:
                    await self._handle_fountain_action(player, action, kind)
            elif etype == "tow":
                # send a popup to the seat that triggered the tow
                seat = event.get("seat")
                player = next((p for p in self.players.values()
                               if p.slot == seat), None)
                if player is not None:
                    await self.send(player.ws, {"t": "tow", "seat": seat})
        self.sim_scene.events.clear()

    async def _handle_fountain_action(self, player: Player, action: str, kind: str):
        """Handle a fountain item fired by the sim. The sim's fountain menu
        consumes car1-6 presses and emits {'action', 'kind'} events: 'start'
        carries the mode to open ('race'/'tag'/'dance'), 'stop' ends the
        running one, 'restart' re-stages a running race, 'laps' cycles the
        room's race total (§59); this arbitrates the mode like the old
        handle_mode did."""
        now = time.monotonic()
        if action == "start":
            if self.mode is not None:
                return
            # the mode to open rides in 'kind' — the pre-flip handle_mode wire
            # carried it as 'mode' alongside action 'start'
            if kind == "race":
                await self._start_race(now)
            elif kind == "tag":
                await self._start_tag(now)
            elif kind == "dance":
                await self._start_dance(now)
        elif action == "stop":
            if self.mode is not None:
                await self._end_mode(now)
        elif action == "restart":
            if self.mode is not None:
                await self._restart_mode(now)
        elif action == "laps":
            # §59: cycle the room's race total through LAPS_CHOICES. The sim's
            # gate (the racing flag in fountain_item_state) refuses the press
            # mid-race and never emits the event; this guard is belt-and-
            # suspenders so a stale or foreign event can't change the total
            # under a running race either.
            if self.mode == "race":
                return
            cur = LAPS_BY_COURSE.get(self.course.id, LAPS)
            nxt = LAPS_CHOICES[(LAPS_CHOICES.index(cur) + 1) % len(LAPS_CHOICES)]
            LAPS_BY_COURSE[self.course.id] = nxt
            self.race_laps = nxt
            _save_laps()
            await self.broadcast_msg({"t": "laps", "laps": nxt})

    def _sync_players_to_sim(self):
        """Sync Player objects' mutated state back to the sim. resolve_contacts
        may have applied spin/damage/impulse to sim cars; this ensures the sim
        and Player objects stay in sync for the next tick."""
        if self.sim_scene is None:
            return
        for seat, loc in self.sim_locals.items():
            player = next((p for p in self.players.values() if p.slot == seat), None)
            if player is None or not player.joined:
                continue
            # sync position/velocity/heading (resolve_contacts may have applied
            # spin/impulse to the Player rows)
            loc.player.x = player.x
            loc.player.y = player.y
            loc.player.heading = player.heading
            loc.player.vx = player.vx
            loc.player.vy = player.vy
            # gauges deliberately NOT copied back: the sim is the authority
            # (see _sim_admin_gauges). The mirror ran earlier this tick, so
            # player.fuel/dmg/boost hold pre-resolve_contacts values — copying
            # them back would wipe the crash damage resolve_contacts just
            # applied to the sim cars (the seat-vs-seat no-damage bug). The
            # only Player -> sim gauge writers are _sync_player_to_sim (join/
            # warp) and _sim_admin_gauges (dock commands), both intentional.


async def rooms_tick_loop():
    """The single driver: every tick, run every live room's pass. Rooms are
    built lazily on first join (get_room), so this only sees courses someone
    actually drove onto. A bad room must never kill the driver: if the task
    died the server would keep accepting connections but stop sending
    snapshots, and every client would hang waiting for state that never
    arrives (seen as concurrent MP probe timeouts). Log throttled tracebacks
    per room and carry on."""
    last_err: dict[str, str] = {}
    err_count: dict[str, int] = {}
    while True:
        started = time.monotonic()
        now = started
        for course_id, game in list(ROOMS.items()):
            try:
                await game.tick_once(now)
            except Exception:
                err_count[course_id] = err_count.get(course_id, 0) + 1
                exc = traceback.format_exc()
                if (exc != last_err.get(course_id)
                        or err_count[course_id] % 600 == 1):
                    last_err[course_id] = exc
                    print(f"[tick:{course_id}] error "
                          f"(x{err_count[course_id]}):\n{exc}", flush=True)
        elapsed = time.monotonic() - started
        await asyncio.sleep(max(0.001, TICK_DT - elapsed))


# ---------------------------------------------------------------- web handlers

@web.middleware
async def no_cache_js(request, handler):
    """Always revalidate JS and the page shell so dev changes land on the
    next page load on every client (phones included)."""
    response = await handler(request)
    if (request.path.startswith("/js/") or request.path.startswith("/assets/")
            or request.path in ("/", "/index.html", "/editor.html",
                                "/webgl-test.html", "/sandbox.html")
            or request.path == "/api/build"):
        response.headers["Cache-Control"] = "no-cache"
    return response


async def index(request):
    # explicit UTF-8: read_text() would decode with the locale's preferred
    # encoding (cp1252 on Windows), turning the em dashes into mojibake that
    # the browser then renders as â€"
    html = (BASE / "index.html").read_text(encoding="utf-8")
    # stale-build handshake (§26 addendum): stamp the page with the server's
    # CURRENT build id (per request — see current_build_id); js/buildcheck.js
    # polls /api/build and self-reloads on drift
    html = html.replace(
        "<head>",
        f'<head>\n  <script>window.DV_BUILD = "{current_build_id()}";</script>', 1)
    if os.environ.get("DUSTVALLEY_FORCE_CANVAS"):
        # Test-only hook (same convention as --dev): headless SwiftShader
        # makes Phaser's WebGL path ~5x slower than Canvas2D on CPU-only
        # boxes (measured 88 ms vs 17 ms per frame at identical scene load),
        # and that frame starvation is what drags the timing probes into
        # flakiness. Real users get the explicit WEBGL config (§39 of
        # GRAPHICS-PLAN.md); a browser without WebGL sees the #noWebgl
        # boot overlay instead of a canvas game.
        html = html.replace(
            "<head>",
            "<head>\n  <script>window.FORCE_CANVAS = true;</script>", 1)
    return web.Response(text=html, content_type="text/html")


async def editor_page(request):
    return web.FileResponse(BASE / "editor.html")


async def build_info(request):
    """The server's current build id — js/buildcheck.js compares this against
    the window.DV_BUILD stamped into the page at load (§26 addendum). Computed
    per request so a restart with no new edits doesn't mint a new id."""
    return web.json_response({"build": current_build_id()})


# ---------------------------------------------------------------- MCP debug surface
# /api/debug/* — the HTTP face of race_debug.py (MCP-DEBUG-PLAN.md). The CLI
# (tools/dvctl.mjs) and the MCP adapter (tools/mcp-debug-server.mjs, "dvdebug")
# drive a live race through these routes. Plain HTTP on purpose: a debug tool
# must never consume a roster slot the way a WebSocket client would.
#
# Auth: Authorization: Bearer <DV_DEBUG_TOKEN> on every route. The token is
# generated at boot and printed when the env var is unset, and an explicitly
# blank var disables the whole surface. Loopback-only by default;
# DV_DEBUG_ALLOW_LAN=1 opens the routes to LAN peers (the token still guards
# them). Write paths need DV_DEBUG_WRITE=1, report paths DV_DEBUG_REPORT=1 —
# both enforced server-side here, not just in the adapters.

def _debug_guard(request):
    """Returns (caller, None) when the request may proceed, else
    (None, (message, status)). The caller tag is a hash of the token —
    audit rows never carry the secret itself."""
    if race_debug.DEBUG_TOKEN is None:
        return None, ("debug api disabled on this server", 403)
    if not race_debug.lan_allowed():
        remote = request.remote or ""
        if remote not in ("127.0.0.1", "::1"):
            return None, ("debug api is loopback-only "
                          "(set DV_DEBUG_ALLOW_LAN=1 to open it)", 403)
    header = request.headers.get("Authorization", "")
    scheme, _, token = header.partition(" ")
    if scheme.lower() != "bearer" or not race_debug.check_token(token.strip()):
        return None, ("bad or missing debug token "
                      "(Authorization: Bearer <DV_DEBUG_TOKEN>)", 401)
    return race_debug.caller_identity(token.strip()), None


def _debug_error(message, status=400):
    return web.json_response({"ok": False, "error": message}, status=status)


def _debug_room(request, query=None):
    """Resolve the ?room= parameter to a Game, or an error response."""
    query = query if query is not None else request.query
    room_id = query.get("room")
    if not room_id:
        return None, _debug_error("room parameter is required")
    game = ROOMS.get(room_id)
    if game is None:
        return None, _debug_error(f"unknown room {room_id!r}", 404)
    return game, None


async def debug_rooms(request):
    """GET /api/debug/rooms — the room list (the list_rooms MCP tool)."""
    caller, err = _debug_guard(request)
    if err:
        return _debug_error(err[0], err[1])
    return web.json_response({"ok": True, **race_debug.view(ROOMS)})


async def debug_room(request):
    """GET /api/debug/room?room=&player=&include= — the authoritative view
    (get_room_state). include: any of events,inputs,ticks,ai."""
    caller, err = _debug_guard(request)
    if err:
        return _debug_error(err[0], err[1])
    include = [s for s in (request.query.get("include") or "").split(",")
               if s]
    result = race_debug.view(ROOMS, room=request.query.get("room"),
                             player=request.query.get("player"),
                             include=include)
    if result.get("error"):
        return _debug_error(result["error"], 404)
    return web.json_response({"ok": True, **result})


async def debug_diagnose(request):
    """GET /api/debug/diagnose?room=&player= — ranked stuck diagnosis
    (diagnose_player). Read-only."""
    caller, err = _debug_guard(request)
    if err:
        return _debug_error(err[0], err[1])
    game, bad = _debug_room(request)
    if bad is not None:
        return bad
    player_id = request.query.get("player")
    if not player_id:
        return _debug_error("player parameter is required")
    result = race_debug.diagnose(game, player_id)
    if not result.get("ok"):
        return _debug_error(result.get("error", "diagnose failed"), 404)
    return web.json_response(result)


async def debug_events(request):
    """GET /api/debug/events?room=&kind=&player= — the room's bounded ring
    buffers (get_recent_events). kind: events (default) | inputs | ticks.
    player= narrows to that player's seat."""
    caller, err = _debug_guard(request)
    if err:
        return _debug_error(err[0], err[1])
    game, bad = _debug_room(request)
    if bad is not None:
        return bad
    kind = request.query.get("kind") or "events"
    if kind not in ("events", "inputs", "ticks"):
        return _debug_error("kind must be events|inputs|ticks")
    dbg = game.debug
    rows = list(getattr(dbg, kind)) if dbg is not None else []
    player_id = request.query.get("player")
    if player_id:
        target = next((p for p in game.joined_players()
                       if p.id == player_id), None)
        if target is None:
            return _debug_error(f"no such joined player {player_id!r}", 404)
        rows = [r for r in rows if r.get("seat") == target.slot]
    return web.json_response({"ok": True, "kind": kind, "rows": rows,
                              "bounded": len(rows)})


async def debug_act(request):
    """POST /api/debug/act — the ONLY mutation path (body = the command:
    {kind, room, player, reason, dry_run?, key?, ...}). dry_run defaults to
    true; applying needs DV_DEBUG_WRITE=1."""
    caller, err = _debug_guard(request)
    if err:
        return _debug_error(err[0], err[1])
    try:
        command = await request.json()
    except (json.JSONDecodeError, ValueError):
        return _debug_error("body must be a JSON command object")
    if not isinstance(command, dict):
        return _debug_error("body must be a JSON command object")
    room_id = command.get("room")
    game = ROOMS.get(room_id) if isinstance(room_id, str) else None
    if game is None:
        return _debug_error(f"unknown room {room_id!r}", 404)
    result = await race_debug.act(game, command, caller)
    return web.json_response(result, status=200 if result.get("ok") else 400)


async def debug_capture(request):
    """POST /api/debug/capture {room, player, label} — write a redacted
    incident JSON under DV_INCIDENTS_DIR (capture_incident). Read-only
    against the authoritative state."""
    caller, err = _debug_guard(request)
    if err:
        return _debug_error(err[0], err[1])
    try:
        body = await request.json()
    except (json.JSONDecodeError, ValueError):
        return _debug_error("body must be a JSON object")
    if not isinstance(body, dict):
        return _debug_error("body must be a JSON object")
    game = ROOMS.get(body.get("room")) if isinstance(body.get("room"), str) \
        else None
    if game is None:
        return _debug_error(f"unknown room {body.get('room')!r}", 404)
    result = race_debug.capture(game, body.get("player"), body.get("label"),
                                ping=body.get("ping"))
    return web.json_response(result, status=200 if result.get("ok") else 400)


async def debug_report(request):
    """POST /api/debug/report {incident_id, confirm?} — the report surface.
    Without confirm the markdown draft comes back only (a read tool: token
    auth alone); with confirm: true the draft is filed via `gh issue create
    --body-file`, which file_bug_report itself gates on DV_DEBUG_REPORT=1."""
    caller, err = _debug_guard(request)
    if err:
        return _debug_error(err[0], err[1])
    try:
        body = await request.json()
    except (json.JSONDecodeError, ValueError):
        return _debug_error("body must be a JSON object")
    if not isinstance(body, dict):
        return _debug_error("body must be a JSON object")
    incident_id = body.get("incident_id")
    if not isinstance(incident_id, str) or not incident_id:
        return _debug_error("incident_id is required")
    confirm = body.get("confirm")
    if confirm is True:
        result = await race_debug.file_bug_report(incident_id, confirm)
        return web.json_response(result,
                                 status=200 if result.get("ok") else 400)
    # draft path: render the incident's markdown without filing anything
    path = race_debug.incidents_dir() / f"{incident_id}.json"
    if not path.is_file():
        return _debug_error(f"no incident {incident_id!r}", 404)
    try:
        incident = json.loads(path.read_text("utf-8"))
    except (OSError, ValueError) as error:
        return _debug_error(f"incident unreadable: {error!r}")
    return web.json_response({"ok": True, "incident_id": incident_id,
                              "draft": race_debug.draft_bug_report(incident)})


def _debug_limit(request, name, default, lo, hi):
    """Clamped integer query param (bounded pulls; bad values fall back)."""
    raw = request.query.get(name)
    if raw is None:
        return default
    try:
        val = int(raw)
    except ValueError:
        return default
    return max(lo, min(hi, val))


async def debug_pings(request):
    """GET /api/debug/pings?room=&limit= — the marshal's flagged spots
    (get_pings). room omitted lists every room's recent pings (rows carry
    'room'); each row carries its watch state and row count."""
    caller, err = _debug_guard(request)
    if err:
        return _debug_error(err[0], err[1])
    room = request.query.get("room")
    limit = _debug_limit(request, "limit", race_debug.PING_MAX, 1, 500)
    if room is not None:
        game, bad = _debug_room(request)
        if bad is not None:
            return bad
    return web.json_response({
        "ok": True,
        "pings": race_debug.list_pings(ROOMS, room=room, limit=limit),
    })


async def debug_ping_evidence(request):
    """GET /api/debug/ping-evidence?room=&ping=&limit= — one ping's full
    pull (get_ping_evidence): record + pre-snapshot + watch rows."""
    caller, err = _debug_guard(request)
    if err:
        return _debug_error(err[0], err[1])
    game, bad = _debug_room(request)
    if bad is not None:
        return bad
    ping_id = request.query.get("ping")
    if not ping_id:
        return _debug_error("ping parameter is required")
    limit = _debug_limit(request, "limit", 2000, 1, 10000)
    result = race_debug.ping_evidence(game, ping_id, limit=limit)
    if not result.get("ok"):
        return _debug_error(result.get("error", "ping lookup failed"), 404)
    return web.json_response(result)


async def debug_ping_delete(request):
    """POST /api/debug/ping-delete {room, ping} — drop a resolved marshal
    ping (record + evidence) from the room's ring. Cleanup for the
    marshal: the records are RAM-only, nothing rides the disk, and a
    delete is permanent."""
    caller, err = _debug_guard(request)
    if err:
        return _debug_error(err[0], err[1])
    try:
        body = await request.json()
    except (json.JSONDecodeError, ValueError):
        return _debug_error("body must be a JSON object")
    if not isinstance(body, dict):
        return _debug_error("body must be a JSON object")
    room_id = body.get("room")
    game = ROOMS.get(room_id) if isinstance(room_id, str) else None
    if game is None:
        return _debug_error(f"unknown room {room_id!r}", 404)
    ping_id = body.get("ping")
    if not isinstance(ping_id, str) or not ping_id:
        return _debug_error("ping is required")
    result = race_debug.delete_ping(game, ping_id)
    if not result.get("ok"):
        return _debug_error(result.get("error", "ping delete failed"), 404)
    print(f"[debug] PING-DELETE {ping_id} from room={room_id} "
          f"(rows={result['deleted'].get('rows')})", flush=True)
    return web.json_response(result)


async def debug_local_report(request):
    """POST /api/debug/local-report {incident_id} — file the incident into
    the repo (a reports/ markdown + a BUGS.md stub). Token-gated like any
    debug route; no env gate and no confirm — the marshal-ping path files
    automatically and publishes nothing."""
    caller, err = _debug_guard(request)
    if err:
        return _debug_error(err[0], err[1])
    try:
        body = await request.json()
    except (json.JSONDecodeError, ValueError):
        return _debug_error("body must be a JSON object")
    if not isinstance(body, dict):
        return _debug_error("body must be a JSON object")
    incident_id = body.get("incident_id")
    if not isinstance(incident_id, str) or not incident_id:
        return _debug_error("incident_id is required")
    result = race_debug.file_local_report(incident_id)
    return web.json_response(result, status=200 if result.get("ok") else 400)


async def webgl_test(request):
    return web.FileResponse(BASE / "webgl-test.html")


async def sandbox_page(request):
    return web.FileResponse(BASE / "sandbox.html")


# ---------------------------------------------------------------- course publish
# POST /api/publish: the map editor (editor.html) submits a whole project JSON
# for a NEW course id; this endpoint validates it with the same strictness the
# client's applyCourse needs (ring bands, gates, a valid graph when present),
# writes the .ldtk into assets/courses/ and appends a manifest entry so the
# join form lists the new map on the next reload. Validation is deliberately
# stricter than _course_ldtk: that one falls back field by field when a file
# is off, a PUBLISH must refuse rather than half-register a broken course.

PUBLISH_MAX_BYTES = 8 * 1024 * 1024


def _publish_validate(course_id, name, author, max_players, preview, ldtk):
    """Returns (error message or None). Mirrors the client's applyCourse
    requirements (js/world.js) + _graph_validate, plus manifest hygiene."""
    if not isinstance(course_id, str) or not course_id or len(course_id) > 32 \
            or any(c not in "abcdefghijklmnopqrstuvwxyz0123456789-" for c in course_id):
        return "id must be 1-32 chars of a-z, 0-9 and hyphens"
    if any(e["id"] == course_id for e in COURSES):
        return f"'{course_id}' is already a course"
    if not isinstance(ldtk, dict):
        return "ldtk must be a project object"
    try:
        level = ldtk["levels"][0]
    except (KeyError, IndexError, TypeError):
        return "ldtk has no level"
    if not isinstance(level, dict):
        return "level must be an object"

    w, h = level.get("pxWid"), level.get("pxHei")
    if not isinstance(w, int) or not isinstance(h, int) \
            or not (800 <= w <= 8000) or not (800 <= h <= 8000):
        return "world must be 800-8000 px wide and tall"
    try:
        wall = next((int(f["__value"]) for f in level.get("fieldInstances", [])
                     if f.get("__identifier") == "wall"
                     and isinstance(f.get("__value"), (int, float))), None)
    except (TypeError, KeyError, AttributeError, IndexError):
        # a fieldInstances entry that isn't a field object: refuse cleanly
        # instead of 500ing out of the endpoint
        return "course file is malformed"
    if wall is None or not (40 <= wall <= 400):
        return "course must declare a wall field of 40-400 px"

    gates, bands, spawns = [], [], []
    graph = {"nodes": [], "edges": []}
    fountain_r = None
    try:
        for layer in level.get("layerInstances", []):
            lname = layer.get("__identifier")
            for inst in layer.get("entityInstances", []):
                vals = {f.get("__identifier"): f.get("__value")
                        for f in inst.get("fieldInstances", [])}
                kind = inst.get("__identifier")
                cx = inst["px"][0] + inst["width"] / 2
                cy = inst["px"][1] + inst["height"] / 2
                if lname == "gates" and kind == "Gate":
                    idx = vals.get("index")
                    if not isinstance(idx, int):
                        return "every gate needs an integer index"
                    gates.append((idx, cx, cy))
                elif lname == "traffic" and kind == "AiSpawn":
                    spawns.append(vals)
                elif lname == "roads" and kind == "RoadBand":
                    bands.append((inst["px"][0], inst["px"][1],
                                  inst["width"], inst["height"],
                                  vals.get("band") or "driveway"))
                elif lname == "roadgraph":
                    if kind == "RoadNode":
                        graph["nodes"].append({
                            "name": vals.get("name"), "kind": vals.get("kind"),
                            "goal": vals.get("goal") or "", "x": cx, "y": cy})
                    elif kind == "RoadEdge":
                        graph["edges"].append({
                            "from": vals.get("from"), "to": vals.get("to"),
                            "through": bool(vals.get("through"))})
                elif lname == "services" and kind == "InteractPoint" \
                        and vals.get("kind") == "fountain":
                    fountain_r = vals.get("radius")
    except (TypeError, KeyError, AttributeError, IndexError):
        # an entityInstance/fieldInstance/px that isn't the shape the
        # serializer writes: refuse cleanly instead of 500ing out of the
        # endpoint — a publish must reject, not crash
        return "course file is malformed"

    if len(gates) < 2:
        return ("a race course needs at least two gates — gate 0 is the "
                "start/finish line, plus at least one checkpoint")
    if len({g[0] for g in gates}) != len(gates):
        # both sides sort gates by index; a duplicate makes the order of the
        # two equal-indexed gates file-order luck instead of course data
        return "gate indices must be unique"
    if not all(any(b[4] == n for b in bands)
               for n in ("top", "bottom", "left", "right")):
        return "the map needs all four ring bands (top, bottom, left, right)"
    # A PUBLISHED map must be self-contained: an empty roadgraph would fall
    # back to the built-in Dust Valley graph for AI routing (_course_ldtk
    # tolerates that for old files, a publish must not).
    if not graph["nodes"]:
        return "the map needs a roadgraph (draw a loop with the Node/Edge tools)"
    ok, err = _graph_validate(graph)
    if not ok:
        return f"roadgraph: {err}"
    if any(n.get("kind") == "service" and not n.get("goal")
           for n in graph["nodes"]):
        return "service nodes need a goal (refuel or repair)"
    if spawns:
        loop_len = len(_graph_compile(graph)["nodes"])
        for s in spawns:
            wp = s.get("wp")
            if wp is not None and (not isinstance(wp, int)
                                   or not (0 <= wp < loop_len)):
                return f"AI spawn '{s.get('name') or '?'}' has an out-of-range wp"
    if fountain_r is not None and not isinstance(fountain_r, (int, float)):
        return "fountain radius must be a number"
    if max_players is not None:
        if not isinstance(max_players, int) or not (
                1 <= max_players <= len(_SPAWNS_DEFAULT)):
            return (f"max must be an integer 1-{len(_SPAWNS_DEFAULT)} "
                    "(player spawns are a fixed ring)")
    if not isinstance(name, str) or not name.strip() or len(name) > 64:
        return "name must be 1-64 chars"
    if not isinstance(author, str) or len(author) > 64:
        return "author must be at most 64 chars"
    if not isinstance(preview, str) or len(preview) > 32:
        return "preview must be at most 32 chars"
    return None


async def publish(request):
    """Body: {id, name, author, max?, preview, ldtk}. Writes
    assets/courses/<id>.ldtk + appends the manifest entry (id is immutable:
    an existing id is refused, so the registry can't be silently rewritten)."""
    try:
        payload = json.loads((await request.text()) or "")
    except web.HTTPRequestEntityTooLarge:
        # over client_max_size: aiohttp raises mid-read, before the body is
        # fully buffered — answer with the same JSON shape the editor parses
        return web.json_response({"ok": False, "error": "course file too large"},
                                 status=413)
    except (json.JSONDecodeError, ValueError):
        return web.json_response({"ok": False, "error": "unreadable body"},
                                 status=400)
    if not isinstance(payload, dict):
        return web.json_response({"ok": False, "error": "body must be an object"},
                                 status=400)
    course_id = payload.get("id")
    name = payload.get("name") or (course_id if isinstance(course_id, str) else "")
    author = payload.get("author") or ""
    max_players = payload.get("max")
    preview = payload.get("preview") or "#d4a56a"
    ldtk = payload.get("ldtk")

    err = _publish_validate(course_id, name, author, max_players, preview, ldtk)
    if err:
        return web.json_response({"ok": False, "error": err}, status=400)

    try:
        text = json.dumps(ldtk, indent="\t") + "\n"
        data = text.encode("utf-8")
        if len(data) > PUBLISH_MAX_BYTES:
            return web.json_response({"ok": False, "error": "course file too large"},
                                     status=413)
        COURSES_DIR.mkdir(parents=True, exist_ok=True)
        target = COURSES_DIR / f"{course_id}.ldtk"
        tmp = target.with_suffix(".tmp")
        tmp.write_bytes(data)
        tmp.replace(target)
        entry = {"id": course_id, "name": name, "author": author,
                 "file": f"{course_id}.ldtk", "preview": preview}
        if isinstance(max_players, int):
            entry["max"] = max_players
        # Parse what we just wrote BEFORE touching the manifest or the live
        # registry: a published course must actually load its own file (no
        # silent field-by-field fallback to the built-in constants).
        course = Course(entry)
        if not course.source["course"]:
            target.unlink(missing_ok=True)
            return web.json_response(
                {"ok": False, "error": "course file did not parse cleanly"},
                status=400)
        manifest = COURSES_DIR / "courses.json"
        raw = json.loads(manifest.read_text("utf-8")) if manifest.exists() \
            else {"courses": []}
        if not isinstance(raw.get("courses"), list):
            raw = {"courses": []}
        raw["courses"].append(entry)
        # atomic like the .ldtk write above: a crash mid-write would leave a
        # truncated courses.json, and the startup loader falls back to the
        # built-in defaults on a corrupt manifest — every published map gone
        manifest_tmp = manifest.with_suffix(".tmp")
        manifest_tmp.write_text(json.dumps(raw, indent=2) + "\n",
                                encoding="utf-8")
        manifest_tmp.replace(manifest)
    except OSError as exc:
        return web.json_response({"ok": False, "error": f"write failed: {exc}"},
                                 status=500)
    # Register in memory: COURSES/COURSE_BY_ID are built at startup, and join
    # resolves through COURSE_BY_ID — without this the new map is unjoinable
    # until the next restart.
    COURSES.append(entry)
    COURSE_BY_ID[course_id] = course
    print(f"[publish] {course_id}: {name} by {author or 'unknown'} "
          f"({len(course.gates)} gates, {len(course.ai_defs)} AI)", flush=True)
    return web.json_response({"ok": True, "id": course_id})


WEBGL_REPORT_LOG = BASE / "webgl-reports.log"


async def webgl_report(request):
    """Device / screen / viewport / WebGL stats relayed from the diagnostics
    page (webgl-test.html) — the phone/iPad reporting path: the user opens
    the page on the device, taps SEND, and reads the console + log here.
    Body is capped and the line truncated so a malformed client can't bloat
    the log."""
    try:
        data = await request.text()
    except Exception:
        return web.json_response({"ok": False, "error": "unreadable body"},
                                 status=400)
    if len(data) > 65536:
        return web.json_response({"ok": False, "error": "report too large"},
                                 status=413)
    stamp = time.strftime("%Y-%m-%d %H:%M:%S")
    line = f"[webgl] {stamp} {request.remote}: {data.strip()[:2000]}\n"
    print(line, end="", flush=True)
    try:
        with open(WEBGL_REPORT_LOG, "a", encoding="utf-8") as fh:
            fh.write(line)
    except OSError:
        pass
    return web.json_response({"ok": True, "logged": stamp})


async def send_ws(ws, payload):
    """Send one message to a raw socket — for the pre-join errors that happen
    before a room (and its Game.send) exists."""
    with suppress(Exception):
        await ws.send_str(compact(payload))


def get_room(course_id: str) -> "Game":
    """The room for a course, built (with its AI roster) on first join. The
    Course itself was parsed once at import from the manifest; rooms persist
    after their lobby empties so AI traffic keeps patrolling."""
    room = ROOMS.get(course_id)
    if room is None:
        room = Game(COURSE_BY_ID[course_id])
        room.dev = DEV_MODE
        ROOMS[course_id] = room
        race_debug.attach(room)
        print(f"[room]  {course_id}: opened with {len(room.ai)} AI, "
              f"max {room.max_players}", flush=True)
    return room


async def websocket_handler(request):
    ws = web.WebSocketResponse(heartbeat=30, max_msg_size=2048)
    await ws.prepare(request)

    player = None
    game: Game | None = None
    try:
        first = await asyncio.wait_for(ws.receive(), timeout=10)
        if first.type != WSMsgType.TEXT:
            await send_ws(ws, {"t": "error", "message": "join required"})
            return ws

        try:
            join = json.loads(first.data)
        except (TypeError, ValueError):
            await send_ws(ws, {"t": "error", "message": "bad join"})
            return ws

        if not isinstance(join, dict) or join.get("t") != "join":
            await send_ws(ws, {"t": "error", "message": "join required"})
            return ws

        # §15 Phase 1: the join picks the course; an unknown id is refused
        # before a room is even built.
        course_id = join.get("course")
        if not isinstance(course_id, str) or course_id not in COURSE_BY_ID:
            await send_ws(ws, {"t": "error", "message": "unknown course"})
            await ws.close(code=4000, message=b"unknown course")
            return ws
        game = get_room(course_id)

        if len(game.players) >= game.max_players:
            await game.send(ws, {"t": "full", "max": game.max_players})
            await ws.close(code=4000, message=b"full")
            return ws

        car = join.get("car")
        if car not in VALID_CARS:
            car = "car_comet"
        # §58: the join's paintway — validated against the seat's car (an
        # unknown or off-model key, or a car with no baked variants, lands on
        # STOCK); the welcome echoes the effective value back
        scheme = _valid_scheme(car, join.get("scheme"))
        player = game.add_player(ws, join.get("name"), car, scheme)
        if player is None:
            await game.send(ws, {"t": "full", "max": game.max_players})
            return ws

        await game.send(ws, game.welcome(player))
        # §56: the time-attack board rides right behind the welcome — the
        # widget's target is readable from the first frame in the room
        await game.send(ws, game.ta_info_payload())
        player.joined = True
        print(f"[join]  {player.name} ({player.id}) course {course_id} — "
              f"{len(game.players)}/{game.max_players}", flush=True)

        async for message in ws:
            if message.type == WSMsgType.TEXT:
                try:
                    data = json.loads(message.data)
                except (TypeError, ValueError):
                    continue
                if isinstance(data, dict):
                    kind = data.get("t")
                    if kind == "input":
                        await game.handle_input(player, data)
                    elif kind == "mode":
                        await game.handle_mode(player, data)
                    elif kind == "race_enter":
                        await game.handle_race_enter(player, data)
                    elif kind == "aidev":
                        await game.handle_aidev(player, data)
                    elif kind == "admin_login":
                        await game.handle_admin_login(player, data)
                    elif kind == "admin":
                        await game.handle_admin(player, data)
            elif message.type == WSMsgType.ERROR:
                break
    except asyncio.TimeoutError:
        await send_ws(ws, {"t": "error", "message": "join timeout"})
    except Exception as error:  # keep one bad client from killing the server
        print(f"[error] {error!r}", flush=True)
    finally:
        if player is not None and game is not None:
            game.remove_player(player)
            print(f"[leave] {player.name} ({player.id}) course "
                  f"{game.course.id} — {len(game.players)}/{game.max_players}",
                  flush=True)
        with suppress(Exception):
            await ws.close()
    return ws


async def start_background(app):
    global DEV_MODE
    DEV_MODE = bool(app.get("dev"))
    app["tick_task"] = asyncio.create_task(rooms_tick_loop())


async def stop_background(app):
    task = app.get("tick_task")
    if task is not None:
        task.cancel()
        with suppress(asyncio.CancelledError):
            await task


def create_app(dev: bool = False):
    # client_max_size defaults to 1 MB, which made the publish endpoint's
    # 8 MB cap dead code — aiohttp rejected the body before the handler ever
    # saw it. Wire the cap through so an oversized upload is refused while
    # streaming (bounded memory) instead of buffered whole.
    app = web.Application(middlewares=[no_cache_js],
                          client_max_size=PUBLISH_MAX_BYTES)
    app["dev"] = dev
    app.router.add_get("/", index)
    app.router.add_get("/editor.html", editor_page)
    app.router.add_get("/api/build", build_info)
    app.router.add_post("/api/publish", publish)
    # MCP debug surface (race_debug.py): bearer-token auth, loopback-only by
    # default — see the /api/debug/* block above
    app.router.add_get("/api/debug/rooms", debug_rooms)
    app.router.add_get("/api/debug/room", debug_room)
    app.router.add_get("/api/debug/diagnose", debug_diagnose)
    app.router.add_get("/api/debug/events", debug_events)
    app.router.add_post("/api/debug/act", debug_act)
    app.router.add_post("/api/debug/capture", debug_capture)
    app.router.add_post("/api/debug/report", debug_report)
    app.router.add_get("/api/debug/pings", debug_pings)
    app.router.add_get("/api/debug/ping-evidence", debug_ping_evidence)
    app.router.add_post("/api/debug/ping-delete", debug_ping_delete)
    app.router.add_post("/api/debug/local-report", debug_local_report)
    app.router.add_get("/webgl-test.html", webgl_test)
    app.router.add_get("/sandbox.html", sandbox_page)
    app.router.add_post("/webgl-report", webgl_report)
    app.router.add_get("/ws", websocket_handler)
    app.router.add_static("/js/", BASE / "js")
    # course files resolve against COURSES_DIR (which tests override to a
    # private dir); registered first so the generic /assets/ route below
    # never shadows a published course or the manifest
    app.router.add_static("/assets/courses/", COURSES_DIR)
    app.router.add_static("/assets/", BASE / "assets")
    app.on_startup.append(start_background)
    app.on_cleanup.append(stop_background)
    return app


def lan_ip() -> str:
    sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        sock.connect(("8.8.8.8", 80))
        return sock.getsockname()[0]
    except OSError:
        return "127.0.0.1"
    finally:
        sock.close()


def main():
    # ping-952773: Windows quantizes asyncio timer waits to the system tick
    # (15.6 ms by default), so the tick loop's `sleep(TICK_DT - elapsed)`
    # really slept 15.5 ms or 31 ms instead of ~16 ms — the sim advanced
    # 1/60 s per iteration while iterations took 23-31 ms, running the whole
    # game at 0.54-0.73x real time ("slow acceleration": measured 0→300 px/s
    # took 2.2 s instead of 1.33 s). Raising the process timer resolution to
    # 1 ms restores ~60 Hz ticking (measured: the tick-shape loop went from
    # a 31.0 ms median to 17.5 ms). The request dies with the process, so no
    # timeEndPeriod is needed; on other platforms this is a no-op.
    if sys.platform == "win32":
        try:
            import ctypes
            ctypes.windll.winmm.timeBeginPeriod(1)
        except Exception:
            pass

    parser = argparse.ArgumentParser(description="Dust Valley multiplayer server")
    parser.add_argument("--host", default="0.0.0.0")
    parser.add_argument("--port", type=int, default=8000)
    parser.add_argument("--dev", action="store_true",
                        help="enable dev-only probe hooks (aidev message)")
    args = parser.parse_args()

    print("Dust Valley multiplayer", flush=True)
    print(f"  local: http://localhost:{args.port}", flush=True)
    print(f"  LAN:   http://{lan_ip()}:{args.port}", flush=True)
    print(f"  map editor: http://localhost:{args.port}/editor.html", flush=True)
    print(f"  webgl test: http://localhost:{args.port}/webgl-test.html", flush=True)
    print(f"  webgl reports: {WEBGL_REPORT_LOG.name} (+ console)", flush=True)
    for course in COURSES:
        c = COURSE_BY_ID[course["id"]]
        print(f"  course {c.id}: {c.name} — up to {c.max_players} drivers",
              flush=True)
    if ADMIN_PASSWORD:
        note = ("  (generated — set ADMIN_PASSWORD to override)"
                if ADMIN_PASSWORD_GENERATED else "  (from ADMIN_PASSWORD)")
        print(f"  admin password: {ADMIN_PASSWORD}{note}", flush=True)
    else:
        print("  admin: disabled (ADMIN_PASSWORD explicitly blank)",
              flush=True)
    if race_debug.DEBUG_TOKEN:
        note = ("  (generated — set DV_DEBUG_TOKEN to override)"
                if race_debug.DEBUG_TOKEN_GENERATED else "  (from DV_DEBUG_TOKEN)")
        print(f"  debug token: {race_debug.DEBUG_TOKEN}{note}", flush=True)
        print("  debug api: /api/debug/* (Bearer auth)", flush=True)
    else:
        print("  debug api: disabled (DV_DEBUG_TOKEN explicitly blank)",
              flush=True)
    if args.dev:
        print("  DEV MODE: aidev probe hook enabled", flush=True)
    # incident bundles carry a server log tail: tee stdout into the ring
    sys.stdout = race_debug.install_log_tee(sys.stdout)

    try:
        web.run_app(
            create_app(dev=args.dev),
            host=args.host,
            port=args.port,
            print=None,
            access_log=None,
        )
    except OSError as error:
        print(f"\nCould not start on port {args.port}: {error}", flush=True)
        print(f"Stop the other server, or run: python server.py --port {args.port + 1}", flush=True)
        raise SystemExit(1)
    except KeyboardInterrupt:
        print("\nServer stopped.", flush=True)


if __name__ == "__main__":
    main()
