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
#
# Exit code 1 when any pair stays inside the 42 px separation floor for more
# than OVERLAP_PERSIST CONTINUOUS seconds, or blocked behind a slower leader
# for more than BLOCK_FAIL seconds, so this doubles as a check that traffic
# edits keep the pack apart AND moving. Brief sub-42 px contact during a
# lane-change pass is expected — see the pass/fail note at the bottom.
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
BLOCK_FAIL = 12.0
# Sustained-contact threshold: a pair inside the 42 px floor for longer than
# this is a stuck clump, not a lane-change pass transient (see pass/fail note).
OVERLAP_PERSIST = 0.5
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

# Pass/fail — two symptoms, both per-pair:
#   - sustained contact: a pair inside the 42 px floor for more than
#     OVERLAP_PERSIST CONTINUOUS seconds is a stuck clump (the end state of
#     the reported convoy-ride bug). The raw <42 px frame COUNT is NOT the
#     criterion: a clean lane-change pass legitimately brings two cars to
#     ~42-55 px — the lanes sit 52 px apart (AI_LANE_OFF = 26) and mid-change
#     the lateral gap dips under the floor for a few frames. Measured worst
#     continuous contact across patrol/convoy/damaged is <= 0.25 s, so
#     0.5 s separates pass transients from real contact with 2x margin.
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
sys.exit(1 if (max_contact > OVERLAP_PERSIST or max_block > BLOCK_FAIL)
         else 0)
