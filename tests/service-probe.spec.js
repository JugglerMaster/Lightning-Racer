// tests/service-probe.spec.js — §54 one-touch service probe, against a
// dedicated server.py (tests/dedicated-server.js, port 8255 — never the live
// :8000 server or the shared :8124 suite server).
//
// Covers the client-side SERVICE errand end to end:
//   1. happy path — a SERVICE press (real KeyG on a keyboard page, a real
//      tap on the ?touch=1 SERVICE button on a second page, run sequentially
//      so only one car is at the pump) sends the car to the GAS bay: it stops
//      within the 34 px latch radius, the tank fills, and patrol resumes.
//      The car starts at (1100, 400) heading east with fuel 0.4 — above the
//      0.22 auto-trigger, so the press is provably the trigger.
//   2. damaged + low fuel — damage is raised while the seat is MANUAL (the
//      picker never runs there), then kid mode + requestService in one
//      evaluate: the first patrol frame queues legs ['mech','gas'] (damage
//      0.6 > the 0.30 trigger), repairs at MECH (damage → 0), then fills at
//      GAS. The queue head pops only on leg completion.
//   3. stage hold — the seats enroll at the stage window first (§60: an empty
//      grid aborts otherwise), then a press during the race stage stays queued
//      (servicePending is module-level and staging seats never reach the
//      consumption code) through stage + countdown and is consumed on the
//      first GO frame. Ends by stopping the race so later tests get a clean
//      world.
//   4. auto-refuel discard — fuel 0.15 (< the 0.22 trigger) makes the picker
//      start a refuel on its own; a SERVICE press mid-errand is discarded
//      within a frame (no second errand, no re-route).
//   5. occupied bay — a manual occupant parked at the GAS stop blocks the
//      requester: the 8 s no-progress watchdog parks it at the 150 px
//      standoff (bounded position variance — no wedge oscillation), and when
//      the occupant is teleported away the retry re-approaches and the fill
//      completes well inside the 30 s give-up.
//   6. manual seat — the press is inert with the 'SERVICE NEEDS AN AI DRIVER
//      — SET IT IN CONTROLS' popup; nothing queues.
//   7. rebind white-box — the CONTROLS panel shows the Service row (default
//      keyboard G, pad —), DustKeys._assign('service','KeyH',0) + a real KeyH
//      press then starts the errand.
//
// Geometry: the GAS stop node is (1300, 788) on the TC_GAS driveway, the pump
// interact (1300, 806) r 64; MECH is (1300, 1610). Heading 0 = north, π/2 =
// east. Teleports go through the admin channel (server-authoritative) and
// null the seat's autopilot state right after, fresh from the new position.
const { test, expect } = require('@playwright/test');
const { startDedicatedServer, stopDedicatedServer } = require('./dedicated-server');

test.setTimeout(180_000);

const DEDICATED_PORT = 8255;
const ADMIN_PASSWORD = 'service-probe';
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

function watchErrors(page, errors) {
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() === 'error' && !m.text().includes('favicon')) {
      errors.push(`console: ${m.text()}`);
    }
  });
}

async function joinGame(page, name, query = '') {
  await page.goto(dedicated.base + '/' + query);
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

// Admin login + the dock it opens. The dock captures the keyboard while open
// (js/admin.js holdKeyboard), so tests that press real keys collapse it
// afterwards ("gives the keyboard back to the car").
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

async function collapseDock(page) {
  await page.click('#adCollapse', { timeout: 5000 });
}

// §60: one E press on a tab — the interact hold's rising edge is the race
// entry request, the release resets the latch (the §60 handleInteractions
// branch). Used to enroll seats into the empty staged grid.
async function pressE(page) {
  await page.evaluate(() => {
    window.DustKeys.setVirtual(0, 'interact', true);
  });
  await page.waitForTimeout(150);
  await page.evaluate(() => {
    window.DustKeys.setVirtual(0, 'interact', false);
  });
}

// Teleport seat 0's car (position + heading + optional speed kick) and reset
// the autopilot state client-side, fresh from the new position.
async function adminTeleport(page, x, y, heading = null, speed = 0) {
  const id = await page.evaluate(
    () => window.dustValley.scene.scenes[0].locals[0].net.playerId,
  );
  await page.evaluate(({ id, x, y, heading, speed }) => {
    const msg = { t: 'admin', cmd: 'teleport', target: id, x, y };
    if (heading !== null) msg.heading = heading;
    if (speed) msg.speed = speed;
    window.DustNet.sendRaw(msg);
  }, { id, x, y, heading, speed });
  await page.evaluate(() => {
    window.dustValley.scene.scenes[0].locals[0].ai = null;
  });
}

// Write gauges into this seat's sim state (server-authoritative, §50).
async function adminSet(page, fields) {
  const id = await page.evaluate(
    () => window.dustValley.scene.scenes[0].locals[0].net.playerId,
  );
  await page.evaluate(({ id, fields }) => {
    window.DustNet.sendRaw({ t: 'admin', cmd: 'set', target: id, ...fields });
  }, { id, fields });
}

async function waitForFuel(page, check, timeout = 10_000) {
  await page.waitForFunction(check, null, { timeout });
}

const FUEL_OF = `(window.dustValley.scene.scenes[0].locals[0].roster[window.dustValley.scene.scenes[0].locals[0].current].fuel)`;

// Seat 0's live state: tank, damage, position, autopilot mode/errand, and
// whether a SERVICE press is still queued.
function seatState(page) {
  return page.evaluate(() => {
    const s = window.dustValley.scene.scenes[0];
    const l = s.locals[0];
    const c = l.player.container;
    const ai = l.ai;
    return {
      x: c.x, y: c.y,
      fuel: l.roster[l.current].fuel,
      damage: l.roster[l.current].damage,
      mode: ai ? ai.mode : null,
      svc: ai && ai.svc ? ai.svc.slice() : null,
      goal: ai ? ai.goal : null,
      svcStand: ai && ai.svcStand ? { x: ai.svcStand.x, y: ai.svcStand.y } : null,
      pending: window.DustAutopilot.servicePending(0),
      phase: s.modeInfo ? s.modeInfo.phase : null,
    };
  });
}

const GAS_STOP = { x: 1300, y: 788 };

// Poll the errand from press to completion: the car must start the errand
// (svc is only ever set by consumption — the picker never sets it), stop at
// the pump, fill, and rejoin patrol. Returns the min distance to the stop
// node and the completion sample (null on timeout).
async function pollErrand(page, timeout = 45_000) {
  const t0 = Date.now();
  let started = false;
  let minD = Infinity;
  let done = null;
  while (Date.now() - t0 < timeout) {
    const st = await seatState(page);
    const d = Math.hypot(st.x - GAS_STOP.x, st.y - GAS_STOP.y);
    if (d < minD) minD = d;
    if (!started && st.svc && st.svc.length) started = true;
    if (started && st.fuel >= 0.999 && !st.svc && st.mode === 'patrol' && !st.pending) {
      done = st;
      break;
    }
    await page.waitForTimeout(100);
  }
  return { started, minD, done };
}

test('happy path: a SERVICE press sends the car to the pump, fills it, and patrol resumes (keyboard + touch)', async ({ page, browser }) => {
  const errors = [];
  watchErrors(page, errors);
  await joinGame(page, 'SvcHappyKbd');
  await adminLogin(page);
  await collapseDock(page);
  await page.evaluate(() => window.DustHandling.setMode(0, 'kid'));
  // top straight west of the TC_GAS node, heading east: the short route is
  // TC_GAS → the GAS driveway → the stop, ~590 px
  await adminTeleport(page, 1100, 400, Math.PI / 2, 0);
  // fuel 0.4 — above the 0.22 auto-trigger, so the press is the trigger
  await adminSet(page, { fuel: 0.4 });
  await waitForFuel(page, `Math.abs(${FUEL_OF} - 0.4) < 0.05`);

  // the real keyboard path: KeyG queues the press, handleServicePress queues
  // the request, consumption starts the errand on the next frame
  await page.keyboard.press('KeyG');
  const kb = await pollErrand(page);
  expect(kb.started, 'the KeyG press started the errand').toBe(true);
  expect(kb.done, 'errand completed: full tank, back on patrol').not.toBeNull();
  expect(kb.minD, 'the car stopped at the pump (34 px latch)').toBeLessThanOrEqual(45);

  // park this car out of the way (manual + far corner) so the touch part runs
  // one errand at a time at the pump
  await page.evaluate(() => window.DustHandling.setMode(0, 'manual'));
  await adminTeleport(page, 350, 1100, 0, 0);

  // the real touch path: ?touch=1 shows the SERVICE button; a click is
  // pointerdown+pointerup, which bindTap turns into a virtual press
  const page2 = await browser.newPage();
  watchErrors(page2, errors);
  await joinGame(page2, 'SvcHappyTouch', '?touch=1');
  await adminLogin(page2);
  await collapseDock(page2);
  await page2.evaluate(() => window.DustHandling.setMode(0, 'kid'));
  await adminTeleport(page2, 1100, 400, Math.PI / 2, 0);
  await adminSet(page2, { fuel: 0.4 });
  await waitForFuel(page2, `Math.abs(${FUEL_OF} - 0.4) < 0.05`);

  await page2.click('#tcService');
  const tc = await pollErrand(page2);
  expect(tc.started, 'the SERVICE tap started the errand').toBe(true);
  expect(tc.done, 'the tap errand completed the same way').not.toBeNull();
  expect(tc.minD, 'the tapped car stopped at the pump').toBeLessThanOrEqual(45);

  expect(errors, 'no page errors').toEqual([]);
});

test('damaged + low fuel: the errand queues MECH first, then GAS', async ({ page }) => {
  const errors = [];
  watchErrors(page, errors);
  await joinGame(page, 'SvcDmg');
  await adminLogin(page);
  await adminTeleport(page, 1100, 400, Math.PI / 2, 0);
  // raise damage + drain fuel while the seat is still MANUAL: the picker never
  // runs there, so nothing auto-triggers before the request
  await adminSet(page, { damage: 0.6, fuel: 0.15 });
  await waitForFuel(
    page,
    `(() => { const l = window.dustValley.scene.scenes[0].locals[0];
      return l.roster[l.current].damage > 0.5 && l.roster[l.current].fuel < 0.2; })()`,
  );
  expect(await page.evaluate(() => window.DustAutopilot.enabled(0)), 'manual until the flip').toBe(false);

  // flip to kid + request in one synchronous evaluate: the first patrol frame
  // consumes it — damage 0.6 > 0.30 → legs ['mech','gas']
  await page.evaluate(() => {
    window.DustHandling.setMode(0, 'kid');
    window.DustAutopilot.requestService(0);
  });
  await page.waitForFunction(() => {
    const ai = window.dustValley.scene.scenes[0].locals[0].ai;
    return !!(ai && ai.svc && ai.svc.length === 2 && ai.svc[0] === 'mech' && ai.mode === 'transit' && ai.goal === 'MECH');
  }, null, { timeout: 10_000 });

  // drive to MECH and repair: the leg completes at damage ≤ 0.004
  await waitForFuel(
    page,
    `window.dustValley.scene.scenes[0].locals[0].roster[window.dustValley.scene.scenes[0].locals[0].current].damage <= 0.004`,
    90_000,
  );
  // the queue head popped: ['gas'] remains, routed to the GAS bay
  await page.waitForFunction(() => {
    const ai = window.dustValley.scene.scenes[0].locals[0].ai;
    return !!(ai && ai.svc && ai.svc.length === 1 && ai.svc[0] === 'gas');
  }, null, { timeout: 10_000 });

  // and the tank fills — errand over, patrol resumes. The MECH→GAS leg is a
  // full half-lap of the loop (~3.7k px: spur exit, BC→BL→ML→TL→TC_GAS, then
  // the pump spur) — 30-55 s of driving with corner + stuck-recovery variance.
  // With the drained tank the car may run dry en route instead: the sim's
  // free tow (hold interact, 2 s, sim.py) then short-circuits the leg with a
  // teleport to the pump (~14 s). Both paths land well inside 90 s; the old
  // 45 s budget only fit the tow path and flaked on full-lap runs.
  await waitForFuel(
    page,
    `(() => { const s = window.dustValley.scene.scenes[0]; const l = s.locals[0];
      const ai = l.ai;
      return l.roster[l.current].fuel >= 0.999 && !(ai && ai.svc && ai.svc.length) && ai.mode === 'patrol'; })()`,
    90_000,
  );
  expect(errors, 'no page errors').toEqual([]);
});

test('a SERVICE press during stage/countdown is held until GO', async ({ page, browser }) => {
  const errors = [];
  watchErrors(page, errors);
  const pageB = await browser.newPage();
  watchErrors(pageB, errors);
  await joinGame(page, 'SvcRaceA');
  await joinGame(pageB, 'SvcRaceB');
  await page.evaluate(() => window.DustHandling.setMode(0, 'kid'));
  await adminLogin(page);
  await collapseDock(page);

  // start the race (2+ joined players)
  await page.evaluate(() => {
    window.DustNet.sendRaw({ t: 'admin', cmd: 'mode', action: 'start', mode: 'race' });
  });
  await page.waitForFunction(
    () => window.__acks.some((a) => a.t === 'admin_ack' && a.action === 'mode' && a.mode === 'race'),
    null, { timeout: 8000 },
  );
  await page.waitForFunction(() => {
    const s = window.dustValley.scene.scenes[0];
    return !!(s.modeInfo && s.modeInfo.kind === 'race' && s.modeInfo.phase === 'stage');
  }, null, { timeout: 15_000 });

  // §60: the race stages an EMPTY grid — both seats press E during the stage
  // window to enroll (the real-player path; pre-§60 conscription enrolled them
  // automatically), or the stage aborts with NO DRIVERS JOINED before the GO
  // this test waits for. The enrollment answers re-broadcast the slot list,
  // which arms each seat's convoy; the cars drive to their grid slots and the
  // stage advances on arrival (or its 20 s deadline).
  await pressE(page);
  await pressE(pageB);

  // press during the stage: handleServicePress runs every frame (before the
  // staging branch), but staging seats never reach the consumption code —
  // the request waits in the module-level map
  await page.keyboard.press('KeyG');
  await page.waitForFunction(() => window.DustAutopilot.servicePending(0), null, { timeout: 2000 });

  // stage → countdown (all cars staged or the 20 s stage timeout) — still queued
  await page.waitForFunction(() => {
    const s = window.dustValley.scene.scenes[0];
    return !!(s.modeInfo && s.modeInfo.kind === 'race' && s.modeInfo.phase === 'countdown');
  }, null, { timeout: 40_000 });
  expect(await page.evaluate(() => window.DustAutopilot.servicePending(0)),
    'the press survived the countdown').toBe(true);

  // GO: the first patrol frame consumes it and the errand starts
  await page.waitForFunction(() => {
    const s = window.dustValley.scene.scenes[0];
    if (!s.modeInfo || s.modeInfo.phase !== 'racing') return false;
    return !window.DustAutopilot.servicePending(0);
  }, null, { timeout: 25_000 });
  await page.waitForFunction(() => {
    const ai = window.dustValley.scene.scenes[0].locals[0].ai;
    return !!(ai && ai.svc && ai.svc.length);
  }, null, { timeout: 5000 });

  // stop the race so the next tests get a clean free-roam world
  await page.evaluate(() => {
    window.DustNet.sendRaw({ t: 'admin', cmd: 'mode', action: 'stop' });
  });
  await page.waitForFunction(() => !window.dustValley.scene.scenes[0].modeInfo, null, { timeout: 10_000 });
  expect(errors, 'no page errors').toEqual([]);
});

test('a press during an auto-triggered refuel is discarded, not re-routed', async ({ page }) => {
  const errors = [];
  watchErrors(page, errors);
  await joinGame(page, 'SvcAuto');
  await adminLogin(page);
  // Drain the tank while the seat is still MANUAL (test 2's pattern): the
  // picker never runs there and the car sits still at its spawn, so nothing
  // carries it away before the fuel mirror lands. The old order (kid mode
  // first) raced the mirror: the patrol AI drives the freshly landed car
  // along its route (the GAS spur is a dead end south — the ring node is
  // north), and when the mirror arrives a second or two late (suite load)
  // dGas is already past the 90 px near-bay distance — the picker commits
  // 'transit' from a stale position instead of 'refuel' and the drive back
  // to the pump lands outside the wait (flake seen 2026-12-19: green
  // standalone, red in two consecutive 4-worker suite runs).
  await adminSet(page, { fuel: 0.15 });
  await waitForFuel(page, `${FUEL_OF} < 0.2`);
  // Park on the GAS driveway, 48 px from the stop node (< the 90 px
  // near-bay distance). The optimistic admin_apply snap puts the car there
  // instantly, but a snapshot built before the teleport can still arrive
  // right afterwards and drag it back to the spawn for a tick or two — and
  // the picker's first frame reads this position (the flake: dGas 852.8
  // from the spawn commits 'transit' instead of 'refuel'). So the seat is
  // not handed to the AI until the pump position has held across several
  // snapshots: five consecutive ~100 ms samples inside the ring, any
  // drag-back resetting the count.
  await adminTeleport(page, 1300, 740, Math.PI, 0);
  await page.waitForFunction(() => {
    const c = window.dustValley.scene.scenes[0].locals[0].player.container;
    const inRing = Math.hypot(c.x - 1300, c.y - 740) < 25;
    const hold = window.__parkHold ||
      (window.__parkHold = { n: 0, last: -1e9 });
    const now = performance.now();
    if (inRing) {
      if (now - hold.last >= 100) { hold.n++; hold.last = now; }
    } else {
      hold.n = 0;
    }
    return hold.n >= 5;
  }, null, { timeout: 15_000 });
  // Flip to kid only once the car is at the pump with the drained tank: the
  // picker's first frame sees fuel 0.15 < 0.22 at dGas ~66 and starts the
  // refuel by itself — no driving window, no mirror race
  await page.evaluate(() => window.DustHandling.setMode(0, 'kid'));
  await page.waitForFunction(() => {
    const ai = window.dustValley.scene.scenes[0].locals[0].ai;
    return !!(ai && ai.mode === 'refuel');
  }, null, { timeout: 10_000 });

  // a SERVICE press mid-errand: the tap adds nothing — consumption discards
  // it within a frame (no second errand, no re-route)
  const accepted = await page.evaluate(() => window.DustAutopilot.requestService(0));
  expect(accepted, 'the press was queued for one frame').toBe(true);
  await page.waitForTimeout(400);
  const st = await seatState(page);
  expect(st.pending, 'discarded within a frame').toBe(false);
  expect(st.svc, 'no service errand was queued').toBeFalsy();
  expect(st.mode, 'still refuelling — no re-route').toBe('refuel');

  // and the auto-refuel itself completes untouched
  await waitForFuel(
    page,
    `window.dustValley.scene.scenes[0].locals[0].roster[window.dustValley.scene.scenes[0].locals[0].current].fuel >= 0.999`,
    20_000,
  );
  expect(errors, 'no page errors').toEqual([]);
});

test('an occupied bay: the requester waits at a standoff and finishes once the bay clears', async ({ page, browser }) => {
  const errors = [];
  watchErrors(page, errors);
  const pageB = await browser.newPage(); // the requester
  watchErrors(pageB, errors);
  await joinGame(page, 'SvcBayOcc');
  await joinGame(pageB, 'SvcBayWait');

  // the occupant: manual (default), parked dead at the GAS stop facing down
  // the driveway — the 64 px pump radius fits one car
  await adminLogin(page);
  await adminTeleport(page, 1300, 788, Math.PI, 0);

  // the requester: kid mode, routed to the pump with a tank worth watching
  await adminLogin(pageB);
  await pageB.evaluate(() => window.DustHandling.setMode(0, 'kid'));
  await adminTeleport(pageB, 1100, 400, Math.PI / 2, 0);
  await adminSet(pageB, { fuel: 0.3 });
  await waitForFuel(pageB, `Math.abs(${FUEL_OF} - 0.3) < 0.05`);
  await pageB.evaluate(() => window.DustAutopilot.requestService(0));

  // the approach wedges on the occupant: no >1 px of progress for 8 s →
  // the occupied-bay wait parks the car 150 px back along the approach
  await pageB.waitForFunction(() => {
    const ai = window.dustValley.scene.scenes[0].locals[0].ai;
    return !!(ai && ai.svcStand);
  }, null, { timeout: 40_000 });

  // back up to the post and CAPTURE it (handbrake hold, svcHeld), then hold:
  // bounded position variance over the hold window (the wedge loop is the
  // failure this catches). Waiting on svcHeld — not a loose distance proxy —
  // so the samples below assert the hold, not the approach.
  await pageB.waitForFunction(() => {
    const s = window.dustValley.scene.scenes[0];
    const l = s.locals[0];
    const ai = l.ai;
    if (!ai || !ai.svcStand) return false;
    const c = l.player.container;
    return ai.svcHeld === true
      && Math.hypot(c.x - ai.svcStand.x, c.y - ai.svcStand.y) < 30;
  }, null, { timeout: 15_000 });
  for (let i = 0; i < 5; i++) {
    const s = await pageB.evaluate(() => {
      const l = window.dustValley.scene.scenes[0].locals[0];
      const c = l.player.container;
      return {
        x: c.x, y: c.y,
        stand: l.ai && l.ai.svcStand ? { x: l.ai.svcStand.x, y: l.ai.svcStand.y } : null,
      };
    });
    expect(s.stand, 'still holding the post — not wedged, not given up').not.toBeNull();
    expect(Math.hypot(s.x - s.stand.x, s.y - s.stand.y), 'holds the post — no oscillation').toBeLessThan(30);
    await pageB.waitForTimeout(250);
  }

  // the occupant moves — the bay clears
  await adminTeleport(page, 350, 1800, 0, 0);

  // the retry re-approaches, latches and fills — well inside the 30 s give-up
  await pageB.waitForFunction(() => {
    const s = window.dustValley.scene.scenes[0];
    const l = s.locals[0];
    const ai = l.ai;
    return l.roster[l.current].fuel >= 0.999 && !(ai && ai.svc && ai.svc.length);
  }, null, { timeout: 25_000 });
  expect(errors, 'no page errors').toEqual([]);
});

test('a manual seat gets the CONTROLS hint instead of a queued errand', async ({ page }) => {
  const errors = [];
  watchErrors(page, errors);
  await joinGame(page, 'SvcManual');
  // seat 0 is manual by default — no admin, no mode change, no dock

  await page.keyboard.press('KeyG');
  await page.waitForFunction(() => {
    const s = window.dustValley.scene.scenes[0];
    const hud = s.huds && s.huds[0];
    return !!(hud && hud.popupText && /SERVICE NEEDS AN AI DRIVER/.test(hud.popupText.text || ''));
  }, null, { timeout: 5000 });

  const text = await page.evaluate(() => {
    const s = window.dustValley.scene.scenes[0];
    return s.huds[0].popupText.text;
  });
  expect(text).toContain('SERVICE NEEDS AN AI DRIVER');
  expect(await page.evaluate(() => window.DustAutopilot.servicePending(0)),
    'nothing queues for a manual seat').toBe(false);
  expect(errors, 'no page errors').toEqual([]);
});

test('SERVICE is rebindable: CONTROLS shows G / — and the rebound key drives it', async ({ page }) => {
  const errors = [];
  watchErrors(page, errors);
  await joinGame(page, 'SvcRebind');

  // the CONTROLS panel row: label, default keyboard binding, pad cell
  await page.evaluate(() => window.openBindsPanel());
  const row = await page.evaluate(() => {
    const rows = Array.from(document.querySelectorAll('.bind-row'));
    const r = rows.find((row) => {
      const lab = row.querySelector('.bind-label');
      return lab && lab.textContent === 'Service (auto-drive to shop)';
    });
    if (!r) return null;
    const kb = r.querySelector('.bind-key:not(.bind-pad)');
    const pad = r.querySelector('.bind-pad');
    return { key: kb ? kb.textContent : null, pad: pad ? pad.textContent : null };
  });
  expect(row, 'the Service row exists in CONTROLS').not.toBeNull();
  expect(row.key, 'default keyboard binding is G').toBe('G');
  expect(row.pad, 'no pad binding by default').toBe('\u2014');
  await page.evaluate(() => window.closeBindsPanel());

  // rebind to KeyH and prove the new key really drives the action: kid mode
  // (the press would otherwise be inert), fuel full + damage 0 (the picker
  // never fires), so an errand can only start from the rebound press
  await page.evaluate(() => window.DustHandling.setMode(0, 'kid'));
  await page.evaluate(() => window.DustKeys._assign('service', 'KeyH', 0));
  await page.keyboard.press('KeyH');
  await page.waitForFunction(() => {
    const ai = window.dustValley.scene.scenes[0].locals[0].ai;
    return !!(ai && ai.svc && ai.svc.length);
  }, null, { timeout: 5000 });
  expect(errors, 'no page errors').toEqual([]);
});