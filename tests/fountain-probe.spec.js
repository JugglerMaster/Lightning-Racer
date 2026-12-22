// tests/fountain-probe.spec.js — §17 fountain selection rework probe.
//
// §17 collapsed the fountain's select-then-confirm flow into direct activation:
// the number key IS the selection and the activation (no cursor, no E), the
// keyboard footing is the HUD service strip (one entry per item with its own
// key, blocked ones dimmed), and touch players get the tappable DOM panel.
// This probe pins the new contract end to end on a private world:
//   - the strip shape: six entries, each carrying its number key ('1 RACE'
//     .. '5 DANCE', '6 LAPS <total>'), separators between, blocked entries
//     flagged ready:false
//   - solo gating: TAG needs 2+ drivers (§57 made RACE/RESTART solo-legal,
//     §59 LAPS too), STOP/RESTART need a running mode, DANCE is solo-legal
//     (§14) — and a blocked press leaves the refusal reason in fmHint (+ a
//     visible HUD popup) instead of firing
//   - the speed gate: rolling into the plaza at speed refuses every item
//   - DANCE fires solo and DANCE-again/STOP ends it (the §14 rules, re-homed)
//   - per-seat strips: a second tab gets its own strip with the same gating,
//     and with two drivers online RACE lights up for both
//   - RESTART re-stages a running race (server phase flips racing -> stage)
//
// Dedicated server instance: mode state is per-world, and this probe starts
// and stops races itself — on the shared suite server a sibling probe could
// own the mode slot and every refusal assertion below would invert.
// Own port, never shared: the helper reuses a healthy server already on the
// port — an orphan keeps the env it was born with — and this probe's marshal
// logins need ADMIN_PASSWORD: since §50's hard flip the sim owns the cars'
// positions, so placement goes through the admin teleport channel and a
// client-side container move is invisible to the server.
const { test, expect } = require('@playwright/test');
const { startDedicatedServer, stopDedicatedServer } = require('./dedicated-server');

test.setTimeout(150_000);

const DEDICATED_PORT = 8245;
const ADMIN_PASSWORD = 'fountain-probe';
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
  await page.waitForFunction(
    () => {
      const s = window.dustValley.scene.scenes[0];
      return !!(s && s.state && s.state.mode === 'playing');
    },
    null, { timeout: 20000 },
  );
}

// The admin channel on a joined tab: log in once, then teleport this seat's
// own car (the dock's own wire path via sendRaw). Server-authoritative: the
// sim warps + zeroes momentum and the target client snaps — a client-side
// container write is invisible to the server since §50's hard flip.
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

async function adminTeleport(page, x, y) {
  const id = await page.evaluate(
    () => window.dustValley.scene.scenes[0].locals[0].net.playerId,
  );
  await page.evaluate(({ id, x, y }) => {
    window.DustNet.sendRaw({ t: 'admin', cmd: 'teleport', target: id, x, y });
  }, { id, x, y });
}

// teleport to the plaza centre and wait until the server has opened the menu
// there (proximity is server-side now — the mirror carries fmOpen back)
async function parkAtFountain(page) {
  await adminTeleport(page, 1600, 1200);
  await page.waitForFunction(
    () => window.dustValley.scene.scenes[0].locals[0].fmOpen,
    null, { timeout: 8000 },
  );
  // the strip renders a frame or two after fmOpen flips (online the client's
  // per-frame renderFountainStrip pass writes stripState) — under 4-worker
  // load that gap is wide enough for a read to land in it, so settle on the
  // strip itself, not just the flag
  await page.waitForFunction(
    () => !!window.dustValley.scene.scenes[0].huds[0].stripState,
    null, { timeout: 5000 },
  );
}

// the seat's HUD service strip (§17): separator entries filtered out, so the
// result is one { text, ready } per menu item in key order
async function readStrip(page) {
  return page.evaluate(() => {
    const s = window.dustValley.scene.scenes[0];
    const st = s.huds[0].stripState;
    if (!st) return null;
    return st.filter((e) => e.text !== ' · ').map((e) => ({ text: e.text, ready: e.ready }));
  });
}

// press fountain item idx (0-based) with its number key — §17 makes the press
// the activation itself. Online the press streams to the server (sendInput
// drains the seat's queue) and the answer rides the next snapshot row, so wait
// for the mirrored state to actually move. An idempotent refusal (two blocked
// items in a row carrying the same hint) produces no observable delta, so the
// wait is bounded and the settle read below decides: a blocked press leaves
// the refusal reason in fmHint, a fired item closes the menu (hint stays '').
async function fireItem(page, idx) {
  const before = await page.evaluate(() => {
    const l = window.dustValley.scene.scenes[0].locals[0];
    return { fmOpen: !!l.fmOpen, fmHint: l.fmHint || '' };
  });
  await page.evaluate((i) => {
    DustKeys.setVirtual(0, 'car' + (i + 1), true);
    DustKeys.setVirtual(0, 'car' + (i + 1), false);
  }, idx);
  await page.waitForFunction((b) => {
    const l = window.dustValley.scene.scenes[0].locals[0];
    return (l.fmHint || '') !== b.fmHint || !!l.fmOpen !== b.fmOpen;
  }, before, { timeout: 8000 }).catch(() => {});
  // one more snapshot beat so the read can't race a follow-up row
  await page.waitForTimeout(200);
  return page.evaluate(() => window.dustValley.scene.scenes[0].locals[0].fmHint);
}

async function modeKind(page) {
  return page.evaluate(() => {
    const s = window.dustValley.scene.scenes[0];
    return s.modeInfo ? s.modeInfo.kind : null;
  });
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

test('fountain strip: direct activation, solo gating, speed refusal, per-seat strips, RESTART', async ({ page, context }) => {
  const rival = await context.newPage();
  const errors = [];
  for (const [tag, p] of [['host', page], ['rival', rival]]) {
    p.on('pageerror', (e) => errors.push(`${tag} pageerror: ${e.message}`));
    p.on('console', (m) => {
      if (m.type() === 'error' && !m.text().includes('favicon')) errors.push(`${tag} console: ${m.text()}`);
    });
  }

  // ---- phase 1: the solo strip is the whole menu, blocked items dimmed ----
  await joinGame(page, 'FmHost');
  await adminLogin(page);
  await parkAtFountain(page);
  const strip = await readStrip(page);
  expect(strip, 'the strip is the fountain menu').not.toBeNull();
  expect(strip.length, 'six items').toBe(6);
  // §59: the LAPS label carries the room's current race total — read the
  // cache instead of pinning 3, so a laps.json left behind by real play (this
  // probe shares the default courses dir) can't break the shape check
  const lapsTotal = await page.evaluate(
    () => window.dustValley.scene.scenes[0].raceLaps || 3,
  );
  expect(strip.map((e) => e.text), 'each entry carries its own number key').toEqual([
    '1 RACE', '2 TAG', '3 STOP', '4 RESTART', '5 DANCE', '6 LAPS ' + lapsTotal,
  ]);
  // solo at the plaza: RACE (§57 — the race needs its own driver, not two),
  // DANCE (§14) and LAPS (§59 — setting the lap count solo) light up; TAG
  // needs a second driver, STOP/RESTART need a running mode
  expect(strip.map((e) => e.ready), 'RACE + DANCE + LAPS light up solo').toEqual([
    true, false, false, false, true, true,
  ]);

  // ---- phase 2: blocked presses refuse with the reason, nothing fires ----
  // TAG: the <2 refusal the old select-then-confirm flow also had — §57 kept
  // it for tag alone — it lands as fmHint + a visible popup on the press
  let hint = await fireItem(page, 1);
  expect(hint, 'TAG refuses a solo driver').toBe('NEED 2+ DRIVERS');
  let popup = await page.evaluate(() => window.dustValley.scene.scenes[0].huds[0].popupText.text);
  expect(popup, 'the refusal is visible on the HUD').toContain('NEED 2+ DRIVERS');
  expect(await modeKind(page), 'a refused TAG never starts').toBeNull();
  expect(await page.evaluate(() => window.dustValley.scene.scenes[0].locals[0].fmOpen),
    'the menu stays open after a refusal').toBe(true);

  hint = await fireItem(page, 2);
  expect(hint, 'STOP refuses with no mode running').toBe('NO MODE RUNNING');
  hint = await fireItem(page, 3);
  // RESTART passes the driver gate solo since §57 and refuses on the
  // mode-state check instead
  expect(hint, 'RESTART refuses with no mode running').toBe('NO MODE RUNNING');

  // ---- phase 3: DANCE fires solo, DANCE-again ends it ----
  hint = await fireItem(page, 4);
  expect(hint, 'a fired item leaves no refusal behind').toBe('');
  await page.waitForFunction(
    () => {
      const s = window.dustValley.scene.scenes[0];
      return !!(s.modeInfo && s.modeInfo.kind === 'dance');
    },
    null, { timeout: 10000 },
  );
  // the car is still on the plaza (dance has no staging): the menu reopens
  // after its cooldown and DANCE again maps to stop (§14)
  await page.waitForFunction(
    () => window.dustValley.scene.scenes[0].locals[0].fmOpen,
    null, { timeout: 8000 },
  );
  hint = await fireItem(page, 4);
  expect(hint).toBe('');
  await page.waitForFunction(
    () => window.dustValley.scene.scenes[0].modeInfo === null,
    null, { timeout: 10000 },
  );

  // ---- phase 4: rolling into the plaza at speed refuses every item ----
  await parkAtFountain(page);
  // hold the throttle: the sim accelerates the car away from the plaza centre
  // in whatever heading it faces, and the moment the mirrored speed clears the
  // 45 gate DANCE must refuse. Poll the mirror instead of seeding p.vx — the
  // sim owns the physics since §50 and a client-side velocity write never
  // reaches it. (The plaza is clear of buildings well past the 130 px gate
  // radius, so any heading is safe to accelerate along.)
  await page.evaluate(() => DustKeys.setVirtual(0, 'up', true));
  await page.waitForFunction(
    () => window.dustValley.scene.scenes[0].locals[0].player.speed > 60,
    null, { timeout: 10000 },
  );
  hint = await fireItem(page, 4);
  expect(hint, 'speed refuses DANCE').toBe('STOP AT THE PLAZA');
  expect(await modeKind(page), 'a refused DANCE never starts').toBeNull();
  await page.evaluate(() => DustKeys.setVirtual(0, 'up', false));

  // ---- phase 5: a second tab gets its own strip, RACE lights up for both ----
  await joinGame(rival, 'FmRival');
  await adminLogin(rival);
  for (const p of [page, rival]) {
    await p.waitForFunction(
      () => window.dustValley.scene.scenes[0].remotes.playerCount === 1,
      null, { timeout: 60000 },
    );
  }
  await parkAtFountain(page);
  // the rival parks off-centre (same 130 px radius) and its own menu opens
  // server-side — its strip renders from the mirror like the host's does
  await adminTeleport(rival, 1620, 1220);
  await rival.waitForFunction(
    () => window.dustValley.scene.scenes[0].locals[0].fmOpen,
    null, { timeout: 8000 },
  );
  const hostStrip = await readStrip(page);
  const rivalStripReal = await rival.evaluate(() => {
    const s = window.dustValley.scene.scenes[0];
    const st = s.huds[0].stripState;
    return st ? st.filter((e) => e.text !== ' · ').map((e) => ({ text: e.text, ready: e.ready })) : null;
  });
  expect(rivalStripReal, 'the rival seat runs its own strip').not.toBeNull();
  expect(hostStrip.map((e) => e.ready), 'two drivers online: RACE/TAG/DANCE/LAPS legal').toEqual([
    true, true, false, false, true, true,
  ]);
  expect(rivalStripReal.map((e) => e.ready), 'the rival sees the same gating').toEqual([
    true, true, false, false, true, true,
  ]);

  // ---- phase 6: RACE fires from seat 0; RESTART re-stages the race ----
  await fireItem(page, 0);
  // §60: the race stages an EMPTY grid — both seats press E during the stage
  // window to enroll (the real-player path; pre-§60 conscription enrolled them
  // automatically). The enrollment answers re-broadcast the slot list, which
  // arms each seat's convoy; the cars drive to their grid slots and the stage
  // advances on arrival (or its 20 s deadline).
  await page.waitForFunction(
    () => {
      const s = window.dustValley.scene.scenes[0];
      return !!(s.modeInfo && s.modeInfo.phase === 'stage');
    },
    null, { timeout: 10000 },
  );
  await pressE(page);
  await pressE(rival);
  await page.waitForFunction(
    () => {
      const s = window.dustValley.scene.scenes[0];
      return !!(s.modeInfo && s.modeInfo.kind === 'race' && s.modeInfo.phase === 'racing');
    },
    null, { timeout: 40000 },
  );
  await rival.waitForFunction(
    () => {
      const s = window.dustValley.scene.scenes[0];
      return !!(s.modeInfo && s.modeInfo.kind === 'race' && s.modeInfo.phase === 'racing');
    },
    null, { timeout: 40000 },
  );

  // drag both cars back to the plaza mid-race — the admin teleport is
  // server-authoritative (§50: the sim owns the position, a client-side
  // container move is invisible to it) — and let the menus reopen
  await adminTeleport(page, 1600, 1200);
  await adminTeleport(rival, 1620, 1220);
  await page.waitForFunction(
    () => window.dustValley.scene.scenes[0].locals[0].fmOpen,
    null, { timeout: 8000 },
  );
  hint = await fireItem(page, 3);
  expect(hint, 'RESTART fires with a race running').toBe('');
  // _restart_mode re-runs _start_race: the phase flips racing -> stage
  await page.waitForFunction(
    () => {
      const s = window.dustValley.scene.scenes[0];
      return !!(s.modeInfo && s.modeInfo.kind === 'race' && s.modeInfo.phase === 'stage');
    },
    null, { timeout: 10000 },
  );

  // ---- phase 7: STOP ends the race ----
  // the re-staged cars drive off toward their new grid slots (the staging AI
  // pursues at up to 260 px/s), so keep teleporting them back to the plaza
  // until the menu reopens past the 2 s fire-cooldown, then STOP ends the race
  const stopDeadline = Date.now() + 15000;
  let menuOpen = false;
  while (Date.now() < stopDeadline) {
    await adminTeleport(page, 1600, 1200);
    await adminTeleport(rival, 1620, 1220);
    await page.waitForTimeout(300);
    menuOpen = await page.evaluate(
      () => window.dustValley.scene.scenes[0].locals[0].fmOpen,
    );
    if (menuOpen) break;
  }
  expect(menuOpen, 'the menu reopens at the plaza').toBe(true);
  // the staging AI is still driving the car toward its new grid slot (up to
  // 260 px/s) and STOP's gate needs a stopped car at the plaza — re-park right
  // before the press so the key is consumed with the car at rest (the warp
  // zeroes momentum; the press lands within a frame or two, well under the
  // staging AI's 45 px/s crossover)
  await adminTeleport(page, 1600, 1200);
  hint = await fireItem(page, 2);
  expect(hint).toBe('');
  await page.waitForFunction(
    () => window.dustValley.scene.scenes[0].modeInfo === null,
    null, { timeout: 10000 },
  );

  expect(errors, 'no page errors on either tab').toEqual([]);
});
