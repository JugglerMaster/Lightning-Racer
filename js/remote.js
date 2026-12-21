// js/remote.js
// Renders the world from server snapshots: remote players, server-owned AI
// traffic, cannon shells — AND, since §50, every local seat's own car. The
// server is the sole simulation authority: there is no local prediction, so
// each seat's container is driven by its own snapshot row (interpolated like
// any other car) and the HUD/audio state is mirrored off the row.
// Snapshots arrive ~30x/second and are smoothed between updates.

// Blaze's FLIGHT arc (§9) runs 3 s; the proxy copies the local car's ramp,
// so this mirrors the dur in the car_blaze roster entry (js/cars.js)
const FLIGHT_DUR = 3;

function createRemoteManager(scene) {
  const players = new Map(); // id -> remote player entity
  const ai = new Map();      // id -> server AI entity
  // §50: local seat ids are DERIVED from scene.locals (each seat's
  // net.playerId) — a local seat's row never renders as a proxy; it drives
  // that seat's own car container instead (see applyLocalPlayer)
  const localRenders = new Map(); // playerId -> {local, x, y, heading, ...}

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

  // the local seat this snapshot id belongs to, if any (split-screen: both
  // seats' rows ride seat 0's connection and both are driven from here)
  function localSeatFor(id) {
    const locals = scene.locals || [];
    for (let i = 0; i < locals.length; i++) {
      const l = locals[i];
      if (l && l.net && l.net.playerId === id) return l;
    }
    return null;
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
      // §58 paintway overlay (a baked ai_* key or null = STOCK) — the row's
      // sc field; rendered as the sprite texture below the car key
      scheme: null,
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

  // ---------------------------------------------------------------- local seats (§50)
  // A local seat's snapshot row drives that seat's own car container: the
  // same interpolation the proxies get, plus the presentation the offline
  // updatePlayer used to own (ability tint, silk alpha, scoop/gust/wings,
  // flight arc) and the HUD/audio mirrors (speed, terrain, gauges, prompt,
  // fountain-menu state). Nothing here decides physics — it's a renderer.

  function applyLocalPlayer(info, local, nx, ny) {
    const id = info.id;
    let lr = localRenders.get(id);
    if (!lr) {
      lr = {
        id, local,
        x: nx, y: ny, heading: Number(info.heading) || 0,
        tx: nx, ty: ny, th: Number(info.heading) || 0,
        sk: false, dmg: 0, ab: false, fly: false,
        flightT: 0, snapTimer: 0,
        // effect emission timers (playerEffects reads them off the row like
        // a proxy's) — the local car gets the same skid dust / damage smoke
        dustTimer: 0, skidTimer: 0, smokeTimer: 0,
        // carEffects extras the proxy path doesn't own: exhaust puff and
        // the out-of-fuel plume (damage smoke stays on smokeTimer)
        puffTimer: 0, fuelSmokeTimer: 0,
      };
      localRenders.set(id, lr);
    }

    // a huge jump means a respawn/reconnect: snap instead of sliding
    if (Math.hypot(nx - lr.x, ny - lr.y) > 400) {
      lr.x = nx;
      lr.y = ny;
      lr.heading = Number(info.heading) || 0;
      lr.snapTimer = 0.3; // no effect plume at the spawn point
    }
    lr.tx = nx;
    lr.ty = ny;
    lr.th = Number(info.heading) || 0;
    lr.sk = !!info.sk;
    lr.dmg = Number(info.dmg) || 0;

    // ability edges: tint + fire sound, exactly the proxy path (Ridge's
    // cannon is silent here — its fire crack comes from the shell row)
    const abOn = !!info.ab;
    if (abOn !== lr.ab) {
      lr.ab = abOn;
      if (abOn && window.DustAudio && lr.local.player && localSeatCarKey(local) !== 'car_ridge') {
        const opts = abilityOpts(lr);
        if (opts) {
          const kind = localSeatCarKind(local);
          if (kind === 'charge') DustAudio.rumble(opts);
          else if (kind === 'silk') DustAudio.shimmer(opts);
          else DustAudio.whoosh(opts);
        }
      }
    }

    // HUD / engine-audio mirrors: the speedometer, gauges, ability dial and
    // engine tone all read the player/roster objects, and online they are
    // only as fresh as the snapshot row
    const p = local.player;
    const car = local.roster[local.current];
    p.speed = Number(info.speed) || 0;
    if (typeof info.terrain === 'string') p.terrain = info.terrain;
    p.drifting = !!info.sk;
    p.sliding = !!info.sl;
    p.boost = Number(info.bs) || 0;
    p.boostActive = !!info.ba;
    p.abilityCd = Number(info.ac) || 0;
    p.abilityActive = abOn ? 0.1 : 0;
    p.flying = !!info.fly;
    // FLIGHT MIRROR (§6.4 ramp + §9): the row's fly bit is the ONLY airborne
    // signal online — cars.js's rampFly/rampCd timers are offline physics the
    // sim never mirrors. lr.fly feeds this seat's own flight arc in
    // localVisuals (tint / scale-up / shadow detach), and the 0->1 edge fires
    // the launch presentation cars.js's updatePlayer used to own (the JUMP!
    // popup + whoosh) — the server emits no jump event, so the edge IS the
    // launch signal. The first row after a join/rejoin can arrive with fly
    // already up (the car was mid-flight): a seat that never saw its own
    // launch gets no popup.
    // Blaze's ABILITY flight raises ab and fly on the SAME row (the sim's
    // flying flag includes the flight window): the ab edge above already
    // played the launch whoosh, so the fly edge stays silent for it — the
    // mirror of applyPlayer's proxy guard — so a flight press is never a
    // double whoosh. Ramp launches (no ability up) keep the JUMP + whoosh.
    const flyOn = !!info.fly;
    // the row's own car key, not the roster index: the swap mirror below
    // runs after this edge, and the proxy path likewise reads info.car (it
    // updates entity.car before both edges) — so a row that both switches to
    // Blaze and raises ab/fly is guarded exactly like the proxy's
    const abilityFlight = abOn && (info.car || info.key) === 'car_blaze';
    if (flyOn && !lr.fly && lr.seen && !abilityFlight) {
      if (scene.showPopup) scene.showPopup('JUMP!', local.seat);
      if (window.DustAudio && DustAudio.whoosh) DustAudio.whoosh();
    }
    lr.fly = flyOn;
    lr.seen = true;
    if (car) {
      if (Number.isFinite(info.fu)) car.fuel = info.fu;
      if (Number.isFinite(info.dmg)) car.damage = info.dmg;
    }

    // car swap (§18): the sim's car choice rides the row (a car1–car6 press
    // near the mechanic swaps it server-side) — keep the local index in sync
    // so the HUD, gauges and engine sound read the right roster entry
    const key = info.car || info.key;
    if (key && car && key !== car.key) {
      const idx = local.roster.findIndex((c) => c.key === key);
      if (idx >= 0) {
        switchCar(scene, local, idx);
        // the touch CYCLE readout names the car this seat drives (§18) —
        // keep it honest when the swap came from the server, not a local key
        if (window.DustTouch && DustTouch.syncCycleLabel) DustTouch.syncCycleLabel();
      }
    }

    // §58 paintway mirror: the row's sc field names this seat's active
    // paintway overlay (the sim cycles it from scheme presses at the shop,
    // a car swap lands the car on STOCK) — retexture the seat's own car.
    // Texture only: switchCar would wipe the ability state a repaint must
    // not touch. The persistence cookie follows the sim's value so a reload
    // restores the paintway the seat last wore (the explicit car argument
    // keeps the validation honest — net.car can lag a server-driven swap)
    const sc = info.sc || null;
    if (local.scheme !== sc) {
      local.scheme = sc;
      const cur = local.roster[local.current];
      if (p.sprite) p.sprite.setTexture(sc || (cur ? cur.key : 'car_comet'));
      if (window.DustTouch && DustTouch.syncSchemeLabel) DustTouch.syncSchemeLabel();
    }
    if (local.net && local.net.setScheme && local.net.scheme !== sc) {
      const curCar = local.roster[local.current];
      local.net.setScheme(sc, curCar ? curCar.key : null);
    }

    // HUD prompt (§17): the sim owns the prompt string now (it names this
    // seat's actual keys from the streamed input's display fields)
    const hud = scene.huds && scene.huds[local.seat];
    if (hud && typeof info.prompt === 'string' && hud.prompt !== info.prompt) {
      hud.prompt = info.prompt;
    }

    // fountain menu (§6.2): the sim opens/closes it near the plaza and
    // answers item taps itself — mirror the state so the touch panel shows
    // (and its taps queue car-key presses; see touch.js/main.js)
    const fmOpen = !!info.fm;
    const fmHint = typeof info.fm_hint === 'string' ? info.fm_hint : '';
    if (fmOpen !== !!local.fmOpen || fmHint !== (local.fmHint || '')) {
      // refusal echo: fm_hint is written only by the sim's fire path — a
      // refusal sets it, opening or a fired item clears it (a proximity close
      // leaves it stale while closed) — so a '' -> non-empty transition while
      // the menu is open is exactly a blocked key press, and gets the same
      // popup + low blip fireFountainItem makes offline
      const refused = fmOpen && !!fmHint && !local.fmHint;
      local.fmOpen = fmOpen;
      local.fmHint = fmHint;
      if (refused) {
        if (hud) showHudPopup(hud, fmHint);
        if (window.DustAudio) DustAudio.blip(240, { level: 0.12, duration: 0.09 });
      }
      if (typeof renderFountainMenu === 'function') renderFountainMenu(scene);
    }
  }

  function localSeatCarKey(local) {
    const car = local.roster && local.roster[local.current];
    return car ? car.key : '';
  }

  function localSeatCarKind(local) {
    const car = local.roster && local.roster[local.current];
    return car && car.ability ? car.ability.kind : '';
  }

  // presentation for one local seat, driven entirely by its snapshot row —
  // the visuals cars.js updatePlayer used to own (tint/silk/scoop/gust/
  // wings/flight arc/ground shadow), minus every physics side effect
  function localVisuals(lr, dt) {
    const local = lr.local;
    const p = local.player;
    const car = local.roster[local.current];
    const kind = car && car.ability ? car.ability.kind : '';
    const container = p.container;

    // ability tint: the active ability's colour, a ramp launch's orange, or
    // clean (the same precedence cars.js uses)
    if (lr.ab && kind) {
      p.sprite.setTint(kind === 'charge' ? 0xffd24a
        : kind === 'gust' ? 0xd9b8ff
          : kind === 'flight' ? 0xffb37a
            : 0x9adcf0);
    } else if (lr.fly) {
      p.sprite.setTint(0xffb37a);
    } else {
      p.sprite.clearTint();
    }

    // SILK RIDE (§6.6/§25): the seat's own car keeps the softer 0.45 alpha
    // (other seats see nothing at all)
    container.setAlpha(lr.ab && kind === 'silk' ? 0.45 : 1);

    // CHARGE scoop (§6.6): the fixed blade rides the nose only while charging
    if (p.scoop) p.scoop.setVisible(lr.ab && kind === 'charge');

    // GUST cloud line (§7): the baked cloud rides the nose while gusting
    const gusting = lr.ab && kind === 'gust';
    if (gusting) {
      if (!p.gustCloud && scene.textures.exists('gust_cloud')) {
        p.gustCloud = scene.add.image(0, -GUST_CLOUD_OFF, 'gust_cloud');
        container.addAt(p.gustCloud, 1); // between shadow and sprite
      }
      if (p.gustCloud) {
        p.gustCloud.setVisible(true);
        p.gustCloud.setScale(
          CAR_BASE_SCALE * (1 + Math.sin(scene.state.elapsed * 9) * 0.05), CAR_BASE_SCALE);
        p.gustCloud.setAlpha(0.85);
      }
    } else if (p.gustCloud) {
      p.gustCloud.setVisible(false);
    }

    // FLIGHT (§9 + §6.4): the row's fly bit runs this seat's own copy of the
    // flight arc — flightT drives the same scale/shadow ramp cars.js uses
    if (lr.fly) {
      const blazeFlight = car && car.key === 'car_blaze' && lr.ab;
      const dur = blazeFlight ? FLIGHT_DUR : RAMPS_FLY_DUR;
      lr.flightT = Math.min(lr.flightT + dt, dur);
      const t = lr.flightT;
      const climb = Math.min(0.4, dur * 0.25);
      const lift = t < climb ? t / climb
        : t < dur - climb ? 1
          : Math.max(0, (dur - t) / climb);
      p.sprite.setScale(CAR_BASE_SCALE * (1 + 0.25 * lift));
      if (blazeFlight) {
        if (!p.wings && scene.textures.exists('blaze_wings')) {
          p.wings = scene.add.image(0, 0, 'blaze_wings');
          container.addAt(p.wings, 1); // between shadow and sprite
        }
        if (p.wings) {
          p.wings.setVisible(true);
          p.wings.setScale(
            CAR_BASE_SCALE * (1 + Math.sin(t * 13) * 0.05), CAR_BASE_SCALE);
        }
      }
      // the shadow detaches: fixed world-space offset, counter-rotated into
      // the spinning container's local space, shrinking/fading with altitude
      const th = container.rotation;
      const cos = Math.cos(th), sin = Math.sin(th);
      const wx = 1 + lift * 9;
      const wy = 3 + lift * 13;
      p.shadow.rotation = -th;
      p.shadow.x = wx * cos + wy * sin;
      p.shadow.y = -wx * sin + wy * cos;
      p.shadow.setScale(1 - lift * 0.35);
      p.shadow.setAlpha(0.20 * (1 - lift * 0.65));
    } else {
      lr.flightT = 0;
      // back on the ground: snap home, contact shadow with the sun rake
      if (p.sprite.scale !== CAR_BASE_SCALE || p.wings) {
        p.sprite.setScale(CAR_BASE_SCALE);
        if (p.wings) p.wings.setVisible(false);
      }
      const th = container.rotation;
      const cos = Math.cos(th), sin = Math.sin(th);
      const rake = window.DVFX && DVFX.enabled() ? 2 : 0;
      const wx = 1 + SUN_RAKE.x * rake;
      const wy = 3 + SUN_RAKE.y * rake;
      p.shadow.rotation = -th;
      p.shadow.x = wx * cos + wy * sin;
      p.shadow.y = -wx * sin + wy * cos;
      p.shadow.setScale(1);
      p.shadow.setAlpha(0.2);
    }

    // Ground effects cars.js carEffects() owns offline but playerEffects()
    // doesn't cover: sand plume, exhaust puffs, boost flames, out-of-fuel
    // smoke — same rates/offsets, driven off the row mirrors (speed,
    // terrain, boostActive, fuel) instead of local physics. Skid dust and
    // damage smoke already arrive via playerEffects(lr) above.
    const spd = p.speed || 0;
    const bx = -Math.sin(lr.heading);
    const by = Math.cos(lr.heading);
    // sand dust — only when NOT already drifting (playerEffects emits the
    // drift dust on the shared dustTimer)
    if (!lr.sk && p.terrain === 'sand' && spd > 30 && scene.dust) {
      lr.dustTimer -= dt;
      if (lr.dustTimer <= 0) {
        lr.dustTimer = 0.05;
        scene.dust.emitParticleAt(lr.x + bx * 15, lr.y + by * 15, 1);
      }
    }
    // §39 exhaust puff: faint grit off the tailpipe, idle-slow / speed-thin
    lr.puffTimer -= dt;
    if (!lr.fly && lr.puffTimer <= 0 && scene.exhaustPuff
        && window.DVFX && DVFX.enabled()) {
      lr.puffTimer = spd < 60 ? 0.2 : 0.085;
      scene.exhaustPuff.emitParticleAt(
        lr.x + bx * 16, lr.y + by * 16, spd < 60 ? 1 : 2);
    }
    // boost thruster flames: burst trailing behind the car, tinted to the
    // car's own body colour — the row's ba bit drives them
    if (p.boostActive && scene.flames && car) {
      scene.flameFor(car.color).emitParticleAt(
        lr.x + bx * 17, lr.y + by * 17, spd > 180 ? 2 : 1);
    }
    // out-of-fuel smoke: the plain plume carEffects lays while the tank is
    // dry and the car moves (its own timer — damage smoke keeps smokeTimer)
    if (car && car.fuel <= 0 && spd > 8 && scene.smoke) {
      lr.fuelSmokeTimer -= dt;
      if (lr.fuelSmokeTimer <= 0) {
        lr.fuelSmokeTimer = 0.11;
        scene.smoke.emitParticleAt(lr.x + bx * 15, lr.y + by * 15, 1);
      }
    }

    if (lr.snapTimer > 0) lr.snapTimer -= dt;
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
    if (!info || typeof info.id !== 'string') return;
    const nx = Number(info.x);
    const ny = Number(info.y);
    if (!Number.isFinite(nx) || !Number.isFinite(ny)) return;

    // §50: a local seat's row drives that seat's own car container — no
    // proxy entity is created for it
    const localSeat = localSeatFor(info.id);
    if (localSeat) {
      applyLocalPlayer(info, localSeat, nx, ny);
      return;
    }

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
    // §58 paintway: the row's sc field names the seat's active paintway
    // overlay (a baked ai_* key; null = STOCK) — the proxy sprite renders it
    // verbatim. A car swap lands the proxy on STOCK too: the sim's switch_car
    // cleared the scheme, so sc arrives null alongside the new car key
    const sc = info.sc || null;
    if (sc !== entity.scheme) {
      entity.scheme = sc;
      entity.sprite.setTexture(sc || entity.car);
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
        // the shell rows in the snapshot (applyShots), so the two never
        // double up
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
    // any landed hit tints the traffic — the offline pass tints on the first
    // hit too (js/cars.js collideAI); the 25% step is only for heavier grime
    if (entity.damage > 0.6) entity.sprite.setTint(0xb0a090);
    else if (entity.damage > 0) entity.sprite.setTint(0xd8c8b8);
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
      seen.add(info.id);
      // local seats route to their container wrapper inside applyPlayer
      applyPlayer(info);
    }
    for (const [id, entity] of players) {
      if (!seen.has(id)) destroyPlayer(entity);
    }
    for (const id of [...latest.keys()]) {
      if (!seen.has(id)) latest.delete(id);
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

  // ---------------------------------------------------------------- shells (§50)
  // The server's sim owns the real projectile (flight, hit test, burst);
  // the snapshot carries the live rows and this tab only draws them. A row
  // is a NEW shot when the owner's list grew or its travelled clock
  // restarted (a previous shot expired or detonated) — each new row spawns
  // a cosmetic shell that flies the synced path and fades at range/wall.
  // applyShots also reconciles: a shell whose row is gone (the sim popped
  // it early on a car) dies with it instead of flying past the burst
  // (ping-e2d598).
  const shells = [];              // {img, owner, x, y, vx, vy, travelled, range}
  const shellState = new Map();   // ownerId -> {count, maxT}
  // A live row is within a few px of its cosmetic shell (both start on the
  // row and fly the same velocity; the row rides ~30 Hz snapshots, so ~20 px
  // of staleness at 600 px/s). 60 px leaves >2x margin — under it a false
  // kill would blink a live shell out, over it only delays an orphan.
  const SHELL_MATCH_PX = 60;

  function spawnShell(row) {
    if (!scene.add) return;
    const img = scene.add.circle(Number(row.x), Number(row.y), SHELL_R, 0xffa030).setDepth(9);
    shells.push({
      img,
      owner: row.owner || '',
      x: Number(row.x), y: Number(row.y),
      vx: Number(row.vx) || 0, vy: Number(row.vy) || 0,
      travelled: 0, range: Number(row.range) || 240,
    });
    // §13: the firing crack — every seat hears it (the row includes the
    // shooter's own shot), placed like a relayed crash
    if (window.DustAudio && DustAudio.crack && scene.panFor) {
      const pos = scene.panFor(row.x, row.y);
      if (pos) DustAudio.crack(pos);
    }
  }

  function applyShots(list) {
    const byOwner = new Map();
    for (const row of list || []) {
      if (!row || !Number.isFinite(row.x) || !Number.isFinite(row.y)) continue;
      const owner = row.owner || '';
      if (!byOwner.has(owner)) byOwner.set(owner, []);
      byOwner.get(owner).push(row);
    }
    for (const [owner, rows] of byOwner) {
      const st = shellState.get(owner) || { count: 0, maxT: 0 };
      rows.forEach((row, i) => {
        const t = Number(row.travelled) || 0;
        // new shot: the list grew past the last count, or the travelled
        // clock restarted (the previous shot for this owner is gone)
        if (i >= st.count || t < st.maxT - 1) spawnShell(row);
        if (t > st.maxT) st.maxT = t;
      });
      st.count = rows.length;
      shellState.set(owner, st);
    }
    for (const owner of [...shellState.keys()]) {
      if (!byOwner.has(owner)) shellState.delete(owner);
    }
    // ping-e2d598: reconcile orphans. The sim pops the real shell the moment
    // it eats a car (mid-flight, well short of its range) and the row leaves
    // the snapshot — without this pass the cosmetic shell keeps flying its
    // own range clock straight past the burst ("the cannon goes through
    // things after it explodes"). Every shell must have a live row of its
    // owner within SHELL_MATCH_PX; shells that lost their row die here.
    for (let i = shells.length - 1; i >= 0; i--) {
      const sh = shells[i];
      const rows = byOwner.get(sh.owner) || [];
      let nearest = Infinity;
      for (const row of rows) {
        const d = Math.hypot(Number(row.x) - sh.x, Number(row.y) - sh.y);
        if (d < nearest) nearest = d;
      }
      if (nearest > SHELL_MATCH_PX) {
        sh.img.destroy();
        shells.splice(i, 1);
      }
    }
  }

  function destroyShells() {
    for (const sh of shells) sh.img.destroy();
    shells.length = 0;
    shellState.clear();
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
      // ramp the local car uses, scaled to the car's own flight duration.
      // The duration follows the SAME gate as the wings and the local seat:
      // Blaze + the ability bit (ab) is the 3 s FLIGHT arc; a ramp launch is
      // a 1.5 s jump for everyone, Blaze included — the sim sets only
      // rampFly there, so ab stays 0 through the ramp arc (climb, cruise,
      // settle)
      if (entity.fly) {
        const blazeFlight = entity.car === 'car_blaze' && entity.ab;
        const dur = blazeFlight ? FLIGHT_DUR : RAMPS_FLY_DUR;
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
        // flight ability — hence the ab bit, mirroring the local seat's gate
        if (blazeFlight) {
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
    // §50: local seats interpolate exactly like the proxies — the same k,
    // the same snap threshold — and write straight into the seat's own car
    // container (the offline physics path never runs online)
    for (const lr of localRenders.values()) {
      const dx = lr.tx - lr.x;
      const dy = lr.ty - lr.y;
      if (Math.hypot(dx, dy) > 400) {
        lr.x = lr.tx;
        lr.y = lr.ty;
        lr.snapTimer = 0.3;
      } else {
        lr.x += dx * k;
        lr.y += dy * k;
      }
      lr.heading += wrapAngle(lr.th - lr.heading) * k;
      const p = lr.local.player;
      p.container.x = lr.x;
      p.container.y = lr.y;
      p.container.rotation = lr.heading;
      p.heading = lr.heading;
      // CRASH-FX THROTTLE decay: cars.js's updatePlayer is the only place
      // that decrements crashCooldown (offline physics) and it never runs
      // for a joined seat (§50), while onNetWelcome arms a 0.6 s spawn grace
      // (main.js). Left sitting there, every crash() call after join returned
      // at its cooldown gate — no crunch sound, no particle burst, no camera
      // shake, no CRUNCH! on traffic or seat hits. The damage bar kept moving
      // (the server mirror owns the gauge), so the hits read as silent.
      // Same -= dt, unclamped, as the offline line (cars.js).
      if (p.crashCooldown > 0) p.crashCooldown -= dt;
      // the local car gets the same skid dust / tyre marks / damage smoke
      // the proxies emit — the offline carEffects() never runs online
      playerEffects(lr, dt);
      localVisuals(lr, dt);
    }
    // cannon shells fly on their own copy of the synced path — the sim owns
    // the real burst, and it reaches this tab as a 'blast' broadcast
    const shellMin = WORLD.wall + 6;
    for (let i = shells.length - 1; i >= 0; i--) {
      const sh = shells[i];
      sh.x += sh.vx * dt;
      sh.y += sh.vy * dt;
      sh.travelled += Math.hypot(sh.vx, sh.vy) * dt;
      sh.img.setPosition(sh.x, sh.y);
      if (scene.flames) scene.flames.emitParticleAt(sh.x, sh.y, 1);
      if (sh.travelled >= sh.range
          || sh.x < shellMin || sh.x > WORLD.width - shellMin
          || sh.y < shellMin || sh.y > WORLD.height - shellMin) {
        sh.img.destroy();
        shells.splice(i, 1);
      }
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
      x: a.x, y: a.y, heading: a.heading, key: a.key, id: a.id,
    }));
  }

  function playerBoxes() {
    return [...players.values()].map((p) => ({
      x: p.x, y: p.y, heading: p.heading, key: p.car, id: p.id,
      // phasing ability active (SILK RIDE / FLIGHT) or airborne on a ramp
      // launch (§6.4) — other clients must not push themselves out of a
      // phasing car the same way the server skips it
      phasing: !!(p.ab && (p.car === 'car_mosey' || p.car === 'car_blaze'))
        || !!p.fly,
      // §25 silk ghost: a remote Mosey with the ability up is rendered at
      // alpha 0 for everyone else — world-space effects that live outside
      // the car container (dusk headlight cones) must skip him too. Kept
      // separate from `phasing` because that also covers ramp flight, which
      // stays visible and lit
      silk: !!(p.ab && p.car === 'car_mosey'),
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
    destroyShells();
    localRenders.clear();
  }

  function applyWelcome(msg) {
    syncPlayers(msg.players);
    syncAi(msg.ai);
  }

  function applySnapshot(msg) {
    syncPlayers(msg.players);
    syncAi(msg.ai);
    applyShots(msg.projectiles);
  }

  return {
    update,
    applyWelcome,
    applySnapshot,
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
