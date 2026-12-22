// tests/solo-race-probe.spec.js — §57 solo race probe.
//
// §57 drops the 2+-driver rules from the regular race mode: a single joined
// driver stages, races their laps, and the race closes on THEIR finish
// (§37's needed = max(1, min(3, racers-1)) is already 1 for one racer). TAG
// keeps its 2+ rule, and a race with zero humans left ends instead of
// running on with no one to close it. This probe pins the contract end to
// end on a private world:
//   - the solo driver's RACE press at the plaza fires (the old NEED 2+
//     DRIVERS refusal is gone) and the race stages -> countdown -> GO
//   - TAG still refuses the solo driver with NEED 2+ DRIVERS
//   - three laps of gate hops (the bestlap probe's two-hop teleport) end
//     the race on the solo finish — no stranding, no second driver needed
//   - the admin dock starts a solo race the same way (its gate became
//     tag-only) and stops it again
//   - the race auto-ends when the last human leaves mid-race
//
// Records: the solo race laps the course, so every gate-0 crossing folds a
// lap into records.json — a PRIVATE courses dir (COURSES_DIR env) keeps the
// real one untouched, and the orphan-kill + wipe pattern from the bestlap
// probe guarantees a fresh spawn (an orphan would keep its birth env and a
// stale records file).
const { test, expect } = require('@playwright/test');
const { startDedicatedServer, stopDedicatedServer } = require('./dedicated-server');
const { execSync } = require('child_process');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');

test.setTimeout(240_000);

const DEDICATED_PORT = 8247;
const ADMIN_PASSWORD = 'solo-race-probe';
const COURSES_TMP = path.join(os.tmpdir(), 'dv-solo-race-courses');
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

test.beforeAll(async () => {
  // An orphan on the port would be REUSED by startDedicatedServer with its
  // birth env — and this probe asserts a clean room and a fresh courses dir,
  // so reuse is never safe here: kill whatever owns the port, wait for it to
  // go, then wipe + spawn fresh.
  try {
    execSync(
      `powershell -NoProfile -Command "Get-NetTCPConnection -State Listen -LocalPort ${DEDICATED_PORT} -ErrorAction Stop | ForEach-Object { Stop-Process -Id $_.OwningProcess -Force -ErrorAction SilentlyContinue }"`,
      { stdio: 'ignore' },
    );
  } catch { /* nothing listening — the common case */ }
  for (let i = 0; i < 40 && (await portOpen(DEDICATED_PORT)); i++) {
    await new Promise((r) => setTimeout(r, 250));
  }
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

// The admin channel on a joined tab (same wire path as the bestlap/fountain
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

async function adminMode(page, action, mode) {
  await page.evaluate(({ action, mode }) => {
    window.DustNet.sendRaw({ t: 'admin', cmd: 'mode', action, mode });
  }, { action, mode });
}

// Park the host at one side of the CURRENT gate's snapped line, computed in
// page space from GATE_LINES (same entries the server mirrors): behind =
// midpoint - normal*110, ahead = midpoint + normal*110. The forward normal
// points along the race direction, so 'ahead' is the side that credits a
// behind->front crossing (server.py _crossed_gate). The hop itself is an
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
// bestlap probe's loop): each crossing is two hops spaced past GATE_MIN_GAP
// so the server sees a clean behind->ahead segment per line. A crossing
// that fails to credit simply retries on the next pass — the loop reads the
// server's actual gate each time, so an unexpected advance self-corrects.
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

// Press fountain item idx (0-based) with its number key — §17 makes the
// press the activation itself. Online the press streams to the server and
// the answer rides the next snapshot row, so wait for the mirrored state to
// actually move. An idempotent refusal (two blocked items in a row carrying
// the same hint) produces no observable delta, so the wait is bounded and
// the settle read below decides: a blocked press leaves the refusal reason
// in fmHint, a fired item closes the menu (hint stays '').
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

function modeKind(page) {
  return page.evaluate(() => {
    const s = window.dustValley.scene.scenes[0];
    return s.modeInfo ? s.modeInfo.kind : null;
  });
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

test('solo race: one driver stages, laps and finishes alone', async ({ page, context }) => {
  const errors = [];
  const wire = (tag, p) => {
    p.on('pageerror', (e) => errors.push(`${tag} pageerror: ${e.message}`));
    p.on('console', (m) => {
      if (m.type() === 'error' && !m.text().includes('favicon')) errors.push(`${tag} console: ${m.text()}`);
    });
  };
  wire('host', page);

  // ---- join solo, log into the admin dock, park at the plaza ----
  await joinGame(page, 'SoloHost');
  await adminLogin(page);
  await placeCar(page, 1600, 1200);
  await page.waitForFunction(
    () => window.dustValley.scene.scenes[0].locals[0].fmOpen,
    null, { timeout: 8000 },
  );

  // ---- TAG still refuses the solo driver (§57 keeps its 2+ rule) ----
  let hint = await fireItem(page, 1);
  expect(hint, 'TAG refuses a solo driver').toBe('NEED 2+ DRIVERS');
  expect(await modeKind(page), 'a refused TAG never starts').toBeNull();
  expect(await page.evaluate(() => window.dustValley.scene.scenes[0].locals[0].fmOpen),
    'the menu stays open after a refusal').toBe(true);

  // ---- RACE fires solo (§57): no NEED 2+ DRIVERS refusal any more ----
  hint = await fireItem(page, 0);
  expect(hint, 'RACE fires for a solo driver').toBe('');
  // §60: the race stages an EMPTY grid — the solo driver presses E during the
  // stage window to enroll (the real-player path; pre-§60 conscription enrolled
  // them automatically). The enrollment answer re-broadcasts the slot list,
  // which arms the seat's convoy; the car drives to its grid slot and the
  // stage advances on arrival (or its 20 s deadline).
  await page.waitForFunction(
    () => {
      const s = window.dustValley.scene.scenes[0];
      return !!(s.modeInfo && s.modeInfo.kind === 'race' && s.modeInfo.phase === 'stage');
    },
    null, { timeout: 10000 },
  );
  await pressE(page);
  // stage -> countdown -> racing (the staging AI walks the car to its slot)
  await page.waitForFunction(
    () => {
      const s = window.dustValley.scene.scenes[0];
      return !!(s.modeInfo && s.modeInfo.kind === 'race' && s.modeInfo.phase === 'racing');
    },
    null, { timeout: 40000 },
  );
  // GO just landed: wait out the server's GATE_MIN_GAP grace so the first
  // teleport isn't silently skipped
  await page.waitForTimeout(1400);

  // ---- three laps -> the race closes on the SOLO finish (§37 needed = 1) ----
  await driveLap(page, 1);
  await driveLap(page, 2);
  await driveLap(page, 3);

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
  expect(results.length, 'solo results carry one racer').toBe(1);
  expect(results[0].pos, 'the solo driver is 1st').toBe(1);
  expect(results[0].laps.length, 'three timed laps').toBe(3);
  for (const ms of results[0].laps) expect(ms).toBeGreaterThan(0);
  // the room closes the race on its own (results hold, then modeEnd) — the
  // solo driver is never stranded waiting for a second driver
  await page.waitForFunction(
    () => window.dustValley.scene.scenes[0].modeInfo === null,
    null, { timeout: 20000 },
  );

  // ---- the admin dock starts a solo race too (its gate became tag-only) ----
  await adminMode(page, 'start', 'race');
  await page.waitForFunction(
    () => {
      const s = window.dustValley.scene.scenes[0];
      return !!(s.modeInfo && s.modeInfo.kind === 'race');
    },
    null, { timeout: 10000 },
  );
  const adminErrors = await page.evaluate(
    () => window.__acks.filter((a) => a.t === 'admin_error').map((a) => a.message),
  );
  expect(adminErrors, 'no admin refusals on the solo start').toEqual([]);
  await adminMode(page, 'stop');
  await page.waitForFunction(
    () => window.dustValley.scene.scenes[0].modeInfo === null,
    null, { timeout: 10000 },
  );

  // ---- the race ends when the last human leaves (§57 zero-humans rule) ----
  // start one through the dock, let it reach GO, then pull the driver out:
  // the tick's auto-end is tag-only + race-with-zero-humans now, so the mode
  // must be gone before a fresh tab can join and see it
  await adminMode(page, 'start', 'race');
  // §60: the dock start also stages an EMPTY grid — enroll before the probe
  // closes the tab, or the race aborts with NO DRIVERS JOINED instead of
  // reaching racing (which the wait below requires)
  await page.waitForFunction(
    () => {
      const s = window.dustValley.scene.scenes[0];
      return !!(s.modeInfo && s.modeInfo.phase === 'stage');
    },
    null, { timeout: 10000 },
  );
  await pressE(page);
  await page.waitForFunction(
    () => {
      const s = window.dustValley.scene.scenes[0];
      return !!(s.modeInfo && s.modeInfo.kind === 'race' && s.modeInfo.phase === 'racing');
    },
    null, { timeout: 40000 },
  );
  await page.close();
  const watcher = await context.newPage();
  wire('watcher', watcher);
  await joinGame(watcher, 'SoloWatch');
  expect(await modeKind(watcher),
    'the solo race ended when its driver left').toBeNull();

  expect(errors, 'no page errors').toEqual([]);
});