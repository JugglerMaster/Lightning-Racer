// tests/race-enter-probe.spec.js — §60 race-entry probe.
//
// §60 makes race entry opt-in: _start_race stages an EMPTY grid (nobody is
// conscripted), a seat presses E during the stage/countdown window to take a
// grid slot (race_enter -> race_enter_ack + a stage re-broadcast that arms
// its convoy), a stage deadline with zero enrollees aborts the race (NO
// DRIVERS JOINED), and mid-race joiners free-roam instead of being
// auto-enrolled — the §37 quorum, the standings line and the raceEnd results
// scope to the enrollees only. This probe pins the contract end to end on a
// private world:
//   - the marshal's RACE start conscripts nobody: empty roster, no convoy
//     target, the join banner on every seat
//   - E at the pump still refuels (service priority — no race_enter leaves)
//   - E enrolls: ack ok + slot, the stage re-broadcast arms the convoy, the
//     HUD flips to the slot line; a second seat joins; a repeat press is
//     refused ALREADY RACING
//   - a mid-race joiner roams: no slot, no staging, no POS line, and its
//     race_enter is refused RACE ALREADY STARTED
//   - the race finishes on the enrollees' quorum (two racers, first
//     finisher) and the results carry exactly the two enrollee ids — the
//     roamer is absent
//   - a restarted race nobody enters aborts at the stage deadline with the
//     NO DRIVERS JOINED reason and never reaches a countdown
//
// Records: a finished race folds laps into records.json — a PRIVATE courses
// dir (COURSES_DIR env) keeps the real one untouched, and the env-bearing
// spawn owns its port (orphan-kill inside startDedicatedServer).
const { test, expect } = require('@playwright/test');
const { startDedicatedServer, stopDedicatedServer } = require('./dedicated-server');
const fs = require('fs');
const os = require('os');
const path = require('path');

test.setTimeout(300_000);

const DEDICATED_PORT = 8274;
const ADMIN_PASSWORD = 'race-enter-probe';
const COURSES_TMP = path.join(os.tmpdir(), 'dv-race-enter-courses');
let dedicated = null;

test.beforeAll(async () => {
  fs.rmSync(COURSES_TMP, { recursive: true, force: true });
  fs.mkdirSync(COURSES_TMP, { recursive: true });
  dedicated = await startDedicatedServer(DEDICATED_PORT, {
    COURSES_DIR: COURSES_TMP,
    ADMIN_PASSWORD,
  });
});

test.afterAll(async () => {
  stopDedicatedServer(dedicated);
  dedicated = null;
});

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

// The admin channel on a joined tab: log in once, then teleport that seat's
// own car. Server-authoritative since §50.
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

async function adminTeleport(page, x, y, heading) {
  const id = await page.evaluate(
    () => window.dustValley.scene.scenes[0].locals[0].net.playerId,
  );
  await page.evaluate(({ id, x, y, heading }) => {
    window.DustNet.sendRaw({
      t: 'admin', cmd: 'teleport', target: id, x, y, heading,
    });
  }, { id, x, y, heading });
}

// Teleport + wait for server authority. admin_apply moves the container
// instantly, but remotes.update overwrites it from the latest snapshot row
// every frame — until the first post-warp row lands (≤ one snapshot interval
// out), the pre-warp position snaps the car back, and a hop > 400 px hard-
// snaps. Anything position-sensitive (a service-radius check, an E press)
// must wait for the row to reach the target AND the container to settle on
// it, or it samples the admin_apply transient.
async function adminTeleportSettled(page, x, y, heading) {
  await adminTeleport(page, x, y, heading);
  await page.waitForFunction((t) => {
    const s = window.dustValley.scene.scenes[0];
    const row = s.remotes.row(s.locals[0].net.playerId);
    return !!row && Math.hypot(row.x - t.x, row.y - t.y) < 1;
  }, { x, y }, { timeout: 5000 });
  await page.waitForFunction((t) => {
    const s = window.dustValley.scene.scenes[0];
    const c = s.locals[0].player.container;
    return Math.hypot(c.x - t.x, c.y - t.y) < 4;
  }, { x, y }, { timeout: 5000 });
}

// Park at the plaza and settle on the strip itself (the strip renders a
// frame or two after fmOpen flips online — settle on the strip, not the flag).
async function parkAtFountain(page) {
  await adminTeleport(page, 1600, 1200, Math.PI / 2);
  await page.waitForFunction(
    () => window.dustValley.scene.scenes[0].locals[0].fmOpen,
    null, { timeout: 8000 },
  );
  await page.waitForFunction(
    () => !!window.dustValley.scene.scenes[0].huds[0].stripState,
    null, { timeout: 5000 },
  );
}

// Tap the §60 + mode broadcasts on a tab: the enrollment answers, the mode
// ends (with any reason) and the countdown digits — the abort assertions
// read all three straight off the wire.
async function tapAcks(page) {
  await page.evaluate(() => {
    window.__raceAcks = [];
    window.DustNet.on('race_enter_ack', (m) => window.__raceAcks.push(m));
    window.__modeEnds = [];
    window.DustNet.on('modeEnd', (m) => window.__modeEnds.push(m || {}));
    window.__countdowns = [];
    window.DustNet.on('countdown', (m) => window.__countdowns.push(m));
  });
}

// Fountain item idx (0-based) with its number key — §17 makes the press the
// activation itself. `wait` describes the observable the press should move:
// { laps: N } for a cycled total, { closed: true } for a closing item,
// { hint: '...' } for a refusal.
async function fireItem(page, idx, wait) {
  await page.evaluate((i) => {
    DustKeys.setVirtual(0, 'car' + (i + 1), true);
    DustKeys.setVirtual(0, 'car' + (i + 1), false);
  }, idx);
  if (wait) {
    await page.waitForFunction((w) => {
      const s = window.dustValley.scene.scenes[0];
      const l = s.locals[0];
      if (w.laps !== undefined && s.raceLaps !== w.laps) return false;
      if (w.closed && l.fmOpen) return false;
      if (w.hint !== undefined && (l.fmHint || '') !== w.hint) return false;
      return true;
    }, wait, { timeout: 8000 }).catch(() => {});
  }
  await page.waitForTimeout(250);
  return page.evaluate(() => {
    const s = window.dustValley.scene.scenes[0];
    const l = s.locals[0];
    return { fmOpen: !!l.fmOpen, fmHint: l.fmHint || '', raceLaps: s.raceLaps };
  });
}

// One E press on a tab: the interact hold's rising edge is the request, the
// release resets the latch (§60's handleInteractions branch).
async function pressE(page) {
  await page.evaluate(() => {
    window.DustKeys.setVirtual(0, 'interact', true);
  });
  await page.waitForTimeout(150);
  await page.evaluate(() => {
    window.DustKeys.setVirtual(0, 'interact', false);
  });
}

// The seat's §60 state in one read: roster size, own enrollment, convoy arm,
// the mode-line text the HUD actually shows, and the live phase.
async function seatState(page) {
  return page.evaluate(() => {
    const s = window.dustValley.scene.scenes[0];
    const l = s.locals[0];
    const id = l.net && l.net.playerId;
    const slot = (s.raceSlots || []).find((r) => r.id === id) || null;
    return {
      id,
      slots: (s.raceSlots || []).length,
      enrolled: !!(slot && id),
      staging: !!l.staging,
      hasTarget: !!l.stageTarget,
      stageText: s.huds[0].stageText.visible ? s.huds[0].stageText.text : '',
      kind: s.modeInfo ? s.modeInfo.kind : null,
      phase: s.modeInfo ? s.modeInfo.phase : null,
    };
  });
}

// Teleport the host across every gate line until its lap advances (the
// laps probe's loop): each crossing is two hops spaced past GATE_MIN_GAP so
// the server sees a clean behind->ahead segment per line.
async function teleportGate(page, side, gi) {
  const spot = await page.evaluate(({ side, gi }) => {
    const ln = GATE_LINES[gi % GATE_LINES.length];
    const D = 110;
    const sgn = side === 'ahead' ? 1 : -1;
    const mx = (ln.x1 + ln.x2) / 2;
    const my = (ln.y1 + ln.y2) / 2;
    return {
      x: Math.max(60, Math.min(WORLD.width - 60, mx + ln.nx * D * sgn)),
      y: Math.max(60, Math.min(WORLD.height - 60, my + ln.ny * D * sgn)),
      heading: Math.atan2(ln.ny, ln.nx),
    };
  }, { side, gi });
  await adminTeleport(page, spot.x, spot.y, spot.heading);
}

async function rowState(page) {
  return page.evaluate(() => {
    const s = window.dustValley.scene.scenes[0];
    const l = s.locals[0];
    const row = s.remotes.row(l.net.playerId);
    return {
      gate: row ? row.gate | 0 : -1,
      lap: row ? row.lap | 0 : 0,
    };
  });
}

async function driveLap(page, before) {
  for (let i = 0; i < 12; i++) {
    const st = await rowState(page);
    if (st.lap > before) return st;
    const gi = st.gate;
    if (gi < 0) throw new Error('no race row for the host');
    await teleportGate(page, 'behind', gi);
    await page.waitForTimeout(260);   // let the behind position relay land
    await teleportGate(page, 'ahead', gi);
    await page.waitForFunction(
      ({ b, g }) => {
        const s = window.dustValley.scene.scenes[0];
        const row = s.remotes.row(s.locals[0].net.playerId);
        return !!(row && (row.lap > b || (row.gate | 0) !== g));
      },
      { b: before, g: gi }, { timeout: 6000 },
    ).catch(() => {});
    await page.waitForTimeout(1350);  // GATE_MIN_GAP before the next line
  }
  throw new Error('lap did not complete within 12 gate attempts');
}

async function waitModePhase(page, phase, timeout) {
  await page.waitForFunction(
    (p) => {
      const s = window.dustValley.scene.scenes[0];
      return !!(s.modeInfo && s.modeInfo.kind === 'race' && s.modeInfo.phase === p);
    },
    phase, { timeout: timeout || 40000 },
  );
}

test('race entry: E opts in, the grid stays empty until then, results count enrollees only', async ({ page, context }) => {
  const errors = [];
  const wire = (tag, p) => {
    p.on('pageerror', (e) => errors.push(`${tag} pageerror: ${e.message}`));
    p.on('console', (m) => {
      if (m.type() === 'error' && !m.text().includes('favicon')) {
        errors.push(`${tag} console: ${m.text()}`);
      }
    });
  };
  wire('seat-a', page);

  // ---- two seats join: A drives the race, B is the enlistee ----
  await joinGame(page, 'EnterA');
  await tapAcks(page);
  const bPage = await context.newPage();
  wire('seat-b', bPage);
  await joinGame(bPage, 'EnterB');
  await tapAcks(bPage);
  await adminLogin(bPage);   // B needs the channel for the pump detour

  // ---- A starts the race: LAPS 3 -> 5 -> 1, then RACE (§57 solo-legal) ----
  await adminLogin(page);
  await parkAtFountain(page);
  let st = await fireItem(page, 5, { laps: 5 });
  expect(st.fmOpen, 'the menu stays open across LAPS presses').toBe(true);
  st = await fireItem(page, 5, { laps: 1 });
  expect(st.fmOpen).toBe(true);
  expect(await page.evaluate(
    () => window.dustValley.scene.scenes[0].raceLaps,
  ), 'one lap keeps the finish short').toBe(1);
  st = await fireItem(page, 0, { closed: true });   // RACE
  expect(st.fmHint, 'RACE fires').toBe('');
  await waitModePhase(page, 'stage');

  // ---- no conscription: the marshal starts with an EMPTY grid ----
  const aSt = await seatState(page);
  const bSt = await seatState(bPage);
  expect(aSt.slots, 'the marshal does not conscript himself').toBe(0);
  expect(bSt.slots, 'nobody is on the grid until they press E').toBe(0);
  expect(aSt.enrolled).toBe(false);
  expect(bSt.enrolled).toBe(false);
  expect(aSt.hasTarget, 'the unenrolled marshal is not walked to the grid').toBe(false);
  expect(bSt.hasTarget).toBe(false);
  expect(aSt.staging).toBe(false);
  expect(bSt.staging).toBe(false);
  expect(aSt.stageText, 'the unenrolled seat reads the join banner').toContain('PRESS E TO JOIN');
  expect(bSt.stageText).toContain('PRESS E TO JOIN');

  // ---- E at the pump is a service, not an enrollment ----
  const bSpawn = await bPage.evaluate(() => {
    const c = window.dustValley.scene.scenes[0].locals[0].player.container;
    return { x: c.x, y: c.y };
  });
  const pump = await bPage.evaluate(() => ({ x: INTERACT.gas.x, y: INTERACT.gas.y }));
  // the join window's service-priority check reads the CLIENT position —
  // settle on the server's post-warp position first, then hold E in range
  await adminTeleportSettled(bPage, pump.x + 10, pump.y, Math.PI / 2);
  await bPage.evaluate(() => {
    window.DustKeys.setVirtual(0, 'interact', true);
  });
  await bPage.waitForTimeout(400);
  const pumpState = await bPage.evaluate(() => {
    const s = window.dustValley.scene.scenes[0];
    const l = s.locals[0];
    return {
      prompt: s.huds[0].prompt,
      acks: window.__raceAcks.length,
      ackPayloads: JSON.stringify(window.__raceAcks),
      pos: { x: l.player.container.x, y: l.player.container.y },
      latch: !!l.raceEnterLatch,
      phase: s.modeInfo ? s.modeInfo.phase : null,
      enrolled: s.isRaceEnrolled(l),
      gas: INTERACT.gas || null,
    };
  });
  await bPage.evaluate(() => {
    window.DustKeys.setVirtual(0, 'interact', false);
  });
  expect(JSON.stringify(pumpState), 'E at the pump never reaches the race handler').toContain('"acks":0');
  expect(pumpState.prompt, 'the pump keeps E').toMatch(/REFUEL|TANK IS FULL/);
  // back out of the service radius so the join branch is reachable — and
  // wait for the interpolated car to actually clear every service radius
  // (the priority check reads the client position, not the server's)
  await adminTeleport(bPage, bSpawn.x, bSpawn.y, Math.PI / 2);
  await bPage.waitForFunction(
    () => {
      const s = window.dustValley.scene.scenes[0];
      const c = s.locals[0].player.container;
      return ['gas', 'mechanic', 'burger'].every((k) => {
        const sv = INTERACT[k];
        return !sv || Math.hypot(c.x - sv.x, c.y - sv.y) >= sv.r;
      });
    },
    null, { timeout: 5000 },
  );

  // ---- B presses E: ack ok + slot, the re-broadcast arms the convoy ----
  await pressE(bPage);
  await bPage.waitForFunction(
    () => window.__raceAcks.some((a) => a.ok === true && typeof a.slot === 'number'),
    null, { timeout: 8000 },
  );
  const bIn = await seatState(bPage);
  expect(bIn.enrolled, 'the ack put B on the grid').toBe(true);
  expect(bIn.staging, 'the stage re-broadcast arms the convoy').toBe(true);
  expect(bIn.hasTarget).toBe(true);
  expect(bIn.stageText, 'the enrolled seat reads its slot line').toContain('SLOT');
  // A is still out — the roster is B alone
  const aMid = await seatState(page);
  expect(aMid.slots).toBe(1);
  expect(aMid.enrolled).toBe(false);
  expect(aMid.stageText, 'A still reads the join banner').toContain('PRESS E TO JOIN');

  // ---- a repeat press is refused: already on the grid ----
  await bPage.evaluate(() => window.DustNet.sendRaw({ t: 'race_enter' }));
  await bPage.waitForFunction(
    () => window.__raceAcks.some((a) => a.ok === false && a.reason === 'ALREADY RACING'),
    null, { timeout: 8000 },
  );

  // ---- A presses E too: the roster is two ----
  await pressE(page);
  await page.waitForFunction(
    () => window.dustValley.scene.scenes[0].raceSlots.length === 2,
    null, { timeout: 8000 },
  );
  const aIn = await seatState(page);
  expect(aIn.enrolled).toBe(true);
  expect(aIn.staging).toBe(true);
  expect(aIn.stageText).toContain('SLOT');

  // ---- GO, then a mid-race joiner roams ----
  await waitModePhase(page, 'racing');
  const cPage = await context.newPage();
  wire('roamer', cPage);
  await joinGame(cPage, 'RoamerC');
  await tapAcks(cPage);
  const cState = await seatState(cPage);
  expect(cState.phase, 'the joiner picks up the live race').toBe('racing');
  expect(cState.slots, 'the roster is the two enrollees').toBe(2);
  expect(cState.enrolled, 'the joiner is NOT auto-enrolled').toBe(false);
  expect(cState.staging).toBe(false);
  expect(cState.hasTarget).toBe(false);
  const cHud = await cPage.evaluate(() => ({
    raceVisible: window.dustValley.scene.scenes[0].huds[0].raceText.visible,
  }));
  expect(cHud.raceVisible, 'the roamer gets no standings line').toBe(false);
  // joining is closed once the race has started
  await cPage.evaluate(() => window.DustNet.sendRaw({ t: 'race_enter' }));
  await cPage.waitForFunction(
    () => window.__raceAcks.some((a) => a.ok === false && a.reason === 'RACE ALREADY STARTED'),
    null, { timeout: 8000 },
  );

  // ---- the race finishes on the enrollees: first finisher of two ----
  await page.waitForTimeout(1400);   // GATE_MIN_GAP grace before teleports
  await driveLap(page, 1);
  await page.waitForFunction(
    () => {
      const s = window.dustValley.scene.scenes[0];
      return !!(s.modeInfo && s.modeInfo.phase === 'results');
    },
    null, { timeout: 20000 },
  );
  const results = await page.evaluate(
    () => window.dustValley.scene.scenes[0].raceResults,
  );
  expect(results.length, 'the results count the enrollees only').toBe(2);
  const ids = results.map((r) => r.id);
  expect(ids).toContain(aIn.id);
  expect(ids).toContain(bIn.id);
  const cId = await cPage.evaluate(
    () => window.dustValley.scene.scenes[0].locals[0].net.playerId,
  );
  expect(ids, 'the roamer is absent from the results').not.toContain(cId);
  await page.waitForFunction(
    () => window.dustValley.scene.scenes[0].modeInfo === null,
    null, { timeout: 25000 },
  );

  // ---- a restarted race nobody enters aborts at the deadline ----
  await page.evaluate(() => {
    window.__modeEnds.length = 0;
    window.__countdowns.length = 0;
  });
  await parkAtFountain(page);
  st = await fireItem(page, 0, { closed: true });   // RACE again
  expect(st.fmHint).toBe('');
  await waitModePhase(page, 'stage');
  // nobody presses E: the stage deadline (STAGE_TIMEOUT 20 s) aborts
  await page.waitForFunction(
    () => window.__modeEnds.some((m) => m.reason === 'NO DRIVERS JOINED'),
    null, { timeout: 30000 },
  );
  expect(await page.evaluate(() => window.__countdowns.length),
    'an empty grid never reaches a countdown').toBe(0);
  const aEnd = await seatState(page);
  expect(aEnd.kind, 'the abort ends the mode').toBe(null);
  const bEnd = await seatState(bPage);
  expect(bEnd.kind, 'every seat sees the abort').toBe(null);
  expect(await page.evaluate(
    () => (window.dustValley.scene.scenes[0].raceSlots || []).length,
  ), 'the grid is empty again').toBe(0);

  expect(errors, 'no page errors').toEqual([]);
});
