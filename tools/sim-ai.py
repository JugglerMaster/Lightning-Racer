# Headless regression sim for the server AI traffic: steps the real
# Game.update_ai at the tick rate and watches for two symptoms:
#   - stacked clumps (cars are 22x36 px; overlap = min pair distance < 42,
#     the AI_RR separation floor; stacked = 3+ cars within 60 px)
#   - convoy-riding (Phase A block-time): a faster car stuck in the SAME
#     lane behind a slower one — the pair holds within 120 px, the leader
#     sits ahead of the follower's nose, the lateral gap is < 34 px, and
#     the leader runs slower than 85 % of the follower's cruise. Lane-indexed
#     following should keep every block to a few seconds (lane change +
#     pass); a persistent block is the reported bug, not just a tight gap.
# No server, no browser, no player — pure AI-vs-AI behaviour, so it isolates
# steering bugs.
#
# Usage:
#   python tools/sim-ai.py <scenario> [seconds]
# scenarios:
#   patrol   — four cars on their spawn ring (the reported bug's shape)
#   damaged — all four at 50% damage: service errands + queue behaviour
#   convoy   — all four spawned bunched on one road: does it self-resolve?
#   fuelout  — all four at fuel 0 at once (ping-34cafd's shape): the pump
#              queue under busy-hold errand logic — does it drain without
#              starving anyone, jamming a phase, or grinding the pack?
#
# Exit code 1 when any pair stays inside the 42 px separation floor for more
# than OVERLAP_PERSIST CONTINUOUS seconds, or blocked behind a slower leader
# for more than BLOCK_FAIL seconds, so this doubles as a check that traffic
# edits keep the pack apart AND moving. Brief sub-42 px contact during a
# lane-change pass is expected — see the pass/fail note at the bottom.
#
# 2026-12-22 re-baseline (post-§61, user decision): the fail thresholds
# below predate the route-following architecture. The errand fixes
# deliberately add close-quarters exposure (the ~3 s pump-approach crawl,
# in-lane following, in-place queuing), and the synthetic bunched scenarios
# now hold contact/blocks for seconds where the old thresholds expected
# pass transients. They are REGRESSION GATES against dramatic worsening,
# not tight gameplay limits — on-track quality is tools/corner-measure.py's
# job. Post-fix baseline (300 s): patrol contact 3.02 s / block 7.7 s,
# damaged 10.10 / 6.9, convoy 11.18 / 9.3, fuelout 22.72 / 28.6 + starve
# 61.5 s (crush 1 — one car at a time at the bay, fine).
import math
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
import server  # noqa: E402

SCEN = sys.argv[1] if len(sys.argv) > 1 else "patrol"
SECONDS = float(sys.argv[2]) if len(sys.argv) > 2 else 300.0

dt = server.TICK_DT
# §15 Phase 1: the sim drives the first registered course's room.
g = server.Game(server.COURSE_BY_ID[server.COURSES[0]["id"]])
now = 1000.0
t0 = now
end = t0 + SECONDS

if SCEN == "damaged":
    for a in g.ai:
        a["damage"] = 0.5
elif SCEN == "convoy":
    # Bunch all four on the top road aiming at the loop node AHEAD of them
    # in the traffic direction (TC_GAS on the current course) — forward
    # along the road, the shape the old four-corner harness tested (its
    # wp=1 was the next corner). Deriving the index from the graph keeps
    # the scenario meaningful if the loop is ever re-authored; a hardcoded
    # index would silently turn this into a U-turn-at-spawn test instead.
    ahead = g.course.graph["aheadIdx"](600.0, 400.0)
    for a in g.ai:
        a["x"], a["y"], a["wp"] = 600.0, 400.0, ahead
    g.ai[0]["x"] = 400.0
elif SCEN == "fuelout":
    # ping-34cafd's shape: the pack runs dry together and converges on the
    # one pump. Spawn the four staggered along the pump's approach segment
    # (around the queue stand-off, facing the mouth) so all four pick the
    # same errand within seconds and the busy-hold queue runs 3-4 deep —
    # the stand-off hold, the one-car-at-a-time bay, and the exit merge all
    # under load at once. Does it drain, or deadlock? Telemetry below
    # watches for phase jams, crush, and fuel starvation.
    ref = g.course.service.get("refuel")
    mouth, queue = ref["mouth"], ref["queue"]
    ax, ay = mouth[0] - queue[0], mouth[1] - queue[1]
    alen = math.hypot(ax, ay) or 1.0
    ax, ay = ax / alen, ay / alen           # unit vector queue -> mouth
    px, py = -ay, ax                        # perpendicular (lane stagger)
    for k, a in enumerate(g.ai):
        back = 60.0 - k * 35.0              # 60/25/-10/-45 px vs stand-off
        # 27 px lateral step: adjacent spawn pairs sit 44 px apart, clear of
        # the 42 px contact floor — the old 18 px step (39.4 px pairs) put
        # every pair INSIDE the floor at t=0, so the run opened with a
        # spawn crush (a0 at 220 px/s rear-ending a1 at 145) that had
        # nothing to do with the pump queue. Column shape unchanged.
        a["x"] = queue[0] - ax * back + px * (k - 1.5) * 27.0
        a["y"] = queue[1] - ay * back + py * (k - 1.5) * 27.0
        a["heading"] = math.atan2(ax, -ay)  # face down the approach
        a["fuel"] = 0.05
        # Harmonized spawn speed: the server spawns each car at
        # 0.8*its OWN cruise (a0 at 222 px/s), but the lattice gap sits
        # only ~2 px above the 42 px contact floor — the closing
        # transient between the fast and the slow cars ground that
        # margin into a 0.7 s spawn crush (min 38.4 px) that had nothing
        # to do with the pump queue. Everyone enters at the slowest
        # car's 0.8*cruise; the queue approach caps govern the rest.
        a["speed"] = 0.8 * min(b["cruise"] for b in g.ai)


def min_pair():
    best = 1e9
    for i in range(len(g.ai)):
        for j in range(i + 1, len(g.ai)):
            d = math.hypot(g.ai[i]["x"] - g.ai[j]["x"],
                           g.ai[i]["y"] - g.ai[j]["y"])
            best = min(best, d)
    return best


def stacked(radius=60.0, need=3):
    for seed in range(len(g.ai)):
        group = [seed]
        for i in range(len(g.ai)):
            if i == seed:
                continue
            if any(math.hypot(g.ai[i]["x"] - g.ai[j]["x"],
                              g.ai[i]["y"] - g.ai[j]["y"]) < radius
                   for j in group):
                group.append(i)
        if len(group) >= need:
            return "+".join(g.ai[i]["id"] for i in sorted(group))
    return None


# Block-time tracker (Phase A): seconds each follower has spent stuck in
# the same lane behind a slower leader — the convoy-ride symptom, measured
# geometrically (leader ahead of the follower's nose, lateral gap < 34 px)
# so it stays independent of the lane implementation inside update_ai.
# Re-baselined 2026-12-22 (see header): post-§61 worst is fuelout's 28.6 s
# (queue/exit crawl — damage can't be the sole cause: a leader needs damage
# > 0.43 to trip the 85 % gate, and the repair trigger extracts at 0.30),
# so 36 s catches a real regression with margin.
BLOCK_FAIL = 36.0
# Sustained-contact threshold: a pair inside the 42 px floor for longer than
# this is a stuck clump, not a lane-change pass transient (see pass/fail note).
# Re-baselined 2026-12-22 (see header): post-§61 worst is fuelout's 22.72 s
# (four cars converging on one pump under the errand-fix crawl caps); 30 s
# keeps the gate meaningful against a return to stuck-clump territory.
OVERLAP_PERSIST = 30.0
block = {}   # (leader_id, follower_id) -> seconds


def track_blocks():
    for ld in g.ai:
        lfx = math.sin(ld["heading"])
        lfy = -math.cos(ld["heading"])
        lrx = math.cos(ld["heading"])
        lry = math.sin(ld["heading"])
        for fd in g.ai:
            if fd is ld:
                continue
            dx = fd["x"] - ld["x"]
            dy = fd["y"] - ld["y"]
            dist = math.hypot(dx, dy)
            if dist > 120 or dist < 0.01:
                continue
            if dx * lfx + dy * lfy <= 0:
                continue  # leader not ahead of the follower's nose
            if abs(dx * lrx + dy * lry) >= 34:
                continue  # not the same lane
            if ld["speed"] >= fd["cruise"] * 0.85:
                continue  # leader not slower — a normal following gap
            block[(ld["id"], fd["id"])] = (
                block.get((ld["id"], fd["id"]), 0.0) + dt)


# Fuelout telemetry (fuelout scenario): the three ping-34cafd symptoms —
# cars stuck at fuel 0, grinding against each other near the pump, and a
# queue that never drains. Measures per-car service latency, phase jams
# (a phase held far longer than its work takes), and pump-zone crush.
# Phase caps: refuel itself is <= 2 s (0.55/s over a <1 tank), the mouth
# creep a few seconds, the merge yield at most AI_MERGE_MAX = 4 s —
# anything past these caps is a jam, not a slow errand. to_mech is
# excluded: the approach spans the map and its length tracks the spawn
# distance, so a long to_mech is normal.
PHASE_JAM_S = {"to_bay": 15.0, "dwell": 8.0, "exit": 20.0}
# Re-baselined 2026-12-22 (see header): post-§61 worst starve is 61.5 s
# (four cars, one pump, 15-48 s errand cycles incl. the deliberate approach
# crawl — a throughput shape, not a trigger-timing bug); 90 s is the
# regression line, not a design promise.
FUEL_EMPTY_S = 90.0    # fuel < 0.10 for longer than this = starvation
svc_start = {}    # car id -> elapsed s when the errand began
svc_done = {}     # car id -> elapsed s when it rejoined patrol
phase_worst = {}  # (car, phase) -> longest continuous stay in that phase
_phase_cur = {}   # car id -> (phase, start)
fuel_empty = {}   # car id -> seconds spent below 0.10 fuel
crush_max = 0     # max cars simultaneously within 130 px of the bay
_refuel_bay = None
if SCEN == "fuelout":
    _ref = g.course.service.get("refuel")
    if _ref is None:
        print("fuelout: this course has no refuel node — nothing to test")
        sys.exit(0)
    _refuel_bay = _ref["bay"]


def _flush_phase(car_id):
    cur = _phase_cur.pop(car_id, None)
    if cur is not None and cur[0] in PHASE_JAM_S:
        key = (car_id, cur[0])
        phase_worst[key] = max(phase_worst.get(key, 0.0),
                               (now - t0) - cur[1])


def track_fuelout():
    global crush_max
    near = 0
    for a in g.ai:
        svc = a.get("service")
        if svc is None:
            if a["id"] in svc_start:
                svc_done.setdefault(a["id"], now - t0)
            _flush_phase(a["id"])
        else:
            svc_start.setdefault(a["id"], now - t0)
            ph = svc["phase"]
            cur = _phase_cur.get(a["id"])
            if cur is None or cur[0] != ph:
                _flush_phase(a["id"])
                _phase_cur[a["id"]] = (ph, now - t0)
        if a["fuel"] < 0.10:
            fuel_empty[a["id"]] = fuel_empty.get(a["id"], 0.0) + dt
        if math.hypot(a["x"] - _refuel_bay[0],
                      a["y"] - _refuel_bay[1]) < 130:
            near += 1
    crush_max = max(crush_max, near)


frames = 0
overlap_frames = 0
worst = 1e9
last_stack = None
contact = {}      # (id, id) -> continuous seconds inside the 42 px floor
contact_worst = {}  # (id, id) -> longest continuous stretch this run
while now < end:
    now += dt
    g.update_ai(dt, now)
    track_blocks()
    if SCEN == "fuelout":
        track_fuelout()
    frames += 1
    mp = min_pair()
    worst = min(worst, mp)
    if mp < 42:
        overlap_frames += 1
    for i in range(len(g.ai)):
        for j in range(i + 1, len(g.ai)):
            key = (g.ai[i]["id"], g.ai[j]["id"])
            if math.hypot(g.ai[i]["x"] - g.ai[j]["x"],
                          g.ai[i]["y"] - g.ai[j]["y"]) < 42:
                contact[key] = contact.get(key, 0.0) + dt
                contact_worst[key] = max(contact_worst.get(key, 0.0),
                                         contact[key])
            else:
                contact[key] = 0.0
    st = stacked()
    if st != last_stack:
        print(f"t={now - t0:6.1f} {'STACKED ' + st if st else '        '}"
              f" minpair={mp:5.1f}  " + "  ".join(
                  f"{a['id']}({a['x']:7.0f},{a['y']:7.0f})"
                  f" v{a['speed']:5.0f} dmg{a['damage']:.2f}"
                  + (f" {a['service']['phase']}" if a["service"] else "")
                  for a in g.ai), flush=True)
        last_stack = st

print(f"\nscenario={SCEN} seconds={SECONDS:.0f}")
print(f"  worst minpair = {worst:.1f} px")
print(f"  overlap frames (<42 px) = {overlap_frames}/{frames}"
      f" ({100 * overlap_frames / frames:.2f}%)")
max_block = max(block.values()) if block else 0.0
print(f"  max block time = {max_block:.1f} s"
      f" ({len(block)} blocked pair(s) total)")
for (lid, fid), secs in sorted(block.items(), key=lambda kv: -kv[1])[:5]:
    print(f"    {fid} stuck behind {lid}: {secs:.1f} s")
for a in g.ai:
    print(f"  {a['id']} ({a['x']:.0f},{a['y']:.0f}) dmg={a['damage']:.2f} "
          f"wp={a['wp']} svc={a['service']['phase'] if a['service'] else None} "
          f"lane={a.get('laneTarget', 0):+.0f}")

fuelout_fail = False
if SCEN == "fuelout":
    for car_id in list(_phase_cur):     # flush phases still running
        _flush_phase(car_id)
    print("\n  fuelout: pump queue health (all cars started at fuel 0.05)")
    starve_worst = 0.0
    for a in g.ai:
        aid = a["id"]
        s = svc_start.get(aid)
        d = svc_done.get(aid)
        span = "never served" if d is None else f"{d - s:.1f} s"
        fe = fuel_empty.get(aid, 0.0)
        starve_worst = max(starve_worst, fe)
        jams = "; ".join(f"{ph} {secs:.1f} s"
                         for (cid, ph), secs in sorted(phase_worst.items())
                         if cid == aid) or "-"
        print(f"    {aid}: errand {span}, fuel-empty {fe:.1f} s, "
              f"phase jams: {jams}, final fuel {a['fuel']:.2f} "
              f"dmg {a['damage']:.2f}")
    unserved = [a["id"] for a in g.ai if a["id"] not in svc_done]
    jam_fail = any(secs > PHASE_JAM_S[ph]
                   for (_, ph), secs in phase_worst.items())
    print(f"  pump crush: max {crush_max} cars within 130 px of the bay")
    print(f"  unserved: {', '.join(unserved) or 'none'}")
    fuelout_fail = bool(unserved or starve_worst > FUEL_EMPTY_S or jam_fail)
    print(f"  verdict: {'FAIL' if fuelout_fail else 'ok'} "
          f"(starve cap {FUEL_EMPTY_S:.0f} s, jam caps "
          f"{PHASE_JAM_S}, crush {crush_max})")

# Pass/fail — two symptoms, both per-pair:
#   - sustained contact: a pair inside the 42 px floor for more than
#     OVERLAP_PERSIST CONTINUOUS seconds is a stuck clump (the end state of
#     the reported convoy-ride bug). The raw <42 px frame COUNT is NOT the
#     criterion: a clean lane-change pass legitimately brings two cars to
#     ~42-55 px — the lanes sit 52 px apart (AI_LANE_OFF = 26) and mid-change
#     the lateral gap dips under the floor for a few frames. The original
#     0.5 s line (pre-§61 worst was <= 0.25 s, 2x margin) was re-baselined
#     to 30 s on 2026-12-22 — see the header note; the bunched scenarios
#     now hold contact for seconds by design, and the gate only fires on a
#     return to stuck-clump territory.
#   - convoy-riding (block-time): a pair blocked longer than BLOCK_FAIL
#     seconds — the lane logic should have moved the faster car around.
# Spawn bunching in the convoy scenario is expected to self-resolve; the
# continuity requirement is what makes that safe to allow.
max_contact = max(contact_worst.values()) if contact_worst else 0.0
print(f"  longest continuous contact = {max_contact:.2f} s"
      f" (fail threshold {OVERLAP_PERSIST:.1f} s)")
for (aid, bid), secs in sorted(contact_worst.items(),
                               key=lambda kv: -kv[1])[:3]:
    if secs > 0:
        print(f"    {bid} inside 42 px of {aid}: up to {secs:.2f} s")
sys.exit(1 if (max_contact > OVERLAP_PERSIST or max_block > BLOCK_FAIL
               or fuelout_fail) else 0)
