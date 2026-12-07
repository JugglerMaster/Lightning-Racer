// js/cars.js
// Player car, AI traffic, parked cars, fuel/damage state.
// Heading: 0 = pointing up (screen -y), positive turns clockwise.
// Speeds are pixels/second.

const ROSTER = [
  {
    key: 'car_comet', name: 'Comet', color: '#e05a48',
    blurb: 'fast · fragile · thirsty',
    maxSpeed: 350, accel: 300, grip: 7.5, turn: 3.3,
    fuelDrain: 0.0070, damageMult: 1.25, sandSpeed: 0.55, sandGrip: 0.42,
  },
  {
    key: 'car_boulder', name: 'Boulder', color: '#d8b98a',
    blurb: 'slow · tough · low fuel',
    maxSpeed: 250, accel: 200, grip: 10.0, turn: 2.3,
    fuelDrain: 0.0085, damageMult: 0.50, sandSpeed: 0.68, sandGrip: 0.62,
  },
  {
    key: 'car_mosey', name: 'Mosey', color: '#7fa8bd',
    blurb: 'balanced · sips fuel',
    maxSpeed: 300, accel: 245, grip: 9.0, turn: 2.7,
    fuelDrain: 0.0042, damageMult: 1.00, sandSpeed: 0.60, sandGrip: 0.50,
  },
  {
    key: 'car_ridge', name: 'Ridge', color: '#82b866',
    blurb: 'jeep · owns the sand',
    maxSpeed: 310, accel: 250, grip: 8.0, turn: 2.9,
    fuelDrain: 0.0052, damageMult: 0.80, sandSpeed: 0.95, sandGrip: 0.95,
  },
];

function createGameState() {
  return {
    roster: ROSTER.map((c) => ({
      key: c.key, name: c.name, color: c.color, blurb: c.blurb,
      maxSpeed: c.maxSpeed, accel: c.accel, grip: c.grip, turn: c.turn,
      fuelDrain: c.fuelDrain, damageMult: c.damageMult,
      sandSpeed: c.sandSpeed, sandGrip: c.sandGrip,
      fuel: 1.0, damage: 0,
    })),
    current: 0,
    mode: 'title',
    lastLocation: null,
    garageHintShown: false,
    elapsed: 0,
    multiplayer: false,
    netJoinedOnce: false,
  };
}

// ---------------------------------------------------------------- player car

function createPlayer(scene, state) {
  const car = state.roster[state.current];
  const container = scene.add.container(500, 400).setDepth(10);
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
  };
  drawScratches(player, 0);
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

function switchCar(scene, player, state, index) {
  if (index === state.current || index < 0 || index >= state.roster.length) return false;
  state.current = index;
  const car = state.roster[index];
  player.sprite.setTexture(car.key);
  player.sprite.clearTint();
  player.scratchLevel = -1;
  drawScratches(player, car.damage);
  player.outOfFuelShown = false;
  player.towTimer = 0;
  if (window.DustAudio) DustAudio.setCar(car.key);
  return true;
}

function updatePlayer(scene, player, state, dt, keys) {
  const car = state.roster[state.current];
  const terrain = terrainAt(player.container.x, player.container.y);
  const noFuel = car.fuel <= 0;

  const throttle = (keys.UP.isDown ? 1 : 0) + (keys.DOWN.isDown ? -1 : 0);
  const steer = (keys.RIGHT.isDown ? 1 : 0) + (keys.LEFT.isDown ? -1 : 0);
  const handbrake = keys.SPACE.isDown;

  let maxSpeed = car.maxSpeed;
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
  player.effectiveMaxSpeed = maxSpeed;
  grip *= 1 - dmg * 0.28;

  const fx = Math.sin(player.heading);
  const fy = -Math.cos(player.heading);
  const rx = Math.cos(player.heading);
  const ry = Math.sin(player.heading);

  let fwd = player.vx * fx + player.vy * fy;
  let lat = player.vx * rx + player.vy * ry;

  if (!noFuel && throttle > 0) {
    fwd += car.accel * (1 - dmg * 0.35) * dt;
  } else if (!noFuel && throttle < 0) {
    if (fwd > 15) fwd -= car.accel * 1.6 * dt;
    else fwd -= car.accel * 0.55 * dt;
  }

  // rolling drag (harsher in sand, light drag on the handbrake so drifts carry)
  let drag = handbrake ? 1.2 : terrain === 'sand' ? 1.0 : 0.55;
  if (noFuel) drag += 1.6;
  fwd *= Math.exp(-drag * dt);
  if (fwd > maxSpeed) fwd = maxSpeed;
  if (fwd < -maxSpeed * 0.45) fwd = -maxSpeed * 0.45;
  if (noFuel && Math.abs(fwd) < 5) fwd = 0;

  // lateral grip: low grip = slide
  const gripUse = handbrake ? grip * 0.10 : grip;
  lat *= Math.exp(-gripUse * dt);

  const speedAbs = Math.abs(fwd);
  if (speedAbs > 3) {
    const dir = fwd >= 0 ? 1 : -1;
    player.heading += steer * car.turn * Math.min(1, speedAbs / 90) * dir * dt;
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
    if (scene.showPopup) scene.showPopup('OUT OF FUEL — coast to the gas station');
    scene.cameras.main.shake(140, 0.003);
  }
  if (car.fuel > 0.02) player.outOfFuelShown = false;

  if (player.crashCooldown > 0) player.crashCooldown -= dt;

  collideBuildings(scene, player, state);
  collideCars(scene, player, state);
  clampToWorld(scene, player, state);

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

function crash(scene, state, player, impact, ix, iy) {
  if (player.crashCooldown > 0) return;
  player.crashCooldown = 0.45;
  const car = state.roster[state.current];
  if (window.DustAudio) DustAudio.crash(impact, { carKey: car.key });
  const dmg = Math.min(0.22, (impact / 2000) * car.damageMult);
  if (dmg < 0.005) return;
  car.damage = Math.min(1, car.damage + dmg);
  drawScratches(player, car.damage);
  const cx = ix === undefined ? player.container.x : ix;
  const cy = iy === undefined ? player.container.y : iy;
  if (scene.crashBurst) scene.crashBurst.emitParticleAt(cx, cy, 10);
  scene.cameras.main.shake(90, Math.min(0.008, 0.002 + dmg * 0.03));
  if (dmg > 0.05 && scene.showPopup) scene.showPopup('CRUNCH!');
}

function collideBuildings(scene, player, state) {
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
    if (dot < 0) {
      player.vx -= dot * ux * 1.3;
      player.vy -= dot * uy * 1.3;
    }
    if (impact > 90) crash(scene, state, player, impact * 0.9, nx, ny);
  }
}

function collideCars(scene, player, state) {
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
    if (pSpeed > 100) crash(scene, state, player, pSpeed, p.x + ux * p.radius, p.y + uy * p.radius);
  }

  for (const ai of (state.multiplayer ? [] : scene.traffic)) {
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
    if (rel > 80) crash(scene, state, player, rel, ai.container.x + ux * 14, ai.container.y + uy * 14);
    if (ai.crashCooldown <= 0 && rel > 60) {
      ai.crashCooldown = 0.6;
      ai.damage = Math.min(1, ai.damage + Math.min(0.25, rel / 2500));
      ai.cruise = Math.max(45, ai.baseCruise * (1 - ai.damage * 0.35));
      ai.sprite.setTint(ai.damage > 0.6 ? 0xb0a090 : 0xd8c8b8);
      if (scene.showPopup) scene.showPopup('TRAFFIC HIT');
    }
  }
}

function clampToWorld(scene, player, state) {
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

  if (impact > 120) crash(scene, state, player, impact, player.container.x, player.container.y);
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

function updateTraffic(scene, traffic, player, dt) {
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

    check(player.container.x, player.container.y);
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
          if (window.DustAudio && scene.player) {
            const dx = cx - scene.player.container.x;
            const dy = cy - scene.player.container.y;
            const dist = Math.hypot(dx, dy);
            if (dist < 700) {
              DustAudio.crash(rel, {
                carKey: a.key,
                volume: Math.max(0.08, Math.pow(1 - dist / 700, 1.5)),
                pan: Phaser.Math.Clamp(dx / 380, -1, 1),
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
