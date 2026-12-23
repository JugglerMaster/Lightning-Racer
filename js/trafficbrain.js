// js/trafficbrain.js
// The traffic-car errand brain (§6.8): offline AI traffic gets the same
// self-service routine as the per-seat autopilot (js/autopilot.js) — patrol
// the dirt loop until fuel or damage runs low, route itself to the gas pump
// or the mechanic shop over the course's road graph (the course file's
// roadgraph layer — directed BFS along the traffic flow, so it never drives
// against oncoming traffic), stop, refuel / repair, and get back on the loop.
// Out of fuel anywhere except the pump it calls its own tow (the game's free
// tow rule: coast to a stop, hold for 2 s, land at the pump).
//
// The brain never touches the car's physics directly. Each frame it sets:
//   ai.aimX / ai.aimY  — the point updateTraffic steers toward
//   ai.cap             — a 0..1 multiplier on the car's cruise speed
//   ai.brain.servicing — true while stopped and being serviced
// and updateTraffic keeps owning avoidance, the heading clamp, speed easing
// and collision damage.
//
// Every state field is initialized in trafficBrainFresh() (called when a car
// is created and defensively again on first update), so no code path can
// ever touch an undefined array or waypoint.

const TRAF_FUEL_TRIGGER = 0.22;   // head to the pump below this fuel
const TRAF_DMG_TRIGGER = 0.30;    // head to the garage above this damage
const TRAF_ARRIVE = 60;           // patrol waypoint arrival radius
const TRAF_STOP_ARRIVE = 34;      // service stop-point arrival radius
const TRAF_SERVICE_RATE = 0.55;   // fuel / damage per second (matches the game)
const TRAF_TOW_HOLD = 2;          // seconds stopped, out of fuel, before the tow
// Phase C merge yield (mirror of server.py AI_MERGE_*): an exiting service
// car creeps at the mouth while loop traffic is alongside it, so the merge
// waits for a gap — but only for TRAF_MERGE_MAX seconds: an endless hold at
// the mouth would block the bay / pump queue behind it (both stops take one
// car at a time), and the loop traffic's own avoidance + second lane clear
// the creepers anyway.
const TRAF_MERGE_R = 130;         // loop traffic within this of the mouth = yield
const TRAF_MERGE_ZONE = 170;      // px from the mouth: the car is still merging
const TRAF_MERGE_MAX = 4;         // s: bounded yield — the merge always happens
const TRAF_MERGE_CRAWL = 0.12;    // speed cap while yielding
// §61 route pursuit (mirror of server.py AI_ROUTE_LOOK_*): the patrol steer
// point is the route point L(v) px ahead of the car's projection onto the
// derived centerline route (AI_ROUTE — RoadGraph.deriveRoute, js/world.js).
// The lookahead grows with speed so corners arc instead of cutting chords,
// and shrinks at low speed for tight control. The old corner brake gate
// (TRAF_CORNER_*, gated on cruise > 330 px/s — dead for the whole roster,
// 0/228 measured dirt exits brake-eligible) is replaced by the route's
// per-sample curvature cap, which lives next to deriveRoute in js/roadgraph.js
// (TRAF_CURV_*).
const TRAF_ROUTE_LOOK_L0 = 40;  // px: lookahead at a standstill
const TRAF_ROUTE_LOOK_K = 0.35; // s: lookahead growth per px/s of speed

function trafficBrainFresh() {
  return {
    mode: 'patrol',   // patrol | transit | refuel | repair | tow
    route: null,      // transit waypoint list ({name, x, y, slow})
    wp: 0,            // index into route
    wpTime: 0,        // seconds on the current waypoint (skip safety net)
    goal: null,       // service node name while transiting (e.g. 'GAS')
    postService: null, // service node name during the exit drive after service
    towTimer: 0,      // seconds coasted to a stop while out of fuel
    servicing: false, // stopped and being refueled / repaired right now
    mergeWait: 0,     // s yielded at the merge mouth (bounded, Phase C)
  };
}

// fuel burn per second, mirroring the drivable roster (ai_comet -> car_comet;
// traffic-scheme variants resolve onto their model's canonical key first)
function trafficFuelDrain(key) {
  const k = AI_SCHEME_VARIANT_TO_BASE[key] || String(key);
  const entry = ROSTER.find((r) => r.key === 'car_' + k.slice(3));
  return entry ? entry.fuelDrain : 0.006;
}

function trafficNearestWp(x, y) {
  let best = 0, bestD = Infinity;
  for (let i = 0; i < AI_WAYPOINTS.length; i++) {
    const wp = AI_WAYPOINTS[i];
    const d = (wp.x - x) * (wp.x - x) + (wp.y - y) * (wp.y - y);
    if (d < bestD) { bestD = d; best = i; }
  }
  return best;
}

// The per-frame brain. Reads the car, writes ai.aimX / ai.aimY / ai.cap and
// the servicing flag; fuel burn and the actual service happen here.
function trafficBrainUpdate(ai, scene, traffic, dt) {
  const b = ai.brain || (ai.brain = trafficBrainFresh());
  if (ai.fuel == null) ai.fuel = 1;
  if (ai.aimX == null) { ai.aimX = ai.container.x; ai.aimY = ai.container.y; }
  if (ai.cap == null) ai.cap = 1;

  const x = ai.container.x;
  const y = ai.container.y;
  const speed = ai.speed || 0;
  // Services are optional per course: a missing pump / shop reads as Infinity
  // so its errand never triggers, instead of crashing the brain every frame
  const dGas = INTERACT.gas ? Math.hypot(x - INTERACT.gas.x, y - INTERACT.gas.y) : Infinity;
  const dMech = INTERACT.mechanic ? Math.hypot(x - INTERACT.mechanic.x, y - INTERACT.mechanic.y) : Infinity;
  b.servicing = false;

  // Service stops come from the road graph; a map without a pump / garage
  // simply never triggers that errand.
  const gasStop = AI_GRAPH.serviceNode('refuel');
  const mechStop = AI_GRAPH.serviceNode('repair');

  // ---- fuel burn: the engine drinks while the car is on the move ----
  if ((b.mode === 'patrol' || b.mode === 'transit') && ai.fuel > 0) {
    ai.fuel = Math.max(0, ai.fuel - (ai.fuelDrain || 0.006) * dt);
  }

  // ---- out of fuel: tow to the pump (the game's free-tow rule), unless
  // already at the pump — then just refuel in place, even mid-repair errand ----
  if (ai.fuel <= 0) {
    if (dGas < 100) {
      if (b.mode !== 'refuel') {
        b.mode = 'refuel';
        b.goal = gasStop ? gasStop.name : null;
        b.route = null;
      }
    } else if (b.mode !== 'tow' && aiServiceStop('refuel')) {
      // tow needs a pump to land at (this brain teleports the car itself —
      // unlike the player autopilot, which waits for the game's tow); a
      // course without one simply strands the dry car instead of crashing
      b.mode = 'tow';
      b.towTimer = 0;
    }
  }

  // ---- goal picking (only while mobile) ----
  if (b.mode === 'patrol') {
    const wantGas = ai.fuel < TRAF_FUEL_TRIGGER && gasStop;
    const wantMech = ai.damage > TRAF_DMG_TRIGGER && mechStop;
    if (wantGas) b.mode = dGas < 90 ? 'refuel' : 'transit';
    else if (wantMech) b.mode = dMech < 90 ? 'repair' : 'transit';
    if (b.mode === 'transit') {
      const goal = wantGas ? gasStop.name : mechStop.name;
      Object.assign(b, aiBuildRoute(x, y, goal));
      b.towTimer = 0;
    }
  } else if (b.mode === 'transit') {
    // committed priority, never flip-flop: an empty tank strands the car, so
    // a critical fuel level always wins and, once chosen, the goal is locked;
    // the damage diversion only applies while fuel is still workable
    let want = null;
    if (ai.fuel < 0.10 && gasStop) want = gasStop.name;
    else if (ai.damage > 0.55 && mechStop) want = mechStop.name;
    if (want && want !== b.goal) {
      Object.assign(b, aiBuildRoute(x, y, want));
      // A fresh errand replaces the post-service exit drive — clear the exit
      // state so the merge yield can't latch onto the new route's start node
      // as a "mouth".
      b.postService = null;
      b.mergeWait = 0;
    }
  }

  switch (b.mode) {
    case 'tow': {
      // coast to a stop, hold for the tow, then land at the pump refuelling.
      // A car that runs dry OFF the road keeps road adhesion (updateTraffic
      // merges it back along the ring) and gets a crawl cap while adhered —
      // cap 0 would strand it on the sand for the whole 2 s hold.
      ai.cap = ai.adhere ? 0.35 : 0;
      ai.aimX = x;
      ai.aimY = y;
      if (speed < 8) {
        b.towTimer += dt;
        if (b.towTimer >= TRAF_TOW_HOLD) {
          const pump = aiServiceStop('refuel');
          if (!pump) {
            // the pump vanished mid-tow — drop the errand rather than deref
            b.mode = 'patrol';
            b.goal = null;
            ai.cap = 1;
            break;
          }
          ai.container.x = pump.x;
          ai.container.y = pump.y;
          // face away from the road the errand edge came in on (the fixed
          // south-facing landing assumed a pump south of the top ring road)
          const exit = gasStop && AI_GRAPH.exitRoute(gasStop.name);
          const mouth = exit ? exit.mouth : { x: pump.x, y: pump.y - 1 };
          ai.heading = Math.atan2(pump.x - mouth.x, -(pump.y - mouth.y));
          ai.speed = 0;
          ai.vx = 0;
          ai.vy = 0;
          ai.fuel = 0.4;
          b.mode = 'refuel';
          b.goal = gasStop ? gasStop.name : null;
          b.towTimer = 0;
        }
      }
      break;
    }

    case 'refuel':
    case 'repair': {
      const stop = aiServiceStop(b.mode);
      if (!stop) {
        // this course carries no service for the errand — give up on it
        b.mode = 'patrol';
        b.route = null;
        b.goal = null;
        b.postService = null;
        break;
      }
      const done = b.mode === 'refuel' ? ai.fuel >= 0.999 : ai.damage <= 0.004;
      if (done) {
        // Serviced: rejoin the patrol loop via the road graph's exit route —
        // crawl out to the loop node the errand edge left from (the driveway
        // mouth), then continue the loop in the traffic direction from there.
        // Never the nearest loop node: from a mouth that faces against the
        // flow that would send the car the wrong way round. The pump / bay is
        // a dead end and the car is parked facing away from the ring, so
        // rejoining is a U-turn — and a full-speed 180° needs ~180 px of
        // lateral room that the driveway does not have (the car noses into
        // the sand, the road-adhesion term fights the brain and it mills
        // around the apron edge for seconds). Hence the postService crawl cap.
        const svcNode = AI_GRAPH.serviceNode(b.mode);
        const exit = svcNode && AI_GRAPH.exitRoute(svcNode.name);
        b.postService = svcNode ? svcNode.name : null;
        b.mergeWait = 0; // fresh merge-yield budget for this exit
        b.mode = 'transit';
        b.route = exit ? exit.route : null;
        b.wp = 0;
        b.wpTime = 0;
        b.goal = null;
        ai.cap = 0.25;
        break;
      }
      const d = Math.hypot(x - stop.x, y - stop.y);
      if (d < TRAF_STOP_ARRIVE) {
        if (speed > 6) {
          // final approach: hard-stop target until the car is actually
          // standing still. (A slow crawl cap is not braking — at ~0.25 of
          // cruise it still orbits the stop point at 30+ px/s and never
          // drops under the service threshold.)
          ai.cap = 0;
        } else {
          // stopped at the pump / shop: service the car in place
          ai.cap = 0;
          b.servicing = true;
          if (b.mode === 'refuel') {
            ai.fuel = Math.min(1, ai.fuel + TRAF_SERVICE_RATE * dt);
          } else {
            ai.damage = Math.max(0, ai.damage - TRAF_SERVICE_RATE * dt);
          }
        }
      } else {
        // graduated cap: cruise in, then slow — never overshoot into a wall
        ai.cap = d > 200 ? 0.8 : d > 110 ? 0.5 : 0.25;
      }
      ai.aimX = stop.x;
      ai.aimY = stop.y;
      break;
    }

    case 'patrol': {
      // §61 pure pursuit on the derived route: steer at the route point
      // L(v) = TRAF_ROUTE_LOOK_L0 + TRAF_ROUTE_LOOK_K * v px ahead of the
      // car's projection onto the centerline. The lookahead grows with speed,
      // so corners arc instead of cutting chords; node-to-node chord steering
      // is gone. The projection rides on the car so updateTraffic (js/cars.js)
      // reuses it for the local lane frame instead of re-deriving one.
      const proj = AI_ROUTE.project(x, y);
      const look = TRAF_ROUTE_LOOK_L0 + TRAF_ROUTE_LOOK_K * speed;
      const aim = AI_ROUTE.ahead(proj.s, look);
      ai.aimX = aim.x;
      ai.aimY = aim.y;
      ai.routeProj = proj;
      // Graph-node waypoint bookkeeping stays (the mod guard covers a bad
      // hand-edited wp field): corner-measure's lap count and the service
      // rejoin key off it — steering no longer does.
      const wp = AI_WAYPOINTS[ai.wpIndex % AI_WAYPOINTS.length];
      if (Math.hypot(wp.x - x, wp.y - y) < TRAF_ARRIVE) {
        ai.wpIndex = (ai.wpIndex + 1) % AI_WAYPOINTS.length;
      }
      // Curvature speed profile (§61): brake where the road bends,
      // proportional to the bend, per car — cap = min(1, MARGIN*OMEGA/κ) over
      // the sharpest point in the brake window. Committed (ramp) segments read
      // as straight: the AI never brakes for a jump (§6.4 always-commit).
      // curvCap returns a multiplier in (0, 1] — the server's cap = min(cap,
      // curv_cap(...)) with cap initialized to 1.0.
      ai.cap = AI_ROUTE.curvCap(proj, speed, ai.cruise);
      break;
    }

    case 'transit':
    default: {
      if (!b.route || b.wp >= b.route.length) {
        // route finished (or lost): enter service, or fall back to patrol.
        // The service mode is the goal node's own 'goal' field from the road
        // graph — no per-map goal-name table to keep in sync.
        const goalNode = AI_GRAPH.byName[b.goal];
        const service = goalNode && goalNode.kind === 'service' ? goalNode.goal : null;
        if (service) {
          b.mode = service;
        } else {
          b.mode = 'patrol';
          // post-service exit done: rejoin the loop where the exit route
          // ended — its last waypoint is a loop node already in the traffic
          // direction. (The old hardcoded corner indices assumed the four-
          // corner ring; the nearest loop node is the fallback when the exit
          // route was lost.)
          const last = b.route && b.route.length ? b.route[b.route.length - 1] : null;
          ai.wpIndex = last && AI_GRAPH.loopIdx[last.name] !== undefined
            ? AI_GRAPH.loopIdx[last.name]
            : trafficNearestWp(x, y);
          b.route = null;
          b.goal = null;
          b.postService = null;
        }
        break;
      }
      const wp = b.route[b.wp];
      const d = Math.hypot(wp.x - x, wp.y - y);
      // post-service exit arrival: the driveway-mouth waypoint must be
      // reached from ON the ring road, not 80 px short of it still inside
      // the driveway — a tight radius keeps the merge turn (and its whole
      // turning circle) on sealed ground.
      const arrive = b.postService && b.wp === 0 ? 40 : AI_ARRIVE;
      if (d < arrive) {
        b.wp++;
        b.wpTime = 0;
        break; // re-aim at the next waypoint next frame
      }
      // safety net: a waypoint unreached for 25 s gets skipped rather than
      // orbited forever. Generous, because legitimate transit legs are long
      // (BR->BC is 1650 px — ~10-17 s for a slow, damaged car): an early
      // skip hands the car back to patrol mid-leg, and patrol then aims at
      // the next corner from wherever the car is, cutting it diagonally
      // across the sand instead of along the road.
      b.wpTime += dt;
      if (b.wpTime > 25) {
        b.wp++;
        b.wpTime = 0;
        break;
      }
      // lookahead: close to this waypoint, blend the aim toward the next one
      // so turns start early; sharp-corner (slow) waypoints aim at the apex
      // instead — blending there pulls the car wide of the corner.
      // Never while making the post-service exit: the blend would swing the
      // aim toward the ring corner while the car is still inside the narrow
      // driveway, and the car would follow it straight off the edge.
      let tx = wp.x, ty = wp.y;
      const next = !wp.slow && !b.postService ? b.route[b.wp + 1] : null;
      if (next && d < 170) {
        // Only blend on gentle transitions. Pulling the aim toward the next
        // leg before a 90° ring corner starts the turn ~150 px early, and the
        // turning circle then carries the car across the sand pocket on the
        // corner's outside (adhesion mills it back — the BL-corner grind).
        // The build-time slow flag misses route[0] (no incoming leg there),
        // so measure the actual turn: car -> wp vs wp -> next. Sharp corners
        // are taken at the apex instead, exactly like patrol does.
        const inA = Math.atan2(wp.x - x, -(wp.y - y));
        const outA = Math.atan2(next.x - wp.x, -(next.y - wp.y));
        if (Math.abs(wrapAngle(outA - inA)) <= 0.85) {
          const t = Phaser.Math.Clamp(1 - d / 170, 0, 1) * 0.5;
          tx += (next.x - wp.x) * t;
          ty += (next.y - wp.y) * t;
        }
      }
      ai.aimX = tx;
      ai.aimY = ty;
      ai.cap = wp.slow && d < 150 ? 0.55 : 1;
      // post-service exit speed gate: crawl (a ~21 px turning radius fits
      // the 100 px driveway) while the heading still has to swing through
      // the U-turn out of the pump / bay or the 90° merge at the mouth;
      // straighten up once aimed. The driveway itself is straight, so an
      // aligned car may run it at cruise — the merge turn is caught by the
      // heading error, not by terrain.
      if (b.postService) {
        const des = Math.atan2(ai.aimX - x, -(ai.aimY - y));
        const err = Math.abs(wrapAngle(des - ai.heading));
        ai.cap = err < 0.45 ? 1 : 0.25;
        // Phase C merge yield: at the mouth the exiting car merges into loop
        // traffic — creep while cars are alongside the merge point, so the
        // merge waits for a gap. Bounded: TRAF_MERGE_MAX seconds and then it
        // goes anyway (an endless hold would block the queue at the pump /
        // bay behind it), and the loop traffic's own avoidance + second lane
        // clear the creepers regardless.
        const mouth = b.route[0];
        if (Math.hypot(mouth.x - x, mouth.y - y) < TRAF_MERGE_ZONE) {
          b.mergeWait += dt;
          let busy = false;
          for (let j = 0; j < traffic.length && !busy; j++) {
            const t = traffic[j];
            if (t === ai) continue;
            busy = Math.hypot(t.container.x - mouth.x,
                              t.container.y - mouth.y) < TRAF_MERGE_R;
          }
          if (!busy) {
            const localsList = (scene && scene.locals) || [];
            for (const l of localsList) {
              const pc = l.player && l.player.container;
              if (pc && Math.hypot(pc.x - mouth.x, pc.y - mouth.y) < TRAF_MERGE_R) {
                busy = true;
                break;
              }
            }
          }
          if (busy && b.mergeWait < TRAF_MERGE_MAX) ai.cap = TRAF_MERGE_CRAWL;
        }
      }
      break;
    }
  }
}
