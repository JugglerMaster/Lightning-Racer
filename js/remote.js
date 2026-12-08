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
    }
    entity.tx = nx;
    entity.ty = ny;
    entity.th = Number(info.heading) || 0;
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
    }
    entity.tx = nx;
    entity.ty = ny;
    entity.th = Number(info.heading) || 0;

    entity.damage = Number(info.damage) || 0;
    if (entity.damage > 0.6) entity.sprite.setTint(0xb0a090);
    else if (entity.damage > 0.25) entity.sprite.setTint(0xd8c8b8);
    else entity.sprite.clearTint();
  }

  function syncPlayers(list) {
    const seen = new Set();
    for (const info of list || []) {
      if (!info || selfIds.has(info.id)) continue;
      seen.add(info.id);
      applyPlayer(info);
    }
    // never destroy a local seat's proxy-free id here — the snapshot loop
    // only removes ids it has actually seen in this pass
    for (const [id, entity] of players) {
      if (!seen.has(id) && !selfIds.has(id)) destroyPlayer(entity);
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

  // ---------------------------------------------------------------- update
  function step(entity, k) {
    const dx = entity.tx - entity.x;
    const dy = entity.ty - entity.y;
    if (Math.hypot(dx, dy) > 400) {
      entity.x = entity.tx;
      entity.y = entity.ty;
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
      entity.tag.x = entity.x;
      entity.tag.y = entity.y - 26;
    }
    for (const entity of ai.values()) step(entity, k);
  }

  // ---------------------------------------------------------------- queries
  function playerDots() {
    return [...players.values()].map((p) => ({ x: p.x, y: p.y }));
  }

  function aiDots() {
    return [...ai.values()].map((a) => ({ x: a.x, y: a.y }));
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
    aiDots,
    clear,
    get playerCount() { return players.size; },
    get aiCount() { return ai.size; },
  };
}
