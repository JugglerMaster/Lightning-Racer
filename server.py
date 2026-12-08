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

AI_WAYPOINTS = [(350, 400), (2950, 400), (2950, 1800), (350, 1800)]
AI_DEFS = [
    {"id": "a0", "key": "ai_comet", "name": "Comet", "x": 900, "y": 400, "heading": math.pi / 2, "cruise": 175, "wp": 1},
    {"id": "a1", "key": "ai_boulder", "name": "Boulder", "x": 2950, "y": 700, "heading": math.pi, "cruise": 115, "wp": 2},
    {"id": "a2", "key": "ai_mosey", "name": "Mosey", "x": 2500, "y": 1800, "heading": -math.pi / 2, "cruise": 140, "wp": 3},
    {"id": "a3", "key": "ai_ridge", "name": "Ridge", "x": 350, "y": 1200, "heading": 0, "cruise": 150, "wp": 0},
]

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
        "joined", "bump_ready", "hit_ready", "sk", "dmg",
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
        return player

    def remove_player(self, player: Player):
        self.players.pop(player.id, None)
        self.used_slots.discard(player.slot)
        prefix = player.id + "|"
        suffix = "|" + player.id
        for key in [key for key in self.pairs if key.startswith(prefix) or key.endswith(suffix)]:
            self.pairs.pop(key, None)

    def joined_players(self):
        return [p for p in self.players.values() if p.joined]

    def welcome(self, player: Player):
        online = len(self.joined_players()) + (0 if player.joined else 1)
        return {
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
                if isinstance(data, dict) and data.get("t") == "state":
                    game.handle_state(player, data)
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
