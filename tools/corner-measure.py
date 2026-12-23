# tools/corner-measure.py
# Dirt-exit attribution probe for AI corner behaviour — the measurement
# harness behind the routing-redesign decision (PLAN.md §61 candidate).
# NOT a shipped feature: no server, no browser, no player. It steps the real
# server.Game.update_ai headless (the same tick the live room runs — identical
# to tools/sim-ai.py's driver), so every number here is the live code's own.
#
# The report (observed from the player's seat): AI cars wallow off the road at
# map corners and "gradually get back on track". Four candidate mechanisms
# stack up at every corner (server.py update_ai):
#
#   M1 chord      patrol is pure pursuit between sparse hand-placed nodes; the
#                 corner arc is whatever the turning circle produces from the
#                 chord, and corner braking only eases the speed cap.
#   M2 frame-flip lane following measures the lateral offset in the frame of
#                 the NEAREST ring band (_ring_frame); at a corner the nearest
#                 band switches mid-turn and the two frames' "right side"
#                 point different ways, so the lane-keeper's steering term
#                 jumps across the corner.
#   M3 bulge      avoidance pushes laterally within 60 px of a car ahead; the
#                 adhesion comment itself says the bulge near a corner can
#                 push the car onto sand.
#   M4 recovery   once off-road, adhesion latches and merges back at the
#                 AI_ADHERE_SPEED cap — slow by design (anti-orbit), reads as
#                 a wallow. This is the TIME cost, not the cause.
#
# Every dirt exit (on a band last tick, off all bands this tick) is captured
# with the mechanisms that were live at the exit tick: corner context
# (curvature cap / no-pass / hold radii, which corner), the band frame flip,
# avoidance bulge + lane-keeper (recomputed with update_ai's own formulas),
# the adhesion latch, exit speed vs cruise, heading error, and which ring
# side the car left from. Recovery episodes (exit -> settled on-road) get
# duration + off-road distance, so the report can split "exits" (cause) from
# "dirt time" (cost).
#
# Isolation mode (default): fuel topped to 1.0 and damage zeroed every tick,
# so all four cars run at full cruise and never detour for service — every
# exit is a corner/traffic event, not an errand. --live keeps the real
# dynamics (fuel drain, crash damage, service errands) for a secondary pass;
# lap counting is patrol-only and slightly optimistic under --live.
#
# The run is deterministic (no RNG anywhere in update_ai): the same numbers
# come back every time, which is what makes this usable as the before/after
# baseline — re-run after the routing change and compare exits/lap, recovery
# times, and off-road share.
#
# Usage:
#   python tools/corner-measure.py [seconds] [--live] [--json PATH]
#   default seconds = 600 (~13 patrol laps per car on dust-valley)
import argparse
import json
import math
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
import server  # noqa: E402

clamp = server.clamp
wrap_angle = server.wrap_angle
DT = server.TICK_DT


def ring_band_idx(course, x, y):
    """(index of the nearest ring band among course.bands[:4], frame tuple)
    — the same selection _ring_frame makes, so flips are detected on the
    metric update_ai itself uses. (-1, None) when no ring band is near."""
    fr = server._ring_frame(course, x, y)
    if fr is None:
        return -1, None
    for i, b in enumerate(course.bands[:4]):
        if b == fr[0]:
            return i, fr
    return -1, fr


def lat_offset(fr, x, y):
    """Signed lateral offset in the band's traffic frame (+ = ring-inside),
    the same formula as update_ai's lane frame."""
    _bx, fcx, fcy, fdir_x, fdir_y, _d = fr
    return (x - fcx) * -fdir_y + (y - fcy) * fdir_x


def snap(course, a):
    x, y = a["x"], a["y"]
    idx, fr = ring_band_idx(course, x, y)
    return {
        "x": x, "y": y, "heading": a["heading"], "speed": a["speed"],
        "wp": a["wp"], "adhere": bool(a.get("adhere")),
        "laneTarget": a.get("laneTarget", server.AI_LANE_OFF),
        "on_road": server.road_at(course, x, y),
        "band_idx": idx, "fr": fr,
        "lat": lat_offset(fr, x, y) if fr else None,
    }


def avoid_probe(a, others):
    """Replicates update_ai's check() bulge geometry: peak bulge magnitude,
    count of cars within the 60 px forward window, nearest-other distance."""
    peak = 0.0
    near60 = 0
    nearest = 1e9
    fx = math.sin(a["heading"])
    fy = -math.cos(a["heading"])
    for o in others:
        if o is a:
            continue
        ddx = o["x"] - a["x"]
        ddy = o["y"] - a["y"]
        dist = math.hypot(ddx, ddy)
        nearest = min(nearest, dist)
        if dist > 120 or dist < 0.01:
            continue
        if ddx * fx + ddy * fy <= 0:
            continue  # not ahead of the nose
        if dist <= 60:
            near60 += 1
            peak = max(peak, (1 - dist / 60) * 0.5)
    return peak, near60, nearest


def sharp_nodes(course):
    """[(waypoint index, x, y)] for the graph's sharp (corner) nodes."""
    sharp = course.graph.get("sharp") or []
    wps = course.waypoints
    return [(i, wps[i][0], wps[i][1])
            for i in range(len(wps)) if i < len(sharp) and sharp[i]]


def pct(sorted_vals, q):
    if not sorted_vals:
        return 0.0
    i = min(len(sorted_vals) - 1, int(q * (len(sorted_vals) - 1)))
    return sorted_vals[i]


def measure(seconds, live=False):
    g = server.Game(server.COURSE_BY_ID[server.COURSES[0]["id"]])
    course = g.course
    wps = course.waypoints
    n_wp = len(wps)
    corners = sharp_nodes(course)
    hold_d = server.AI_CORNER_HOLD_DIST
    nopass_c = server.AI_NO_PASS_CORNER
    nopass_m = server.AI_NO_PASS_MERGE

    now = 1000.0
    t0 = now
    end = t0 + seconds
    frames = 0

    prev = {a["id"]: snap(course, a) for a in g.ai}
    exits = []            # one dict per dirt-exit event
    episodes = []         # recovery episodes: exit -> settled on-road
    offroad_s = {a["id"]: 0.0 for a in g.ai}
    adhere_s = {a["id"]: 0.0 for a in g.ai}
    laps = {a["id"]: 0 for a in g.ai}

    while now < end:
        now += DT
        g.update_ai(DT, now)
        frames += 1

        for a in g.ai:
            if not live:
                a["fuel"] = 1.0
                a["damage"] = 0.0
                a["cruise"] = g._ai_cruise(a)
            pre = prev[a["id"]]
            post = snap(course, a)
            post["t"] = now - t0

            move = math.hypot(post["x"] - pre["x"], post["y"] - pre["y"])

            # Off-road / adhesion timekeeping
            if not post["on_road"]:
                offroad_s[a["id"]] += DT
            if post["adhere"]:
                adhere_s[a["id"]] += DT

            # Lap = the patrol waypoint index wrapping (no service errands in
            # isolation mode, so wp only ever advances by +1)
            if post["wp"] < pre["wp"]:
                laps[a["id"]] += 1

            # Dirt exit: on a band last tick, off ALL bands this tick
            if pre["on_road"] and not post["on_road"]:
                x, y = post["x"], post["y"]
                sharp_d = course.graph["sharpDist"](x, y)
                merge_d = course.graph["mergeDist"](x, y)
                ci, ccx, ccy, cdist = min(
                    ((i, cx, cy, math.hypot(cx - x, cy - y))
                     for i, cx, cy in corners),
                    key=lambda t: t[3], default=(None, None, None, 1e9))
                # §61 attribution: the curvature cap replaced the old
                # AI_CORNER_* brake gate — was this car curvature-limited at
                # the exit tick? Window = v * AI_CURV_BRAKE_T px of route
                # ahead; cap < 1 means a sharp-kappa (uncommitted) sample
                # sat inside it and the target was being pulled down.
                proj = course.route.project(x, y)
                curv_cap = course.route.curv_cap(
                    proj, post["speed"], a["cruise"])
                curv_win = post["speed"] * server.AI_CURV_BRAKE_T
                fr = post["fr"]
                herr = None
                edge = None
                side = None
                lk = 0.0
                if fr is not None:
                    canon = math.atan2(fr[3], -fr[4])
                    herr = abs(wrap_angle(canon - post["heading"]))
                    bx, _by, bw, bh = fr[0]
                    half = (bh if bw >= bh else bw) / 2
                    edge = half - abs(post["lat"])
                    side = ("inside" if post["lat"] > 0 else "outside")
                    if not post["adhere"]:
                        # Lane-keeper contribution (update_ai: shift*0.75)
                        shift = clamp((post["laneTarget"] - post["lat"])
                                      / 40.0, -1.0, 1.0)
                        lk = shift * 0.75
                peak, near60, nearest = avoid_probe(a, g.ai)
                ev = {
                    "car": a["id"], "key": a["key"], "t": round(post["t"], 2),
                    "x": round(x, 1), "y": round(y, 1),
                    "speed": round(post["speed"], 1),
                    "cruise": round(a["cruise"], 1),
                    "ratio": round(post["speed"] / max(a["cruise"], 1.0), 2),
                    "latched": post["adhere"],
                    "corner_idx": ci,
                    "corner_d": round(cdist, 1),
                    "corner_dx": round(x - ccx, 1) if ci is not None else None,
                    "corner_dy": round(y - ccy, 1) if ci is not None else None,
                    "curv_cap": round(curv_cap, 3),
                    "curv_win": round(curv_win, 1),
                    "in_brake": curv_cap < 0.999,
                    "in_nopass_corner": sharp_d < nopass_c,
                    "in_hold": sharp_d < hold_d,
                    "in_nopass_merge": merge_d < nopass_m,
                    "sharp_d": round(sharp_d, 1),
                    "band_flip": post["band_idx"] != pre["band_idx"],
                    "band_pre": pre["band_idx"], "band_post": post["band_idx"],
                    "lat_pre": round(pre["lat"], 1) if pre["lat"] is not None else None,
                    "lat_post": round(post["lat"], 1) if post["lat"] is not None else None,
                    "edge_margin": round(edge, 1) if edge is not None else None,
                    "side": side,
                    "heading_err": round(herr, 2) if herr is not None else None,
                    "bulge": round(peak, 2), "cars_60": near60,
                    "nearest_other": round(nearest, 1),
                    "lane_keeper": round(lk, 2),
                }
                exits.append(ev)
                episodes.append({"exit": ev, "t0": post["t"], "t": 0.0,
                                 "dist": move, "car": a["id"]})
            else:
                # Advance any open episode for this car
                for ep in episodes:
                    if ep["car"] == a["id"] and ep.get("open", True):
                        ep["t"] += DT
                        ep["dist"] += move
                        if post["on_road"] and not post["adhere"]:
                            ep["open"] = False
                            ep["dur"] = round(ep["t"], 2)
                            ep["dist"] = round(ep["dist"], 1)

        prev = {a["id"]: snap(course, a) for a in g.ai}

    # Close episodes still open at the end
    for ep in episodes:
        if ep.get("open", True):
            ep["open"] = False
            ep["dur"] = round(ep["t"], 2)
            ep["dist"] = round(ep["dist"], 1)

    return {
        "meta": {
            "seconds": seconds, "live": live, "frames": frames,
            "course": course_id_of(g), "laps": laps,
        },
        "exits": exits,
        "episodes": [{k: v for k, v in ep.items() if k != "open"}
                     for ep in episodes],
        "offroad_s": offroad_s,
        "adhere_s": adhere_s,
    }


def course_id_of(g):
    return server.COURSES[0]["id"]


def report(res):
    exits = res["exits"]
    eps = [ep for ep in res["episodes"] if ep.get("dur") is not None]
    laps = res["meta"]["laps"]
    total_laps = sum(laps.values())
    seconds = res["meta"]["seconds"]
    cars = sorted(res["offroad_s"])

    print(f"corner-measure: course={res['meta']['course']} "
          f"seconds={seconds:.0f} mode={'LIVE' if res['meta']['live'] else 'isolated'}")
    print(f"  laps completed: " + "  ".join(f"{c}={laps[c]}" for c in cars)
          + f"  (total {total_laps})")
    print(f"  dirt exits: {len(exits)}  ({len(exits) / max(total_laps, 1):.2f} per lap)")

    if not exits:
        print("  no dirt exits — nothing to attribute")
        return

    # ---- per-car cost --------------------------------------------------
    print("\nper-car:")
    for c in cars:
        ce = [e for e in exits if e["car"] == c]
        ceps = [ep for ep in eps if ep["car"] == c]
        rec = sorted(ep["dur"] for ep in ceps)
        spd = [e["speed"] for e in ce]
        line = (f"  {c}: {len(ce)} exits ({len(ce) / max(laps[c], 1):.2f}/lap), "
                f"off-road {res['offroad_s'][c]:.1f}s "
                f"({100 * res['offroad_s'][c] / seconds:.2f}%), "
                f"adhering {res['adhere_s'][c]:.1f}s")
        if rec:
            line += (f", recovery mean {sum(rec) / len(rec):.1f}s "
                     f"max {max(rec):.1f}s")
            line += (f" | exit speed mean {sum(spd) / len(spd):.0f} "
                     f"min {min(spd):.0f} max {max(spd):.0f} px/s")
        else:
            line += ", no recoveries"
        print(line)

    # ---- attribution matrix --------------------------------------------
    n = len(exits)
    def share(pred):
        c = sum(1 for e in exits if pred(e))
        return f"{100 * c / n:5.1f}% ({c})"

    corner = lambda e: e["in_brake"] or e["in_nopass_corner"] or e["in_hold"]
    print("\nattribution (share of exits; categories overlap):")
    print(f"  at a corner (curv-cap/no-pass/hold):     {share(corner)}")
    print(f"  ring band frame flipped this tick:       {share(lambda e: e['band_flip'])}")
    print(f"  avoidance bulge live (>0.02):            {share(lambda e: e['bulge'] > 0.02)}")
    print(f"  lane-keeper active (|lk|>0.05):          {share(lambda e: abs(e['lane_keeper']) > 0.05)}")
    print(f"  adhesion latched this tick (M4):         {share(lambda e: e['latched'])}")
    print(f"  heading error > 0.5 rad at exit:         "
          f"{share(lambda e: e['heading_err'] is not None and e['heading_err'] > 0.5)}")
    resid_ids = {id(e) for e in exits
                 if not corner(e) and not e["band_flip"]
                 and e["bulge"] <= 0.02 and abs(e["lane_keeper"]) <= 0.05}
    n_resid = len(resid_ids)
    print(f"  residual (no mechanism live — chord/overshoot, M1): "
          f"{100 * n_resid / n:5.1f}% ({n_resid})")

    # ---- dirt-time split: where does the wallow TIME go? -----------------
    # Episodes map 1:1 to exits; attribute each episode's duration.
    tot_dirt = sum(ep["dur"] for ep in eps)
    def dirt_share(pred):
        c = sum(ep["dur"] for ep in eps if pred(ep["exit"]))
        return f"{100 * c / max(tot_dirt, 0.01):5.1f}% ({c:.0f}s)"
    print(f"\ndirt time by exit cause (total {tot_dirt:.0f}s):")
    print(f"  corner exits:   {dirt_share(corner)}")
    print(f"  frame flips:    {dirt_share(lambda e: e['band_flip'])}")
    print(f"  bulge exits:    {dirt_share(lambda e: e['bulge'] > 0.02)}")
    print(f"  residual:       {dirt_share(lambda e: id(e) in resid_ids)}")

    # ---- where on the map ------------------------------------------------
    print("\nexit locations by corner (idx, rel-offset of first exit, exits):")
    by_corner = {}
    for e in exits:
        by_corner.setdefault(e["corner_idx"], []).append(e)
    for ci in sorted(k for k in by_corner if k is not None):
        es = by_corner[ci]
        e0 = es[0]
        print(f"  corner {ci} ({e0['corner_dx']:+.0f},{e0['corner_dy']:+.0f} rel): "
              f"{len(es)} exits, mean edge margin "
              f"{sum(e['edge_margin'] for e in es if e['edge_margin'] is not None) / max(len(es), 1):.0f} px")
    far = by_corner.get(None, [])
    if far:
        print(f"  far from any corner: {len(far)} exits")
    sides = {}
    for e in exits:
        sides[e["side"] or "?"] = sides.get(e["side"] or "?", 0) + 1
    print(f"  left the ring from: " + "  ".join(f"{k}={v}" for k, v in sides.items()))

    # ---- exit speed ------------------------------------------------------
    ratios = sorted(e["ratio"] for e in exits)
    print(f"\nexit speed vs cruise: mean {sum(ratios) / len(ratios):.2f}  "
          f"p50 {pct(ratios, 0.5):.2f}  p90 {pct(ratios, 0.9):.2f}")
    buckets = [(0.0, 0.5), (0.5, 0.75), (0.75, 0.9), (0.9, 1.01)]
    for lo, hi in buckets:
        c = sum(1 for r in ratios if lo <= r < hi)
        print(f"    [{lo:.2f}, {hi:.2f}): {c}")


def main():
    ap = argparse.ArgumentParser(
        description="Dirt-exit attribution probe for AI corner behaviour "
                    "(headless, real update_ai; see the header comment).")
    ap.add_argument("seconds", nargs="?", type=float, default=600.0)
    ap.add_argument("--live", action="store_true",
                    help="keep real fuel/damage/errand dynamics (lap counts "
                         "slightly optimistic; default is the clean corner pass)")
    ap.add_argument("--json", metavar="PATH",
                    help="dump raw exits/episodes/summary as JSON")
    args = ap.parse_args()

    res = measure(args.seconds, live=args.live)
    report(res)

    if args.json:
        with open(args.json, "w", encoding="utf-8") as f:
            json.dump(res, f, indent=1)
        print(f"\nraw data -> {args.json}")


if __name__ == "__main__":
    main()
