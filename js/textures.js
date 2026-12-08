// js/textures.js
// Code-generated pixel art: all textures are built from canvas pixel arrays at boot.
// No binary image files; everything is tweakable via these arrays.

function makeCanvas(w, h) {
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  return canvas;
}

function ctx2d(canvas) {
  const ctx = canvas.getContext('2d');
  ctx.imageSmoothingEnabled = false;
  return ctx;
}

function fill(ctx, x, y, w, h, color) {
  ctx.fillStyle = color;
  ctx.fillRect(x, y, w, h);
}

function rect(ctx, x, y, w, h, color, border, borderColor) {
  if (border) {
    ctx.fillStyle = borderColor;
    ctx.fillRect(x - border, y - border, w + border * 2, h + border * 2);
  }
  ctx.fillStyle = color;
  ctx.fillRect(x, y, w, h);
}

function speckles(ctx, w, h, colors, count, size) {
  for (let i = 0; i < count; i++) {
    const x = Math.floor(Math.random() * (w - size));
    const y = Math.floor(Math.random() * (h - size));
    const c = colors[Math.floor(Math.random() * colors.length)];
    ctx.fillStyle = c;
    ctx.fillRect(x, y, size, size);
  }
}

// ---- sand tile ----
function drawSand(ctx, w, h) {
  fill(ctx, 0, 0, w, h, '#d4a56a');
  speckles(ctx, w, h, ['#c99a5e', '#e0bd86', '#c98f58', '#b88a4a'], 60, 2);
}

// ---- dirt road tile (plain dirt; guide lines are drawn by the scene) ----
function drawRoad(ctx, w, h) {
  fill(ctx, 0, 0, w, h, '#a07850');
  speckles(ctx, w, h, ['#8e6c45', '#b08a6a', '#a07850', '#7f5d3d'], 70, 2);
}

// ---- canyon wall tile (top/bottom edges) ----
function drawWall(ctx, w, h) {
  fill(ctx, 0, 0, w, h, '#5d4030');
  for (let i = 0; i < h; i++) {
    if (i % 3 === 0) fill(ctx, 0, i, w, 1, '#4a3327');
  }
  speckles(ctx, w, h, ['#6d4b37', '#4a3327', '#7a5a44'], 30, 3);
}

// ---- cactus ----
function drawCactus(ctx, w, h) {
  // 16x16 green cactus with arms
  fill(ctx, 0, 0, w, h, 'transparent');
  const cx = w / 2, cy = h / 2;
  fill(ctx, cx - 3, cy - 7, 6, 14, '#2f6b2f');
  fill(ctx, cx - 4, cy - 7, 4, 2, '#3d7a3d');
  fill(ctx, cx - 6, cy - 1, 4, 2, '#2f6b2f');
  fill(ctx, cx + 2, cy - 1, 4, 2, '#2f6b2f');
  fill(ctx, cx - 6, cy + 3, 2, 4, '#2f6b2f');
  fill(ctx, cx + 4, cy + 3, 2, 4, '#2f6b2f');
}

// ---- rock ----
function drawRock(ctx, w, h) {
  fill(ctx, 0, 0, w, h, 'transparent');
  fill(ctx, w / 2 - 5, h / 2 - 4, 9, 7, '#6a5a48');
  fill(ctx, w / 2 - 4, h / 2 - 3, 7, 5, '#7a6a58');
  fill(ctx, w / 2 - 2, h / 2 - 2, 4, 3, '#8a7a68');
}

// ---- car sprites (top-down) ----
// Portrait silhouettes (22 wide x 36 long) so the long axis runs along travel
// and the nose/tail are far apart. Forward is up (y = 0).
function drawCarShape(ctx, w, h, p, shape) {
  ctx.clearRect(0, 0, w, h);
  const outline = p.outline, body = p.body, stripe = p.stripe;
  const win = p.window, tire = p.tire, hl = p.headlight, tail = '#c8402e';

  if (shape === 'racer') {
    // Comet: long low racer, tapered nose, rear wing, #27
    fill(ctx, 4, 0, 14, 36, outline);
    fill(ctx, 3, 3, 16, 30, outline);
    fill(ctx, 2, 7, 18, 22, outline);

    fill(ctx, 5, 1, 12, 34, body);
    fill(ctx, 4, 4, 14, 28, body);
    fill(ctx, 3, 8, 16, 20, body);

    fill(ctx, 10, 2, 2, 9, stripe);
    fill(ctx, 10, 26, 2, 6, stripe);
    fill(ctx, 5, 7, 12, 4, win);
    fill(ctx, 5, 25, 12, 3, win);
    fill(ctx, 4, 12, 1, 10, win);
    fill(ctx, 17, 12, 1, 10, win);

    fill(ctx, 2, 31, 18, 2, outline);
    fill(ctx, 3, 31, 16, 1, body);
    fill(ctx, 8, 29, 2, 2, outline);
    fill(ctx, 12, 29, 2, 2, outline);

    fill(ctx, 4, 1, 3, 2, hl);
    fill(ctx, 15, 1, 3, 2, hl);
    fill(ctx, 3, 34, 4, 2, tail);
    fill(ctx, 15, 34, 4, 2, tail);

    drawGlyph(ctx, '2', 7, 16, stripe);
    drawGlyph(ctx, '7', 12, 16, stripe);
  } else if (shape === 'pickup') {
    // Boulder: front cab, open cargo bed behind
    fill(ctx, 3, 0, 16, 36, outline);
    fill(ctx, 2, 3, 18, 30, outline);
    fill(ctx, 2, 8, 18, 20, outline);

    fill(ctx, 4, 1, 14, 34, body);
    fill(ctx, 3, 4, 16, 28, body);
    fill(ctx, 3, 9, 16, 18, body);

    fill(ctx, 10, 2, 2, 5, stripe);
    fill(ctx, 5, 7, 12, 4, win);
    fill(ctx, 4, 12, 1, 6, win);
    fill(ctx, 17, 12, 1, 6, win);
    fill(ctx, 4, 19, 14, 2, outline);

    fill(ctx, 3, 21, 16, 11, '#4a3327');
    fill(ctx, 2, 21, 1, 11, outline);
    fill(ctx, 19, 21, 1, 11, outline);
    fill(ctx, 3, 32, 16, 2, body);
    fill(ctx, 5, 23, 1, 7, '#5d4030');
    fill(ctx, 16, 23, 1, 7, '#5d4030');

    fill(ctx, 4, 1, 3, 2, hl);
    fill(ctx, 15, 1, 3, 2, hl);
    fill(ctx, 3, 34, 4, 2, tail);
    fill(ctx, 15, 34, 4, 2, tail);
  } else if (shape === 'jeep') {
    // Ridge: boxy off-roader, roof rack, spare tire on the tailgate
    fill(ctx, 2, 0, 18, 36, outline);
    fill(ctx, 2, 3, 18, 30, outline);

    fill(ctx, 3, 1, 16, 34, body);
    fill(ctx, 3, 4, 16, 28, body);

    fill(ctx, 10, 2, 2, 4, stripe);
    fill(ctx, 4, 6, 14, 4, win);
    fill(ctx, 4, 25, 14, 2, win);
    fill(ctx, 3, 10, 16, 15, body);
    fill(ctx, 3, 10, 16, 1, outline);
    fill(ctx, 3, 14, 16, 1, outline);
    fill(ctx, 3, 18, 16, 1, outline);
    fill(ctx, 3, 22, 16, 1, outline);
    fill(ctx, 3, 9, 1, 17, outline);
    fill(ctx, 18, 9, 1, 17, outline);

    fill(ctx, 7, 29, 8, 7, outline);
    fill(ctx, 8, 30, 6, 5, tire);
    fill(ctx, 10, 31, 2, 2, '#6a6a6a');

    fill(ctx, 4, 1, 3, 2, hl);
    fill(ctx, 15, 1, 3, 2, hl);
    fill(ctx, 3, 34, 3, 2, tail);
    fill(ctx, 16, 34, 3, 2, tail);
  } else {
    // Mosey: rounded sedan
    fill(ctx, 4, 0, 14, 36, outline);
    fill(ctx, 2, 3, 18, 30, outline);
    fill(ctx, 2, 8, 18, 20, outline);

    fill(ctx, 5, 1, 12, 34, body);
    fill(ctx, 3, 4, 16, 28, body);
    fill(ctx, 3, 9, 16, 18, body);

    fill(ctx, 10, 2, 2, 6, stripe);
    fill(ctx, 5, 8, 12, 5, win);
    fill(ctx, 5, 24, 12, 4, win);
    fill(ctx, 4, 14, 1, 8, win);
    fill(ctx, 17, 14, 1, 8, win);

    fill(ctx, 9, 2, 4, 1, stripe);
    fill(ctx, 9, 34, 4, 1, stripe);

    fill(ctx, 4, 1, 3, 2, hl);
    fill(ctx, 15, 1, 3, 2, hl);
    fill(ctx, 3, 33, 4, 2, tail);
    fill(ctx, 15, 33, 4, 2, tail);
  }

  // wheels sit outside the body on both axles, far apart front-to-back
  const axles = shape === 'jeep' ? [6, 23] : [7, 24];
  for (const ay of axles) {
    fill(ctx, 0, ay, 2, 7, tire);
    fill(ctx, 20, ay, 2, 7, tire);
  }

  // wing mirrors
  fill(ctx, 1, 13, 1, 2, outline);
  fill(ctx, 20, 13, 1, 2, outline);
}

const GLYPHS = {
  '2': ['111', '001', '111', '100', '111'],
  '7': ['111', '001', '010', '010', '010'],
};

function drawGlyph(ctx, ch, x, y, color) {
  const rows = GLYPHS[ch];
  if (!rows) return;
  ctx.fillStyle = color;
  for (let r = 0; r < rows.length; r++) {
    for (let c = 0; c < rows[r].length; c++) {
      if (rows[r][c] === '1') ctx.fillRect(x + c, y + r, 1, 1);
    }
  }
}

// ---- buildings ----
function drawGasStation(ctx, w, h) {
  fill(ctx, 0, 0, w, h, '#c8b48a');
  // white roof with red stripe
  fill(ctx, 0, 0, w, 10, '#e8e2d4');
  fill(ctx, 0, 0, w, 6, '#d43f2f');
  // pump icon
  fill(ctx, w / 2 - 8, h - 20, 16, 10, '#3d3d3d');
  fill(ctx, w / 2 - 6, h - 18, 6, 6, '#2f9a2f');
  fill(ctx, w / 2 + 1, h - 18, 5, 6, '#2f9a2f');
  // door
  fill(ctx, w / 2 - 5, h - 4, 10, 4, '#5d4030');
}

function drawMechanic(ctx, w, h) {
  // walls + roof
  fill(ctx, 0, 0, w, h, '#7a5546');
  fill(ctx, 0, 0, w, 8, '#3d2c22');
  fill(ctx, 0, 8, w, 2, '#2b1e18');
  // big readable sign board
  fill(ctx, 3, 11, w - 6, 14, '#e8e2d4');
  fill(ctx, 3, 11, w - 6, 2, '#d43f2f');
  ctx.fillStyle = '#b83226';
  ctx.font = 'bold 10px monospace';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('GARAGE', w / 2, 19);
  // two roll-up service bays
  for (const dx of [8, 54]) {
    fill(ctx, dx, 29, 34, 27, '#2b2118');
    fill(ctx, dx + 1, 30, 32, 25, '#9a8a74');
    for (let y = 33; y < 55; y += 4) fill(ctx, dx + 2, y, 30, 1, '#7a6a58');
    fill(ctx, dx + 1, 30, 32, 2, '#c8b48a');
  }
  // walk-in door between the bays
  fill(ctx, 45, 39, 6, 17, '#3d2c22');
  // concrete apron with painted bay guides
  fill(ctx, 0, 58, w, 6, '#b8a888');
  fill(ctx, 0, 56, w, 2, '#2b1e18');
  fill(ctx, 8, 59, 34, 1, '#d8b84a');
  fill(ctx, 54, 59, 34, 1, '#d8b84a');
}

// Tall roadside sign above the garage so it reads from the road.
function drawGarageSign(ctx, w, h) {
  fill(ctx, 0, 0, w, h, '#2b2118');
  fill(ctx, 2, 2, w - 4, h - 4, '#e8e2d4');
  fill(ctx, 2, 2, w - 4, 3, '#d43f2f');
  ctx.fillStyle = '#b83226';
  ctx.font = 'bold 13px monospace';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('GARAGE', w / 2, 12);
  ctx.fillStyle = '#5d4030';
  ctx.font = '7px monospace';
  ctx.fillText('SWAP CARS HERE', w / 2, 22);
}

function drawDiner(ctx, w, h) {
  fill(ctx, 0, 0, w, h, '#e8e2d4');
  fill(ctx, 0, 0, w, 12, '#d43f2f');
  // window strip
  fill(ctx, 8, 12, w - 16, 8, '#3d5d6b');
  // sign
  fill(ctx, w / 2 - 6, 16, 12, 6, '#5d4030');
}

function drawMotel(ctx, w, h) {
  fill(ctx, 0, 0, w, h, '#d4c4a4');
  fill(ctx, 0, 0, w, 10, '#3d5d6b');
  // doors
  fill(ctx, 8, 10, 4, 4, '#5d4030');
  fill(ctx, 14, 10, 4, 4, '#5d4030');
  fill(ctx, 20, 10, 4, 4, '#5d4030');
  // sign
  fill(ctx, w / 2 - 7, 10, 14, 5, '#d43f2f');
}

function drawWaterTower(ctx, w, h) {
  fill(ctx, 0, 0, w, h, 'transparent');
  // legs
  fill(ctx, w / 2 - 8, h - 10, 4, 10, '#5d4030');
  fill(ctx, w / 2 + 4, h - 10, 4, 10, '#5d4030');
  // tank
  fill(ctx, w / 2 - 9, 6, 18, 8, '#e8e2d4');
  fill(ctx, w / 2 - 9, 6, 18, 4, '#d4c4a4');
  fill(ctx, w / 2 - 4, 4, 8, 4, '#c8b48a');
}

function drawShop(ctx, w, h) {
  fill(ctx, 0, 0, w, h, '#c8b48a');
  fill(ctx, 0, 0, w, 6, '#3d5d6b');
  fill(ctx, 0, 0, 10, 6, '#d43f2f');
  fill(ctx, w / 2 - 7, h - 10, 14, 7, '#5d4030');
}

function drawBurgerDog(ctx, w, h) {
  // kiosk walls
  fill(ctx, 0, 0, w, h, '#e8e2d4');
  fill(ctx, 0, h - 4, w, 4, '#b8a888');
  // red roof band + sign
  fill(ctx, 0, 0, w, 12, '#d43f2f');
  fill(ctx, 0, 12, w, 2, '#2b1e18');
  ctx.fillStyle = '#f5dfa0';
  ctx.font = 'bold 8px monospace';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('BURGER DOG', w / 2, 7);
  // service window + counter
  fill(ctx, 8, 16, w - 16, 10, '#3d5d6b');
  fill(ctx, 8, 16, w - 16, 2, '#c8b48a');
  fill(ctx, 6, 27, w - 12, 4, '#5d4030');
  // door on the right
  fill(ctx, w - 16, 33, 9, 15, '#5d4030');
  fill(ctx, w - 15, 34, 7, 13, '#3d2c22');
  // giant burger emblem on the left wall
  const bx = 18, by = 38;
  fill(ctx, bx - 7, by - 5, 14, 3, '#d8a45a'); // top bun
  fill(ctx, bx - 6, by - 6, 12, 1, '#e8c47a'); // bun highlight
  fill(ctx, bx - 8, by - 2, 16, 2, '#7faa3a'); // lettuce
  fill(ctx, bx - 7, by, 14, 3, '#5d4030');     // patty
  fill(ctx, bx - 7, by + 3, 14, 3, '#d8a45a'); // bottom bun
}

// ---- gas pump ----
function drawPump(ctx, w, h) {
  fill(ctx, 0, 0, w, h, 'transparent');
  // base
  fill(ctx, w / 2 - 8, h - 4, 16, 4, '#5d4030');
  // body
  fill(ctx, w / 2 - 6, 6, 12, h - 10, '#d43f2f');
  fill(ctx, w / 2 - 5, 8, 10, 5, '#2f9a2f');
  fill(ctx, w / 2 - 4, 14, 8, 3, '#3d3d3d');
  // cap + hose
  fill(ctx, w / 2 - 3, 2, 6, 4, '#3d3d3d');
  fill(ctx, w / 2 + 6, 10, 2, 9, '#3d3d3d');
}

// ---- parked car ----
function drawParkedCar(ctx, w, h) {
  // same portrait proportions as the drivable cars, flat grey paint
  drawCarShape(ctx, w, h, {
    outline: '#1a1a1a',
    body: '#9a9a9a',
    stripe: '#6a6a6a',
    window: '#3d3d3d',
    tire: '#2b2b2b',
    headlight: '#e8e2d4',
  }, 'sedan');
}

// ---- HUD elements ----
function drawSpeedometer(ctx, w, h) {
  fill(ctx, 0, 0, w, h, '#3d2c22');
  // dial
  ctx.fillStyle = '#c8b48a';
  ctx.beginPath();
  ctx.arc(w / 2, h / 2, w / 2 - 3, 0, Math.PI * 1.5);
  ctx.fill();
  // needle
  ctx.strokeStyle = '#d43f2f';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(w / 2, h / 2);
  ctx.lineTo(w / 2 + w / 2 - 6, h / 2 - 8);
  ctx.stroke();
}

function drawFuelGauge(ctx, w, h) {
  fill(ctx, 0, 0, w, h, '#3d2c22');
  // tank
  ctx.fillStyle = '#e8e2d4';
  ctx.fillRect(6, h / 2 - 6, w - 12, 12);
  ctx.strokeStyle = '#d43f2f';
  ctx.lineWidth = 2;
  ctx.strokeRect(6, h / 2 - 6, w - 12, 12);
}

function drawMinimap(ctx, w, h) {
  fill(ctx, 0, 0, w, h, '#2b2415');
  // border
  ctx.strokeStyle = '#c8b48a';
  ctx.lineWidth = 2;
  ctx.strokeRect(0, 0, w - 1, h - 1);
}

// ---- fountain (stone basin + water, §6.1 plaza centrepiece) ----
function drawFountain(ctx, w, h) {
  ctx.clearRect(0, 0, w, h);
  const cx = w / 2, cy = h / 2;
  // stone basin: outer rim, lit upper-left, shadowed lower-right
  ctx.fillStyle = '#6d6154';
  ctx.beginPath(); ctx.arc(cx, cy, 46, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = '#8d8172';
  ctx.beginPath(); ctx.arc(cx, cy - 1, 43, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = '#a89b89';
  ctx.beginPath(); ctx.arc(cx - 2, cy - 3, 39, 0, Math.PI * 2); ctx.fill();
  // stone speckles on the rim
  const rimCols = ['#7a6d5e', '#988b7a', '#5d5347'];
  for (let i = 0; i < 46; i++) {
    const a = ((i * 137) % 360) * Math.PI / 180;
    const r = 36 + ((i * 53) % 9);
    ctx.fillStyle = rimCols[i % 3];
    ctx.fillRect(cx + Math.cos(a) * r - 1, cy + Math.sin(a) * r - 1, 2, 2);
  }
  // water: deep basin, lighter mid, shimmer streaks
  ctx.fillStyle = '#33607e';
  ctx.beginPath(); ctx.arc(cx, cy, 32, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = '#4a7f9e';
  ctx.beginPath(); ctx.arc(cx, cy, 25, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = '#6fa8c4';
  ctx.fillRect(cx - 16, cy - 10, 11, 2);
  ctx.fillRect(cx + 3, cy + 5, 13, 2);
  ctx.fillRect(cx - 6, cy + 15, 9, 2);
  ctx.fillRect(cx + 8, cy - 16, 7, 2);
  // centre pedestal + spout
  ctx.fillStyle = '#8d8172';
  ctx.fillRect(cx - 5, cy - 13, 10, 26);
  ctx.fillStyle = '#a89b89';
  ctx.fillRect(cx - 5, cy - 13, 10, 5);
  ctx.fillStyle = '#5d5347';
  ctx.fillRect(cx - 5, cy + 9, 10, 4);
  ctx.fillStyle = '#9fd0e4';
  ctx.fillRect(cx - 2, cy - 20, 4, 9);
  ctx.fillRect(cx - 6, cy - 14, 3, 2);
  ctx.fillRect(cx + 3, cy - 14, 3, 2);
}

// ---- title screen ----
function drawTitle(ctx, w, h) {
  fill(ctx, 0, 0, w, h, '#1a1410');
  // golden glow
  const g = ctx.createRadialGradient(w / 2, h / 2, 10, w / 2, h / 2, w / 2);
  g.addColorStop(0, 'rgba(255, 200, 120, 0.35)');
  g.addColorStop(1, 'rgba(0, 0, 0, 0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, w, h);
  // text
  ctx.fillStyle = '#e8e2d4';
  ctx.font = 'bold 42px monospace';
  ctx.textAlign = 'center';
  ctx.fillText('DUST VALLEY', w / 2, h / 2 - 40);
  ctx.fillStyle = '#c8b48a';
  ctx.font = '15px monospace';
  ctx.fillText('press ENTER or SPACE to drive', w / 2, h / 2 + 4);
  ctx.fillStyle = '#d4a56a';
  ctx.font = '12px monospace';
  ctx.fillText('↑ accelerate    ↓ brake / reverse', w / 2, h / 2 + 34);
  ctx.fillText('← → steer    SPACE boost    SHIFT handbrake', w / 2, h / 2 + 52);
  ctx.fillText('E eat / refuel / repair    Esc pause', w / 2, h / 2 + 70);
  ctx.fillStyle = '#d4a56a';
  ctx.fillText('GARAGE: stop at the MECHANIC SHOP, press 1-4', w / 2, h / 2 + 90);
  ctx.fillStyle = '#8a7a5a';
  ctx.font = '10px monospace';
  ctx.fillText('free roam the desert — no finish line', w / 2, h / 2 + 120);
}

// ---- pause screen ----
function drawPause(ctx, w, h) {
  fill(ctx, 0, 0, w, h, '#1a1410');
  ctx.fillStyle = '#e8e2d4';
  ctx.font = 'bold 36px monospace';
  ctx.textAlign = 'center';
  ctx.fillText('PAUSED', w / 2, h / 2 - 10);
  ctx.fillStyle = '#c8b48a';
  ctx.font = '16px monospace';
  ctx.fillText('Esc to resume', w / 2, h / 2 + 22);
}

function drawCarSprite(game, key, palette) {
  const base = key.startsWith('ai_') ? 'car_' + key.slice(3) : key;
  const shape = base === 'car_comet' ? 'racer'
    : base === 'car_boulder' ? 'pickup'
    : base === 'car_ridge' ? 'jeep' : 'sedan';
  const canvas = makeCanvas(22, 36);
  const ctx = ctx2d(canvas);
  drawCarShape(ctx, 22, 36, palette, shape);
  return game.textures.addCanvas(key, canvas);
}

function drawBuilding(game, key, drawFn, w, h) {
  const canvas = makeCanvas(w, h);
  const ctx = ctx2d(canvas);
  drawFn(ctx, w, h);
  return game.textures.addCanvas(key, canvas);
}

function generateTextures(game) {
  // sand tile
  const sand = makeCanvas(64, 64);
  const sct = ctx2d(sand);
  drawSand(sct, 64, 64);
  game.textures.addCanvas('sand', sand);

  // road tile
  const road = makeCanvas(64, 64);
  const rct = ctx2d(road);
  drawRoad(rct, 64, 64);
  game.textures.addCanvas('road', road);

  // canyon wall (horizontal)
  const wall = makeCanvas(64, 32);
  const wtx = ctx2d(wall);
  drawWall(wtx, 64, 32);
  game.textures.addCanvas('wall', wall);

  // cacti
  const cacti = makeCanvas(16, 16);
  const ctx = ctx2d(cacti);
  drawCactus(ctx, 16, 16);
  game.textures.addCanvas('cactus', cacti);

  // rock
  const rock = makeCanvas(16, 16);
  const rtk = ctx2d(rock);
  drawRock(rtk, 16, 16);
  game.textures.addCanvas('rock', rock);

  // parked car
  const parked = makeCanvas(22, 36);
  const pkx = ctx2d(parked);
  drawParkedCar(pkx, 22, 36);
  game.textures.addCanvas('parked_car', parked);

  // gas pump
  const pump = makeCanvas(24, 26);
  const pmx = ctx2d(pump);
  drawPump(pmx, 24, 26);
  game.textures.addCanvas('pump', pump);

  // 4 car variants
  drawCarSprite(game, 'car_comet', {
    outline: '#1a1a1a',
    body: '#d43f2f',
    stripe: '#e8e2d4',
    window: '#3d3d3d',
    tire: '#2b2b2b',
    headlight: '#e8e2d4',
  });
  drawCarSprite(game, 'car_boulder', {
    outline: '#1a1a1a',
    body: '#c8a878',
    stripe: '#5d4030',
    window: '#3d3d3d',
    tire: '#2b2b2b',
    headlight: '#e8e2d4',
  });
  drawCarSprite(game, 'car_mosey', {
    outline: '#1a1a1a',
    body: '#3d5d6b',
    stripe: '#e8e2d4',
    window: '#3d3d3d',
    tire: '#2b2b2b',
    headlight: '#e8e2d4',
  });
  drawCarSprite(game, 'car_ridge', {
    outline: '#1a1a1a',
    body: '#3d7a3d',
    stripe: '#5d4030',
    window: '#3d3d3d',
    tire: '#2b2b2b',
    headlight: '#e8e2d4',
  });

  // AI variants — same 4 models with color-variant palettes
  drawCarSprite(game, 'ai_comet', {
    outline: '#1a1a1a',
    body: '#2b4a6b',
    stripe: '#e8e2d4',
    window: '#3d3d3d',
    tire: '#2b2b2b',
    headlight: '#e8e2d4',
  });
  drawCarSprite(game, 'ai_boulder', {
    outline: '#1a1a1a',
    body: '#d4c4a4',
    stripe: '#5d4030',
    window: '#3d3d3d',
    tire: '#2b2b2b',
    headlight: '#e8e2d4',
  });
  drawCarSprite(game, 'ai_mosey', {
    outline: '#1a1a1a',
    body: '#6b8a9a',
    stripe: '#e8e2d4',
    window: '#3d3d3d',
    tire: '#2b2b2b',
    headlight: '#e8e2d4',
  });
  drawCarSprite(game, 'ai_ridge', {
    outline: '#1a1a1a',
    body: '#4a6b3d',
    stripe: '#5d4030',
    window: '#3d3d3d',
    tire: '#2b2b2b',
    headlight: '#e8e2d4',
  });

  // buildings
  drawBuilding(game, 'gas_station', drawGasStation, 96, 64);
  drawBuilding(game, 'mechanic_shop', drawMechanic, 96, 64);
  drawBuilding(game, 'diner', drawDiner, 80, 48);
  drawBuilding(game, 'motel', drawMotel, 80, 48);
  drawBuilding(game, 'water_tower', drawWaterTower, 48, 48);
  drawBuilding(game, 'shop', drawShop, 64, 48);
  drawBuilding(game, 'burger_dog', drawBurgerDog, 80, 48);
  drawBuilding(game, 'garage_sign', drawGarageSign, 140, 28);

  // fountain plaza centrepiece
  const fountain = makeCanvas(96, 96);
  drawFountain(ctx2d(fountain), 96, 96);
  game.textures.addCanvas('fountain', fountain);

  // HUD / title
  const speed = makeCanvas(96, 96);
  const spctx = ctx2d(speed);
  drawSpeedometer(spctx, 96, 96);
  game.textures.addCanvas('speedometer', speed);

  const fuel = makeCanvas(96, 32);
  const fcx = ctx2d(fuel);
  drawFuelGauge(fcx, 96, 32);
  game.textures.addCanvas('fuel_gauge', fuel);

  const minimap = makeCanvas(120, 90);
  const mmctx = ctx2d(minimap);
  drawMinimap(mmctx, 120, 90);
  game.textures.addCanvas('minimap_frame', minimap);

  const title = makeCanvas(480, 360);
  const titlectx = ctx2d(title);
  drawTitle(titlectx, 480, 360);
  game.textures.addCanvas('title', title);

  const pause = makeCanvas(480, 360);
  const pausectx = ctx2d(pause);
  drawPause(pausectx, 480, 360);
  game.textures.addCanvas('pause', pause);

  // dust particle (small)
  const dust = makeCanvas(6, 6);
  const dustctx = ctx2d(dust);
  fill(dustctx, 0, 0, 6, 6, '#d4a56a');
  game.textures.addCanvas('dust', dust);

  // skid mark
  const skid = makeCanvas(8, 6);
  const skctx = ctx2d(skid);
  fill(skctx, 0, 0, 8, 6, '#3d2c22');
  game.textures.addCanvas('skid', skid);

  // Crisp pixels everywhere; repeat-wrapping for the tiling ground textures.
  const NEAREST = Phaser.Textures.FilterMode.NEAREST;
  for (const key of game.textures.getTextureKeys()) {
    const tex = game.textures.get(key);
    if (tex && tex.setFilter) tex.setFilter(NEAREST);
  }
  for (const key of ['sand', 'road', 'wall']) {
    const tex = game.textures.get(key);
    if (tex && tex.setWrap) tex.setWrap(Phaser.Textures.WrapMode.REPEAT);
  }
}

function refreshTextures(game) {
  // No-op: textures created once at boot; nothing to refresh here.
  return game;
}
