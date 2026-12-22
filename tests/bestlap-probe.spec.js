// tests/bestlap-probe.spec.js — §19 best-lap probe, three live tabs (plus a
// mid-race joiner) against a dedicated server.py with a PRIVATE courses dir
// (COURSES_DIR env), so records.json starts empty and the probe can assert
// the file the server writes.
//
// §60: the race stages an EMPTY grid — every seat that should race presses E
// during the stage window to enroll. §60 also removed mid-race auto-
// enrollment, so the mid-race joiner below is a NON-racer: the §37 quorum
// (min(3, racers-1) finishers) would drop to a two-car duel that ends on the
// host's solo finish. A third tab (the stray) enrolls at the stage window and
// never laps, holding the room at 3 racers / 2 needed exactly like the
// pre-§60 mid-race joiner did.
//
// The host is teleported across every gate line — the same two-hop teleport
// the checkpoint probe uses — for three full laps, spaced past GATE_MIN_GAP
// so the server credits each crossing cleanly.
//
// §50 note: the sim is server-authoritative — every placement goes through
// the admin teleport channel (both tabs admin-login on their own seat), not
// client-side container/velocity writes, which online are inert (the next
// snapshot overwrites them). The teleport keeps px/py at the pre-hop spot
// (server.py tp_pending), so the behind->ahead gate hops still read as one
// crossing segment to _tick_race.
//
// Covers the §19 verification list:
//   - welcome carries bestlaps (empty before any race)
//   - the first gate-0 crossing broadcasts a bestlap record to EVERY tab
//     (scene.bestLaps), and records.json lands in the private courses dir
//   - the HUD lap line shows the live lap + the server's BEST
//   - a mid-race joiner's welcome carries the record (no client cache)
//   - raceEnd results carry the per-lap times + the PB! flag
//   - the race ends cleanly (modeEnd) and nothing errors on any tab
// Plus the §37 additions:
//   - the top-left standings roster paints one line per racer, leader first
//   - the race closes only once min(3, racers-1) finishers are in — here the
//     host's solo finish leaves it open until the rival laps too
const { test, expect } = require('@playwright/test');
const { startDedicatedServer, stopDedicatedServer } = require('./dedicated-server');
const { execSync } = require('child_process');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');

test.setTimeout(240_000);

const DEDICATED_PORT = 8246;
const ADMIN_PASSWORD = 'bestlap-probe';
const COURSES_TMP = path.join(os.tmpdir(), 'dv-bestlap-courses');
const REC_FILE = path.join(COURSES_TMP, 'records.json');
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
  // An orphan on the port (a previous run whose worker died before afterAll,
  // or a leftover from an interrupted session) would be REUSED by
  // startDedicatedServer with its birth env — and its in-memory BESTLAPS,
  // loaded from whatever records.json existed when it spawned. This probe
  // asserts the pre-race record state, so reuse is never safe here: kill
  // whatever owns the port, wait for it to go, then wipe + spawn fresh.
  try {
    execSync(
      `powershell -NoProfile -Command "Get-NetTCPConnection -State Listen -LocalPort ${DEDICATED_PORT} -ErrorAction Stop | ForEach-Object { Stop-Process -Id $_.OwningProcess -Force -ErrorAction SilentlyContinue }"`,
      { stdio: 'ignore' },
    );
  } catch { /* nothing listening — the common case */ }
  for (let i = 0; i < 40 && (await portOpen(DEDICATED_PORT)); i++) {
    await new Promise((r) => setTimeout(r, 250));
  }
  // a private courses dir starts empty (the server seeds it with the
  // built-in course); records.json must not exist before the first record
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

// The admin channel on a joined tab (same wire path as the start-grace /
// checkpoint probes): log in once, then teleport this seat's own car.
// Server-authoritative since §50 — the sim warps + zeroes momentum and the
// target client snaps from the next snapshot.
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

// Teleport this tab's own seat to (x, y). heading is optional — the server
// clamps the landing spot to the course walls and zeroes momentum when no
// speed is given (matching the old client-side placeCar geometry).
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

// The host's server row + the scene's record state
async function rowState(page) {
  return page.evaluate(() => {
    const s = window.dustValley.scene.scenes[0];
    const l = s.locals[0];
    const row = s.remotes.row(l.net.playerId);
    return {
      gate: row ? row.gate | 0 : -1,
      lap: row ? row.lap | 0 : 0,
      car: (l.net && l.net.car) || null,
    };
  });
}

// Park the host at one side of the CURRENT gate's snapped line, computed in
// page space from GATE_LINES (same entries the server mirrors): behind =
// midpoint - normal*110, ahead = midpoint + normal*110. The forward normal
// points along the race direction, so 'ahead' is the side that credits a
// behind->front crossing (server.py _crossed_gate). The hop itself is an
// admin teleport (§50 note in the header) — facing along the line normal,
// zero momentum.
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

// Teleport the host across every gate line until its lap advances. Each
// crossing is two hops (park behind the line, let the relay land, jump
// across) and the hops are spaced past GATE_MIN_GAP (server.py) so the
// server sees a clean behind->ahead segment per line. A crossing that fails
// to credit (AI shove, relay hiccup) simply retries on the next pass — the
// loop reads the server's actual gate each time, so an unexpected advance
// self-corrects.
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

test('best laps: server times the laps, records persist, results carry them', async ({ page, context }) => {
  const rival = await context.newPage();
  const errors = [];
  const tabs = [];
  const wire = (tag, p) => {
    p.on('pageerror', (e) => errors.push(`${tag} pageerror: ${e.message}`));
    p.on('console', (m) => {
      if (m.type() === 'error' && !m.text().includes('favicon')) errors.push(`${tag} console: ${m.text()}`);
    });
    tabs.push(p);
  };
  wire('host', page);
  wire('rival', rival);

  // ---- join both tabs (staggered: two handshakes at once flake) ----
  await joinGame(page, 'BlHost');
  await joinGame(rival, 'BlRival');
  for (const p of [page, rival]) {
    await p.waitForFunction(
      () => window.dustValley.scene.scenes[0].remotes.playerCount === 1,
      null, { timeout: 60000 },
    );
    // welcome carried the record set — empty before any race has run
    const n = await p.evaluate(
      () => Object.keys(window.dustValley.scene.scenes[0].bestLaps || {}).length,
    );
    expect(n, 'no records before any race').toBe(0);
  }

  // admin session on each tab (every placement below is a server warp, and
  // the rival laps the course itself at the end of the test)
  await adminLogin(page);
  await adminLogin(rival);

  // ---- the stray: a third enrolled seat (§60 quorum holder) ----
  // Joined after the playerCount waits above so those checks still see one
  // remote each; it enrolls at the stage window below and never laps.
  const stray = await context.newPage();
  wire('stray', stray);
  await joinGame(stray, 'BlStray');

  // ---- start RACE through the fountain menu (key 1 = race) ----
  await placeCar(page, 1600, 1200);
  await placeCar(rival, 1620, 1220);
  await page.waitForTimeout(300);
  await page.waitForFunction(
    () => window.dustValley.scene.scenes[0].locals[0].fmOpen,
    null, { timeout: 5000 },
  );
  await page.evaluate(() => {
    DustKeys.setVirtual(0, 'car1', true);
    DustKeys.setVirtual(0, 'car1', false);
  });
  // §60: the race stages an EMPTY grid — all three seats press E during the
  // stage window to enroll (the real-player path; pre-§60 conscription
  // enrolled them automatically). The enrollment answers re-broadcast the
  // slot list, which arms each seat's convoy; the cars drive to their grid
  // slots and the stage advances on arrival (or its 20 s deadline).
  await page.waitForFunction(
    () => {
      const s = window.dustValley.scene.scenes[0];
      return !!(s.modeInfo && s.modeInfo.phase === 'stage');
    },
    null, { timeout: 10000 },
  );
  await pressE(page);
  await pressE(rival);
  await pressE(stray);
  for (const p of [page, rival]) {
    await p.waitForFunction(
      () => {
        const s = window.dustValley.scene.scenes[0];
        return !!(s.modeInfo && s.modeInfo.kind === 'race' && s.modeInfo.phase === 'racing');
      },
      null, { timeout: 40000 },
    );
  }
  // GO just landed: wait out the server's GATE_MIN_GAP grace so the first
  // teleport isn't silently skipped
  await page.waitForTimeout(1400);

  // §37 top-left live standings: one line per racer, leader first
  await page.waitForFunction(
    () => {
      const s = window.dustValley.scene.scenes[0];
      const vis = s.huds[0].rosterTexts.filter((t) => t.visible);
      return vis.length >= 2 && /^1\./.test(vis[0].text);
    },
    null, { timeout: 10000 },
  );

  // ---- lap 1: the record broadcast + the records file ----
  await driveLap(page, 1);
  const hostCar = (await rowState(page)).car;
  expect(hostCar, 'host has a car key').toBeTruthy();
  const key = 'dust-valley:' + hostCar;

  // every tab hears the same server number
  for (const [tag, p] of [['host', page], ['rival', rival]]) {
    await p.waitForFunction(
      (k) => {
        const s = window.dustValley.scene.scenes[0];
        return !!(s.bestLaps && s.bestLaps[k] && s.bestLaps[k].ms > 0);
      },
      key, { timeout: 10000 },
    );
    const rec = await p.evaluate((k) => window.dustValley.scene.scenes[0].bestLaps[k], key);
    expect(rec.name, `${tag} hears the record setter`).toBe('BlHost');
  }

  // the HUD lap line picked it up: live lap + BEST for this seat's car
  await page.waitForFunction(
    () => {
      const s = window.dustValley.scene.scenes[0];
      const t = s.huds[0].lapText;
      return !!(t.visible && /BEST/.test(t.text));
    },
    null, { timeout: 5000 },
  );

  // records.json landed in the private courses dir
  const disk = JSON.parse(fs.readFileSync(REC_FILE, 'utf8'));
  expect(disk[key], 'record on disk').toBeTruthy();
  expect(disk[key].name).toBe('BlHost');
  expect(disk[key].ms).toBeGreaterThan(0);

  // ---- mid-race joiner: welcome carries the record (no client cache) ----
  const latecomer = await context.newPage();
  wire('late', latecomer);
  await joinGame(latecomer, 'BlLate');
  await latecomer.waitForFunction(
    (k) => {
      const s = window.dustValley.scene.scenes[0];
      return !!(s.bestLaps && s.bestLaps[k] && s.bestLaps[k].ms > 0);
    },
    key, { timeout: 30000 },
  );

  // ---- laps 2-3 -> host finishes, but §37 needs 2 of 3 racers to close
  // the race (min(3, racers-1)), so it stays open until the rival laps too
  await driveLap(page, 2);
  await driveLap(page, 3);

  // one finisher is not enough in a 3-car room: the host's row says FIN
  // while the phase is still 'racing'
  await page.waitForTimeout(1500);
  const stillRacing = await page.evaluate(() => {
    const s = window.dustValley.scene.scenes[0];
    const row = s.remotes.row(s.locals[0].net.playerId);
    return !!(s.modeInfo && s.modeInfo.phase === 'racing' && row && row.fin);
  });
  expect(stillRacing, 'host finished but the race continues (2 of 3 needed)')
    .toBe(true);

  // the rival runs its three laps — the second finisher closes the race
  await driveLap(rival, 1);
  await driveLap(rival, 2);
  await driveLap(rival, 3);

  // wait for the results payload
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
  const hostRow = results.find((r) => r.name === 'BlHost');
  expect(hostRow, 'host in results').toBeTruthy();
  expect(hostRow.laps.length, 'three timed laps').toBe(3);
  for (const ms of hostRow.laps) expect(ms).toBeGreaterThan(0);
  expect(hostRow.pb, 'PB! flag on the record setter').toBeTruthy();

  // the record on disk is the best lap of the race — the host's unless the
  // rival happens to drive the same car faster (then the rival's record wins)
  const rivalBest = await rival.evaluate((k) => {
    const s = window.dustValley.scene.scenes[0];
    const rec = s.bestLaps[k];
    return rec && rec.ms > 0 ? rec.ms : null;
  }, key);
  const disk2 = JSON.parse(fs.readFileSync(REC_FILE, 'utf8'));
  expect(disk2[key].ms, 'record equals the race best').toBe(
    rivalBest != null
      ? Math.min(...hostRow.laps, rivalBest)
      : Math.min(...hostRow.laps),
  );

  // the room closes the race on its own (results hold, then modeEnd)
  for (const p of [page, rival, stray, latecomer]) {
    await p.waitForFunction(
      () => window.dustValley.scene.scenes[0].modeInfo === null,
      null, { timeout: 20000 },
    );
  }

  expect(errors, 'no page errors').toEqual([]);
});
