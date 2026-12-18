// tests/flip-probe.spec.js — the §50 hard-flip probe: two live tabs against a
// private server.py prove the client is a pure input/render terminal.
//
//  1. wire audit — every frame either tab sends is a join or an input stream
//     (mode and the admin dock's frames are tolerated; nothing sends the
//     former online, the latter only to park the AI). The old client-sim
//     relays are gone from the client entirely: sendState/sendShot/sendBlast
//     were removed in the flip, and the server dispatch only accepts
//     input/mode/aidev/admin_login/admin anyway.
//  2. the drive loop — a held throttle moves the car ONLY through the server
//     (input → sim.step → snapshot → interpolation): the rendered car
//     travels, yet the local physics fields (vx/vy) never wake — there is no
//     client-side simulation left to run.
//  3. one truth — at rest both tabs render the driver at the same server
//     position: the witness's last snapshot row for the driver matches the
//     driver's own rendered spot, and the witness's own idle car never moves.
//
// Placement: the driver sits on its join spawn (550,400) facing east and
// runs a short burst east along the top band; the witness is placed by the
// marshal into the open west field (700,1000 — the same spot the cannon
// probe measures, >300 px from every AI patrol leg for the whole probe
// window). Traffic is parked through the marshal channel (ai_speed 10)
// BEFORE the witness even joins: the room spawns its AI at the first join,
// and a0 cruises east from (884,384) along the y≈420 band — at the default
// 80% pace it covers the 416 px to the witness's join spawn in ~1.5 s, long
// before a post-join mitigation could land (the MTV push is position-based,
// so slowing a car that already made contact does not free it). At 10% the
// AI crawls (~30 px/s), and the whole probe window (~8 s) ends long before
// any patrol leg reaches either car.
const { test, expect } = require('@playwright/test');
const { startDedicatedServer, stopDedicatedServer } = require('./dedicated-server');

test.setTimeout(150_000);

// Private server: the probe asserts world isolation and audits the wire, so
// it can't share the suite world. See tests/dedicated-server.js.
// Own port + known admin password: the helper reuses a healthy server
// already on the port and an orphan keeps the env it was born with — the
// ai_speed mitigation needs the marshal dock, so this probe must not share a
// port with a password-less one (fountain owns 8245).
const DEDICATED_PORT = 8254;
const ADMIN_PASSWORD = 'flip-probe-pw';
let dedicated = null;

test.beforeAll(async () => {
  dedicated = await startDedicatedServer(DEDICATED_PORT, {
    ADMIN_PASSWORD: ADMIN_PASSWORD,
  });
});

test.afterAll(async () => {
  stopDedicatedServer(dedicated);
  dedicated = null;
});

// Wrap WebSocket.prototype.send before the page scripts boot so every frame
// the tab puts on the wire is recorded for the audit.
async function installWireAudit(page) {
  await page.addInitScript(() => {
    window.__sentFrames = [];
    const orig = WebSocket.prototype.send;
    WebSocket.prototype.send = function (data) {
      try {
        if (typeof data === 'string') window.__sentFrames.push(data);
      } catch { /* never let the wrapper break the socket */ }
      return orig.apply(this, arguments);
    };
  });
}

async function joinGame(page, name) {
  await page.goto(dedicated.base + '/');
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

// The admin channel on a joined tab: log in once, then run marshal commands
// (the dock's own wire path via sendRaw) and wait for the ack echo.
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

// A marshal teleport from the admin tab onto any joined seat (the dock's own
// wire path; the target tab needs no admin of its own — see the cannon probe).
async function adminTeleport(page, targetId, x, y) {
  await page.evaluate(({ targetId, x, y }) => {
    window.__cmdBase = window.__acks.length;
    window.DustNet.sendRaw({
      t: 'admin', cmd: 'teleport', target: targetId, x, y,
    });
  }, { targetId, x, y });
  // the ack proves the marshal processed the command; a rejection would
  // otherwise leave the car parked and the next settle would silently
  // measure the old spot (scan past any apply/note first — see cannon)
  await page.waitForFunction(
    () => window.__acks.slice(window.__cmdBase).some((a) => a.t === 'admin_error'
      || (a.t === 'admin_ack' && a.action === 'teleport')),
    null, { timeout: 8000 },
  );
  const reply = await page.evaluate(() => window.__acks.slice(window.__cmdBase).find(
    (a) => a.t === 'admin_error' || (a.t === 'admin_ack' && a.action === 'teleport'),
  ));
  if (reply.t === 'admin_error') {
    throw new Error('admin teleport rejected: ' + String(reply.message));
  }
}

// The local seat holds still — sub-pixel across a >=250 ms window — so a
// teleport landing is fully settled before its position is recorded (same
// contract as the cannon probe's settleLocal).
async function settleAt(page) {
  // reset the retention window first: a retained stationary span from an
  // earlier settle would pass on the first poll and record the pre-move
  // spot instead of waiting for a fresh >=250 ms still window
  await page.evaluate(() => { window.__settleHist = []; });
  await page.waitForFunction(() => {
    const p = window.dustValley.scene.scenes[0].locals[0].player;
    const h = (window.__settleHist = window.__settleHist || []);
    const now = performance.now();
    h.push({ x: p.container.x, y: p.container.y, t: now });
    // time-based retention, not a fixed sample count (see cannon probe)
    while (h.length > 2 && h[0].t < now - 500) h.shift();
    const a = h[0], b = h[h.length - 1];
    return Math.hypot(b.x - a.x, b.y - a.y) < 1 && b.t - a.t >= 250;
  }, null, { timeout: 15000 });
}

async function waitPlaying(page) {
  await page.waitForFunction(
    () => {
      const g = window.dustValley;
      const s = g && g.scene && g.scene.scenes[0];
      return !!(s && s.state && s.state.mode === 'playing');
    },
    null, { timeout: 20000 },
  );
}

// The local seat's world spot (the interpolated server state as this tab
// renders it).
function localPos(page) {
  return page.evaluate(() => {
    const l = window.dustValley.scene.scenes[0].locals[0];
    const p = l.player;
    return { x: p.container.x, y: p.container.y, vx: p.vx, vy: p.vy,
             id: l.net.playerId };
  });
}

// Every frame type this tab has sent, counted.
function sentTypes(page) {
  return page.evaluate(() => {
    const types = {};
    for (const f of window.__sentFrames) {
      let t = null;
      try { t = JSON.parse(f).t; } catch { t = '<unparseable>'; }
      types[t] = (types[t] || 0) + 1;
    }
    return types;
  });
}

test('flip probe (§50): input-only wire, server-driven drive loop, cross-tab state agreement', async ({ page, context }) => {
  const rival = await context.newPage();
  const errors = [];
  for (const [tag, p] of [['driver', page], ['witness', rival]]) {
    p.on('pageerror', (e) => errors.push(`${tag} pageerror: ${e.message}`));
    p.on('console', (m) => {
      if (m.type() === 'error' && !m.text().includes('favicon')) errors.push(`${tag} console: ${m.text()}`);
    });
  }
  await installWireAudit(page);
  await installWireAudit(rival);

  // staggered: two handshakes at once flake
  await joinGame(page, 'FlipDriver');

  // park the traffic before the witness can be plowed: see the placement
  // note up top. The admin frames are tolerated by the wire audit below —
  // dock commands on their own channel, not sim relays.
  await adminLogin(page);
  await page.evaluate(() => {
    window.DustNet.sendRaw({ t: 'admin', cmd: 'ai_speed', pct: 10 });
  });

  // the dock grabs the keyboard the moment it unlocks (the marshal types,
  // not drives) — hand the driving keys back the same way clicking outside
  // the dock does, so the drive loop below can hold the throttle
  await page.evaluate(() => window.DustKeys.releaseKeyboard('marshal'));

  await joinGame(rival, 'FlipWitness');
  await waitPlaying(page);
  await waitPlaying(rival);

  const driver = await localPos(page);
  const witness0 = await localPos(rival);
  expect(driver.id, 'the driver has a player id').toBeTruthy();

  // world quiescence: the witness counts the driver as its only remote — no
  // stranger's state can pollute the comparison below
  await rival.waitForFunction(
    () => window.dustValley.scene.scenes[0].remotes.playerCount === 1,
    null, { timeout: 60000 },
  );

  // the witness tracks the driver's row on every snapshot
  await rival.evaluate((id) => {
    window.__driverRows = [];
    window.DustNet.on('snapshot', (m) => {
      for (const row of m.players || []) {
        if (row.id === id) window.__driverRows.push({ x: row.x, y: row.y });
      }
    });
  }, driver.id);

  // place the witness out of the traffic bands before the clock starts:
  // even parked at 10%, a0 crawls east along the y≈420 band and would cross
  // the join spawn band after ~6 s; (700,1000) is the cannon probe's open
  // west field — >300 px from every patrol leg for the whole window
  await adminTeleport(page, witness0.id, 700, 1000);
  await settleAt(rival);
  const witness = await localPos(rival);

  // both cars start still, with no local velocity to spare
  expect(Math.hypot(driver.vx, driver.vy), 'no pre-drive velocity').toBeLessThan(0.001);
  expect(Math.hypot(witness.vx, witness.vy), 'no pre-drive velocity').toBeLessThan(0.001);

  // ---- drive: hold the throttle for ~0.5 s, then coast to rest ----
  await page.keyboard.down('ArrowUp');
  await page.waitForTimeout(500);
  await page.keyboard.up('ArrowUp');

  await page.waitForFunction(() => {
    const p = window.dustValley.scene.scenes[0].locals[0].player;
    const h = (window.__settleHist = window.__settleHist || []);
    const now = performance.now();
    h.push({ x: p.container.x, y: p.container.y, t: now });
    // time-based retention, not a fixed sample count (see cannon probe)
    while (h.length > 2 && h[0].t < now - 500) h.shift();
    const a = h[0], b = h[h.length - 1];
    return Math.hypot(b.x - a.x, b.y - a.y) < 0.5 && b.t - a.t >= 300;
  }, null, { timeout: 15000 });
  const driven = await localPos(page);

  // 1. the car really moved — and only the server moved it. The client never
  //    integrates velocity online: vx/vy stay zero from the whole run while
  //    the position (and the mirrored speed) come from snapshot rows.
  const travelled = Math.hypot(driven.x - driver.x, driven.y - driver.y);
  expect(travelled, 'the held throttle moved the car through the server sim').
    toBeGreaterThan(50);
  expect(Math.abs(driven.vx), 'no local vx').toBeLessThan(0.001);
  expect(Math.abs(driven.vy), 'no local vy').toBeLessThan(0.001);

  // 2. one truth: the witness's last snapshot row for the driver matches the
  //    driver's own rendered spot — both are the server's state, nothing else
  await rival.waitForFunction((a) => {
    const rows = window.__driverRows;
    if (!rows.length) return false;
    const last = rows[rows.length - 1];
    return Math.hypot(last.x - a.x, last.y - a.y) < 4;
  }, { x: driven.x, y: driven.y }, { timeout: 8000 });

  // the witness streamed idle inputs like always and its car never moved
  const idle = await localPos(rival);
  expect(Math.hypot(idle.x - witness.x, idle.y - witness.y),
    'the witness car holds its placed spot').toBeLessThan(2);

  // 3. wire audit: every frame out of either tab is join or input — the old
  //    client-sim relays are gone for good
  const forbidden = ['state', 'shot', 'blast', 'bump', 'spin'];
  for (const [tag, p] of [['driver', page], ['witness', rival]]) {
    const types = await sentTypes(p);
    for (const t of forbidden) {
      expect(types[t], `${tag}: no '${t}' frames leave the client anymore`).
        toBeFalsy();
    }
    // admin_login/admin are the marshal dock's own channel (the probe parks
    // the AI with ai_speed) — never a sim relay, so they stay off the
    // forbidden list but join the allowlist
    expect(Object.keys(types).every(
      (t) => ['join', 'input', 'mode', 'admin_login', 'admin'].includes(t)),
      `${tag}: only join/input/mode/admin frames are sent`).toBe(true);
    expect(types.input || 0, `${tag}: the input stream actually ran`).
      toBeGreaterThan(30);
  }

  expect(errors, 'no uncaught errors on either tab').toEqual([]);
});
