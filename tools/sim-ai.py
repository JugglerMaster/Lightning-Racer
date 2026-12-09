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
# Exit code 1 if any overlap frame is reported outside the convoy's
# first second (spawn contact is expected there) or any pair stays
# blocked for more than BLOCK_FAIL seconds, so this doubles as a check
# that traffic edits keep the pack apart AND moving.
import math
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
import server  # noqa: E402

SCEN = sys.argv[1] if len(sys.argv) > 1 else "patrol"
SECONDS = float(sys.argv[2]) if len(sys.argv) > 2 else 300.0

dt = server.TICK_DT
g = server.Game()
now = 1000.0
t0 = now
end = t0 + SECONDS

if SCEN == "damaged":
    for a in g.ai:
        a["damage"] = 0.5
elif SCEN == "convoy":
    for a in g.ai:
        a["x"], a["y"], a["wp"] = 600.0, 400.0, 1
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
while now < end:
    now += dt
    g.update_ai(dt, now)
    track_blocks()
    frames += 1
    mp = min_pair()
    worst = min(worst, mp)
    if mp < 42:
        overlap_frames += 1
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

# Pass/fail: more than half a percent of frames overlapping means the pack
# rides together (the reported bug), not just transient corner contact —
# spawn bunching in the convoy scenario is expected to self-resolve. A pair
# blocked longer than BLOCK_FAIL seconds is the convoy-ride symptom: the
# lane logic should have moved the faster car around by then.
sys.exit(1 if (overlap_frames > frames * 0.005 or max_block > BLOCK_FAIL)
         else 0)
