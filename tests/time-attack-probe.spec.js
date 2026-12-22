// tests/time-attack-probe.spec.js — §56 time-attack probe.
//
// §56 makes race mode time itself: a run is one lap, started automatically by
// the gate-0 line crossing (the grid sits behind the finish line, so it lands
// seconds after GO), timed checkpoint-by-checkpoint against the course board's
// #1 splits, and folded into the top-4 board on the finish-line crossing.
// This probe pins the contract end to end on a private world:
//   - ta_info carries the board + best splits on join (a SEEDED board here,
//     so the delta reference is real from the first checkpoint)
//   - the line crossing starts the run: ta_run arrives, the race gate does
//     NOT move, the client's live clock starts
//   - every checkpoint sends ta_split with the exact delta vs the best run's
//     split at that index
//   - the finish-line crossing finalizes the run: ta_finish carries the total,
//     the delta vs the pre-insertion best, the moved board and the run's
//     splits; a ta_board broadcast follows when the board moves
//   - board insertion: a run faster than #4 lands in fastest-first order, the
//     4-cap trims, only #1 carries splits and a #1 replacement carries its
//     own (the old #1 loses them)
//   - a run slower than #4 is refused (the board file is untouched)
//   - the run clock dies with the race (raceEnd/modeEnd zero it)
//
// Records: runs fold into timeattacks.json beside records.json — a PRIVATE
// courses dir (COURSES_DIR env) keeps the real one untouched, and the board
// is SEEDED before the server starts so the insertion/rejection rules have a
// full board to work against from run one.
const { test, expect } = require('@playwright/test');
const { startDedicatedServer, stopDedicatedServer } = require('./dedicated-server');
const { execSync } = require('child_process');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');

test.setTimeout(240_000);

const DEDICATED_PORT = 8266;
const ADMIN_PASSWORD = 'time-attack-probe';
const COURSES_TMP = path.join(os.tmpdir(), 'dv-time-attack-courses');
const TA_FILE = path.join(COURSES_TMP, 'timeattacks.json');
let dedicated = null;

// The seeded board: 4 entries, fastest first. ACE carries the #1 splits (7 =
// dust-valley's gate count) the checkpoint deltas compare against.
const ACE_SPLITS = [1500, 3500, 5500, 7500, 9500, 11500, 13000];
const SEEDED_BOARD = [
  { ms: 14000, name: 'ACE', splits: ACE_SPLITS },
  { ms: 16000, name: 'BEE' },
  { ms: 22000, name: 'CEE' },
  { ms: 28000, name: 'DEE' },
];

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
  for (let i = 0; i < 40 && (await portOpen(DEDICATED_PORT)); i++) {
    await new Promise((r) => setTimeout(r, 250));
  }
}

test.beforeAll(async () => {
  // An orphan on the port would be REUSED by startDedicatedServer with its
  // birth env — and this probe seeds the board file BEFORE the server starts
  // (the server loads it at boot), so reuse is never safe here.
  await killPortOwner(DEDICATED_PORT);
  fs.rmSync(COURSES_TMP, { recursive: true, force: true });
  fs.mkdirSync(COURSES_TMP, { recursive: true });
  fs.writeFileSync(
    TA_FILE,
    JSON.stringify({ 'dust-valley': { board: SEEDED_BOARD } }) + '\n',
    'utf-8',
  );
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
  await page.waitForFunction(() => !!window.DustNet, null, { timeout: 20000 });
  // capture the §56 stream BEFORE the join so the join's ta_info is caught
  await page.evaluate(() => {
    window.__ta = [];
    for (const t of ['ta_run', 'ta_split', 'ta_finish', 'ta_info', 'ta_board']) {
      window.DustNet.on(t, (m) => window.__ta.push(Object.assign({ t }, m)));
    }
  });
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

// The admin channel on a joined tab (same wire path as the bestlap/laps
// probes): log in once, then teleport this seat's own car or drive the mode
// dock. Server-authoritative since §50 — the sim warps + zeroes momentum.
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

async function placeCar(page, x, y) {
  await adminTeleport(page, x, y, Math.PI / 2);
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

// Park the host at one side of the CURRENT gate's snapped line, computed in
// page space from GATE_LINES (same entries the server mirrors): behind =
// midpoint - normal*110, ahead = midpoint + normal*110. The hop itself is an
// admin teleport — the server keeps px/py at the pre-hop spot, so the
// behind->ahead pair reads as one crossing segment to _tick_race.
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

// Teleport the host across every gate line until its lap advances (the
// bestlap/laps probe's loop), with the pacing knobs this probe needs to make
// runs of different lengths: `gap` replaces the fixed GATE_MIN_GAP wait and
// `extra` pads every crossing on top. A crossing that fails to credit simply
// retries on the next pass — the loop reads the server's actual gate each
// time, so an unexpected advance self-corrects.
async function driveLapPaced(page, before, gap, extra) {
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
    await page.waitForTimeout(gap + extra);
  }
  throw new Error('lap did not complete within 12 gate attempts');
}

// Press fountain item idx (0-based) with its number key — §17 makes the
// press the activation itself. `wait` describes the observable the press
// should move: { laps: N } for a cycled LAPS total (the menu stays open),
// { closed: true } for a fired closing item.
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

async function waitRacing(page, timeout) {
  await page.waitForFunction(
    () => {
      const s = window.dustValley.scene.scenes[0];
      return !!(s.modeInfo && s.modeInfo.kind === 'race' && s.modeInfo.phase === 'racing');
    },
    null, { timeout: timeout || 40000 },
  );
}

// §60: one E press on a tab — the interact hold's rising edge is the race
// entry request, the release resets the latch (the §60 handleInteractions
// branch). Used to enroll the solo driver into the empty staged grid.
async function pressE(page) {
  await page.evaluate(() => {
    window.DustKeys.setVirtual(0, 'interact', true);
  });
  await page.waitForTimeout(150);
  await page.evaluate(() => {
    window.DustKeys.setVirtual(0, 'interact', false);
  });
}

async function waitModeEnd(page) {
  await page.waitForFunction(
    () => window.dustValley.scene.scenes[0].modeInfo === null,
    null, { timeout: 25000 },
  );
}

// The §56 wire messages captured since the join, split by kind.
function taMsgs(page, kind) {
  return page.evaluate((k) => (window.__ta || []).filter((m) => m.t === k), kind);
}

function boardFile() {
  const raw = JSON.parse(fs.readFileSync(TA_FILE, 'utf-8'));
  return raw['dust-valley'] && Array.isArray(raw['dust-valley'].board)
    ? raw['dust-valley'].board : [];
}

test('time attack: runs start on the line, deltas per checkpoint, board takes the fastest', async ({ page }) => {
  const errors = [];
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  page.on('console', (m) => {
    if (m.type() === 'error' && !m.text().includes('favicon')) errors.push('console: ' + m.text());
  });

  // ---- join solo: ta_info carries the seeded board + the #1 splits ----
  await joinGame(page, 'TaHost');
  await adminLogin(page);
  await parkAtFountain(page);

  const infos = await taMsgs(page, 'ta_info');
  expect(infos.length, 'the join answers with ta_info').toBe(1);
  expect(infos[0].board.map((r) => r.ms), 'ta_info carries the seeded board').toEqual([14000, 16000, 22000, 28000]);
  expect(infos[0].splits, 'ta_info carries the #1 run\'s splits').toEqual(ACE_SPLITS);
  // the client cached both (scene state, not just the wire)
  const cached = await page.evaluate(() => {
    const s = window.dustValley.scene.scenes[0];
    return { board: (s.taBoard || []).map((r) => r.ms), splits: s.taSplits };
  });
  expect(cached.board, 'scene.taBoard cached the join\'s board').toEqual([14000, 16000, 22000, 28000]);
  expect(cached.splits, 'scene.taSplits cached the delta reference').toEqual(ACE_SPLITS);

  // ---- LAPS 3 -> 5 -> 1: one lap = one run, the tightest loop ----
  let st = await fireItem(page, 5, { laps: 5 });
  expect(st.fmOpen, 'the menu stays open across LAPS presses').toBe(true);
  st = await fireItem(page, 5, { laps: 1 });
  expect(st.fmOpen).toBe(true);
  expect(st.raceLaps, 'the room runs a single lap').toBe(1);

  // ---- RACE -> GO: the run arms, the line crossing starts it ----
  st = await fireItem(page, 0, { closed: true });
  expect(st.fmHint, 'RACE fires for the solo driver').toBe('');
  // §60: the race stages an EMPTY grid — the solo driver presses E during the
  // stage window to enroll (the real-player path; pre-§60 conscription enrolled
  // them automatically). The enrollment answer re-broadcasts the slot list,
  // which arms the seat's convoy; the car drives to its grid slot and the stage
  // advances on arrival (or its 20 s deadline).
  await page.waitForFunction(
    () => {
      const s = window.dustValley.scene.scenes[0];
      return !!(s.modeInfo && s.modeInfo.phase === 'stage');
    },
    null, { timeout: 10000 },
  );
  await pressE(page);
  await waitRacing(page);
  // GO just landed: wait out the server's GATE_MIN_GAP grace so the first
  // teleport isn't silently skipped
  await page.waitForTimeout(1400);

  // the grid sits behind the finish line — one behind->ahead hop across gate
  // 0's line is the run-start crossing
  await teleportGate(page, 'behind', 0);
  await page.waitForTimeout(260);
  await teleportGate(page, 'ahead', 0);
  await page.waitForFunction(
    () => (window.__ta || []).some((m) => m.t === 'ta_run'),
    null, { timeout: 8000 },
  );
  expect((await taMsgs(page, 'ta_run')).length, 'exactly one ta_run per run start').toBe(1);
  // the run-start crossing is NOT a race-gate crossing: the gate stands
  const afterLine = await rowState(page);
  expect(afterLine.gate, 'the line crossing never touches the race gate').toBe(1);
  expect(afterLine.lap, 'and never bumps the lap').toBe(1);
  // the client's live clock started (display only — the server's number wins)
  await page.waitForFunction(
    () => {
      const s = window.dustValley.scene.scenes[0];
      return !!(s.taRun && s.taRun[0] && s.taRun[0].runAtMs > 0);
    },
    null, { timeout: 4000 },
  );
  // the widget's live line is up while the run is live
  await page.waitForFunction(
    () => {
      const s = window.dustValley.scene.scenes[0];
      const h = s.huds[0];
      return !!(h.taTimeText && h.taTimeText.visible);
    },
    null, { timeout: 4000 },
  );

  // ---- the lap: six checkpoints, then the line finalizes the run ----
  // fast run (~11.5 s of paced teleports): faster than every seeded entry
  await driveLapPaced(page, 1, 1250, 0);
  await page.waitForFunction(
    () => (window.__ta || []).some((m) => m.t === 'ta_finish'),
    null, { timeout: 15000 },
  );
  const splitsA = await taMsgs(page, 'ta_split');
  expect(splitsA.length, 'six checkpoints per lap').toBe(6);
  expect(splitsA.map((m) => m.i), 'checkpoint indices run in order').toEqual([0, 1, 2, 3, 4, 5]);
  for (let i = 1; i < splitsA.length; i++) {
    expect(splitsA[i].ms, 'cumulative ms climb').toBeGreaterThan(splitsA[i - 1].ms);
  }
  for (const m of splitsA) {
    expect(m.delta, 'delta vs the seeded #1 splits is exact').toBe(m.ms - ACE_SPLITS[m.i]);
  }
  const finishA = (await taMsgs(page, 'ta_finish'))[0];
  expect(finishA.ms, 'the total closes the run').toBeGreaterThan(0);
  expect(finishA.delta, 'faster than the seeded best: a negative delta').toBe(finishA.ms - 14000);
  expect(finishA.splits.length, 'the run carries its 7 splits').toBe(7);
  expect(finishA.splits[6], 'the last split IS the total').toBe(finishA.ms);
  expect(finishA.board.length, 'the board holds four').toBe(4);
  expect(finishA.board.map((r) => r.ms), 'fastest first').toEqual(
    [...finishA.board].sort((a, b) => a.ms - b.ms).map((r) => r.ms),
  );
  expect(finishA.board[0].name, 'the fast run took #1').toBe('TaHost');
  expect(finishA.board[0].splits.length, 'the new #1 carries its splits').toBe(7);
  expect(finishA.board[1].name, 'the old #1 was demoted').toBe('ACE');
  expect(finishA.board[1].splits, 'the demoted entry lost its splits').toBeUndefined();
  expect(finishA.board.some((r) => r.name === 'DEE'), 'the 4-cap trimmed #4').toBe(false);
  // the board moved: everyone hears about it
  expect((await taMsgs(page, 'ta_board')).length, 'a ta_board broadcast followed').toBeGreaterThan(0);
  // the client cached the moved board
  const cachedA = await page.evaluate(() => {
    const s = window.dustValley.scene.scenes[0];
    return { best: s.taBoard[0], splits: s.taSplits };
  });
  expect(cachedA.best.name, 'scene.taBoard follows the broadcast').toBe('TaHost');
  expect(cachedA.splits, 'scene.taSplits follows the new #1').toEqual(finishA.board[0].splits);

  // ---- the race closes on the solo finish; the run clock dies with it ----
  await page.waitForFunction(
    () => {
      const s = window.dustValley.scene.scenes[0];
      return !!(s.modeInfo && s.modeInfo.phase === 'results');
    },
    null, { timeout: 15000 },
  );
  await waitModeEnd(page);
  const runAfterA = await page.evaluate(
    () => window.dustValley.scene.scenes[0].taRun[0],
  );
  expect(runAfterA, 'raceEnd/modeEnd zero the live clock').toBeNull();
  // and the file took the run
  const fileA = boardFile();
  expect(fileA[0].name, 'timeattacks.json took the new #1').toBe('TaHost');
  expect(fileA[0].ms, 'the file carries the run total').toBe(finishA.ms);
  expect(fileA[0].splits.length, 'the file keeps the #1 splits').toBe(7);
  expect(fileA.map((r) => r.ms), 'the file is fastest-first').toEqual([finishA.ms, 14000, 16000, 22000]);

  // ---- race B: a slow run is refused — the board stands ----
  await parkAtFountain(page);
  // the room's race total persists across races (laps.json + the 'laps'
  // broadcast) — race A left it at a single lap, which is exactly what race B
  // needs: one slow run and nothing more (the LAPS cycle 1->3->5->1 is already
  // covered by race A's presses)
  st = await page.evaluate(() => {
    const s = window.dustValley.scene.scenes[0];
    return { raceLaps: s.raceLaps, fmOpen: !!s.locals[0].fmOpen };
  });
  expect(st.fmOpen, 'the fountain menu is open at the plaza').toBe(true);
  expect(st.raceLaps, 'the room still runs a single lap').toBe(1);
  st = await fireItem(page, 0, { closed: true });
  expect(st.fmHint).toBe('');
  // §60: the solo driver enrolls at the stage window (see race A above)
  await page.waitForFunction(
    () => {
      const s = window.dustValley.scene.scenes[0];
      return !!(s.modeInfo && s.modeInfo.phase === 'stage');
    },
    null, { timeout: 10000 },
  );
  await pressE(page);
  await waitRacing(page);
  await page.waitForTimeout(1400);
  await teleportGate(page, 'behind', 0);
  await page.waitForTimeout(260);
  await teleportGate(page, 'ahead', 0);
  await page.waitForFunction(
    () => (window.__ta || []).filter((m) => m.t === 'ta_run').length >= 2,
    null, { timeout: 8000 },
  );
  // slow run (~33 s of paced teleports): slower than the standing #4 (22000)
  await driveLapPaced(page, 1, 1250, 3000);
  await page.waitForFunction(
    () => (window.__ta || []).filter((m) => m.t === 'ta_finish').length >= 2,
    null, { timeout: 20000 },
  );
  const finishB = (await taMsgs(page, 'ta_finish'))[1];
  expect(finishB.ms, 'the slow run still reports itself').toBeGreaterThan(0);
  expect(finishB.delta, 'slower than the standing best: a positive delta').toBeGreaterThan(0);
  const splitsB = (await taMsgs(page, 'ta_split')).slice(6);
  expect(splitsB.length, 'six checkpoints again').toBe(6);
  for (const m of splitsB) {
    expect(m.delta, 'deltas now compare against race A\'s splits').toBe(m.ms - finishA.board[0].splits[m.i]);
  }
  await waitModeEnd(page);
  const fileB = boardFile();
  expect(fileB, 'a run slower than #4 never touches the board').toEqual(fileA);
  expect((await taMsgs(page, 'ta_board')).length, 'the refusal broadcast nothing').toBe(1);

  expect(errors, 'no page errors').toEqual([]);
});
