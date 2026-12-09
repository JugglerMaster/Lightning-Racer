// js/remote.js
// Renders other players and the server-owned AI traffic.
// Snapshots arrive ~30x/second and are smoothed between updates.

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
    const sprite = scene.add.sprite(0, 0, info.car || 'car_comet').setOrigin(0.5, 0.5);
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
      dustTimer: 0, skidTimer: 0, smokeTimer: 0, snapTimer: 0,
      // GUST push (§7): decaying position impulse from a relayed gust —
      // a visual prediction until the victim's own pushed position arrives
      // in a snapshot (mirrors the locals' gkx/gky in cars.js)
      gkx: 0, gky: 0,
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
    const sprite = scene.add.sprite(0, 0, info.key || 'ai_comet').setOrigin(0.5, 0.5);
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
    // glows gold while charging, Sparkle lavender while gusting, Mosey blue
    // while silk riding (and Comet flashes blue through his 0.3 s nitro
    // i-frames)
    const abOn = !!info.ab;
    if (abOn !== entity.ab) {
      entity.ab = abOn;
      if (abOn) {
        entity.sprite.setTint(
          entity.car === 'car_boulder' ? 0xffd24a
            : entity.car === 'car_sparkle' ? 0xd9b8ff
              : 0x9adcf0
        );
      } else {
        entity.sprite.clearTint();
      }
    }
    // Mosey's silk ride (§6.6) makes the remote car see-through too, matching
    // the local treatment in cars.js
    entity.container.setAlpha(abOn && entity.car === 'car_mosey' ? 0.45 : 1);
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
      // GUST push (§7): a relayed gust shoves the proxy sideways at the
      // position level — the same decaying impulse the locals take — until
      // the victim's own pushed position arrives in a snapshot
      if (entity.gkx || entity.gky) {
        entity.x += entity.gkx * dt;
        entity.y += entity.gky * dt;
        entity.container.x = entity.x;
        entity.container.y = entity.y;
        const decay = Math.exp(-3.5 * dt);
        entity.gkx *= decay;
        entity.gky *= decay;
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

  function aiDots() {
    return [...ai.values()].map((a) => ({ x: a.x, y: a.y }));
  }

  // GUST push (§7): nudge remote proxies with the same lateral-away impulse
  // applyGust in cars.js gives the locals — mirrors its 110 px reach,
  // forward cone, proximity scale and 0.4x forward component. The shooter's
  // own proxy is skipped: a car never pushes itself.
  function pushFromGust(x, y, hx, hy, byId) {
    const rx = -hy;
    const ry = hx;
    for (const entity of players.values()) {
      if (byId && entity.id === byId) continue;
      const relx = entity.x - x;
      const rely = entity.y - y;
      const d = Math.hypot(relx, rely);
      if (d > 110 + 14) continue;
      const fwd = relx * hx + rely * hy;
      if (fwd <= 0) continue;
      const scale = Math.max(0, 1 - d / 110);
      const lat = relx * rx + rely * ry;
      const side = lat >= 0 ? 1 : -1;
      const push = 180 * scale;
      entity.gkx = (entity.gkx || 0) + side * rx * push + hx * push * 0.4;
      entity.gky = (entity.gky || 0) + side * ry * push + hy * push * 0.4;
    }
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
    aiDots,
    pushFromGust,
    clear,
    get playerCount() { return players.size; },
    get aiCount() { return ai.size; },
  };
}
