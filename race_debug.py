"""race_debug.py — MCP live-race debug + incident reporting (MCP-DEBUG-PLAN.md).

The debug surface for a live race: read-only inspection (view / diagnose /
capture) and one gated mutation path (act). Everything here runs in the
server process against the authoritative state — there is no second physics
implementation and no client round-trip. The HTTP routes live in server.py
(/api/debug/*); the CLI (tools/dvctl.mjs) and the MCP adapter
(tools/mcp-debug-server.mjs, named "dvdebug") talk to those routes.

Design rules (the plan's, in one place):

- view / diagnose / capture are READ-ONLY: they never mutate authoritative
  state. Only act() does, and only with a non-empty reason, behind
  DV_DEBUG_WRITE=1, with dry_run support and an idempotency key.
- Recovery (act unstuck) reuses the server's parsed collision surface
  (course bands / buildings / gate posts / fountain basin / parked cars) to
  find a safe point on the road graph, zeroes transient velocity, and sets
  prev_x/prev_y to the destination so a recovery can never credit a gate.
  Race fields (last_gate_at, gate, lap_at, pos, fin, best laps) are never
  touched by recovery.
- Bounded ring buffers (600 ticks = 10 s at 60 Hz) hold events/inputs/ticks
  per room; incidents are written as redacted JSON under DV_INCIDENTS_DIR.
- Marshal pings flag a spot on the map; the ping itself opens a bounded
  evidence watch at once (the rings are too shallow for an AI to ask after
  the fact), and filed reports land in the tracked reports/ dir plus a
  BUGS.md stub (DV_REPORTS_DIR / DV_BUGS_FILE override for probes). The gh
  filing channel honours DV_GH_BIN so probes can swap in a fake.
- Tokens/passwords/cookies never appear in logs, incident bundles or
  responses (redact() scrubs them by key name and by value).
"""

from __future__ import annotations

import asyncio
import collections
import hashlib
import hmac
import json
import math
import os
import re
import secrets
import subprocess
import time
from contextlib import suppress
from pathlib import Path

BASE = Path(__file__).resolve().parent

# ---------------------------------------------------------------- env gates

def _flag(name: str) -> bool:
    return os.environ.get(name) == "1"


def write_enabled() -> bool:
    """Mutation gate: act() only applies when DV_DEBUG_WRITE=1."""
    return _flag("DV_DEBUG_WRITE")


def report_enabled() -> bool:
    """Report gate: draft/file bug reports need DV_DEBUG_REPORT=1."""
    return _flag("DV_DEBUG_REPORT")


def lan_allowed() -> bool:
    """Loopback-only by default; DV_DEBUG_ALLOW_LAN=1 opens the routes to
    non-loopback peers (the token still guards them)."""
    return _flag("DV_DEBUG_ALLOW_LAN")


def incidents_dir() -> Path:
    d = os.environ.get("DV_INCIDENTS_DIR")
    return Path(d) if d else BASE / "incidents"


def reports_dir() -> Path:
    """Filed local reports land here (tracked; DV_REPORTS_DIR overrides)."""
    d = os.environ.get("DV_REPORTS_DIR")
    return Path(d) if d else BASE / "reports"


def bugs_file() -> Path:
    """The repo's BUGS.md the report stubs are prepended to (DV_BUGS_FILE
    overrides — probes point it at a temp copy so the real file is safe)."""
    d = os.environ.get("DV_BUGS_FILE")
    return Path(d) if d else BASE / "BUGS.md"


def gh_bin() -> str:
    """The gh executable: plain 'gh' from PATH, or DV_GH_BIN. Probes point the
    override at a fake so the filing path runs without ever near a real issue
    — a PATH-prepended fake alone is NOT enough on Windows: the loader tries
    every PATHEXT extension across all PATH dirs, so an installed gh.exe beats
    a fake gh.cmd no matter where the fake sits in the list."""
    return os.environ.get("DV_GH_BIN") or "gh"


# ---------------------------------------------------------------- auth token
# DV_DEBUG_TOKEN unset -> generated at boot (main() prints it); explicitly
# blank -> the whole debug surface is disabled (every route answers 403).

_env_token = os.environ.get("DV_DEBUG_TOKEN")
if _env_token is None:
    DEBUG_TOKEN = secrets.token_hex(16)
    DEBUG_TOKEN_GENERATED = True
elif not _env_token.strip():
    DEBUG_TOKEN = None
    DEBUG_TOKEN_GENERATED = False
else:
    DEBUG_TOKEN = _env_token.strip()
    DEBUG_TOKEN_GENERATED = False


def caller_identity(token: str) -> str:
    """Non-reversible caller tag for the audit trail — a short hash of the
    bearer token, never the token itself."""
    return "tok-" + hashlib.sha256(token.encode()).hexdigest()[:10]


def check_token(presented: str) -> bool:
    if DEBUG_TOKEN is None or not presented:
        return False
    return hmac.compare_digest(presented, DEBUG_TOKEN)


# ---------------------------------------------------------------- log tail

LOG_TAIL = collections.deque(maxlen=200)


def log_tail() -> list:
    return list(LOG_TAIL)


class _LogTee:
    """stdout wrapper: records every line into LOG_TAIL (the incident
    bundle's 'server log tail') while passing through untouched."""

    def __init__(self, stream):
        self._stream = stream
        self._buf = ""

    def write(self, data):
        self._buf += data
        while "\n" in self._buf:
            line, self._buf = self._buf.split("\n", 1)
            LOG_TAIL.append(line[:400])
        return self._stream.write(data)

    def flush(self):
        self._stream.flush()

    def isatty(self):
        return self._stream.isatty()

    def __getattr__(self, name):
        return getattr(self._stream, name)


def install_log_tee(stream):
    return _LogTee(stream)


# ---------------------------------------------------------------- ring buffers

BUFFER_TICKS = 600        # 10 s at TICK_HZ=60
BUFFER_EVENTS = 600
BUFFER_INPUTS = 600
BUFFER_AUDIT = 200
BUFFER_KEYS = 100         # idempotency keys kept
STALE_INPUT_S = 2.0       # no input this long -> no_input diagnosis
STUCK_SPEED = 8.0         # px/s below which "moving" is false

# ---------------------------------------------------------------- marshal pings
# A marshal ping flags a spot; the server records it and opens a bounded
# evidence watch at once (the room rings are only ~10 s deep, so the moment
# that earned the ping must not scroll away before an AI looks at it).

PING_RADIUS = float(os.environ.get("DV_PING_RADIUS", "300"))
PING_WATCH_S = float(os.environ.get("DV_PING_WATCH_S", "30"))
PING_MAX = 50             # ping records kept per room
PING_WATCH_CAP = 1800     # watch rows per ping (30 s at 60 Hz)
PING_WATCH_KEPT = 8       # pings whose watch rows are retained
PING_PRE_ROWS = 120       # ring rows captured per pre-snapshot (2 s)
NOTE_MAX = 200            # marshal note cap


class RoomDebug:
    """Per-room debug session: the bounded ring buffers + the idempotency
    cache + the last-input book-join diagnose uses."""

    def __init__(self, game):
        self.game = game
        self.events = collections.deque(maxlen=BUFFER_EVENTS)
        self.inputs = collections.deque(maxlen=BUFFER_INPUTS)
        self.ticks = collections.deque(maxlen=BUFFER_TICKS)
        self.audit = collections.deque(maxlen=BUFFER_AUDIT)
        self.keys: collections.OrderedDict = collections.OrderedDict()
        self.last_input: dict[int, float] = {}
        self.joined_at: dict[int, float] = {}
        # marshal pings: newest-last ring; each ping carries a pre-snapshot
        # (taken the instant it landed) and, while its window is open, a
        # bounded watch deque of nearby-actor rows
        self.pings = collections.deque(maxlen=PING_MAX)

    # -- recording hooks (called from server.py; never raise into the tick)

    def note_join(self, seat: int):
        now = time.monotonic()
        self.joined_at[seat] = now
        self.last_input[seat] = now
        self.events.append({"t": round(now, 3), "kind": "join", "seat": seat})

    def record_input(self, player, data):
        now = time.monotonic()
        self.last_input[player.slot] = now
        holds = data.get("holds") if isinstance(data.get("holds"), dict) else {}
        presses = data.get("presses") if isinstance(data.get("presses"), list) else []
        axis = data.get("axis") if isinstance(data.get("axis"), dict) else {}
        self.inputs.append({
            "t": round(now, 3),
            "seat": player.slot,
            "holds": sorted(k for k, v in holds.items() if v),
            "presses": [p for p in presses if isinstance(p, str)][:6],
            "throttle": round(float(axis.get("throttle", 0.0) or 0.0), 3),
            "steer": round(float(axis.get("steer", 0.0) or 0.0), 3),
        })

    def record_event(self, event: dict):
        now = time.monotonic()
        # the sim tags events with 't' (crash/blast/fountain/tow/...); keep
        # that under 'kind' so the row's own 't' stays the timestamp
        row = {"t": round(now, 3), "kind": event.get("t", "?")}
        row.update({k: v for k, v in event.items() if k != "t"})
        self.events.append(row)

    def record_tick(self):
        game = self.game
        row = {"t": round(time.monotonic(), 3), "mode": game.mode,
               "phase": game.mode_phase, "players": []}
        for p in game.joined_players():
            row["players"].append({
                "id": p.id, "x": round(p.x, 1), "y": round(p.y, 1),
                "h": round(p.heading, 2), "spd": round(p.speed, 1),
                "fuel": round(p.fuel, 2), "dmg": round(p.dmg, 2),
            })
        self.ticks.append(row)

    def audit_row(self, row: dict):
        self.audit.append(row)

    # -- marshal pings: note_ping opens the watch, watch_tick/watch_event
    #    accrue its evidence from the server tick loop (no agent round-trip)

    def note_ping(self, player, x: float, y: float, note):
        """Record a marshal ping at (x, y) and open its evidence watch at
        once: a pre-snapshot of the ring buffers (the *before* context, kept
        from the live rings before they scroll away) plus a bounded per-tick
        watch of every actor inside PING_RADIUS until PING_WATCH_S seconds
        have passed. Returns the ping record."""
        now = time.monotonic()
        ping = {
            "id": "ping-" + secrets.token_hex(3),
            "t": round(now, 3),
            "wall": time.strftime("%Y-%m-%dT%H:%M:%S%z"),
            "x": round(float(x), 1), "y": round(float(y), 1),
            "by": getattr(player, "name", None) or "?",
            "note": (note or "").strip()[:NOTE_MAX],
            "ends_at": now + PING_WATCH_S,
            "state": "active",
            "rows": 0,
            "pre": self._ping_pre_snapshot(x, y),
            "watch": collections.deque(maxlen=PING_WATCH_CAP),
        }
        self.pings.append(ping)
        # only the most recent PING_WATCH_KEPT pings keep their watch rows;
        # older ones keep their record + pre-snapshot (bounded memory)
        with_watch = [p for p in self.pings if p["watch"] is not None]
        for old in with_watch[:-PING_WATCH_KEPT]:
            old["watch"] = None
        return ping

    def _ping_pre_snapshot(self, x: float, y: float):
        r = PING_RADIUS
        actors = []
        for p in self.game.joined_players():
            if math.hypot(p.x - x, p.y - y) <= r:
                actors.append(_actor_row(p))
        for ai in self.game.ai:
            if math.hypot(ai["x"] - x, ai["y"] - y) <= r:
                actors.append(_ai_row(ai))
        return {
            "t": round(time.monotonic(), 3),
            "radius": PING_RADIUS,
            "actors": actors,
            "events": list(self.events)[-PING_PRE_ROWS:],
            "inputs": list(self.inputs)[-PING_PRE_ROWS:],
            "ticks": list(self.ticks)[-PING_PRE_ROWS:],
        }

    def watch_tick(self):
        """One watch pass per active ping (called every server tick, after
        record_tick): a row per nearby actor, plus sealing expired windows."""
        now = time.monotonic()
        for ping in list(self.pings):
            if ping["state"] != "active":
                continue
            if now >= ping["ends_at"]:
                ping["state"] = "complete"
                continue
            if ping["watch"] is None:
                continue
            px, py = ping["x"], ping["y"]
            stamp = round(now, 3)
            for p in self.game.joined_players():
                if math.hypot(p.x - px, p.y - py) <= PING_RADIUS:
                    ping["watch"].append({"t": stamp, "actor": _actor_row(p)})
                    ping["rows"] += 1
            for ai in self.game.ai:
                if math.hypot(ai["x"] - px, ai["y"] - py) <= PING_RADIUS:
                    ping["watch"].append({"t": stamp, "actor": _ai_row(ai)})
                    ping["rows"] += 1

    def watch_event(self, event: dict):
        """A sim event (crash/blast/...) inside an open watch radius lands
        in that ping's evidence (events without coordinates can't be
        attributed to a spot, so they are skipped)."""
        now = time.monotonic()
        x, y = event.get("x"), event.get("y")
        if not isinstance(x, (int, float)) or not isinstance(y, (int, float)):
            return
        for ping in list(self.pings):
            if ping["state"] != "active" or ping["watch"] is None:
                continue
            if now >= ping["ends_at"]:
                continue  # watch_tick seals it on the next pass
            if math.hypot(x - ping["x"], y - ping["y"]) <= PING_RADIUS:
                row = {"t": round(now, 3),
                       "event": {k: v for k, v in event.items()
                                 if k != "t"}}
                ping["watch"].append(row)
                ping["rows"] += 1

    # -- idempotency

    def key_seen(self, key: str):
        return self.keys.get(key)

    def key_remember(self, key: str, result: dict):
        self.keys[key] = result
        while len(self.keys) > BUFFER_KEYS:
            self.keys.popitem(last=False)


def attach(game):
    """Idempotently bind a RoomDebug to a Game (called from get_room)."""
    if getattr(game, "debug", None) is None:
        game.debug = RoomDebug(game)
    return game.debug


def _debug(game):
    return getattr(game, "debug", None)


# ---------------------------------------------------------------- geometry

PLAYER_RADIUS = 14.0
GATE_POST_R = 7.0


def _point_in_rect(x, y, rect, pad=0.0):
    rx, ry, rw, rh = rect[0], rect[1], rect[2], rect[3]
    return (rx - pad <= x <= rx + rw + pad
            and ry - pad <= y <= ry + rh + pad)


def _circle_hit(x, y, cx, cy, r):
    return (x - cx) ** 2 + (y - cy) ** 2 <= r ** 2


def obstacles(game):
    """The room's static collision surface as (kind, shape) tuples — the
    parsed course geometry the sim/resolve_contacts already collide with.
    Shapes: ('rect', x, y, w, h) top-left / ('circle', x, y, r) /
    ('point', x, y, r). Buildings are centre-based in the course data (the
    sim's obb_mtv treats x/y as the box centre with w/2, h/2 half-extents),
    so they are converted here; parked cars carry radius 14 exactly like
    createParkedCars; gate posts are squares of half-size GATE_POST_R, so
    their circle stands in uses the half-diagonal reach."""
    course = game.course
    out = []
    for b in course.buildings:
        out.append(("rect", b["x"] - b["w"] / 2.0, b["y"] - b["h"] / 2.0,
                    b["w"], b["h"]))
    for px, py in course.gate_posts:
        out.append(("point", px, py, GATE_POST_R * 1.5))
    if course.basin:
        out.append(("circle", course.basin[0], course.basin[1],
                    course.basin[2]))
    for parked in course.parked:
        out.append(("circle", parked["x"], parked["y"],
                    parked.get("radius", 14.0)))
    return out


def is_clear(game, x, y, margin=PLAYER_RADIUS + 2.0, ignore_seat=None):
    """True when (x, y) sits clear of every obstacle at `margin` px: world
    walls, buildings, gate posts, the fountain basin, parked cars, other
    joined players and AI traffic. The clearance test recovery uses before
    it commits a warp."""
    course = game.course
    pad = margin
    # world walls: the car's body must stay inside
    if x < course.wall + pad or y < course.wall + pad \
            or x > course.w - course.wall - pad \
            or y > course.h - course.wall - pad:
        return False
    for ob in obstacles(game):
        kind = ob[0]
        if kind == "rect":
            if _point_in_rect(x, y, ob[1:5], pad):
                return False
        elif kind == "circle":
            if _circle_hit(x, y, ob[1], ob[2], ob[3] + pad):
                return False
        else:  # point: gate posts (square-ish, radius covers the half-size)
            if _circle_hit(x, y, ob[1], ob[2], ob[3] + pad):
                return False
    # other cars (players + AI) need room to be driven away from
    for p in game.joined_players():
        if ignore_seat is not None and p.slot == ignore_seat:
            continue
        if math.hypot(p.x - x, p.y - y) < 2 * PLAYER_RADIUS + 8.0:
            return False
    for ai in game.ai:
        if math.hypot(ai["x"] - x, ai["y"] - y) < 2 * PLAYER_RADIUS + 8.0:
            return False
    return True


def on_road(game, x, y, pad=0.0):
    """Inside any road band (optionally grown by pad px)."""
    for b in game.course.bands:
        if _point_in_rect(x, y, b, pad):
            return True
    return False


def _loop_sampler(game):
    """(total_len, point_at(s)) over the patrol loop's ordered nodes."""
    nodes = game.course.graph["nodes"]
    segs = []
    total = 0.0
    n = len(nodes)
    for i in range(n):
        a, b = nodes[i], nodes[(i + 1) % n]
        dx, dy = b["x"] - a["x"], b["y"] - a["y"]
        seg_len = math.hypot(dx, dy)
        segs.append((a["x"], a["y"], dx, dy, seg_len, total))
        total += seg_len
        if n < 2 or total <= 0:
            return total, lambda s: (nodes[0]["x"], nodes[0]["y"])

    def point_at(s):
        s %= total
        for ax, ay, dx, dy, seg_len, s0 in segs:
            if s0 <= s <= s0 + seg_len:
                t = (s - s0) / seg_len if seg_len else 0.0
                return ax + dx * t, ay + dy * t
        last = segs[-1]
        return last[0] + last[2], last[1] + last[3]

    return total, point_at


def loop_direction(game, x, y):
    """The traffic heading at the loop point nearest (x, y): forward is
    (sin h, -cos h), so heading = atan2(dx, -dy) along the segment."""
    nodes = game.course.graph["nodes"]
    n = len(nodes)
    best_i, best_d = 0, float("inf")
    for i in range(n):
        a, b = nodes[i], nodes[(i + 1) % n]
        dx, dy = b["x"] - a["x"], b["y"] - a["y"]
        len2 = dx * dx + dy * dy
        t = ((x - a["x"]) * dx + (y - a["y"]) * dy) / len2 if len2 else 0.0
        t = max(0.0, min(1.0, t))
        d = math.hypot(x - (a["x"] + dx * t), y - (a["y"] + dy * t))
        if d < best_d:
            best_d, best_i = d, i
    a, b = nodes[best_i], nodes[(best_i + 1) % n]
    return math.atan2(b["x"] - a["x"], -(b["y"] - a["y"]))


def find_safe_road_point(game, player, max_walk=60.0, step=5.0):
    """The nearest safe point on the road graph to (player.x, player.y):
    project onto the patrol loop, then walk along it (both directions, in
    `step` px hops up to `max_walk`) until a point clears every obstacle.
    Returns {x, y, heading} or None when nothing nearby is clear."""
    x, y = player.x, player.y
    total, point_at = _loop_sampler(game)
    if total <= 0:
        return None
    # project onto the nearest loop segment: its start offset along the
    # loop + the projection t give the along-loop distance of the car
    nodes = game.course.graph["nodes"]
    n = len(nodes)
    best_s, best_d = 0.0, float("inf")
    acc = 0.0
    for i in range(n):
        a, b = nodes[i], nodes[(i + 1) % n]
        dx, dy = b["x"] - a["x"], b["y"] - a["y"]
        l2 = dx * dx + dy * dy
        sl = math.sqrt(l2)
        t = ((x - a["x"]) * dx + (y - a["y"]) * dy) / l2 if l2 else 0.0
        t = max(0.0, min(1.0, t))
        d = math.hypot(x - (a["x"] + dx * t), y - (a["y"] + dy * t))
        if d < best_d:
            best_d = d
            best_s = acc + sl * t
        acc += sl
    candidates = []
    dist = 0.0
    while dist <= max_walk + 1e-9:
        for sign in ((1.0,) if dist == 0 else (1.0, -1.0)):
            px, py = point_at(best_s + sign * dist)
            if is_clear(game, px, py, ignore_seat=player.slot):
                candidates.append((px, py))
        dist += step
    if not candidates:
        return None
    # nearest clear candidate wins
    candidates.sort(key=lambda pt: (pt[0] - x) ** 2 + (pt[1] - y) ** 2)
    cx, cy = candidates[0]
    return {"x": round(cx, 1), "y": round(cy, 1),
            "heading": round(loop_direction(game, cx, cy), 3)}


# ---------------------------------------------------------------- view

def _actor_row(p):
    """Compact per-tick row for a joined player (the ping watch shape)."""
    return {
        "kind": "player", "id": p.id, "name": p.name,
        "x": round(p.x, 1), "y": round(p.y, 1),
        "h": round(p.heading, 2), "spd": round(p.speed, 1),
        "terrain": p.terrain, "fuel": round(p.fuel, 2),
        "dmg": round(p.dmg, 2), "boost": round(p.boost, 2),
        "gate": p.gate, "lap": p.lap, "pos": p.pos,
    }


def _ai_row(ai):
    """Compact per-tick row for an AI traffic car (the ping watch shape)."""
    return {
        "kind": "ai", "id": ai["id"], "key": ai.get("key"),
        "x": round(ai["x"], 1), "y": round(ai["y"], 1),
        "h": round(ai["heading"], 2), "spd": round(ai.get("speed", 0.0), 1),
        "fuel": round(ai.get("fuel", 0.0), 2),
        "dmg": round(ai.get("damage", 0.0), 2),
    }


def player_rows(game):
    """Authoritative per-player rows for the view/diagnose/incident
    surfaces (Player fields + the sim Local's physics extract)."""
    rows = []
    dbg = _debug(game)
    for p in game.joined_players():
        loc = game.sim_locals.get(p.slot) if game.sim_scene else None
        row = {
            "id": p.id, "name": p.name, "car": p.car, "slot": p.slot,
            "x": round(p.x, 1), "y": round(p.y, 1),
            "heading": round(p.heading, 3),
            "speed": round(p.speed, 1),
            "vx": round(p.vx, 1), "vy": round(p.vy, 1),
            "fuel": round(p.fuel, 3), "dmg": round(p.dmg, 3),
            "boost": round(p.boost, 3),
            "terrain": p.terrain, "fly": bool(p.fly), "ab": bool(p.ab),
            "gate": p.gate, "lap": p.lap, "pos": p.pos, "fin": bool(p.fin),
            "ft": round(p.ft, 2),
            "px": round(p.px, 1), "py": round(p.py, 1),
        }
        if loc is not None:
            sp = loc.player
            car = loc.roster[loc.current]
            row["sim"] = {
                "spin": round(sp.spin, 3),
                "crashCooldown": round(sp.crashCooldown, 3),
                "startGrace": round(sp.startGrace, 3),
                "abilityCd": round(sp.abilityCd, 3),
                "abilityActive": round(sp.abilityActive, 3),
                "ghost": bool(sp.ghost),
                "drifting": bool(sp.drifting),
                "sliding": bool(sp.sliding),
                "flying": bool(sp.flying),
                "towTimer": round(sp.towTimer, 3),
                "carFuel": round(car.fuel, 3),
                "carDamage": round(car.damage, 3),
            }
        if dbg is not None:
            age = dbg.last_input.get(p.slot)
            row["input_age"] = round(time.monotonic() - age, 2) \
                if age is not None else None
        rows.append(row)
    return rows


# ---------------------------------------------------------------- marshal pings

def find_ping(dbg, ping_id):
    """The ping record with this id in the room's ring, or None."""
    if dbg is None:
        return None
    for ping in dbg.pings:
        if ping["id"] == ping_id:
            return ping
    return None


def ping_record(ping, with_evidence=False, limit=None):
    """A ping's outward row: identity + watch state, optionally the
    pre-snapshot and watch rows (the evidence pull)."""
    rec = {
        "id": ping["id"], "t": ping["t"], "wall": ping["wall"],
        "x": ping["x"], "y": ping["y"], "by": ping["by"],
        "note": ping["note"], "state": ping["state"],
        "rows": ping["rows"],
        "truncated": ping["rows"] > PING_WATCH_CAP,
        "watch_rows": len(ping["watch"]) if ping["watch"] is not None else 0,
        "watch_kept": ping["watch"] is not None,
    }
    if with_evidence:
        rec["pre"] = ping["pre"]
        rows = list(ping["watch"]) if ping["watch"] is not None else []
        if limit is not None and len(rows) > limit:
            rows = rows[-limit:]
        rec["watch"] = rows
    return rec


def list_pings(rooms, room=None, limit=PING_MAX):
    """Recent marshal pings, newest first. room=None lists every room's
    (rows carry 'room'); room=<id> narrows to one room."""
    out = []
    for cid, game in rooms.items():
        if room is not None and cid != room:
            continue
        dbg = _debug(game)
        if dbg is None:
            continue
        for ping in list(dbg.pings)[-max(1, limit):]:
            row = ping_record(ping)
            row["room"] = cid
            out.append(row)
    out.sort(key=lambda r: r["t"], reverse=True)
    return out


def ping_evidence(game, ping_id, limit=2000):
    """One ping's full pull: record + pre-snapshot + watch rows."""
    ping = find_ping(_debug(game), ping_id)
    if ping is None:
        return {"ok": False, "error": f"unknown ping {ping_id!r}"}
    return {"ok": True, "ping": ping_record(ping, with_evidence=True,
                                            limit=limit)}


def delete_ping(game, ping_id):
    """Drop one marshal ping — record, pre-snapshot and watch rows — from
    the room's ring: the marshal's cleanup once a flagged spot is resolved
    (or a mis-ping is spotted). RAM-only, so nothing is written anywhere
    and the evidence is gone for good; an active watch simply stops (the
    tick/event walkers iterate the ring)."""
    dbg = _debug(game)
    if dbg is None:
        return {"ok": False, "error": "no debug session for this room"}
    ping = find_ping(dbg, ping_id)
    if ping is None:
        return {"ok": False, "error": f"unknown ping {ping_id!r}"}
    dbg.pings.remove(ping)
    return {"ok": True, "deleted": ping_record(ping)}


def note_ping(game, player, x, y, note):
    """Record a marshal ping and open its evidence watch (called from
    handle_admin when the dock's PING SPOT lands)."""
    dbg = _debug(game) or attach(game)
    return dbg.note_ping(player, x, y, note)


def view(rooms, room=None, player=None, include=()):
    """READ-ONLY room/player inspection.

    rooms: {course_id: Game}. room: course id (None -> the room list only).
    player: player id to narrow the rows. include: any of 'events',
    'inputs', 'ticks', 'ai' — each adds that ring buffer / AI list to the
    room payload (ticks are the heaviest; ask for them deliberately)."""
    include = set(include or ())
    out = {"rooms": []}
    for cid, game in rooms.items():
        if room is not None and cid != room:
            continue
        entry = {
            "id": cid, "name": game.course.name,
            "players": len(game.joined_players()), "max": game.max_players,
            "mode": game.mode, "phase": game.mode_phase,
            "ai_speed_pct": round(game.ai_speed_pct, 1),
        }
        if room is None:
            out["rooms"].append(entry)
            continue
        dbg = _debug(game)
        rows = player_rows(game)
        if player is not None:
            rows = [r for r in rows if r["id"] == player]
        entry["players"] = rows
        if "ai" in include:
            entry["ai"] = [{"id": a["id"], "x": round(a["x"], 1),
                            "y": round(a["y"], 1), "key": a["key"],
                            "fuel": round(a["fuel"], 2),
                            "damage": round(a["damage"], 2)}
                           for a in game.ai]
        if dbg is not None:
            if "events" in include:
                entry["events"] = list(dbg.events)
            if "inputs" in include:
                entry["inputs"] = list(dbg.inputs)
            if "ticks" in include:
                entry["ticks"] = list(dbg.ticks)
        out["room"] = entry
    if room is not None and "room" not in out:
        out["error"] = f"unknown room {room!r}"
    return out


# ---------------------------------------------------------------- diagnose

# The plan's canonical rank order — first match wins as "primary".
REASON_ORDER = [
    "no_input", "sand_speed_cap", "wall_contact", "gate_post_contact",
    "building_contact", "car_stack", "fuel_empty", "damage_cap",
    "ability_lock", "assist_wedge", "offroad", "phase_grace",
]

REASON_HINTS = {
    "no_input": "network problem: the client stopped sending inputs — "
                "check the connection, do not teleport the car away",
    "sand_speed_cap": "the car is on sand, where the speed cap applies — "
                      "drive back to the road band",
    "wall_contact": "recover with act unstuck (road strategy)",
    "gate_post_contact": "recover with act unstuck (road strategy)",
    "building_contact": "recover with act unstuck (road strategy)",
    "car_stack": "cars are stacked — act unstuck one of them",
    "fuel_empty": "refuel with act refuel (or act unstuck strategy=service)",
    "damage_cap": "repair with act repair (or act unstuck strategy=service)",
    "ability_lock": "ability is on cooldown — wait it out",
    "assist_wedge": "advisory: the assist driver may be wedged — request "
                    "manual control or recover the car",
    "offroad": "the car is off the road bands — steer back onto the ring",
    "phase_grace": "a grace/phase window is active — nothing to fix",
}


def _sim_player(game, player_id):
    for p in game.joined_players():
        if p.id == player_id:
            return p
    return None


def diagnose(game, player_id):
    """READ-ONLY ranked diagnosis for one player. Returns the full reason
    list (ranked, plan order) plus the primary reason and per-reason hints.
    Never mutates anything."""
    dbg = _debug(game)
    player = _sim_player(game, player_id)
    if player is None:
        return {"ok": False, "error": f"no such joined player {player_id!r}"}
    loc = game.sim_locals.get(player.slot) if game.sim_scene else None
    now = time.monotonic()
    found = []

    def add(reason, detail, **evidence):
        found.append({"reason": reason, "detail": detail,
                      **{k: v for k, v in evidence.items()}})

    # no_input: stale/absent input stream — a network problem, ranked first
    # because with a dead input stream nothing else can be acted on.
    if dbg is not None:
        age = now - dbg.last_input.get(player.slot, dbg.joined_at.get(player.slot, now))
        if age > STALE_INPUT_S:
            add("no_input",
                f"no input for {age:.1f}s — reported as a network problem, "
                "not a teleport target", input_age=round(age, 2))

    sp = loc.player if loc is not None else None
    car = loc.roster[loc.current] if loc is not None else None
    speed = math.hypot(player.vx, player.vy)

    if sp is not None and sp.terrain == "sand" and speed < 80.0:
        add("sand_speed_cap",
            f"on sand at {speed:.0f} px/s — sand caps the car's speed",
            terrain=sp.terrain, speed=round(speed, 1))
    # wall contact: the sim's own terrain probe says 'wall' within the wall
    # margin, confirmed against the parsed bounds
    course = game.course
    near_wall = (player.x < course.wall + PLAYER_RADIUS + 1.0
                 or player.y < course.wall + PLAYER_RADIUS + 1.0
                 or player.x > course.w - course.wall - PLAYER_RADIUS - 1.0
                 or player.y > course.h - course.wall - PLAYER_RADIUS - 1.0)
    if (sp is not None and sp.terrain == "wall") or near_wall:
        add("wall_contact", "the car body overlaps the world wall",
            x=round(player.x, 1), y=round(player.y, 1))
    # gate posts
    for px, py in course.gate_posts:
        d = math.hypot(player.x - px, player.y - py)
        if d <= PLAYER_RADIUS + GATE_POST_R + 2.0:
            add("gate_post_contact",
                f"the car body overlaps a gate post ({px:.0f}, {py:.0f})",
                post=[round(px, 1), round(py, 1)], distance=round(d, 1))
            break
    # buildings (centre-based boxes, like the sim's collide_buildings)
    for b in course.buildings:
        bx, by = b["x"] - b["w"] / 2.0, b["y"] - b["h"] / 2.0
        if _point_in_rect(player.x, player.y, (bx, by, b["w"], b["h"]),
                          PLAYER_RADIUS):
            add("building_contact",
                f"the car body overlaps a building at ({b['x']:.0f}, "
                f"{b['y']:.0f})", building=[b["x"], b["y"], b["w"], b["h"]])
            break
    # car stack: another car right on top of this one, both barely moving
    for other in game.joined_players():
        if other.id == player.id:
            continue
        d = math.hypot(player.x - other.x, player.y - other.y)
        other_speed = math.hypot(other.vx, other.vy)
        if d <= 2 * PLAYER_RADIUS + 4.0 and speed < STUCK_SPEED \
                and other_speed < STUCK_SPEED:
            add("car_stack",
                f"stacked with {other.name} ({other.id}) at {d:.0f} px, "
                "both barely moving", stacked_with=other.id,
                distance=round(d, 1))
            break
    if car is not None and car.fuel <= 0.005:
        add("fuel_empty", "the tank is empty — the car cannot drive",
            fuel=round(car.fuel, 3))
    if car is not None and car.damage >= 0.99:
        add("damage_cap", "the car is at full damage — performance is "
            "crippled", damage=round(car.damage, 3))
    if sp is not None and sp.abilityCd > 0.05:
        add("ability_lock",
            f"ability on cooldown for {sp.abilityCd:.1f}s",
            ability_cd=round(sp.abilityCd, 2))
    if sp is not None and speed < STUCK_SPEED and sp.terrain == "road" \
            and (dbg is None or now - dbg.last_input.get(player.slot, now) > 3.0):
        add("assist_wedge",
            "stationary on the road with no input — an assist driver wedged "
            "is possible (advisory only: autopilot is client-side)",
            speed=round(speed, 1))
    if sp is not None and sp.terrain != "road" and not near_wall:
        add("offroad", f"the car is on {sp.terrain} (outside the road bands)",
            terrain=sp.terrain)
    if sp is not None and (sp.startGrace > 0 or sp.ghost):
        add("phase_grace",
            "a start-grace/phase window is active — the car is temporarily "
            "special, nothing to fix")

    found.sort(key=lambda r: REASON_ORDER.index(r["reason"])
               if r["reason"] in REASON_ORDER else len(REASON_ORDER))
    primary = found[0]["reason"] if found else None
    return {
        "ok": True,
        "player": player_id,
        "mode": game.mode, "phase": game.mode_phase,
        "reasons": found,
        "primary": primary,
        "hints": [REASON_HINTS[r] for r in (primary,) if r and r in REASON_HINTS],
        "summary": (f"{primary}: {found[0]['detail']}" if found
                    else "no stuck condition detected"),
    }


# ---------------------------------------------------------------- act

ACT_KINDS = ("unstuck", "set_gauge", "repair", "refuel",
             "request_autopilot", "set_ai_pace", "control_mode", "kick")


def _require_player(game, command):
    pid = command.get("player")
    for p in game.joined_players():
        if p.id == pid:
            return p
    return None


def _snapshot_fields(p):
    """The state an act mutates — the audit trail's before/after rows."""
    return {"x": round(p.x, 1), "y": round(p.y, 1),
            "heading": round(p.heading, 3),
            "fuel": round(p.fuel, 3), "dmg": round(p.dmg, 3),
            "boost": round(p.boost, 3),
            "gate": p.gate, "lap": p.lap, "pos": p.pos, "fin": bool(p.fin),
            "last_gate_at": round(p.last_gate_at, 3)}


def _race_fields(p):
    """Race bookkeeping recovery must NEVER touch (kept for the audit's
    after-row so a probe can diff them)."""
    return {"gate": p.gate, "lap": p.lap, "pos": p.pos, "fin": bool(p.fin),
            "ft": round(p.ft, 2), "laps": list(p.laps), "pb": bool(p.pb),
            "last_gate_at": round(p.last_gate_at, 3)}


async def act(game, command, caller):
    """The ONLY mutation path. command: {kind, room-implicit, player,
    reason, dry_run?, key?, ...kind fields}. Rules:

    - every mutation needs a non-empty reason;
    - dry_run defaults to True — the preview never touches state;
    - applying needs DV_DEBUG_WRITE=1 on top of dry_run=False;
    - an idempotency key replays the first applied result;
    - every call (dry or applied) lands in the room's audit ring with
      caller identity + before/after rows."""
    dbg = _debug(game)
    if not isinstance(command, dict):
        return {"ok": False, "error": "act needs a command object"}
    kind = command.get("kind")
    if kind not in ACT_KINDS:
        return {"ok": False, "error": f"unknown act kind {kind!r}",
                "kinds": list(ACT_KINDS)}
    reason = command.get("reason")
    if not isinstance(reason, str) or not reason.strip():
        return {"ok": False, "error": "every mutation needs a non-empty reason"}
    dry_run = command.get("dry_run", True)
    if not isinstance(dry_run, bool):
        return {"ok": False, "error": "dry_run must be a boolean"}
    key = command.get("key")
    if key is not None and (not isinstance(key, str) or not key.strip()):
        return {"ok": False, "error": "key must be a non-empty string"}

    # destructive kinds carry a second gate: confirm: true on top of
    # dry_run=False (MCP-DEBUG-PLAN.md command table — kick, and control_mode
    # restart / race start). The preview path needs no confirm.
    if not dry_run:
        if kind == "kick" and not command.get("confirm"):
            return {"ok": False, "error": "kick needs confirm: true"}
        if kind == "control_mode":
            action = command.get("action")
            if action == "restart" and not command.get("confirm"):
                return {"ok": False,
                        "error": "control_mode restart needs confirm: true"}
            if action == "start" and command.get("mode") == "race" \
                    and not command.get("confirm"):
                return {"ok": False,
                        "error": "race start needs confirm: true"}

    if not dry_run and not write_enabled():
        return {"ok": False,
                "error": "DV_DEBUG_WRITE=1 is required to apply changes"}

    # idempotency: a repeat of an applied key replays its result
    if key is not None and not dry_run and dbg is not None:
        seen = dbg.key_seen(key)
        if seen is not None:
            replay = dict(seen)
            replay["idempotent"] = True
            return replay

    player = None
    if kind not in ("set_ai_pace", "control_mode"):
        player = _require_player(game, command)
        if player is None:
            return {"ok": False,
                    "error": f"no such joined player {command.get('player')!r}"}
    before = _snapshot_fields(player) if player is not None else None
    race_before = _race_fields(player) if player is not None else None

    try:
        result = await _act_kind(game, player, kind, command, dry_run)
    except Exception as error:  # a debug tool must never kill the server
        result = {"ok": False, "error": f"act failed: {error!r}"}

    applied = bool(result.get("ok")) and not dry_run
    after = _snapshot_fields(player) if (player is not None and applied) else None
    if dbg is not None:
        dbg.audit_row({
            "t": round(time.monotonic(), 3),
            "caller": caller, "kind": kind, "room": game.course.id,
            "player": player.id if player is not None else None,
            "reason": reason.strip(), "dry_run": dry_run, "key": key,
            "args": {k: v for k, v in command.items()
                     if k not in ("reason", "dry_run", "key")},
            "before": before, "after": after,
            "result_ok": bool(result.get("ok")),
        })
    result = dict(result)
    result["reason"] = reason.strip()
    result["dry_run"] = dry_run
    if race_before is not None and player is not None:
        result["race_fields_unchanged"] = (_race_fields(player) == race_before) \
            if not dry_run else None
    # Remember the FINAL result — reason/dry_run/race_fields_unchanged
    # included — so an idempotent replay hands back exactly what the first
    # apply answered (the plan: a repeat of an applied key replays it).
    if dbg is not None and key is not None and applied:
        dbg.key_remember(key, result)
    if applied:
        print(f"[debug] ACT {kind} by {caller} room={game.course.id} "
              f"player={player.id if player else '-'}: {reason.strip()}",
              flush=True)
    else:
        print(f"[debug] ACT{'(dry)' if dry_run else ''} {kind} by {caller} "
              f"room={game.course.id}: {reason.strip()}", flush=True)
    return result


async def _act_kind(game, player, kind, command, dry_run):
    if kind == "unstuck":
        return await _act_unstuck(game, player, command, dry_run)
    if kind == "set_gauge":
        return _act_set_gauge(game, player, command, dry_run)
    if kind == "repair":
        return _act_gauge_simple(game, player, "repair", dry_run,
                                 gauge="damage", value=0.0)
    if kind == "refuel":
        return _act_gauge_simple(game, player, "refuel", dry_run,
                                 gauge="fuel", value=1.0)
    if kind == "request_autopilot":
        return _act_request_autopilot(game, player, command, dry_run)
    if kind == "set_ai_pace":
        return _act_set_ai_pace(game, command, dry_run)
    if kind == "control_mode":
        return await _act_control_mode(game, command, dry_run)
    if kind == "kick":
        return await _act_kick(game, player, command, dry_run)
    return {"ok": False, "error": f"unhandled kind {kind!r}"}


async def _apply_unstuck(game, player, dest):
    """Commit an unstuck warp: move the car + its sim Local to dest with
    momentum zeroed, and pin prev_x/prev_y AT the destination so the gate
    crossing test can never credit a pass. Race fields are untouched."""
    x, y = dest["x"], dest["y"]
    # the gate crossing test measures (px, py) -> (x, y): pinning both ends
    # at the destination makes any recovery un-creditable by construction
    player.px, player.py = x, y
    player.x, player.y = x, y
    if "heading" in dest:
        player.heading = dest["heading"]
    game._sim_warp(player, x, y)
    loc = game._get_sim_local(player)
    if loc is not None:
        sp = loc.player
        sp.spin = 0.0
        sp.gkx = 0.0
        sp.gky = 0.0
        sp.towTimer = 0.0
        sp.sliding = False
        sp.drifting = False
    await game.send(player.ws, {
        "t": "admin_note",
        "text": "the marshals un-stuck your car",
    })
    # the regular tick broadcast carries the new snapshot; push one now so
    # the recovery is visible immediately
    await game.broadcast()


async def _act_unstuck(game, player, command, dry_run):
    strategy = command.get("strategy", "road")
    if strategy not in ("road", "grid", "service"):
        return {"ok": False,
                "error": "strategy must be road|grid|service"}
    if dry_run:
        preview = _unstuck_preview(game, player, command)
        preview["dry_run"] = True
        return preview

    if strategy == "grid":
        # stage/countdown may re-grid freely; a LIVE race needs an explicit
        # confirm — re-gridding mid-race is disruptive by design
        racing = game.mode == "race" and game.mode_phase == "racing"
        if racing and not command.get("confirm"):
            return {"ok": False,
                    "error": "grid strategy during a live race needs "
                             "confirm: true"}
        slot = game.course.grid[player.slot % len(game.course.grid)]
        dest = {"x": round(slot[0], 1), "y": round(slot[1], 1),
                "heading": round(slot[2], 3)}
    elif strategy == "service":
        # only when the diagnosis actually calls for service
        diag = diagnose(game, player.id)
        reasons = {r["reason"] for r in diag.get("reasons", [])}
        if "fuel_empty" not in reasons and "damage_cap" not in reasons:
            return {"ok": False,
                    "error": "service strategy needs a fuel_empty or "
                             "damage_cap diagnosis",
                    "diagnosis": diag.get("primary")}
        if "fuel_empty" in reasons:
            svc = game.course.service.get("refuel")
            bay, kind = (svc["bay"], "refuel") if svc else (None, None)
        else:
            svc = game.course.service.get("repair")
            bay, kind = (svc["bay"], "repair") if svc else (None, None)
        if not bay:
            return {"ok": False, "error": "the course has no service bay "
                    f"for {kind}"}
        dest = {"x": round(bay[0], 1), "y": round(bay[1], 1)}
    else:  # road
        dest = find_safe_road_point(game, player)
        if dest is None:
            return {"ok": False,
                    "error": "no safe point on the road graph near the car"}

    await _apply_unstuck(game, player, dest)
    result = {"ok": True, "strategy": strategy, "dest": dest}
    if strategy == "service":
        # the bay visit doubles as the service visit when the diagnosis
        # asked for it
        if kind == "refuel":
            await _act_gauge_simple(game, player, "refuel", False,
                                    gauge="fuel", value=1.0)
        else:
            await _act_gauge_simple(game, player, "repair", False,
                                    gauge="damage", value=0.0)
        result["serviced"] = kind
    return result


def _unstuck_preview(game, player, command):
    """dry_run preview for every strategy — what WOULD happen, no writes."""
    strategy = command.get("strategy", "road")
    out = {"ok": True, "dry_run": True, "strategy": strategy,
           "from": {"x": round(player.x, 1), "y": round(player.y, 1)}}
    if strategy == "road":
        dest = find_safe_road_point(game, player)
        out["dest"] = dest
        out["preview_ok"] = dest is not None
        if dest is None:
            out["error"] = "no safe point on the road graph near the car"
    elif strategy == "grid":
        racing = game.mode == "race" and game.mode_phase == "racing"
        slot = game.course.grid[player.slot % len(game.course.grid)]
        out["dest"] = {"x": round(slot[0], 1), "y": round(slot[1], 1),
                       "heading": round(slot[2], 3)}
        out["needs_confirm"] = racing and not command.get("confirm")
    else:
        diag = diagnose(game, player.id)
        reasons = {r["reason"] for r in diag.get("reasons", [])}
        wants = "fuel_empty" if "fuel_empty" in reasons else \
            ("damage_cap" if "damage_cap" in reasons else None)
        svc_key = "refuel" if wants == "fuel_empty" else "repair"
        svc = game.course.service.get(svc_key) if wants else None
        out["diagnosis"] = diag.get("primary")
        out["preview_ok"] = bool(wants and svc)
        out["dest"] = {"x": round(svc["bay"][0], 1),
                       "y": round(svc["bay"][1], 1)} if svc else None
        out["serviced"] = svc_key if (wants and svc) else None
        if not wants:
            out["error"] = "service strategy needs a fuel_empty or " \
                           "damage_cap diagnosis"
    return out


def _act_set_gauge(game, player, command, dry_run):
    gauge = command.get("gauge")
    value = command.get("value")
    if gauge not in ("fuel", "damage", "boost"):
        return {"ok": False, "error": "gauge must be fuel|damage|boost"}
    if not isinstance(value, (int, float)) or isinstance(value, bool) \
            or not (0.0 <= float(value) <= 1.0):
        return {"ok": False, "error": "value must be 0..1"}
    value = float(value)
    if dry_run:
        return {"ok": True, "dry_run": True, "gauge": gauge, "value": value,
                "current": {"fuel": player.fuel, "damage": player.dmg,
                            "boost": player.boost}[gauge]}
    player.fuel = value if gauge == "fuel" else player.fuel
    player.dmg = value if gauge == "damage" else player.dmg
    player.boost = value if gauge == "boost" else player.boost
    game._sim_admin_gauges(
        player,
        fuel=value if gauge == "fuel" else None,
        damage=value if gauge == "damage" else None,
        boost=value if gauge == "boost" else None,
    )
    _toast_player(game, player, "the marshals tuned your car")
    return {"ok": True, "gauge": gauge, "value": value}


async def _act_gauge_simple(game, player, kind, dry_run, *, gauge, value):
    field = "dmg" if gauge == "damage" else "fuel"
    if dry_run:
        return {"ok": True, "dry_run": True, "kind": kind,
                "current": getattr(player, field)}
    setattr(player, field, value)
    game._sim_admin_gauges(
        player,
        fuel=value if gauge == "fuel" else None,
        damage=value if gauge == "damage" else None,
    )
    text = ("the marshals repaired your car" if kind == "repair"
            else "the marshals refueled your car")
    await _toast_player(game, player, text)
    return {"ok": True, "kind": kind, "gauge": gauge, "value": value}


async def _toast_player(game, player, text):
    with suppress(Exception):
        await game.send(player.ws, {"t": "admin_note", "text": text})


async def _act_request_autopilot(game, player, command, dry_run):
    mode = command.get("mode")
    if mode not in ("manual", "assist", "kid"):
        return {"ok": False, "error": "mode must be manual|assist|kid"}
    if dry_run:
        return {"ok": True, "dry_run": True, "mode": mode,
                "note": "advisory only — autopilot stays client-side"}
    # advisory only: the server cannot drive the client's input generator,
    # it can only ask. The toast carries the request to the driver.
    await _toast_player(game, player,
                        f"the marshal requests {mode} driving mode")
    return {"ok": True, "mode": mode, "advisory": True}


def _act_set_ai_pace(game, command, dry_run):
    pct = command.get("pct")
    if not isinstance(pct, (int, float)) or isinstance(pct, bool):
        return {"ok": False, "error": "pct must be a number"}
    pct = float(pct)
    if not (10.0 <= pct <= 200.0):
        return {"ok": False, "error": "pct must be 10..200"}
    if dry_run:
        return {"ok": True, "dry_run": True, "pct": pct,
                "current": game.ai_speed_pct}
    game.ai_speed_pct = pct
    for ai in game.ai:
        ai["cruise"] = game._ai_cruise(ai)
    return {"ok": True, "pct": pct}


async def _act_control_mode(game, command, dry_run):
    action = command.get("action")
    if action not in ("start", "stop", "restart"):
        return {"ok": False, "error": "action must be start|stop|restart"}
    mode = command.get("mode")
    if dry_run:
        return {"ok": True, "dry_run": True, "action": action,
                "mode": mode, "current": game.mode}
    now = time.monotonic()
    if action == "stop":
        if game.mode is None:
            return {"ok": False, "error": "no mode is running"}
        await game._end_mode(now)
        return {"ok": True, "action": action, "mode": None}
    if action == "restart":
        if game.mode is None:
            return {"ok": False, "error": "no mode is running"}
        await game._restart_mode(now)
        return {"ok": True, "action": action, "mode": game.mode}
    # start
    if mode not in ("race", "tag", "dance"):
        return {"ok": False, "error": "start needs mode race|tag|dance"}
    racers = game.joined_players()
    # §57: race starts solo — one driver is enough (the same tag-only rule as
    # the admin dock handler in server.py); only tag keeps the 2+ requirement.
    # A race start with zero joined players is a no-op downstream (_start_race
    # refuses an empty room), mirroring the dock.
    if mode == "tag" and len(racers) < 2:
        return {"ok": False, "error": "tag needs 2+ players",
                "joined": len(racers)}
    if game.mode is not None:
        await game._end_mode(now)
    if mode == "race":
        await game._start_race(now)
    elif mode == "tag":
        await game._start_tag(now)
    else:
        await game._start_dance(now)
    return {"ok": True, "action": action, "mode": game.mode}


async def _act_kick(game, player, command, dry_run):
    reason = command.get("kick_reason") or ""
    if dry_run:
        return {"ok": True, "dry_run": True, "target": player.id,
                "name": player.name}
    reason_str = reason if isinstance(reason, str) and reason.strip() \
        else "removed by a marshal"
    await game.send(player.ws, {"t": "kicked", "reason": reason_str})
    with suppress(Exception):
        await player.ws.close(code=4002, message=b"kicked")
    # the ws handler's finally block runs remove_player
    return {"ok": True, "kicked": player.id}


# ---------------------------------------------------------------- capture

SECRET_KEY_RE = re.compile(
    r"(token|password|passwd|cookie|secret|authorization|auth|apikey|"
    r"api_key|credential)", re.IGNORECASE)


def redact(obj):
    """Scrub secrets out of an incident payload: any dict key that smells
    like a credential is replaced, and every string has the live token /
    admin password values swapped for '***' (defense in depth — the
    key-name pass already catches the structured ones)."""
    secrets_values = []
    if DEBUG_TOKEN:
        secrets_values.append(DEBUG_TOKEN)
    try:
        from server import ADMIN_PASSWORD
        if ADMIN_PASSWORD:
            secrets_values.append(ADMIN_PASSWORD)
    except Exception:
        pass

    def scrub_str(s):
        for val in secrets_values:
            if val and val in s:
                s = s.replace(val, "***")
        return s

    def walk(o):
        if isinstance(o, dict):
            return {k: ("***" if SECRET_KEY_RE.search(str(k)) else walk(v))
                    for k, v in o.items()}
        if isinstance(o, (list, tuple)):
            return [walk(v) for v in o]
        if isinstance(o, str):
            return scrub_str(o)
        return o

    return walk(obj)


def course_file_hash(game):
    """sha256 of the course file the room runs (None when unreadable)."""
    try:
        from server import COURSES_DIR
        path = COURSES_DIR / game.course.file
        return hashlib.sha256(path.read_bytes()).hexdigest()
    except Exception:
        return None


def _incident_id():
    return "inc-{}-{}".format(
        time.strftime("%Y%m%d-%H%M%S"), secrets.token_hex(3))


def capture(game, player_id, label, ping=None):
    """READ-ONLY snapshot of a room into a redacted incident JSON under
    DV_INCIDENTS_DIR. Returns {ok, incident_id, path}. Never mutates
    authoritative state — it only reads rings + the current view. A ping
    reference (marshal-ping id) embeds that ping's pre-snapshot and watch
    rows, so a report filed later carries the evidence even if the room's
    rings have moved on."""
    dbg = _debug(game)
    if not isinstance(label, str) or not label.strip():
        return {"ok": False, "error": "capture needs a non-empty label"}
    if ping is not None:
        found = find_ping(dbg, ping) if isinstance(ping, str) else None
        if found is None:
            return {"ok": False, "error": f"unknown ping {ping!r}"}
    try:
        from server import current_build_id
        build = current_build_id()
    except Exception:
        build = None
    incident = {
        "id": _incident_id(),
        "created_unix": round(time.time(), 3),
        "created_iso": time.strftime("%Y-%m-%dT%H:%M:%S%z"),
        "build": build,
        "course": {"id": game.course.id, "file_hash": course_file_hash(game)},
        "tick": _sim_tick(game),
        "monotonic": round(time.monotonic(), 3),
        "mode": game.mode, "phase": game.mode_phase,
        "label": label.strip(),
        "diagnosis": diagnose(game, player_id),
        "players": player_rows(game),
        "events": list(dbg.events) if dbg is not None else [],
        "inputs": list(dbg.inputs) if dbg is not None else [],
        "ticks": list(dbg.ticks) if dbg is not None else [],
        "audit": list(dbg.audit) if dbg is not None else [],
        "log_tail": log_tail(),
    }
    if ping is not None:
        incident["ping"] = ping_record(found, with_evidence=True)
    payload = redact(incident)
    try:
        d = incidents_dir()
        d.mkdir(parents=True, exist_ok=True)
        path = d / f"{payload['id']}.json"
        path.write_text(json.dumps(payload, indent=2) + "\n", "utf-8")
    except OSError as error:
        return {"ok": False, "error": f"could not write incident: {error!r}"}
    print(f"[debug] CAPTURE {payload['id']} by room={game.course.id} "
          f"label={payload['label']!r}", flush=True)
    return {"ok": True, "incident_id": payload["id"], "path": str(path)}


def _sim_tick(game):
    scene = game.sim_scene
    tick = getattr(scene, "tick", None)
    return tick if isinstance(tick, int) else None


# ---------------------------------------------------------------- bug reports


def draft_bug_report(incident: dict) -> str:
    """The markdown draft both report tools share: title + the incident's
    story (diagnosis, race fields, recent history, audit, log tail)."""
    diag = incident.get("diagnosis") or {}
    reasons = diag.get("reasons") or []
    lines = [
        f"### Dust Valley incident `{incident.get('id')}` — "
        f"{incident.get('label')}",
        "",
        f"- **Course:** {incident.get('course', {}).get('id')} "
        f"(file `{(incident.get('course') or {}).get('file_hash', '?')[:12]}`)",
        f"- **Build:** `{incident.get('build')}`",
        f"- **Mode:** {incident.get('mode')} / {incident.get('phase')}",
        f"- **Diagnosis:** {diag.get('summary')}",
        "",
        "#### Ranked reasons",
        "",
    ]
    if reasons:
        for r in reasons:
            lines.append(f"- `{r['reason']}` — {r['detail']}")
    else:
        lines.append("- (none)")
    lines += ["", "#### Player rows", "", "```json",
              json.dumps(incident.get("players"), indent=1), "```",
              "", "#### Recent events", "", "```json",
              json.dumps((incident.get("events") or [])[-40:], indent=1),
              "```",
              "", "#### Audit trail", "", "```json",
              json.dumps(incident.get("audit"), indent=1), "```",
              "", "#### Server log tail", "", "```",
              "\n".join(incident.get("log_tail") or []), "```", ""]
    ping = incident.get("ping")
    if ping:
        note = f" — {ping['note']}" if ping.get("note") else ""
        lines += [
            "#### Marshal ping", "",
            f"- **Ping:** `{ping.get('id')}` at ({ping.get('x')}, "
            f"{ping.get('y')}) flagged by {ping.get('by')}{note}",
            f"- **Watch:** {ping.get('state')}, "
            f"{ping.get('watch_rows')} evidence rows"
            + (" (truncated to the tail)" if ping.get("truncated") else ""),
            "", "Pre-snapshot:", "", "```json",
            json.dumps(ping.get("pre"), indent=1), "```",
            "", "Watch rows (tail):", "", "```json",
            json.dumps((ping.get("watch") or [])[-120:], indent=1), "```", "",
        ]
    return "\n".join(lines)


async def file_bug_report(incident_id, confirm):
    """File the incident as a gh issue — only with confirm: true and
    DV_DEBUG_REPORT=1. The body goes through --body-file so nothing
    sensitive rides on a command line; output is redacted either way."""
    if not report_enabled():
        return {"ok": False, "error": "DV_DEBUG_REPORT=1 is required"}
    if confirm is not True:
        return {"ok": False, "error": "file_bug_report needs confirm: true"}
    d = incidents_dir()
    path = d / f"{incident_id}.json"
    if not path.is_file():
        return {"ok": False, "error": f"no incident {incident_id!r}"}
    try:
        incident = json.loads(path.read_text("utf-8"))
    except (OSError, ValueError) as error:
        return {"ok": False, "error": f"incident unreadable: {error!r}"}
    body = draft_bug_report(incident)
    body_path = d / f"{incident_id}.md"
    body_path.write_text(body, "utf-8")
    title = f"[incident] {incident_id} — {incident.get('label', '')}"
    try:
        # to_thread: the gh call does network I/O and can take seconds —
        # blocking it here would freeze the whole server event loop (ticks,
        # WebSocket heartbeats, every other request) for the duration
        proc = await asyncio.to_thread(
            subprocess.run,
            [gh_bin(), "issue", "create", "--title", title,
             "--body-file", str(body_path)],
            capture_output=True, text=True, timeout=30)
    except FileNotFoundError:
        return {"ok": False,
                "error": "gh CLI not available on this server"}
    except subprocess.TimeoutExpired:
        return {"ok": False, "error": "gh issue create timed out"}
    if proc.returncode != 0:
        return {"ok": False, "error": "gh issue create failed",
                "stderr": redact(proc.stderr[-500:])}
    return {"ok": True, "incident_id": incident_id,
            "stdout": redact(proc.stdout.strip()[:300])}


def file_local_report(incident_id):
    """File an incident into the repo — the marshal-ping report sink: a full
    evidence markdown under DV_REPORTS_DIR plus a stub at the top of BUGS.md's
    '## Open' section. Automatic by design (no confirm, no env gate, nothing
    published); files land uncommitted — committing follows the repo's normal
    protocol. The incident is redacted again on the way out (defense in depth
    over the capture-time redaction)."""
    d = incidents_dir()
    path = d / f"{incident_id}.json"
    if not path.is_file():
        return {"ok": False, "error": f"no incident {incident_id!r}"}
    try:
        incident = json.loads(path.read_text("utf-8"))
    except (OSError, ValueError) as error:
        return {"ok": False, "error": f"incident unreadable: {error!r}"}
    incident = redact(incident)
    body = draft_bug_report(incident)
    rdir = reports_dir()
    try:
        rdir.mkdir(parents=True, exist_ok=True)
        fname = f"{time.strftime('%Y%m%d')}-{incident_id}.md"
        rpath = rdir / fname
        rpath.write_text(body, "utf-8")
    except OSError as error:
        return {"ok": False, "error": f"could not write report: {error!r}"}
    stub = _bugs_stub(incident, fname)
    print(f"[debug] LOCAL REPORT {incident_id} -> {rpath} "
          f"(bugs: {stub})", flush=True)
    return {"ok": True, "incident_id": incident_id,
            "report": str(rpath), "bugs_stub": stub}


def _bugs_stub(incident, report_name):
    """One-line entry at the top of BUGS.md's '## Open' section, matching the
    file's format. Returns a short status string ('stubbed' / 'already
    stubbed' / the failure)."""
    ping = incident.get("ping") or {}
    ping_ref = f" via marshal ping {ping['id']}" if ping.get("id") else ""
    title = (incident.get("label") or incident.get("id") or "incident")[:80]
    summary = str((incident.get("diagnosis") or {}).get("summary") or
                  "see report")
    first = re.split(r"[.!]\s", summary)[0].strip()[:200] or "see report"
    line = (f"- **{title}** (reported in play "
            f"{time.strftime('%Y-%m-%d')}{ping_ref}; "
            f"evidence: {report_name}): {first}")
    p = bugs_file()
    try:
        text = p.read_text("utf-8") if p.is_file() else "# Bugs\n"
    except OSError as error:
        return f"unreadable: {error!r}"
    if report_name in text:
        return "already stubbed"
    lines = text.split("\n")
    idx = next((i for i, l in enumerate(lines)
                if l.strip() == "## Open"), None)
    if idx is None:
        lines += ["", "## Open", "", line, ""]
    else:
        j = idx + 1
        while j < len(lines) and not lines[j].strip():
            j += 1
        if j < len(lines) and lines[j].strip() == "(none)":
            lines[j] = line
        else:
            lines.insert(idx + 1, "")
            lines.insert(idx + 2, line)
    try:
        p.write_text("\n".join(lines), "utf-8")
    except OSError as error:
        return f"write failed: {error!r}"
    return "stubbed"
