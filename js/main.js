// js/main.js
// Dust Valley — main scene, world rendering, title/pause, game loop.

const GAME_WIDTH = 640;
const GAME_HEIGHT = 400;

function buildWorld(scene) {
  // ground
  scene.add.tileSprite(0, 0, WORLD.width, WORLD.height, 'sand')
    .setOrigin(0, 0).setDepth(-30);

  // dirt roads + driveways (tile position keyed to world coords so the
  // overlapping corner bands line up without a visible seam)
  for (const band of roadBands()) {
    scene.add.tileSprite(band.x, band.y, band.w, band.h, 'road')
      .setOrigin(0, 0).setDepth(-29).setTilePosition(band.x, band.y);
  }

  // canyon walls
  const W = WORLD.wall;
  scene.add.tileSprite(0, 0, WORLD.width, W, 'wall').setOrigin(0, 0).setDepth(-28);
  scene.add.tileSprite(0, WORLD.height - W, WORLD.width, W, 'wall').setOrigin(0, 0).setDepth(-28);
  scene.add.tileSprite(0, W, W, WORLD.height - W * 2, 'wall').setOrigin(0, 0).setDepth(-28);
  scene.add.tileSprite(WORLD.width - W, W, W, WORLD.height - W * 2, 'wall').setOrigin(0, 0).setDepth(-28);

  // town + desert props
  for (const b of BUILDINGS) {
    scene.add.rectangle(b.x + 3, b.y + 4, b.w, b.h, 0x3a2a1c, 0.22).setDepth(2);
    scene.add.image(b.x, b.y, b.key).setDepth(3);
  }
  for (const p of DESERT_PROPS) {
    scene.add.image(p.x, p.y, p.key).setDepth(2);
  }

  // mechanic forecourt: showroom pad, bay lines, tall GARAGE sign
  const mech = BUILDINGS.find((b) => b.repair);
  scene.add.rectangle(mech.x, 1602, 340, 100, 0x6b5540, 0.28).setDepth(-28.6);
  const bays = scene.add.graphics().setDepth(-28.55);
  bays.lineStyle(1, 0xd8b84a, 0.5);
  for (const car of PARKED_CARS) {
    if (car.y < 1550) continue;
    bays.lineBetween(car.x - 15, 1576, car.x - 15, 1624);
    bays.lineBetween(car.x + 15, 1576, car.x + 15, 1624);
  }
  scene.add.rectangle(mech.x - 44, 1461, 4, 14, 0x3d2c22).setDepth(3);
  scene.add.rectangle(mech.x + 44, 1461, 4, 14, 0x3d2c22).setDepth(3);
  scene.add.image(mech.x, 1441, 'garage_sign').setDepth(3);

  // painted arrow on the bottom road pointing into the garage driveway
  const arrow = scene.add.graphics().setDepth(-28.5);
  arrow.fillStyle(0xd8b84a, 0.6);
  arrow.fillTriangle(1300, 1782, 1289, 1798, 1311, 1798);
  arrow.fillRect(1295, 1798, 10, 16);

  // gas pump
  scene.add.image(INTERACT.gas.x, INTERACT.gas.y, 'pump').setDepth(3);
}

function handleInteractions(scene, dt) {
  const state = scene.state;
  const player = scene.player;
  const keys = scene.keys;
  const car = state.roster[state.current];
  const px = player.container.x;
  const py = player.container.y;
  const speed = player.speed || 0;

  const dGas = Math.hypot(px - INTERACT.gas.x, py - INTERACT.gas.y);
  const dMech = Math.hypot(px - INTERACT.mechanic.x, py - INTERACT.mechanic.y);
  const nearGas = dGas < INTERACT.gas.r;
  const nearMech = dMech < INTERACT.mechanic.r;

  scene.hud.prompt = '';

  const numberKeys = ['ONE', 'TWO', 'THREE', 'FOUR'];
  const canSwitch = nearMech && speed <= 45;
  if (!canSwitch) {
    // discard stale presses so arriving at the shop never auto-switches a car
    for (const name of numberKeys) Phaser.Input.Keyboard.JustDown(keys[name]);
  }

  if (nearGas) {
    if (speed > 45) {
      scene.hud.prompt = 'STOP AT THE PUMP';
    } else if (car.fuel >= 0.999) {
      scene.hud.prompt = 'TANK IS FULL';
    } else if (keys.E.isDown) {
      car.fuel = Math.min(1, car.fuel + 0.55 * dt);
      scene.hud.prompt = 'REFUELING...';
    } else {
      scene.hud.prompt = 'HOLD E — REFUEL (free)';
    }
    return;
  }

  if (nearMech) {
    if (speed > 45) {
      scene.hud.prompt = 'STOP AT THE SHOP';
      return;
    }

    // repair with E
    let repairing = false;
    if (keys.E.isDown && car.damage > 0.001) {
      car.damage = Math.max(0, car.damage - 0.55 * dt);
      drawScratches(player, car.damage);
      repairing = true;
      scene.hud.prompt = 'REPAIRING...';
    }

    // free car switch: 1-4
    for (let i = 0; i < numberKeys.length; i++) {
      if (Phaser.Input.Keyboard.JustDown(keys[numberKeys[i]])) {
        if (switchCar(scene, player, state, i) && scene.showPopup) {
          scene.showPopup('NOW DRIVING ' + state.roster[i].name.toUpperCase());
        }
      }
    }

    if (!repairing) {
      const roster = state.roster
        .map((c, i) => (i === state.current ? '[' + (i + 1) + ' ' + c.name.toUpperCase() + ']' : (i + 1) + ' ' + c.name.toUpperCase()))
        .join(' · ');
      scene.hud.prompt = car.damage > 0.01
        ? 'HOLD E — REPAIR\nPRESS 1-4 TO SWAP CARS\n' + roster
        : 'PRESS 1-4 TO SWAP CARS\n' + roster;
    }
    return;
  }

  // empty tank away from the pump: free tow back to the gas station (soft-fail recovery)
  if (car.fuel <= 0 && speed < 10) {
    if (keys.E.isDown) {
      player.towTimer += dt;
      const pct = Math.min(100, Math.round((player.towTimer / 2) * 100));
      scene.hud.prompt = 'CALLING TOW... ' + pct + '%';
      if (player.towTimer >= 2) {
        player.towTimer = 0;
        player.container.x = INTERACT.gas.x;
        player.container.y = INTERACT.gas.y - 34;
        player.vx = 0;
        player.vy = 0;
        player.heading = Math.PI;
        player.crashCooldown = 0.5;
        if (scene.showPopup) scene.showPopup('TOWED TO THE GAS STATION');
      }
    } else {
      player.towTimer = 0;
      scene.hud.prompt = 'OUT OF FUEL — HOLD E FOR A FREE TOW';
    }
  }
}

function updateProximity(scene) {
  const p = scene.player.container;
  let closest = null;
  let best = 240;
  for (const b of BUILDINGS) {
    const d = Math.hypot(p.x - b.x, p.y - b.y);
    if (d < best) {
      best = d;
      closest = b;
    }
  }
  const label = closest ? closest.label : null;
  if (label && scene.state.lastLocation !== label) {
    scene.state.lastLocation = label;
    showHudPopup(scene.hud, label);
  } else if (!label) {
    scene.state.lastLocation = null;
  }
  if (closest && closest.repair && !scene.state.garageHintShown) {
    scene.state.garageHintShown = true;
    showHudPopup(scene.hud, 'GARAGE — STOP, THEN PRESS 1-4 TO SWAP CARS');
  }
}

class DustValleyScene extends Phaser.Scene {
  constructor() {
    super('dust-valley');
  }

  create() {
    generateTextures(this);

    this.state = createGameState();
    this.skids = [];

    this.cameras.main.setBounds(0, 0, WORLD.width, WORLD.height);
    this.cameras.main.setBackgroundColor('#d4a56a');
    this.cameras.main.setRoundPixels(true);

    buildWorld(this);

    // warm golden-hour wash over the world, under the HUD
    this.add.rectangle(GAME_WIDTH / 2, GAME_HEIGHT / 2, GAME_WIDTH, GAME_HEIGHT, 0xffb066, 0.05)
      .setScrollFactor(0).setDepth(50).setBlendMode(Phaser.BlendModes.ADD);

    this.dust = this.add.particles(0, 0, 'dust', {
      lifespan: 450,
      speed: { min: 12, max: 55 },
      angle: { min: 0, max: 360 },
      scale: { start: 1, end: 0 },
      alpha: { start: 0.7, end: 0 },
      quantity: 1,
      frequency: -1,
    }).setDepth(9);

    this.smoke = this.add.particles(0, 0, 'dust', {
      lifespan: 850,
      speed: { min: 8, max: 28 },
      angle: { min: 250, max: 290 },
      scale: { start: 1.4, end: 0 },
      alpha: { start: 0.45, end: 0 },
      tint: 0x3d332a,
      quantity: 1,
      frequency: -1,
    }).setDepth(9);

    // heavy damage: five times the smoke, blown out in all directions
    this.damageSmoke = this.add.particles(0, 0, 'dust', {
      lifespan: 750,
      speed: { min: 25, max: 90 },
      angle: { min: 0, max: 360 },
      scale: { start: 1.3, end: 0 },
      alpha: { start: 0.6, end: 0 },
      tint: 0x3d332a,
      quantity: 1,
      frequency: -1,
    }).setDepth(9);

    // crash burst: dust/debris kicked out of the impact point
    this.crashBurst = this.add.particles(0, 0, 'dust', {
      lifespan: 420,
      speed: { min: 40, max: 130 },
      angle: { min: 0, max: 360 },
      scale: { start: 1.5, end: 0 },
      alpha: { start: 0.9, end: 0 },
      tint: 0xc8a878,
      quantity: 1,
      frequency: -1,
    }).setDepth(9);

    this.traffic = createTraffic(this);
    this.parked = createParkedCars(this);
    this.player = createPlayer(this, this.state);

    this.cameras.main.startFollow(this.player.container, true, 0.12, 0.12);

    this.hud = createHud(this);
    setHudVisible(this.hud, false);
    this.showPopup = (msg) => showHudPopup(this.hud, msg);

    this.keys = this.input.keyboard.addKeys(
      'UP,DOWN,LEFT,RIGHT,SPACE,E,ONE,TWO,THREE,FOUR'
    );
    this.input.keyboard.addCapture(['UP', 'DOWN', 'LEFT', 'RIGHT', 'SPACE', 'E']);

    // ---- title overlay ----
    this.titleDim = this.add.rectangle(320, 200, GAME_WIDTH, GAME_HEIGHT, 0x0e0b08, 0.35)
      .setScrollFactor(0).setDepth(400);
    this.titleImg = this.add.image(320, 200, 'title')
      .setScrollFactor(0).setDepth(401);
    this.titleObjects = [this.titleDim, this.titleImg];

    // ---- pause overlay ----
    this.pauseDim = this.add.rectangle(320, 200, GAME_WIDTH, GAME_HEIGHT, 0x0e0b08, 0.6)
      .setScrollFactor(0).setDepth(410).setVisible(false);
    this.pauseImg = this.add.image(320, 200, 'pause')
      .setScrollFactor(0).setDepth(411).setVisible(false);

    this.input.keyboard.on('keydown-ENTER', () => {
      if (this.state.mode === 'title') this.startGame();
    });
    this.input.keyboard.on('keydown-SPACE', () => {
      if (this.state.mode === 'title') this.startGame();
    });
    this.input.keyboard.on('keydown-ESC', () => this.togglePause());
  }

  startGame() {
    this.state.mode = 'playing';
    for (const o of this.titleObjects) o.setVisible(false);
    setHudVisible(this.hud, true);
    showHudPopup(this.hud, 'DUST VALLEY — FREE ROAM');
  }

  togglePause() {
    if (this.state.mode === 'playing') {
      this.state.mode = 'paused';
      this.pauseDim.setVisible(true);
      this.pauseImg.setVisible(true);
    } else if (this.state.mode === 'paused') {
      this.state.mode = 'playing';
      this.pauseDim.setVisible(false);
      this.pauseImg.setVisible(false);
    }
  }

  update(time, delta) {
    const dt = Math.min(delta / 1000, 0.05);

    if (this.state.mode === 'paused') return;

    if (this.state.mode === 'title') {
      updateTraffic(this, this.traffic, this.player, dt);
      return;
    }

    this.state.elapsed += dt;
    updatePlayer(this, this.player, this.state, dt, this.keys);
    updateTraffic(this, this.traffic, this.player, dt);
    handleInteractions(this, dt);
    updateProximity(this);
    updateHud(this.hud, this.state, this.player, this.traffic, dt);
  }
}

const config = {
  type: Phaser.AUTO,
  parent: 'game',
  width: GAME_WIDTH,
  height: GAME_HEIGHT,
  pixelArt: true,
  roundPixels: true,
  backgroundColor: '#1a1410',
  scale: {
    mode: Phaser.Scale.FIT,
    autoCenter: Phaser.Scale.CENTER_BOTH,
  },
  scene: [DustValleyScene],
};

window.dustValley = new Phaser.Game(config);
