#!/usr/bin/env python3
# tools/sim.py
# §50 netcode rework — the Python port of the client's player-car physics
# (js/cars.js + the interaction/update slices of js/main.js). The server is
# becoming the sole simulation authority for player cars; this is the spec
# the server's tick converges on, and the parity gate's reference simulator:
# it replays the EXACT recorded input frames the JS harness (tools/
# simharness.mjs) ran through the real client code, and must reproduce the
# client's per-tick trajectory field-for-field within tolerance.
#
# Contract: reads one JSON document on stdin, writes one JSON document on
# stdout.
#
#   input:  { geometry, roster, frames, sets, warps, seats, ticks,
#             steerSens? }
#     geometry  — world/road/building/ramp/post/basin/parked literals, in
#                 roadBands() first-match order (the tools/simharness.mjs
#                 injection schema)
#     roster    — the client's EFFECTIVE roster (createLocal's field map;
#                 boostRegen is null for every car there, so the flat 25 s
#                 regen applies — `boostRegen or 25` below)
#     frames    — per tick, per seat: the recorded holds (ACTS) the harness
#                 drove through DustKeys.setVirtual
#     sets      — per-tick gauge overrides, applied to the seat's CURRENT car
#                 before that tick's controller + physics (replayed verbatim)
#     warps     — per-tick position warps (x, y, optional heading), applied
#                 before that tick's controller + physics; velocity/gk zeroed
#     seats     — [{seat, carIndex}] spawn plan
#     ticks     — number of ticks to run (dt pinned at 1/60)
#     steerSens — optional per-seat steering sensitivity (the
#                 DustHandling.steer clamp rule: finite && > 0 -> clamp to
#                 0.25..2, else 1). Absent -> 1 for every seat.
#
#   output: { initialState, trajectory: [{tick, seats: [...], projectiles}] }
#             seats — the extract() field set, one entry per seat, in seat
#             order (the same fields tools/check-parity.mjs diffs)
#
# Scope (settled in the §50 grilling): player physics + the collision stack
# (buildings, gate posts, fountain, parked cars, seat-vs-seat), gauges
# (fuel/damage/boost), all six abilities, projectiles + blast + gust wind,
# and the service interactions (refuel / repair / car switch / tow / burger /
# fountain menu). AI traffic, carEffects, staging/autopilot, remote cars,
# netcode relays and every visual/FX branch are NOT ported — the harness
# runs with scene.traffic = [], no remotes, modeInfo null, and the visual
# stubs inert, so those branches are dead here too.
#
# Numeric fidelity: JS numbers and Python floats are both IEEE-754 doubles
# and every operation below runs in the same order as js/cars.js, so the
# only divergence is last-ulp differences in the transcendentals
# (Math.sin/cos/exp/tan/hypot vs math.*) — the parity gate's tolerances
# absorb them. Branch thresholds that sit exactly on a knife edge would
# diverge chaotically; the fixture's drills are pinned by warps/sets clear
# of those edges.
#
# §50 server integration (additive, inert for the parity contract): the
# server imports this module in-process and drives it directly —
#   step(scene, dt, contacts=True)   one tick of the sim body; the server
#       calls it with contacts=False and runs its own seat-vs-seat pair
#       loop instead (sim.collide_locals is hardwired to the single
#       locals_[0] vs locals_[1] pair and carries no velocity impulse)
#   scene.events                     per-tick event log the server drains:
#       {t:'crash', seat, x, y, impact} (crash, past the cooldown gate),
#       {t:'blast', seat, x, y} (projectile detonation), {t:'fountain',
#       seat, action, kind} (fountain item fired). crash() takes emit=False
#       for the server's own contact loops, which relay the old messages
#       themselves
#   scene.onlineCount                joined-player count (fire_fountain_item's
#       online>=2 gates); the port builds with 0
#   Keys.queue_press(action) / Keys.analog  one-shot presses accumulated
#       between input messages, and injectable analog axes (the AI-seat cmd
#       fold); the fixture feeds neither, so parity is unaffected

import json
import math
import sys

DT = 1.0 / 60.0

# ---- constants (js/cars.js + js/world.js, verbatim values) --------------
SPIN_TIME = 0.9
SPIN_RATE = 11.0
CHARGE_GRACE = 0.2
START_GRACE = 2.0          # (main.js sets it at GO; the fixture never does)
FLIGHT_SPEED_BONUS = 1.3
FLIGHT_DRAG = 0.18
HANDBRAKE_SLIP = 0.5
HANDBRAKE_SLIDE_RATE = 5.0
HANDBRAKE_TURN = 1.5
RAMPS_HALF_L = 60.0
RAMPS_HALF_W = 50.0
RAMPS_TRIGGER_PAD = 10.0
RAMPS_MIN_SPEED = 40.0
RAMPS_FLY_DUR = 1.5
RAMPS_CD = 7.0
RAMPS_KICK_MULT = 1.3
RAMPS_KICK_MIN = 340.0
SHELL_R = 20.0
BLAST_R = 40.0
# cannon knockback impulse (px/s on the decaying gk field; total shove ≈
# CANNON_KNOCK/3.5 px). ping-b6aad4: raised 120 -> 240 so a hit actually
# throws the car back (~34 px -> ~68 px); mirror in server.py + js/cars.js
CANNON_KNOCK = 240.0
GUST_DUR = 1.2
GUST_REACH = 175.0
GUST_HALF_W = 34.0
GUST_ACC = 900.0
GUST_KMAX = 1100.0
GUST_BLOW = 900.0
CRASH_COOLDOWN = 0.45
CRASH_DMG_CAP = 0.22
CRASH_DMG_MIN = 0.005

# car footprints (half-extents); Blaze is half-width, everything else full
CAR_HALF = {'car_blaze': (5.5, 18.0)}
CAR_HALF_DEFAULT = (11.0, 18.0)

# §58 car schemes: the drivable paintways — each roster car's two baked AI
# colourways (canonical key = scheme A, the _<label> key = scheme B; the hexes
# live in review/cars-v2/tools/review-sheet.py SCHEMES). Mirrors js/world.js
# CAR_SCHEME_KEYS and server.py _SCHEMES_BY_CAR. Sparkle and Blaze carry
# review schemes but no baked AI variants: an empty pair makes the scheme
# press refuse with a hint.
_CAR_SCHEMES = {
    'car_comet': ('ai_comet', 'ai_comet_soot'),
    'car_boulder': ('ai_boulder', 'ai_boulder_dust'),
    'car_mosey': ('ai_mosey', 'ai_mosey_moss'),
    'car_ridge': ('ai_ridge', 'ai_ridge_scout'),
    'car_sparkle': (),
    'car_blaze': (),
}


def clamp(v, lo, hi):
    # Phaser.Math.Clamp
    return lo if v < lo else (hi if v > hi else v)


def car_half(key):
    # traffic/server keys arrive ai_*-prefixed; normalise onto car_*
    k = 'car_' + key[3:] if key and key.startswith('ai_') else key
    return CAR_HALF.get(k, CAR_HALF_DEFAULT)


def ramp_clips(ramps, bands):
    """Hidden-geometry clips (ping-77c705) — field-for-field mirror of
    js/world.js deriveRampClips: hidden road can't affect the road above it.

    Per band overlapping a pad's body OBB: when the pad centre lies strictly
    outside the band on an axis, the band edge facing the centre — plus the
    trigger grace — becomes a half-space clip [axis, limit, side] (axis 0 = x,
    1 = y): the trigger skips the ramp when side * car[axis] > side * limit.
    Empty list when no band overlaps the pad (or the pad centre sits inside
    the band on every axis). Clips are sorted (axis, limit, side) so parity
    compares them order-independently."""
    out = []
    for (rpx, rpy, ra) in ramps:
        ux, uy = math.cos(ra), math.sin(ra)   # the strip's axis
        vx, vy = -math.sin(ra), math.cos(ra)  # across the strip
        clips = []
        for (bx, by, bw, bh, _name, _pad) in bands:
            hw, hh = bw / 2.0, bh / 2.0
            dx, dy = rpx - (bx + hw), rpy - (by + hh)
            # OBB (pad body) vs AABB (band) overlap — SAT over the pad's two
            # axes plus the two world axes
            pad_u = RAMPS_HALF_L * abs(ux) + RAMPS_HALF_W * abs(uy)
            pad_v = RAMPS_HALF_L * abs(vx) + RAMPS_HALF_W * abs(vy)
            pad_x = RAMPS_HALF_L * abs(ux) + RAMPS_HALF_W * abs(vx)
            pad_y = RAMPS_HALF_L * abs(uy) + RAMPS_HALF_W * abs(vy)
            band_u = hw * abs(ux) + hh * abs(uy)
            band_v = hw * abs(vx) + hh * abs(vy)
            if abs(dx * ux + dy * uy) > pad_u + band_u:
                continue
            if abs(dx * vx + dy * vy) > pad_v + band_v:
                continue
            if abs(dx) > pad_x + hw:
                continue
            if abs(dy) > pad_y + hh:
                continue
            # the pad centre lies strictly outside the band on an axis: clip
            # at the band edge facing the centre, plus the grace
            if rpx < bx:
                clips.append([0, bx + RAMPS_TRIGGER_PAD, 1])
            elif rpx > bx + bw:
                clips.append([0, bx + bw - RAMPS_TRIGGER_PAD, -1])
            if rpy < by:
                clips.append([1, by + RAMPS_TRIGGER_PAD, 1])
            elif rpy > by + bh:
                clips.append([1, by + bh - RAMPS_TRIGGER_PAD, -1])
        clips.sort(key=lambda c: (c[0], c[1], c[2]))
        out.append(clips)
    return out


# ---- injected course geometry (module globals mirror the JS globals) ----
WORLD_W = 0.0
WORLD_H = 0.0
WALL = 0.0
BANDS = []          # [(x, y, w, h, name, pad)] — roadBands() order
RAMPS = []          # [(x, y, angle)]
RAMPS_CLIPS = []    # per-ramp hidden-geometry clips — ramp_clips(RAMPS, BANDS)
BUILDINGS = []      # [{x, y, w, h, ...}]
INTERACT = {}       # name -> (x, y, r, label)
PARKED = []         # [{x, y, key, radius}] — createParkedCars drops rotation
BASIN = (0.0, 0.0, 0.0)
POSTS = []          # [(x, y, r)]


def terrain_at(x, y):
    # world.js terrainAt: wall margin first, then the bands in order
    w = WALL
    if x < w or y < w or x > WORLD_W - w or y > WORLD_H - w:
        return 'wall'
    for (bx, by, bw, bh, _name, _pad) in BANDS:
        if bx <= x <= bx + bw and by <= y <= by + bh:
            return 'road'
    return 'sand'


# ---- oriented-box collision (cars.js obbProjRadius/obbMTV/obbClosest) ---
# Boxes are (x, y, h, hw, hl); a building/post uses h = 0 (axis-aligned).

def obb_proj_radius(h, hw, hl, ax, ay):
    s = math.sin(h)
    c = math.cos(h)
    return abs(c * ax + s * ay) * hw + abs(s * ax - c * ay) * hl


def obb_mtv(a, b):
    # SAT minimum-translation vector: least push that moves b out of a,
    # or None when the boxes are clear.
    ca, sa = math.cos(a[2]), math.sin(a[2])
    cb, sb = math.cos(b[2]), math.sin(b[2])
    axes = [(ca, sa), (sa, -ca), (cb, sb), (sb, -cb)]
    dx = b[0] - a[0]
    dy = b[1] - a[1]
    best = None
    for (ax, ay) in axes:
        depth = (obb_proj_radius(a[2], a[3], a[4], ax, ay)
                 + obb_proj_radius(b[2], b[3], b[4], ax, ay)
                 - abs(dx * ax + dy * ay))
        if depth <= 0:
            return None
        if best is None or depth < best[2]:
            best = (ax, ay, depth)
    s = -1.0 if (dx * best[0] + dy * best[1]) < 0 else 1.0
    return (best[0] * best[2] * s, best[1] * best[2] * s)


def obb_closest(a, px, py):
    s = math.sin(a[2])
    c = math.cos(a[2])
    rx = px - a[0]
    ry = py - a[1]
    lu = clamp(rx * c + ry * s, -a[3], a[3])
    lv = clamp(rx * s - ry * c, -a[4], a[4])
    return (a[0] + c * lu + s * lv, a[1] + s * lu - c * lv)


# ---- state objects -------------------------------------------------------

class Car:
    """A roster entry on a seat — fuel/damage are PER-CAR gauges."""

    def __init__(self, spec):
        self.key = spec['key']
        self.name = spec['name']
        self.maxSpeed = float(spec['maxSpeed'])
        self.accel = float(spec['accel'])
        self.grip = float(spec['grip'])
        self.turn = float(spec['turn'])
        self.fuelDrain = float(spec['fuelDrain'])
        self.damageMult = float(spec['damageMult'])
        self.sandSpeed = float(spec['sandSpeed'])
        self.sandGrip = float(spec['sandGrip'])
        self.ability = spec['ability']  # dict or None
        self.boostRegen = spec.get('boostRegen')  # None -> flat 25 s
        # createLocal initializes every car full and undamaged; the gauges
        # travel with the car across switchCar
        self.fuel = 1.0
        self.damage = 0.0


class Player:
    """The physics state cars.js keeps per seat (createPlayer)."""

    def __init__(self, seat):
        self.x = 500.0 if seat == 0 else 560.0
        self.y = 400.0
        self.heading = math.pi / 2
        self.vx = 0.0
        self.vy = 0.0
        self.speed = 0.0
        self.radius = 14.0
        self.crashCooldown = 0.0
        self.chargeGrace = 0.0
        self.startGrace = 0.0
        self.outOfFuelShown = False
        self.towTimer = 0.0
        self.drifting = False
        self.terrain = 'road'
        self.boost = 0.0
        self.boostActive = False
        self.steerHold = 0.0
        self.lastSteer = 0.0
        self.abilityCd = 0.0
        self.abilityActive = 0.0
        self.abilityCdMax = 0.0
        self.ghost = False
        self.spin = 0.0
        self.spinDir = 1.0
        self.gkx = 0.0
        self.gky = 0.0
        self.gustBlown = False
        self.flying = False
        self.rampCd = 0.0
        self.rampFly = 0.0
        # derived flags set by updatePlayer
        self.phase = False
        self.sliding = False
        self.effectiveMaxSpeed = 0.0


class Local:
    """Per-seat bundle (createLocal) — roster copies, current index, player,
    fountain-menu state. net/staging/aiCmd stay null/False: the port runs
    the offline single-tab slices only."""

    def __init__(self, seat, rosterSpecs):
        self.seat = seat
        self.roster = [Car(s) for s in rosterSpecs]
        self.current = 0
        # §58 car schemes: the seat's paintway overlay — a baked ai_* texture
        # key or None (STOCK, the roster paint). Cosmetic only: the roster
        # entry, its gauges and all ability state are untouched by a scheme
        # change. schemeHint/schemeHintT hold a refused-press hint on the
        # prompt line for a beat (the shop's own prompt would otherwise
        # overwrite it the frame after)
        self.scheme = None
        self.schemeHint = ''
        self.schemeHintT = 0.0
        self.player = Player(seat)
        self.keys = Keys()
        self.fmOpen = False
        self.fmHint = ''
        self.fmCooldown = 0.0
        self.staging = False
        self.stageTarget = None
        self.aiCmd = None
        self.aiFull = False
        # §50 server integration: HUD prompt display names — the seat's
        # rebindable key names (js/keys.js prettyKeyName) and touch-mode
        # flag, injected by the server from the seat's input messages so the
        # ported prompt strings name the seat's actual keys. Parity runs
        # never read them (the prompts are HUD text, not physics).
        self.interactName = 'E'
        self.boostName = 'SPACE'
        self.swapRange = '1-6'
        self.touchMode = False


class Keys:
    """DustKeys virtual-input semantics (js/keys.js): holds live in a map;
    a rising edge on a non-edge action queues a one-shot press into a
    persistent Set that consumePress() drains. Only 'mute' is an edge action,
    and every harness ACT is non-edge, so every rising edge queues."""

    def __init__(self):
        self.virtual = {}
        self.queue = set()
        # injectable analog axes (throttleY / steerX): the parity fixture
        # never feeds them (axis() stays 0.0), the server does — analog cmd
        # values folded from the AI seats' autopilot output
        self.analog = {}

    def set_virtual(self, action, down):
        down = bool(down)
        was = self.virtual.get(action, False)
        self.virtual[action] = down
        if down and not was:
            self.queue.add(action)

    def queue_press(self, action):
        # a one-shot press accumulated between input messages (the client's
        # press buffer) — lands in the same queue consume_press drains
        self.queue.add(action)

    def is_down(self, action):
        return bool(self.virtual.get(action, False))

    def consume_press(self, action):
        if action in self.queue:
            self.queue.discard(action)
            return True
        return False

    def axis(self, name):
        # injectable analog axes; absent -> 0.0 (parity-safe)
        try:
            return float(self.analog.get(name, 0.0))
        except (TypeError, ValueError):
            return 0.0


class Scene:
    def __init__(self):
        self.state = {'mode': 'race', 'elapsed': 0.0, 'multiplayer': False}
        self.goFlash = 0.0
        self.locals = []
        self.parked = []
        self.traffic = []        # the port skips AI traffic entirely
        # server-only: the room's live AI list, attached at scene build
        # (server.py _build_sim_scene). The port/parity scenes keep the empty
        # default — shells simply never meet traffic offline (cars.js checks
        # the local scene.traffic list instead).
        self.aiCars = []
        self.projectiles = []
        self.gateGantry = {'visible': True}
        self.modeInfo = None     # fixture leaves it null -> dancing inert
        self.huds = [{'prompt': ''}, {'prompt': ''}]
        # §50 server integration: additive event log the server drains each
        # tick (crash / blast / fountain) — inert for the parity runs, which
        # never read it
        self.events = []
        # joined-player count for fire_fountain_item's online>=2 checks (the
        # port hardcodes 0: one seat can never start a mode; the server sets
        # it each tick from the joined count)
        self.onlineCount = 0


# ---- damage / charge / spin (cars.js) ------------------------------------

def is_invulnerable(local, player):
    ab = local.roster[local.current].ability
    if not (player.abilityActive > 0) or not ab:
        return False
    return ab['kind'] == 'nitro'


def end_charge(scene, local, player):
    if player.abilityActive <= 0:
        return
    car = local.roster[local.current]
    if not car.ability or car.ability['kind'] != 'charge':
        return
    player.abilityActive = 0.0
    player.chargeGrace = CHARGE_GRACE


def crash(scene, local, player, impact, ix=None, iy=None, emit=True):
    if player.flying:
        return
    if player.crashCooldown > 0:
        return
    # cooldown is set BEFORE the i-frame check — the crunch still plays
    player.crashCooldown = CRASH_COOLDOWN
    if emit:
        # §50: the server drains this to relay the crash (hit to the seat
        # for its own FX, broadcast to bystanders). The server's own pair /
        # AI contact loops pass emit=False — they relay the exact old
        # messages themselves. Parity runs never read scene.events.
        scene.events.append({
            't': 'crash', 'seat': local.seat,
            'x': ix if ix is not None else player.x,
            'y': iy if iy is not None else player.y,
            'impact': impact,
        })
    car = local.roster[local.current]
    if is_invulnerable(local, player) or player.chargeGrace > 0:
        return
    dmg = min(CRASH_DMG_CAP, (impact / 2000.0) * car.damageMult)
    if dmg < CRASH_DMG_MIN:
        return
    car.damage = min(1.0, car.damage + dmg)


def apply_spin(player, shooterX, shooterY):
    if player.flying:
        return
    nx = player.x - shooterX
    ny = player.y - shooterY
    cross = nx * (player.vy or 0.0) - ny * (player.vx or 0.0)
    player.spin = SPIN_TIME
    player.spinDir = 1.0 if cross >= 0 else -1.0


# ---- abilities (cars.js) --------------------------------------------------

def trigger_ability(scene, local, player, car):
    ab = car.ability
    if not ab or player.abilityCd > 0:
        return
    player.abilityCd = float(ab['cd'])
    player.abilityCdMax = float(ab['cd'])
    fx = math.sin(player.heading)
    fy = -math.cos(player.heading)
    kind = ab['kind']
    if kind == 'nitro':
        nitro_dash(player, fx, fy)
        # the dash grants brief i-frames (0.3 s) on top of the teleport
        player.abilityActive = 0.3
    elif kind in ('silk', 'charge'):
        player.abilityActive = float(ab['dur'])
    elif kind == 'flight':
        player.abilityActive = float(ab['dur'])
    elif kind == 'cannon':
        spawn_projectile(scene, local, player, fx, fy)
    elif kind == 'gust':
        player.abilityActive = GUST_DUR
        # gustBurst's cloud-line origin is visual-only in the port


def nitro_dash(player, fx, fy):
    DASH = 96.0
    mn = WALL + 14.0
    mx = WORLD_W - WALL - 14.0
    my = WORLD_H - WALL - 14.0
    dist = DASH
    # wall clamp: never end inside or beyond a wall
    if fx < -0.001:
        dist = min(dist, max(0.0, (player.x - mn) / -fx))
    elif fx > 0.001:
        dist = min(dist, max(0.0, (mx - player.x) / fx))
    if fy < -0.001:
        dist = min(dist, max(0.0, (player.y - mn) / -fy))
    elif fy > 0.001:
        dist = min(dist, max(0.0, (my - player.y) / fy))

    ex = player.x + fx * dist
    ey = player.y + fy * dist

    # small objects (parked cars; traffic/remotes are empty in the port):
    # land just past the far side
    objs = [{'x': p['x'], 'y': p['y'], 'r': p['radius'] + 6.0} for p in PARKED]
    for o in objs:
        if math.hypot(ex - o['x'], ey - o['y']) < o['r'] + player.radius:
            ex = o['x'] + fx * (o['r'] + player.radius + 4.0)
            ey = o['y'] + fy * (o['r'] + player.radius + 4.0)

    # buildings: walk back along the dash line to just in front of the
    # near edge in 4 px steps
    for b in BUILDINGS:
        left = b['x'] - b['w'] / 2.0 - player.radius
        right = b['x'] + b['w'] / 2.0 + player.radius
        top = b['y'] - b['h'] / 2.0 - player.radius
        bottom = b['y'] + b['h'] / 2.0 + player.radius
        if ex < left or ex > right or ey < top or ey > bottom:
            continue
        t = dist
        while t > 0:
            px = player.x + fx * t
            py = player.y + fy * t
            if px < left or px > right or py < top or py > bottom:
                break
            t -= 4.0
        ex = player.x + fx * max(0.0, t)
        ey = player.y + fy * max(0.0, t)

    # re-clamp after the object/building adjustments
    ex = clamp(ex, mn, mx)
    ey = clamp(ey, mn, my)
    player.x = ex
    player.y = ey


def resolve_flight_landing(player):
    # buildings: shortest push out of the slab, to just past the near edge
    for b in BUILDINGS:
        left = b['x'] - b['w'] / 2.0
        top = b['y'] - b['h'] / 2.0
        nx = clamp(player.x, left, left + b['w'])
        ny = clamp(player.y, top, top + b['h'])
        dx = player.x - nx
        dy = player.y - ny
        d = math.hypot(dx, dy)
        if d >= player.radius:
            continue
        if d == 0:
            # dead centre: exit along the shallowest axis
            toL = player.x - left
            toR = left + b['w'] - player.x
            toT = player.y - top
            toB = top + b['h'] - player.y
            m = min(toL, toR, toT, toB)
            if m == toL:
                dx, dy = -1.0, 0.0
            elif m == toR:
                dx, dy = 1.0, 0.0
            elif m == toT:
                dx, dy = 0.0, -1.0
            else:
                dx, dy = 0.0, 1.0
            d = 1.0
        player.x = nx + (dx / d) * (player.radius + 2.0)
        player.y = ny + (dy / d) * (player.radius + 2.0)
    # fountain basin: circular push-out just past the rim
    fdx = player.x - BASIN[0]
    fdy = player.y - BASIN[1]
    fd = math.hypot(fdx, fdy)
    frr = BASIN[2] + player.radius + 2.0
    if fd < frr:
        ux = 1.0 if fd == 0 else fdx / fd
        uy = 0.0 if fd == 0 else fdy / fd
        player.x = BASIN[0] + ux * frr
        player.y = BASIN[1] + uy * frr
    # small objects: land just past the far side (same set/radii as the dash)
    objs = [{'x': p['x'], 'y': p['y'], 'r': p['radius'] + 6.0} for p in PARKED]
    for o in objs:
        dx = player.x - o['x']
        dy = player.y - o['y']
        d = math.hypot(dx, dy)
        rr = o['r'] + player.radius + 4.0
        if d >= rr or d == 0:
            continue
        player.x = o['x'] + (dx / d) * rr
        player.y = o['y'] + (dy / d) * rr


def spawn_projectile(scene, local, player, fx, fy):
    sx = player.x + fx * 20.0
    sy = player.y + fy * 20.0
    scene.projectiles.append({
        'x': sx, 'y': sy,
        'vx': fx * 600.0, 'vy': fy * 600.0,
        'travelled': 0.0, 'range': 240.0,
        'owner': local,
    })


def update_projectiles(scene, dt):
    lst = scene.projectiles
    if not lst:
        return
    mn = WALL + 6.0
    for i in range(len(lst) - 1, -1, -1):
        pr = lst[i]
        pr['x'] += pr['vx'] * dt
        pr['y'] += pr['vy'] * dt
        pr['travelled'] += math.hypot(pr['vx'], pr['vy']) * dt

        hit = pr['travelled'] >= pr['range']
        # first car hit: the other local seats (the shooter never hits
        # himself); hitbox = shell radius + car radius
        if not hit:
            for local in scene.locals:
                if local is pr['owner']:
                    continue
                p = local.player
                if math.hypot(p.x - pr['x'], p.y - pr['y']) < p.radius + SHELL_R:
                    hit = True
                    break
        # AI traffic eats the shell too (cars.js: remote players render as
        # locals online, so only the AI check is missing here — the room's
        # live ai list hangs off scene.aiCars, empty in the port). Hitbox =
        # car radius + shell radius, same 14 + SHELL_R as cars.js. Damage is
        # NOT applied here: the burst lands in scene.events and the room's
        # blast relay damages every AI inside BLAST_R (server.py).
        if not hit:
            for ai in scene.aiCars:
                if math.hypot(ai['x'] - pr['x'],
                              ai['y'] - pr['y']) < 14.0 + SHELL_R:
                    hit = True
                    break
        # map walls absorb the shell
        if not hit and (pr['x'] < mn or pr['x'] > WORLD_W - mn
                        or pr['y'] < mn or pr['y'] > WORLD_H - mn):
            hit = True

        if hit:
            lst.pop(i)
            detonate(scene, pr['x'], pr['y'], pr['owner'])


def detonate(scene, x, y, owner):
    # §50: the server drains this to relay the blast (FX to every seat,
    # damage + knock to the AI traffic). Parity runs never read it.
    scene.events.append({
        't': 'blast',
        'seat': owner.seat if owner is not None else None,
        'x': x, 'y': y,
    })
    # owner.net is null in the port: the offline path applies the blast
    # directly (the shooter is skipped via owner_local)
    apply_blast(scene, x, y, None, owner)


def apply_blast(scene, x, y, byId, ownerLocal):
    for local in scene.locals:
        p = local.player
        car = local.roster[local.current]
        if local is ownerLocal:
            continue  # shooter
        d = math.hypot(p.x - x, p.y - y)
        if d > BLAST_R:
            continue
        active = p.abilityActive > 0
        kind = car.ability['kind'] if car.ability else None
        # ramp flight and active nitro/charge/flight sit over the top
        if p.rampFly > 0:
            continue
        if active and kind in ('nitro', 'charge', 'flight'):
            continue
        car.damage = min(1.0, car.damage + 0.22)
        if not (active and kind == 'silk'):
            # knockback rides the decaying gk field (a raw vx/vy impulse
            # would be swallowed by grip before the car moves)
            ux = 0.0
            uy = 0.0
            if d > 1.0:
                ux = (p.x - x) / d
                uy = (p.y - y) / d
            p.gkx = (p.gkx or 0.0) + ux * CANNON_KNOCK
            p.gky = (p.gky or 0.0) + uy * CANNON_KNOCK


# ---- gust wind (cars.js §7/§26) -------------------------------------------

def gust_scale_at(sx, sy, heading, x, y):
    hfx = math.sin(heading)
    hfy = -math.cos(heading)
    relx = x - sx
    rely = y - sy
    fwd = relx * hfx + rely * hfy
    if fwd <= 0 or fwd > GUST_REACH:
        return 0.0
    lat = relx * -hfy + rely * hfx
    if abs(lat) > GUST_HALF_W:
        return 0.0
    return 1.0 - fwd / GUST_REACH


def update_gust_wind(scene, dt):
    sources = []
    for l in scene.locals:
        p = l.player
        car = l.roster[l.current]
        if p.abilityActive > 0 and car.ability and car.ability['kind'] == 'gust':
            sources.append({'x': p.x, 'y': p.y, 'heading': p.heading, 'seat': l})
    if not sources:
        # no window up anywhere: every blow flag re-arms (§26)
        for l in scene.locals:
            l.player.gustBlown = False
        return
    for l in scene.locals:
        p = l.player
        car = l.roster[l.current]
        inWind = False
        for src in sources:
            if src['seat'] is l:
                continue  # the shooter never pushes itself
            # immunities: active abilities + ramp flight
            if p.rampFly > 0:
                continue
            if p.abilityActive > 0 and car.ability:
                if car.ability['kind'] in ('nitro', 'charge', 'silk', 'flight'):
                    continue
            scale = gust_scale_at(src['x'], src['y'], src['heading'], p.x, p.y)
            if not scale:
                continue
            hfx = math.sin(src['heading'])
            hfy = -math.cos(src['heading'])
            inWind = True
            if not p.gustBlown:
                # one-shot blow-away on first cloud touch (§26)
                p.gkx = (p.gkx or 0.0) + hfx * GUST_BLOW
                p.gky = (p.gky or 0.0) + hfy * GUST_BLOW
                p.gustBlown = True
            gx = p.gkx + hfx * GUST_ACC * scale * dt
            gy = p.gky + hfy * GUST_ACC * scale * dt
            mag = math.hypot(gx, gy)
            if mag > GUST_KMAX:
                gx *= GUST_KMAX / mag
                gy *= GUST_KMAX / mag
            p.gkx = gx
            p.gky = gy
        if not inWind:
            p.gustBlown = False  # out of every line: re-arm


# ---- collision stack (cars.js) --------------------------------------------

def collide_buildings(scene, local, player):
    if player.phase:
        return
    noKnock = is_invulnerable(local, player)
    hw, hl = car_half(local.roster[local.current].key)
    for b in BUILDINGS:
        mtv = obb_mtv((b['x'], b['y'], 0.0, b['w'] / 2.0, b['h'] / 2.0),
                      (player.x, player.y, player.heading, hw, hl))
        if mtv is None:
            continue
        player.x += mtv[0]
        player.y += mtv[1]
        ln = math.hypot(mtv[0], mtv[1])
        ux = mtv[0] / ln
        uy = mtv[1] / ln
        impact = math.hypot(player.vx, player.vy)
        dot = player.vx * ux + player.vy * uy
        if dot < 0 and not noKnock:
            player.vx -= dot * ux * 1.3
            player.vy -= dot * uy * 1.3
        end_charge(scene, local, player)
        if impact > 90.0:
            crash(scene, local, player, impact * 0.9,
                  player.x - ux * ln * 0.5, player.y - uy * ln * 0.5)


def collide_gate_posts(scene, local, player):
    if not scene.gateGantry.get('visible'):
        return
    if player.phase:
        return
    noKnock = is_invulnerable(local, player)
    hw, hl = car_half(local.roster[local.current].key)
    for (px, py, pr) in POSTS:
        mtv = obb_mtv((px, py, 0.0, pr, pr),
                      (player.x, player.y, player.heading, hw, hl))
        if mtv is None:
            continue
        player.x += mtv[0]
        player.y += mtv[1]
        ln = math.hypot(mtv[0], mtv[1])
        ux = mtv[0] / ln
        uy = mtv[1] / ln
        impact = math.hypot(player.vx, player.vy)
        dot = player.vx * ux + player.vy * uy
        if dot < 0 and not noKnock:
            player.vx -= dot * ux * 1.3
            player.vy -= dot * uy * 1.3
        end_charge(scene, local, player)
        if impact > 90.0:
            crash(scene, local, player, impact * 0.9,
                  player.x - ux * ln * 0.5, player.y - uy * ln * 0.5)


def collide_fountain(scene, local, player):
    if player.phase:
        return
    noKnock = is_invulnerable(local, player)
    hw, hl = car_half(local.roster[local.current].key)
    pbox = (player.x, player.y, player.heading, hw, hl)
    near = obb_closest(pbox, BASIN[0], BASIN[1])
    dx = near[0] - BASIN[0]
    dy = near[1] - BASIN[1]
    d = math.hypot(dx, dy)
    if d >= BASIN[2]:
        return
    if d > 0:
        ux = dx / d
        uy = dy / d
        player.x += ux * (BASIN[2] - d)
        player.y += uy * (BASIN[2] - d)
    else:
        # basin centre inside the car: escape along the shallower box axis
        s = math.sin(player.heading)
        c = math.cos(player.heading)
        rx = BASIN[0] - pbox[0]
        ry = BASIN[1] - pbox[1]
        pu = rx * c + ry * s
        pv = rx * s - ry * c
        eu = hw + BASIN[2] - abs(pu)
        ev = hl + BASIN[2] - abs(pv)
        if eu <= ev:
            sg = 1.0 if pu >= 0 else -1.0
            ux = -c * sg
            uy = -s * sg
            player.x += ux * eu
            player.y += uy * eu
        else:
            sg = 1.0 if pv >= 0 else -1.0
            ux = -s * sg
            uy = c * sg
            player.x += ux * ev
            player.y += uy * ev
    dot = player.vx * ux + player.vy * uy
    if dot < 0 and not noKnock:
        player.vx -= dot * ux * 1.3
        player.vy -= dot * uy * 1.3
    end_charge(scene, local, player)


def collide_cars(scene, local):
    player = local.player
    # silk riders, ghosts and phasing cars pass through parked cars
    if player.phase:
        return
    pSpeed = math.hypot(player.vx, player.vy)
    myCar = local.roster[local.current]
    boulderCharging = (player.abilityActive > 0 and myCar.ability
                       and myCar.ability['kind'] == 'charge')
    hw, hl = car_half(myCar.key)
    for p in scene.parked:
        # parked boxes are axis-aligned: createParkedCars drops the rotation
        phw, phl = car_half(p['key'])
        mtv = obb_mtv((p['x'], p['y'], 0.0, phw, phl),
                      (player.x, player.y, player.heading, hw, hl))
        if mtv is None:
            continue
        player.x += mtv[0]
        player.y += mtv[1]
        ln = math.hypot(mtv[0], mtv[1])
        ux = mtv[0] / ln
        uy = mtv[1] / ln
        dot = player.vx * ux + player.vy * uy
        # the parked branch has NO noKnock check — the cancel always fires
        if dot < 0:
            player.vx -= dot * ux * 1.3
            player.vy -= dot * uy * 1.3
        end_charge(scene, local, player)
        if pSpeed > 100.0:
            crash(scene, local, player, pSpeed,
                  player.x - ux * ln * 0.5, player.y - uy * ln * 0.5)
    # AI traffic / remote boxes: the port runs with scene.traffic = [] and
    # no remotes — that loop is dead here (server.py owns traffic online)


def collide_locals(scene, locals_):
    if len(locals_) < 2:
        return
    a = locals_[0].player
    b = locals_[1].player
    if a.phase or b.phase:
        return
    aCh = car_half(locals_[0].roster[locals_[0].current].key)
    bCh = car_half(locals_[1].roster[locals_[1].current].key)
    mtv = obb_mtv((a.x, a.y, a.heading, aCh[0], aCh[1]),
                  (b.x, b.y, b.heading, bCh[0], bCh[1]))
    if mtv is None:
        return
    ln = math.hypot(mtv[0], mtv[1])
    ux = mtv[0] / ln
    uy = mtv[1] / ln
    push = ln / 2.0
    carA = locals_[0].roster[locals_[0].current]
    carB = locals_[1].roster[locals_[1].current]
    aCharging = (a.abilityActive > 0 and carA.ability
                 and carA.ability['kind'] == 'charge')
    bCharging = (b.abilityActive > 0 and carB.ability
                 and carB.ability['kind'] == 'charge')
    # charge plow: the charger keeps his line, the struck seat is shoved
    # twice as far; two charging Boulders pass through each other
    if aCharging and not bCharging:
        b.x += ux * 2.0 * push
        b.y += uy * 2.0 * push
    elif bCharging and not aCharging:
        a.x -= ux * 2.0 * push
        a.y -= uy * 2.0 * push
    else:
        a.x -= ux * push
        a.y -= uy * push
        b.x += ux * push
        b.y += uy * push
    if not aCharging:
        end_charge(scene, locals_[0], a)
    if not bCharging:
        end_charge(scene, locals_[1], b)
    if aCharging:
        apply_spin(b, a.x, a.y)
    if bCharging:
        apply_spin(a, b.x, b.y)

    rel = math.hypot(a.vx - b.vx, a.vy - b.vy)
    closing = -((a.vx - b.vx) * (-ux) + (a.vy - b.vy) * (-uy))
    impactSpeed = max(abs(closing), rel * 0.35)
    if impactSpeed > 80.0:
        ix = (a.x + b.x) / 2.0
        iy = (a.y + b.y) / 2.0
        # the charger is plowed through, not crashed into
        if not aCharging:
            crash(scene, locals_[0], a, impactSpeed, ix, iy)
        if not bCharging:
            crash(scene, locals_[1], b, impactSpeed, ix, iy)


def clamp_to_world(scene, local, player):
    # NOT phase-gated: the map walls stay solid for every car, grace or no
    mn = WALL + 14.0
    mx = WORLD_W - WALL - 14.0
    my = WORLD_H - WALL - 14.0
    impact = 0.0
    touchedWall = False
    if player.x < mn:
        impact = max(impact, -player.vx)
        player.x = mn
        if player.vx < 0:
            player.vx = 0.0
        touchedWall = True
    elif player.x > mx:
        impact = max(impact, player.vx)
        player.x = mx
        if player.vx > 0:
            player.vx = 0.0
        touchedWall = True
    if player.y < mn:
        impact = max(impact, -player.vy)
        player.y = mn
        if player.vy < 0:
            player.vy = 0.0
        touchedWall = True
    elif player.y > my:
        impact = max(impact, player.vy)
        player.y = my
        if player.vy > 0:
            player.vy = 0.0
        touchedWall = True
    if touchedWall:
        end_charge(scene, local, player)
    if impact > 120.0:
        crash(scene, local, player, impact, player.x, player.y)


# ---- the player tick (cars.js updatePlayer) --------------------------------

def switch_car(scene, local, index):
    if index == local.current or index < 0 or index >= len(local.roster):
        return False
    local.current = index
    # §58: a scheme belongs to a model — the new car lands on STOCK paint
    # (the server mirrors loc.scheme back onto the Player row, so the client
    # texture + cookie follow from there)
    local.scheme = None
    player = local.player
    # ability state is per-car: wipe the old car's window so nothing leaks
    player.outOfFuelShown = False
    player.towTimer = 0.0
    player.abilityActive = 0.0
    player.abilityCd = 0.0
    player.abilityCdMax = 0.0
    player.flying = False
    player.chargeGrace = 0.0
    return True


def cycle_scheme(scene, local):
    """§58: advance this seat's paintway overlay — STOCK -> scheme A ->
    scheme B -> STOCK (_CAR_SCHEMES pair order). Purely cosmetic: the roster
    entry, its gauges and all ability state stay the same car, so unlike
    switch_car nothing resets here. Returns the new scheme key (None = STOCK
    paint); a car without baked AI variants (Sparkle/Blaze) has an empty pair
    and refuses (None). The client owns the texture; the server mirrors the
    key onto the Player row (sc) and back through the snapshot."""
    car = local.roster[local.current]
    pair = _CAR_SCHEMES.get(car.key) or ()
    if not pair:
        return None
    at = pair.index(local.scheme) if local.scheme in pair else -1
    local.scheme = pair[at + 1] if at + 1 < len(pair) else None
    return local.scheme


def ramp_hidden(clips, x, y):
    # Hidden-geometry clip test (ping-77c705, mirror of js/cars.js rampHidden):
    # a clip [axis, limit, side] silences the pad for positions past the band
    # edge that hides it — side * coord > side * limit means the car sits on
    # the asphalt above the tucked-under stretch, where the pad is invisible
    # and must not launch anything.
    for (cax, clim, cside) in clips or []:
        v = x if cax == 0 else y
        if cside * v > cside * clim:
            return True
    return False


def update_player(scene, local, dt):
    player = local.player
    car = local.roster[local.current]
    # terrain samples the PRE-update position
    terrain = terrain_at(player.x, player.y)
    noFuel = car.fuel <= 0
    inp = local.keys
    ai = local.aiCmd
    aiFull = bool(ai) and local.aiFull

    # ability timers tick every frame
    if player.abilityCd > 0:
        player.abilityCd = max(0.0, player.abilityCd - dt)
    if player.abilityActive > 0:
        player.abilityActive = max(0.0, player.abilityActive - dt)
        if player.abilityActive == 0.0 and car.ability and car.ability['kind'] == 'charge':
            # CHARGE grace: the moment the burst times out
            player.chargeGrace = CHARGE_GRACE
    if player.chargeGrace > 0:
        player.chargeGrace = max(0.0, player.chargeGrace - dt)
    if player.startGrace > 0:
        player.startGrace = max(0.0, player.startGrace - dt)
    if player.rampCd > 0:
        player.rampCd = max(0.0, player.rampCd - dt)
    if player.rampFly > 0:
        player.rampFly = max(0.0, player.rampFly - dt)

    # the press edge is consumed UNCONDITIONALLY (never buffered)
    abilityPressed = inp.consume_press('ability')
    if not local.staging and car.ability and abilityPressed and player.abilityCd <= 0:
        trigger_ability(scene, local, player, car)

    flying = ((player.abilityActive > 0 and car.ability
               and car.ability['kind'] == 'flight')
              or player.rampFly > 0)
    if player.flying and not flying:
        resolve_flight_landing(player)
    player.flying = flying

    silk = (player.abilityActive > 0 and car.ability
            and car.ability['kind'] == 'silk')
    player.phase = bool(silk or player.ghost or flying or player.startGrace > 0)
    charging = (player.abilityActive > 0 and car.ability
                and car.ability['kind'] == 'charge')
    gusting = (player.abilityActive > 0 and car.ability
               and car.ability['kind'] == 'gust')
    dancing = scene.modeInfo is not None and scene.modeInfo.get('kind') == 'dance'

    # axes (touch drive stick) win over binary holds when non-zero — the
    # fixture never feeds them
    axisThrottle = inp.axis('throttleY')
    axisSteer = inp.axis('steerX')
    if charging:
        throttle = 1.0
    elif aiFull:
        throttle = ai['throttle']
    else:
        throttle = axisThrottle or (
            (1.0 if inp.is_down('up') else 0.0)
            + (-1.0 if inp.is_down('down') else 0.0))
    steer = axisSteer or (
        (1.0 if inp.is_down('right') else 0.0)
        + (-1.0 if inp.is_down('left') else 0.0))
    handbrake = False if charging else inp.is_down('handbrake')

    # boost: hold with fuel in the tank and charge in the meter
    boostHeld = False if aiFull else inp.is_down('boost')
    wantBoost = boostHeld and player.boost > 0 and not noFuel
    # boost forces the car forward when coasting
    if wantBoost and throttle == 0.0:
        throttle = 1.0

    maxSpeed = car.maxSpeed
    accel = car.accel
    grip = car.grip
    if terrain == 'sand' and not charging and not flying and not dancing:
        maxSpeed *= car.sandSpeed
        grip *= car.sandGrip
    dmg = car.damage
    if not dancing:
        maxSpeed *= 1.0 - dmg * 0.30
        critical = clamp((dmg - 0.9) / 0.1, 0.0, 1.0)
        maxSpeed *= 1.0 - critical * 0.20
    if flying:
        maxSpeed = car.maxSpeed * FLIGHT_SPEED_BONUS
    if charging:
        maxSpeed *= 2.0
        accel *= 2.2
    if gusting:
        maxSpeed *= 1.35
        accel *= 1.5

    player.effectiveMaxSpeed = maxSpeed

    if wantBoost:
        maxSpeed *= 1.4
        accel *= 1.4
        player.boost = max(0.0, player.boost - dt / 4.0)
    elif not boostHeld:
        # passive recharge; the client's effective roster carries no
        # boostRegen, so the flat 25 s default applies
        player.boost = min(1.0, player.boost + dt / (car.boostRegen or 25.0))
    player.boostActive = wantBoost
    grip *= 1.0 - dmg * 0.28

    fx = math.sin(player.heading)
    fy = -math.cos(player.heading)
    rx = math.cos(player.heading)
    ry = math.sin(player.heading)

    fwd = player.vx * fx + player.vy * fy
    lat = player.vx * rx + player.vy * ry

    # BRAKE SLIDE: brake while turning at speed kicks the car into a slide
    sliding = (not charging and not flying and player.spin <= 0
               and throttle < 0 and steer != 0 and fwd > 40.0)
    player.sliding = sliding

    if not noFuel and throttle > 0:
        # a flyer launches at full acceleration — damage never touches the air
        fwd += accel * (1.0 if flying else 1.0 - dmg * 0.35) * dt
    elif not noFuel and throttle < 0:
        if sliding:
            if fwd > 15.0:
                fwd -= car.accel * 0.7 * dt
        elif fwd > 15.0:
            fwd -= car.accel * 1.6 * dt
        else:
            fwd -= car.accel * 0.55 * dt

    # rolling drag
    if flying:
        drag = FLIGHT_DRAG
    elif handbrake:
        drag = 0.7
    elif terrain == 'sand':
        drag = 1.0
    else:
        drag = 0.44
    if throttle == 0.0 and not handbrake and abs(fwd) > 28.6:
        drag *= 0.4
    if noFuel:
        drag += 1.6
    fwd *= math.exp(-drag * dt)
    if fwd > maxSpeed:
        fwd = maxSpeed
    if fwd < -maxSpeed * 0.45:
        fwd = -maxSpeed * 0.45
    if noFuel and abs(fwd) < 5.0:
        fwd = 0.0

    # engine braking while coasting
    if throttle == 0.0 and not flying and abs(fwd) < 28.6:
        t = 1.0 - abs(fwd) / 28.6
        fwd *= math.exp(-(0.5 + 2.5 * t) * dt)
        pull = 16.0 * t * dt
        if fwd > 0:
            fwd = max(0.0, fwd - pull)
        elif fwd < 0:
            fwd = min(0.0, fwd + pull)

    # lateral grip: slide / handbrake / silk soften the decay
    if sliding:
        gripUse = grip * 0.45
    elif handbrake:
        gripUse = grip * 0.10
    else:
        gripUse = grip
    lat *= math.exp(-gripUse * (0.12 if silk else 1.0) * dt)

    # Boulder spin-out: heading forced by the spin rate, steering disabled
    spinning = player.spin > 0
    if spinning:
        player.spin = max(0.0, player.spin - dt)
        player.heading += player.spinDir * SPIN_RATE * dt
        player.steerHold = 0.0

    speedAbs = abs(fwd)
    # HANDBRAKE DRIFT: drive the lateral slide toward a target slip angle
    if handbrake and steer != 0 and not spinning and not flying and fwd > 30.0:
        slipTarget = -steer * abs(fwd) * math.tan(HANDBRAKE_SLIP)
        lat += (slipTarget - lat) * min(1.0, HANDBRAKE_SLIDE_RATE * dt)
    if speedAbs > 3.0 and not spinning:
        dirn = 1.0 if fwd >= 0 else -1.0
        # speed dulls quick steering; a held direction charges turn back
        # (same-DIRECTION, not same value: analog axes jitter every frame —
        # float equality starved the charge under touchstick/gamepad input,
        # ping-35e008 / ping-f9201e)
        # 2026-12-18 tuning pass (user ask: steering still felt slow): the
        # top-speed floor rose 0.35x -> 0.50x and the charge ramp is 0.15s ->
        # 0.75s full (was 0.25s -> 1.0s); mirrored in js/cars.js updatePlayer
        speedDull = 1.0 - 0.5 * clamp((speedAbs - 90.0) / 240.0, 0.0, 1.0)
        if steer != 0.0 and steer * player.lastSteer > 0.0:
            player.steerHold = min(1.25, player.steerHold + dt)
        else:
            player.steerHold = 0.0
        player.lastSteer = steer
        charge = clamp((player.steerHold - 0.15) / 0.6, 0.0, 1.0)
        # DANCE no longer adds a turn factor (§53, user ask 2026-12-18: dance
        # mode made the car turn "really fast") — steering reads exactly as in
        # free roam while the party is up; mirrored in js/cars.js updatePlayer
        turnMul = ((1.0 if silk else speedDull + charge * (1.0 - speedDull))
                   * (1.25 if sliding else 1.0)
                   * (HANDBRAKE_TURN if handbrake else 1.0))
        player.heading += (steer * car.turn * player_sens(local)
                           * min(1.0, speedAbs / 90.0) * turnMul * dirn * dt)
    else:
        player.steerHold = 0.0

    # recompose velocity along the updated heading basis
    nfx = math.sin(player.heading)
    nfy = -math.cos(player.heading)
    nrx = math.cos(player.heading)
    nry = math.sin(player.heading)
    player.vx = nfx * fwd + nrx * lat
    player.vy = nfy * fwd + nry * lat

    player.x += player.vx * dt
    player.y += player.vy * dt
    # GUST push: position-level decaying impulse
    if player.gkx or player.gky:
        player.x += player.gkx * dt
        player.y += player.gky * dt
        gkDecay = math.exp(-3.5 * dt)
        player.gkx *= gkDecay
        player.gky *= gkDecay

    # CORNER-JUMP RAMP: a grounded car rolling over a pad with speed flies
    if player.rampCd <= 0 and player.rampFly <= 0 and not player.flying and RAMPS:
        for ri, (rpx, rpy, ra) in enumerate(RAMPS):
            rdx = player.x - rpx
            rdy = player.y - rpy
            along = rdx * math.cos(ra) + rdy * math.sin(ra)
            across = -rdx * math.sin(ra) + rdy * math.cos(ra)
            if abs(along) > RAMPS_HALF_L + RAMPS_TRIGGER_PAD:
                continue
            if abs(across) > RAMPS_HALF_W + RAMPS_TRIGGER_PAD:
                continue
            # hidden-geometry clip (ping-77c705): skip the pad where a band
            # hides it — the trigger stays silent on the asphalt above the
            # tucked-under stretch, while the sand side of the mouth catches
            if ramp_hidden(RAMPS_CLIPS[ri] if ri < len(RAMPS_CLIPS) else [],
                           player.x, player.y):
                continue
            rampSpeed = math.hypot(player.vx, player.vy)
            if rampSpeed <= RAMPS_MIN_SPEED:
                continue
            player.rampFly = RAMPS_FLY_DUR
            player.rampCd = RAMPS_CD
            kick = max(rampSpeed * RAMPS_KICK_MULT, RAMPS_KICK_MIN)
            player.vx = math.sin(player.heading) * kick
            player.vy = -math.cos(player.heading) * kick
            # airborne for the rest of this frame too
            player.flying = True
            player.phase = True
            break

    # fuel burn
    if not noFuel and (throttle != 0.0 or speedAbs > 25.0):
        burn = (car.fuelDrain * dt
                * (0.25 + 0.75 * abs(throttle)
                   + 0.15 * (speedAbs / max(1.0, maxSpeed))))
        car.fuel = max(0.0, car.fuel - burn)
    if car.fuel <= 0 and not player.outOfFuelShown:
        player.outOfFuelShown = True
    if car.fuel > 0.02:
        player.outOfFuelShown = False

    if player.crashCooldown > 0:
        player.crashCooldown -= dt

    collide_buildings(scene, local, player)
    collide_gate_posts(scene, local, player)
    collide_fountain(scene, local, player)
    collide_cars(scene, local)
    clamp_to_world(scene, local, player)

    player.speed = math.hypot(player.vx, player.vy)
    player.terrain = terrain
    player.drifting = (abs(lat) > 38.0
                       or (handbrake and player.speed > 55.0)
                       or sliding)


STEER_SENS = {}  # seat -> sensitivity (injected; default 1)


def player_sens(local):
    # DustHandling.steer semantics: finite && > 0 -> clamp to 0.25..2, else 1
    v = STEER_SENS.get(str(local.seat), 1.0)
    try:
        v = float(v)
    except (TypeError, ValueError):
        return 1.0
    if math.isfinite(v) and v > 0:
        return clamp(v, 0.25, 2.0)
    return 1.0


# ---- service interactions (main.js handleInteractions) ----------------------

FM_LABELS = ['RACE', 'TAG', 'STOP', 'RESTART', 'DANCE']


def fountain_item_state(i, stopped, online, modeActive, dancing, racing):
    if i == 2:
        # STOP ends whatever is running; solo dancers must always be able
        # to call the party off (§14)
        if not stopped:
            return {'hint': 'STOP AT THE PLAZA'}
        if not modeActive:
            return {'hint': 'NO MODE RUNNING'}
        return {'ready': True, 'action': 'stop', 'kind': None}
    if i == 4:
        # DANCE (§14) is the one mode that works solo
        if not stopped:
            return {'hint': 'STOP AT THE PLAZA'}
        if modeActive and not dancing:
            return {'hint': 'MODE ALREADY RUNNING'}
        return {'ready': True,
                'action': 'stop' if dancing else 'start',
                'kind': 'dance'}
    if i in (0, 3, 5) and online >= 1:
        # §57 solo race: RACE and RESTART work with a single joined driver —
        # the race needs its own driver, not two (§37's finish condition is
        # already needed = 1 for one racer). §59: LAPS joins the same
        # relaxation — setting the lap count solo is a core single-driver use
        # case. Offline (online = 0) there is no room to set, so the 2+ hint
        # stands there; TAG below keeps its 2+ rule.
        if not stopped:
            return {'hint': 'STOP AT THE PLAZA'}
        if i == 0 and modeActive:
            return {'hint': 'MODE ALREADY RUNNING'}
        if i == 3 and not modeActive:
            return {'hint': 'NO MODE RUNNING'}
        if i == 5:
            # §59: the room's race total can't change under a running race
            # (any phase) — 5->1 would finish everyone instantly
            if racing:
                return {'hint': 'FINISH THE RACE FIRST'}
            return {'ready': True, 'action': 'laps', 'kind': None}
        if i == 3:
            return {'ready': True, 'action': 'restart', 'kind': None}
        return {'ready': True, 'action': 'start', 'kind': 'race'}
    if online < 2:
        return {'hint': 'NEED 2+ DRIVERS'}
    if not stopped:
        return {'hint': 'STOP AT THE PLAZA'}
    if i <= 1 and modeActive:
        return {'hint': 'MODE ALREADY RUNNING'}
    if i >= 2 and not modeActive:
        return {'hint': 'NO MODE RUNNING'}
    if i == 3:
        return {'ready': True, 'action': 'restart', 'kind': None}
    return {'ready': True, 'action': 'start', 'kind': 'race' if i == 0 else 'tag'}


def fire_fountain_item(scene, local, i):
    speed = local.player.speed or 0.0
    stopped = speed <= 45
    online = scene.onlineCount  # the port builds with 0; the server sets it
    modeActive = scene.modeInfo is not None
    dancing = modeActive and scene.modeInfo.get('kind') == 'dance'
    racing = modeActive and scene.modeInfo.get('kind') == 'race'
    st = fountain_item_state(i, stopped, online, modeActive, dancing, racing)
    if not st.get('ready'):
        local.fmHint = st['hint']
        return False
    # §59: LAPS is a non-closing item — it cycles the room's race total with
    # the menu left open (the live label IS the confirmation); every other
    # item closes the menu and arms the 2 s cooldown
    if st['action'] != 'laps':
        local.fmOpen = False
        local.fmCooldown = 2.0
    local.fmHint = ''
    # §50: the server drains this to arbitrate the mode (start race/tag,
    # stop, restart, dance, laps); the port has no relay, so firing is purely
    # local state. Parity runs never read scene.events.
    scene.events.append({
        't': 'fountain', 'seat': local.seat,
        'action': st['action'], 'kind': st['kind'],
    })
    return True


def update_fountain_menu(scene, local, dt, speed):
    inp = local.keys
    if not local.fmOpen:
        if local.fmCooldown > 0:
            local.fmCooldown -= dt
            return
        local.fmOpen = True
        local.fmHint = ''
        # drain any interact press that landed before the panel opened
        inp.consume_press('interact')
        inp.consume_press('interactAlt')

    # autopilot hook: aiCmd is null in the port

    # keys 1-6 fire items directly (§17, §59); every press is drained even
    # after one fired. §58: the scheme press drains here too — the plaza is
    # a menu, not a paint shop
    for i in range(6):
        p = inp.consume_press('car%d' % (i + 1))
        if p and local.fmOpen:
            fire_fountain_item(scene, local, i)
    inp.consume_press('scheme')
    if not local.fmOpen:
        return
    # the service strip render is HUD-only


def close_fountain_menu(scene, local):
    if not local.fmOpen:
        return
    local.fmOpen = False


def set_hud_prompt(scene, local, prompt):
    """The HUD prompt line is state, not rendering: online the seat's own
    handleInteractions never runs, so main.js mirrors the server's prompt
    string onto its HUD (hud.js updateHud reads hud.prompt). scene.huds
    carries {'prompt': ''} per seat — the server widens it to the room's
    max_players; parity runs never read it."""
    if 0 <= local.seat < len(scene.huds):
        scene.huds[local.seat]['prompt'] = prompt


def handle_interactions(scene, local, dt):
    player = local.player
    inp = local.keys
    car = local.roster[local.current]
    px = player.x
    py = player.y
    speed = player.speed or 0.0
    interact = (inp.is_down('interact') or inp.is_down('interactAlt')
                or bool(local.aiCmd and local.aiCmd.get('interact')))

    gas = INTERACT.get('gas')
    mech = INTERACT.get('mechanic')
    burger = INTERACT.get('burger')
    dGas = math.hypot(px - gas[0], py - gas[1]) if gas else float('inf')
    dMech = math.hypot(px - mech[0], py - mech[1]) if mech else float('inf')
    dBurger = math.hypot(px - burger[0], py - burger[1]) if burger else float('inf')
    nearGas = dGas < (gas[2] if gas else 0.0)
    nearMech = dMech < (mech[2] if mech else 0.0)
    nearBurger = dBurger < (burger[2] if burger else 0.0)

    # main.js clears the prompt line before the fountain check, so the menu
    # owns the line while a seat is parked at the plaza
    prompt = ''

    # Fountain plaza (§6.2/§17): proximity opens the mode menu and 1-5
    # become its selectors, so the car-switch drain must not run here
    fountain = INTERACT.get('fountain')
    nearFountain = (bool(fountain)
                    and math.hypot(px - fountain[0], py - fountain[1]) < fountain[2])
    if nearFountain:
        update_fountain_menu(scene, local, dt, speed)
        set_hud_prompt(scene, local, '')
        return
    close_fountain_menu(scene, local)

    carKeys = ['car1', 'car2', 'car3', 'car4', 'car5', 'car6']
    canSwitch = nearMech and speed <= 45
    if not canSwitch:
        # drain presses so arriving at a shop never auto-switches a car
        # (§58: the scheme press drains the same way — a queued repaint must
        # not fire the moment you park)
        for name in carKeys:
            inp.consume_press(name)
        inp.consume_press('scheme')

    if nearGas:
        if speed > 45:
            prompt = 'STOP AT THE PUMP'
        elif car.fuel >= 0.999:
            prompt = 'TANK IS FULL'
        elif interact:
            car.fuel = min(1.0, car.fuel + 0.55 * dt)
            prompt = 'REFUELING...'
        else:
            prompt = 'HOLD ' + local.interactName + ' — REFUEL (free)'
        set_hud_prompt(scene, local, prompt)
        return

    # empty tank away from the pump: free tow back to the gas station
    # (soft-fail recovery). Checked before the shop/burger branches so a car
    # that ran dry while parked at a building can still call the tow.
    if gas and car.fuel <= 0 and speed < 10:
        if interact:
            player.towTimer += dt
            pct = min(100, int(math.floor(player.towTimer / 2.0 * 100.0 + 0.5)))
            prompt = 'CALLING TOW... ' + str(pct) + '%'
            if player.towTimer >= 2:
                player.towTimer = 0.0
                player.x = gas[0]
                player.y = gas[1] - 34.0
                player.vx = 0.0
                player.vy = 0.0
                player.heading = math.pi
                player.crashCooldown = 0.5
                # §50: the teleport is indistinguishable from a gate snap, so
                # the client shows the TOWED popup off this event instead
                scene.events.append({'t': 'tow', 'seat': local.seat})
        else:
            player.towTimer = 0.0
            prompt = ('OUT OF FUEL — HOLD ' + local.interactName
                      + ' FOR A FREE TOW')
        set_hud_prompt(scene, local, prompt)

    if nearMech:
        if speed > 45:
            set_hud_prompt(scene, local, 'STOP AT THE SHOP')
            return
        # repair with E
        repairing = False
        if interact and car.damage > 0.001:
            car.damage = max(0.0, car.damage - 0.55 * dt)
            repairing = True
            prompt = 'REPAIRING...'
        # free car switch: 1-6
        for i in range(6):
            if inp.consume_press('car%d' % (i + 1)):
                switch_car(scene, local, i)

        # §58 repaint: the scheme press cycles this seat's paintway overlay
        # over the car's baked AI colourways — same shop gate as the car
        # swap, but the car itself never changes: roster entry, gauges and
        # ability state all survive. Sparkle and Blaze carry review schemes
        # but no baked AI variants, so they refuse with a hint held on the
        # prompt line for a beat (the shop's own prompt would otherwise
        # overwrite it the frame after)
        if inp.consume_press('scheme'):
            pair = _CAR_SCHEMES.get(car.key) or ()
            if not pair:
                local.schemeHint = 'NO SCHEME FOR ' + car.name.upper()
                local.schemeHintT = 1.6
            else:
                cycle_scheme(scene, local)
                local.schemeHint = ''
                local.schemeHintT = 0.0

        if local.schemeHintT > 0.0:
            local.schemeHintT -= dt
            prompt = local.schemeHint
        elif not repairing:
            # one line: the car list moved onto the showroom floor. Touch
            # swaps with the CYCLE button instead of 1-6 — the prompt names
            # it (local.touchMode), and the button itself reads out the car
            # this seat is driving. swapRange is the seat's car-key range
            # ('1-6' by default), injected from the seat's input messages.
            if local.touchMode:
                prompt = ('TAP CYCLE TO SWAP CARS - '
                          + local.interactName + ' TO REPAIR')
            else:
                prompt = ('PRESS ' + local.swapRange + ' TO SWAP CARS - '
                          + local.interactName + ' TO REPAIR')
        set_hud_prompt(scene, local, prompt)
        return

    # Burger Dog: hold E to eat — fills the boost meter, adds a little fuel
    if nearBurger:
        if speed > 45:
            prompt = 'STOP AT THE COUNTER'
        elif interact:
            player.boost = min(1.0, player.boost + 0.45 * dt)
            car.fuel = min(1.0, car.fuel + 0.10 * dt)
            if player.boost >= 1:
                prompt = 'BOOST READY — HOLD ' + local.boostName
            else:
                prompt = ('EATING... BOOST '
                          + str(int(math.floor(player.boost * 100.0 + 0.5)))
                          + '%')
        elif player.boost >= 1:
            prompt = 'BOOST READY — HOLD ' + local.boostName
        else:
            prompt = 'HOLD ' + local.interactName + ' — EAT (FILLS BOOST)'
        set_hud_prompt(scene, local, prompt)
        return

    set_hud_prompt(scene, local, prompt)


# ---- the run ----------------------------------------------------------------

def extract(loc):
    p = loc.player
    car = loc.roster[loc.current]
    return {
        'x': p.x, 'y': p.y,
        'heading': p.heading, 'vx': p.vx, 'vy': p.vy, 'speed': p.speed,
        'fuel': car.fuel, 'damage': car.damage,
        'boost': p.boost, 'boostActive': bool(p.boostActive),
        'abilityCd': p.abilityCd, 'abilityActive': p.abilityActive,
        'flying': bool(p.flying), 'rampFly': p.rampFly, 'rampCd': p.rampCd,
        'ghost': bool(p.ghost), 'drifting': bool(p.drifting),
        'sliding': bool(p.sliding),
        'terrain': p.terrain,
        'crashCooldown': p.crashCooldown, 'chargeGrace': p.chargeGrace,
        'startGrace': p.startGrace,
        'gkx': p.gkx, 'gky': p.gky,
        'spin': p.spin, 'towTimer': p.towTimer,
        'current': loc.current, 'carKey': car.key,
        'fmOpen': bool(loc.fmOpen),
    }


def build_scene(data):
    global WORLD_W, WORLD_H, WALL, BANDS, RAMPS, RAMPS_CLIPS, BUILDINGS, INTERACT, PARKED, BASIN, POSTS
    geo = data['geometry']
    WORLD_W = float(geo['world_w'])
    WORLD_H = float(geo['world_h'])
    WALL = float(geo['wall'])
    BANDS = [(float(b[0]), float(b[1]), float(b[2]), float(b[3]), b[4], bool(b[5]))
             for b in geo['bands']]
    RAMPS = [(float(r[0]), float(r[1]), float(r[2])) for r in geo['ramps']]
    # hidden-geometry clips derived from the SAME injected geometry (the
    # client derives its own from world.js — the parity gate diffs both)
    RAMPS_CLIPS = ramp_clips(RAMPS, BANDS)
    BUILDINGS = [{'x': float(b[0]), 'y': float(b[1]),
                  'w': float(b[2]), 'h': float(b[3])} for b in geo['buildings']]
    INTERACT = {k: (float(v[0]), float(v[1]), float(v[2]), v[3])
                for k, v in geo['interact'].items()}
    # createParkedCars: {x, y, sprite, key, radius: 14} — NO rotation field,
    # so collideCars reads p.rotation || 0 and the boxes are axis-aligned
    PARKED = [{'x': float(p[0]), 'y': float(p[1]),
               'key': p[3] or 'parked_car', 'radius': 14.0}
              for p in geo['parked']]
    BASIN = (float(geo['basin'][0]), float(geo['basin'][1]), float(geo['basin'][2]))
    POSTS = [(float(p[0]), float(p[1]), float(p[2])) for p in geo['posts']]

    scene = Scene()
    for plan in data['seats']:
        loc = Local(plan['seat'], data['roster'])
        loc.current = plan['carIndex']
        scene.locals.append(loc)
    scene.parked = PARKED
    for k, v in (data.get('steerSens') or {}).items():
        STEER_SENS[str(k)] = v
    return scene


def step(scene, dt, contacts=True):
    """One tick of the game's own substep body, verbatim ordering (main.js
    update()). run() loops this for the parity replay; the server drives it
    in-process with contacts=False and runs its own seat-vs-seat pair loop
    instead (the server's loop is the sole seat-vs-seat authority online).
    """
    scene.state['elapsed'] += dt
    if scene.goFlash > 0:
        scene.goFlash = max(0.0, scene.goFlash - dt)
    update_gust_wind(scene, dt)
    for loc in scene.locals:
        # staging / autopilot branches are inert in the port
        update_player(scene, loc, dt)
    if contacts:
        collide_locals(scene, scene.locals)
    update_projectiles(scene, dt)
    # updateTraffic: the port skips AI traffic (scene.traffic = [])
    for loc in scene.locals:
        handle_interactions(scene, loc, dt)


def run(scene, frames, sets, warps, ticks):
    trajectory = []
    setsByTick = {}
    for cmd in sets:
        setsByTick.setdefault(cmd['tick'], []).append(cmd)
    warpsByTick = {}
    for cmd in warps:
        warpsByTick.setdefault(cmd['tick'], []).append(cmd)

    for tick in range(ticks):
        # set commands: gauge overrides on the seat's CURRENT car, before
        # that tick's controller + physics
        for cmd in setsByTick.get(tick, ()):
            for seatKey, vals in cmd['set'].items():
                loc = scene.locals[int(seatKey)]
                car = loc.roster[loc.current]
                for k, v in vals.items():
                    setattr(car, k, v)
        # position warps: re-plant at a known spot, velocity zeroed
        for cmd in warpsByTick.get(tick, ()):
            for seatKey, w in cmd['warps'].items():
                p = scene.locals[int(seatKey)].player
                p.x = float(w['x'])
                p.y = float(w['y'])
                if w.get('heading') is not None:
                    p.heading = float(w['heading'])
                p.vx = 0.0
                p.vy = 0.0
                p.speed = 0.0
                p.gkx = 0.0
                p.gky = 0.0

        # the recorded holds (rising edges queue presses, exactly like
        # DustKeys.setVirtual does for virtual input)
        frame = frames[tick]
        for seatKey, holds in frame.items():
            loc = scene.locals[int(seatKey)]
            for a, v in holds.items():
                loc.keys.set_virtual(a, bool(v))

        step(scene, DT)

        trajectory.append({
            'tick': tick,
            'seats': [extract(loc) for loc in scene.locals],
            'projectiles': len(scene.projectiles),
        })
    return trajectory


def main():
    data = json.load(sys.stdin)
    scene = build_scene(data)
    initialState = [extract(loc) for loc in scene.locals]
    trajectory = run(scene, data['frames'], data.get('sets', []),
                     data.get('warps', []), int(data['ticks']))
    # rampClips rides along so the parity physics gate can diff the two
    # hidden-geometry derivations (js/world.js vs ramp_clips) on the exact
    # geometry it just ran (ping-77c705)
    json.dump({'initialState': initialState, 'trajectory': trajectory,
               'rampClips': RAMPS_CLIPS},
              sys.stdout, allow_nan=False)
    sys.stdout.write('\n')


if __name__ == '__main__':
    main()