// tests/fountain-probe.spec.js — §17 fountain selection rework probe.
//
// §17 collapsed the fountain's select-then-confirm flow into direct activation:
// the number key IS the selection and the activation (no cursor, no E), the
// keyboard footing is the HUD service strip (one entry per item with its own
// key, blocked ones dimmed), and touch players get the tappable DOM panel.
// This probe pins the new contract end to end on a private world:
//   - the strip shape: five entries, each carrying its number key ('1 RACE'
//     .. '5 DANCE'), separators between, blocked entries flagged ready:false
//   - solo gating: RACE/TAG need 2+ drivers, STOP/RESTART need a running mode,
//     DANCE is the one solo-legal item — and a blocked press leaves the
//     refusal reason in fmHint (+ a visible HUD popup) instead of firing
//   - the speed gate: rolling into the plaza at speed refuses every item
//   - DANCE fires solo and DANCE-again/STOP ends it (the §14 rules, re-homed)
//   - per-seat strips: a second tab gets its own strip with the same gating,
//     and with two drivers online RACE lights up for both
//   - RESTART re-stages a running race (server phase flips racing -> stage)
//
// Dedicated server instance: mode state is per-world, and this probe starts
// and stops races itself — on the shared suite server a sibling probe could
// own the mode slot and every refusal assertion below would invert.
const { test, expect } = require('@playwright/test');
const { startDedicatedServer, stopDedicatedServer } = require('./dedicated-server');

test.setTimeout(150_000);

const DEDICATED_PORT = 8245;
let dedicated = null;

test.beforeAll(async () => {
  dedicated = await startDedicatedServer(DEDICATED_PORT);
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

async function placeCar(page, x, y) {
  await page.evaluate(({ x, y }) => {
    const p = window.dustValley.scene.scenes[0].locals[0].player;
    p.container.x = x;
    p.container.y = y;
    p.heading = Math.PI / 2;
    p.vx = 0;
    p.vy = 0;
  }, { x, y });
}

// teleport to the plaza centre and wait until the menu is open there
async function parkAtFountain(page) {
  await placeCar(page, 1600, 1200);
  await page.waitForTimeout(400);
  await page.waitForFunction(
    () => window.dustValley.scene.scenes[0].locals[0].fmOpen,
    null, { timeout: 8000 },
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
// the activation itself. Returns the seat's fmHint: a blocked press leaves the
// refusal reason there, a fired item closes the menu (hint stays '').
async function fireItem(page, idx) {
  await page.evaluate((i) => {
    DustKeys.setVirtual(0, 'car' + (i + 1), true);
    DustKeys.setVirtual(0, 'car' + (i + 1), false);
  }, idx);
  await page.waitForTimeout(150);
  return page.evaluate(() => window.dustValley.scene.scenes[0].locals[0].fmHint);
}

async function modeKind(page) {
  return page.evaluate(() => {
    const s = window.dustValley.scene.scenes[0];
    return s.modeInfo ? s.modeInfo.kind : null;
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
  await parkAtFountain(page);
  const strip = await readStrip(page);
  expect(strip, 'the strip is the fountain menu').not.toBeNull();
  expect(strip.length, 'five items').toBe(5);
  expect(strip.map((e) => e.text), 'each entry carries its own number key').toEqual([
    '1 RACE', '2 TAG', '3 STOP', '4 RESTART', '5 DANCE',
  ]);
  // solo at the plaza: DANCE is the one legal item (§14) — RACE/TAG need a
  // second driver, STOP/RESTART need a running mode
  expect(strip.map((e) => e.ready), 'only DANCE lights up solo').toEqual([
    false, false, false, false, true,
  ]);

  // ---- phase 2: blocked presses refuse with the reason, nothing fires ----
  // RACE: the <2 refusal the old select-then-confirm flow also had — it now
  // lands as fmHint + a visible popup on the press itself
  let hint = await fireItem(page, 0);
  expect(hint, 'RACE refuses a solo driver').toBe('NEED 2+ DRIVERS');
  let popup = await page.evaluate(() => window.dustValley.scene.scenes[0].huds[0].popupText.text);
  expect(popup, 'the refusal is visible on the HUD').toContain('NEED 2+ DRIVERS');
  expect(await modeKind(page), 'a refused RACE never starts').toBeNull();
  expect(await page.evaluate(() => window.dustValley.scene.scenes[0].locals[0].fmOpen),
    'the menu stays open after a refusal').toBe(true);

  hint = await fireItem(page, 2);
  expect(hint, 'STOP refuses with no mode running').toBe('NO MODE RUNNING');
  hint = await fireItem(page, 3);
  // RESTART sits behind the online gate: solo it refuses on the driver count
  // before the mode-state check ever runs
  expect(hint, 'RESTART refuses a solo driver').toBe('NEED 2+ DRIVERS');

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
  await page.evaluate(() => {
    const p = window.dustValley.scene.scenes[0].locals[0].player;
    p.vx = 300; // east across the plaza: speed well past the 45 gate
  });
  await page.waitForTimeout(100);
  hint = await fireItem(page, 4);
  expect(hint, 'speed refuses DANCE').toBe('STOP AT THE PLAZA');
  expect(await modeKind(page), 'a refused DANCE never starts').toBeNull();
  await page.evaluate(() => {
    const p = window.dustValley.scene.scenes[0].locals[0].player;
    p.vx = 0;
    p.vy = 0;
  });

  // ---- phase 5: a second tab gets its own strip, RACE lights up for both ----
  await joinGame(rival, 'FmRival');
  await placeCar(rival, 1620, 1220);
  for (const p of [page, rival]) {
    await p.waitForFunction(
      () => window.dustValley.scene.scenes[0].remotes.playerCount === 1,
      null, { timeout: 60000 },
    );
  }
  await parkAtFountain(page);
  await page.waitForTimeout(400);
  const hostStrip = await readStrip(page);
  const rivalStripReal = await rival.evaluate(() => {
    const s = window.dustValley.scene.scenes[0];
    const st = s.huds[0].stripState;
    return st ? st.filter((e) => e.text !== ' · ').map((e) => ({ text: e.text, ready: e.ready })) : null;
  });
  expect(rivalStripReal, 'the rival seat runs its own strip').not.toBeNull();
  expect(hostStrip.map((e) => e.ready), 'two drivers online: RACE/TAG/DANCE legal').toEqual([
    true, true, false, false, true,
  ]);
  expect(rivalStripReal.map((e) => e.ready), 'the rival sees the same gating').toEqual([
    true, true, false, false, true,
  ]);

  // ---- phase 6: RACE fires from seat 0; RESTART re-stages the race ----
  await fireItem(page, 0);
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

  // drag both cars back to the plaza mid-race (client-authoritative position:
  // the relay carries the teleport to the server, which gates RESTART on the
  // same 130 px radius) and let the menus reopen
  await placeCar(page, 1600, 1200);
  await placeCar(rival, 1620, 1220);
  await page.waitForTimeout(400); // the teleport has to reach the server too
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
  // pursues at up to 260 px/s), so keep dragging them back to the plaza until
  // the menu reopens past the 2 s fire-cooldown, then STOP ends the race
  const stopDeadline = Date.now() + 15000;
  let menuOpen = false;
  while (Date.now() < stopDeadline) {
    await placeCar(page, 1600, 1200);
    await placeCar(rival, 1620, 1220);
    await page.waitForTimeout(300);
    menuOpen = await page.evaluate(
      () => window.dustValley.scene.scenes[0].locals[0].fmOpen,
    );
    if (menuOpen) break;
  }
  expect(menuOpen, 'the menu reopens at the plaza').toBe(true);
  // the staging AI is still driving the car toward its new grid slot (up to
  // 260 px/s) and STOP's gate needs a stopped car at the plaza — re-park right
  // before the press so the key is consumed with the car at rest
  await placeCar(page, 1600, 1200);
  hint = await fireItem(page, 2);
  expect(hint).toBe('');
  await page.waitForFunction(
    () => window.dustValley.scene.scenes[0].modeInfo === null,
    null, { timeout: 10000 },
  );

  expect(errors, 'no page errors on either tab').toEqual([]);
});
