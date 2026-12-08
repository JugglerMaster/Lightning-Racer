"""Dust Valley multiplayer server.

Serves the static game and a WebSocket endpoint at /ws on the same port.
The server owns AI traffic and resolves dynamic contacts; each client still
simulates its own car and static collisions.

Run:
    python server.py
"""

from __future__ import annotations

import argparse
import asyncio
import json
import math
import random
import re
import socket
import time
from contextlib import suppress
from pathlib import Path

from aiohttp import WSMsgType, web

BASE = Path(__file__).resolve().parent

WORLD_W = 3200
WORLD_H = 2400
WALL = 150
MAX_PLAYERS = 10
TICK_HZ = 30
TICK_DT = 1.0 / TICK_HZ

PLAYER_RADIUS = 14
AI_RADIUS = 14
PLAYER_RR = PLAYER_RADIUS * 2
PLAYER_AI_RR = PLAYER_RADIUS + AI_RADIUS
AI_RR = AI_RADIUS * 2
CRASH_RADIUS = 650

# ---- fountain plaza modes (§6 of PLAN.md) ----
FOUNTAIN_X, FOUNTAIN_Y, FOUNTAIN_R = 1600, 1200, 130
# the dirt loop, clockwise — gate 0 is the finish / start line
RACE_GATES = [(1400, 400), (2950, 400), (2950, 1800), (1600, 1800), (350, 1800), (350, 400)]
GATE_R = 90
LAPS = 3
GATE_MIN_GAP = 1.2      # seconds — anti-teleport sanity between gate passes
STAGE_TIMEOUT = 20.0    # seconds to fill the grid before the countdown runs
STAGE_ARRIVE_R = 30
COUNTDOWN_STEP = 1.0
TAG_RADIUS = 60         # tag = sustained contact inside this radius
TAG_CONTACT = 0.15      # seconds of contact before roles swap
TAG_ROUND = 90.0        # IT must land a tag before the round resets
BLAST_SANITY = 300      # a blast further than this from its sender is clamped
RACE_RESULT_HOLD = 6.0  # seconds the results stay up before free roam

AI_WAYPOINTS = [(350, 400), (2950, 400), (2950, 1800), (350, 1800)]
AI_DEFS = [
    {"id": "a0", "key": "ai_comet", "name": "Comet", "x": 900, "y": 400, "heading": math.pi / 2, "cruise": 175, "wp": 1},
    {"id": "a1", "key": "ai_boulder", "name": "Boulder", "x": 2950, "y": 700, "heading": math.pi, "cruise": 115, "wp": 2},
    {"id": "a2", "key": "ai_mosey", "name": "Mosey", "x": 2500, "y": 1800, "heading": -math.pi / 2, "cruise": 140, "wp": 3},
    {"id": "a3", "key": "ai_ridge", "name": "Ridge", "x": 350, "y": 1200, "heading": 0, "cruise": 150, "wp": 0},
]

# Staging grid (§6.3): a 2x5 formation on the top road facing east (the race
# direction). Rows sit inside the road band (y 350..450), columns are 35 px
# apart so staged cars never overlap each other's collision radius.
GRID = [(1330 + 35 * col, row_y, math.pi / 2)
        for row_y in (375, 425) for col in range(5)]

# Ten spawn points spread around the loop, kept clear of the AI spawn spots.
SPAWNS = [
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

VALID_CARS = {"car_comet", "car_boulder", "car_mosey", "car_ridge"}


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
        "joined", "bump_ready", "hit_ready", "sk", "dmg", "ab",
        "pos", "gate", "lap", "fin", "ft", "arrived", "last_gate_at",
    )

    def __init__(self, player_id: str, name: str, car: str, slot: int, ws):
        self.id = player_id
        self.name = name
        self.car = car
        self.slot = slot
        self.ws = ws
        self.x, self.y, self.heading = SPAWNS[slot]
        self.vx = 0.0
        self.vy = 0.0
        self.joined = False
        self.bump_ready = 0.0
        self.hit_ready = 0.0
        # client-relayed cosmetic state for network particles (PLAN.md §5):
        # sk = drifting/handbrake-slipping flag, dmg = damage 0..1
        self.sk = False
        self.dmg = 0.0
        # ability flag (§6.6): 1 while an ability effect is active — the tag
        # logic refuses swaps involving an untouchable Boulder
        self.ab = False
        # fountain mode state (§6.2-6.5), refreshed every tick while racing
        self.pos = 0          # live race position (1-based), 0 when not racing
        self.gate = 0         # index of the next gate to pass
        self.lap = 1          # current lap (1-based)
        self.fin = False      # finished the race
        self.ft = 0.0         # finish time, seconds since GO
        self.arrived = False  # staging: reached the assigned slot
        self.last_gate_at = 0.0  # anti-teleport sanity between gate passes

    def public(self):
        return {
            "id": self.id,
            "name": self.name,
            "car": self.car,
            "x": round(self.x, 1),
            "y": round(self.y, 1),
            "heading": round(self.heading, 3),
            "sk": 1 if self.sk else 0,
            "dmg": round(self.dmg, 2),
            "ab": 1 if self.ab else 0,
            # race view for the owning client's HUD (POS / LAP) — harmless
            # zeroes for everyone else
            "pos": self.pos,
            "gate": self.gate,
            "lap": self.lap,
            "fin": 1 if self.fin else 0,
            "ft": round(self.ft, 2),
        }


class Game:
    def __init__(self):
        self.players: dict[str, Player] = {}
        self.ai = []
        for definition in AI_DEFS:
            ai = dict(definition)
            ai.update({
                "x": float(ai["x"]),
                "y": float(ai["y"]),
                "heading": float(ai["heading"]),
                "speed": float(ai["cruise"]) * 0.8,
                "vx": 0.0,
                "vy": 0.0,
                "baseCruise": float(ai["cruise"]),
                "damage": 0.0,
                "hit_ready": 0.0,
            })
            self.ai.append(ai)
        self.next_id = 1
        self.used_slots: set[int] = set()
        self.pairs: dict[str, dict[str, float]] = {}
        self.crash_queue: list[tuple[float, float, float, str]] = []

        # ---- fountain plaza mode state (§6.2-6.5) ----
        # None | 'race' | 'tag'; phase: stage / countdown / racing / results
        self.mode: str | None = None
        self.mode_phase: str | None = None
        self.mode_at = 0.0          # monotonic time the mode started
        self.stage_slots: dict[str, int] = {}   # player id -> GRID index
        self.stage_deadline = 0.0   # 20 s to fill the grid, then countdown
        self.countdown_end = 0.0    # monotonic time of GO
        self.countdown_shown = 0    # last integer broadcast (anti-dup)
        self.go_at = 0.0            # monotonic time of GO (finish times)
        self.results_at = 0.0       # when the results popup closes
        self.it: str | None = None  # tag mode: the player holding "IT"
        self.tag_round_end = 0.0    # monotonic time the 90 s round resets
        self.tag_contact: dict[str, float] = {}  # "a|b" -> first contact time

    # ------------------------------------------------------------- roster

    def add_player(self, ws, raw_name, car: str):
        if len(self.players) >= MAX_PLAYERS:
            return None
        used = {p.name.lower() for p in self.players.values()}
        name = unique_name(sanitize_name(raw_name), used)
        slot = next(i for i in range(MAX_PLAYERS) if i not in self.used_slots)
        player_id = f"p{self.next_id}"
        self.next_id += 1
        player = Player(player_id, name, car, slot, ws)
        self.players[player_id] = player
        self.used_slots.add(slot)
        # mid-race joiner (§6.3): auto-marked arrived and handed a free grid
        # slot when one exists, so they simply flow into the running race
        if self.mode == "race" and self.stage_slots:
            used = set(self.stage_slots.values())
            free = [i for i in range(len(GRID)) if i not in used]
            if free:
                self.stage_slots[player_id] = free[0]
                player.arrived = True
                player.gate = 1
                player.lap = 1
                player.last_gate_at = time.monotonic()
        return player

    def remove_player(self, player: Player):
        self.players.pop(player.id, None)
        self.used_slots.discard(player.slot)
        self.stage_slots.pop(player.id, None)
        prefix = player.id + "|"
        suffix = "|" + player.id
        for key in [key for key in self.pairs if key.startswith(prefix) or key.endswith(suffix)]:
            self.pairs.pop(key, None)
        for key in [key for key in self.tag_contact if key.startswith(prefix) or key.endswith(suffix)]:
            self.tag_contact.pop(key, None)

    def joined_players(self):
        return [p for p in self.players.values() if p.joined]

    def welcome(self, player: Player):
        online = len(self.joined_players()) + (0 if player.joined else 1)
        data = {
            "t": "welcome",
            "id": player.id,
            "name": player.name,
            "car": player.car,
            "slot": player.slot,
            "online": online,
            "max": MAX_PLAYERS,
            "spawn": {
                "x": round(player.x, 1),
                "y": round(player.y, 1),
                "heading": round(player.heading, 3),
            },
            "players": [p.public() for p in self.joined_players() if p is not player],
            "ai": self.ai_public(),
        }
        # mid-mode joiner (§6.3): hand them the live mode state so their HUD
        # picks up where the room already is
        if self.mode is not None:
            data["mode"] = self.mode
            data["phase"] = self.mode_phase
            now = time.monotonic()
            if self.mode == "tag":
                data["it"] = self.it
                data["until"] = round(max(0.0, self.tag_round_end - now), 1)
            else:
                data["stageSlots"] = self.stage_slot_payload()
                if self.mode_phase == "countdown":
                    data["countdown"] = max(1, math.ceil(self.countdown_end - now))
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
            }
            for ai in self.ai
        ]

    def snapshot(self):
        players = self.joined_players()
        return {
            "t": "snap",
            "online": len(players),
            "players": [p.public() for p in players],
            "ai": self.ai_public(),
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
            gx, gy, gh = GRID[index]
            pid = by_index[index]
            rows.append({"id": pid, "x": gx, "y": gy, "heading": gh})
        return rows

    # ------------------------------------------------------- modes (§6 of PLAN)

    def _racers(self):
        """Players taking part in the current mode (stage-assigned, or all
        joined players while a tag round runs — tag has no staging)."""
        if self.stage_slots:
            return [p for p in self.joined_players() if p.id in self.stage_slots]
        return self.joined_players()

    def progress(self, p: Player) -> int:
        """Race standing key: laps done, then gates passed this lap. Gate 0 is
        the finish line, so reaching it counts as all six gates for the lap."""
        return (p.lap - 1) * 6 + (6 if p.gate == 0 else p.gate)

    def _reset_race_fields(self, p: Player, now: float):
        p.gate = 1          # the grid sits inside gate 0's radius
        p.lap = 1
        p.fin = False
        p.ft = 0.0
        p.pos = 0
        p.arrived = False
        p.last_gate_at = now

    async def _start_race(self, now: float):
        racers = self.joined_players()
        if len(racers) < 2:
            return
        indices = random.sample(range(len(GRID)), len(racers))
        self.stage_slots = {p.id: indices[i] for i, p in enumerate(racers)}
        self.mode = "race"
        self.mode_phase = "stage"
        self.mode_at = now
        self.stage_deadline = now + STAGE_TIMEOUT
        for p in racers:
            self._reset_race_fields(p, now)
        await self.broadcast_msg({"t": "mode", "mode": "race", "phase": "stage"})
        await self.broadcast_msg({"t": "stage", "slots": self.stage_slot_payload()})

    async def _start_tag(self, now: float):
        racers = self.joined_players()
        if len(racers) < 2:
            return
        self.stage_slots = {}
        self.mode = "tag"
        self.mode_phase = "racing"
        self.mode_at = now
        self.it = random.choice([p.id for p in racers])
        self.tag_round_end = now + TAG_ROUND
        self.tag_contact.clear()
        for p in racers:
            p.gate = 0
            p.lap = 1
            p.fin = False
            p.ft = 0.0
            p.pos = 0
        await self.broadcast_msg({
            "t": "mode", "mode": "tag", "phase": "racing",
            "it": self.it, "until": TAG_ROUND,
        })

    async def _end_mode(self, now: float):
        self.mode = None
        self.mode_phase = None
        self.stage_slots = {}
        self.it = None
        self.tag_contact.clear()
        for p in self.players.values():
            p.gate = 0
            p.lap = 1
            p.fin = False
            p.ft = 0.0
            p.pos = 0
            p.arrived = False
        await self.broadcast_msg({"t": "modeEnd"})

    async def _restart_mode(self, now: float):
        if self.mode == "race":
            await self._start_race(now)
        elif self.mode == "tag":
            await self._start_tag(now)

    async def handle_mode(self, player: Player, data):
        """{t:'mode', action:'start'|'stop'|'restart', mode} from the fountain."""
        if not player.joined or not isinstance(data, dict):
            return
        action = data.get("action")
        now = time.monotonic()
        # only someone actually at the fountain may drive the modes
        if math.hypot(player.x - FOUNTAIN_X, player.y - FOUNTAIN_Y) > FOUNTAIN_R:
            return
        if action == "start":
            if self.mode is not None:
                return
            mode = data.get("mode")
            if mode == "race":
                await self._start_race(now)
            elif mode == "tag":
                await self._start_tag(now)
        elif action == "stop":
            if self.mode is not None:
                await self._end_mode(now)
        elif action == "restart":
            if self.mode is not None:
                await self._restart_mode(now)

    async def handle_blast(self, player: Player, data):
        """Relay a cannon blast, sanity-clamped near the shooter, skipping them."""
        if not player.joined or not isinstance(data, dict):
            return
        x = clamp(number(data.get("x"), player.x), 0.0, float(WORLD_W))
        y = clamp(number(data.get("y"), player.y), 0.0, float(WORLD_H))
        dx, dy = x - player.x, y - player.y
        distance = math.hypot(dx, dy)
        if distance > BLAST_SANITY:
            scale = BLAST_SANITY / distance
            x = player.x + dx * scale
            y = player.y + dy * scale
        await self.send_others(player, {
            "t": "blast", "x": round(x, 1), "y": round(y, 1), "by": player.id,
        })

    # ------------------------------------------------------------- mode ticks

    async def update_mode(self, now: float):
        """Per-tick mode arbitration, called from tick_loop after contacts."""
        if self.mode is None:
            return
        if len(self.joined_players()) < 2:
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
        racers = self._racers()
        pending = 0
        for p in racers:
            if p.arrived:
                continue
            gx, gy, _ = GRID[self.stage_slots[p.id]]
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
            await self.broadcast_msg({"t": "go"})
            await self.broadcast_msg({"t": "mode", "mode": "race", "phase": "racing"})

    async def _tick_race(self, now: float):
        racers = self._racers()
        for p in racers:
            if self.mode_phase != "racing":
                break   # first finisher ended it — no more gate checks
            if p.fin or now - p.last_gate_at < GATE_MIN_GAP:
                continue
            gx, gy = RACE_GATES[p.gate]
            if math.hypot(p.x - gx, p.y - gy) > GATE_R:
                continue
            p.last_gate_at = now
            if p.gate == 0:
                # crossed the finish line: one more lap done
                p.lap += 1
                if p.lap > LAPS:
                    p.fin = True
                    p.ft = now - self.go_at
                    if self.mode_phase == "racing":
                        await self._finish_race(now)
                else:
                    p.gate = 1
            else:
                p.gate = (p.gate + 1) % len(RACE_GATES)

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
            self.tag_round_end = now + TAG_ROUND
            self.tag_contact.clear()
            await self.broadcast_msg({
                "t": "tagged", "from": old_it, "to": self.it, "until": TAG_ROUND,
            })
            return

        # round timer: IT must land a tag before it resets (IT stays IT)
        if now >= self.tag_round_end:
            self.tag_round_end = now + TAG_ROUND
            self.tag_contact.clear()
            await self.broadcast_msg({
                "t": "tagged", "from": self.it, "to": self.it, "until": TAG_ROUND,
            })

        for p in racers:
            if p.id == it.id:
                continue
            key = "|".join(sorted((it.id, p.id)))
            if math.hypot(p.x - it.x, p.y - it.y) > TAG_RADIUS:
                self.tag_contact.pop(key, None)
                continue
            first = self.tag_contact.get(key)
            if first is None:
                self.tag_contact[key] = now
                continue
            if now - first < TAG_CONTACT:
                continue
            # sustained contact — unless the runner is an untouchable Boulder
            if p.car == "car_boulder" and p.ab:
                continue
            old_it = self.it
            self.it = p.id
            self.tag_round_end = now + TAG_ROUND
            self.tag_contact.clear()
            await self.broadcast_msg({
                "t": "tagged", "from": old_it, "to": p.id, "until": TAG_ROUND,
            })
            break

    def handle_state(self, player: Player, data):
        if not player.joined or not isinstance(data, dict):
            return
        player.x = clamp(number(data.get("x"), player.x), WALL + PLAYER_RADIUS, WORLD_W - WALL - PLAYER_RADIUS)
        player.y = clamp(number(data.get("y"), player.y), WALL + PLAYER_RADIUS, WORLD_H - WALL - PLAYER_RADIUS)
        player.heading = wrap_angle(number(data.get("heading"), player.heading))
        player.vx = clamp(number(data.get("vx"), player.vx), -1000, 1000)
        player.vy = clamp(number(data.get("vy"), player.vy), -1000, 1000)
        car = data.get("car")
        if car in VALID_CARS:
            player.car = car
        player.sk = bool(data.get("sk"))
        player.dmg = clamp(number(data.get("dmg"), player.dmg), 0.0, 1.0)
        player.ab = bool(data.get("ab"))

    # ------------------------------------------------------------- AI

    def update_ai(self, dt: float, now: float):
        players = self.joined_players()

        for ai in self.ai:
            wp = AI_WAYPOINTS[ai["wp"]]
            dx = wp[0] - ai["x"]
            dy = wp[1] - ai["y"]
            if math.hypot(dx, dy) < 60:
                ai["wp"] = (ai["wp"] + 1) % len(AI_WAYPOINTS)
                wp = AI_WAYPOINTS[ai["wp"]]
                dx = wp[0] - ai["x"]
                dy = wp[1] - ai["y"]

            diff = wrap_angle(math.atan2(dx, -dy) - ai["heading"])
            avoid = 0.0
            slow = 1.0

            def check(ox, oy):
                nonlocal avoid, slow
                ddx = ox - ai["x"]
                ddy = oy - ai["y"]
                dist = math.hypot(ddx, ddy)
                if dist > 85 or dist < 0.01:
                    return
                fx = math.sin(ai["heading"])
                fy = -math.cos(ai["heading"])
                if ddx * fx + ddy * fy <= 0:
                    return
                side = ddx * math.cos(ai["heading"]) + ddy * math.sin(ai["heading"])
                avoid -= (1 if side >= 0 else -1) * (1 - dist / 85) * 0.7
                slow = min(slow, 0.45 + dist / 120)

            for player in players:
                check(player.x, player.y)
            for other in self.ai:
                if other is not ai:
                    check(other["x"], other["y"])

            ai["heading"] += clamp(diff + avoid, -1.9 * dt, 1.9 * dt)
            target = ai["cruise"] * slow * (1 - ai["damage"] * 0.3)
            ai["speed"] += (target - ai["speed"]) * min(1, dt * 2.5)
            ai["vx"] = math.sin(ai["heading"]) * ai["speed"]
            ai["vy"] = -math.cos(ai["heading"]) * ai["speed"]
            ai["x"] += ai["vx"] * dt
            ai["y"] += ai["vy"] * dt

        # AI-AI separation and damage
        for index, first in enumerate(self.ai):
            for second in self.ai[index + 1:]:
                dx = second["x"] - first["x"]
                dy = second["y"] - first["y"]
                distance = math.hypot(dx, dy)
                if distance >= AI_RR or distance <= 0:
                    continue
                push = (AI_RR - distance) / 2
                ux = dx / distance
                uy = dy / distance
                first["x"] -= ux * push
                first["y"] -= uy * push
                second["x"] += ux * push
                second["y"] += uy * push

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
                    hit["cruise"] = max(45, hit["baseCruise"] * (1 - hit["damage"] * 0.35))

    # ------------------------------------------------------------- contacts

    async def resolve_contacts(self, now: float):
        players = self.joined_players()

        # player <-> player
        for index, first in enumerate(players):
            for second in players[index + 1:]:
                dx = second.x - first.x
                dy = second.y - first.y
                distance = math.hypot(dx, dy)
                if distance >= PLAYER_RR or distance <= 0:
                    continue
                ux = dx / distance
                uy = dy / distance
                push = (PLAYER_RR - distance) / 2
                first.x -= ux * push
                first.y -= uy * push
                second.x += ux * push
                second.y += uy * push

                closing = -((second.vx - first.vx) * ux + (second.vy - first.vy) * uy)
                if closing > 0:
                    impulse = closing * 0.7
                    first.vx -= ux * impulse
                    first.vy -= uy * impulse
                    second.vx += ux * impulse
                    second.vy += uy * impulse

                key = "|".join(sorted((first.id, second.id)))
                pair = self.pairs.setdefault(key, {"bump": 0.0, "hit": 0.0})
                if now >= pair["bump"]:
                    pair["bump"] = now + 0.1
                    await self.send(first.ws, {
                        "t": "bump",
                        "x": round(first.x, 1), "y": round(first.y, 1),
                        "vx": round(first.vx, 1), "vy": round(first.vy, 1),
                    })
                    await self.send(second.ws, {
                        "t": "bump",
                        "x": round(second.x, 1), "y": round(second.y, 1),
                        "vx": round(second.vx, 1), "vy": round(second.vy, 1),
                    })
                if closing > 80 and now >= pair["hit"]:
                    pair["hit"] = now + 0.5
                    cx = first.x + ux * PLAYER_RADIUS
                    cy = first.y + uy * PLAYER_RADIUS
                    hit = {"t": "hit", "impact": round(closing, 1), "x": round(cx, 1), "y": round(cy, 1)}
                    await self.send(first.ws, hit)
                    await self.send(second.ws, hit)
                    await self.broadcast_crash(
                        cx, cy, closing, first.car, exclude={first.id, second.id}
                    )

        # player <-> AI
        for player in players:
            for ai in self.ai:
                dx = player.x - ai["x"]
                dy = player.y - ai["y"]
                distance = math.hypot(dx, dy)
                if distance >= PLAYER_AI_RR or distance <= 0:
                    continue
                ux = dx / distance
                uy = dy / distance
                push = (PLAYER_AI_RR - distance) / 2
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

                if now >= player.bump_ready:
                    player.bump_ready = now + 0.1
                    await self.send(player.ws, {
                        "t": "bump",
                        "x": round(player.x, 1), "y": round(player.y, 1),
                        "vx": round(player.vx, 1), "vy": round(player.vy, 1),
                    })
                if relative > 80 and now >= player.hit_ready:
                    player.hit_ready = now + 0.5
                    cx = ai["x"] + ux * AI_RADIUS
                    cy = ai["y"] + uy * AI_RADIUS
                    await self.send(player.ws, {
                        "t": "hit",
                        "impact": round(relative, 1),
                        "x": round(cx, 1), "y": round(cy, 1),
                    })
                    ai["damage"] = min(1, ai["damage"] + min(0.25, relative / 2500))
                    ai["cruise"] = max(45, ai["baseCruise"] * (1 - ai["damage"] * 0.35))
                    await self.broadcast_crash(
                        cx, cy, relative, player.car, exclude={player.id}
                    )

    # ------------------------------------------------------------- loop

    async def tick_loop(self):
        while True:
            started = time.monotonic()
            now = started
            self.update_ai(TICK_DT, now)
            for crash in self.crash_queue:
                await self.broadcast_crash(*crash)
            self.crash_queue.clear()
            await self.resolve_contacts(now)
            await self.update_mode(now)
            await self.broadcast()
            elapsed = time.monotonic() - started
            await asyncio.sleep(max(0.001, TICK_DT - elapsed))


# ---------------------------------------------------------------- web handlers

@web.middleware
async def no_cache_js(request, handler):
    """Always revalidate JS and the page shell so dev changes land on the
    next page load on every client (phones included)."""
    response = await handler(request)
    if request.path.startswith("/js/") or request.path in ("/", "/index.html"):
        response.headers["Cache-Control"] = "no-cache"
    return response


async def index(request):
    return web.FileResponse(BASE / "index.html")


async def websocket_handler(request):
    game: Game = request.app["game"]
    ws = web.WebSocketResponse(heartbeat=30, max_msg_size=2048)
    await ws.prepare(request)

    player = None
    try:
        first = await asyncio.wait_for(ws.receive(), timeout=10)
        if first.type != WSMsgType.TEXT:
            await game.send(ws, {"t": "error", "message": "join required"})
            return ws

        try:
            join = json.loads(first.data)
        except (TypeError, ValueError):
            await game.send(ws, {"t": "error", "message": "bad join"})
            return ws

        if not isinstance(join, dict) or join.get("t") != "join":
            await game.send(ws, {"t": "error", "message": "join required"})
            return ws

        if len(game.players) >= MAX_PLAYERS:
            await game.send(ws, {"t": "full", "max": MAX_PLAYERS})
            await ws.close(code=4000, message=b"full")
            return ws

        car = join.get("car")
        if car not in VALID_CARS:
            car = "car_comet"
        player = game.add_player(ws, join.get("name"), car)
        if player is None:
            await game.send(ws, {"t": "full", "max": MAX_PLAYERS})
            return ws

        await game.send(ws, game.welcome(player))
        player.joined = True
        print(f"[join]  {player.name} ({player.id}) — {len(game.players)}/{MAX_PLAYERS}", flush=True)

        async for message in ws:
            if message.type == WSMsgType.TEXT:
                try:
                    data = json.loads(message.data)
                except (TypeError, ValueError):
                    continue
                if isinstance(data, dict):
                    kind = data.get("t")
                    if kind == "state":
                        game.handle_state(player, data)
                    elif kind == "mode":
                        await game.handle_mode(player, data)
                    elif kind == "blast":
                        await game.handle_blast(player, data)
            elif message.type == WSMsgType.ERROR:
                break
    except asyncio.TimeoutError:
        await game.send(ws, {"t": "error", "message": "join timeout"})
    except Exception as error:  # keep one bad client from killing the server
        print(f"[error] {error!r}", flush=True)
    finally:
        if player is not None:
            game.remove_player(player)
            print(f"[leave] {player.name} ({player.id}) — {len(game.players)}/{MAX_PLAYERS}", flush=True)
        with suppress(Exception):
            await ws.close()
    return ws


async def start_background(app):
    game = Game()
    app["game"] = game
    app["tick_task"] = asyncio.create_task(game.tick_loop())


async def stop_background(app):
    task = app.get("tick_task")
    if task is not None:
        task.cancel()
        with suppress(asyncio.CancelledError):
            await task


def create_app():
    app = web.Application(middlewares=[no_cache_js])
    app.router.add_get("/", index)
    app.router.add_get("/ws", websocket_handler)
    app.router.add_static("/js/", BASE / "js")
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
    parser = argparse.ArgumentParser(description="Dust Valley multiplayer server")
    parser.add_argument("--host", default="0.0.0.0")
    parser.add_argument("--port", type=int, default=8000)
    args = parser.parse_args()

    print("Dust Valley multiplayer", flush=True)
    print(f"  local: http://localhost:{args.port}", flush=True)
    print(f"  LAN:   http://{lan_ip()}:{args.port}", flush=True)
    print(f"  max players: {MAX_PLAYERS}", flush=True)

    try:
        web.run_app(
            create_app(),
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
