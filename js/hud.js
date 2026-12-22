// js/hud.js
// Screen-fixed HUD: speedometer, fuel/damage bars, minimap, prompts, popups.
//
// Split-screen: each seat gets its own HUD. With two seats the layout goes
// compact (no minimap, smaller gauge) and everything lives in 0..320
// viewport-local coordinates — scrollFactor-0 objects render at the same
// viewport-relative spot in every camera, so each seat's HUD only shows up
// in its own viewport once the other camera ignores it.

const MINIMAP = { x: 478, y: 12, w: 150, h: 104 };

// Camera zoom renders this 640x400 layout space at TEX_SCALE x pixels
// (RESOLUTION-PLAN.md): coordinates stay in layout space, font sizes multiply
// by this so glyphs rasterize at native resolution instead of being magnified.
const UI = (typeof TEX_SCALE === 'number' && TEX_SCALE > 0) ? TEX_SCALE : 1;
// Raster objects (text) carry UI x texels but camera zoom magnifies every
// scrollFactor-0 object by TEX_SCALE about the viewport centre, so each one
// scales back down by this to land 1:1 on screen. Vector geometry (gfx) is
// exempt: zoom magnifies it uniformly and that is the intended look.
const US = 1 / UI;
// Every HUD string uses this pixel font (loaded as 'RacerHud' via FontFace in
// bootGame(), js/main.js — falls back to monospace if the file is missing).
// Text renders at native res then scales to exactly TEX_SCALE display pixels
// per layout px, so glyphs land sharp instead of fuzzy magnified
// (PLAN §15 / RESOLUTION-PLAN.md).
const HUD_FONT = 'RacerHud, monospace';
// Service prompts (§17) use the DOM furniture's monospace UI stack — the
// join panel / fountain panel / vvp strip family — instead of the gauge
// pixel font: crisper at the smaller service-prompt size and consistent
// with the panels the prompts sit under.
const UI_FONT = "ui-monospace, 'Cascadia Mono', Consolas, monospace";
// Service-plate palette (§17): the fountain panel's plate, shared by every
// service prompt — rounded dark plate, hairline border, soft shadow.
const PLATE_FILL = 0x1a1410;   // rgba(26,20,16,0.92)
const PLATE_BORDER = 0xc8b48a;
const PLATE_SHADOW = 0x0d0a07;
const STRIP_READY = '#f5dfa0';
const STRIP_DIM = '#8a7a62';
// Text shadow: keeps every glyph legible over sand / sky / night tints.
const HUD_SHADOW = { color: '#14100a', blur: 0, offsetX: 1, offsetY: 1 };
// dark chip behind the bottom-left label column so small glyphs stay
// legible over sand / asphalt without paying for big fonts
const HUD_CHIP = 'rgba(20,14,10,0.78)';

// ---- left-end bar icons (fuel: gas can, damage: car side profile) ----
// drawn on gfx AFTER their bar fills, so they sit overtop them; each is a
// bright parchment silhouette backed by a dark block 1 px larger (the same
// trick as the text shadow), which keeps it legible over any fill colour.
const ICON_INK = 0x14100a;
const ICON_PAPER = 0xf0e2c0;

// gas can: can body + carry handle + filler cap, ~6 x 7 px, (x, y) = top-left
function drawGasCan(g, x, y) {
  g.fillStyle(ICON_INK, 0.95);
  g.fillRect(x - 1, y + 0.5, 8, 7.5);   // body backer
  g.fillRect(x, y - 1, 6, 2.5);         // handle backer
  g.fillRect(x + 3.5, y - 0.5, 2.5, 2); // cap backer
  g.fillStyle(ICON_PAPER, 1);
  g.fillRect(x, y + 1.5, 6, 5.5);       // body
  g.fillRect(x + 1, y, 4, 1.5);         // handle
  g.fillRect(x + 4.3, y + 0.5, 1.4, 1); // cap
}

// car side profile: cabin + body slab + two wheels, ~8 x 7 px, nose left,
// (x, y) = top-left
function drawCarProfile(g, x, y) {
  g.fillStyle(ICON_INK, 0.95);
  g.fillRect(x - 1, y + 1.5, 10, 4.5);  // body backer
  g.fillRect(x + 1.5, y - 1, 6, 4);     // cabin backer
  g.fillCircle(x + 1.8, y + 5.6, 2.1);  // front wheel backer
  g.fillCircle(x + 6.2, y + 5.6, 2.1);  // rear wheel backer
  g.fillStyle(ICON_PAPER, 1);
  g.fillRect(x, y + 2.5, 8, 2.5);       // body
  g.fillRect(x + 2.5, y, 3.5, 3);       // cabin
  g.fillCircle(x + 1.8, y + 5.6, 1.1);  // front wheel
  g.fillCircle(x + 6.2, y + 5.6, 1.1);  // rear wheel
}

function createHud(scene, seat, twoPlayer) {
  const compact = !!twoPlayer;
  // Camera zoom maps a scrollFactor-0 position p to zoom*(p - C) + camOffset + C,
  // C = (vw/2, vh/2): the pivot is each camera's own viewport centre and the
  // viewport's canvas offset lands after scaling, so one position lands in every
  // camera. A layout point q must sit at p = q + (vw/4, vh/4) to render at
  // zoom*q inside its seat viewport: 1P -> (320,200), both split seats ->
  // (160,200); the ignore lists, not position, pick which camera owns a seat.
  const VW = compact ? GAME_WIDTH / 2 : GAME_WIDTH;
  const OX = VW / 4;
  const OY = GAME_HEIGHT / 4;
  // Touch mode (PLAN §3): the on-screen button row owns the top-left corner of
  // the screen, so indicators move out of it, and phone-sized screens get
  // bigger text (the FIT-scaled 640x400 canvas renders close to 1:1 there).
  // Compact (2P) keeps the small text but honors the overlay in §24 below:
  // seat 1's top row owns the top-right corner, so its seat tag yields.
  const touchMode = document.documentElement.classList.contains('touch-mode');
  const touch = !compact && touchMode;

  const hud = {
    scene,
    seat,
    compact,
    touch,
    ox: OX,
    oy: OY,
    gfx: scene.add.graphics().setScrollFactor(0).setDepth(100).setPosition(OX, OY),
    popupTimer: 0,
    prompt: '',
  };

  // layout geometry: 1P fills the 640x400 screen, 2P packs into a 320x400
  // viewport per seat
  const L = compact
    ? {
        gaugeCx: 44, gaugeCy: 330, gaugeR: 34,
        speedY: 326, speedSize: 12, mphY: 341, mphSize: 6,
        barX: 88, barW: 200, pctSize: 6,
        promptX: 160, promptSize: 8,
        popupX: 160, popupSize: 10,
      }
    : {
        gaugeCx: 58, gaugeCy: 328, gaugeR: 42,
        speedY: 324, speedSize: 14, mphY: 343, mphSize: 7,
        barX: 112, barW: 150, pctSize: 6,
        promptX: 320, promptSize: 8,
        popupX: 320, popupSize: 12,
      };
  if (touch) {
    L.speedSize += 2; L.mphSize += 1;
    L.pctSize += 1;
    L.promptSize += 2; L.popupSize += 2;
  }
  for (const k of ['speedSize', 'mphSize', 'pctSize',
                   'promptSize', 'popupSize']) {
    L[k] *= UI;
  }
  hud.layout = L;

  const text = (x, y, size, color) => scene.add.text(OX + x, OY + y, '', {
    fontFamily: HUD_FONT,
    fontSize: size + 'px',
    color,
    shadow: HUD_SHADOW,
  }).setScrollFactor(0).setDepth(101).setScale(US);

  // fuel / damage / boost percentages: small labels centred INSIDE their own
  // bars — the standalone FUEL/DAMAGE/BOOST chips and the car name/blurb line
  // are gone, the bars carry the numbers themselves
  hud.fuelPct = text(L.barX + L.barW / 2, 321, L.pctSize, '#f0e2c0').setOrigin(0.5);
  hud.dmgPct = text(L.barX + L.barW / 2, 349.5, L.pctSize, '#f0e2c0').setOrigin(0.5);
  hud.boostPct = text(L.barX + L.barW / 2, 360.5, L.pctSize, '#f0e2c0').setOrigin(0.5);
  // the word BOOST at the left end of the boost bar, over it (depth 101 like
  // every HUD string; the fuel/damage left-end icons are drawn on gfx, under
  // this layer, after the bar fills they sit on top of)
  hud.boostLabel = text(L.barX + 3, 360.5, L.pctSize, '#ffd24a')
    .setOrigin(0, 0.5).setText('BOOST');

  // ability key letter (§6.6): the seat's current 'ability' bind drawn
  // INSIDE the dial circle, so the activation key is always visible
  // (default F, seat 2 G, rebindable in the controls panel)
  hud.abilityKeyText = text(0, 0, (touch ? 11 : 9) * UI, '#1a1410').setOrigin(0.5).setVisible(false);

  hud.speedText = scene.add.text(OX + L.gaugeCx, OY + L.speedY, '0', {
    fontFamily: HUD_FONT, fontSize: L.speedSize + 'px', color: '#f0e2c0', align: 'center', shadow: HUD_SHADOW,
  }).setOrigin(0.5).setScrollFactor(0).setDepth(101).setScale(US);

  hud.mphText = scene.add.text(OX + L.gaugeCx, OY + L.mphY, 'MPH', {
    fontFamily: HUD_FONT, fontSize: L.mphSize + 'px', color: '#c8b48a', align: 'center', shadow: HUD_SHADOW,
  }).setOrigin(0.5).setScrollFactor(0).setDepth(101).setScale(US);

  // Service prompt line (§17): restyled onto the shared plate — UI monospace
  // stack at the smaller service size, no inline background; the rounded dark
  // plate is drawn behind it on gfx (see updateHud) so prompt and strip share
  // one renderer.
  hud.promptText = scene.add.text(OX + L.promptX, OY + 376, '', {
    fontFamily: UI_FONT, fontSize: L.promptSize + 'px', color: '#f0e2c0', align: 'center', shadow: HUD_SHADOW,
  }).setOrigin(0.5).setScrollFactor(0).setDepth(120).setScale(US);

  // ---- service action strip (§17): the fountain's number-key menu lives on
  // the same footing as the shop prompt — one crisp line of per-item Texts,
  // blocked items dimmed instead of vanishing (the strip doubles as the key
  // map). setServiceStrip(null) hides it; main.js drives it from the fountain
  // menu and nothing else (for now). ----
  hud.stripTexts = [];
  hud.stripState = null; // entries or null — probes read this
  const mkStripText = () => scene.add.text(OX + L.promptX, OY + 376, '', {
    fontFamily: UI_FONT, fontSize: L.promptSize + 'px', color: STRIP_READY, shadow: HUD_SHADOW,
  }).setOrigin(0, 0.5).setScrollFactor(0).setDepth(120).setScale(US).setVisible(false);
  hud.setServiceStrip = (entries) => {
    hud.stripState = entries && entries.length ? entries : null;
    if (!hud.stripState) {
      for (const t of hud.stripTexts) t.setVisible(false);
      return;
    }
    while (hud.stripTexts.length < hud.stripState.length) {
      const t = mkStripText();
      hud.stripTexts.push(t);
      hud.objects.push(t);
    }
    // t.width / t.height are the raw texture sizes — the UI-scaled font makes
    // them UI x layout units — so every span here scales back by US to lay
    // out in the same layout space gfx draws the plate in
    const GAP = 5;
    let total = 0;
    for (let i = 0; i < hud.stripState.length; i++) {
      const t = hud.stripTexts[i];
      const entry = hud.stripState[i];
      if (t.__txt !== entry.text) { t.__txt = entry.text; t.setText(entry.text); }
      t.setVisible(true);
      const col = entry.ready ? STRIP_READY : STRIP_DIM;
      if (t.__col !== col) { t.__col = col; t.setColor(col); }
      total += t.width * US;
    }
    total += GAP * (hud.stripState.length - 1);
    let x = L.promptX - total / 2;
    for (let i = 0; i < hud.stripState.length; i++) {
      const t = hud.stripTexts[i];
      t.setPosition(OX + x, OY + 376);
      x += t.width * US + GAP;
    }
    for (let i = hud.stripState.length; i < hud.stripTexts.length; i++) {
      hud.stripTexts[i].setVisible(false);
    }
  };

  // touch: pushed below the top-left button row instead of the top-center
  hud.popupText = scene.add.text(OX + L.popupX, OY + (touch ? 64 : 26), '', {
    fontFamily: HUD_FONT, fontSize: L.popupSize + 'px', color: '#f5dfa0', align: 'center', shadow: HUD_SHADOW,
    backgroundColor: 'rgba(26,20,16,0.6)', padding: { x: 7, y: 3 },
  }).setOrigin(0.5).setScrollFactor(0).setDepth(120).setScale(US).setAlpha(0);

  hud.objects = [
    hud.gfx, hud.fuelPct, hud.dmgPct, hud.boostPct, hud.boostLabel,
    hud.speedText, hud.mphText, hud.promptText, hud.popupText,
    hud.abilityKeyText,
  ];

  // ---- AI driver badge (shown while an AI mode drives this seat) ----
  hud.autoText = scene.add.text(
    OX + (compact ? 312 : 8),
    OY + (compact ? 24 : (touch ? 228 : 44)),
    compact ? 'AUTO' : 'AUTOPILOT — KID MODE',
    {
      fontFamily: HUD_FONT, fontSize: (touch ? 11 : 8) * UI + 'px',
      color: '#7fe0f0', shadow: HUD_SHADOW,
      backgroundColor: 'rgba(26,20,16,0.62)', padding: { x: 4, y: 2 },
    }
  ).setOrigin(compact ? 1 : 0, 0).setScrollFactor(0).setDepth(101).setScale(US).setVisible(false);
  hud.objects.push(hud.autoText);

  // ---- fountain mode readouts (§6.2–6.5): top-centre strip ----
  // only one mode runs at a time, so race POS/LAP, the staging slot line and
  // the tag IT banner share the same spot; the countdown gets the centre
  const modeX = compact ? 160 : 320;
  hud.raceText = text(modeX, 6, (touch ? 13 : 10) * UI, '#f5dfa0').setOrigin(0.5, 0).setVisible(false);
  // §19: the lap line under POS/LAP — live lap time (local GO clock, display
  // only) plus the room's best for this seat's car and the delta to it
  hud.lapText = text(modeX, touch ? 24 : 20, (touch ? 11 : 8) * UI, '#e8d0a0').setOrigin(0.5, 0).setVisible(false);
  hud.stageText = text(modeX, 6, (touch ? 12 : 9) * UI, '#f0b060').setOrigin(0.5, 0).setVisible(false);
  hud.tagText = text(modeX, 6, (touch ? 13 : 10) * UI, '#ff6a5a').setOrigin(0.5, 0).setVisible(false);
  hud.countText = scene.add.text(OX + modeX, OY + (compact ? 160 : 176), '', {
    fontFamily: HUD_FONT,
    fontSize: (touch ? 52 : 44) * UI + 'px',
    color: '#ffe066',
    fontStyle: 'bold', shadow: HUD_SHADOW,
  }).setOrigin(0.5).setScrollFactor(0).setDepth(110).setScale(US).setVisible(false);
  hud.objects.push(hud.raceText, hud.lapText, hud.stageText, hud.tagText, hud.countText);

  // §56 time-attack widget: top-centre, directly under the §19 lap line —
  // the live run clock, the ±delta flash and the course's top-4 board. Race
  // mode only (the mode block hides them everywhere else). Every recorded
  // number is the server's; the live clock is display only (taRun[seat]).
  const taY = touch ? 36 : 32;
  hud.taTimeText = text(modeX, taY, (touch ? 11 : 8) * UI, '#e8d0a0')
    .setOrigin(0.5, 0).setVisible(false);
  hud.taFlashText = text(modeX, taY + 10, (touch ? 10 : 7) * UI, '#6fbf5a')
    .setOrigin(0.5, 0).setVisible(false);
  hud.taBoardText = text(modeX, taY + 20, (touch ? 9 : 6) * UI, '#c8b48a')
    .setOrigin(0.5, 0).setVisible(false);
  hud.objects.push(hud.taTimeText, hud.taFlashText, hud.taBoardText);

  // ---- top-left live standings (§37): one line per racer during a race ----
  // pool of Texts, grown on demand; updateHud paints them from the snapshot
  // rows (pos/lap/fin), leader in gold, this seat in cyan. Touch mode skips
  // it entirely — the on-screen button row owns that corner.
  hud.rosterTexts = [];
  const mkRosterText = () => scene.add.text(OX + 8, OY + 62, '', {
    fontFamily: HUD_FONT,
    fontSize: (compact ? 7 : 8) * UI + 'px',
    color: '#f0e2c0',
    shadow: HUD_SHADOW,
    backgroundColor: 'rgba(20,14,10,0.78)',
    padding: { x: 4, y: 1 },
  }).setOrigin(0, 0).setScrollFactor(0).setDepth(101).setScale(US).setVisible(false);
  hud.mkRosterText = mkRosterText;
  // pre-created pool covers a full room; updateHud grows it past 6 if a
  // course ever allows more. In hud.objects so setHudVisible can hide them.
  for (let i = 0; i < 6; i++) {
    const t = mkRosterText();
    hud.rosterTexts.push(t);
    hud.objects.push(t);
  }

  // ---- 2P only: seat tag in the top-right corner ----
  // touch 2P (§24): seat 0 (P1) owns the right half — the arrow-key player —
  // so its top row (#tcTop) takes the top-right corner in landscape and its
  // tag yields there; each player's cluster marks their half. Seat 1's tag
  // lands on the screen's centre line, clear of every cluster.
  if (compact && !(touchMode && seat === 0)) {
    hud.seatText = scene.add.text(OX + 312, OY + 8, 'P' + (seat + 1), {
      fontFamily: HUD_FONT, fontSize: (11 * UI) + 'px', color: '#f0b060', shadow: HUD_SHADOW,
      backgroundColor: 'rgba(26,20,16,0.62)', padding: { x: 4, y: 2 },
    }).setOrigin(1, 0).setScrollFactor(0).setDepth(101).setScale(US);
    hud.objects.push(hud.seatText);
  }

  // ---- 1P + seat-1 HUD in 2P: online + sound indicators, minimap ----
  if (seat === 0) {
    // touch: bottom-left column above the gauge — the top-left corner belongs
    // to the on-screen button row
    hud.onlineText = text(8, touch ? 244 : 10, (touch ? 12 : 8) * UI, '#c8b48a').setText('OFFLINE')
      .setBackgroundColor('rgba(26,20,16,0.62)')
      .setPadding(4, 2, 4, 2);
    hud.soundText = text(8, touch ? 268 : 27, (touch ? 10 : 7) * UI, '#7faa6a');
    hud.objects.push(hud.onlineText, hud.soundText);

    if (!compact) {
      // minimap service labels so the garage is easy to find: one per
      // service the course actually carries, sitting just right of its
      // marker — a course without a shop gets no GARAGE label
      const mapPoint = (x, y) => ({
        x: MINIMAP.x + (x / WORLD.width) * MINIMAP.w,
        y: MINIMAP.y + (y / WORLD.height) * MINIMAP.h,
      });
      const mapLabel = (x, y, txt, color) => scene.add.text(OX + x, OY + y, txt, {
        fontFamily: HUD_FONT, fontSize: (touch ? 8 : 6) * UI + 'px', color, shadow: HUD_SHADOW,
      }).setOrigin(0, 0.5).setScrollFactor(0).setDepth(102).setScale(US);
      const LABELS = {
        gas: ['GAS', '#ffe066'],
        mechanic: ['GARAGE', '#7fe0f0'],
        burger: ['BURGER', '#f0905a'],
      };
      hud.mapLabels = [];
      for (const kind of Object.keys(LABELS)) {
        const spot = INTERACT[kind];
        if (!spot) continue;
        const p = mapPoint(spot.x, spot.y);
        const lbl = mapLabel(p.x + 5, p.y, LABELS[kind][0], LABELS[kind][1]);
        hud.mapLabels.push(lbl);
        hud.objects.push(lbl);
      }
    }
  }

  return hud;
}

function setHudVisible(hud, visible) {
  for (const o of hud.objects) o.setVisible(visible);
  // strip entries own their own visibility: un-hiding everything must not
  // resurrect a strip the fountain menu already closed
  if (hud.stripTexts && !hud.stripState) {
    for (const t of hud.stripTexts) t.setVisible(false);
  }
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
  // gas can overtop the bar's far left end
  drawGasCan(g, bx + 2, 317.5);

  g.fillStyle(0x1f1a14, 0.85);
  g.fillRect(bx, 345, bw, 9);
  g.lineStyle(1, 0xc8b48a, 0.7);
  g.strokeRect(bx, 345, bw, 9);
  g.fillStyle(0xd44a3a, 1);
  g.fillRect(bx + 2, 347, Math.max(0, (bw - 4) * car.damage), 5);
  // critical zone: final 10% of the bar costs extra top speed
  g.fillStyle(0xffd24a, 0.9);
  g.fillRect(bx + 2 + (bw - 4) * 0.9, 345, 1, 9);
  // car side profile overtop the bar's far left end
  drawCarProfile(g, bx + 1.5, 346);

  // ---- boost bar (filled by eating at the Burger Dog) ----
  const boost = Phaser.Math.Clamp(player.boost || 0, 0, 1);
  const boosting = !!player.boostActive;
  g.fillStyle(0x1f1a14, 0.85);
  g.fillRect(bx, 356, bw, 9);
  g.lineStyle(1, 0xc8b48a, 0.7);
  g.strokeRect(bx, 356, bw, 9);
  g.fillStyle(boosting ? 0xffe066 : boost >= 1 ? 0xffd24a : 0xd8843a, 1);
  g.fillRect(bx + 2, 358, Math.max(0, (bw - 4) * boost), 5);

  // ---- ability dial (right of the boost bar): cooldown sweep, ready flash,
  // active glow — §6.6 ----
  {
    const abDef = car.ability;
    const ax = bx + bw + 14, ay = 360.5, ar = 9;
    if (abDef) {
      const cd = player.abilityCd || 0;
      const active = (player.abilityActive || 0) > 0;
      g.fillStyle(0x1f1a14, 0.85);
      g.fillCircle(ax, ay, ar + 2.5);
      g.lineStyle(1, 0xc8b48a, 0.7);
      g.strokeCircle(ax, ay, ar + 2.5);
      if (cd > 0) {
        // cooling down: amber sweep draining clockwise from 12 o'clock
        const frac = Phaser.Math.Clamp(cd / (player.abilityCdMax || abDef.cd || 1), 0, 1);
        g.fillStyle(0x8a6a44, 0.95);
        g.beginPath();
        g.slice(ax, ay, ar, -Math.PI / 2, -Math.PI / 2 + frac * Math.PI * 2, false);
        g.fillPath();
      } else {
        g.fillStyle(active ? 0x6fbf5a : 0xf0b060, 1);
        g.fillCircle(ax, ay, ar);
      }
      // activation key label: whatever this seat's ability action is bound to
      // right now (prettyKeyName lives in keys.js, loaded before first frame)
      const bind = window.DustKeys ? DustKeys.bindsFor(hud.seat).ability : null;
      hud.abilityKeyText
        .setPosition(hud.ox + ax, hud.oy + ay)
        .setText(bind && bind.code ? prettyKeyName(bind.code).charAt(0) : '')
        .setVisible(true);
    } else {
      hud.abilityKeyText.setVisible(false);
    }
  }

  // ---- fountain mode readouts (§6.2–6.5) ----
  {
    const sc = hud.scene;
    const info = sc && sc.modeInfo;
    hud.raceText.setVisible(false);
    hud.lapText.setVisible(false);
    hud.stageText.setVisible(false);
    hud.tagText.setVisible(false);
    hud.countText.setVisible(false);
    hud.taTimeText.setVisible(false);
    hud.taFlashText.setVisible(false);
    hud.taBoardText.setVisible(false);

    // the minimap hides for tag — its service labels go with it
    const mapOn = !hud.compact && !(info && info.kind === 'tag');
    for (const lbl of hud.mapLabels || []) lbl.setVisible(mapOn);

    if (info && info.kind === 'race') {
      // §60: enrollment is opt-in — an online seat off the grid gets the
      // join banner through stage + countdown (the countdown digit rides
      // countText); the POS line only reads for seats actually in the race
      const online = !!local.net;
      const enrolled = online && sc.isRaceEnrolled ? sc.isRaceEnrolled(local) : false;
      const row = local.net && local.net.playerId && remotes
        ? remotes.row(local.net.playerId) : null;
      if (info.phase === 'stage') {
        hud.stageText
          .setText(online && !enrolled
            ? 'PRESS E TO JOIN — RACE STARTING'
            : 'SLOT ' + ((local.stageIndex || 0) + 1) + ' — WAITING FOR GRID')
          .setVisible(true);
      } else if (info.phase === 'countdown' && online && !enrolled) {
        hud.stageText
          .setText('PRESS E TO JOIN — RACE STARTING')
          .setVisible(true);
      } else if (row && enrolled) {
        const total = sc.raceTotal || row.pos || 1;
        // §59: the lap line honors the room's race total (scene.raceLaps,
        // cached from the wire) instead of a hard-coded 3
        const lapTotal = sc.raceLaps || 3;
        hud.raceText
          .setText('POS ' + (row.pos || 1) + '/' + total +
                  '  ·  LAP ' + Math.min(row.lap || 1, lapTotal) + '/' + lapTotal)
          .setVisible(true);
        // §19 lap line: '0:42.31 · BEST 0:39.87 (-2.44)'. The live lap runs
        // off the local GO clock (display only — fine for a readout); the
        // BEST is the server's record for this seat's car, and the delta is
        // the live lap against it. Mid-race joiners have no GO clock: best
        // only. Racing phase only — the results panel owns the finish screen.
        let lapLine = '';
        if (info.phase === 'racing') {
          const fmtT = (t) => {
            const m = Math.floor(t / 60);
            const s = t - m * 60;
            return m > 0 ? m + ':' + (s < 10 ? '0' : '') + s.toFixed(2)
                         : s.toFixed(2) + 's';
          };
          const course = (local.net && local.net.course) || '';
          const car = (local.net && local.net.car) || '';
          const rec = course && car && sc.bestLaps
            ? sc.bestLaps[course + ':' + car] : null;
          const bestMs = rec ? Number(rec.ms) || 0 : 0;
          const live = sc.goAtMs ? (performance.now() - sc.goAtMs) / 1000 : null;
          if (live != null) {
            lapLine = fmtT(live);
            if (bestMs > 0) {
              const d = live - bestMs / 1000;
              lapLine += ' · BEST ' + fmtT(bestMs / 1000) + ' (' +
                         (d < 0 ? '-' : '+') + Math.abs(d).toFixed(2) + ')';
            }
          } else if (bestMs > 0) {
            lapLine = 'BEST ' + fmtT(bestMs / 1000);
          }
        }
        if (lapLine) hud.lapText.setText(lapLine).setVisible(true);
      }

      // §56 time-attack widget: the live run clock (ta_run started it on the
      // line), the best run to beat + its holder, the ±delta flash and the
      // top-4 board. Per seat — taRun is indexed by the local seat.
      {
        const seat = hud.seat;
        const run = sc.taRun && sc.taRun[seat];
        const fmtTA = (ms) => {
          const t = (Number(ms) || 0) / 1000;
          const m = Math.floor(t / 60);
          const s = t - m * 60;
          return m > 0 ? m + ':' + (s < 10 ? '0' : '') + s.toFixed(2)
                       : s.toFixed(2) + 's';
        };
        const board = Array.isArray(sc.taBoard) ? sc.taBoard : [];
        const best = board.length ? board[0] : null;
        let taLine = '';
        if (run && run.runAtMs > 0 && info.phase === 'racing') {
          taLine = 'TA ' + fmtTA(performance.now() - run.runAtMs);
        } else if (best) {
          taLine = 'BEST ' + fmtTA(best.ms) +
                   (best.name ? ' · ' + String(best.name).toUpperCase() : '');
        }
        if (taLine) hud.taTimeText.setText(taLine).setVisible(true);
        // ±delta flash: green ahead / red behind, ~2.5 s hold then fade
        const flash = hud.taFlash;
        if (flash && Number.isFinite(flash.delta)) {
          const age = performance.now() - flash.atMs;
          const HOLD = 2500;
          if (age < HOLD + 500) {
            hud.taFlashText
              .setText(flash.label + ' ' +
                       (flash.delta < 0 ? '-' : '+') +
                       Math.abs(flash.delta / 1000).toFixed(2))
              .setColor(flash.delta < 0 ? '#6fbf5a' : '#ff6a5a')
              .setAlpha(age > HOLD ? Math.max(0, 1 - (age - HOLD) / 500) : 1)
              .setVisible(true);
          } else {
            hud.taFlash = null;
          }
        }
        // the top-4 board, compact single line — shown for the whole race
        // mode (stage → results, per the locked resolution); the results
        // panel sits at 40% height and never collides with this top strip
        if (board.length) {
          const parts = [];
          for (let i = 0; i < Math.min(4, board.length); i++) {
            const r = board[i];
            parts.push((i + 1) + '.' + String(r.name || '?').toUpperCase()
                         .slice(0, 8) + ' ' + fmtTA(r.ms));
          }
          hud.taBoardText.setText('BOARD ' + parts.join('  ')).setVisible(true);
        }
      }
    } else if (info && info.kind === 'tag') {
      // IT banner: name comes from the snapshot row (works for self and
      // remote ids alike). No round timer (§6.5): the role only changes hands
      // on a physical hit, so there is nothing to count down.
      let name = '???';
      const row = sc.tagIt && remotes ? remotes.row(sc.tagIt) : null;
      if (row && row.name) name = row.name;
      else if (sc.tagIt && local.net && local.net.name) name = local.net.name;
      hud.tagText
        .setText('IT — ' + String(name).toUpperCase())
        .setVisible(true);
    } else if (info && info.kind === 'dance') {
      // §14: the party banner — no standings, no timer, just the flag. The
      // strobe and roof lamps carry the visuals; this is the only readout.
      hud.tagText.setText('DANCE MODE').setVisible(true);
    }

    // 3-2-1 countdown, then the GO flash (§6.3)
    if (sc && sc.countdown != null) {
      hud.countText.setText(String(sc.countdown)).setVisible(true);
    } else if (sc && (sc.goFlash || 0) > 0) {
      hud.countText.setText('GO!').setVisible(true);
    }
  }

  // ---- top-left live standings (§37): race phase only, one line per racer
  // sorted by the server's pos. Leader in gold, this seat in cyan, finishers
  // flagged FIN. Hidden outside the racing phase / touch mode / <2 racers. ----
  {
    const roster = hud.rosterTexts || [];
    let shown = 0;
    const info = hud.scene && hud.scene.modeInfo;
    if (info && info.kind === 'race' && info.phase === 'racing' &&
        !hud.touch && remotes) {
      const rows = [];
      for (const id of remotes.playerIds()) {
        const r = remotes.row(id);
        if (r) rows.push({ id, r });
      }
      if (rows.length >= 2) {
        rows.sort((a, b) => ((a.r.pos || 999) - (b.r.pos || 999)) ||
                            ((a.r.ft || 1e9) - (b.r.ft || 1e9)));
        const y0 = hud.compact ? 42 : 62;
        const lineH = hud.compact ? 10 : 11;
        const myId = local.net && local.net.playerId;
        for (let i = 0; i < rows.length; i++) {
          let t = roster[i];
          if (!t) {
            t = hud.mkRosterText();
            roster.push(t);
            hud.objects.push(t);
          }
          const r = rows[i].r;
          const name = String(r.name || '???').toUpperCase().slice(0, 10);
          const txt = (i + 1) + '. ' + name + (r.fin ? ' FIN' : '');
          if (t.__txt !== txt) { t.__txt = txt; t.setText(txt); }
          const col = r.pos === 1 ? '#ffe066'
                    : (rows[i].id === myId ? '#7fe0f0' : '#f0e2c0');
          if (t.__col !== col) { t.__col = col; t.setColor(col); }
          t.setPosition(hud.ox + 8, hud.oy + y0 + i * lineH).setVisible(true);
          shown++;
        }
      }
    }
    for (let i = shown; i < roster.length; i++) roster[i].setVisible(false);
  }

  // ---- minimap (1P only — no room for it in split-screen; hidden for the
  // whole tag round, §6.5) ----
  if (!hud.compact && !(hud.scene.modeInfo && hud.scene.modeInfo.kind === 'tag')) {
    const { x: mx, y: my, w: mw, h: mh } = MINIMAP;
    // fully opaque: the map is a screen-fixed panel over the world, and any
    // transparency lets the sand-colored ground seep through and wash out
    // the road bands (§6.3 minimap)
    g.fillStyle(0x1a1410, 1);
    g.fillRect(mx - 4, my - 4, mw + 8, mh + 8);
    g.lineStyle(1, 0xc8b48a, 0.9);
    g.strokeRect(mx - 4, my - 4, mw + 8, mh + 8);
    g.fillStyle(0x8a6a44, 1);
    g.fillRect(mx, my, mw, mh);

    const sx = mw / WORLD.width;
    const sy = mh / WORLD.height;
    // canyon-wall band: the drivable extent reads at a glance on any course,
    // whatever its wall thickness
    {
      const wx = WORLD.wall * sx;
      const wy = WORLD.wall * sy;
      g.lineStyle(1, 0x6b5233, 0.7);
      g.strokeRect(mx + wx, my + wy, mw - 2 * wx, mh - 2 * wy);
    }
    // Band colours come from the surface registry, matching the world. The
    // four ring bands (top/bottom/left/right) read as ONE rounded-rect
    // annulus, not four overlapping rectangles: the world rounds its outer
    // corners and fillets the inner rim (js/roadlines.js OUTER_R / INNER_R),
    // so the map fills the outer rounded rect with the road colour and lays
    // the town hole back in with the panel's own sand — the hole is sand in
    // the world too, and Phaser's arc() has no counter-clockwise winding to
    // punch it out of a nonzero fill. Courses whose ring bands don't connect
    // at the corners keep the plain per-band rects.
    const bands = roadBands();
    const named = {};
    for (const b of bands) if (b.name) named[b.name] = b;
    const rT = named.top, rB = named.bottom;
    const rL = named.left, rR = named.right;
    const ringClosed = !!(rT && rB && rL && rR &&
      rT.x <= rL.x && rT.x + rT.w >= rR.x + rR.w &&
      rB.x <= rL.x && rB.x + rB.w >= rR.x + rR.w &&
      rL.y <= rT.y && rL.y + rL.h >= rB.y &&
      rR.y <= rT.y && rR.y + rR.h >= rB.y &&
      rL.x + rL.w < rR.x && rT.y + rT.h < rB.y);
    const X = (wx) => mx + wx * sx;
    const Y = (wy) => my + wy * sy;
    if (ringClosed) {
      // one average scale: the arcs are circles on a rect-projection, and at
      // panel size the difference between the axes is sub-texel
      const s = (sx + sy) / 2;
      const ox0 = Math.min(rT.x, rB.x, rL.x, rR.x);
      const ox1 = Math.max(rT.x + rT.w, rB.x + rB.w, rL.x + rL.w, rR.x + rR.w);
      const oy0 = Math.min(rT.y, rB.y, rL.y, rR.y);
      const oy1 = Math.max(rT.y + rT.h, rB.y + rB.h, rL.y + rL.h, rR.y + rR.h);
      const hx0 = rL.x + rL.w, hx1 = rR.x;
      const hy0 = rT.y + rT.h, hy1 = rB.y;
      const rOut = Math.min(RoadLines.OUTER_R * s,
        Math.min(ox1 - ox0, oy1 - oy0) / 2 - 0.5);
      const rIn = Math.min(RoadLines.INNER_R * s,
        Math.min(hx1 - hx0, hy1 - hy0) / 2 - 0.5);
      g.fillStyle(ROAD_SURFACES[rT.surface].minimap, 1);
      g.fillRoundedRect(X(ox0), Y(oy0),
        X(ox1) - X(ox0), Y(oy1) - Y(oy0), rOut);
      // the town hole: filled back in with the panel's own sand (the hole is
      // sand in the world too) — Phaser's arc() has no counter-clockwise
      // winding to punch it out of a nonzero fill
      g.fillStyle(0x8a6a44, 1);
      g.fillRoundedRect(X(hx0), Y(hy0),
        X(hx1) - X(hx0), Y(hy1) - Y(hy0), rIn);
    }
    // Appendages — and, when the ring doesn't close, the ring too. The plaza
    // band is the exception: the world paints it as a PLAZA_R circle around
    // the fountain (js/main.js), so the map mirrors the circle, not the
    // square band rect.
    const plazaBand = FOUNTAIN_ROAD.find((f) =>
      FOUNTAIN.x >= f.x && FOUNTAIN.x <= f.x + f.w &&
      FOUNTAIN.y >= f.y && FOUNTAIN.y <= f.y + f.h);
    for (const b of bands) {
      if (ringClosed && ['top', 'bottom', 'left', 'right'].includes(b.name)) {
        continue;
      }
      if (plazaBand && b === plazaBand) continue;
      g.fillStyle(ROAD_SURFACES[b.surface].minimap, 1);
      g.fillRect(X(b.x), Y(b.y), Math.max(1, b.w * sx), Math.max(1, b.h * sy));
    }
    if (plazaBand) {
      // one average scale, as for the ring arcs: at panel size the axis
      // difference is sub-texel
      const s = (sx + sy) / 2;
      g.fillStyle(ROAD_SURFACES[plazaBand.surface].minimap, 1);
      g.fillCircle(X(FOUNTAIN.x), Y(FOUNTAIN.y), PLAZA_R * s);
    }

    // corner-jump ramps (§6.4): the launch pads read as angled stubs diving
    // out of the road the way the world shows them — the pad body mirrored
    // from the baked strip's metrics (js/textures.js drawRampPad: the strip
    // runs stubL..padR with the entity anchor at RAMP_TEX.ax, so relative to
    // the anchor the throat starts RAMPS_HALF_L + 64 px back and the lip ends
    // RAMPS_HALF_L ahead). Asphalt like the road it leaves, with a pale lip
    // line so the jump is findable at a glance.
    for (const r of RAMPS) {
      const ux = Math.cos(r.angle), uy = Math.sin(r.angle);
      const vx = -uy, vy = ux;
      const t0 = -(RAMPS_HALF_L + 64), t1 = RAMPS_HALF_L;
      const cxw = r.x, cyw = r.y;
      const q = (t, w) => [
        X(cxw + ux * t + vx * w),
        Y(cyw + uy * t + vy * w),
      ];
      g.fillStyle(ROAD_SURFACES.asphalt.minimap, 1);
      g.beginPath();
      g.moveTo(...q(t0, -RAMPS_HALF_W));
      g.lineTo(...q(t0, RAMPS_HALF_W));
      g.lineTo(...q(t1, RAMPS_HALF_W));
      g.lineTo(...q(t1, -RAMPS_HALF_W));
      g.closePath();
      g.fillPath();
      g.lineStyle(1, ROAD_SURFACES.asphalt.line, 0.85);
      g.lineBetween(...q(t1, -RAMPS_HALF_W), ...q(t1, RAMPS_HALF_W));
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

    // race gates: a golden line across the road per gate, mirroring the
    // world's gate marking — the race layout of the loaded course, not a
    // fixed diagram. The finish reads brighter and thicker. Only while a
    // race runs and out of staging (matching the world's gate markings);
    // a course without an active race shows no gate lines.
    const raceFx = hud.scene.modeInfo && hud.scene.modeInfo.kind === 'race'
      && hud.scene.modeInfo.phase !== 'stage';
    if (raceFx) {
      for (let i = 0; i < RACE_GATES.length; i++) {
        const gate = RACE_GATES[i];
        const ln = GATE_LINES[i];
        const finish = gate.kind === 'finish';
        if (ln) {
          g.lineStyle(finish ? 2.5 : 1.5, finish ? 0xfff3c4 : 0xffe066, 0.9);
          g.lineBetween(mx + ln.x1 * sx, my + ln.y1 * sy,
                        mx + ln.x2 * sx, my + ln.y2 * sy);
        } else {
          // no marking for this gate: a small tick at the gate point
          g.lineStyle(1.5, finish ? 0xfff3c4 : 0xffe066, 0.9);
          g.lineBetween(mx + gate.x * sx - 2, my + gate.y * sy,
                        mx + gate.x * sx + 2, my + gate.y * sy);
        }
      }
    }

    // fountain plaza landmark (§6.1): blue dot with a soft ring
    {
      const fxp = mx + FOUNTAIN.x * sx;
      const fyp = my + FOUNTAIN.y * sy;
      g.lineStyle(1, 0x6fb8d8, 0.8);
      g.strokeCircle(fxp, fyp, 3.5);
      g.fillStyle(0x6fb8d8, 1);
      g.fillCircle(fxp, fyp, 2);
    }

    // service markers: one pulsing ring per service the course carries — the
    // fountain plaza has its own landmark dot below, so it's skipped here,
    // and unknown kinds get the parchment neutral
    const pulse = 2.4 + Math.sin((hud.scene.state.elapsed || 0) * 4) * 0.8;
    const SPOT_COLORS = { gas: 0xffe066, mechanic: 0x7fe0f0, burger: 0xf0905a };
    for (const kind of Object.keys(INTERACT)) {
      if (kind === 'fountain') continue;
      const spot = INTERACT[kind];
      const color = SPOT_COLORS[kind] || 0xf0e2c0;
      const gx = mx + spot.x * sx;
      const gy = my + spot.y * sy;
      g.lineStyle(1, color, 0.9);
      g.strokeCircle(gx, gy, pulse + 1.5);
      g.fillStyle(color, 1);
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

    // next-gate marker during a race (§6.4): pulsing gold ring on this
    // seat's next gate, read from its own snapshot row
    {
      const row = local.net && local.net.playerId && remotes
        ? remotes.row(local.net.playerId) : null;
      const info = hud.scene.modeInfo;
      if (info && info.kind === 'race' && info.phase !== 'stage' && row && !row.fin) {
        const gate = RACE_GATES[row.gate | 0] || RACE_GATES[0];
        const gp = { x: mx + gate.x * sx, y: my + gate.y * sy };
        const mp = 2.2 + Math.sin((hud.scene.state.elapsed || 0) * 6) * 1;
        g.lineStyle(1, 0xffe066, 0.9);
        g.strokeCircle(gp.x, gp.y, mp + 1.5);
        g.fillStyle(0xffe066, 1);
        g.fillCircle(gp.x, gp.y, 1.5);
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
  // car name / blurb line removed: the bars carry the percentages themselves
  // (small labels centred inside each bar, set below)
  // AI driver badge: 'kid' = full autopilot, 'assist' = AI steering only
  const drive = window.DustHandling ? DustHandling.mode(local.seat) : 'manual';
  hud.autoText.setVisible(drive !== 'manual');
  hud.autoText.setText(drive === 'assist'
    ? (hud.compact ? 'ASSIST' : 'ASSISTANT DRIVER — AI STEERING')
    : (hud.compact ? 'AUTO' : 'AUTOPILOT — KID MODE'));
  hud.fuelPct.setText(Math.round(car.fuel * 100) + '%');
  hud.dmgPct.setText(Math.round(car.damage * 100) + '%');
  hud.boostPct.setText(Math.round(boost * 100) + '%');
  // the BOOST word and its percentage sit ON the bar: flip them to dark ink
  // while the bright fill is underneath, or gold-on-gold swallows them at
  // high boost (read as "the bar renders over the label")
  hud.boostLabel.setColor(boost > 0.22 ? '#2a1e08' : '#ffd24a');
  hud.boostPct.setColor(
    boost > 0.5 ? '#2a1e08'
      : boosting ? '#ffe066' : boost >= 1 ? '#ffd24a' : '#f0e2c0');
  hud.speedText.setText(String(Math.round((player.speed || 0) * 0.35)));

  hud.promptText.setText(hud.prompt || '');
  hud.promptText.setVisible(!!hud.prompt);

  // ---- service plate (§17): one renderer behind every service prompt — the
  // shop/pump/burger/tow line and the fountain strip share the same rounded
  // dark plate with a hairline border and a soft drop shadow, so the two can
  // never drift apart. Drawn on gfx (depth 100), under the depth-120 text. ----
  const stripOn = !!(hud.stripState && hud.stripState.length);
  if (hud.prompt || stripOn) {
    let pcx, pw, ph;
    if (hud.prompt) {
      pcx = L.promptX;
      pw = hud.promptText.width * US + 16;
      ph = hud.promptText.height * US + 8;
    } else {
      let lo = Infinity, hi = -Infinity, th = 0;
      for (const t of hud.stripTexts) {
        if (!t.visible) continue;
        const x0 = t.x - hud.ox;
        lo = Math.min(lo, x0);
        hi = Math.max(hi, x0 + t.width * US);
        th = Math.max(th, t.height * US);
      }
      pcx = (lo + hi) / 2;
      pw = hi - lo + 16;
      ph = th + 8;
    }
    const px = pcx - pw / 2, py = 376 - ph / 2;
    g.fillStyle(PLATE_SHADOW, 0.5);
    g.fillRoundedRect(px + 2, py + 3, pw, ph, 5);
    g.fillStyle(PLATE_FILL, 0.92);
    g.fillRoundedRect(px, py, pw, ph, 5);
    g.lineStyle(1, PLATE_BORDER, 0.9);
    g.strokeRoundedRect(px + 0.5, py + 0.5, pw - 1, ph - 1, 4.5);
  }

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