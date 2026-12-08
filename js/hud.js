// js/hud.js
// Screen-fixed HUD: speedometer, fuel/damage bars, minimap, prompts, popups.
//
// Split-screen: each seat gets its own HUD. With two seats the layout goes
// compact (no minimap, smaller gauge) and everything lives in 0..320
// viewport-local coordinates — scrollFactor-0 objects render at the same
// viewport-relative spot in every camera, so each seat's HUD only shows up
// in its own viewport once the other camera ignores it.

const MINIMAP = { x: 478, y: 12, w: 150, h: 104 };

function createHud(scene, seat, twoPlayer) {
  const compact = !!twoPlayer;
  // Touch mode (PLAN §3): the on-screen button row owns the top-left corner of
  // the screen, so indicators move out of it, and phone-sized screens get
  // bigger text (the FIT-scaled 640x400 canvas renders close to 1:1 there).
  const touch = !compact && document.documentElement.classList.contains('touch-mode');

  const hud = {
    scene,
    seat,
    compact,
    gfx: scene.add.graphics().setScrollFactor(0).setDepth(100),
    popupTimer: 0,
    prompt: '',
  };

  // layout geometry: 1P fills the 640x400 screen, 2P packs into a 320x400
  // viewport per seat
  const L = compact
    ? {
        gaugeCx: 44, gaugeCy: 330, gaugeR: 34,
        speedY: 326, speedSize: 12, mphY: 341, mphSize: 6,
        barX: 88, barW: 200,
        carTextX: 88, carTextSize: 9, fuelTextSize: 8, dmgTextSize: 8, boostTextSize: 7,
        promptX: 160, promptSize: 9,
        popupX: 160, popupSize: 10,
      }
    : {
        gaugeCx: 58, gaugeCy: 328, gaugeR: 42,
        speedY: 324, speedSize: 14, mphY: 343, mphSize: 7,
        barX: 112, barW: 150,
        carTextX: 112, carTextSize: 10, fuelTextSize: 9, dmgTextSize: 9, boostTextSize: 8,
        promptX: 320, promptSize: 10,
        popupX: 320, popupSize: 12,
      };
  if (touch) {
    L.speedSize += 6; L.mphSize += 3;
    L.carTextSize += 4; L.fuelTextSize += 3; L.dmgTextSize += 3; L.boostTextSize += 3;
    L.promptSize += 4; L.popupSize += 4;
  }
  hud.layout = L;

  const text = (x, y, size, color) => scene.add.text(x, y, '', {
    fontFamily: 'monospace',
    fontSize: size + 'px',
    color,
  }).setScrollFactor(0).setDepth(101);

  hud.carText = text(L.carTextX, 286, L.carTextSize, '#e8e2d4');
  hud.fuelText = text(L.carTextX, 302, L.fuelTextSize, '#c8b48a');
  hud.dmgText = text(L.carTextX, 334, L.dmgTextSize, '#c8b48a');
  hud.boostText = text(L.carTextX, 368, L.boostTextSize, '#c8b48a');

  hud.speedText = scene.add.text(L.gaugeCx, L.speedY, '0', {
    fontFamily: 'monospace', fontSize: L.speedSize + 'px', color: '#f0e2c0', align: 'center',
  }).setOrigin(0.5).setScrollFactor(0).setDepth(101);

  hud.mphText = scene.add.text(L.gaugeCx, L.mphY, 'MPH', {
    fontFamily: 'monospace', fontSize: L.mphSize + 'px', color: '#c8b48a', align: 'center',
  }).setOrigin(0.5).setScrollFactor(0).setDepth(101);

  hud.promptText = scene.add.text(L.promptX, 376, '', {
    fontFamily: 'monospace', fontSize: L.promptSize + 'px', color: '#f0e2c0', align: 'center',
    backgroundColor: 'rgba(26,20,16,0.72)', padding: { x: 5, y: 2 },
  }).setOrigin(0.5).setScrollFactor(0).setDepth(120);

  // touch: pushed below the top-left button row instead of the top-center
  hud.popupText = scene.add.text(L.popupX, touch ? 64 : 26, '', {
    fontFamily: 'monospace', fontSize: L.popupSize + 'px', color: '#f5dfa0', align: 'center',
    backgroundColor: 'rgba(26,20,16,0.6)', padding: { x: 7, y: 3 },
  }).setOrigin(0.5).setScrollFactor(0).setDepth(120).setAlpha(0);

  hud.objects = [
    hud.gfx, hud.carText, hud.fuelText, hud.dmgText, hud.boostText,
    hud.speedText, hud.mphText, hud.promptText, hud.popupText,
  ];

  // ---- AI driver badge (shown while an AI mode drives this seat) ----
  hud.autoText = scene.add.text(
    compact ? 312 : 8,
    compact ? 24 : (touch ? 228 : 44),
    compact ? 'AUTO' : 'AUTOPILOT — KID MODE',
    {
      fontFamily: 'monospace', fontSize: (touch ? 11 : 8) + 'px',
      color: '#7fe0f0',
      backgroundColor: 'rgba(26,20,16,0.62)', padding: { x: 4, y: 2 },
    }
  ).setOrigin(compact ? 1 : 0, 0).setScrollFactor(0).setDepth(101).setVisible(false);
  hud.objects.push(hud.autoText);

  // ---- 2P only: seat tag in the top-right corner ----
  if (compact) {
    hud.seatText = scene.add.text(312, 8, 'P' + (seat + 1), {
      fontFamily: 'monospace', fontSize: '11px', color: '#f0b060',
      backgroundColor: 'rgba(26,20,16,0.62)', padding: { x: 4, y: 2 },
    }).setOrigin(1, 0).setScrollFactor(0).setDepth(101);
    hud.objects.push(hud.seatText);
  }

  // ---- 1P + seat-1 HUD in 2P: online + sound indicators, minimap ----
  if (seat === 0) {
    // touch: bottom-left column above the gauge — the top-left corner belongs
    // to the on-screen button row
    hud.onlineText = text(8, touch ? 244 : 10, touch ? 12 : 8, '#c8b48a').setText('OFFLINE')
      .setBackgroundColor('rgba(26,20,16,0.62)')
      .setPadding(4, 2, 4, 2);
    hud.soundText = text(8, touch ? 268 : 27, touch ? 10 : 7, '#7faa6a');
    hud.objects.push(hud.onlineText, hud.soundText);

    if (!compact) {
      // minimap service labels so the garage is easy to find
      const mapPoint = (x, y) => ({
        x: MINIMAP.x + (x / WORLD.width) * MINIMAP.w,
        y: MINIMAP.y + (y / WORLD.height) * MINIMAP.h,
      });
      const gasP = mapPoint(INTERACT.gas.x, INTERACT.gas.y);
      const mechP = mapPoint(INTERACT.mechanic.x, INTERACT.mechanic.y);
      const mapLabel = (x, y, txt, color) => scene.add.text(x, y, txt, {
        fontFamily: 'monospace', fontSize: (touch ? 8 : 6) + 'px', color,
      }).setOrigin(0, 0.5).setScrollFactor(0).setDepth(102);
      hud.mapGasText = mapLabel(gasP.x + 5, gasP.y, 'GAS', '#ffe066');
      hud.mapGarageText = mapLabel(mechP.x + 5, mechP.y, 'GARAGE', '#7fe0f0');
      hud.objects.push(hud.mapGasText, hud.mapGarageText);
    }
  }

  return hud;
}

function setHudVisible(hud, visible) {
  for (const o of hud.objects) o.setVisible(visible);
}

function showHudPopup(hud, msg) {
  hud.popupText.setText(msg).setAlpha(1);
  hud.popupTimer = 2.4;
}

function updateHud(hud, local, traffic, dt, remotes, netInfo) {
  const player = local.player;
  const car = local.roster[local.current];
  const L = hud.layout;
  const g = hud.gfx;
  g.clear();

  // ---- speedometer ----
  const cx = L.gaugeCx, cy = L.gaugeCy, R = L.gaugeR;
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
  const bx = L.barX, bw = L.barW;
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

  // ---- boost bar (filled by eating at the Burger Dog) ----
  const boost = Phaser.Math.Clamp(player.boost || 0, 0, 1);
  const boosting = !!player.boostActive;
  g.fillStyle(0x1f1a14, 0.85);
  g.fillRect(bx, 357, bw, 7);
  g.lineStyle(1, 0xc8b48a, 0.7);
  g.strokeRect(bx, 357, bw, 7);
  g.fillStyle(boosting ? 0xffe066 : boost >= 1 ? 0xffd24a : 0xd8843a, 1);
  g.fillRect(bx + 2, 359, Math.max(0, (bw - 4) * boost), 3);

  // ---- minimap (1P only — no room for it in split-screen) ----
  if (!hud.compact) {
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
      else if (b.food) col = 0xf0905a;
      g.fillStyle(col, 1);
      g.fillRect(mx + (b.x - b.w / 2) * sx, my + (b.y - b.h / 2) * sy,
                 Math.max(2, b.w * sx), Math.max(2, b.h * sy));
    }

    // service markers: pulsing gas + mechanic + burger rings
    const pulse = 2.4 + Math.sin((hud.scene.state.elapsed || 0) * 4) * 0.8;
    for (const spot of [
      { x: INTERACT.gas.x, y: INTERACT.gas.y, color: 0xffe066 },
      { x: INTERACT.mechanic.x, y: INTERACT.mechanic.y, color: 0x7fe0f0 },
      { x: INTERACT.burger.x, y: INTERACT.burger.y, color: 0xf0905a },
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
        : traffic.map((c) => ({ x: c.container.x, y: c.container.y }));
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
  }

  // ---- text ----
  hud.carText.setText(car.name.toUpperCase() + ' — ' + car.blurb);
  hud.carText.setColor(car.color);
  // AI driver badge: 'kid' = full autopilot, 'assist' = AI steering only
  const drive = window.DustHandling ? DustHandling.mode(local.seat) : 'manual';
  hud.autoText.setVisible(drive !== 'manual');
  hud.autoText.setText(drive === 'assist'
    ? (hud.compact ? 'ASSIST' : 'ASSISTANT DRIVER — AI STEERING')
    : (hud.compact ? 'AUTO' : 'AUTOPILOT — KID MODE'));
  hud.fuelText.setText('FUEL ' + Math.round(car.fuel * 100) + '%');
  hud.dmgText.setText('DAMAGE ' + Math.round(car.damage * 100) + '%');
  hud.boostText.setText(boosting
    ? 'BOOSTING — 40% FASTER'
    : 'BOOST ' + Math.round(boost * 100) + '%');
  hud.boostText.setColor(boosting || boost >= 1 ? '#ffd24a' : '#c8b48a');
  hud.speedText.setText(String(Math.round((player.speed || 0) * 0.35)));

  hud.promptText.setText(hud.prompt || '');
  hud.promptText.setVisible(!!hud.prompt);

  if (hud.onlineText) {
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
  }

  if (hud.soundText && window.DustAudio) {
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