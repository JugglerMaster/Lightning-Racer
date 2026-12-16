// js/remote.js
// Renders other players and the server-owned AI traffic.
// Snapshots arrive ~30x/second and are smoothed between updates.

// Blaze's FLIGHT arc (§9) runs 3 s; the proxy copies the local car's ramp,
// so this mirrors the dur in the car_blaze roster entry (js/cars.js)
const FLIGHT_DUR = 3;

function createRemoteManager(scene) {
  const players = new Map(); // id -> remote player entity
  const ai = new Map();      // id -> server AI entity
  // ids that belong to a local seat on this PC (1P or 2P split-screen);
  // those never render as proxies — the local car is drawn directly
  const selfIds = new Set();

  const NAME_STYLE = {
    fontFamily: 'monospace',
    fontSize: '7px',
    color: '#f5dfa0',
    backgroundColor: 'rgba(26,20,16,0.62)',
    padding: { x: 2, y: 1 },
  };

  function wrapAngle(a) {
    while (a > Math.PI) a -= Math.PI * 2;
    while (a < -Math.PI) a += Math.PI * 2;
    return a;
  }

  function setSelfIds(ids) {
    selfIds.clear();
    for (const id of ids || []) {
      if (id) selfIds.add(id);
    }
  }

  // ---------------------------------------------------------------- entities
  function makePlayer(info) {
    const container = scene.add.container(info.x, info.y).setDepth(6);
    const shadow = scene.add.ellipse(1, 3, 24, 34, 0x000000, 0.18);
    const sprite = scene.add.sprite(0, 0, info.car || 'car_comet').setOrigin(0.5, 0.5)
      .setScale(CAR_BASE_SCALE);
    container.add([shadow, sprite]);

    const tag = scene.add.text(info.x, info.y - 26, info.name || 'DRIVER', NAME_STYLE)
      .setOrigin(0.5, 1).setDepth(12);

    return {
      id: info.id,
      container, shadow, sprite, tag,
      x: info.x, y: info.y, heading: info.heading || 0,
      tx: info.x, ty: info.y, th: info.heading || 0,
      name: info.name || 'DRIVER',
      car: info.car || 'car_comet',
      // network particles (§5 of PLAN.md): relayed cosmetic state + emission
      // timers; snapTimer suppresses effects right after a respawn teleport
      sk: false, dmg: 0, ab: false,
      // airborne flag (§6.4 ramp launch + §9 flight): the state sync's `fly`
      // bit — any car can be up there, not just Blaze
      fly: false,
      dustTimer: 0, skidTimer: 0, smokeTimer: 0, snapTimer: 0,
      // DANCE (§14): the red roof lamp — lazy created on the first dance,
      // shown only while the mode is up (the update loop flips it at 4 Hz)
      light: null,
      // GUST cloud line (§7): the baked 44x128 cloud riding a remote
      // Sparkle's nose — lazy created on the first gusting window, shown
      // only while the ab flag is up (mirrors the local car in cars.js)
      gustCloud: null,
      // CHARGE (§6.6): the dump-truck scoop blade riding a remote Boulder's
      // nose — the gold tint alone reads too subtle on the tan body against
      // sand, so the proxy carries the same blade the local car shows
      scoop: null,
      // FLIGHT (§9 + §6.4 ramp): seconds flown on the proxy's own copy of
      // the flight arc — the `fly` flag only marks the window, the proxy
      // runs the ramp (0.4 s climb, cruise, 0.4 s settle, scaled to the
      // car's own flight duration)
      flightT: 0,
    };
  }

  function destroyPlayer(entity) {
    entity.container.destroy();
    entity.tag.destroy();
    players.delete(entity.id);
  }

  function makeAi(info) {
    const container = scene.add.container(info.x, info.y).setDepth(5);
    const shadow = scene.add.ellipse(1, 3, 24, 34, 0x000000, 0.18);
    const sprite = scene.add.sprite(0, 0, info.key || 'ai_comet').setOrigin(0.5, 0.5)
      .setScale(CAR_BASE_SCALE);
    container.add([shadow, sprite]);
    return {
      id: info.id,
      container, shadow, sprite,
      x: info.x, y: info.y, heading: info.heading || 0,
      tx: info.x, ty: info.y, th: info.heading || 0,
      key: info.key || 'ai_comet',
      damage: info.damage || 0,
      smokeTimer: 0, snapTimer: 0,
    };
  }

  function destroyAi(entity) {
    entity.container.destroy();
    ai.delete(entity.id);
  }

  // ---------------------------------------------------------------- snapshot
  // §13: stereo placement for a remote car's ability sound — the same
  // falloff as relayed crashes (radius 700 around seat 0, pan span ±380 px).
  // Uses the snapshot's target position, not the smoothed render position,
  // so the sound lands the same frame as the tint.
  function abilityOpts(entity) {
    const ref = scene.locals && scene.locals[0];
    if (!ref || !ref.player) return null;
    const dx = entity.tx - ref.player.container.x;
    const dy = entity.ty - ref.player.container.y;
    const distance = Math.hypot(dx, dy);
    const radius = 700;
    if (distance > radius) return null;
    return {
      volume: Math.max(0.08, Math.pow(1 - distance / radius, 1.5)),
      pan: Math.max(-1, Math.min(1, dx / 380)),
    };
  }

  // ability glow colours (§6.6): Boulder gold, Sparkle lavender, Blaze pale
  // orange, everyone else (Mosey's silk, Comet's nitro) soft blue. Shared by
  // the ab edge below and the fly landing restore
  function abilityTint(carKey) {
    return carKey === 'car_boulder' ? 0xffd24a
      : carKey === 'car_sparkle' ? 0xd9b8ff
        : carKey === 'car_blaze' ? 0xffb37a
          : 0x9adcf0;
  }

  function applyPlayer(info) {
    if (!info || typeof info.id !== 'string' || selfIds.has(info.id)) return;
    const nx = Number(info.x);
    const ny = Number(info.y);
    if (!Number.isFinite(nx) || !Number.isFinite(ny)) return;

    let entity = players.get(info.id);
    if (!entity) {
      entity = makePlayer({ ...info, x: nx, y: ny });
      players.set(info.id, entity);
    }

    if (info.name && info.name !== entity.name) {
      entity.name = info.name;
      entity.tag.setText(info.name);
    }
    const car = info.car || info.key;
    if (car && car !== entity.car) {
      entity.car = car;
      entity.sprite.setTexture(car);
    }

    // a huge jump means a respawn/reconnect: snap instead of sliding
    if (Math.hypot(nx - entity.x, ny - entity.y) > 400) {
      entity.x = nx;
      entity.y = ny;
      entity.heading = Number(info.heading) || 0;
      entity.snapTimer = 0.3; // no effect plume at the spawn point
    }
    entity.tx = nx;
    entity.ty = ny;
    entity.th = Number(info.heading) || 0;
    entity.sk = !!info.sk;
    entity.dmg = Number(info.dmg) || 0;

    // ability glow (§6.6): the state sync carries the `ab` flag — Boulder
    // glows gold while charging, Sparkle lavender while gusting, Blaze pale
    // orange while flying, Mosey blue while silk riding (and Comet flashes
    // blue through his 0.3 s nitro i-frames)
    const abOn = !!info.ab;
    if (abOn !== entity.ab) {
      entity.ab = abOn;
      if (abOn) {
        entity.sprite.setTint(abilityTint(entity.car));
        // a remote Blaze takeoff starts the proxy's own copy of the 3 s arc
        if (entity.car === 'car_blaze') entity.flightT = 0;
        // §13: remote ability fire sounds, placed like crashes. Ridge's
        // cannon is deliberately silent here — its fire crack comes from
        // the 'shot' relay (onNetShot), so the two never double up
        if (window.DustAudio && entity.car !== 'car_ridge') {
          const opts = abilityOpts(entity);
          if (opts) {
            if (entity.car === 'car_boulder') DustAudio.rumble(opts);
            else if (entity.car === 'car_mosey') DustAudio.shimmer(opts);
            else DustAudio.whoosh(opts); // comet nitro, sparkle gust, blaze flight
          }
        }
      } else {
        entity.sprite.clearTint();
      }
    }
    // Mosey's silk ride (§6.6, taken to its end in §25) makes the remote car
    // fully invisible for everyone else: alpha 0 hides sprite and shadow
    // together, and the floating name tag goes too — no ghost shape, no
    // floating name over empty sand. The blue glow tint and the shimmer fire
    // sound stay (the tint sits under the zero alpha; the sound still
    // announces him). His own seat still renders the softer local 0.45 silk.
    const silkGhost = abOn && entity.car === 'car_mosey';
    entity.container.setAlpha(silkGhost ? 0 : 1);
    entity.tag.setVisible(!silkGhost);

    // airborne flag (§6.4 ramp launch + §9 flight): the state sync carries
    // the `fly` bit — any car can be up there, not just Blaze. A ramp-launch
    // proxy wears the same pale orange as the local flier (unless an ability
    // is already tinting it — the ability glow wins, as in cars.js) and the
    // whoosh marks the launch. Blaze's ability flight already whooshed on
    // its own ab edge above, so the two never double up
    const flyOn = !!info.fly;
    if (flyOn !== entity.fly) {
      entity.fly = flyOn;
      if (flyOn) {
        entity.flightT = 0; // start the proxy's own copy of the flight arc
        if (!(abOn && entity.car === 'car_blaze')) {
          if (!entity.ab) entity.sprite.setTint(0xffb37a);
          if (window.DustAudio) {
            const opts = abilityOpts(entity);
            if (opts) DustAudio.whoosh(opts);
          }
        }
      } else if (entity.ab) {
        // back on the ground with an ability still up (silk under a ramp
        // flight, say): restore its glow
        entity.sprite.setTint(abilityTint(entity.car));
      }
    }
  }

  function applyAi(info) {
    if (!info || typeof info.id !== 'string') return;
    const nx = Number(info.x);
    const ny = Number(info.y);
    if (!Number.isFinite(nx) || !Number.isFinite(ny)) return;

    let entity = ai.get(info.id);
    if (!entity) {
      entity = makeAi({ ...info, x: nx, y: ny });
      ai.set(info.id, entity);
    }

    if (info.key && info.key !== entity.key) {
      entity.key = info.key;
      entity.sprite.setTexture(info.key);
    }

    if (Math.hypot(nx - entity.x, ny - entity.y) > 400) {
      entity.x = nx;
      entity.y = ny;
      entity.heading = Number(info.heading) || 0;
      entity.snapTimer = 0.3;
    }
    entity.tx = nx;
    entity.ty = ny;
    entity.th = Number(info.heading) || 0;

    entity.damage = Number(info.damage) || 0;
    if (entity.damage > 0.6) entity.sprite.setTint(0xb0a090);
    else if (entity.damage > 0.25) entity.sprite.setTint(0xd8c8b8);
    else entity.sprite.clearTint();
  }

  // every player row from the latest snapshot, including the local seats'
  // own ids (skipped for rendering above) — the HUD reads pos / lap / gate /
  // fin for its own car out of here (§6.4)
  const latest = new Map();

  function syncPlayers(list) {
    const seen = new Set();
    for (const info of list || []) {
      if (!info || typeof info.id !== 'string') continue;
      latest.set(info.id, info);
      if (selfIds.has(info.id)) continue;
      seen.add(info.id);
      applyPlayer(info);
    }
    // never destroy a local seat's proxy-free id here — the snapshot loop
    // only removes ids it has actually seen in this pass
    for (const [id, entity] of players) {
      if (!seen.has(id) && !selfIds.has(id)) destroyPlayer(entity);
    }
    for (const id of [...latest.keys()]) {
      if (!seen.has(id) && !selfIds.has(id)) latest.delete(id);
    }
  }

  function syncAi(list) {
    const seen = new Set();
    for (const info of list || []) {
      if (!info) continue;
      seen.add(info.id);
      applyAi(info);
    }
    for (const [id, entity] of ai) {
      if (!seen.has(id)) destroyAi(entity);
    }
  }

  // ---------------------------------------------------------------- effects

  function rearOffset(entity) {
    // 15 px behind the car — the same offsets carEffects() uses in cars.js
    return [
      entity.x - Math.sin(entity.heading) * 15,
      entity.y + Math.cos(entity.heading) * 15,
    ];
  }

  function playerEffects(entity, dt) {
    if (entity.snapTimer > 0) return;
    // skid: dust puffs + tyre marks, mirroring the local car's effects
    if (entity.sk) {
      entity.dustTimer -= dt;
      if (entity.dustTimer <= 0 && scene.dust) {
        entity.dustTimer = 0.05;
        const [sx, sy] = rearOffset(entity);
        scene.dust.emitParticleAt(sx, sy, 1);
      }
      entity.skidTimer -= dt;
      if (entity.skidTimer <= 0) {
        // half the local 0.035 s rate: the 260-mark cap is shared with
        // local cars, and remote trails shouldn't evict their own marks
        entity.skidTimer = 0.1;
        const bx = -Math.sin(entity.heading);
        const by = Math.cos(entity.heading);
        const rx = Math.cos(entity.heading);
        const ry = Math.sin(entity.heading);
        for (const side of [-1, 1]) {
          const mark = scene.add
            .image(entity.x + bx * 12 + rx * 7 * side, entity.y + by * 12 + ry * 7 * side, 'skid')
            .setDepth(1).setAlpha(0.5).setRotation(entity.heading);
          scene.skids.push(mark);
        }
        while (scene.skids.length > 260) scene.skids.shift().destroy();
      }
    }
    // damage smoke: same ramp as the local car — thin wisp past 25%,
    // thick plume by 100%
    if (entity.dmg > 0.25) {
      entity.smokeTimer -= dt;
      if (entity.smokeTimer <= 0 && scene.damageSmoke) {
        const t = Math.min(1, (entity.dmg - 0.25) / 0.75);
        entity.smokeTimer = 0.32 - 0.2 * t;
        const [sx, sy] = rearOffset(entity);
        scene.damageSmoke.emitParticleAt(sx, sy, 1 + Math.round(t * 3));
      }
    }
  }

  function aiEffects(entity, dt) {
    if (entity.snapTimer > 0) return;
    // traffic damage is server-authoritative and already tints the sprite;
    // damaged traffic smokes too (traffic always cruises, so no
    // speed gate is needed)
    if (entity.damage > 0.25) {
      entity.smokeTimer -= dt;
      if (entity.smokeTimer <= 0 && scene.damageSmoke) {
        const t = Math.min(1, (entity.damage - 0.25) / 0.75);
        entity.smokeTimer = 0.32 - 0.2 * t;
        const [sx, sy] = rearOffset(entity);
        scene.damageSmoke.emitParticleAt(sx, sy, 1 + Math.round(t * 3));
      }
    }
  }

  // ---------------------------------------------------------------- update
  function step(entity, k) {
    const dx = entity.tx - entity.x;
    const dy = entity.ty - entity.y;
    if (Math.hypot(dx, dy) > 400) {
      entity.x = entity.tx;
      entity.y = entity.ty;
      entity.snapTimer = 0.3;
    } else {
      entity.x += dx * k;
      entity.y += dy * k;
    }
    entity.heading += wrapAngle(entity.th - entity.heading) * k;
    entity.container.x = entity.x;
    entity.container.y = entity.y;
    entity.container.rotation = entity.heading;
  }

  function update(dt) {
    const k = 1 - Math.exp(-dt * 18);
    for (const entity of players.values()) {
      step(entity, k);
      // GUST cloud line (§7): a remote Sparkle with the window up rides the
      // same baked cloud the local car shows — under the sprite, above the
      // shadow — and it's gone the instant the ab flag drops. The proxy is
      // never pushed by this tab: the victim's own tab (or the server's AI
      // push) moves them and the result arrives in a snapshot
      if (entity.ab && entity.car === 'car_sparkle') {
        if (!entity.gustCloud && scene.textures.exists('gust_cloud')) {
          entity.gustCloud = scene.add.image(0, -64, 'gust_cloud');
          entity.container.addAt(entity.gustCloud, 1); // between shadow and sprite
        }
        if (entity.gustCloud) {
          entity.gustCloud.setVisible(true);
          entity.gustCloud.setScale(
            CAR_BASE_SCALE * (1 + Math.sin(scene.state.elapsed * 9) * 0.05), CAR_BASE_SCALE);
          entity.gustCloud.setAlpha(0.85);
        }
      } else if (entity.gustCloud) {
        entity.gustCloud.setVisible(false);
      }
      // CHARGE (§6.6): a remote Boulder carries the same nose scoop the
      // local car shows (cars.js drawScoop) — over the sprite, gone the
      // instant the ab flag drops
      if (entity.ab && entity.car === 'car_boulder') {
        if (!entity.scoop) {
          entity.scoop = scene.add.graphics();
          drawScoop(entity.scoop);
          entity.container.add(entity.scoop);
        }
        entity.scoop.setVisible(true);
      } else if (entity.scoop && entity.scoop.visible) {
        entity.scoop.setVisible(false);
      }
      // FLIGHT (§9 + §6.4 ramp): a remote car with the `fly` bit up rides its
      // own copy of the flight arc — flightT drives the same scale/shadow
      // ramp the local car uses, scaled to the car's own flight duration
      // (Blaze's 3 s ability arc, everyone else's 1.5 s ramp launch: climb,
      // cruise, settle)
      if (entity.fly) {
        const dur = entity.car === 'car_blaze' ? FLIGHT_DUR : RAMPS_FLY_DUR;
        entity.flightT = Math.min(entity.flightT + dt, dur);
        const t = entity.flightT;
        const climb = Math.min(0.4, dur * 0.25);
        const lift = t < climb ? t / climb
          : t < dur - climb ? 1
            : Math.max(0, (dur - t) / climb);
        entity.sprite.setScale(CAR_BASE_SCALE * (1 + 0.25 * lift));
        // FLIGHT wings (§9): the baked wing pair rides the Blaze proxy too —
        // same lazy image + span-pulsing flap as the local car, gone the
        // instant the arc ends. Blaze-only: a ramp launch is a jump, not a
        // flight ability
        if (entity.car === 'car_blaze') {
          if (!entity.wings && scene.textures.exists('blaze_wings')) {
            entity.wings = scene.add.image(0, 0, 'blaze_wings');
            entity.container.addAt(entity.wings, 1); // between shadow and sprite
          }
          if (entity.wings) {
            entity.wings.setVisible(true);
            entity.wings.setScale(
              CAR_BASE_SCALE * (1 + Math.sin(scene.state.elapsed * 13) * 0.05), CAR_BASE_SCALE);
          }
        }
        // shadow detaches with a fixed world-space offset (the proxy's
        // default alpha is 0.18, not the locals' 0.20)
        const th = entity.container.rotation;
        const cos = Math.cos(th), sin = Math.sin(th);
        const wx = 1 + lift * 9;
        const wy = 3 + lift * 13;
        entity.shadow.rotation = -th;
        entity.shadow.x = wx * cos + wy * sin;
        entity.shadow.y = -wx * sin + wy * cos;
        entity.shadow.setScale(1 - lift * 0.35);
        entity.shadow.setAlpha(0.18 * (1 - lift * 0.65));
      } else if (entity.sprite.scale !== CAR_BASE_SCALE || entity.shadow.alpha !== 0.18 || entity.wings) {
        entity.sprite.setScale(CAR_BASE_SCALE);
        entity.shadow.rotation = 0;
        entity.shadow.x = 1;
        entity.shadow.y = 3;
        entity.shadow.setScale(1);
        entity.shadow.setAlpha(0.18);
        if (entity.wings) entity.wings.setVisible(false);
      }
      entity.tag.x = entity.x;
      entity.tag.y = entity.y - 26;
      if (entity.snapTimer > 0) entity.snapTimer -= dt;
      playerEffects(entity, dt);
    }
    for (const entity of ai.values()) {
      step(entity, k);
      if (entity.snapTimer > 0) entity.snapTimer -= dt;
      aiEffects(entity, dt);
    }
  }

  // ---------------------------------------------------------------- queries
  function playerDots() {
    return [...players.values()].map((p) => ({ x: p.x, y: p.y }));
  }

  // full remote-player list for ability hit detection (cannon shells,
  // nitro end-point resolution) — ids and names included so callers can
  // skip self and show who is who (tag banner, race results)
  function playerList() {
    return [...players.values()].map((p) => ({ id: p.id, x: p.x, y: p.y, name: p.name }));
  }

  // DANCE (§14): a 5-ray disco rig mounted exactly above every remote car.
  // World-space (not a child of the rotated car container) so it stays
  // directly above the car on screen and spins in world space. Five rays,
  // each 2x a car length, pulse (grow/dim) with the 124 BPM beat.
  function danceLights(on, t) {
    const beat = t * (124 / 60);
    const pulse = on ? Math.pow(1 - (beat % 1), 1.35) : 0;   // sharp hit, smooth decay
    for (const entity of players.values()) {
      if (on && !entity.danceRig) {
        const rig = scene.add.container(0, 0).setDepth(13);
        rig.rays = [];
        rig.cores = [];
        for (let i = 0; i < 5; i++) {
          const a = (i / 5) * Math.PI * 2;
          const len = CAR_LEN * 2; // twice a regular car length
          const x2 = Math.sin(a) * len;
          const y2 = -Math.cos(a) * len;
          const ray = scene.add.line(0, 0, 0, 0, x2, y2, 0xffe066, 0.85)
            .setOrigin(0, 0).setLineWidth(3, 1).setBlendMode(Phaser.BlendModes.ADD);
          const core = scene.add.circle(x2 * 0.22, y2 * 0.22, 3, 0xffffff, 1)
            .setBlendMode(Phaser.BlendModes.ADD);
          rig.add([ray, core]);
          rig.rays.push(ray);
          rig.cores.push(core);
        }
        entity.danceRig = rig;
      }
      const rig = entity.danceRig;
      if (!rig) continue;
      // §25: a silk-riding Mosey is invisible to everyone else — no disco rig
      // floating above a car nobody can see
      const ghost = entity.ab && entity.car === 'car_mosey';
      rig.setPosition(entity.container.x, entity.container.y - 22);
      rig.setVisible(on && !ghost);
      if (!on || ghost) continue;
      rig.rotation = t * 2.4; // spin the whole rig
      const len = CAR_LEN * 2 * (0.45 + pulse * 0.65);
      const alpha = 0.15 + pulse * 0.75;
      for (let i = 0; i < rig.rays.length; i++) {
        const a = (i / 5) * Math.PI * 2;
        const x2 = Math.sin(a) * len;
        const y2 = -Math.cos(a) * len;
        const hue = ((beat * 0.18) + i / 5) % 1;
        const tint = Phaser.Display.Color.HSLToColor(hue, 0.95, 0.68).color;
        rig.rays[i].setTo(0, 0, x2, y2).setAlpha(alpha).setStrokeStyle(2.5 + pulse * 2.5, tint, 1);
        rig.cores[i].setPosition(x2 * 0.2, y2 * 0.2).setAlpha(0.25 + pulse * 0.75).setFillStyle(tint, 1);
      }
    }
  }

  // DANCE (§14): every remote car's position for the lamp sweep in
  // main.js — local seats are appended by the caller
  function danceList() {
    return [...players.values()].map((p) => ({ x: p.container.x, y: p.container.y }));
  }

  function aiDots() {
    return [...ai.values()].map((a) => ({ x: a.x, y: a.y }));
  }

  // Collision feed for the local client's own push-out in multiplayer: the
  // server owns these positions, but the local car is authoritative for its
  // own reported position, so collideCars pushes the local car out of these
  // boxes instead of reporting a penetrating one (see cars.js collideCars)
  function aiBoxes() {
    return [...ai.values()].map((a) => ({
      x: a.x, y: a.y, heading: a.heading, key: a.key,
    }));
  }

  function playerBoxes() {
    return [...players.values()].map((p) => ({
      x: p.x, y: p.y, heading: p.heading, key: p.car,
      // phasing ability active (SILK RIDE / FLIGHT) or airborne on a ramp
      // launch (§6.4) — other clients must not push themselves out of a
      // phasing car the same way the server skips it
      phasing: !!(p.ab && (p.car === 'car_mosey' || p.car === 'car_blaze'))
        || !!p.fly,
    }));
  }

  // GUST sources (§7): every remote Sparkle with the ability window up —
  // cars.js updateGustWind derives the wind corridor from these, so the
  // push stays in sync without any relayed gust event
  function gustList() {
    const out = [];
    for (const entity of players.values()) {
      if (entity.ab && entity.car === 'car_sparkle') {
        out.push({ id: entity.id, x: entity.x, y: entity.y, heading: entity.heading });
      }
    }
    return out;
  }

  function clear() {
    for (const entity of [...players.values()]) destroyPlayer(entity);
    for (const entity of [...ai.values()]) destroyAi(entity);
  }

  function applyWelcome(msg) {
    syncPlayers(msg.players);
    syncAi(msg.ai);
  }

  function applySnapshot(msg) {
    syncPlayers(msg.players);
    syncAi(msg.ai);
  }

  return {
    update,
    applyWelcome,
    applySnapshot,
    setSelfIds,
    playerDots,
    playerList,
    row: (id) => (id ? latest.get(id) || null : null),
    // every snapshot row's id, local seats included — the HUD standings
    // roster (§37) reads pos/lap/fin out of row(id) for all of them
    playerIds: () => [...latest.keys()],
    aiDots,
    aiBoxes,
    playerBoxes,
    gustList,
    danceLights,
    danceList,
    clear,
    get playerCount() { return players.size; },
    get aiCount() { return ai.size; },
  };
}
