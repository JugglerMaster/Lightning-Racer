// tests/laps-probe.spec.js — §59 race-laps-at-the-fountain probe.
//
// §59 makes the race lap total a per-room setting cycled at the fountain:
// the sixth menu item rides the car6 key (a dead slot at the plaza before —
// both authorities drained it), each press cycles LAPS_CHOICES (1,3,5), the
// server owns the value (Room.race_laps, persisted to laps.json beside
// records.json), the item refuses mid-race with FINISH THE RACE FIRST and
// keeps the menu open so rapid presses cycle fast. This probe pins the
// contract end to end on a private world:
//   - the strip grows a sixth entry whose label reads the live total
//   - the cycle 3->5->1->3 works, the menu stays open across presses, and
//     the refusal path leaves the total alone
//   - a mid-race LAPS press is refused with FINISH THE RACE FIRST (the car
//     is teleported back to the plaza so the menu can open mid-race)
//   - a LAPS=1 race finishes on its single lap — the finish gate honors the
//     total (pinned at 3 it would never end) and the HUD reads /5 for a 5-lap
//     race
//   - laps.json round-trips across a server restart; a corrupt file falls
//     back to the default 3
//   - the touch panel carries the sixth item, queues car6 on tap, and its
//     label live-updates
//
// Records: a laps race laps the course, so every gate-0 crossing folds a lap
// into records.json and the cycle writes laps.json — a PRIVATE courses dir
// (COURSES_DIR env) keeps the real one untouched, and the orphan-kill + wipe
// pattern from the solo probe guarantees a fresh spawn (an orphan would keep
// its birth env and a stale records file).
const { test, expect } = require('@playwright/test');
const { startDedicatedServer, stopDedicatedServer } = require('./dedicated-server');
const { execSync } = require('child_process');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');

test.setTimeout(240_000);

const DEDICATED_PORT = 8248;
const ADMIN_PASSWORD = 'laps-probe';
const COURSES_TMP = path.join(os.tmpdir(), 'dv-laps-courses');
const LAPS_FILE = path.join(COURSES_TMP, 'laps.json');
let dedicated = null;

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
  // An orphan on the port would be REUSED by startDedicatedServer with its
  // birth env — and this probe asserts a clean room, a fresh courses dir and
  // restart persistence, so reuse is never safe here.
  await killPortOwner(DEDICATED_PORT);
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

// The admin channel on a joined tab: log in once, then teleport this seat's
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

async function raceLaps(page) {
  return page.evaluate(
    () => window.dustValley.scene.scenes[0].raceLaps,
  );
}

// Press fountain item idx (0-based) with its number key — §17 makes the
// press the activation itself. The answer rides the next snapshot row; an
// idempotent refusal produces no observable delta, so every wait is bounded
// and the settle read decides. `wait` describes the observable the press
// should move: { laps: N } for a cycled LAPS total (a fired LAPS item's
// confirmation — the menu stays open), { closed: true } for a fired closing
// item, { hint: '...' } for a refusal.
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

// Teleport the host across every gate line until its lap advances (the
// bestlap/solo probe's loop): each crossing is two hops spaced past
// GATE_MIN_GAP so the server sees a clean behind->ahead segment per line.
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

test('race laps: the fountain cycles the room total and the race honors it', async ({ page, context }) => {
  const errors = [];
  const wire = (tag, p) => {
    p.on('pageerror', (e) => errors.push(`${tag} pageerror: ${e.message}`));
    p.on('console', (m) => {
      // The two intentional server restarts below (persistence round-trip +
      // corrupt-file fallback) leave the page's reconnect dialing a dead port
      // for a moment — the browser logs a connection-refused console error
      // per attempt. That noise is the socket really having died; the
      // round-trip assertions are what catch a server that never comes back.
      const refused = m.text().includes('ERR_CONNECTION_REFUSED');
      if (m.type() === 'error' && !m.text().includes('favicon') && !refused) {
        errors.push(`${tag} console: ${m.text()}`);
      }
    });
  };
  wire('host', page);

  // ---- join solo, park at the plaza: the strip carries the sixth item ----
  await joinGame(page, 'LapsHost');
  await adminLogin(page);
  await parkAtFountain(page);
  expect(await raceLaps(page), 'the room starts on the default total').toBe(3);
  const strip = await readStrip(page);
  expect(strip, 'the strip is the fountain menu').not.toBeNull();
  expect(strip.length, 'six items').toBe(6);
  expect(strip[5].text, 'the sixth entry rides key 6 and reads the total').toBe('6 LAPS 3');
  expect(strip[5].ready, 'LAPS is solo-legal (§57 relaxation)').toBe(true);

  // ---- cycle 3 -> 5 -> 1 -> 3: the menu never closes (non-closing item) ----
  let st = await fireItem(page, 5, { laps: 5 });
  expect(st.fmOpen, 'the menu stays open across LAPS presses').toBe(true);
  expect(st.fmHint, 'a fired LAPS leaves no refusal behind').toBe('');
  expect((await readStrip(page))[5].text, 'the strip label reads the new total').toBe('6 LAPS 5');
  st = await fireItem(page, 5, { laps: 1 });
  expect(st.fmOpen).toBe(true);
  st = await fireItem(page, 5, { laps: 3 });
  expect(st.fmOpen).toBe(true);
  expect(await raceLaps(page), 'the cycle wraps back to the default').toBe(3);

  // ---- a mid-race LAPS press refuses with FINISH THE RACE FIRST ----
  // set 5, start the race, then teleport the car back to the plaza so the
  // menu can open mid-race (the menu is proximity-driven, mode-agnostic)
  st = await fireItem(page, 5, { laps: 5 });
  expect(await raceLaps(page), 'the total stands at 5').toBe(5);
  st = await fireItem(page, 0, { closed: true });   // RACE fires (§57 solo)
  expect(st.fmHint, 'RACE fires for the solo driver').toBe('');
  // §60: the race stages an EMPTY grid — the solo driver presses E during the
  // stage window to enroll (the real-player path; pre-§60 conscription enrolled
  // them automatically). The enrollment answer re-broadcasts the slot list,
  // which arms the seat's convoy; the car drives to its grid slot and the
  // stage advances on arrival (or its 20 s deadline).
  await page.waitForFunction(
    () => {
      const s = window.dustValley.scene.scenes[0];
      return !!(s.modeInfo && s.modeInfo.phase === 'stage');
    },
    null, { timeout: 10000 },
  );
  await pressE(page);
  await waitModePhase(page, 'racing');
  await page.waitForTimeout(1400);       // GATE_MIN_GAP grace before teleports
  await placeCar(page, 1600, 1200);      // back to the plaza, menu opens
  await page.waitForFunction(
    () => window.dustValley.scene.scenes[0].locals[0].fmOpen,
    null, { timeout: 8000 },
  );
  // the HUD reads the room's total, not a hard-coded 3
  const raceText = await page.evaluate(
    () => window.dustValley.scene.scenes[0].huds[0].raceText.text,
  );
  expect(raceText, 'the HUD lap line honors the room total').toContain('/5');
  st = await fireItem(page, 5, { hint: 'FINISH THE RACE FIRST' });
  expect(st.fmHint, 'LAPS refuses mid-race').toBe('FINISH THE RACE FIRST');
  expect(st.fmOpen, 'the menu stays open after the refusal').toBe(true);
  expect(await raceLaps(page), 'the refusal never touched the total').toBe(5);

  // ---- STOP ends the race; a press cycles again (5 -> 1) ----
  st = await fireItem(page, 2, { closed: true });   // STOP — always allowed (§14)
  expect(st.fmHint, 'STOP fires').toBe('');
  await page.waitForFunction(
    () => window.dustValley.scene.scenes[0].modeInfo === null,
    null, { timeout: 15000 },
  );
  await page.waitForFunction(
    () => window.dustValley.scene.scenes[0].locals[0].fmOpen,
    null, { timeout: 8000 },
  );
  st = await fireItem(page, 5, { laps: 1 });
  expect(st.fmOpen, 'the cycle works again after the race ended').toBe(true);

  // ---- a LAPS=1 race finishes on its single lap ----
  // (pinned at 3 it would never end — this is the finish-gate proof)
  st = await fireItem(page, 0, { closed: true });   // RACE
  expect(st.fmHint).toBe('');
  // §60: the solo driver enrolls at the stage window (see the first race above)
  await page.waitForFunction(
    () => {
      const s = window.dustValley.scene.scenes[0];
      return !!(s.modeInfo && s.modeInfo.phase === 'stage');
    },
    null, { timeout: 10000 },
  );
  await pressE(page);
  await waitModePhase(page, 'racing');
  await page.waitForTimeout(1400);
  await driveLap(page, 1);
  await page.waitForFunction(
    () => {
      const s = window.dustValley.scene.scenes[0];
      return !!(s.modeInfo && s.modeInfo.phase === 'results');
    },
    null, { timeout: 15000 },
  );
  const results = await page.evaluate(
    () => window.dustValley.scene.scenes[0].raceResults,
  );
  expect(results.length, 'one racer').toBe(1);
  expect(results[0].laps.length, 'a LAPS=1 race carries exactly one timed lap').toBe(1);
  await page.waitForFunction(
    () => window.dustValley.scene.scenes[0].modeInfo === null,
    null, { timeout: 20000 },
  );

  // ---- laps.json persists the chosen total across a server restart ----
  await parkAtFountain(page);
  st = await fireItem(page, 5, { laps: 3 });   // 1 -> 3: a value to persist
  expect(st.fmOpen).toBe(true);
  expect(fs.existsSync(LAPS_FILE), 'the cycle wrote laps.json beside records.json').toBe(true);
  const saved = JSON.parse(fs.readFileSync(LAPS_FILE, 'utf-8'));
  expect(saved['dust-valley'], 'laps.json carries the room total').toBe(3);
  stopDedicatedServer(dedicated);
  await killPortOwner(DEDICATED_PORT);
  dedicated = await startDedicatedServer(DEDICATED_PORT, {
    COURSES_DIR: COURSES_TMP,
    ADMIN_PASSWORD,
  });
  await joinGame(page, 'LapsHost2');
  await adminLogin(page);
  await parkAtFountain(page);
  expect(await raceLaps(page), 'the restarted room reads the persisted total').toBe(3);

  // ---- a corrupt laps.json falls back to the default ----
  fs.writeFileSync(LAPS_FILE, 'not json at all', 'utf-8');
  stopDedicatedServer(dedicated);
  await killPortOwner(DEDICATED_PORT);
  dedicated = await startDedicatedServer(DEDICATED_PORT, {
    COURSES_DIR: COURSES_TMP,
    ADMIN_PASSWORD,
  });
  await joinGame(page, 'LapsHost3');
  await adminLogin(page);
  await parkAtFountain(page);
  expect(await raceLaps(page), 'a corrupt file means the default, never a dead server').toBe(3);

  // ---- the touch panel carries the sixth item and live-updates its label ----
  await page.evaluate(() => {
    document.documentElement.classList.add('touch-mode');
    // the panel renders on the menu-open transition only — force one so the
    // class change picks it up (bindFountainPanel's listeners are idempotent)
    window.renderFountainMenu(window.dustValley.scene.scenes[0]);
  });
  await page.waitForFunction(
    () => {
      const el = document.getElementById('fountainMenu');
      return !!(el && !el.classList.contains('hidden')
        && el.querySelectorAll('.fm-item').length === 6);
    },
    null, { timeout: 8000 },
  );
  const labelBefore = await page.evaluate(
    () => document.querySelector('.fm-item[data-idx="5"] .fm-label').textContent,
  );
  expect(labelBefore, 'the panel opens on the live total').toBe('LAPS 3');
  // tap the sixth item: it queues car6 through the same press path
  await page.evaluate(() => {
    const el = document.querySelector('.fm-item[data-idx="5"]');
    el.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true }));
  });
  await page.waitForFunction(
    () => window.dustValley.scene.scenes[0].raceLaps === 5,
    null, { timeout: 8000 },
  );
  const labelAfter = await page.evaluate(
    () => document.querySelector('.fm-item[data-idx="5"] .fm-label').textContent,
  );
  expect(labelAfter, 'the panel label live-updates with the total').toBe('LAPS 5');
  await page.evaluate(() => document.documentElement.classList.remove('touch-mode'));

  expect(errors, 'no page errors').toEqual([]);
});