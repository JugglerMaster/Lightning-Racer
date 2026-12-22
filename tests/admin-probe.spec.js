// tests/admin-probe.spec.js — §16 server admin (marshal dock) probe.
//
// Two dedicated servers, because the whole point is the env-var switch:
//   :8240  ADMIN_PASSWORD set   — the admin surface is live
//   :8241  ADMIN_PASSWORD=''    — the surface must be inert (an explicitly
//          blank var disables it; an *unset* var instead generates a random
//          password, so the probe pins the var to '' to get the inert case
//          even if a developer's shell happens to export a real password)
//
// Full command coverage, each verified on the TARGET's client (roster,
// player container, DustHandling.mode) plus the marshal's ack echo:
//   A. inert server: admin_login answers "admin disabled", admin commands
//      answer "admin login required" — nothing else leaks
//   B. live server: five wrong passwords answer with a per-strike error and
//      the socket closes with code 4001 at the cap
//   C. the dock unlocks through the real UI (?admin=1 lock dialog → password
//      → unlock), lists the joined players and kicks one (victim lands on
//      the join screen with "KICKED BY A MARSHAL", no auto-reconnect)
//   D. every command against a live target: coordinate teleport, gas and
//      fountain landmarks, fuel/damage/boost set, refuel, repair, autopilot
//      (kid/assist/manual), teleport-to-me, pick-spot-on-map click teleport,
//      and the server-side validation errors (unknown cmd, missing target,
//      out-of-range values, unknown landmark, bad mode)
//   E. §52 car swap: dirty-then-swap happy path (the gauges follow the new
//      car's per-car fuel/damage), invalid key refusal, same-car no-op ack,
//      unknown-target refusal, and a mid-race stage swap (position kept,
//      car key changed) — then the race stops and the world resets
//
// The victim is re-kicked/re-joined between tests; everything runs against
// the dedicated :8240 world so the suite server's traffic can't interfere.
const { test, expect } = require('@playwright/test');
const { startDedicatedServer, stopDedicatedServer } = require('./dedicated-server');

const ADMIN_PORT = 8240;
const INERT_PORT = 8241;
const PASSWORD = 'marshal-probe-secret';

test.setTimeout(180_000);

let adminServer, inertServer;
let browserRef;
let adminPage, victimPage;

async function joinGame(page, url, name) {
  await page.goto(url);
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
  await page.waitForFunction(
    () => {
      const s = window.dustValley.scene.scenes[0];
      return !!(s && s.state && s.state.mode === 'playing');
    },
    null, { timeout: 45000 },
  );
}

// the local seat's roster car + world position (the target-side truth)
const TARGET_EXPR = `(() => {
  const l = window.dustValley.scene.scenes[0].locals[0];
  const car = l.roster[l.current];
  return { x: l.player.container.x, y: l.player.container.y,
           fuel: car.fuel, damage: car.damage, boost: car.boost };
})()`;

// wait until the target's car sits within `d` of the given world point
function waitNearTarget(page, p, d, timeout) {
  return page.waitForFunction((a) => {
    const l = window.dustValley.scene.scenes[0].locals[0];
    return Math.hypot(l.player.container.x - a.x, l.player.container.y - a.y) < a.d;
  }, { ...p, d }, { timeout: timeout || 15000 });
}

// wait for the nth admin-channel message matching a predicate on the marshal
// page (n = 0-based index among the matching messages), and return it
function nextAck(page, pred, n, timeout) {
  const src = pred.toString();
  return page.waitForFunction(
    ({ src, n }) => {
      const p = new Function('m', 'return (' + src + ')(m)');
      const matches = window.__acks.filter(p);
      return matches.length > n ? matches[n] : null;
    },
    { src, n: n || 0 }, { timeout: timeout || 8000 },
  ).then((h) => h.jsonValue());
}

// The admin mark dies with the socket: if a transient drop closed the dock or
// re-opened the lock mid-run, restore it through the real UI before poking at
// it. Idempotent — a no-op when the dock is already open and expanded.
async function ensureDock(page) {
  if (!(await page.locator('#adminDock').isVisible().catch(() => false))) {
    // dock hidden ⇒ the admin mark was lost ⇒ Ctrl+Shift+L re-opens the lock
    // (blur first so the keydown reaches window instead of a form field)
    await page.evaluate(() => {
      if (document.activeElement && document.activeElement.blur) {
        document.activeElement.blur();
      }
    });
    await page.keyboard.press('Control+Shift+L');
  }
  if (await page.locator('#adminLock').isVisible().catch(() => false)) {
    await page.fill('#adminPass', PASSWORD);
    await page.click('#adminUnlock');
    await expect(page.locator('#adminLock')).toBeHidden({ timeout: 10000 });
  }
  await expect(page.locator('#adminDock')).toBeVisible({ timeout: 10000 });
  if (await page.locator('#adminDock')
      .evaluate((el) => el.classList.contains('ad-collapsed'))) {
    await page.locator('#adTab').click();
    await expect(page.locator('#adminDock')).not.toHaveClass(/ad-collapsed/);
  }
}

// §60: one E press on a tab — the interact hold's rising edge is the race
// entry request, the release resets the latch (§60 handleInteractions
// branch). Used to enroll a seat into the empty staged grid.
async function pressE(page) {
  await page.evaluate(() => {
    window.DustKeys.setVirtual(0, 'interact', true);
  });
  await page.waitForTimeout(150);
  await page.evaluate(() => {
    window.DustKeys.setVirtual(0, 'interact', false);
  });
}

// uncaught exceptions on the marshal page — any of these means the run is
// broken somewhere; asserted at the end so they can't hide behind timeouts
const pageErrors = [];

test.beforeAll(async ({ browser }) => {
  browserRef = browser;
  adminServer = await startDedicatedServer(ADMIN_PORT, { ADMIN_PASSWORD: PASSWORD });
  inertServer = await startDedicatedServer(INERT_PORT, { ADMIN_PASSWORD: '' });

  // the marshal page loads with ?admin=1 so the lock dialog opens once the
  // join handshake lands; window.confirm (kick) is accepted for the whole run
  adminPage = await browser.newPage();
  adminPage.on('dialog', (d) => d.accept());
  adminPage.on('pageerror', (err) => pageErrors.push(String(err)));
  await joinGame(adminPage, adminServer.base + '/?admin=1', 'Marshal');

  victimPage = await browser.newPage();
});

test.afterAll(async () => {
  if (adminPage) await adminPage.close().catch(() => {});
  if (victimPage) await victimPage.close().catch(() => {});
  stopDedicatedServer(adminServer);
  stopDedicatedServer(inertServer);
});

test('the admin surface is inert when explicitly disabled, wrong logins strike out', async () => {
  // ---- A. inert server (:8241): every admin request is refused ----
  const probe = await browserRef.newPage();
  await probe.goto(inertServer.base + '/');
  const inert = await probe.evaluate(() => new Promise((resolve) => {
    const ws = new WebSocket(location.origin.replace(/^http/, 'ws') + '/ws');
    const out = [];
    const finish = () => { try { ws.close(); } catch { /* already closed */ } resolve(out); };
    const guard = setTimeout(finish, 8000);
    ws.onopen = () => {
      ws.send(JSON.stringify({ t: 'join', name: 'inert-probe', car: 'car_comet', course: 'dust-valley' }));
    };
    ws.onmessage = (ev) => {
      const d = JSON.parse(ev.data);
      if (d.t === 'welcome') {
        ws.send(JSON.stringify({ t: 'admin_login', password: 'anything' }));
        ws.send(JSON.stringify({ t: 'admin', cmd: 'kick', target: 'nobody' }));
      } else if (d.t === 'admin_error') {
        out.push(d.message);
        if (out.length === 2) { clearTimeout(guard); finish(); }
      }
    };
  }));
  expect(inert[0], 'login on a password-less server is refused').toContain('admin disabled');
  expect(inert[1], 'commands on a password-less server are refused').toContain('admin login required');
  await probe.close();

  // ---- B. live server (:8240): five wrong passwords, socket closes at the cap ----
  const striker = await browserRef.newPage();
  await striker.goto(adminServer.base + '/');
  const strikes = await striker.evaluate(() => new Promise((resolve) => {
    const ws = new WebSocket(location.origin.replace(/^http/, 'ws') + '/ws');
    const msgs = [];
    let closeCode = null;
    const sendWrong = () => ws.send(JSON.stringify({
      t: 'admin_login', password: 'wrong-' + (msgs.length + 1),
    }));
    ws.onopen = () => {
      ws.send(JSON.stringify({ t: 'join', name: 'striker-probe', car: 'car_comet', course: 'dust-valley' }));
    };
    ws.onmessage = (ev) => {
      const d = JSON.parse(ev.data);
      if (d.t === 'welcome') sendWrong();
      else if (d.t === 'admin_error') {
        msgs.push(d.message);
        if (msgs.length < 5) sendWrong();
      }
    };
    ws.onclose = (ev) => resolve({ msgs, closeCode: ev.code });
    setTimeout(() => resolve({ msgs, closeCode: 'timeout' }), 10000);
  }));
  expect(strikes.msgs, 'every wrong password gets a strike answer').toHaveLength(5);
  expect(strikes.msgs[0], 'the first strike is counted').toMatch(/strike 1\/5/);
  expect(strikes.msgs[4], 'the fifth strike is counted').toMatch(/strike 5\/5/);
  expect(strikes.closeCode, 'the cap closes the socket with 4001').toBe(4001);
  await striker.close();
});

test('the dock unlocks through the UI and kicks a player', async () => {
  // the victim joins the admin world
  await joinGame(victimPage, adminServer.base + '/', 'KickVictim');

  // the lock dialog opened after the join handshake (?admin=1): unlock
  await expect(adminPage.locator('#adminLock')).toBeVisible({ timeout: 10000 });
  await adminPage.fill('#adminPass', PASSWORD);
  await adminPage.click('#adminUnlock');

  // the dock takes over: unlocked status + the victim's row
  await expect(adminPage.locator('#adminDock')).toBeVisible();
  await expect(adminPage.locator('#adminLock')).toBeHidden();
  await expect(adminPage.locator('#adStatus')).toContainText('connected');
  const row = adminPage.locator('.ad-prow', { hasText: 'KickVictim' });
  await expect(row, 'the joined victim shows in the marshal roster').toBeVisible({ timeout: 10000 });

  // kick: the dock confirms via window.confirm (accepted in beforeAll)
  await row.locator('button[data-cmd="kick"]').click();

  // the victim parks on the join screen with the marshal's reason — kicked,
  // not dropped (no auto-reconnect chasing a gone socket)
  await expect(victimPage.locator('#join'), 'the kick parks the victim on the join screen').toBeVisible();
  await expect(victimPage.locator('#joinStatus')).toContainText('KICKED BY A MARSHAL');
});

test('teleport, tune, refuel, repair, driver mode and pick-spot all land on the target', async () => {
  // the victim rejoins after the kick
  await joinGame(victimPage, adminServer.base + '/', 'TuneVictim');

  // restore the dock (a transient socket drop would have closed it) and
  // exercise the collapse/expand cycle with the Ctrl+Shift+L shortcut
  await ensureDock(adminPage);
  await adminPage.click('#adCollapse');
  await expect(adminPage.locator('#adminDock')).toHaveClass(/ad-collapsed/);
  // collapsed: the little MARSHAL tab is the only handle
  await expect(adminPage.locator('#adTab')).toBeVisible();
  await adminPage.keyboard.press('Control+Shift+L');
  await expect(adminPage.locator('#adminDock')).not.toHaveClass(/ad-collapsed/);
  // open: the tab hides itself rather than sitting beside the panel
  await expect(adminPage.locator('#adTab')).toBeHidden();

  // the panel is movable: drag it by the header and it stays put
  // (+18px: inside .ad-head, past the panel's 10px top padding). The drag
  // lands well left so the free panel never sits over the canvas centre —
  // the pick-spot click below must land on the game, not the panel.
  const before = await adminPage.locator('.ad-panel').boundingBox();
  await adminPage.mouse.move(before.x + 70, before.y + 18);
  await adminPage.mouse.down();
  await adminPage.mouse.move(before.x - 860, before.y + 148, { steps: 6 });
  await adminPage.mouse.up();
  const after = await adminPage.locator('.ad-panel').boundingBox();
  expect(after.x, 'dragging the header moves the panel left').
    toBeLessThan(before.x - 120);
  expect(after.y, 'and down').toBeGreaterThan(before.y + 70);
  // the collapsed-state handle must not have appeared mid-drag
  await expect(adminPage.locator('#adTab')).toBeHidden();

  // capture the marshal's own channel traffic (admin.js already consumes it;
  // listeners are additive)
  await adminPage.evaluate(() => {
    window.__acks = [];
    window.DustNet.on('admin-message', (m) => window.__acks.push(m));
  });

  const row = adminPage.locator('.ad-prow', { hasText: 'TuneVictim' });
  await expect(row, 'the rejoined victim shows in the marshal roster').toBeVisible({ timeout: 10000 });
  // click the name (not the row centre — the button row lives at the bottom)
  await row.locator('.ad-pname').click();
  const victimId = await row.getAttribute('data-id');
  expect(victimId, 'the row carries the target id').toBeTruthy();

  // ---- validation: the server refuses malformed commands ----
  const errsBefore = await adminPage.evaluate(() =>
    window.__acks.filter((a) => a.t === 'admin_error').length);
  const bad = [
    { cmd: 'bogus', target: victimId },
    { cmd: 'teleport', target: 'no-such-player' },
    { cmd: 'set', target: victimId, fuel: 1.5 },
    { cmd: 'teleport', target: victimId, landmark: 'wat' },
    { cmd: 'autopilot', target: victimId, mode: 'yeet' },
  ];
  await adminPage.evaluate((list) => {
    for (const m of list) window.DustNet.sendRaw({ t: 'admin', ...m });
  }, bad);
  await adminPage.waitForFunction(
    (n) => window.__acks.filter((a) => a.t === 'admin_error').length >= n,
    errsBefore + bad.length, { timeout: 8000 },
  );
  const errors = await adminPage.evaluate((n) =>
    window.__acks.filter((a) => a.t === 'admin_error').slice(n), errsBefore);
  expect(errors[0].message, 'unknown cmd').toMatch(/unknown cmd/);
  expect(errors[1].message, 'missing target').toMatch(/no such player/);
  expect(errors[2].message, 'out-of-range fuel').toMatch(/0\.\.1/);
  expect(errors[3].message, 'unknown landmark').toMatch(/landmark/);
  expect(errors[4].message, 'bad driver mode').toMatch(/mode/);

  // ---- coordinate teleport ----
  await adminPage.fill('#adX', '1600');
  await adminPage.fill('#adY', '400');
  await adminPage.click('#adGo');
  // the target gets the subtle toast first…
  await expect(victimPage.locator('#adminToast'), 'the target sees the marshal toast').toBeVisible({ timeout: 5000 });
  // …then its car really moves
  await waitNearTarget(victimPage, { x: 1600, y: 400 }, 60);
  const tpAck = await nextAck(adminPage,
    (a) => a.t === 'admin_ack' && a.action === 'teleport', 0);
  expect(tpAck.x, 'the ack echoes the clamped target').toBeCloseTo(1600, 0);
  expect(tpAck.y).toBeCloseTo(400, 0);

  // ---- landmark teleport: gas (the refuel bay) ----
  await adminPage.selectOption('#adLandmark', 'gas');
  await adminPage.click('#adGo');
  const gasAck = await nextAck(adminPage,
    (a) => a.t === 'admin_ack' && a.action === 'teleport', 1);
  expect(gasAck.x, 'the gas landmark ack carries a bay position').toBeTruthy();
  await waitNearTarget(victimPage, { x: gasAck.x, y: gasAck.y }, 150);

  // ---- landmark teleport: fountain (the centre) ----
  await adminPage.selectOption('#adLandmark', 'fountain');
  await adminPage.click('#adGo');
  const fountainAck = await nextAck(adminPage,
    (a) => a.t === 'admin_ack' && a.action === 'teleport', 2);
  await waitNearTarget(victimPage, { x: fountainAck.x, y: fountainAck.y }, 150);

  // ---- set: damage + fuel + boost on the target's roster ----
  await adminPage.fill('#adDamage', '0.75');
  await adminPage.fill('#adFuel', '0.2');
  await adminPage.fill('#adBoost', '0.5');
  await adminPage.click('#adApply');
  await victimPage.waitForFunction(() => {
    const l = window.dustValley.scene.scenes[0].locals[0];
    const car = l.roster[l.current];
    // boost trickles back up while untouched (+0.04/s), so assert a band
    return Math.abs(car.damage - 0.75) < 0.01 &&
           Math.abs(car.fuel - 0.2) < 0.01 &&
           car.boost > 0.4 && car.boost < 0.7;
  }, null, { timeout: 15000 });

  // ---- refuel: tank tops up, the dock's ack echoes the full value ----
  await row.locator('button[data-cmd="refuel"]').click();
  const refuelAck = await nextAck(adminPage,
    (a) => a.t === 'admin_ack' && a.action === 'refuel', 0);
  expect(refuelAck.fuel, 'the refuel ack reports a full tank').toBe(1);
  await victimPage.waitForFunction(() => {
    const l = window.dustValley.scene.scenes[0].locals[0];
    return l.roster[l.current].fuel >= 0.99;
  }, null, { timeout: 15000 });

  // ---- repair: damage back to zero ----
  await row.locator('button[data-cmd="repair"]').click();
  await victimPage.waitForFunction(() => {
    const l = window.dustValley.scene.scenes[0].locals[0];
    return l.roster[l.current].damage < 0.01;
  }, null, { timeout: 15000 });

  // ---- autopilot: the driver mode is client-side, relayed to the target ----
  for (const mode of ['kid', 'assist', 'manual']) {
    await adminPage.selectOption('#adDrive', mode);
    await adminPage.click('#adAutopilot');
    await victimPage.waitForFunction(
      (m) => window.DustHandling.mode(0) === m,
      mode, { timeout: 10000 },
    );
  }

  // ---- teleport-to-me: the victim lands on the marshal's car ----
  const marshalPos = await adminPage.evaluate(TARGET_EXPR);
  await adminPage.click('#adTeleportMe');
  await waitNearTarget(victimPage, { x: marshalPos.x, y: marshalPos.y }, 100);

  // ---- pick spot: arm, click the map offset from centre, land there ----
  // expected world point for a click at 65.625% across / 50% down the seat-0
  // camera viewport, computed with the same mapping admin.js uses
  const pickPt = await adminPage.evaluate(() => {
    const scene = window.dustValley.scene.getScene('dust-valley');
    const cam = scene.cameras.main;
    const wv = cam.worldView;
    // Phaser 3.90: camera.x/y/width/height ARE the viewport rect
    const vp = { x: cam.x, y: cam.y, width: cam.width, height: cam.height };
    const gx = vp.x + vp.width * 0.65625;
    const gy = vp.y + vp.height * 0.5;
    return {
      x: Math.round(wv.x + (gx - vp.x) * (wv.width / vp.width)),
      y: Math.round(wv.y + (gy - vp.y) * (wv.height / vp.height)),
    };
  });
  await adminPage.click('#adPick');
  await expect(adminPage.locator('#adPick'), 'the button arms').toHaveClass(/active/);
  const canvas = adminPage.locator('canvas').first();
  const box = await canvas.boundingBox();
  expect(box, 'the game canvas is on screen').toBeTruthy();
  await adminPage.mouse.click(
    box.x + box.width * 0.65625, box.y + box.height * 0.5,
  );
  await expect(adminPage.locator('#adPick'), 'one shot: the button disarms').not.toHaveClass(/active/);
  await expect(adminPage.locator('#adLog'), 'the pick is logged').toContainText('picked spot');
  await waitNearTarget(victimPage, pickPt, 80);

  // any uncaught exception on the marshal page during the run surfaces here
  // instead of hiding behind a timeout
  expect(pageErrors, 'the marshal page threw no uncaught errors').toEqual([]);
});

test('the open dock owns the keyboard and never rewrites typed coords', async () => {
  await ensureDock(adminPage);

  // §37: capture follows the marshal's last pointer interaction, not just
  // the panel's state — test 3's pick-spot click landed on the game canvas,
  // so the dock floats open but un-captured until the marshal clicks back
  // into it (clicking the game screen is how the keys get handed back).
  await adminPage.locator('#adLog').click();
  await expect.poll(
    () => adminPage.evaluate(() => window.DustKeys.keyboardCaptured),
  ).toBe(true);

  // the hand-back itself: a click on the game screen releases the driving
  // keys with the dock still open; a click back into the dock re-captures.
  // Re-anchor first: test 3 dragged the dock ~900px left and the spot
  // persists, so double-click the header (the documented reset — away from
  // the collapse button, hence the offset) to snap it back to the right edge
  // before any fixed canvas point can be trusted.
  await adminPage.locator('#adminDock .ad-head')
    .dblclick({ position: { x: 40, y: 10 } });
  const vp = adminPage.viewportSize();
  const dockBox = await adminPage.locator('#adminDock').boundingBox();
  expect(dockBox.x, 'the reset dock snaps back to the right edge')
    .toBeGreaterThan(vp.width - 400);
  await adminPage.mouse.click(vp.width * 0.25, vp.height * 0.4);
  await expect.poll(
    () => adminPage.evaluate(() => window.DustKeys.keyboardCaptured),
  ).toBe(false);
  await adminPage.locator('#adLog').click();
  await expect.poll(
    () => adminPage.evaluate(() => window.DustKeys.keyboardCaptured),
  ).toBe(true);

  // a leak would move the marshal's own car underneath the panel. First put
  // the car on a standstill: the command test above ends with teleport-to-me
  // (the victim lands ON the marshal's car) and the separation push can
  // leave it sliding when this test starts — a coasting car would blow the
  // bound below for reasons that have nothing to do with the keyboard.
  await adminPage.evaluate(() => {
    const p = window.dustValley.scene.scenes[0].locals[0].player;
    p.vx = 0;
    p.vy = 0;
    p.spin = 0;
  });
  await adminPage.waitForFunction(() => {
    const p = window.dustValley.scene.scenes[0].locals[0].player;
    const h = (window.__dockSettle = window.__dockSettle || []);
    const now = performance.now();
    h.push({ x: p.container.x, y: p.container.y, t: now });
    // time-based retention (not a fixed sample count): at 60 fps 8 samples
    // span only ~133 ms and a ">=250 ms window" can never close
    while (h.length > 2 && h[0].t < now - 500) h.shift();
    const a = h[0], b = h[h.length - 1];
    return Math.hypot(b.x - a.x, b.y - a.y) < 1 && b.t - a.t >= 250;
  }, null, { timeout: 8000 }).catch((e) => {
    throw new Error("the marshal's car never comes to rest — something is "
      + "pushing it (collision/prop overlap?) rather than the keyboard: "
      + e.message);
  });

  const before = await adminPage.evaluate(TARGET_EXPR);
  await adminPage.keyboard.down('ArrowUp');
  await adminPage.waitForTimeout(700);
  await adminPage.keyboard.up('ArrowUp');
  const after = await adminPage.evaluate(TARGET_EXPR);
  expect(Math.hypot(after.x - before.x, after.y - before.y),
    'held drive keys do not reach the car while the dock is up').toBeLessThan(2);

  // edge actions (mute) stay with the panel too
  const muted0 = await adminPage.evaluate(() => window.DustAudio.muted);
  await adminPage.keyboard.press('KeyM');
  await adminPage.waitForTimeout(150);
  expect(await adminPage.evaluate(() => window.DustAudio.muted),
    'the mute key does not reach the game').toBe(muted0);

  // collapse is the "give the keyboard back" gesture
  await adminPage.click('#adCollapse');
  await expect.poll(
    () => adminPage.evaluate(() => window.DustKeys.keyboardCaptured),
  ).toBe(false);
  await adminPage.keyboard.press('KeyM');
  await adminPage.waitForTimeout(150);
  expect(await adminPage.evaluate(() => window.DustAudio.muted),
    'mute works again once the dock is collapsed').toBe(!muted0);

  await adminPage.click('#adTab');
  await expect.poll(
    () => adminPage.evaluate(() => window.DustKeys.keyboardCaptured),
  ).toBe(true);

  // the live x/y sync must not rewrite coordinates the marshal typed, even
  // after focus leaves the field (a click elsewhere in the panel)
  const row = adminPage.locator('.ad-prow').first();
  await row.locator('.ad-pname').click();
  const live = await adminPage.evaluate(() => {
    const l = window.dustValley.scene.scenes[0].locals[0];
    return {
      x: Math.round(l.player.container.x),
      y: Math.round(l.player.container.y),
    };
  });
  const tx = live.x === 4321 ? 1234 : 4321;
  const ty = live.y === 765 ? 567 : 765;
  await adminPage.fill('#adX', String(tx));
  await adminPage.fill('#adY', String(ty));
  await adminPage.click('#adTargetName');
  await adminPage.waitForTimeout(900); // two live-gauge ticks
  await expect(adminPage.locator('#adX'), 'typed x survives the live sync').
    toHaveValue(String(tx));
  await expect(adminPage.locator('#adY'), 'typed y survives the live sync').
    toHaveValue(String(ty));

  // a mouse-clicked command button releases focus, so the next SPACE (boost)
  // can't re-fire it — the "click REFUEL, then refuel again" accident
  await adminPage.evaluate(() => {
    window.__probeAcks = [];
    window.DustNet.on('admin-message', (m) => window.__probeAcks.push(m));
  });
  await row.locator('button[data-cmd="refuel"]').click();
  await adminPage.waitForTimeout(400);
  const refuels = () => adminPage.evaluate(() =>
    window.__probeAcks.filter((a) => a.action === 'refuel').length);
  expect(await refuels(), 'the click sends one refuel').toBe(1);
  expect(await adminPage.evaluate(() => document.activeElement.tagName),
    'the command button does not keep focus').not.toBe('BUTTON');
  await adminPage.keyboard.press('Space');
  await adminPage.waitForTimeout(500);
  expect(await refuels(), 'SPACE does not re-fire the refuel').toBe(1);
});

test('the marshal car swap hands a target a new car from anywhere', async () => {
  await ensureDock(adminPage);

  // dedicated capture for this test (the listener is additive — no dependence
  // on earlier tests' bookkeeping)
  await adminPage.evaluate(() => {
    window.__carAcks = [];
    window.__carErrs = [];
    window.DustNet.on('admin-message', (m) => {
      if (m.t === 'admin_ack' && m.action === 'car') window.__carAcks.push(m);
      if (m.t === 'admin_error' &&
          /unknown car|no such player/.test(String(m.message || ''))) {
        window.__carErrs.push(m);
      }
    });
  });
  const len = (k) => adminPage.evaluate((key) => window[key].length, k);
  const at = (k, i) => adminPage.evaluate((a) => window[a.k][a.i], { k, i });
  const victimCar = () => victimPage.evaluate(() => {
    const l = window.dustValley.scene.scenes[0].locals[0];
    const car = l.roster[l.current];
    return { key: car.key, fuel: car.fuel, damage: car.damage };
  });

  // select the victim (still joined from the command test)
  const row = adminPage.locator('.ad-prow', { hasText: 'TuneVictim' });
  await expect(row, 'the victim is still joined').toBeVisible({ timeout: 10000 });
  await row.locator('.ad-pname').click();
  const victimId = await row.getAttribute('data-id');

  // ---- happy path: dirty the target, then swap it onto a fresh car ----
  await adminPage.fill('#adFuel', '0.15');
  await adminPage.fill('#adDamage', '0.9');
  await adminPage.click('#adApply');
  await victimPage.waitForFunction(() => {
    const l = window.dustValley.scene.scenes[0].locals[0];
    const car = l.roster[l.current];
    return car.fuel < 0.2 && car.damage > 0.85;
  }, null, { timeout: 15000 });

  const before = await victimCar();
  const fresh = before.key === 'car_blaze' ? 'car_comet' : 'car_blaze';
  const freshName = fresh === 'car_blaze' ? 'Blaze' : 'Comet';
  await adminPage.selectOption('#adCar', fresh);
  const n0 = await len('__carAcks');
  await adminPage.click('#adCarApply');

  // the marshal's ack echoes the swap…
  await adminPage.waitForFunction(
    (n) => window.__carAcks.length > n, n0, { timeout: 8000 });
  const ack = await at('__carAcks', n0);
  expect(ack.target, 'the ack echoes the target').toBe(victimId);
  expect(ack.car, 'the ack echoes the car key').toBe(fresh);

  // …the target gets the note naming the new car…
  await expect(victimPage.locator('#adminToast'),
    'the target sees the swap note naming the car')
    .toContainText('swapped your car to ' + freshName);

  // …and really drives it: the gauges follow the new car's per-car state
  // (fresh tank, no inherited damage — the dirty values stay with the old car)
  await victimPage.waitForFunction((key) => {
    const l = window.dustValley.scene.scenes[0].locals[0];
    const car = l.roster[l.current];
    return car.key === key && car.fuel > 0.95 && car.damage < 0.05;
  }, fresh, { timeout: 15000 });

  // ---- invalid key: refused, the car is untouched ----
  const e0 = await len('__carErrs');
  await adminPage.evaluate((id) => {
    window.DustNet.sendRaw({
      t: 'admin', cmd: 'car', target: id, car: 'car_hover',
    });
  }, victimId);
  await adminPage.waitForFunction(
    (n) => window.__carErrs.length > n, e0, { timeout: 8000 });
  const refused = await at('__carErrs', e0);
  expect(refused.message, 'an unknown car key is refused')
    .toMatch(/unknown car/);
  expect((await victimCar()).key, 'the refused swap leaves the car alone')
    .toBe(fresh);

  // ---- same-car request: a no-op ack, not an error ----
  const n1 = await len('__carAcks');
  await adminPage.selectOption('#adCar', fresh); // already the target's car
  await adminPage.click('#adCarApply');
  await adminPage.waitForFunction(
    (n) => window.__carAcks.length > n, n1, { timeout: 8000 });
  expect((await at('__carAcks', n1)).car, 'the no-op still acks').toBe(fresh);
  expect((await victimCar()).key, 'and changes nothing').toBe(fresh);

  // ---- unknown target: "no such player" ----
  const e1 = await len('__carErrs');
  await adminPage.evaluate(() => {
    window.DustNet.sendRaw({
      t: 'admin', cmd: 'car', target: 'no-such-player', car: 'car_comet',
    });
  });
  await adminPage.waitForFunction(
    (n) => window.__carErrs.length > n, e1, { timeout: 8000 });
  expect((await at('__carErrs', e1)).message,
    'an unknown target is refused').toMatch(/no such player/);

  // ---- mid-race: a swap while the race runs keeps the seat on its line ----
  await adminPage.selectOption('#adMode', 'race');
  await adminPage.click('#adModeStart');
  await victimPage.waitForFunction(() => {
    const s = window.dustValley.scene.scenes[0];
    return !!(s.modeInfo && s.modeInfo.kind === 'race');
  }, null, { timeout: 15000 });

  // §60: the staged grid starts EMPTY — with no enrollee the race aborts at
  // the 20 s stage deadline (NO DRIVERS JOINED), a window a slow suite run
  // could land inside right below. One E press enrolls the target (the real
  // player path): the convoy parks it on the grid and the race runs for real
  // — stage → countdown → racing — so the swap below always lands in a live
  // race with no deadline exposure.
  await pressE(victimPage);

  // the convoy driver parks the car on its grid slot first — wait for the
  // stillness so "position kept" measures the swap, not the drive-in
  await victimPage.waitForFunction(() => {
    const p = window.dustValley.scene.scenes[0].locals[0].player;
    const h = (window.__stageSettle = window.__stageSettle || []);
    const now = performance.now();
    h.push({ x: p.container.x, y: p.container.y, t: now });
    while (h.length > 2 && h[0].t < now - 400) h.shift();
    const a = h[0], b = h[h.length - 1];
    return Math.hypot(b.x - a.x, b.y - a.y) < 2 && b.t - a.t >= 400;
  }, null, { timeout: 20000 });

  const pre = await victimPage.evaluate(() => {
    const s = window.dustValley.scene.scenes[0];
    const l = s.locals[0];
    return {
      x: l.player.container.x, y: l.player.container.y,
      key: l.roster[l.current].key,
      phase: s.modeInfo ? s.modeInfo.phase : null,
    };
  });
  expect(['stage', 'countdown', 'racing'],
    'the swap lands while the race is running').toContain(pre.phase);

  const other = pre.key === 'car_comet' ? 'car_blaze' : 'car_comet';
  await adminPage.selectOption('#adCar', other);
  await adminPage.click('#adCarApply');
  await victimPage.waitForFunction((key) => {
    const l = window.dustValley.scene.scenes[0].locals[0];
    return l.roster[l.current].key === key;
  }, other, { timeout: 15000 });

  const post = await victimPage.evaluate(() => {
    const l = window.dustValley.scene.scenes[0].locals[0];
    return { x: l.player.container.x, y: l.player.container.y };
  });
  expect(Math.hypot(post.x - pre.x, post.y - pre.y),
    'the mid-race swap keeps the seat on its line').toBeLessThan(150);

  // leave the world clean: the race stops and the client resets to free roam
  await adminPage.click('#adModeStop');
  await victimPage.waitForFunction(() => {
    const s = window.dustValley.scene.scenes[0];
    return s.modeInfo === null;
  }, null, { timeout: 15000 });

  // any uncaught exception on the marshal page during the run surfaces here
  // instead of hiding behind a timeout
  expect(pageErrors, 'the marshal page threw no uncaught errors').toEqual([]);
});
