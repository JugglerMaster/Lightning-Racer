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
// the course's road graph (assets/course.ldtk roadgraph layer — directed BFS
// along the traffic flow, so it never drives against oncoming traffic) and
// services the car automatically — stopping, holding interact, and leaving
// once the job is done. Out of fuel anywhere except at the pump it calls the
// tow truck (the game's own free tow) and refuels when it lands — including
// from mid-service-errand, which the old refuel/repair exclusion used to
// deadlock. In kid mode, stuck detection backs the car out and re-plans if it
// wanders off the route or pins itself on the approach to a service stop; in
// assist mode the player is responsible for their own driving, so that
// recovery stays off.
//
// Steering gain is divided by the seat's steering-sensitivity setting so the
// tuning slider changes human feel without making the AI a bad driver.

// The road graph is authored in assets/course.ldtk's roadgraph layer and
// compiled by js/roadgraph.js into the global AI_GRAPH (default: the built-in
// graph in js/world.js). The patrol loop, routing, ahead-index and the
// post-service exit all come from it — no node names or edge lists are
// hardcoded here, so a future map with a different topology needs no changes.
// Service stop points: the graph's service node for the goal, falling back
// to the interact point when a map has no such node.
function aiServiceStop(mode) {
  const node = AI_GRAPH.serviceNode(mode);
  if (node) return { x: node.x, y: node.y };
  return mode === 'refuel' ? INTERACT.gas : INTERACT.mechanic;
}

const AI_FUEL_TRIGGER = 0.22;   // head to the pump below this fuel
const AI_DMG_TRIGGER = 0.30;    // head to the garage above this damage
const AI_ARRIVE = 80;           // waypoint arrival radius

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

function aiFreshState(local) {
  const p = local.player;
  return {
    mode: 'patrol',
    ringIdx: AI_GRAPH.aheadIdx(p.container.x, p.container.y),
    route: null,
    wp: 0,
    wpTime: 0,
    goal: null,
    stuck: 0,
    reverse: 0,
    towFrom: null,
    towWait: 0,
  };
}

// Pursuit controller: steer toward a point, with a little lookahead blending
// into the next waypoint so junctions are taken smoothly. Returns a command.
function aiDrive(local, tx, ty, dist, speedCap) {
  const p = local.player;
  const sens = window.DustHandling ? DustHandling.steer(local.seat) : 1;
  const gain = 2.6 / Math.max(0.3, sens);
  const desired = Math.atan2(tx - p.container.x, -(ty - p.container.y));
  const err = aiWrap(desired - p.heading);
  const steer = Phaser.Math.Clamp(err * gain, -1, 1);

  const car = local.roster[local.current];
  const maxSp = car.maxSpeed * (1 - car.damage * 0.3);
  const corner = Phaser.Math.Clamp(1 - Math.abs(err) * 1.15, 0.25, 0.85);
  const target = Math.min(speedCap, maxSp * corner);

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

  const consider = (ox, oy, rad, ovx, ovy) => {
    const ddx = ox - px, ddy = oy - py;
    const ahead = ddx * fx + ddy * fy;
    if (ahead < -rad || ahead > range) return; // behind us or out of range
    if (aim && aiDist(ox, oy, aim.x, aim.y) < aimGuard) return; // near the target: deliberate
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
  };

  for (const b of BUILDINGS) {
    // closest point on the AABB — corners included
    const nx = Phaser.Math.Clamp(px, b.x - b.w / 2, b.x + b.w / 2);
    const ny = Phaser.Math.Clamp(py, b.y - b.h / 2, b.y + b.h / 2);
    consider(nx, ny, 4, 0, 0);
  }
  for (const pc of scene.parked || []) consider(pc.x, pc.y, pc.radius || 16, 0, 0);
  const traffic = scene.traffic && !scene.state.multiplayer ? scene.traffic : [];
  for (const t of traffic) consider(t.container.x, t.container.y, 14, t.vx, t.vy);

  return { push, brake, brakeHard };
}

const DustAutopilot = {
  enabled(seat) {
    if (!window.DustHandling) return false;
    const m = DustHandling.mode(seat);
    return m === 'kid' || m === 'assist';
  },

  update(scene, local, dt) {
    const p = local.player;
    const car = local.roster[local.current];
    const x = p.container.x;
    const y = p.container.y;
    const speed = p.speed || 0;
    if (!local.ai) local.ai = aiFreshState(local);
    const ai = local.ai;
    // assistant driver: the AI steers (and holds interact at service stops)
    // but the player keeps gas, brakes, handbrake and boost
    const assist = !!(window.DustHandling && DustHandling.assist(local.seat));

    const dGas = aiDist(x, y, INTERACT.gas.x, INTERACT.gas.y);
    const dMech = aiDist(x, y, INTERACT.mechanic.x, INTERACT.mechanic.y);

    // distance to this mode's service stop point (null unless mid-errand);
    // used to gate avoidance / stuck recovery on the approach leg
    const stopNode = ai.mode === 'refuel' || ai.mode === 'repair'
      ? aiServiceStop(ai.mode) : null;
    const stopDist = stopNode ? aiDist(x, y, stopNode.x, stopNode.y) : 0;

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
      } else if (ai.mode !== 'tow') {
        ai.mode = 'tow';
        ai.towFrom = { x, y };
        ai.towWait = 0;
      }
    }

    // ---- goal picking (only while mobile)
    if (ai.mode === 'patrol' || ai.mode === 'transit') {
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
    switch (ai.mode) {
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
        cmd = {
          throttle: speed > 6 ? -0.4 : 0,
          steer: 0,
          handbrake: speed > 80, // stop dead before overshooting into something
          interact: speed < 8,
        };
        break;
      }

      case 'refuel':
      case 'repair': {
        const stop = aiServiceStop(ai.mode);
        const done = ai.mode === 'refuel' ? car.fuel >= 0.999 : car.damage <= 0.004;
        if (done) {
          ai.mode = 'patrol';
          // rejoin at the loop node nearest the bay — with the loop graph
          // that is the driveway mouth itself, already in the traffic
          // direction (an old 4-corner ring made the nearest corner face
          // against traffic)
          ai.ringIdx = AI_GRAPH.nearestIdx(x, y);
          ai.route = null;
          cmd = { throttle: 0, steer: 0, handbrake: false, interact: false };
          break;
        }
        const d = aiDist(x, y, stop.x, stop.y);
        if (d < 34) {
          // final approach: coast to a complete stop, then hold interact.
          // (creeping at a fixed speed cap oscillates around the stop point
          // and never drops below the interact speed threshold)
          cmd = speed > 5
            ? { throttle: -0.4, steer: 0, handbrake: false, interact: false }
            : { throttle: 0, steer: 0, handbrake: false, interact: true };
        } else {
          // graduated cap: cruise in, then slow — never overshoot into a wall
          const cap = d > 200 ? 110 : d > 110 ? 60 : 24;
          cmd = aiDrive(local, stop.x, stop.y, d, cap);
          if (d < 60 && speed < 8) cmd.interact = true;
        }
        break;
      }

      case 'patrol': {
        const loop = AI_GRAPH.nodes;
        const node = loop[ai.ringIdx % loop.length];
        const d = aiDist(x, y, node.x, node.y);
        if (d < AI_ARRIVE) {
          ai.ringIdx = (ai.ringIdx + 1) % loop.length;
        }
        cmd = aiDrive(local, node.x, node.y, d, 999);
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
        const cap = wp.slow && d < 150 ? 85 : 999;
        cmd = aiDrive(local, tx, ty, d, cap);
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
    const mobile = ai.mode === 'patrol'
      || (ai.mode === 'transit' && ai.route && ai.wp < ai.route.length);
    if (cmd && (mobile || (stopNode && stopDist >= 60))) {
      const aim = mobile
        ? (ai.mode === 'patrol'
            ? AI_GRAPH.nodes[ai.ringIdx % AI_GRAPH.nodes.length]
            : ai.route[ai.wp])
        : stopNode;
      const av = aiAvoid(scene, local, cmd, aim, mobile ? 150 : 70);
      if (av.push !== 0) cmd.steer = Phaser.Math.Clamp(cmd.steer + av.push, -1, 1);
      // braking is the player's job in assistant driver mode — there the AI
      // can only steer around trouble
      if (!assist && (av.brake || av.brakeHard)) {
        cmd.throttle = Math.min(cmd.throttle, av.brakeHard ? -0.8 : -0.3);
        avoided = true;
      }
    }

    // ---- stuck recovery (kid mode only — in assist mode the player is
    // responsible for their own driving). Covers patrol, transit and the
    // approach leg of a service errand; the last 60px before the stop point
    // is a deliberate creep (or an interact hold), so no recovery there.
    if (!assist && cmd && (ai.mode === 'patrol' || ai.mode === 'transit'
        || (stopNode && stopDist >= 60))) {
      if (avoided) ai.stuck = 0; // braking for an obstacle isn't being stuck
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
        else ai.stuck = 0;
        if (ai.stuck > 0.8) {
          ai.stuck = 0;
          ai.reverse = 0.6;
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
    const serviceRun = assist && (ai.mode === 'refuel' || ai.mode === 'repair' || ai.mode === 'tow');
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