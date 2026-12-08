// js/cars.js
// Player car, AI traffic, parked cars, fuel/damage state.
// Heading: 0 = pointing up (screen -y), positive turns clockwise.
// Speeds are pixels/second.
//
// Split-screen: each local seat owns a "local" bundle — its own roster (fuel
// and damage are per-player), its current car, one-shot hints, its car and
// its input. The shared game state only holds what's true for the whole
// scene (mode, clock, multiplayer flag).

const ROSTER = [
  {
    key: 'car_comet', name: 'Comet', color: '#e05a48',
    blurb: 'fast · fragile · thirsty',
    maxSpeed: 350, accel: 300, grip: 7.5, turn: 3.3,
    fuelDrain: 0.0070, damageMult: 1.25, sandSpeed: 0.55, sandGrip: 0.42,
    // NITRO (§6.6): ~96 px forward teleport through cars and objects, with
    // brief i-frames (0.3 s) so the dash has an escape window
    ability: { kind: 'nitro', letter: 'N', cd: 6, name: 'NITRO' },
  },
  {
    key: 'car_boulder', name: 'Boulder', color: '#d8b98a',
    blurb: 'slow · tough · low fuel',
    maxSpeed: 250, accel: 200, grip: 10.0, turn: 2.3,
    fuelDrain: 0.0085, damageMult: 0.50, sandSpeed: 0.68, sandGrip: 0.62,
    // UNTOUCHABLE (§6.6): 3 s of no crash damage / knockback, untaggable
    ability: { kind: 'untouchable', letter: 'U', cd: 10, dur: 3, name: 'UNTOUCHABLE' },
  },
  {
    key: 'car_mosey', name: 'Mosey', color: '#7fa8bd',
    blurb: 'balanced · sips fuel',
    maxSpeed: 300, accel: 245, grip: 9.0, turn: 2.7,
    fuelDrain: 0.0042, damageMult: 1.00, sandSpeed: 0.60, sandGrip: 0.50,
    // SILK RIDE (§6.6): 5 s of drift speed retention, full turn rate and
    // phasing through objects (walls stay solid); cannon still hurts but
    // never knocks him back
    ability: { kind: 'silk', letter: 'S', cd: 8, dur: 5, name: 'SILK RIDE' },
  },
  {
    key: 'car_ridge', name: 'Ridge', color: '#82b866',
    blurb: 'jeep · owns the sand',
    maxSpeed: 310, accel: 250, grip: 8.0, turn: 2.9,
    fuelDrain: 0.0052, damageMult: 0.80, sandSpeed: 0.95, sandGrip: 0.95,
    // CANNON (§6.6): fast projectile, 240 px range or first car hit,
    // 70 px blast with ~0.22 damage + knockback
    ability: { kind: 'cannon', letter: 'C', cd: 6, name: 'CANNON' },
  },
];

// Shared game state: scene-wide facts, not per-seat
function createGameState() {
  return {
    mode: 'title',
    elapsed: 0,
    multiplayer: false,
  };
}

// Per-seat local state. Seat 1 is created with the scene; seat 2 is added
// when the join panel switches to 2 players.
function createLocal(scene, seat) {
  return {
    seat,
    roster: ROSTER.map((c) => ({
      key: c.key, name: c.name, color: c.color, blurb: c.blurb,
      maxSpeed: c.maxSpeed, accel: c.accel, grip: c.grip, turn: c.turn,
      fuelDrain: c.fuelDrain, damageMult: c.damageMult,
      sandSpeed: c.sandSpeed, sandGrip: c.sandGrip,
      ability: c.ability,
      fuel: 1.0, damage: 0,
    })),
    current: 0,
    netJoinedOnce: false,
    lastLocation: null,
    garageHintShown: false,
    player: null,
    input: null,
    net: null,
    // fountain plaza menu (§6.2): open flag, selected slot, E-hold progress,
    // rendered hint + bar fraction, and a short reopen cooldown after a
    // successful activation (the server takes a beat to answer)
    fmOpen: false, fmSel: 0, fmHold: 0, fmHint: '', fmFill: 0, fmCooldown: 0,
    // race staging (§6.3): the AI convoy driver holds this seat's pedals
    staging: false, stageTarget: null, stageIndex: 0, stageStuck: 0,
  };
}

// ---------------------------------------------------------------- player car

function createPlayer(scene, local) {
  const car = local.roster[local.current];
  // the two seats spawn side by side so their cars never start on top of
  // each other
  const x = local.seat === 0 ? 500 : 560;
  const container = scene.add.container(x, 400).setDepth(10);
  const shadow = scene.add.ellipse(1, 3, 24, 34, 0x000000, 0.20);
  const sprite = scene.add.sprite(0, 0, car.key).setOrigin(0.5, 0.5);
  const scratches = scene.add.graphics();
  container.add([shadow, sprite, scratches]);

  const player = {
    container, sprite, scratches,
    heading: Math.PI / 2,
    vx: 0, vy: 0, speed: 0,
    radius: 14,
    skidTimer: 0, dustTimer: 0, smokeTimer: 0,
    crashCooldown: 0, scratchLevel: -1,
    outOfFuelShown: false,
    towTimer: 0,
    drifting: false, terrain: 'road',
    boost: 0,           // 0..1 boost meter, filled by eating at the Burger Dog
    boostActive: false, // true this frame while SPACE is feeding the meter
    steerHold: 0,       // seconds the current steer direction has been held
    lastSteer: 0,       // steer direction of the current hold (-1/0/1)
    // car ability (§6.6): cooldown seconds left, active-effect seconds left,
    // and the ghost flag that disables every collision (staging fallback)
    abilityCd: 0, abilityActive: 0, abilityCdMax: 0,
    ghost: false,
  };
  drawScratches(player, 0);
  local.player = player;
  return player;
}

function pseudo(i, s) {
  const v = Math.sin(i * 127.1 + s * 311.7) * 43758.5453;
  return v - Math.floor(v);
}

function drawScratches(player, damage) {
  const tier = damage <= 0.02 ? 0 : Math.min(4, Math.ceil(damage * 4));
  if (tier === player.scratchLevel) return;
  player.scratchLevel = tier;
  const g = player.scratches;
  g.clear();
  for (let i = 0; i < tier; i++) {
    const x1 = -10 + pseudo(i, 1) * 20;
    const y1 = -16 + pseudo(i, 2) * 32;
    const len = 4 + pseudo(i, 3) * 9;
    const ang = pseudo(i, 4) * Math.PI;
    g.lineStyle(1, 0xf0e8d8, 0.8);
    g.lineBetween(x1, y1, x1 + Math.cos(ang) * len, y1 + Math.sin(ang) * len);
    g.lineStyle(1, 0x2b2b2b, 0.65);
    g.lineBetween(x1 + 2, y1 - 2, x1 + 2 + Math.cos(ang + 1) * len * 0.6, y1 - 2 + Math.sin(ang + 1) * len * 0.6);
  }
}

function switchCar(scene, local, index) {
  if (index === local.current || index < 0 || index >= local.roster.length) return false;
  local.current = index;
  const car = local.roster[index];
  const player = local.player;
  player.sprite.setTexture(car.key);
  player.sprite.clearTint();
  player.scratchLevel = -1;
  drawScratches(player, car.damage);
  player.outOfFuelShown = false;
  player.towTimer = 0;
  if (window.DustAudio) DustAudio.setCar(car.key, local.seat);
  return true;
}

function updatePlayer(scene, local, dt) {
  const player = local.player;
  const car = local.roster[local.current];
  const terrain = terrainAt(player.container.x, player.container.y);
  const noFuel = car.fuel <= 0;
  const inp = local.input;
  // AI driver (main.js sets local.aiCmd each frame while an AI mode is on):
  //   'kid'    — DustAutopilot drives this seat; its commands replace the
  //              keyboard's entirely
  //   'assist' — assistant driver: the AI supplies steering only; the player
  //              keeps gas, brakes, handbrake and boost
  const ai = local.aiCmd;
  // aiFull is set by the autopilot each frame: true in kid mode, and in
  // assistant driver mode only during the automatic service errand (the AI
  // takes the pedals to stop at the pump / garage); false otherwise, so the
  // player keeps gas, brakes and handbrake
  const aiFull = !!ai && local.aiFull;

  // car ability (§6.6): cooldown + active-effect timers tick every frame;
  // F (or the touch AB button) fires it when off cooldown
  if (player.abilityCd > 0) player.abilityCd = Math.max(0, player.abilityCd - dt);
  if (player.abilityActive > 0) player.abilityActive = Math.max(0, player.abilityActive - dt);
  // grid staging (§6.3): the AI holds the pedals, so abilities are off the
  // table — drain the press so nothing fires the instant the lights go green
  if (local.staging) {
    inp.pressed('ability');
  } else if (car.ability && player.abilityCd <= 0 && inp.pressed('ability')) {
    triggerAbility(scene, local, player, car);
  }
  // active-ability visuals: Boulder glows gold, Mosey and Comet's nitro
  // i-frames a soft blue
  if (player.abilityActive > 0 && car.ability) {
    player.sprite.setTint(car.ability.kind === 'untouchable' ? 0xffd24a : 0x9adcf0);
  } else {
    player.sprite.clearTint();
  }
  // SILK RIDE phase-through: walls stay solid, everything else is ignored
  const silk = player.abilityActive > 0 && car.ability && car.ability.kind === 'silk';
  player.phase = silk || player.ghost;

  let throttle = aiFull ? ai.throttle : (inp.down('up') ? 1 : 0) + (inp.down('down') ? -1 : 0);
  const steer = ai ? ai.steer : (inp.down('right') ? 1 : 0) + (inp.down('left') ? -1 : 0);
  const handbrake = aiFull ? ai.handbrake : inp.down('handbrake');

  // boost: hold SPACE with fuel in the tank and charge in the meter — 40%
  // faster top speed AND acceleration until the meter runs out. The meter
  // only recharges while SPACE is released, so holding it down can't
  // trickle-boost forever. (Kid mode suppresses it — the AI is in control;
  // assistant driver leaves it with the player.)
  const boostHeld = aiFull ? false : inp.down('boost');
  const wantBoost = boostHeld && player.boost > 0 && !noFuel;
  // boost forces the car forward: without this, holding SPACE while coasting
  // just drains the meter while the car slows to a stop
  if (wantBoost && throttle === 0) throttle = 1;

  let maxSpeed = car.maxSpeed;
  let accel = car.accel;
  let grip = car.grip;
  if (terrain === 'sand') {
    maxSpeed *= car.sandSpeed;
    grip *= car.sandGrip;
  }
  const dmg = car.damage;
  maxSpeed *= 1 - dmg * 0.30;
  // the last 10% of the damage bar costs an extra 20% of top speed
  const critical = Phaser.Math.Clamp((dmg - 0.9) / 0.1, 0, 1);
  maxSpeed *= 1 - critical * 0.20;

  // engine tone scales against the unboosted top speed, so the pitch doesn't
  // drop the instant boost engages (revs peg at redline while boosting)
  player.effectiveMaxSpeed = maxSpeed;

  if (wantBoost) {
    maxSpeed *= 1.4;
    accel *= 1.4;
    player.boost = Math.max(0, player.boost - dt / 4);   // ~4s per full meter
  } else if (!boostHeld) {
    player.boost = Math.min(1, player.boost + dt / 25);  // full recharge ~25s
  }
  player.boostActive = wantBoost;
  grip *= 1 - dmg * 0.28;

  const fx = Math.sin(player.heading);
  const fy = -Math.cos(player.heading);
  const rx = Math.cos(player.heading);
  const ry = Math.sin(player.heading);

  let fwd = player.vx * fx + player.vy * fy;
  let lat = player.vx * rx + player.vy * ry;

  if (!noFuel && throttle > 0) {
    fwd += accel * (1 - dmg * 0.35) * dt;
  } else if (!noFuel && throttle < 0) {
    if (fwd > 15) fwd -= car.accel * 1.6 * dt;
    else fwd -= car.accel * 0.55 * dt;
  }

  // rolling drag (harsher in sand, light drag on the handbrake so drifts carry)
  let drag = handbrake ? 1.2 : terrain === 'sand' ? 1.0 : 0.44;
  // coasting above ~10 MPH: the car glides instead of bogging down
  if (throttle === 0 && !handbrake && Math.abs(fwd) > 28.6) drag *= 0.4;
  if (noFuel) drag += 1.6;
  fwd *= Math.exp(-drag * dt);
  if (fwd > maxSpeed) fwd = maxSpeed;
  if (fwd < -maxSpeed * 0.45) fwd = -maxSpeed * 0.45;
  if (noFuel && Math.abs(fwd) < 5) fwd = 0;

  // engine braking while coasting: below ~10 MPH the car slows quickly
  // and eases to a full stop in about a second instead of creeping along
  if (throttle === 0 && Math.abs(fwd) < 28.6) {
    const t = 1 - Math.abs(fwd) / 28.6;
    fwd *= Math.exp(-(0.5 + 2.5 * t) * dt);
    const pull = 16 * t * dt;
    if (fwd > 0) fwd = Math.max(0, fwd - pull);
    else if (fwd < 0) fwd = Math.min(0, fwd + pull);
  }

  // lateral grip: low grip = slide — SILK RIDE keeps drifts alive: the
  // lateral decay is softened to a crawl so drifting holds its speed
  const gripUse = handbrake ? grip * 0.10 : grip;
  lat *= Math.exp(-gripUse * (silk ? 0.12 : 1) * dt);

  const speedAbs = Math.abs(fwd);
  if (speedAbs > 3) {
    const dir = fwd >= 0 ? 1 : -1;
    // the seat's steering-sensitivity slider (HANDLING panel) scales turn
    // authority — 25% for very gentle steering, 200% for razor sharp
    const sens = window.DustHandling ? DustHandling.steer(local.seat) : 1;
    // speed dulls quick steering: above ~90 px/s the turn authority falls to
    // about a third at top speed, so flicking the wheel at speed barely
    // nudges the car
    const speedDull = 1 - 0.65 * Phaser.Math.Clamp((speedAbs - 90) / 240, 0, 1);
    // ...but holding one direction charges a grip bonus: it starts ramping
    // after ~0.25s and is full after ~1s, restoring full turn rate —
    // a sustained hold still carves a sharp corner even at speed. Release or
    // flip direction and the charge drops instantly.
    if (steer !== 0 && steer === player.lastSteer) {
      player.steerHold = Math.min(1.25, player.steerHold + dt);
    } else {
      player.steerHold = 0;
    }
    player.lastSteer = steer;
    const charge = Phaser.Math.Clamp((player.steerHold - 0.25) / 0.75, 0, 1);
    // lerp from the dulled rate to 1.0 (never sharper than the old constant);
    // SILK RIDE corners at the full turn rate — no speed dulling at all
    const turnMul = silk ? 1 : speedDull + charge * (1 - speedDull);
    player.heading += steer * car.turn * sens * Math.min(1, speedAbs / 90) * turnMul * dir * dt;
  } else {
    player.steerHold = 0;
  }

  // recompose velocity along the (slightly) updated heading basis
  const nfx = Math.sin(player.heading);
  const nfy = -Math.cos(player.heading);
  const nrx = Math.cos(player.heading);
  const nry = Math.sin(player.heading);
  player.vx = nfx * fwd + nrx * lat;
  player.vy = nfy * fwd + nry * lat;

  player.container.x += player.vx * dt;
  player.container.y += player.vy * dt;
  player.container.rotation = player.heading;

  // fuel burn
  if (!noFuel && (throttle !== 0 || speedAbs > 25)) {
    const burn = car.fuelDrain * dt * (0.25 + 0.75 * Math.abs(throttle) + 0.15 * (speedAbs / Math.max(1, maxSpeed)));
    car.fuel = Math.max(0, car.fuel - burn);
  }
  if (car.fuel <= 0 && !player.outOfFuelShown) {
    player.outOfFuelShown = true;
    if (scene.showPopup) scene.showPopup('OUT OF FUEL — coast to the gas station', local.seat);
    scene.cameraFor(local.seat).shake(140, 0.003);
  }
  if (car.fuel > 0.02) player.outOfFuelShown = false;

  if (player.crashCooldown > 0) player.crashCooldown -= dt;

  collideBuildings(scene, local, player);
  collideFountain(scene, local, player);
  collideCars(scene, local);
  clampToWorld(scene, local, player);

  player.speed = Math.hypot(player.vx, player.vy);
  player.terrain = terrain;
  player.drifting = Math.abs(lat) > 38 || (handbrake && player.speed > 55);
  carEffects(scene, player, car, terrain, handbrake, dt);
}

function carEffects(scene, player, car, terrain, handbrake, dt) {
  const speed = player.speed;
  const slipping = handbrake && speed > 55;

  if (slipping || player.drifting) {
    player.skidTimer -= dt;
    if (player.skidTimer <= 0) {
      player.skidTimer = 0.035;
      const bx = -Math.sin(player.heading);
      const by = Math.cos(player.heading);
      const rx = Math.cos(player.heading);
      const ry = Math.sin(player.heading);
      for (const side of [-1, 1]) {
        const mx = player.container.x + bx * 12 + rx * 7 * side;
        const my = player.container.y + by * 12 + ry * 7 * side;
        const mark = scene.add.image(mx, my, 'skid').setDepth(1).setAlpha(0.5).setRotation(player.heading);
        scene.skids.push(mark);
      }
      while (scene.skids.length > 260) {
        const old = scene.skids.shift();
        old.destroy();
      }
    }
  }

  for (let i = scene.skids.length - 1; i >= 0; i--) {
    const m = scene.skids[i];
    m.alpha -= dt * 0.05;
    if (m.alpha <= 0.02) {
      m.destroy();
      scene.skids.splice(i, 1);
    }
  }

  player.dustTimer -= dt;
  const dusty = (terrain === 'sand' && speed > 30) || player.drifting || slipping;
  if (dusty && player.dustTimer <= 0 && scene.dust) {
    player.dustTimer = 0.05;
    const bx = -Math.sin(player.heading);
    const by = Math.cos(player.heading);
    scene.dust.emitParticleAt(player.container.x + bx * 15, player.container.y + by * 15, 1);
  }

  // boost thruster flames: orange/red burst trailing behind the car
  if (player.boostActive && scene.flames) {
    const fb = -Math.sin(player.heading);
    const fby = Math.cos(player.heading);
    scene.flames.emitParticleAt(
      player.container.x + fb * 17,
      player.container.y + fby * 17,
      speed > 180 ? 2 : 1
    );
  }

  const outOfFuel = car.fuel <= 0 && speed > 8;
  const heavilyDamaged = car.damage > 0.65 && speed > 15;
  if (outOfFuel || heavilyDamaged) {
    player.smokeTimer -= dt;
    if (player.smokeTimer <= 0) {
      player.smokeTimer = outOfFuel ? 0.11 : 0.2;
      const sx = player.container.x - Math.sin(player.heading) * 15;
      const sy = player.container.y + Math.cos(player.heading) * 15;
      if (heavilyDamaged) {
        // 5x the old puff, in random directions
        scene.damageSmoke.emitParticleAt(sx, sy, 5);
      }
      if (outOfFuel) {
        scene.smoke.emitParticleAt(sx, sy, 1);
      }
    }
  }
}

// ---------------------------------------------------------------- collisions

function isInvulnerable(local, player) {
  const ab = local.roster[local.current].ability;
  if (!(player.abilityActive > 0) || !ab) return false;
  // Boulder UNTOUCHABLE: full immunity while up; Comet NITRO: i-frames for
  // the 0.3 s window right after the dash
  return ab.kind === 'untouchable' || ab.kind === 'nitro';
}

function crash(scene, local, player, impact, ix, iy) {
  if (player.crashCooldown > 0) return;
  player.crashCooldown = 0.45;
  const car = local.roster[local.current];
  if (window.DustAudio) DustAudio.crash(impact, { carKey: car.key });
  // UNTOUCHABLE (§6.6): Boulder takes no crash damage while his ability
  // is up — the crunch still plays, the damage bar doesn't move
  if (isInvulnerable(local, player)) {
    const cx0 = ix === undefined ? player.container.x : ix;
    const cy0 = iy === undefined ? player.container.y : iy;
    if (scene.crashBurst) scene.crashBurst.emitParticleAt(cx0, cy0, 4);
    return;
  }
  const dmg = Math.min(0.22, (impact / 2000) * car.damageMult);
  if (dmg < 0.005) return;
  car.damage = Math.min(1, car.damage + dmg);
  drawScratches(player, car.damage);
  const cx = ix === undefined ? player.container.x : ix;
  const cy = iy === undefined ? player.container.y : iy;
  if (scene.crashBurst) scene.crashBurst.emitParticleAt(cx, cy, 10);
  scene.cameraFor(local.seat).shake(90, Math.min(0.008, 0.002 + dmg * 0.03));
  if (dmg > 0.05 && scene.showPopup) scene.showPopup('CRUNCH!', local.seat);
}

// ---------------------------------------------------------------- abilities

// Fire the current car's ability (§6.6). Called from updatePlayer on the
// F / touch-AB press edge; everything here is client-local physics — the
// server only ever sees the `ab` flag in the state sync.
function triggerAbility(scene, local, player, car) {
  const ab = car.ability;
  if (!ab || player.abilityCd > 0) return;
  player.abilityCd = ab.cd;
  player.abilityCdMax = ab.cd;
  const fx = Math.sin(player.heading);
  const fy = -Math.cos(player.heading);

  if (ab.kind === 'nitro') {
    nitroDash(scene, local, player, fx, fy);
    // the dash grants brief invulnerability (0.3 s): no crash damage, no
    // cannon damage/knockback — the blue flash marks the i-frame window
    player.abilityActive = 0.3;
  } else if (ab.kind === 'untouchable' || ab.kind === 'silk') {
    player.abilityActive = ab.dur;
    if (scene.showPopup) scene.showPopup(ab.name + '!', local.seat);
  } else if (ab.kind === 'cannon') {
    spawnProjectile(scene, local, player, fx, fy);
  }
}

// NITRO — Comet's ~96 px forward teleport. Dashes through cars and objects:
// if the landing spot overlaps a small object the car lands just past its
// far side; if it lands inside a building it backs out to just in front of
// the near edge. Map walls hard-stop the dash. The caller grants 0.3 s of
// i-frames on top of the dash.
function nitroDash(scene, local, player, fx, fy) {
  const DASH = 96;
  const min = WORLD.wall + 14;
  const maxX = WORLD.width - WORLD.wall - 14;
  const maxY = WORLD.height - WORLD.wall - 14;
  let dist = DASH;
  // wall clamp: never end inside or beyond a wall
  if (fx < -0.001) dist = Math.min(dist, Math.max(0, (player.container.x - min) / -fx));
  else if (fx > 0.001) dist = Math.min(dist, Math.max(0, (maxX - player.container.x) / fx));
  if (fy < -0.001) dist = Math.min(dist, Math.max(0, (player.container.y - min) / -fy));
  else if (fy > 0.001) dist = Math.min(dist, Math.max(0, (maxY - player.container.y) / fy));

  let ex = player.container.x + fx * dist;
  let ey = player.container.y + fy * dist;

  // small objects (parked cars, traffic, other players): land past the far side
  const objs = [];
  for (const p of scene.parked) objs.push({ x: p.x, y: p.y, r: p.radius + 6 });
  for (const t of (scene.state.multiplayer ? [] : scene.traffic)) {
    objs.push({ x: t.container.x, y: t.container.y, r: 20 });
  }
  if (scene.remotes && scene.remotes.playerList) {
    for (const rp of scene.remotes.playerList()) objs.push({ x: rp.x, y: rp.y, r: 20 });
  }
  for (const o of objs) {
    if (Math.hypot(ex - o.x, ey - o.y) < o.r + player.radius) {
      ex = o.x + fx * (o.r + player.radius + 4);
      ey = o.y + fy * (o.r + player.radius + 4);
    }
  }

  // buildings: if the landing point is inside (or deep in) one, walk back
  // along the dash line until just in front of the near edge
  for (const b of BUILDINGS) {
    const left = b.x - b.w / 2 - player.radius;
    const right = b.x + b.w / 2 + player.radius;
    const top = b.y - b.h / 2 - player.radius;
    const bottom = b.y + b.h / 2 + player.radius;
    if (ex < left || ex > right || ey < top || ey > bottom) continue;
    let t = dist;
    while (t > 0) {
      const px = player.container.x + fx * t;
      const py = player.container.y + fy * t;
      if (px < left || px > right || py < top || py > bottom) break;
      t -= 4;
    }
    ex = player.container.x + fx * Math.max(0, t);
    ey = player.container.y + fy * Math.max(0, t);
  }

  // re-clamp after the object/building adjustments
  ex = Phaser.Math.Clamp(ex, min, maxX);
  ey = Phaser.Math.Clamp(ey, min, maxY);

  if (scene.dust) {
    scene.dust.emitParticleAt(player.container.x - fx * 12, player.container.y - fy * 12, 6);
    scene.dust.emitParticleAt(ex, ey, 6);
  }
  player.container.x = ex;
  player.container.y = ey;
  if (scene.cameraFor) scene.cameraFor(local.seat).shake(60, 0.002);
  if (scene.showPopup) scene.showPopup('NITRO!', local.seat);
}

// CANNON — Ridge's projectile: 600 px/s, 240 px range or first car hit.
function spawnProjectile(scene, local, player, fx, fy) {
  const sx = player.container.x + fx * 20;
  const sy = player.container.y + fy * 20;
  const img = scene.add.circle(sx, sy, 4, 0xffa030).setDepth(9);
  scene.projectiles.push({
    img, x: sx, y: sy,
    vx: fx * 600, vy: fy * 600,
    travelled: 0, range: 240,
    owner: local,
  });
  if (scene.showPopup) scene.showPopup('CANNON!', local.seat);
}

function updateProjectiles(scene, dt) {
  const list = scene.projectiles;
  if (!list || !list.length) return;
  const min = WORLD.wall + 6;
  for (let i = list.length - 1; i >= 0; i--) {
    const pr = list[i];
    pr.x += pr.vx * dt;
    pr.y += pr.vy * dt;
    pr.travelled += Math.hypot(pr.vx, pr.vy) * dt;
    pr.img.setPosition(pr.x, pr.y);
    if (scene.flames) scene.flames.emitParticleAt(pr.x, pr.y, 1);

    let hit = pr.travelled >= pr.range;
    // first car hit: the other local seats plus remote players — AI traffic
    // is off-limits in v1 (§6.9), and the shooter never hits himself
    if (!hit) {
      for (const local of scene.locals) {
        if (local === pr.owner) continue;
        const p = local.player;
        if (Math.hypot(p.container.x - pr.x, p.container.y - pr.y) < p.radius + 6) {
          hit = true;
          break;
        }
      }
    }
    if (!hit && scene.remotes && scene.remotes.playerList) {
      for (const rp of scene.remotes.playerList()) {
        if (Math.hypot(rp.x - pr.x, rp.y - pr.y) < 20) {
          hit = true;
          break;
        }
      }
    }
    // map walls absorb the shell
    if (pr.x < min || pr.x > WORLD.width - min || pr.y < min || pr.y > WORLD.height - min) hit = true;

    if (hit) {
      pr.img.destroy();
      list.splice(i, 1);
      detonate(scene, pr.x, pr.y, pr.owner);
    }
  }
}

// The shell burst: particles now, and a relay to the server so every client
// (shooter included) applies damage/knockback to its own car — damage stays
// client-owned, the server only carries the event. The relay goes out on the
// firing seat's own net client (scene has no net of its own).
function detonate(scene, x, y, owner) {
  if (scene.blastBurst) scene.blastBurst.emitParticleAt(x, y, 20);
  const net = owner && owner.net;
  if (net && net.sendBlast) net.sendBlast(x, y);
}

// A relayed blast landed: damage + knockback for every local seat inside
// ~70 px. Boulder (untouchable) is immune to everything; Mosey (silk) takes
// the damage but never the knockback.
function applyBlast(scene, x, y, byId) {
  for (const local of scene.locals) {
    const p = local.player;
    const car = local.roster[local.current];
    if (byId && local.net && local.net.playerId === byId) continue; // shooter
    const d = Math.hypot(p.container.x - x, p.container.y - y);
    if (d > 70 + p.radius) continue;
    const active = p.abilityActive > 0;
    const kind = car.ability ? car.ability.kind : null;
    // cannon can't touch Boulder, and Comet's nitro i-frames block it too
    if (active && (kind === 'untouchable' || kind === 'nitro')) continue;
    car.damage = Math.min(1, car.damage + 0.22);
    drawScratches(p, car.damage);
    if (!(active && kind === 'silk')) {
      // small knockback impulse straight away from the blast
      let ux = 0, uy = 0;
      if (d > 1) { ux = (p.container.x - x) / d; uy = (p.container.y - y) / d; }
      p.vx += ux * 120;
      p.vy += uy * 120;
    }
    if (scene.crashBurst) scene.crashBurst.emitParticleAt(p.container.x, p.container.y, 6);
    scene.cameraFor(local.seat).shake(80, 0.004);
    if (scene.showPopup) scene.showPopup('CANNON HIT!', local.seat);
  }
}

function collideBuildings(scene, local, player) {
  // SILK RIDE / staging ghosts phase straight through buildings
  if (player.phase) return;
  const noKnock = isInvulnerable(local, player);
  for (const b of BUILDINGS) {
    const left = b.x - b.w / 2;
    const top = b.y - b.h / 2;
    const nx = Phaser.Math.Clamp(player.container.x, left, left + b.w);
    const ny = Phaser.Math.Clamp(player.container.y, top, top + b.h);
    let dx = player.container.x - nx;
    let dy = player.container.y - ny;
    let d = Math.hypot(dx, dy);
    if (d >= player.radius) continue;
    if (d === 0) { dx = 0; dy = -1; d = 1; }
    const ux = dx / d, uy = dy / d;
    const push = player.radius - d;
    player.container.x += ux * push;
    player.container.y += uy * push;
    const impact = Math.hypot(player.vx, player.vy);
    const dot = player.vx * ux + player.vy * uy;
    // UNTOUCHABLE: the car is pushed out of the wall but keeps its speed —
    // it slides along instead of bouncing off
    if (dot < 0 && !noKnock) {
      player.vx -= dot * ux * 1.3;
      player.vy -= dot * uy * 1.3;
    }
    if (impact > 90) crash(scene, local, player, impact * 0.9, nx, ny);
  }
}

// Fountain basin: circular bounce, no crash damage (§6.1). Ghost cars
// (staging fallback), silk-riders and phasing cars skip it entirely.
function collideFountain(scene, local, player) {
  if (player.phase) return;
  const noKnock = isInvulnerable(local, player);
  const dx = player.container.x - FOUNTAIN.x;
  const dy = player.container.y - FOUNTAIN.y;
  const d = Math.hypot(dx, dy);
  const rr = FOUNTAIN.r + player.radius;
  if (d >= rr || d === 0) return;
  const ux = dx / d, uy = dy / d;
  player.container.x = FOUNTAIN.x + ux * rr;
  player.container.y = FOUNTAIN.y + uy * rr;
  const dot = player.vx * ux + player.vy * uy;
  if (dot < 0 && !noKnock) {
    player.vx -= dot * ux * 1.3;
    player.vy -= dot * uy * 1.3;
  }
}

function collideCars(scene, local) {
  const player = local.player;
  // silk riders and staging ghosts phase through parked cars and traffic
  if (player.phase) return;
  const pSpeed = Math.hypot(player.vx, player.vy);

  for (const p of scene.parked) {
    const dx = player.container.x - p.x;
    const dy = player.container.y - p.y;
    const d = Math.hypot(dx, dy);
    const rr = player.radius + p.radius;
    if (d >= rr || d === 0) continue;
    const ux = dx / d, uy = dy / d;
    player.container.x += ux * (rr - d);
    player.container.y += uy * (rr - d);
    const dot = player.vx * ux + player.vy * uy;
    if (dot < 0) {
      player.vx -= dot * ux * 1.3;
      player.vy -= dot * uy * 1.3;
    }
    if (pSpeed > 100) crash(scene, local, player, pSpeed, p.x + ux * p.radius, p.y + uy * p.radius);
  }

  for (const ai of (scene.state.multiplayer ? [] : scene.traffic)) {
    const dx = player.container.x - ai.container.x;
    const dy = player.container.y - ai.container.y;
    const d = Math.hypot(dx, dy);
    const rr = player.radius + 14;
    if (d >= rr || d === 0) continue;
    const ux = dx / d, uy = dy / d;
    const push = (rr - d) / 2;
    player.container.x += ux * push;
    player.container.y += uy * push;
    ai.container.x -= ux * push;
    ai.container.y -= uy * push;

    const rel = Math.hypot(player.vx - (ai.vx || 0), player.vy - (ai.vy || 0));
    if (rel > 80) crash(scene, local, player, rel, ai.container.x + ux * 14, ai.container.y + uy * 14);
    if (ai.crashCooldown <= 0 && rel > 60) {
      ai.crashCooldown = 0.6;
      ai.damage = Math.min(1, ai.damage + Math.min(0.25, rel / 2500));
      ai.cruise = Math.max(45, ai.baseCruise * (1 - ai.damage * 0.35));
      ai.sprite.setTint(ai.damage > 0.6 ? 0xb0a090 : 0xd8c8b8);
      if (scene.showPopup) scene.showPopup('TRAFFIC HIT', local.seat);
    }
  }
}

// local-vs-local bump: both seats are real players, so they push each other
// apart immediately (the server's bump/hit relay lands on top, but the 0.45s
// crash cooldown keeps damage from double-counting)
function collideLocals(scene, locals) {
  if (locals.length < 2) return;
  const a = locals[0].player;
  const b = locals[1].player;
  // silk riders and staging ghosts phase through the other seat's car too
  if (a.phase || b.phase) return;
  const dx = b.container.x - a.container.x;
  const dy = b.container.y - a.container.y;
  const d = Math.hypot(dx, dy);
  const rr = a.radius + b.radius;
  if (d >= rr || d === 0) return;
  const ux = dx / d, uy = dy / d;
  const push = (rr - d) / 2;
  a.container.x -= ux * push;
  a.container.y -= uy * push;
  b.container.x += ux * push;
  b.container.y += uy * push;

  const rel = Math.hypot(a.vx - b.vx, a.vy - b.vy);
  if (rel > 80) {
    const ix = a.container.x + ux * a.radius;
    const iy = a.container.y + uy * a.radius;
    crash(scene, locals[0], a, rel, ix, iy);
    crash(scene, locals[1], b, rel, ix, iy);
  }
}

function clampToWorld(scene, local, player) {
  const min = WORLD.wall + 14;
  const maxX = WORLD.width - WORLD.wall - 14;
  const maxY = WORLD.height - WORLD.wall - 14;
  let impact = 0;

  if (player.container.x < min) {
    impact = Math.max(impact, -player.vx);
    player.container.x = min;
    if (player.vx < 0) player.vx = 0;
  } else if (player.container.x > maxX) {
    impact = Math.max(impact, player.vx);
    player.container.x = maxX;
    if (player.vx > 0) player.vx = 0;
  }
  if (player.container.y < min) {
    impact = Math.max(impact, -player.vy);
    player.container.y = min;
    if (player.vy < 0) player.vy = 0;
  } else if (player.container.y > maxY) {
    impact = Math.max(impact, player.vy);
    player.container.y = maxY;
    if (player.vy > 0) player.vy = 0;
  }

  if (impact > 120) crash(scene, local, player, impact, player.container.x, player.container.y);
}

// ---------------------------------------------------------------- AI traffic

function createTraffic(scene) {
  const list = [];
  for (const spawn of AI_SPAWN) {
    const container = scene.add.container(spawn.x, spawn.y).setDepth(5);
    const shadow = scene.add.ellipse(1, 3, 24, 34, 0x000000, 0.18);
    const sprite = scene.add.sprite(0, 0, spawn.key).setOrigin(0.5, 0.5);
    container.add([shadow, sprite]);
    list.push({
      container, sprite,
      key: spawn.key, name: spawn.name,
      heading: spawn.heading,
      speed: spawn.cruise * 0.8,
      vx: 0, vy: 0,
      baseCruise: spawn.cruise,
      cruise: spawn.cruise,
      wpIndex: spawn.wp,
      damage: 0,
      crashCooldown: 0,
    });
  }
  return list;
}

function wrapAngle(a) {
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}

function updateTraffic(scene, traffic, locals, dt) {
  for (let i = 0; i < traffic.length; i++) {
    const ai = traffic[i];
    const wp = AI_WAYPOINTS[ai.wpIndex];
    const dx = wp.x - ai.container.x;
    const dy = wp.y - ai.container.y;
    if (Math.hypot(dx, dy) < 60) {
      ai.wpIndex = (ai.wpIndex + 1) % AI_WAYPOINTS.length;
    }

    let diff = wrapAngle(Math.atan2(dx, -dy) - ai.heading);
    let avoid = 0;
    let slow = 1;

    const check = (ox, oy) => {
      const ddx = ox - ai.container.x;
      const ddy = oy - ai.container.y;
      const dist = Math.hypot(ddx, ddy);
      if (dist > 85 || dist < 0.01) return;
      const fx = Math.sin(ai.heading);
      const fy = -Math.cos(ai.heading);
      const ahead = ddx * fx + ddy * fy;
      if (ahead <= 0) return;
      const side = ddx * Math.cos(ai.heading) + ddy * Math.sin(ai.heading);
      avoid -= Math.sign(side || 1) * (1 - dist / 85) * 0.7;
      slow = Math.min(slow, 0.45 + dist / 120);
    };

    // AI yields to every local seat's car, not just one
    for (const local of locals) {
      check(local.player.container.x, local.player.container.y);
    }
    for (let j = 0; j < traffic.length; j++) {
      if (j !== i) check(traffic[j].container.x, traffic[j].container.y);
    }

    diff += avoid;
    ai.heading += Phaser.Math.Clamp(diff, -1.9 * dt, 1.9 * dt);

    const targetSpeed = ai.cruise * slow * (1 - ai.damage * 0.3);
    ai.speed += (targetSpeed - ai.speed) * Math.min(1, dt * 2.5);
    ai.vx = Math.sin(ai.heading) * ai.speed;
    ai.vy = -Math.cos(ai.heading) * ai.speed;
    ai.container.x += ai.vx * dt;
    ai.container.y += ai.vy * dt;
    ai.container.rotation = ai.heading;

    if (ai.crashCooldown > 0) ai.crashCooldown -= dt;
  }

  // mild AI-AI separation so they do not stack on the loop
  for (let i = 0; i < traffic.length; i++) {
    for (let j = i + 1; j < traffic.length; j++) {
      const a = traffic[i], b = traffic[j];
      const dx = b.container.x - a.container.x;
      const dy = b.container.y - a.container.y;
      const d = Math.hypot(dx, dy);
      if (d < 26 && d > 0) {
        const push = (26 - d) / 2;
        const ux = dx / d, uy = dy / d;
        a.container.x -= ux * push;
        a.container.y -= uy * push;
        b.container.x += ux * push;
        b.container.y += uy * push;

        // hard AI-vs-AI contact damages both cars
        const rel = Math.hypot(a.vx - b.vx, a.vy - b.vy);
        if (rel > 100 && (a.crashCooldown <= 0 || b.crashCooldown <= 0)) {
          const cx = (a.container.x + b.container.x) / 2;
          const cy = (a.container.y + b.container.y) / 2;
          if (scene.crashBurst) {
            scene.crashBurst.emitParticleAt(cx, cy, 10);
          }
          // the crash is audible to whichever local seat is nearest
          if (window.DustAudio && locals.length) {
            let nearest = null;
            let nd = Infinity;
            for (const local of locals) {
              const dd = Math.hypot(cx - local.player.container.x, cy - local.player.container.y);
              if (dd < nd) { nd = dd; nearest = local; }
            }
            if (nearest && nd < 700) {
              const px = cx - nearest.player.container.x;
              const py = cy - nearest.player.container.y;
              DustAudio.crash(rel, {
                carKey: a.key,
                volume: Math.max(0.08, Math.pow(1 - nd / 700, 1.5)),
                pan: Phaser.Math.Clamp(px / 380, -1, 1),
              });
            }
          }
          for (const hit of [a, b]) {
            if (hit.crashCooldown > 0) continue;
            hit.crashCooldown = 0.8;
            hit.damage = Math.min(1, hit.damage + Math.min(0.2, rel / 2600));
            hit.cruise = Math.max(45, hit.baseCruise * (1 - hit.damage * 0.35));
            hit.sprite.setTint(hit.damage > 0.6 ? 0xb0a090 : 0xd8c8b8);
          }
        }
      }
    }
  }
}

// ---------------------------------------------------------------- parked cars

function createParkedCars(scene) {
  const list = [];
  for (const p of PARKED_CARS) {
    scene.add.ellipse(p.x + 2, p.y + 3, 24, 34, 0x000000, 0.16)
      .setDepth(3).setRotation(p.rotation || 0);
    const img = scene.add.image(p.x, p.y, p.key || 'parked_car').setDepth(4);
    img.setRotation(p.rotation || 0);
    list.push({ x: p.x, y: p.y, sprite: img, radius: 14 });
  }
  return list;
}