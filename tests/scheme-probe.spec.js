// tests/scheme-probe.spec.js — §58 car-scheme (paintway) probe.
//
// §58 makes each seat's car wearable in its baked AI colourways: the SCHEME
// button (X / the touch twin) cycles STOCK -> scheme A -> scheme B -> STOCK
// through the same shop gate as the car swap (parked at the mechanic,
// speed <= 45). Sparkle and Blaze carry review schemes but no baked AI
// variants, so they refuse with a hint. A car swap lands the car on STOCK;
// the ability state survives a repaint (same car, nothing resets). The paint
// way persists per seat through the dv_scheme cookie and rides the join wire.
// This probe pins the contract end to end on a private world:
//   - offline: the shop cycle (GUNMETAL -> SOOT -> STOCK) with popup + cookie
//     + texture, a car swap clears it, Sparkle refuses, and the ability state
//     survives a repaint; presses made away from the shop drain (no leak)
//   - online (§50): the sim owns the cycle — a scheme press cycles server-side
//     and the snapshot's sc field syncs own seat + every watcher back; a swap
//     lands on STOCK on the wire; a refusal rides the prompt line
//   - the cookie restores the paintway across a reload (join carries it)
//   - join validation: an unknown / off-model / empty-pair scheme lands on STOCK
//
// One dedicated server serves both the offline pages (which never connect) and
// the online tabs — no interference between them.
const { test, expect } = require('@playwright/test');
const { startDedicatedServer, stopDedicatedServer } = require('./dedicated-server');
const { execSync } = require('child_process');
const net = require('net');

test.setTimeout(240_000);

const DEDICATED_PORT = 8267;
const ADMIN_PASSWORD = 'scheme-probe';
let dedicated = null;

// The shop gate (js/world.js INTERACT.mechanic) and the fountain plaza.
const MECH = { x: 1300, y: 1592 };
const FOUNTAIN = { x: 1600, y: 1200 };

// A TCP connect probe: true when something answers on the port.
function portOpen(port) {
  return new Promise((resolve) => {
    const s = net.connect({ port, host: '127.0.0.1' });
    s.setTimeout(500);
    s.on('connect', () => { s.destroy(); resolve(true); });
    s.on('error', () => resolve(false));
    s.on('timeout', () => { s.destroy(); resolve(false); });
  });
}

async function killPortOwner(port) {
  try {
    execSync(
      `powershell -NoProfile -Command "Get-NetTCPConnection -State Listen -LocalPort ${port} -ErrorAction Stop | ForEach-Object { Stop-Process -Id $_.OwningProcess -Force -ErrorAction SilentlyContinue }"`,
      { stdio: 'ignore' },
    );
  } catch { /* nothing listening — the common case */ }
  for (let i = 0; i < 40 && (await portOpen(port)); i++) {
    await new Promise((r) => setTimeout(r, 250));
  }
}

test.beforeAll(async () => {
  await killPortOwner(DEDICATED_PORT);
  dedicated = await startDedicatedServer(DEDICATED_PORT, { ADMIN_PASSWORD });
});

test.afterAll(async () => {
  stopDedicatedServer(dedicated);
  dedicated = null;
});

// ---------------------------------------------------------------- helpers

// boot the page against the dedicated server and drop into offline free-roam
// (the offline page never opens a socket, so it can't touch the online world)
async function bootOffline(page) {
  await page.goto(dedicated.base + '/');
  await page.waitForFunction(
    () => window.dustValley && window.dustValley.scene && window.dustValley.scene.scenes.length > 0,
    null, { timeout: 20000 },
  );
  await page.click('#offlineBtn');
  await page.waitForFunction(
    () => {
      const s = window.dustValley.scene.scenes[0];
      return !!(s && s.state && s.state.mode === 'playing'
        && !s.state.multiplayer && s.traffic && s.traffic.length > 0);
    },
    null, { timeout: 15000 },
  );
  await page.waitForTimeout(300);
}

async function joinGame(page, name) {
  await page.goto(dedicated.base + '/');
  await page.waitForFunction(() => !!window.DustNet, null, { timeout: 20000 });
  await page.fill('#nameInput', name);
  await page.click('#joinBtn');
  await page.waitForFunction(
    () => window.dustValley && window.dustValley.scene && window.dustValley.scene.scenes.length > 0,
    null, { timeout: 20000 },
  );
  await page.waitForFunction(
    () => {
      const s = window.dustValley.scene.scenes[0];
      return !!(s && s.locals && s.locals.length && s.locals[0].net && s.locals[0].net.joined);
    },
    null, { timeout: 20000 },
  );
}

// The admin channel on a joined tab: log in once, then ack-waiting teleports.
async function adminLogin(page) {
  await page.evaluate((pw) => {
    window.__acks = [];
    window.DustNet.on('admin-message', (m) => window.__acks.push(m));
    window.DustNet.sendRaw({ t: 'admin_login', password: pw });
  }, ADMIN_PASSWORD);
  await page.waitForFunction(
    () => window.__acks.some((a) => a.t === 'admin_ack' && a.action === 'login'),
    null, { timeout: 8000 },
  );
}

// Ack-waiting marshal teleport — server-side warp that zeroes momentum, so the
// seat lands inside the sim's shop gate with speed <= 45.
async function adminTeleport(page, x, y) {
  const id = await page.evaluate(
    () => window.dustValley.scene.scenes[0].locals[0].net.playerId,
  );
  await page.evaluate(({ id, x, y }) => {
    window.__cmdMark = (window.__acks || []).length;
    window.DustNet.sendRaw({ t: 'admin', cmd: 'teleport', target: id, x, y });
  }, { id, x, y });
  await page.waitForFunction(
    () => (window.__acks || []).slice(window.__cmdMark).some(
      (a) => a.t === 'admin_error' || (a.t === 'admin_ack' && a.action === 'teleport'),
    ),
    null, { timeout: 8000 },
  );
  const reply = await page.evaluate(
    () => (window.__acks || []).slice(window.__cmdMark).find(
      (a) => a.t === 'admin_error' || (a.t === 'admin_ack' && a.action === 'teleport'),
    ),
  );
  if (reply.t === 'admin_error') throw new Error('teleport rejected: ' + reply.message);
}

// Direct car placement (offline): move the container and kill all momentum so
// the seat sits still inside whatever gate it was dropped into.
async function placeOffline(page, x, y) {
  await page.evaluate(({ x, y }) => {
    const p = window.dustValley.scene.scenes[0].locals[0].player;
    p.container.x = x;
    p.container.y = y;
    p.vx = 0;
    p.vy = 0;
    p.spin = 0;
    p.crashCooldown = 0;
  }, { x, y });
  await page.waitForTimeout(150);
}

// One press: the rising edge of a non-edge action queues it into pressQueues,
// which both the offline drains and sendInput (online) consume.
async function press(page, action) {
  await page.evaluate((a) => {
    DustKeys.setVirtual(0, a, true);
    DustKeys.setVirtual(0, a, false);
  }, action);
}

function readCookie(page, name) {
  return page.evaluate((n) => {
    const m = document.cookie.match(new RegExp('(?:^|; )' + n + '=([^;]*)'));
    return m ? decodeURIComponent(m[1]) : null;
  }, name);
}

// The seat's full scheme observable set: sim state, texture, popup, cookie.
function seatState(page) {
  return page.evaluate(() => {
    const s = window.dustValley.scene.scenes[0];
    const l = s.locals[0];
    const hud = s.huds[0];
    return {
      current: l.current,
      scheme: l.scheme === undefined ? null : l.scheme,
      texture: l.player && l.player.sprite ? l.player.sprite.texture.key : null,
      popup: hud ? hud.popupText.text : '',
      prompt: hud ? (hud.prompt || '') : '',
      abilityCd: l.player ? l.player.abilityCd : 0,
      carKey: l.roster[l.current] ? l.roster[l.current].key : null,
    };
  });
}

// Wait for the seat to reach a scheme state: the persistent scheme value plus
// (when given) the popup the shop cycle / refusal fires. The popup expires
// after 2.4 s, so this resolves on the frame the press lands.
async function waitScheme(page, scheme, popup, timeout) {
  await page.waitForFunction(
    ({ scheme, popup }) => {
      const s = window.dustValley.scene.scenes[0];
      const l = s.locals[0];
      const hud = s.huds[0];
      const got = l.scheme === undefined ? null : l.scheme;
      if (got !== scheme) return false;
      if (popup !== undefined && (!hud || hud.popupText.text !== popup)) return false;
      return true;
    },
    { scheme, popup }, { timeout: timeout || 8000, polling: 50 },
  );
}

async function collectErrors(page, tag, errors) {
  page.on('pageerror', (e) => errors.push(`${tag} pageerror: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() === 'error' && !m.text().includes('favicon')) errors.push(`${tag} console: ${m.text()}`);
  });
}

// ---------------------------------------------------------------- T1 offline

test('offline: the shop cycle paints, a swap clears it, Sparkle refuses', async ({ page }) => {
  const errors = [];
  await collectErrors(page, 'offline', errors);
  await bootOffline(page);
  await placeOffline(page, MECH.x, MECH.y);

  // STOCK -> GUNMETAL: the first press lands scheme A with its popup + cookie
  await press(page, 'scheme');
  await waitScheme(page, 'ai_comet', 'PAINTWAY GUNMETAL');
  let st = await seatState(page);
  expect(st.texture, 'scheme A retextures the car').toBe('ai_comet');
  expect(st.carKey, 'the car itself never changes').toBe('car_comet');
  expect(await readCookie(page, 'dv_scheme'), 'the cookie follows the repaint').toBe('ai_comet');

  // GUNMETAL -> SOOT: the second press advances through the pair
  await press(page, 'scheme');
  await waitScheme(page, 'ai_comet_soot', 'PAINTWAY SOOT');
  st = await seatState(page);
  expect(st.texture).toBe('ai_comet_soot');
  expect(await readCookie(page, 'dv_scheme')).toBe('ai_comet_soot');

  // SOOT -> STOCK: the third press wraps back to bare paint
  await press(page, 'scheme');
  await waitScheme(page, null, 'STOCK PAINT');
  st = await seatState(page);
  expect(st.texture, 'STOCK paints the car with its own key').toBe('car_comet');
  expect(await readCookie(page, 'dv_scheme'), 'STOCK writes an empty cookie').toBe('');

  // a car swap lands on STOCK: Boulder arrives with its own popup
  await press(page, 'car2');
  await page.waitForFunction(
    () => {
      const l = window.dustValley.scene.scenes[0].locals[0];
      return l.current === 1 && l.player.sprite.texture.key === 'car_boulder';
    },
    null, { timeout: 8000 },
  );
  await page.waitForFunction(
    () => window.dustValley.scene.scenes[0].huds[0].popupText.text === 'NOW DRIVING BOULDER',
    null, { timeout: 5000 },
  );
  expect(await readCookie(page, 'dv_scheme'), 'the swap clears the cookie').toBe('');

  // Sparkle refuses: a review scheme with no baked AI variant behind it
  await press(page, 'car5');
  await page.waitForFunction(
    () => window.dustValley.scene.scenes[0].locals[0].current === 4,
    null, { timeout: 8000 },
  );
  await press(page, 'scheme');
  await waitScheme(page, null, 'NO SCHEME FOR SPARKLE');
  expect(await readCookie(page, 'dv_scheme'), 'a refusal never writes the cookie').toBe('');

  // back to Comet: the cycle still works after the refusal
  await press(page, 'car1');
  await page.waitForFunction(
    () => window.dustValley.scene.scenes[0].locals[0].current === 0,
    null, { timeout: 8000 },
  );
  await press(page, 'scheme');
  await waitScheme(page, 'ai_comet', 'PAINTWAY GUNMETAL');

  expect(errors, 'no page errors').toEqual([]);
});

// ---------------------------------------------------------------- T2 offline

test('offline: a repaint never resets the ability state', async ({ page }) => {
  const errors = [];
  await collectErrors(page, 'offline', errors);
  await bootOffline(page);
  await placeOffline(page, MECH.x, MECH.y);

  // Fire Comet's nitro (cd 6 s): the press sets abilityCd BEFORE the dash
  // moves the car ~96 px, so the cooldown is the thing a repaint must not eat.
  await press(page, 'ability');
  await page.waitForFunction(
    () => window.dustValley.scene.scenes[0].locals[0].player.abilityCd > 0,
    null, { timeout: 8000 },
  );

  // the dash relocated the car — drop it back into the shop gate, still on the
  // cooldown, and read the cd right before the repaint
  await placeOffline(page, MECH.x, MECH.y);
  const before = await seatState(page);
  expect(before.abilityCd, 'the nitro cooldown is live').toBeGreaterThan(0);
  expect(before.scheme, 'starts on STOCK').toBe(null);

  // repaint: the scheme cycles but the car, its gauges and the ability all stay
  await press(page, 'scheme');
  await waitScheme(page, 'ai_comet', 'PAINTWAY GUNMETAL');
  const after = await seatState(page);
  expect(after.carKey, 'still the same car — no swap happened').toBe('car_comet');
  expect(after.current, 'roster index untouched').toBe(0);
  expect(after.abilityCd, 'the cooldown survived the repaint (switchCar would zero it)')
    .toBeGreaterThan(0);

  expect(errors, 'no page errors').toEqual([]);
});

// ---------------------------------------------------------------- T3 offline

test('offline: scheme presses drain away from the shop — nothing leaks', async ({ page }) => {
  const errors = [];
  await collectErrors(page, 'offline', errors);
  await bootOffline(page);

  // a press made out in the open drains on the !canSwitch path and never queues
  await press(page, 'scheme');
  await page.waitForTimeout(250);
  let st = await seatState(page);
  expect(st.scheme, 'the stray press is drained, not buffered').toBe(null);

  // the fountain plaza is a menu, not a paint shop: its drain eats the press too
  await placeOffline(page, FOUNTAIN.x, FOUNTAIN.y);
  await page.waitForFunction(
    () => window.dustValley.scene.scenes[0].locals[0].fmOpen,
    null, { timeout: 8000 },
  );
  await press(page, 'scheme');
  await page.waitForTimeout(250);
  st = await seatState(page);
  expect(st.scheme, 'the fountain drain eats the press').toBe(null);

  // arriving at the shop: neither earlier press leaked into a queued repaint.
  // (The shop's own one-time garage hint legitimately pops on first arrival —
  // the contract is that no PAINTWAY repaint fired, not that the line is blank.)
  await placeOffline(page, MECH.x, MECH.y);
  st = await seatState(page);
  expect(st.scheme, 'no press leaked into the shop gate').toBe(null);
  expect(st.popup, 'and no repaint popup fired on arrival').not.toMatch(/PAINTWAY|STOCK PAINT/);

  // a fresh press at the shop still cycles correctly
  await press(page, 'scheme');
  await waitScheme(page, 'ai_comet', 'PAINTWAY GUNMETAL');

  expect(errors, 'no page errors').toEqual([]);
});

// ---------------------------------------------------------------- T4 online

test('online: the sim owns the cycle — two tabs agree on the wire', async ({ page, context }) => {
  const watcher = await context.newPage();
  const errors = [];
  await collectErrors(page, 'host', errors);
  await collectErrors(watcher, 'watcher', errors);

  await joinGame(page, 'SchemeHost');
  await adminLogin(page);
  await joinGame(watcher, 'SchemeWatch');
  const hostId = await page.evaluate(
    () => window.dustValley.scene.scenes[0].locals[0].net.playerId,
  );

  // park the host at the shop through the marshal channel
  await adminTeleport(page, MECH.x, MECH.y);
  await page.waitForTimeout(150);

  // cycle: the press rides the input stream, the sim cycles, and the snapshot's
  // sc field syncs the host back AND every watcher
  await press(page, 'scheme');
  await page.waitForFunction(
    () => window.dustValley.scene.scenes[0].locals[0].scheme === 'ai_comet',
    null, { timeout: 8000 },
  );
  await watcher.waitForFunction(
    (id) => {
      const r = window.dustValley.scene.scenes[0].remotes.row(id);
      return !!(r && r.sc === 'ai_comet');
    },
    hostId, { timeout: 8000 },
  );

  // swap: the server lands the car on Boulder and clears the paintway on the wire
  await press(page, 'car2');
  await page.waitForFunction(
    () => {
      const l = window.dustValley.scene.scenes[0].locals[0];
      return l.current === 1 && l.scheme === null;
    },
    null, { timeout: 8000 },
  );
  await watcher.waitForFunction(
    (id) => {
      const r = window.dustValley.scene.scenes[0].remotes.row(id);
      return !!(r && r.car === 'car_boulder' && r.sc === null);
    },
    hostId, { timeout: 8000 },
  );

  // Sparkle refuses online: the hint rides the sim's prompt line (held 1.6 s)
  // back through the row to the host's HUD
  await press(page, 'car5');
  await page.waitForFunction(
    () => window.dustValley.scene.scenes[0].locals[0].current === 4,
    null, { timeout: 8000 },
  );
  await press(page, 'scheme');
  await page.waitForFunction(
    () => window.dustValley.scene.scenes[0].huds[0].prompt === 'NO SCHEME FOR SPARKLE',
    null, { timeout: 8000, polling: 50 },
  );

  expect(errors, 'no page errors').toEqual([]);
});

// ---------------------------------------------------------------- T5 online

test('online: the paintway survives a reload through the cookie', async ({ page }) => {
  const errors = [];
  await collectErrors(page, 'cookie', errors);
  await joinGame(page, 'CookieRun');
  await adminLogin(page);
  await adminTeleport(page, MECH.x, MECH.y);
  await page.waitForTimeout(150);

  // repaint at the shop: the sim cycles and the own-seat mirror writes the
  // cookie through net.setScheme (the same place a join would read it from)
  await press(page, 'scheme');
  await page.waitForFunction(
    () => window.dustValley.scene.scenes[0].locals[0].scheme === 'ai_comet',
    null, { timeout: 8000 },
  );
  expect(await readCookie(page, 'dv_scheme'), 'the mirror persisted the paintway').toBe('ai_comet');

  // reload: boot() restores the seat's desired paintway from the cookie, the
  // join carries it, the server validates it, and the first snapshot's sc field
  // syncs it back onto the seat
  await page.reload();
  await page.waitForFunction(() => !!window.DustNet, null, { timeout: 20000 });
  await page.click('#joinBtn');
  await page.waitForFunction(
    () => {
      const s = window.dustValley.scene.scenes[0];
      return !!(s && s.locals && s.locals.length && s.locals[0].net && s.locals[0].net.joined);
    },
    null, { timeout: 20000 },
  );
  await page.waitForFunction(
    () => {
      const l = window.dustValley.scene.scenes[0].locals[0];
      return l.scheme === 'ai_comet' && l.player.sprite.texture.key === 'ai_comet';
    },
    null, { timeout: 15000 },
  );
  expect(await readCookie(page, 'dv_scheme'), 'the cookie still carries it').toBe('ai_comet');

  expect(errors, 'no page errors').toEqual([]);
});

// ---------------------------------------------------------------- T6 online

test('online: join validation lands unknown, off-model and empty-pair schemes on STOCK', async ({ page }) => {
  const errors = [];
  await collectErrors(page, 'rawws', errors);
  await page.goto(dedicated.base + '/');
  await page.waitForFunction(() => !!window.DustNet, null, { timeout: 20000 });

  // one raw socket per join: send the join frame directly, read the welcome's
  // effective scheme, then close (the server drops the seat on disconnect)
  const joinScheme = (car, scheme, name) => page.evaluate(
    ({ car, scheme, name }) => new Promise((resolve) => {
      const ws = new WebSocket('ws://' + location.host + '/ws');
      const done = (v) => { try { ws.close(); } catch { /* already gone */ } resolve(v); };
      const timer = setTimeout(() => done({ t: 'timeout' }), 8000);
      ws.onmessage = (e) => {
        let m; try { m = JSON.parse(e.data); } catch { return; }
        if (m.t === 'welcome') { clearTimeout(timer); done({ scheme: m.scheme, car: m.car }); }
      };
      ws.onerror = () => { clearTimeout(timer); done({ t: 'error' }); };
      ws.onopen = () => ws.send(JSON.stringify({
        t: 'join', name, car, scheme, course: 'dust-valley',
      }));
    }),
    { car, scheme, name },
  );

  // an unknown key is not a paintway — STOCK
  expect((await joinScheme('car_comet', 'not_a_scheme', 'RawOne')).scheme,
    'unknown key -> STOCK').toBe(null);
  // a key that belongs to a different model never rides this car — STOCK
  expect((await joinScheme('car_comet', 'ai_boulder', 'RawTwo')).scheme,
    'off-model key -> STOCK').toBe(null);
  // a car with no baked AI variants refuses every scheme — STOCK
  expect((await joinScheme('car_sparkle', 'ai_comet', 'RawThree')).scheme,
    'empty-pair car -> STOCK').toBe(null);
  // positive control: a real key on its own car rides through
  expect((await joinScheme('car_comet', 'ai_comet', 'RawFour')).scheme,
    'a valid key rides the join').toBe('ai_comet');

  expect(errors, 'no page errors').toEqual([]);
});