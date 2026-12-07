// js/hud.js
// Screen-fixed HUD: speedometer, fuel/damage bars, minimap, prompts, popups.

const MINIMAP = { x: 478, y: 12, w: 150, h: 104 };

function createHud(scene) {
  const hud = {
    scene,
    gfx: scene.add.graphics().setScrollFactor(0).setDepth(100),
    popupTimer: 0,
    prompt: '',
  };

  const text = (x, y, size, color) => scene.add.text(x, y, '', {
    fontFamily: 'monospace',
    fontSize: size + 'px',
    color,
  }).setScrollFactor(0).setDepth(101);

  hud.carText = text(112, 286, 10, '#e8e2d4');
  hud.fuelText = text(112, 302, 9, '#c8b48a');
  hud.dmgText = text(112, 334, 9, '#c8b48a');

  hud.onlineText = text(8, 10, 8, '#c8b48a').setText('OFFLINE')
    .setBackgroundColor('rgba(26,20,16,0.62)')
    .setPadding(4, 2, 4, 2);
  hud.soundText = text(8, 27, 7, '#7faa6a');

  hud.speedText = scene.add.text(58, 324, '0', {
    fontFamily: 'monospace', fontSize: '14px', color: '#f0e2c0', align: 'center',
  }).setOrigin(0.5).setScrollFactor(0).setDepth(101);

  hud.mphText = scene.add.text(58, 343, 'MPH', {
    fontFamily: 'monospace', fontSize: '7px', color: '#c8b48a', align: 'center',
  }).setOrigin(0.5).setScrollFactor(0).setDepth(101);

  hud.promptText = scene.add.text(320, 376, '', {
    fontFamily: 'monospace', fontSize: '10px', color: '#f0e2c0', align: 'center',
    backgroundColor: 'rgba(26,20,16,0.72)', padding: { x: 5, y: 2 },
  }).setOrigin(0.5).setScrollFactor(0).setDepth(120);

  hud.popupText = scene.add.text(320, 26, '', {
    fontFamily: 'monospace', fontSize: '12px', color: '#f5dfa0', align: 'center',
    backgroundColor: 'rgba(26,20,16,0.6)', padding: { x: 7, y: 3 },
  }).setOrigin(0.5).setScrollFactor(0).setDepth(120).setAlpha(0);

  // minimap service labels so the garage is easy to find
  const mapPoint = (x, y) => ({
    x: MINIMAP.x + (x / WORLD.width) * MINIMAP.w,
    y: MINIMAP.y + (y / WORLD.height) * MINIMAP.h,
  });
  const gasP = mapPoint(INTERACT.gas.x, INTERACT.gas.y);
  const mechP = mapPoint(INTERACT.mechanic.x, INTERACT.mechanic.y);
  const mapLabel = (x, y, txt, color) => scene.add.text(x, y, txt, {
    fontFamily: 'monospace', fontSize: '6px', color,
  }).setOrigin(0, 0.5).setScrollFactor(0).setDepth(102);
  hud.mapGasText = mapLabel(gasP.x + 5, gasP.y, 'GAS', '#ffe066');
  hud.mapGarageText = mapLabel(mechP.x + 5, mechP.y, 'GARAGE', '#7fe0f0');

  hud.objects = [
    hud.gfx, hud.carText, hud.fuelText, hud.dmgText,
    hud.speedText, hud.mphText, hud.promptText, hud.popupText,
    hud.mapGasText, hud.mapGarageText, hud.onlineText, hud.soundText,
  ];
  return hud;
}

function setHudVisible(hud, visible) {
  for (const o of hud.objects) o.setVisible(visible);
}

function showHudPopup(hud, msg) {
  hud.popupText.setText(msg).setAlpha(1);
  hud.popupTimer = 2.4;
}

function updateHud(hud, state, player, traffic, dt, remotes, netInfo) {
  const car = state.roster[state.current];
  const g = hud.gfx;
  g.clear();

  // ---- speedometer ----
  const cx = 58, cy = 328, R = 42;
  g.fillStyle(0x1f1a14, 0.82);
  g.fillCircle(cx, cy, R);
  g.lineStyle(2, 0xc8b48a, 0.85);
  g.strokeCircle(cx, cy, R);

  for (let i = 0; i <= 8; i++) {
    const a = (135 + 270 * (i / 8)) * Math.PI / 180;
    const r1 = R - 9, r2 = R - 4;
    g.lineStyle(1, i % 2 === 0 ? 0xd4a56a : 0x8a6a44, 0.9);
    g.lineBetween(cx + Math.cos(a) * r1, cy + Math.sin(a) * r1,
                  cx + Math.cos(a) * r2, cy + Math.sin(a) * r2);
  }

  const ratio = Phaser.Math.Clamp((player.speed || 0) / 360, 0, 1);
  const na = (135 + 270 * ratio) * Math.PI / 180;
  g.lineStyle(2, 0xd44a3a, 1);
  g.lineBetween(cx, cy, cx + Math.cos(na) * (R - 12), cy + Math.sin(na) * (R - 12));
  g.fillStyle(0xd44a3a, 1);
  g.fillCircle(cx, cy, 3);

  // ---- fuel + damage bars ----
  const bx = 112, bw = 150;
  g.fillStyle(0x1f1a14, 0.85);
  g.fillRect(bx, 316, bw, 10);
  g.lineStyle(1, 0xc8b48a, 0.7);
  g.strokeRect(bx, 316, bw, 10);
  const fuel = car.fuel;
  const fcol = fuel > 0.45 ? 0x6fbf5a : fuel > 0.2 ? 0xd8b84a : 0xd44a3a;
  g.fillStyle(fcol, 1);
  g.fillRect(bx + 2, 318, Math.max(0, (bw - 4) * fuel), 6);

  g.fillStyle(0x1f1a14, 0.85);
  g.fillRect(bx, 346, bw, 7);
  g.lineStyle(1, 0xc8b48a, 0.7);
  g.strokeRect(bx, 346, bw, 7);
  g.fillStyle(0xd44a3a, 1);
  g.fillRect(bx + 2, 348, Math.max(0, (bw - 4) * car.damage), 3);
  // critical zone: final 10% of the bar costs extra top speed
  g.fillStyle(0xffd24a, 0.9);
  g.fillRect(bx + 2 + (bw - 4) * 0.9, 346, 1, 7);

  // ---- minimap ----
  const { x: mx, y: my, w: mw, h: mh } = MINIMAP;
  g.fillStyle(0x1a1410, 0.88);
  g.fillRect(mx - 4, my - 4, mw + 8, mh + 8);
  g.lineStyle(1, 0xc8b48a, 0.9);
  g.strokeRect(mx - 4, my - 4, mw + 8, mh + 8);
  g.fillStyle(0x8a6a44, 0.55);
  g.fillRect(mx, my, mw, mh);

  const sx = mw / WORLD.width;
  const sy = mh / WORLD.height;
  g.fillStyle(0x5b4630, 1);
  for (const b of roadBands()) {
    g.fillRect(mx + b.x * sx, my + b.y * sy,
               Math.max(1, b.w * sx), Math.max(1, b.h * sy));
  }

  for (const b of BUILDINGS) {
    let col = 0xd8cbb0;
    if (b.refuel) col = 0xe8c04a;
    else if (b.repair) col = 0x6fc8d8;
    g.fillStyle(col, 1);
    g.fillRect(mx + (b.x - b.w / 2) * sx, my + (b.y - b.h / 2) * sy,
               Math.max(2, b.w * sx), Math.max(2, b.h * sy));
  }

  // service markers: pulsing gas + mechanic rings
  const pulse = 2.4 + Math.sin((state.elapsed || 0) * 4) * 0.8;
  for (const spot of [
    { x: INTERACT.gas.x, y: INTERACT.gas.y, color: 0xffe066 },
    { x: INTERACT.mechanic.x, y: INTERACT.mechanic.y, color: 0x7fe0f0 },
  ]) {
    const gx = mx + spot.x * sx;
    const gy = my + spot.y * sy;
    g.lineStyle(1, spot.color, 0.9);
    g.strokeCircle(gx, gy, pulse + 1.5);
    g.fillStyle(spot.color, 1);
    g.fillCircle(gx, gy, 1.5);
  }

  if (traffic) {
    const aiDots = remotes && remotes.aiCount
      ? remotes.aiDots()
      : traffic.map((car) => ({ x: car.container.x, y: car.container.y }));
    g.fillStyle(0xd87a3a, 0.9);
    for (const dot of aiDots) {
      g.fillCircle(mx + dot.x * sx, my + dot.y * sy, 1.5);
    }
  }

  if (remotes) {
    g.fillStyle(0x7fe0f0, 1);
    for (const dot of remotes.playerDots()) {
      g.fillCircle(mx + dot.x * sx, my + dot.y * sy, 1.7);
    }
  }

  const px = mx + Phaser.Math.Clamp(player.container.x, 0, WORLD.width) * sx;
  const py = my + Phaser.Math.Clamp(player.container.y, 0, WORLD.height) * sy;
  const fx = Math.sin(player.heading);
  const fy = -Math.cos(player.heading);
  const rx = Math.cos(player.heading);
  const ry = Math.sin(player.heading);
  g.fillStyle(0xfff0c8, 1);
  g.fillTriangle(
    px + fx * 5, py + fy * 5,
    px - rx * 3 - fx * 2, py - ry * 3 - fy * 2,
    px + rx * 3 - fx * 2, py + ry * 3 - fy * 2
  );

  // ---- text ----
  hud.carText.setText(car.name.toUpperCase() + ' — ' + car.blurb);
  hud.carText.setColor(car.color);
  hud.fuelText.setText('FUEL ' + Math.round(car.fuel * 100) + '%');
  hud.dmgText.setText('DAMAGE ' + Math.round(car.damage * 100) + '%');
  hud.speedText.setText(String(Math.round((player.speed || 0) * 0.35)));

  hud.promptText.setText(hud.prompt || '');
  hud.promptText.setVisible(!!hud.prompt);

  if (netInfo) {
    if (netInfo.connected) {
      hud.onlineText.setText('ONLINE ' + netInfo.online + '/' + netInfo.max);
      hud.onlineText.setColor('#7fe0f0');
    } else {
      hud.onlineText.setText('RECONNECTING...');
      hud.onlineText.setColor('#e07a5a');
    }
  } else {
    hud.onlineText.setText('OFFLINE');
    hud.onlineText.setColor('#c8b48a');
  }

  if (window.DustAudio) {
    hud.soundText.setText(DustAudio.muted
      ? 'SOUND OFF · M'
      : 'SOUND ' + Math.round(DustAudio.volume * 100) + '% · M');
    hud.soundText.setColor(DustAudio.muted ? '#8a7a62' : '#7faa6a');
  }

  if (hud.popupTimer > 0) {
    hud.popupTimer -= dt;
    hud.popupText.setAlpha(Math.min(1, hud.popupTimer / 0.8));
    if (hud.popupTimer <= 0) hud.popupText.setAlpha(0);
  }
}
