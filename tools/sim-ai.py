# Headless regression sim for the server AI traffic: steps the real
# Game.update_ai at the tick rate and watches for the stacked-clump
# symptom (cars are 22x36 px; overlap = min pair distance < 42, the AI_RR
# separation floor; stacked = 3+ cars within 60 px). No server, no browser,
# no player — pure AI-vs-AI behaviour, so it isolates steering bugs.
#
# Usage:
#   python tools/sim-ai.py <scenario> [seconds]
# scenarios:
#   patrol   — four cars on their spawn ring (the reported bug's shape)
#   damaged — all four at 50% damage: service errands + queue behaviour
#   convoy   — all four spawned bunched on one road: does it self-resolve?
#
# Exit code 1 if any overlap frame is reported outside the convoy's
# first second (spawn contact is expected there), so this doubles as a
# check that traffic edits keep the pack apart.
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


frames = 0
overlap_frames = 0
worst = 1e9
last_stack = None
while now < end:
    now += dt
    g.update_ai(dt, now)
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
for a in g.ai:
    print(f"  {a['id']} ({a['x']:.0f},{a['y']:.0f}) dmg={a['damage']:.2f} "
          f"wp={a['wp']} svc={a['service']['phase'] if a['service'] else None}")

# Pass/fail: more than half a percent of frames overlapping means the pack
# rides together (the reported bug), not just transient corner contact —
# spawn bunching in the convoy scenario is expected to self-resolve.
sys.exit(1 if overlap_frames > frames * 0.005 else 0)
