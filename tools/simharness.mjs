// tools/simharness.mjs
// The client half of the §50 physics parity gate: run the REAL js/cars.js +
// js/main.js player physics headlessly in a node:vm sandbox (the same
// pattern tools/check-parity.mjs uses for the geometry checks) against a
// scripted input stream, and hand back the per-tick state plus the recorded
// inputs so tools/sim.py can replay the identical stream and diff.
//
// Everything the physics touches is loaded for real — world.js (post
// applyCourse), cars.js, main.js's handleInteractions/updateFountainMenu/
// fireFountainItem, keys.js (the real press-queue semantics via
// DustKeys.setVirtual/makeInput), handling.js (the real steer sensitivity
// clamp) — so the trajectory is the game's own offline sim, not a mock.
// Only the rendering layer is stubbed (scene.add.* factories, camera shake,
// tweens, particles, HUD text); every stub is documented at its use site.
//
// The input stream is recorded open-loop: a deterministic in-sandbox
// controller (seeded LCG + waypoint pursuit, no Math.random, no clock)
// watches the live JS state and writes per-tick pedal holds. The recorded
// holds are the data both sides replay — if the Python port diverges, the
// first diverging tick is the bug. Frames may also carry `set` commands
// (per-seat gauge overrides applied before that tick's physics — e.g.
// draining fuel to exercise the tow, topping damage to exercise the repair
// and the damage speed tax).
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import vm from 'node:vm';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// Load order matters: gate-snap before world.js (world.js top level calls
// RoadGraph.compile; applyCourse calls GateSnap.all), handling/keys/hud
// before cars.js/main.js (window.DustHandling / DustKeys guards), car-sprites
// + textures before cars.js (CAR_BASE_SCALE). main.js last: it auto-runs
// bootGame() at the bottom, which the stubs below let complete harmlessly.
const FILES = [
  'car-sprites', 'textures', 'ldtk', 'roadgraph', 'roadlines',
  'gate-snap', 'world', 'handling', 'keys', 'hud', 'cars', 'main',
];

// The fixture ladder inside runClientTrajectory() is written against
// dust-valley's geometry — its drill targets (gas/mech/burger pads, the ramp,
// the fountain plaza, the tow spot) are course coordinates. The trajectory
// parity in tools/check-parity.mjs runs this harness for this course only;
// other courses get the geometry checks alone until they get their own
// ladder.
export const LADDER_COURSE = 'dust-valley';

const ACTIONS = [
  'up', 'down', 'left', 'right', 'boost', 'handbrake', 'interact',
  'interactAlt', 'ability', 'car1', 'car2', 'car3', 'car4', 'car5', 'car6',
];

// ------------------------------------------------------------------ stubs

// Chainable no-op for the rendering layer: any method call returns another
// black hole, any property set is accepted. Visual objects only — nothing in
// the physics path reads a value back off these (the one exception, the
// sprite's `scale` read in updatePlayer's grounded reset, gets a real field
// in makeSpriteStub).
function blackHole(name) {
  const target = function blackhole() { return proxy; };
  const proxy = new Proxy(target, {
    get(_t, prop) {
      if (prop === Symbol.toPrimitive) return () => 0;
      if (prop === 'then') return undefined;
      if (prop === 'toString') return () => `[blackhole ${name}]`;
      if (prop === 'valueOf') return () => 0;
      return proxy;
    },
    set() { return true; },
    apply() { return proxy; },
    construct() { return proxy; },
  });
  return proxy;
}

// The player container carries real x/y — the physics writes them every
// tick (integration, collisions, clampToWorld, tow teleport).
function makeContainerStub(x, y) {
  const c = {
    x, y,
    setDepth: () => c, setRotation: () => c, setScale: () => c,
    setVisible: () => c, setAlpha: () => c, add: () => c, remove: () => c,
    setPosition: (nx, ny) => { c.x = nx; c.y = ny; return c; },
    destroy: () => {},
  };
  return c;
}

// updatePlayer's grounded reset reads `player.sprite.scale` and compares it
// against CAR_BASE_SCALE, so the sprite stub keeps a real numeric field.
function makeSpriteStub() {
  const s = {
    scale: 1,
    setScale(v) { s.scale = v; return s; },
    setOrigin: () => s, setDepth: () => s, setRotation: () => s,
    setAlpha: () => s, setVisible: () => s, setTexture: () => s,
    setTint: () => s, clearTint: () => s, destroy: () => {},
  };
  return s;
}

function makeSceneStub(opts) {
  const hud = () => ({
    prompt: '',
    setServiceStrip: () => {},
    popupText: { setText: () => ({ setAlpha: () => {} }) },
    popupTimer: 0,
  });
  return {
    state: { mode: 'race', elapsed: 0, multiplayer: false },
    goFlash: 0,
    locals: [],
    parked: [],
    traffic: [],          // updateTraffic([]) is a no-op; the port skips AI
    projectiles: [],
    skids: [],            // unguarded in carEffects
    gateGantry: { visible: true }, // collideGatePosts only runs while visible
    modeInfo: opts.modeInfo || null,
    huds: [hud(), hud()],
    // exists() === false: the gust_cloud / blaze_wings lazy-create branches
    // never fire (they'd need real texture factories)
    textures: { exists: () => false },
    // unguarded at cars.js L721/1011/1407 (crash/spin/blast camera shakes)
    cameraFor: () => ({ shake: () => {} }),
    // unguarded via blastBurstFx
    tweens: { add: () => {} },
    // unguarded in carEffects' outOfFuel||damaged branch
    smoke: blackHole('smoke'),
    damageSmoke: blackHole('damageSmoke'),
    add: {
      container: (x, y) => makeContainerStub(x, y),
      sprite: () => makeSpriteStub(),
      image: () => blackHole('image'),
      text: () => blackHole('text'),
      ellipse: () => blackHole('ellipse'),
      circle: () => blackHole('circle'),
      graphics: () => blackHole('graphics'),
    },
    // left undefined on purpose — every use site guards these:
    // showPopup, remotes, gustStreaks, crashBurst, blastBurst, spawnFlash,
    // dust, exhaustPuff, flames, flameFor
  };
}

function makePhaserStub() {
  return {
    Math: { Clamp: (v, min, max) => Math.max(min, Math.min(max, v)) },
    Scene: class Scene {},
    Game: class Game {
      constructor(cfg) { this.config = cfg; this.scene = { getScene: () => null }; }
    },
    CANVAS: 'CANVAS',
    WEBGL: 'WEBGL',
    Scale: { FIT: 'FIT', CENTER: 'CENTER', CENTER_BOTH: 'CENTER_BOTH', NONE: 'NONE' },
    Textures: {
      FilterMode: { NEAREST: 0, LINEAR: 1 },
      WrapMode: { REPEAT: 0, CLAMP: 1 },
    },
    Geom: { Circle: class Circle {} },
    BlendModes: { ADD: 1, SCREEN: 2, ERASE: 3 },
    Display: { Color: { HSLToColor: () => 0, HexStringToColor: () => 0 } },
  };
}

export function createContext(opts = {}) {
  const store = new Map();
  if (opts.handling) store.set('dv_handling', JSON.stringify(opts.handling));
  const ctx = vm.createContext({
    console: { log() {}, warn() {}, error() {} },
    localStorage: {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => { store.set(k, String(v)); },
      removeItem: (k) => { store.delete(k); },
    },
    // bootGame's two fetch try-blocks catch synchronously and fall back to
    // the built-in constants — the harness applies the course itself
    fetch: () => { throw new Error('sim harness: no network'); },
    performance: { now: () => 0 },
    requestAnimationFrame: () => 0,
    setTimeout: () => 0,
    clearTimeout: () => {},
    setInterval: () => 0,
    clearInterval: () => {},
    Phaser: makePhaserStub(),
  });
  ctx.window = ctx;
  ctx.globalThis = ctx;
  ctx.FORCE_CANVAS = true; // bootGame skips the WebGL probe
  ctx.document = {
    readyState: 'complete', // keys.js wires the binds panel at load time
    getElementById: () => null, // every wiring site guards on null
    documentElement: { classList: { contains: () => false } },
    addEventListener: () => {},
    removeEventListener: () => {},
    createElement: () => null,
    body: null,
    activeElement: null,
    fonts: { add: () => {} },
  };
  ctx.addEventListener = () => {}; // window.addEventListener (keys.js ctor)
  ctx.removeEventListener = () => {};
  ctx.__opts = opts;
  ctx.__makeScene = makeSceneStub;
  return ctx;
}

export function loadScripts(ctx) {
  for (const f of FILES) {
    const src = readFileSync(path.join(ROOT, 'js', `${f}.js`), 'utf8');
    vm.runInContext(src, ctx, { filename: `js/${f}.js` });
  }
}

// bootGame() is async: its awaits (the failing fetches, the missing FontFace)
// settle on microtasks. Drain them so `new Phaser.Game(config)` has run and
// the context is quiescent before the fixture touches it.
export async function drainMicrotasks() {
  for (let i = 0; i < 8; i++) await new Promise((r) => setImmediate(r));
}

// ------------------------------------------------------------------ fixture

// The in-sandbox driver: builds the scene, applies the course, runs the
// scripted input stream through the game's own substep ordering, and returns
// the per-tick trajectory + the recorded frames + the injected geometry/roster.
const FIXTURE = String.raw`
(function () {
  'use strict';
  const opts = __opts;
  const dt = 1 / 60;

  // ---- course + scene ------------------------------------------------
  applyCourse(__course);

  const scene = __makeScene(opts);
  scene.state = createGameState();
  scene.state.mode = 'race';
  scene.state.multiplayer = false;

  for (const plan of opts.seats) {
    const local = createLocal(scene, plan.seat);
    local.current = plan.carIndex;
    local.player = createPlayer(scene, local);
    local.input = DustKeys.makeInput(plan.seat);
    scene.locals.push(local);
  }
  scene.parked = createParkedCars(scene);

  // ---- injected data: geometry + the client's EFFECTIVE roster --------
  // (createLocal's field map drops boostRegen — the flat 25 s regen the
  // server's roster.json carries is NOT what the client sim uses.)
  const geometry = {
    world_w: WORLD.width,
    world_h: WORLD.height,
    wall: WORLD.wall,
    // roadBands() order: the four ring bands, then driveways, then the
    // fountain spur — terrainAt's first-match order
    bands: roadBands().map((b) => [b.x, b.y, b.w, b.h, b.name || null, !!b.pad]),
    ramps: RAMPS.map((r) => [r.x, r.y, r.angle || 0]),
    buildings: BUILDINGS.map((b) => [
      b.x, b.y, b.w, b.h, b.label, b.key,
      !!b.refuel, !!b.repair, !!b.food,
    ]),
    interact: Object.fromEntries(
      Object.entries(INTERACT).map(([k, s]) => [k, [s.x, s.y, s.r, s.label]])),
    parked: PARKED_CARS.map((p) => [p.x, p.y, p.rotation || 0, p.key]),
    basin: [FOUNTAIN.x, FOUNTAIN.y, FOUNTAIN.r],
    posts: GATE_POSTS.map((p) => [p.x, p.y, p.r]),
  };
  const roster = scene.locals[0].roster.map((c) => ({
    key: c.key, name: c.name,
    maxSpeed: c.maxSpeed, accel: c.accel, grip: c.grip, turn: c.turn,
    fuelDrain: c.fuelDrain, damageMult: c.damageMult,
    sandSpeed: c.sandSpeed, sandGrip: c.sandGrip,
    ability: c.ability,
    boostRegen: c.boostRegen === undefined ? null : c.boostRegen,
  }));
  const initialState = extract(scene);

  // ---- the deterministic controller -----------------------------------
  // A fully scripted, open-loop ladder: every drill precondition is pinned by
  // a warp or a set command (both ride the frame as data), so no phase has to
  // navigate the map's clutter. Steering still closes the loop against the
  // live JS state while recording; the recorded holds are what both sides
  // replay. opts.seed is kept for API compatibility — the ladder itself is
  // deterministic without it.

  const ACTS = ['up', 'down', 'left', 'right', 'boost', 'handbrake',
    'interact', 'ability', 'car1', 'car2', 'car3', 'car4', 'car5', 'car6'];
  const zeroHolds = () => { const h = {}; for (const a of ACTS) h[a] = 0; return h; };

  function wrapPi(a) {
    while (a > Math.PI) a -= Math.PI * 2;
    while (a < -Math.PI) a += Math.PI * 2;
    return a;
  }
  // steer toward a world point; returns the heading error
  function steerTo(h, player, tx, ty, gain) {
    const want = Math.atan2(tx - player.container.x, -(ty - player.container.y));
    const err = wrapPi(want - player.heading);
    const s = Math.max(-1, Math.min(1, err * (gain === undefined ? 2.2 : gain)));
    h.left = s < -0.08 ? 1 : 0;
    h.right = s > 0.08 ? 1 : 0;
    return err;
  }

  const RAMP = [2858, 1342];
  const EAST = Math.PI / 2;            // heading that points east
  const MECHPAD = [1280, 1650];        // mechanic driveway: inside the r68 switch ring, clear of the showroom
  const TOWSPOT = [900, 900];          // open sand, well off the gas apron
  const ARENA0 = [620, 400], ARENA1 = [760, 400]; // top-band runway centreline: seat 0, then the target 140 px ahead
  const ARENA_W = [500, 400];      // west pad: seat 1 starts WEST of seat 0 (k1 silk ram is a straight drive, no 180 orbit)
  const FOUNTPAD = [1600, 1315];       // fountain plaza: inside the r130 menu ring, out of the r45 basin

  // Gauge overrides the fixture injects (applied to BOTH sides before that
  // tick's physics — recorded into 'sets' and replayed by sim.py): damage for
  // the speed tax + grip loss, fuel for the tow. Per-car gauges: the target
  // seat's CURRENT car at that tick.
  const SETS = [
    { tick: 520, set: { 0: { damage: 0.6 } } },  // seat 0: speed tax + grip loss (physics, never repaired)
    { tick: 640, set: { 0: { fuel: 0 } } },      // seat 0 runs dry → free tow
  ];

  // Position warps (applied to BOTH sides before that tick's physics —
  // recorded into 'warps' and replayed by sim.py). Each warp plants a seat at
  // a known, obstacle-free spot with a fixed heading and zeroes its velocity,
  // so the drill never has to navigate through the showroom / service clutter
  // (naive waypoint pursuit wedges against the parked display cars).
  const WARPS = [
    { tick: 480, warps: { 0: { x: 620, y: 400, heading: EAST }, 1: { x: 760, y: 400, heading: EAST } } },
    { tick: 640, warps: { 0: { x: TOWSPOT[0], y: TOWSPOT[1], heading: EAST } } },
    { tick: 940, warps: { 1: { x: 2200, y: 812, heading: EAST } } },      // burger counter
    { tick: 1140, warps: { 0: { x: FOUNTPAD[0], y: FOUNTPAD[1], heading: 0 } } },
    { tick: 1300, warps: { 0: { x: RAMP[0], y: RAMP[1], heading: -2.356 } } }, // ramp pad, facing down-axis
  ];
  // ability arena: per ability, a switch pad at the mechanic then the runway
  const ABIL_KEYS = ['car2', 'car3', 'car4', 'car5', 'car6']; // Boulder Mosey Ridge Sparkle Blaze
  const ABIL_T0 = [1500, 1740, 1980, 2220, 2460];
  for (let k = 0; k < ABIL_T0.length; k++) {
    const t0 = ABIL_T0[k];
    WARPS.push({ tick: t0, warps: { 0: { x: MECHPAD[0], y: MECHPAD[1], heading: 0 } } });
    // k1 (silk): seat 1 rams from the WEST — a standing 180 orbit from the east
    // pad never closes the gap (speed-scaled steering), so it starts behind
    // seat 0 facing it instead
    const s1 = k === 1 ? ARENA_W : ARENA1;
    WARPS.push({ tick: t0 + 20, warps: { 0: { x: ARENA0[0], y: ARENA0[1], heading: EAST }, 1: { x: s1[0], y: s1[1], heading: EAST } } });
  }

  function controllerFrame(tick, seat) {
    const local = scene.locals[seat];
    const p = local.player;
    const other = scene.locals[1 - seat];
    const h = zeroHolds();
    const pulse = (tick / 30 | 0) % 2;

    if (tick < 240) {
      // P1 launch: full throttle; seat 1 weaves gently (steering + heading)
      h.up = 1;
      if (seat === 1) h.left = pulse ? 1 : 0;
    } else if (tick < 360) {
      // P2 drill: handbrake drift (seat 0) / boost held with an empty meter
      // (seat 1 — exercises the held-but-no-boost branch)
      h.up = 1;
      if (seat === 0) { h.left = 1; h.handbrake = 1; }
      else { h.right = 1; h.boost = 1; }
    } else if (tick < 480) {
      // P3 brake: reverse (seat 0) / handbrake hold (seat 1)
      if (seat === 0) h.down = 1;
      else h.handbrake = 1;
    } else if (tick < 560) {
      // P4 nitro: both seats were warped onto the runway at t480 — simultaneous
      // Comet dashes, then cruise east (seat 0 takes the damage set at t520)
      if (tick === 480) h.ability = 1;
      h.up = 1;
    } else if (tick < 640) {
      // P5 cruise east toward the tow setup
      h.up = 1;
    } else if (tick < 940) {
      // P6 tow: seat 0 runs dry (fuel set to 0 at t640) and holds E — the tow
      // fires after a 2 s hold, then the pump refuels it back to full;
      // seat 1 coasts to a stop
      if (seat === 0) h.interact = 1;
    } else if (tick < 1140) {
      // P7 eat: seat 1 was warped onto the burger counter at t940; holds E
      // until the meter is full (~2.2 s at 0.45/s), then boosts north up the
      // driveway; seat 0 stays parked at the pump
      if (seat === 1) {
        if (tick < 1081) h.interact = 1;
        else {
          h.up = 1;
          h.boost = 1;
          steerTo(h, p, 2200, 380);
        }
      }
    } else if (tick < 1300) {
      // P8 dance: seat 0 was warped onto the fountain pad at t1140; the menu
      // opens on the first near tick and car5 fires the solo-OK DANCE item;
      // seat 1 keeps boosting west along the top band
      if (seat === 0) {
        if (tick === 1145) h.car5 = 1;
      } else {
        h.up = 1;
        h.boost = 1;
        steerTo(h, p, 1500, 400);
      }
    } else if (tick < 1500) {
      // P9 ramp: seat 0 was warped onto the ramp pad at t1300 facing down-axis;
      // throttle launches it (speed > 40) and the 1.5 s flight lands on open
      // sand; seat 1 runs the top band west
      if (seat === 0) h.up = 1;
      else {
        h.up = 1;
        steerTo(h, p, 700, 400);
      }
    } else {
      // Ability arena: five sequential drills on a 240-tick cadence. Per k,
      // relative to t0 = ABIL_T0[k]: seat 0 is warped onto the mechanic pad at
      // t0 and switches cars at t0+1; both seats warp onto the runway at
      // t0+20; seat 0 fires its ability at t0+21.
      const k = Math.min(4, ((tick - ABIL_T0[0]) / 240) | 0);
      const dt2 = tick - ABIL_T0[k];
      if (seat === 0) {
        if (dt2 === 1) {
          h[ABIL_KEYS[k]] = 1;                    // switch at the mechanic
        } else if (dt2 === 21) {
          h.ability = 1;                          // fire the ability
        } else if (k === 0 && dt2 > 21 && dt2 <= 120) {
          h.up = 1;                               // charge: plow into seat 1
          steerTo(h, p, other.player.container.x, other.player.container.y);
        } else if (k === 4 && dt2 > 21 && dt2 <= 200) {
          h.up = 1;                               // flight: lift off east
        }
        // k1/k2/k3: seat 0 holds still (silk phases; cannon + gust do the work)
      } else {
        if (k === 0) {
          // plow target: run at seat 0, then keep rolling after the hit
          h.up = dt2 > 21 ? 1 : 0;
          if (dt2 > 21 && dt2 <= 80) {
            steerTo(h, p, other.player.container.x, other.player.container.y);
          }
        } else if (k === 1) {
          // silk target: seat 1 starts WEST of seat 0 (k1 warp) and drives
          // straight east through it — no steering, no orbit; the silk phase
          // makes the ram frictionless and it keeps its speed
          h.up = dt2 > 21 ? 1 : 0;
        }
        // k2/k3/k4: seat 1 holds still — the shell, the gust corridor and the
        // flight arc do the work
      }
    }

    return h;
  }

  // ---- state extraction -------------------------------------------------
  function extract(sc) {
    return sc.locals.map((local) => {
      const p = local.player;
      const car = local.roster[local.current];
      return {
        x: p.container.x, y: p.container.y,
        heading: p.heading, vx: p.vx, vy: p.vy, speed: p.speed,
        fuel: car.fuel, damage: car.damage,
        boost: p.boost, boostActive: !!p.boostActive,
        abilityCd: p.abilityCd, abilityActive: p.abilityActive,
        flying: !!p.flying, rampFly: p.rampFly, rampCd: p.rampCd,
        ghost: !!p.ghost, drifting: !!p.drifting, sliding: !!p.sliding,
        terrain: p.terrain,
        crashCooldown: p.crashCooldown, chargeGrace: p.chargeGrace,
        startGrace: p.startGrace, gkx: p.gkx, gky: p.gky,
        spin: p.spin, towTimer: p.towTimer,
        current: local.current, carKey: car.key,
        fmOpen: !!local.fmOpen,
      };
    });
  }

  // ---- the run ------------------------------------------------------------
  // Frame budget mirrors main.js update(): one substep per frame at a fixed
  // 1/60 s wall (the fixture pins wall = dt = 1/60, so steps = 1).
  const frames = [];
  const trajectory = [];
  const sets = []; // set commands, replayed by sim.py before physics
  const warps = []; // position warps, replayed by sim.py before physics

  for (let tick = 0; tick < opts.ticks; tick++) {
    // set commands (gauge overrides) ride the frame as data: applied to the
    // seat's CURRENT car before that tick's controller + physics, and
    // recorded so sim.py replays the identical overrides
    const set = {};
    for (const cmd of SETS) {
      if (cmd.tick === tick) {
        for (const seatKey of Object.keys(cmd.set)) {
          set[seatKey] = { ...cmd.set[seatKey] };
        }
      }
    }
    if (Object.keys(set).length) sets.push({ tick, set });
    for (const seatKey of Object.keys(set)) {
      const loc = scene.locals[Number(seatKey)];
      const car = loc.roster[loc.current];
      for (const k of Object.keys(set[seatKey])) car[k] = set[seatKey][k];
    }

    // position warps re-plant a seat at a known, obstacle-free spot (fixed
    // heading, zeroed velocity) before that tick's controller + physics, and
    // ride the frame as data so sim.py replays the identical teleports — no
    // drill depends on fragile waypoint navigation through the clutter
    const warp = {};
    for (const cmd of WARPS) {
      if (cmd.tick === tick) {
        for (const seatKey of Object.keys(cmd.warps)) {
          warp[seatKey] = { ...cmd.warps[seatKey] };
        }
      }
    }
    if (Object.keys(warp).length) warps.push({ tick, warps: warp });
    for (const seatKey of Object.keys(warp)) {
      const p = scene.locals[Number(seatKey)].player;
      const w = warp[seatKey];
      p.container.x = w.x;
      p.container.y = w.y;
      if (w.heading !== undefined) p.heading = w.heading;
      p.vx = 0; p.vy = 0; p.speed = 0;
      p.gkx = 0; p.gky = 0;
    }

    // apply the recorded holds (rising edges queue presses, exactly like
    // DustKeys.setVirtual does for virtual input)
    const frame = {};
    for (const local of scene.locals) {
      const h = controllerFrame(tick, local.seat);
      for (const a of ACTS) DustKeys.setVirtual(local.seat, a, !!h[a]);
      frame[String(local.seat)] = h;
    }
    frames.push(frame);

    // the game's own substep body, verbatim ordering (main.js update())
    scene.state.elapsed += dt;
    if (scene.goFlash > 0) scene.goFlash = Math.max(0, scene.goFlash - dt);
    updateGustWind(scene, dt);
    for (const local of scene.locals) {
      if (local.staging && local.stageTarget) {
        updateStagingAI(scene, local, dt);
      } else if (window.DustAutopilot && DustAutopilot.enabled(local.seat)) {
        DustAutopilot.update(scene, local, dt);
      } else if (local.aiCmd) {
        local.aiCmd = null;
        local.ai = null;
        local.aiFull = false;
      }
      updatePlayer(scene, local, dt);
    }
    collideLocals(scene, scene.locals);
    updateProjectiles(scene, dt);
    if (!scene.multiplayer) updateTraffic(scene, scene.traffic, scene.locals, dt);
    for (const local of scene.locals) handleInteractions(scene, local, dt);

    trajectory.push({ tick, seats: extract(scene), projectiles: scene.projectiles.length });
  }

  // rampClips: the client's own hidden-geometry derivation (world.js
  // RAMPS_CLIPS) — tools/check-parity.mjs's physics gate diffs it against
  // sim.py's ramp_clips output on the identical geometry (ping-77c705)
  return { frames, trajectory, initialState, geometry, roster, sets, warps,
           rampClips: RAMPS_CLIPS };
})()
`;

export async function runClientTrajectory(opts) {
  const ctx = createContext(opts);
  ctx.__course = opts.course;
  loadScripts(ctx);
  await drainMicrotasks();
  return vm.runInContext(FIXTURE, ctx, { filename: 'tools/simharness.mjs#fixture' });
}

// Convenience: parse a course file the way the game does (js/ldtk.js), in a
// throwaway context, so callers don't need to build their own sandbox.
export function parseCourse(file) {
  const raw = readFileSync(path.join(ROOT, file), 'utf8');
  // ldtk.js assigns window.DustLdk onto a window shim (the pattern
  // check-parity.mjs uses), so the parse call reads through the same shim
  const ctx = vm.createContext({ console, window: {} });
  vm.runInContext(readFileSync(path.join(ROOT, 'js', 'ldtk.js'), 'utf8'), ctx,
    { filename: 'js/ldtk.js' });
  return vm.runInContext(`window.DustLdk.parse(JSON.parse(${JSON.stringify(raw)}))`,
    ctx, { filename: 'parse-course' });
}
