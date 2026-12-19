// js/autopilot.js
// A per-seat AI driver with two modes (localStorage.dv_handling, per seat):
//   'kid'    — full autopilot: the AI produces the same command shape the
//              keyboard would (throttle / steer / handbrake / interact) and
//              main.js hands it to updatePlayer via local.aiCmd.
//   'assist' — assistant driver: the AI supplies steering only (plus the
//              interact hold during automatic service stops); the player
//              keeps gas, brakes, handbrake and boost.
//
// Behavior (both modes): the car patrols the dirt road loop; when fuel or
// damage runs low it routes itself to the gas pump or the mechanic shop over
// the course's road graph (the course file's roadgraph layer — directed BFS
// along the traffic flow, so it never drives against oncoming traffic) and
// services the car automatically — stopping, holding interact, and leaving
// once the job is done. Out of fuel anywhere except at the pump it calls the
// tow truck (the game's own free tow) and refuels when it lands — including
// from mid-service-errand, which the old refuel/repair exclusion used to
// deadlock. Both modes dodge buildings, the parked row, local traffic and
// (online) the server's player/AI proxies, commit to a side lane to pass
// a slower vehicle closing on in their lane, and — while a race is up —
// dodge the checkpoint gantry posts, which funnel the car through the gate
// opening instead of clipping them. While off the pavement (patrol mode) the
// car aims at the nearest paved point instead of its graph node, so a cannon
// knock or an avoidance bulge off the road ends in a quick return to asphalt
// rather than a plough through the dirt. In kid mode, stuck detection
// backs the car out and re-plans if it wanders off the route or pins itself
// on the approach to a service stop — including a wedge brake behind a lead
// car (a stopped or pace-matched vehicle inside the 40 px stopDist floor,
// where the brake alone can never free the car and the reverse has to), and
// a full back-out when it is wedged in a tight spot (the garage's showroom
// gap: a U-turn in 100 px wedges a fast car against the parked row, seen
// 2026-12-10); in assist
// mode the player is responsible for their own driving, so that recovery
// stays off (the post-service back-out still runs — it is part of the stop).
//
// Steering gain is divided by the seat's steering-sensitivity setting so the
// tuning slider changes human feel without making the AI a bad driver.

// The road graph is authored in the course file's roadgraph layer and
// compiled by js/roadgraph.js into the global AI_GRAPH (default: the built-in
// graph in js/world.js). The patrol loop, routing, ahead-index and the
// post-service exit all come from it — no node names or edge lists are
// hardcoded here, so a future map with a different topology needs no changes.
// Service stop points: the graph's service node for the goal, falling back
// to the interact point when a map has no such node — or null when the map
// carries neither (a course without a pump simply has no refuel stop).
function aiServiceStop(mode) {
  const node = AI_GRAPH.serviceNode(mode);
  if (node) return { x: node.x, y: node.y };
  const spot = mode === 'refuel' ? INTERACT.gas : INTERACT.mechanic;
  return spot ? { x: spot.x, y: spot.y } : null;
}

const AI_FUEL_TRIGGER = 0.22;   // head to the pump below this fuel
const AI_DMG_TRIGGER = 0.30;    // head to the garage above this damage
const AI_ARRIVE = 80;           // waypoint arrival radius

// §54 one-touch service errand tuning (see PLAN.md §54)
const AI_SVC_LATCH = 34;        // kid-mode stop latch: approach distance that
                                // commits to the stop sequence
const AI_SVC_STOP_V = 1;        // latch phase 1: brake/handbrake until below
                                // this speed, then hold interact
const AI_SVC_REBRAKE_V = 10;    // latch phase 2 hysteresis: moving faster than
                                // this again re-arms the brake
const AI_SVC_OVERSHOOT = 60;    // latched and farther than this from the stop
                                // = overshoot: back out once, a second one
                                // declares the leg blocked
const AI_SVC_STANDOFF = 150;    // px back along the approach axis to wait when
                                // the bay is occupied (mirrors the server AI's
                                // AI_QUEUE_STANDOFF)
const AI_SVC_BLOCK_T = 8;       // s without >1 px of progress toward the stop:
                                // the approach leg is blocked
const AI_SVC_RETRY_T = 6;       // s to hold at the standoff before retrying
const AI_SVC_GIVEUP_T = 30;     // still blocked after this: give up (patrol +
                                // busy note); the thresholds re-trigger later
const AI_SVC_NOREV_V = 15;      // forward speed below which a negative throttle
                                 // is reverse thrust in the sim (tools/sim.py
                                 // brake/reverse branch) — the service-stop brake
                                 // commands must never be issued below it
const AI_SVC_BAY_R = 50;        // px around a service stop within which another
                                 // car occupies the bay (the pump radius fits
                                 // one car — a second one has to wait)

// §54 one-touch service: pending SERVICE requests, seat → {t}. Module-level,
// deliberately OUTSIDE local.ai — an admin teleport nulls local.ai (the probe
// harness does it on every placement) and must not eat a queued request.
const servicePending = new Map();

function aiWrap(a) {
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}

function aiDist(ax, ay, bx, by) {
  return Math.hypot(ax - bx, ay - by);
}

// Build the route to a service stop node: the shared road graph does the
// directed BFS (so the car never routes against traffic), starts from the
// loop node AHEAD of the car in the traffic direction (never one behind it —
// that first leg would be a U-turn fighting the road adhesion), and marks
// sharp turns, the driveway mouth and the stop point slow. See js/roadgraph.js.
function aiBuildRoute(x, y, goalName) {
  return AI_GRAPH.route(x, y, goalName);
}

// Nearest paved point: the closest point on any road band (ring, driveways,
// fountain spur) — the off-road recovery target. Aiming here while the car
// is on sand heads for the shortest way back onto asphalt instead of plowing
// dirt toward a graph node on the far side of the loop.
function aiNearestRoad(x, y) {
  let best = null;
  let bestD = Infinity;
  for (const b of roadBands()) {
    const cx = Phaser.Math.Clamp(x, b.x, b.x + b.w);
    const cy = Phaser.Math.Clamp(y, b.y, b.y + b.h);
    const d = aiDist(x, y, cx, cy);
    if (d < bestD) { bestD = d; best = { x: cx, y: cy }; }
  }
  return best;
}

// §54: brake command for the service-stop sequence that never reverse-thrusts.
// The sim turns a negative throttle into reverse thrust once the forward speed
// drops below ~15 px/s (tools/sim.py brake/reverse branch), so a car braking
// toward a stop from a crawl flips into reverse and accelerates away from the
// bay (the 2026-12-18 orbit: a car latched at the pump braked through 15 px/s,
// reversed to 148 px/s, tripped the stuck recovery and looped the driveway
// forever). Below the threshold the brake becomes coast + handbrake; the
// engine-brake pull (|fwd| < 28.6 at throttle 0, sim.py) finishes the stop.
function aiSvcBrake(fwd, speed) {
  return fwd > AI_SVC_NOREV_V
    ? { throttle: -0.4, steer: 0, handbrake: speed < 6, interact: false }
    : { throttle: 0, steer: 0, handbrake: true, interact: false };
}

// §54: is another car within AI_SVC_BAY_R of a service stop — the bay is
// occupied? Checked explicitly because the blocked-progress detector can
// never fire under the collision model: car-vs-car contact is position-based
// MTV with no momentum (collide_cars / collide_locals in tools/sim.py), so a
// requester snowplows a stalled occupant aside and refuels alongside (the
// refuel gate is pure distance). Two sources, mirroring the collision scan:
// (i) the other seats of this page (split-screen locals), (ii) remote-player
// proxies — phasing cars (silk / flight / ramp-airborne) pass through and
// never count. Parked cars are deliberately ignored: the MECH stop sits
// inside the showroom gap between the parked row.
function aiBayOtherCar(scene, local, stop) {
  for (const l of scene.locals || []) {
    if (l === local || !l.player || !l.player.container) continue;
    const c = l.player.container;
    if (aiDist(c.x, c.y, stop.x, stop.y) < AI_SVC_BAY_R) return true;
  }
  if (scene.remotes) {
    for (const rp of scene.remotes.playerBoxes()) {
      if (rp.phasing) continue;
      if (aiDist(rp.x, rp.y, stop.x, stop.y) < AI_SVC_BAY_R) return true;
    }
  }
  return false;
}

// §54: form the occupied-bay standoff — the wait post 150 px back along the
// approach axis (the direction from the stop to the car, or straight back
// along the heading when the car is essentially on the stop), arm the retry
// window and drop any lane-pass commitment.
function aiFormSvcStand(ai, stop, x, y, heading) {
  const d = aiDist(x, y, stop.x, stop.y);
  const ux = d > 20 ? (x - stop.x) / d : -Math.sin(heading);
  const uy = d > 20 ? (y - stop.y) / d : Math.cos(heading);
  ai.svcStand = {
    x: stop.x + ux * AI_SVC_STANDOFF, y: stop.y + uy * AI_SVC_STANDOFF,
  };
  ai.svcRetryT = AI_SVC_RETRY_T;
  ai.svcHeld = false;
  ai.passT = 0;
}

// §54: reset the per-stop latch / overshoot / bay-wait state — called when a
// stop completes, when the leg is (re)dispatched, or when the errand is given
// up. The queue itself (ai.svc) is cleared separately, only on completion or
// give-up: the tow hand-off depends on it surviving.
function aiResetSvcStop(ai) {
  ai.svcPhase = 0;
  ai.svcOvershoot = 0;
  // Infinity, not 0: the progress check below reads `d < svcBestD - 1`, and a
  // 0 best would never admit a first reading — the watchdog would time every
  // approach instead of only the blocked ones
  ai.svcBestD = Infinity;
  ai.svcNoProg = 0;
  ai.svcBlockT = 0;
  ai.svcRetryT = 0;
  ai.svcStand = null;
  ai.svcHeld = false;
}

function aiFreshState(local) {
  const p = local.player;
  return {
    mode: 'patrol',
    ringIdx: AI_GRAPH.aheadIdx(p.container.x, p.container.y),
    // last frame's position — update()'s teleport detector reads it (see there)
    lastX: p.container.x,
    lastY: p.container.y,
    route: null,
    wp: 0,
    wpTime: 0,
    goal: null,
    stuck: 0,
    stuckN: 0,
    reverse: 0,
    towFrom: null,
    towWait: 0,
    // tow-mode residue nudge (see the 'tow' case): seconds left of the
    // current throttle pulse and seconds until the next one may start
    towNudgeT: 0,
    towNudgeP: 0,
    // backing out of a tight spot (post-service U-turn or a wedged stuck):
    // seconds left of the straight reverse + where we started from
    backout: 0,
    backoutFrom: null,
    // committed lane pass: steer bias + seconds it stays armed
    passDir: 0,
    passT: 0,
    // remote-vehicle velocity tracking (see aiTrackVehV): smoothed velocity
    // per proxy key ('p:'+id / 'd:'+index) and last frame's positions
    vehV: new Map(),
    prevVeh: new Map(),
    // §54 one-touch service errand: queue of service legs still to run
    // ('mech'/'gas', filtered against the stops the course carries), the
    // stop-latch phase, the overshoot count and the occupied-bay wait state
    // (see aiResetSvcStop). Cleared only on completion or give-up — the tow
    // hand-off keeps the queue.
    svc: null,
    svcPhase: 0,
    svcOvershoot: 0,
    // see aiResetSvcStop — the first approach reading must always set the best
    svcBestD: Infinity,
    svcNoProg: 0,
    svcBlockT: 0,
    svcRetryT: 0,
    svcStand: null,
    // occupied-bay wait: the car has captured the standoff post and is
    // holding it (handbrake) until the retry window is up
    svcHeld: false,
  };
}

// Remote-vehicle velocities for the avoidance scan. The player/AI proxies
// carry positions only (no velocity on the wire), so a lead moving at our own
// speed would otherwise read as fully stopped to aiAvoid: closing = our whole
// speed, stopDist balloons, and the brake pins the car behind a lead it is
// already keeping pace with. At the start grid the column spacing is 35 px —
// inside the 40 px stopDist floor, which brakes even at standstill — so a
// stopped or pace-matched lead dead ahead pinned the car forever (the grid
// wedge, reproduced 2026-12-16): the brake floor forbids the 18 px/s closing
// the lane pass needs to arm, and the avoidance braking zeroes ai.stuck so
// the reverse recovery never fires. Diff each proxy against last frame's
// position — smoothed across frames, teleports ignored — and hand the real
// velocity to aiAvoid.
function aiTrackVehV(ai, scene, dt) {
  if (!scene.remotes || !(dt > 0)) return;
  const cur = new Map();
  const track = (key, x, y) => {
    const prev = ai.prevVeh.get(key);
    ai.prevVeh.set(key, { x, y });
    let vx = 0, vy = 0;
    if (prev && Math.hypot(x - prev.x, y - prev.y) <= 300) {
      // a teleport (tow, marshal move) is not a velocity
      vx = (x - prev.x) / dt;
      vy = (y - prev.y) / dt;
    }
    const v = ai.vehV.get(key) || { vx: 0, vy: 0 };
    v.vx += (vx - v.vx) * 0.25;
    v.vy += (vy - v.vy) * 0.25;
    cur.set(key, v);
  };
  for (const rp of scene.remotes.playerList()) track('p:' + rp.id, rp.x, rp.y);
  const dots = scene.remotes.aiDots();
  for (let i = 0; i < dots.length; i++) track('d:' + i, dots[i].x, dots[i].y);
  ai.vehV = cur;
}

// Pursuit controller: steer toward a point, with a little lookahead blending
// into the next waypoint so junctions are taken smoothly. Returns a command.
// tightCap is the tight-spot crawl limit (near the parked row) — the
// turning circle is the limit there, not the throttle.
function aiDrive(local, tx, ty, dist, speedCap, tightCap = 999) {
  const p = local.player;
  const sens = window.DustHandling ? DustHandling.steer(local.seat) : 1;
  const gain = 2.6 / Math.max(0.3, sens);
  const desired = Math.atan2(tx - p.container.x, -(ty - p.container.y));
  const err = aiWrap(desired - p.heading);
  const steer = Phaser.Math.Clamp(err * gain, -1, 1);

  const car = local.roster[local.current];
  const maxSp = car.maxSpeed * (1 - car.damage * 0.3);
  const corner = Phaser.Math.Clamp(1 - Math.abs(err) * 1.15, 0.25, 0.85);
  const target = Math.min(speedCap, tightCap, maxSp * corner);

  const speed = p.speed || 0;
  let throttle;
  if (speed < target) throttle = 1;
  else if (speed > target * 1.25) throttle = -0.5;
  else throttle = 0;
  return { throttle, steer, handbrake: false };
}

// Obstacle avoidance: scan ahead for buildings, parked cars and traffic and
// steer around whatever sits in the path. Returns { push, brake, brakeHard }:
// push is a steering correction (-1..1, positive = right), brake flags an
// imminent collision. Obstacles close to the current aim point are ignored so
// deliberate service approaches (pulling right up to a pump or garage) are
// never fought by the avoidance; aimGuard tunes how close "close" is —
// service approaches use a tighter guard so cars beside the garage (the
// showroom row) are still dodged instead of being driven into.
function aiAvoid(scene, local, cmd, aim, aimGuard = 150) {
  const p = local.player;
  const px = p.container.x, py = p.container.y;
  const fx = Math.sin(p.heading), fy = -Math.cos(p.heading);
  const rx = Math.cos(p.heading), ry = Math.sin(p.heading);
  const fwdSpeed = p.vx * fx + p.vy * fy;
  const range = 220;
  let push = 0;
  let brake = false;
  let brakeHard = false;
  // a brake from a CLOSE vehicle is a wedge, not traffic sense — update()
  // keeps the stuck recovery armed for it (see the flag's use there)
  let wedge = false;
  // every obstacle considered this frame, collected once: the dodge scan
  // below walks it, and the lane-pass lead detection does too
  const obs = [];

  const consider = (ox, oy, rad, ovx, ovy, force, veh) => {
    const ddx = ox - px, ddy = oy - py;
    const ahead = ddx * fx + ddy * fy;
    if (ahead < -rad || ahead > range) return; // behind us or out of range
    if (aim && !force && aiDist(ox, oy, aim.x, aim.y) < aimGuard) return; // near the target: deliberate
    const side = ddx * rx + ddy * ry;
    const corridor = rad + 34; // car radius 14 + margin
    if (Math.abs(side) > corridor) return; // well off to the side

    const urgency = Phaser.Math.Clamp(1 - ahead / range, 0, 1)
      * Phaser.Math.Clamp(1 - Math.abs(side) / corridor, 0.15, 1);
    // steer away from the obstacle; a dead-ahead obstacle defers to the
    // route's own turning intent instead of picking a side at random
    const dir = Math.abs(side) < 8
      ? (cmd.steer >= 0 ? 1 : -1)
      : (side > 0 ? -1 : 1);
    push += dir * urgency * 1.15;

    // brake for dead-ahead obstacles at closing speed (the obstacle's own
    // forward motion along our axis cancels out — same-direction traffic
    // ahead doesn't count as closing until it slows)
    const deadAhead = Math.abs(side) < corridor * 0.5;
    if (!deadAhead) return;
    const obsFwd = ((ovx || 0) * fx + (ovy || 0) * fy);
    const closing = Math.max(0, fwdSpeed - obsFwd);
    const stopDist = 40 + closing * 0.45;
    if (ahead < stopDist) brake = true;
    if (ahead < stopDist * 0.55) brakeHard = true;
    // At this range braking alone cannot prevent the contact AND the car is
    // too slow to steer around: a stopped / pace-matched lead inside the 40 px
    // stopDist floor brakes the car to a standstill (the lane pass's 18 px/s
    // closing is exactly what the brake floor forbids), and a gate post or any
    // other obstacle dead-ahead does the same — with no speed there is no
    // steering authority to funnel around it (the start-gate pin, reproduced
    // 2026-12-16). Either way braking alone can never free the car, so flag it
    // for ANY close obstacle: update() keeps the stuck recovery armed and the
    // escalating reverse backs the car out to re-approach with room to steer.
    // Safe at speed — a car still moving ≥ 20 resets ai.stuck each frame, so
    // the flag only bites when the car is genuinely slow.
    if (ahead < 70) wedge = true;
  };

  for (const b of BUILDINGS) {
    // closest point on the AABB — corners included
    const nx = Phaser.Math.Clamp(px, b.x - b.w / 2, b.x + b.w / 2);
    const ny = Phaser.Math.Clamp(py, b.y - b.h / 2, b.y + b.h / 2);
    obs.push({ x: nx, y: ny, r: 4, vx: 0, vy: 0, veh: false });
  }
  for (const pc of scene.parked || []) {
    obs.push({ x: pc.x, y: pc.y, r: pc.radius || 16, vx: 0, vy: 0, veh: false });
  }
  const traffic = scene.traffic && !scene.state.multiplayer ? scene.traffic : [];
  for (const t of traffic) {
    obs.push({
      x: t.container.x, y: t.container.y, r: 14, vx: t.vx, vy: t.vy, veh: true,
    });
  }
  // Online, the local traffic list is empty and every other car on the road
  // arrives through the remote manager — its player/AI proxies are scanned
  // too, or the AI would drive straight through them. Self never proxies
  // itself in (remote.js keeps local seat ids out), so no id-skip needed.
  // The proxies carry positions only; the velocities come from aiTrackVehV's
  // frame-to-frame diff, or a same-speed lead reads as fully stopped.
  if (scene.remotes) {
    const vv = local.ai ? local.ai.vehV : null;
    for (const rp of scene.remotes.playerList()) {
      const v = vv ? vv.get('p:' + rp.id) : null;
      obs.push({
        x: rp.x, y: rp.y, r: 14, vx: v ? v.vx : 0, vy: v ? v.vy : 0,
        veh: true,
      });
    }
    const dots = scene.remotes.aiDots();
    for (let i = 0; i < dots.length; i++) {
      const v = vv ? vv.get('d:' + i) : null;
      obs.push({
        x: dots[i].x, y: dots[i].y, r: 14,
        vx: v ? v.vx : 0, vy: v ? v.vy : 0, veh: true,
      });
    }
  }
  // Checkpoint gantry posts: solid against this car only while a race is up
  // (the same visibility gate collideGatePosts uses in js/cars.js). One post
  // stands at each end of a gate line, so steering away from both funnels the
  // car through the gate opening — "inside the checkpoint" — instead of
  // clipping a post. Corner ring nodes sit ON the gate line, well inside the
  // aimGuard, so posts bypass the guard (force) rather than share it with the
  // node — otherwise every corner gate would be skipped exactly when the car
  // aims at it.
  if (scene.gateGantry && scene.gateGantry.visible) {
    for (const gp of GATE_POSTS) {
      obs.push({ x: gp.x, y: gp.y, r: gp.r + 10, vx: 0, vy: 0, veh: false, noGuard: true });
    }
  }
  for (const o of obs) consider(o.x, o.y, o.r, o.vx, o.vy, o.noGuard, o.veh);

  // Lane passing: a slower vehicle in our lane that we're closing on gets a
  // committed move to the clearer side lane. The per-obstacle push alone
  // oscillates around a dead-ahead lead (its dodge direction flips with the
  // steering intent) and never finishes the move, so update() holds a
  // directional bias while the lead stays in the corridor.
  let lead = false, leadD = Infinity;
  for (const o of obs) {
    if (!o.veh) continue;
    const ddx = o.x - px, ddy = o.y - py;
    const ahead = ddx * fx + ddy * fy;
    if (ahead < 8 || ahead > 190) continue;
    const side = ddx * rx + ddy * ry;
    if (Math.abs(side) > 34) continue; // not in our lane
    if (fwdSpeed - (o.vx * fx + o.vy * fy) < 18) continue; // not closing
    if (ahead < leadD) { leadD = ahead; lead = true; }
  }
  if (lead) {
    // pick the clearer flank: measure how CLOSE the nearest crowding
    // obstacle is on each side, not just how many there are. A bare count
    // ties when one gate post stands off each side of the lead (the
    // start-gate pass, reproduced 2026-12-16) and the tie fell to the road
    // edge — the car then oscillated post/edge instead of committing to
    // the open lane. Both-flanks-open keeps the old left-first tie.
    let lClear = Infinity, rClear = Infinity;
    for (const o of obs) {
      const ddx = o.x - px, ddy = o.y - py;
      const ahead = ddx * fx + ddy * fy;
      if (ahead < 0 || ahead > 170) continue;
      const side = ddx * rx + ddy * ry;
      if (Math.abs(side) > 95) continue;
      if (side < -22) lClear = Math.min(lClear, -side);
      else if (side > 22) rClear = Math.min(rClear, side);
    }
    local.ai.passDir = lClear >= rClear ? -1 : 1;
    local.ai.passT = 0.5;
  }

  return { push, brake, brakeHard, wedge };
}

const DustAutopilot = {
  enabled(seat) {
    if (!window.DustHandling) return false;
    const m = DustHandling.mode(seat);
    return m === 'kid' || m === 'assist';
  },

  // §54: queue a SERVICE request for this seat — one per seat, a second tap
  // while one is pending is a no-op. Consumption lives in update(): it waits
  // for GO during stage/countdown (staging bypasses update entirely) and for
  // the tow when the tank is empty.
  requestService(seat) {
    if (servicePending.has(seat)) return false;
    servicePending.set(seat, { t: performance.now() });
    return true;
  },

  // §54: is a SERVICE request waiting for this seat? (touch SERVICE dims
  // while pending or running — js/touch.js syncServiceState)
  servicePending(seat) {
    return servicePending.has(seat);
  },

  // §54 Feedback: the one-line note shown when a SERVICE tap is accepted —
  // the shop trip when the car is damaged and the course carries a shop, the
  // pump trip otherwise. null when the course carries neither stop (the
  // errand can never start; the tap is dropped silently at consumption)
  serviceNoteText(local) {
    const shop = !!AI_GRAPH.serviceNode('repair');
    const pump = !!AI_GRAPH.serviceNode('refuel');
    if (!shop && !pump) return null;
    const car = local && local.roster ? local.roster[local.current] : null;
    return (car && car.damage > AI_DMG_TRIGGER && shop)
      ? 'ON OUR WAY TO THE SHOP' : 'HEADING TO THE PUMP';
  },

  update(scene, local, dt) {
    const p = local.player;
    const car = local.roster[local.current];
    const x = p.container.x;
    const y = p.container.y;
    const speed = p.speed || 0;
    if (!local.ai) local.ai = aiFreshState(local);
    const ai = local.ai;
    // Position discontinuity = a teleport (admin placement, the game's tow,
    // a marshal move): physics cannot move the car this far between frames.
    // Re-plan from the new spot — a ringIdx / route built from the old
    // position would steer the car back to where it was (stale-aim donuts
    // after a teleport, reproduced 2026-12-17: a freshly placed car circled
    // the gantry's west post for 15 s aiming at a node ~1500 px behind it,
    // because the snapshot snap lands a frame or two AFTER the placement).
    // 150 px sits above the largest legitimate per-frame step (the render
    // lerp of a sub-snap move tops out near 104 px, physics near 20 px) and
    // below the >400 px render snap, so every snapped teleport trips it and
    // no ordinary frame does.
    if (Math.abs(x - ai.lastX) > 150 || Math.abs(y - ai.lastY) > 150) {
      ai.ringIdx = AI_GRAPH.aheadIdx(x, y);
      ai.wp = 0;
      ai.wpTime = 0;
      ai.stuck = 0;
      ai.stuckN = 0;
      ai.reverse = 0;
      ai.backout = 0;
      ai.backoutFrom = null;
      ai.passDir = 0;
      ai.passT = 0;
      // §54: the latch / overshoot / bay-wait state is position-bound and
      // resets with the teleport — but ai.svc survives it (the errand queue
      // is the request, not the position; the tow hand-off depends on it)
      aiResetSvcStop(ai);
      if (ai.goal) Object.assign(ai, aiBuildRoute(x, y, ai.goal));
    }
    ai.lastX = x;
    ai.lastY = y;
    // real velocities for the remote proxies before the avoidance scan runs
    aiTrackVehV(ai, scene, dt);
    // assistant driver: the AI steers (and holds interact at service stops)
    // but the player keeps gas, brakes, handbrake and boost
    const assist = !!(window.DustHandling && DustHandling.assist(local.seat));
    // §54: the stop latch (brake-to-standstill + interact hysteresis) only
    // arms in kid mode — in assist mode the player owns the pedals and the
    // sim's speed <= 45 pump gate keeps the fill correct while they brake
    const kid = !!(window.DustHandling && DustHandling.kid(local.seat));

    // services are optional per course: a missing pump / shop reads as
    // Infinity so its errand never triggers instead of crashing the loop
    const dGas = INTERACT.gas ? aiDist(x, y, INTERACT.gas.x, INTERACT.gas.y) : Infinity;
    const dMech = INTERACT.mechanic ? aiDist(x, y, INTERACT.mechanic.x, INTERACT.mechanic.y) : Infinity;

    // distance to this mode's service stop point (null unless mid-errand);
    // used to gate avoidance / stuck recovery on the approach leg
    const stopNode = ai.mode === 'refuel' || ai.mode === 'repair'
      ? aiServiceStop(ai.mode) : null;
    const stopDist = stopNode ? aiDist(x, y, stopNode.x, stopNode.y) : 0;

    // off-road recovery (patrol only): a car knocked off the loop (avoidance
    // bulge, cannon knock, missed corner) used to keep aiming at the ring
    // node — the straight line to a node across sand never touches the road
    // until the car arrives, and nothing pulls it back meanwhile, so it
    // plowed dirt. While off the pavement the patrol aims at the nearest
    // paved point instead; the service modes keep their graph aiming because
    // their legs deliberately cross dirt (the pump / garage driveways).
    const retPt = ai.mode === 'patrol' && terrainAt(x, y) !== 'road'
      ? aiNearestRoad(x, y) : null;

    // tight-spot crawl cap: within 150 px of the parked row (the garage's
    // showroom gap) the turning circle is the limit, not the throttle — a
    // fast car wedges itself U-turning inside a 100 px gap (seen 2026-12-10:
    // a freshly repaired car stuck in the showroom row, burning fuel at 40%)
    let tightCap = 999;
    for (const pc of scene.parked || []) {
      if (aiDist(x, y, pc.x, pc.y) < 150) { tightCap = 55; break; }
    }

    // ---- out of fuel: call the tow, unless we're already at the pump.
    // The old gate skipped refuel/repair mode entirely, which deadlocked a
    // car that ran dry mid-service-approach: no tow (excluded), no avoidance
    // or stuck recovery in service mode either — throttle pinned against
    // whatever was ahead, forever. (Reproduced: parked south of the pump in
    // refuel mode, moved 0px over a simulated minute.) The threshold must be
    // exactly 0 to match the game's tow branch (`fuel <= 0`): a small margin
    // here froze the car in the gap — AI waiting for a tow the game would
    // never grant, coasting with no throttle and therefore no fuel burn.
    if (car.fuel <= 0) {
      if (dGas < 100) {
        // at the pump: refuel in place (even if we were mid-repair errand)
        if (ai.mode !== 'refuel') {
          ai.mode = 'refuel';
          ai.towFrom = null;
        }
      } else if (ai.mode !== 'tow' && INTERACT.gas) {
        // the tow is the game's (main.js teleports the car to the pump), so
        // it only exists on a course that carries a pump — without one the
        // dry car stays put instead of waiting for a tow that never comes
        ai.mode = 'tow';
        ai.towFrom = { x, y };
        ai.towWait = 0;
        ai.towNudgeT = 0;
        ai.towNudgeP = 0;
      }
    }

    // ---- §54 one-touch service: consume a pending SERVICE press ----
    // Resolution order (the goal picker below must not pre-empt it):
    // mid-errand → the tap adds nothing (drop); fuel <= 0 → wait (the tow
    // owns the car); a threshold-driven service trip → drop; patrol → start
    // the errand. Staging seats never reach here at all (main.js runs
    // updateStagingAI instead), so a request made during stage/countdown
    // simply waits for GO.
    if (servicePending.has(local.seat)) {
      if (ai.svc && ai.svc.length) {
        // already mid-errand — the car is on its way; a second tap is a no-op
        servicePending.delete(local.seat);
      } else if (car.fuel > 0 && ai.mode === 'patrol') {
        // mobile: start the errand. Legs are filtered against the stops the
        // course actually carries (a pump-only course runs ['gas'], never a
        // route to a MECH that doesn't exist); if no leg survives the request
        // is dropped silently — there is nothing to drive to.
        const legs = [];
        if (car.damage > AI_DMG_TRIGGER && AI_GRAPH.serviceNode('repair')) legs.push('mech');
        if (AI_GRAPH.serviceNode('refuel')) legs.push('gas');
        servicePending.delete(local.seat);
        if (legs.length) {
          ai.svc = legs;
          aiResetSvcStop(ai);
          const stop = AI_GRAPH.serviceNode(legs[0] === 'mech' ? 'repair' : 'refuel');
          ai.mode = 'transit';
          ai.goal = stop.name;
          Object.assign(ai, aiBuildRoute(x, y, stop.name));
          // no note here — the request-time note already fired in main.js
          // (PLAN.md §54 Feedback: "a one-line note on request")
        }
      } else if (ai.mode === 'refuel' || ai.mode === 'repair'
          || ai.mode === 'transit' || ai.mode === 'tow') {
        // a threshold-driven service trip (or the tow): the tap adds nothing
        servicePending.delete(local.seat);
      }
      // fuel <= 0 in patrol (a course with no pump): the request waits — the
      // car is not mobile and nothing else can take over
    }

    // ---- goal picking (only while mobile; §54: an active errand owns the
    // route — the picker must not reroute mid-queue)
    if ((ai.mode === 'patrol' || ai.mode === 'transit') && !(ai.svc && ai.svc.length)) {
      // service stops come from the road graph; a map without a pump /
      // garage simply never triggers that errand
      const gasStop = AI_GRAPH.serviceNode('refuel');
      const mechStop = AI_GRAPH.serviceNode('repair');
      const wantGas = car.fuel < AI_FUEL_TRIGGER && gasStop;
      const wantMech = car.damage > AI_DMG_TRIGGER && mechStop;
      if (ai.mode === 'patrol') {
        if (wantGas) ai.mode = dGas < 90 ? 'refuel' : 'transit';
        else if (wantMech) ai.mode = dMech < 90 ? 'repair' : 'transit';
        if (ai.mode === 'transit') {
          const goal = wantGas ? gasStop.name : mechStop.name;
          Object.assign(ai, aiBuildRoute(x, y, goal));
        }
      } else if (ai.mode === 'transit') {
        // committed priority, never flip-flop: an empty tank strands the car,
        // so a critical fuel level always wins and, once chosen, the goal is
        // locked; the damage diversion only applies while fuel is still
        // workable. (The old independent switches oscillated — fuel < 0.10
        // rerouted to GAS, then damage > 0.55 rerouted straight back to MECH,
        // and the car U-turned between them forever when both were critical.)
        let want = null;
        if (car.fuel < 0.10 && gasStop) want = gasStop.name;
        else if (car.damage > 0.55 && mechStop) want = mechStop.name;
        if (want && want !== ai.goal) {
          Object.assign(ai, aiBuildRoute(x, y, want));
        }
      }
    }

    let cmd;
    if (ai.backout > 0) {
      // backing out of a tight spot (a post-service U-turn or a wedged
      // stuck): straight, slow, no steer — the way in is the clear side and
      // the obstacle we must not touch is directly ahead. player.speed is a
      // magnitude, so the reverse cap reads the signed forward component.
      ai.backout -= dt;
      ai.passT = 0;
      const fx0 = Math.sin(p.heading), fy0 = -Math.cos(p.heading);
      const fwd = p.vx * fx0 + p.vy * fy0;
      cmd = {
        throttle: fwd > -70 ? -1 : 0,
        steer: 0, handbrake: false, interact: false,
      };
      if (ai.backout <= 0 || (ai.backoutFrom &&
          aiDist(x, y, ai.backoutFrom.x, ai.backoutFrom.y) > 170)) {
        ai.backout = 0;
        ai.backoutFrom = null;
      }
    } else switch (ai.mode) {
      case 'tow': {
        // coast to a stop and hold interact; the game's tow teleports us to
        // the pump, which we detect as a big position jump
        if (ai.towFrom && aiDist(x, y, ai.towFrom.x, ai.towFrom.y) > 300) {
          ai.mode = 'refuel';
          ai.towFrom = null;
          cmd = { throttle: 0, steer: 0, handbrake: false, interact: false };
          break;
        }
        ai.towWait += dt;
        if (ai.towWait > 6) { // tow didn't fire (car got pushed) — re-arm
          ai.towWait = 0;
          ai.towFrom = { x, y };
        }
        // Fuel-residue breaker: the online fuel mirror is rounded to 2 dp
        // (the server's public() row, applied in remote.js), so the client
        // can read fuel 0 while the server still holds a sub-cent residue
        // (0.001) — and a stopped car burns nothing (the sim only burns on
        // throttle != 0 or speed > 25), so the server's tow (fuel <= 0)
        // never fires. Observed 2026-12-19: parked against the west wall,
        // interact held, server towTimer frozen at 0 with fuel 0.001. While
        // stopped, pulse the throttle in reverse: the burn scales with
        // |throttle|, so the residue is gone within a couple of pulses, and
        // once the server flips to noFuel the car is physically pinned (no
        // thrust, fwd zeroed below 5 px/s) so it can't creep off. The pulse
        // is inert when fuel really is 0 (no burn, no thrust — the tow
        // fires as usual), and interact stays held except while the car is
        // actually moving, so the server's 2 s tow hold resumes the moment
        // it settles.
        ai.towNudgeT -= dt;
        ai.towNudgeP -= dt;
        if (speed < 8 && ai.towNudgeP <= 0) {
          ai.towNudgeT = 0.3; // pulse: short reverse burn, not a brake
          ai.towNudgeP = 1.5; // period between pulses
        }
        // the brake must not cross into reverse thrust near standstill —
        // see aiSvcBrake (the tow would never fire and the car would
        // accelerate backwards off the pump)
        const fwd = p.vx * Math.sin(p.heading) - p.vy * Math.cos(p.heading);
        cmd = {
          throttle: ai.towNudgeT > 0 ? -1
            : (speed > 6 && fwd > AI_SVC_NOREV_V ? -0.4 : 0),
          steer: 0,
          handbrake: speed > 80, // stop dead before overshooting into something
          interact: speed < 8,
        };
        break;
      }

      case 'refuel':
      case 'repair': {
        const stop = aiServiceStop(ai.mode);
        if (!stop) {
          // no service for this errand on this course — fall back to patrol
          ai.mode = 'patrol';
          ai.route = null;
          ai.goal = null;
          cmd = { throttle: 0, steer: 0, handbrake: false, interact: false };
          break;
        }
        const done = ai.mode === 'refuel' ? car.fuel >= 0.999 : car.damage <= 0.004;
        if (done) {
          // §54 errand queue: pop the completed leg only when it matches the
          // queue head — the tow's in-place refuel must not pop 'gas' out of
          // a surviving ['mech','gas'] (head 'mech' ≠ leg 'gas', so the queue
          // continues to MECH after the fill). A queued next leg routes the
          // car there; an empty queue ends the errand and rejoins the loop.
          const leg = ai.mode === 'refuel' ? 'gas' : 'mech';
          let nextLeg = null;
          if (ai.svc && ai.svc.length && ai.svc[0] === leg) {
            ai.svc.shift();
            if (ai.svc.length) nextLeg = ai.svc[0];
          }
          if (!ai.svc || !ai.svc.length) ai.svc = null;
          aiResetSvcStop(ai);
          const nextStop = nextLeg
            ? AI_GRAPH.serviceNode(nextLeg === 'mech' ? 'repair' : 'refuel') : null;
          if (nextStop) {
            // the errand continues: route to the next queued leg
            ai.mode = 'transit';
            ai.goal = nextStop.name;
            Object.assign(ai, aiBuildRoute(x, y, nextStop.name));
          } else {
            // errand over (or no queue): rejoin at the loop node nearest the
            // bay — with the loop graph that is the driveway mouth itself,
            // already in the traffic direction (an old 4-corner ring made the
            // nearest corner face against traffic)
            ai.mode = 'patrol';
            ai.ringIdx = AI_GRAPH.nearestIdx(x, y);
            ai.route = null;
          }
          // The garage exception: the stop sits inside the showroom gap
          // between parked cars, so facing INTO it means the next target is
          // behind — and a U-turn inside a 100 px gap wedges the car against
          // the parked row (confirmed 2026-12-10: freshly repaired, stuck in
          // the gap, fuel draining at 40%). Back straight out past the row
          // first; out in the open let the drive steer the turn.
          const node0 = nextStop
            ? (ai.route && ai.route.length ? ai.route[0] : null)
            : AI_GRAPH.nodes[ai.ringIdx % AI_GRAPH.nodes.length];
          if (node0) {
            const wantA = Math.atan2(node0.x - x, -(node0.y - y));
            if (tightCap < 999 && Math.abs(aiWrap(wantA - p.heading)) > 1.9) {
              ai.backout = 2.8;
              ai.backoutFrom = { x, y };
            }
          }
          cmd = { throttle: 0, steer: 0, handbrake: false, interact: false };
          break;
        }
        const d = aiDist(x, y, stop.x, stop.y);
        // signed forward speed — the reverse-thrust guard below reads it
        const fwd = p.vx * Math.sin(p.heading) - p.vy * Math.cos(p.heading);

        // §54 explicit occupancy check: another car within AI_SVC_BAY_R of
        // the stop → wait at the standoff post and retry. The blocked
        // detector below can never catch this case (the collision model has
        // no momentum — see aiBayOtherCar), so occupancy is checked
        // directly. Phase 2 is excluded: the bay is in use by this car, it
        // is holding interact at the stop.
        if (!ai.svcStand && ai.svcPhase !== 2
            && aiBayOtherCar(scene, local, stop)) {
          aiFormSvcStand(ai, stop, x, y, p.heading);
        }

        // §54 occupied-bay wait: the 64 px pump radius fits one car — a
        // stalled occupant means this car wedges on it, the stuck-recovery
        // backs out, and the re-approach wedges again (the 2026-12-10
        // showroom wedge loop). Blocked detection: no >1 px of progress
        // toward the stop for AI_SVC_BLOCK_T seconds → wait at
        // AI_SVC_STANDOFF back along the approach axis and retry; still
        // blocked after AI_SVC_GIVEUP_T → give up (patrol + busy note). The
        // fuel/damage threshold re-triggers the errand later. Progress is
        // tracked in phases 0 AND 1 — an occupant can hold the car in the
        // brake/re-approach loop just outside the 34 px latch forever.
        // Phase 2 (holding interact at the stop) is excluded: the slow
        // service rate must not trip the watchdog mid-fill.
        if (!ai.svcStand && ai.svcPhase !== 2 && ai.backout <= 0) {
          if (d < ai.svcBestD - 1) {
            ai.svcBestD = d;
            ai.svcNoProg = 0;
          } else {
            ai.svcNoProg += dt;
          }
          if (ai.svcNoProg > AI_SVC_BLOCK_T) {
            aiFormSvcStand(ai, stop, x, y, p.heading);
          }
        }
        if (ai.svcStand) {
          ai.svcBlockT += dt;
          const ds = aiDist(x, y, ai.svcStand.x, ai.svcStand.y);
          if (ai.svcBlockT > AI_SVC_GIVEUP_T) {
            // give up: drop the whole errand (queue included) and patrol; the
            // fuel/damage threshold re-triggers a fresh trip later
            const busy = ai.mode === 'refuel' ? 'PUMP IS BUSY' : 'GARAGE IS BUSY';
            ai.svc = null;
            aiResetSvcStop(ai);
            ai.mode = 'patrol';
            ai.ringIdx = AI_GRAPH.nearestIdx(x, y);
            ai.route = null;
            if (scene.showPopup) scene.showPopup(busy, local.seat);
            cmd = { throttle: 0, steer: 0, handbrake: false, interact: false };
            break;
          }
          if (ds <= 20) {
            // inside the capture band: brake to a stop, then capture and hold
            // (handbrake). The approach creeps at ~22 px/s — aiDrive's cruise
            // would carry the car straight THROUGH the 20 px band (it only
            // holds above target*1.25, never below), and the 2026-12-18 orbit
            // was exactly that: the car circled the post forever. aiSvcBrake
            // stops it inside the band (brake above 15 px/s forward, coast +
            // handbrake below, never reverse thrust); the sim's engine-brake
            // pull finishes the stop and speed < 5 captures the hold.
            if (speed < 5) {
              ai.svcHeld = true;
              cmd = { throttle: 0, steer: 0, handbrake: true, interact: false };
              ai.svcRetryT -= dt;
              if (ai.svcRetryT <= 0) {
                ai.svcStand = null;
                ai.svcHeld = false;
                ai.svcNoProg = 0;
                ai.svcBestD = d;
              }
            } else {
              cmd = aiSvcBrake(fwd, speed);
            }
          } else {
            // drive back to the post — graduated cap, brake to a crawl before
            // the band; a car pushed out of the hold re-approaches the same way
            cmd = aiDrive(local, ai.svcStand.x, ai.svcStand.y, ds,
              ds > 60 ? 60 : 24, tightCap);
            ai.svcHeld = false;
          }
          break;
        }

        if (kid) {
          // §54 flaky-fill fix: the stop sequence LATCHES once the car is
          // within AI_SVC_LATCH — brake/handbrake to a full stop, then hold
          // interact with hysteresis. The old coast-and-creep gate (brake
          // above 5 px/s, interact below 8) let a car creeping through the
          // 5-8 band brake WITHOUT holding interact and drift through the
          // bay; the latch commits to the stop either way.
          if (ai.svcPhase > 0 && d > AI_SVC_OVERSHOOT) {
            // overshoot past the bay (a slope or a push carried it through)
            if (ai.svcOvershoot < 1) {
              // first overshoot: back out once and re-approach
              ai.svcOvershoot = 1;
              ai.backout = 1.6;
              ai.backoutFrom = { x, y };
              ai.svcPhase = 0;
              cmd = { throttle: 0, steer: 0, handbrake: false, interact: false };
              break;
            }
            // second overshoot on the same leg: the bay is effectively
            // blocked — jump straight to the occupied-bay wait
            aiFormSvcStand(ai, stop, x, y, p.heading);
            ai.svcPhase = 0;
            cmd = { throttle: 0, steer: 0, handbrake: false, interact: false };
            break;
          }
          if (ai.svcPhase === 2) {
            // phase 2 — holding interact at the stop: stay until the done
            // branch ends the latch, or the car moves again (re-brake)
            if (speed > AI_SVC_REBRAKE_V) ai.svcPhase = 1;
            cmd = speed > AI_SVC_REBRAKE_V
              ? aiSvcBrake(fwd, speed)
              : { throttle: 0, steer: 0, handbrake: false, interact: true };
          } else if (ai.svcPhase === 1) {
            // phase 1 — latched: brake/handbrake to a standstill, then hold
            // interact (phase 2)
            if (d < AI_SVC_LATCH) {
              if (speed < AI_SVC_STOP_V) {
                ai.svcPhase = 2;
                cmd = { throttle: 0, steer: 0, handbrake: false, interact: true };
              } else {
                // brake without ever crossing into reverse thrust — see
                // aiSvcBrake (a brake through 15 px/s flips the sim into
                // reverse and the car accelerates away from the bay)
                cmd = aiSvcBrake(fwd, speed);
              }
            } else {
              // pushed back out of latch range while braking: re-approach
              cmd = aiDrive(local, stop.x, stop.y, d, 24, tightCap);
            }
          } else {
            // phase 0 — approach: graduated caps, latch inside 34 px
            const cap = d > 200 ? 110 : d > 110 ? 60 : 24;
            cmd = aiDrive(local, stop.x, stop.y, d, cap, tightCap);
            if (d < AI_SVC_LATCH) ai.svcPhase = 1;
          }
        } else {
          // assist mode (and any non-latched stop): the classic graduated
          // approach — the latch only arms in kid mode (§54 decision)
          if (d < 34) {
            // final approach: coast to a complete stop, then hold interact.
            // (creeping at a fixed speed cap oscillates around the stop point
            // and never drops below the interact speed threshold)
            cmd = speed > 5
              ? aiSvcBrake(fwd, speed) // never brake into reverse thrust
              : { throttle: 0, steer: 0, handbrake: false, interact: true };
          } else {
            // graduated cap: cruise in, then slow — never overshoot into a wall
            const cap = d > 200 ? 110 : d > 110 ? 60 : 24;
            cmd = aiDrive(local, stop.x, stop.y, d, cap, tightCap);
            if (d < 60 && speed < 8) cmd.interact = true;
          }
        }
        break;
      }

      case 'patrol': {
        const loop = AI_GRAPH.nodes;
        const node = loop[ai.ringIdx % loop.length];
        if (retPt) {
          // off-road recovery: head for the nearest asphalt; ringIdx holds
          // until the wheels touch a band again — the node ahead is still
          // the goal, recovery just shortens the way back to it
          cmd = aiDrive(local, retPt.x, retPt.y,
            aiDist(x, y, retPt.x, retPt.y), 999, tightCap);
          break;
        }
        const d = aiDist(x, y, node.x, node.y);
        if (d < AI_ARRIVE) {
          ai.ringIdx = (ai.ringIdx + 1) % loop.length;
        }
        cmd = aiDrive(local, node.x, node.y, d, 999, tightCap);
        break;
      }

      case 'transit':
      default: {
        if (!ai.route || ai.wp >= ai.route.length) {
          // route finished (or lost): enter service, or fall back to patrol.
          // The service mode is the goal node's own 'goal' field from the
          // road graph — no per-map goal-name table to keep in sync.
          const goalNode = AI_GRAPH.byName[ai.goal];
          const service = goalNode && goalNode.kind === 'service' ? goalNode.goal : null;
          if (service) {
            ai.mode = service;
          } else {
            ai.mode = 'patrol';
            ai.ringIdx = AI_GRAPH.aheadIdx(x, y);
            ai.route = null;
          }
          cmd = { throttle: 0, steer: 0, handbrake: false, interact: false };
          break;
        }
        const wp = ai.route[ai.wp];
        const d = aiDist(x, y, wp.x, wp.y);
        if (d < AI_ARRIVE) {
          ai.wp++;
          ai.wpTime = 0;
          break; // re-aim at the next waypoint next frame
        }
        // safety net: if a waypoint hasn't been reached in 25 s (missed
        // corner, boxed in by traffic), skip it rather than orbiting forever.
        // Generous because legitimate legs are long (BR->BC is 1650 px,
        // ~10-17 s for a slow car): an early skip aims at the NEXT waypoint
        // from mid-leg, cutting the corner diagonally across the sand.
        ai.wpTime += dt;
        if (ai.wpTime > 25) {
          ai.wp++;
          ai.wpTime = 0;
          break;
        }
        // lookahead: once close to this waypoint, blend the aim point toward
        // the next one so turns are started early. Sharp-corner waypoints
        // (slow) aim straight at the apex instead — blending there pulls the
        // car wide of the corner and it can orbit the waypoint forever.
        // Blend only on gentle transitions (same rule as the traffic brain):
        // pulling the aim toward the next leg before a 90° corner starts the
        // turn early and the turning circle carries the car off the road.
        let tx = wp.x, ty = wp.y;
        const next = !wp.slow ? ai.route[ai.wp + 1] : null;
        if (next && d < 170) {
          const inA = Math.atan2(wp.x - x, -(wp.y - y));
          const outA = Math.atan2(next.x - wp.x, -(next.y - wp.y));
          if (Math.abs(aiWrap(outA - inA)) <= 0.85) {
            const t = Phaser.Math.Clamp(1 - d / 170, 0, 1) * 0.5;
            tx += (next.x - wp.x) * t;
            ty += (next.y - wp.y) * t;
          }
        }
        // §54: the final leg into a service goal gets a graduated cap — the
        // flat 999 cap carried the car through the bay approach at racing
        // speed (the 2026-12-18 orbit: 159 px/s at the pump, the phase-1
        // brake crossing into reverse thrust, endless retreat-and-orbit).
        // The service-stop brake only takes over inside the 34 px latch, so
        // the approach has to bleed speed well before that: brake from the
        // 110 cap at 200 px out, 60 at 110, a 24 crawl into the latch.
        // (route() marks the final waypoint — always the service stop — slow;
        // the old slow-cap-85 within 150 px was too late to matter.)
        const svcFinal = ai.wp === ai.route.length - 1
          && AI_GRAPH.byName[ai.goal]
          && AI_GRAPH.byName[ai.goal].kind === 'service';
        const cap = svcFinal
          ? (d > 200 ? 110 : d > 110 ? 60 : 24)
          : (wp.slow && d < 150 ? 85 : 999);
        cmd = aiDrive(local, tx, ty, d, cap, tightCap);
        break;
      }
    }

    // ---- obstacle avoidance (both AI modes): steer around buildings,
    // parked cars and traffic. The final service creep (last 60px) and the
    // tow stop are deliberate close quarters maneuvers, so avoidance stays
    // off there — but the approach leg to a service stop gets it, with a
    // tight aim guard, or the AI pins itself against the showroom row beside
    // the garage instead of steering around.
    let avoided = false;
    let wedge = false;
    const backing = ai.backout > 0;
    const mobile = ai.mode === 'patrol'
      || (ai.mode === 'transit' && ai.route && ai.wp < ai.route.length);
    // backing out is a deliberate straight maneuver — avoidance push and
    // braking would fight the reverse
    if (cmd && !backing && !ai.svcStand
        && (mobile || (stopNode && stopDist >= 60))) {
      const aim = mobile
        ? (retPt || (ai.mode === 'patrol'
            ? AI_GRAPH.nodes[ai.ringIdx % AI_GRAPH.nodes.length]
            : ai.route[ai.wp]))
        : stopNode;
      const av = aiAvoid(scene, local, cmd, aim, mobile ? 150 : 70);
      if (av.push !== 0) cmd.steer = Phaser.Math.Clamp(cmd.steer + av.push, -1, 1);
      // braking is the player's job in assistant driver mode — there the AI
      // can only steer around trouble
      if (!assist && (av.brake || av.brakeHard)) {
        // §54: never brake a crawling car into reverse thrust (tools/sim.py
        // brake/reverse branch) — the service flow drives its approach at
        // 24-60 px/s on purpose, and a brake below the threshold would shove
        // the car backwards off the approach instead of holding it there.
        // The wedge flag still arms the stuck recovery, so a pinned crawler
        // backs out rather than grinding. Patrol traffic keeps its brake.
        const fwdAvoid = p.vx * Math.sin(p.heading) - p.vy * Math.cos(p.heading);
        const svcFlow = stopNode !== null || ai.mode === 'transit';
        if (!svcFlow || fwdAvoid > AI_SVC_NOREV_V) {
          cmd.throttle = Math.min(cmd.throttle, av.brakeHard ? -0.8 : -0.3);
        }
        avoided = true;
        wedge = av.wedge;
      }
    }

    // Committed lane pass (armed by aiAvoid when a slower lead is closing
    // in our lane): hold the chosen side until the corridor clears or the
    // timer runs out — the per-frame push alone oscillates around a
    // dead-ahead lead and never completes the move
    if (cmd && ai.passT > 0 && ai.backout <= 0) {
      ai.passT -= dt;
      cmd.steer = Phaser.Math.Clamp(cmd.steer + ai.passDir * 0.5, -1, 1);
    }

    // ---- stuck recovery (kid mode only — in assist mode the player is
    // responsible for their own driving). Covers patrol, transit and the
    // approach leg of a service errand; the last 60px before the stop point
    // is a deliberate creep (or an interact hold), so no recovery there.
    // (§54: the occupied-bay standoff is excluded — the car holds at its post
    // by design, and the stuck counter reading a parked car as stuck would
    // fire reverses that override the wait and re-create the wedge loop)
    if (!assist && !backing && !ai.svcStand && cmd
        && (ai.mode === 'patrol' || ai.mode === 'transit'
            || (stopNode && stopDist >= 60))) {
      // braking for an obstacle isn't being stuck — unless it's a wedge: a
      // close vehicle whose brake we cannot outrun (see aiAvoid's wedge).
      // There the recovery must stay armed or the car pins itself behind the
      // lead forever (the 40 px stopDist floor brakes even at standstill).
      if (avoided && !wedge) ai.stuck = 0;
      if (ai.reverse > 0) {
        ai.reverse -= dt;
        const p2 = local.player;
        // back out toward whatever we're aiming at: the service stop point
        // while mid-errand, else the current route waypoint / ring node
        const tgt = stopNode
          || (ai.route ? ai.route[Math.min(ai.wp, ai.route.length - 1)]
            : AI_GRAPH.nodes[ai.ringIdx % AI_GRAPH.nodes.length]);
        const desired = Math.atan2(tgt.x - p2.container.x, -(tgt.y - p2.container.y));
        const err = aiWrap(desired - p2.heading);
        cmd = { throttle: -1, steer: -Math.sign(err) * 0.8, handbrake: false, interact: false };
        if (ai.reverse <= 0) {
          // back out done: re-plan from wherever we ended up (service modes
          // just re-aim — the refuel/repair case targets the stop point every
          // frame anyway, so a fresh route would be dead weight)
          if (!stopNode && ai.goal) Object.assign(ai, aiBuildRoute(x, y, ai.goal));
          ai.stuck = 0;
        }
      } else {
        if (speed < 20) ai.stuck += dt;
        else { ai.stuck = 0; ai.stuckN = 0; }
        if (ai.stuck > 0.8) {
          ai.stuck = 0;
          // Escalating reverses: a quick nudge first; repeated failures
          // (wedged on something) get longer pulls so the car actually
          // clears what it is leaning on instead of vibrating in place
          ai.stuckN = Math.min(ai.stuckN + 1, 4);
          ai.reverse = 0.55 + ai.stuckN * 0.25;
        }
      }
    }

    // assistant driver: normally the AI supplies steering only — gas, brakes
    // and the handbrake stay with the player. During the automatic service
    // errand (refuel / repair / tow) the AI briefly takes the pedals as well,
    // so the stop-and-service happens without the player having to nail the
    // brake at the pump; local.aiFull tells updatePlayer when the AI's
    // commands replace the keyboard's. Boost stays out of the AI's hands in
    // both modes (kid mode suppresses it in updatePlayer; assist hands it
    // back the moment the errand ends).
    const serviceRun = assist && (ai.backout > 0 || ai.mode === 'refuel'
      || ai.mode === 'repair' || ai.mode === 'tow');
    local.aiFull = !assist || serviceRun;
    if (assist && cmd && !serviceRun) {
      cmd = {
        throttle: 0,
        steer: cmd.steer || 0,
        handbrake: false,
        interact: !!cmd.interact,
      };
    }

    local.aiCmd = cmd || { throttle: 0, steer: 0, handbrake: false, interact: false };
  },
};

// top-level const isn't a window property in classic scripts — expose it so
// the window.DustAutopilot guard in main.js works
window.DustAutopilot = DustAutopilot;