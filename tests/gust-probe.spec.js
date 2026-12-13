// tests/gust-probe.spec.js — §7 Sparkle gust probe, two live tabs against
// server.py (see playwright.config.js).
//
// The gust is a SUSTAINED wind corridor (§7), not a one-shot impulse: the
// press opens a 1.2 s window and a car-sized cloud line rides Sparkle's nose.
// While the window is up, every car inside the line — GUST_REACH 175 px of
// reach, GUST_HALF_W 34 px wide — takes a continuous forward acceleration on
// the decaying gkx/gky field. On top of that, the FIRST touch of the cloud
// lands a one-shot GUST_BLOW 900 px/s throw (§26 blow-away): whoever the wind
// catches is flung ~GUST_BLOW/3.5 ≈ 260 px down the lane, the flag re-arming
// when the car leaves the line or the window closes. There is no relayed gust
// event any more: every client and the server derive the corridor from the
// synced position / heading / ab state (js/cars.js updateGustWind + remote.js
// gustList, server.py _gust_scale), so the push stays in sync across snapshots
// and hidden tabs.
//
// Covers PLAN §7 (+ §26 blow-away) verification end to end:
//   - roster length 6 (Sparkle is #5; §9's Blaze came after), key 5 selects
//     Sparkle (through the mechanic gate)
//   - two-tab gust: the first cloud touch throws the victim's car down the
//     lane (gk spikes to ~GUST_BLOW, ~280 px of slide — at 900 px/s the car
//     clears the 175 px reach in ~0.2 s, then the tail decays), zero damage,
//     the shooter never pushes itself, remote tint + cloud visible
//   - §26 re-arm: leaving the corridor (or the window closing) re-arms the
//     one-shot flag, so a re-entering / next-window car is thrown again
//   - gust immunities: nitro i-frames / mid-CHARGE / mid-SILK / mid-FLIGHT
//     resist the wind (updateGustWind skips them)
//   - surge: +35% top speed / +50% accel for the 1.2 s window
//
// Geometry (verified against js/cars.js gustScaleAt):
//   shooter (2000,1000) heading PI/2 -> forward (1,0) (east)
//   victim  (2050,1008): rel (50,8), fwd 50 <= 175 and lat 8 <= 34 -> inside
//   the corridor, scale 1 - 50/175 = 0.714. The push is purely forward (east):
//   the blow + wind slide the victim down the lane with no lateral component
//   (the lane runs clear to the right road band at x 2900). The 50 px gap
//   is deliberate: cars are 36 px long, so anything under 36 px puts the two
//   boxes in contact and the client's car-on-car separation (the MP overlap
//   fix) shoves the shooter out from under the victim — the "shooter never
//   moves" assertion below measures the gust alone, not contact physics.
//
// Headless Chromium keeps every page "visible" with rAF running (verified),
// so both tabs simulate physics simultaneously.
const { test, expect } = require('@playwright/test');
const { startDedicatedServer, stopDedicatedServer } = require('./dedicated-server');

test.setTimeout(120_000);

// Phase 3 measures the surge on the mechanic driveway (x 1250-1350, y 450-800)
// and waits for the zone to be clear of AI traffic. That wait can never succeed
// on the shared suite server: the fuel probe deliberately drains every AI car's
// fuel via the aidev hook, sending the whole patrol on refuel errands — queue
// cars stand off at (1170,400), 256 px INSIDE the clearance circle (the queue
// is 409 px from the pump, far outside any pump-radius exclusion), and creeping
// cars drive straight down the GAS spur that runs through the driveway. Hence a
// private server: AI fuel starts at 1.0 and the first refuel trigger is ~92 s
// away, so no errand traffic can exist during this run. See
// tests/dedicated-server.js.
const DEDICATED_PORT = 8233;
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
}

async function waitPlaying(page) {
  // the join handshake's welcome is processed synchronously with net.joined,
  // so this resolves the instant joinGame does — a timeout here means the
  // handshake stalled or the listener threw, so surface the page's own view
  // of it instead of a bare waitForFunction message
  try {
    await page.waitForFunction(
      () => {
        const g = window.dustValley;
        const s = g && g.scene && g.scene.scenes[0];
        return !!(s && s.state && s.state.mode === 'playing');
      },
      null, { timeout: 45000 },
    );
  } catch (e) {
    const diag = await page.evaluate(() => {
      const g = window.dustValley;
      const s = g && g.scene && g.scene.scenes[0];
      const l = s && s.locals && s.locals[0];
      return {
        mode: s && s.state && s.state.mode,
        joined: !!(l && l.net && l.net.joined),
        wsOpen: !!(l && l.net && l.net.ws && l.net.ws.readyState === 1),
      };
    }).catch(() => ({ diag: 'evaluate failed' }));
    throw new Error(`waitPlaying timed out: ${JSON.stringify(diag)}`);
  }
}

// peak speed + effectiveMaxSpeed recorder (runs on the shooter tab)
async function installPeakSampler(page) {
  await page.evaluate(() => {
    window.__peak = { speed: 0, ems: 0 };
    const samp = () => {
      const g = window.dustValley;
      const s = g && g.scene && g.scene.scenes[0];
      if (s && s.locals && s.locals[0]) {
        const p = s.locals[0].player;
        window.__peak.speed = Math.max(window.__peak.speed, Math.hypot(p.vx, p.vy));
        window.__peak.ems = Math.max(window.__peak.ems, p.effectiveMaxSpeed || 0);
      }
      requestAnimationFrame(samp);
    };
    requestAnimationFrame(samp);
  });
}

// watches the victim tab's display list for the shooter's remote Sparkle:
// first appearance = the car switch synced; lavender tint = the `ab` flag
// landed and remote.js glowed the proxy; a visible gust_cloud image = the
// remote proxy rode the baked cloud line while the window was up (§7)
async function installTintScanner(page) {
  await page.evaluate(() => {
    window.__tint = { sparkleSeen: false, tintSeen: false, cloudSeen: false };
    const walk = (list) => {
      for (const o of list) {
        if (o && o.texture && o.texture.key === 'car_sparkle') {
          window.__tint.sparkleSeen = true;
          if (o.tintTopLeft === 0xd9b8ff) window.__tint.tintSeen = true;
        }
        if (o && o.texture && o.texture.key === 'gust_cloud' && o.visible) {
          window.__tint.cloudSeen = true;
        }
        if (o && o.list && o.list.length) walk(o.list);
      }
    };
    const scan = () => {
      const g = window.dustValley;
      const s = g && g.scene && g.scene.scenes[0];
      if (s) walk(s.children.list);
      requestAnimationFrame(scan);
    };
    requestAnimationFrame(scan);
  });
}

async function localState(page) {
  return page.evaluate(() => {
    const l = window.dustValley.scene.scenes[0].locals[0];
    return {
      x: l.player.container.x,
      y: l.player.container.y,
      damage: l.roster[l.current].damage,
      abilityActive: l.player.abilityActive,
    };
  });
}

test('Sparkle gust probe: blow-away throw, corridor push, immunities, surge, remote tint + cloud', async ({ page, context }) => {
  const victim = await context.newPage();
  const errors = [];
  for (const [tag, p] of [['shooter', page], ['victim', victim]]) {
    p.on('pageerror', (e) => errors.push(`${tag} pageerror: ${e.message}`));
    p.on('console', (m) => {
      if (m.type() === 'error' && !m.text().includes('favicon')) errors.push(`${tag} console: ${m.text()}`);
    });
  }

  // ---- join both tabs (staggered: two handshakes at once flake) ----
  await joinGame(page, 'GustShooter');
  await joinGame(victim, 'GustVictim');
  await waitPlaying(page);
  await waitPlaying(victim);

  // each tab drives its own single local seat
  expect(await page.evaluate(() => window.dustValley.scene.scenes[0].locals.length)).toBe(1);
  expect(await victim.evaluate(() => window.dustValley.scene.scenes[0].locals.length)).toBe(1);

  // ---- roster: fifth car is Sparkle, the gust car ----
  const roster = await page.evaluate(() => ({
    len: ROSTER.length,
    keys: ROSTER.map((c) => c.key),
    sparkle: ROSTER[4] && {
      name: ROSTER[4].name,
      kind: ROSTER[4].ability.kind,
      letter: ROSTER[4].ability.letter,
      cd: ROSTER[4].ability.cd,
    },
  }));
  expect(roster.len).toBe(6);
  expect(roster.keys[4]).toBe('car_sparkle');
  expect(roster.sparkle).toEqual({ name: 'Sparkle', kind: 'gust', letter: 'W', cd: 6 });

  // ---- instrumentation ----
  await installPeakSampler(page);
  await installTintScanner(victim);

  // ---- key 5 selects Sparkle at the mechanic (the shop gate) ----
  await page.evaluate(() => {
    const l = window.dustValley.scene.scenes[0].locals[0];
    const p = l.player;
    p.container.x = INTERACT.mechanic.x;
    p.container.y = INTERACT.mechanic.y;
    p.vx = 0;
    p.vy = 0;
  });
  await page.waitForTimeout(150); // settle: nearMech && speed <= 45
  await page.evaluate(() => {
    DustKeys.setVirtual(0, 'car5', true);
    DustKeys.setVirtual(0, 'car5', false);
  });
  await page.waitForTimeout(200);
  const sel = await page.evaluate(() => {
    const l = window.dustValley.scene.scenes[0].locals[0];
    return { current: l.current, texture: l.player.sprite.texture.key };
  });
  expect(sel.current).toBe(4);
  expect(sel.texture).toBe('car_sparkle');

  // the victim tab must see the switched car arrive as a remote Sparkle
  await victim.waitForFunction(
    () => window.__tint && window.__tint.sparkleSeen,
    null, { timeout: 15000 },
  );

  // ---- phase 1: sustained gust -> forward lane push, zero damage ----
  await page.evaluate(() => {
    const l = window.dustValley.scene.scenes[0].locals[0];
    const p = l.player;
    p.container.x = 2000;
    p.container.y = 1000;
    p.heading = Math.PI / 2; // facing east
    p.vx = 0;
    p.vy = 0;
    p.gkx = 0;
    p.gky = 0;
    p.abilityCd = 0;
    window.__peak.speed = 0;
    window.__peak.ems = 0;
  });
  await victim.evaluate(() => {
    const l = window.dustValley.scene.scenes[0].locals[0];
    const p = l.player;
    p.container.x = 2050;
    p.container.y = 1008; // 50 px ahead (clear of the 36 px car length), 8 px right of the lane line
    p.heading = Math.PI / 2;
    p.vx = 0;
    p.vy = 0;
    p.gkx = 0;
    p.gky = 0;
    p.gustBlown = false;
    // §26: record the peak gk magnitude + the blow flag across the window —
    // the one-shot throw spikes the field to ~GUST_BLOW on the first cloud
    // touch, far above the ~220 the sustained wind alone could reach
    window.__gustPeak = { gk: 0, blown: false };
    const samp = () => {
      const q = window.dustValley.scene.scenes[0].locals[0].player;
      window.__gustPeak.gk = Math.max(window.__gustPeak.gk, Math.hypot(q.gkx || 0, q.gky || 0));
      if (q.gustBlown) window.__gustPeak.blown = true;
      requestAnimationFrame(samp);
    };
    requestAnimationFrame(samp);
  });
  // let the shooter's position + car reach the server so the victim's remote
  // Sparkle proxy is in place before the window opens: poll the victim's own
  // remote list (the network is wall-clock, but the victim's snapshot
  // processing runs on its frame clock)
  await victim.waitForFunction(
    () => {
      const rs = window.dustValley.scene.scenes[0].remotes;
      return !!(rs && rs.playerList().some(
        (r) => r.name === 'GustShooter' && Math.hypot(r.x - 2000, r.y - 1000) < 20,
      ));
    },
    null, { timeout: 15000 },
  );

  const before = await localState(victim);
  const shooterBefore = await localState(page);

  await page.evaluate(() => {
    DustKeys.setVirtual(0, 'ability', true);
    DustKeys.setVirtual(0, 'ability', false);
  });
  // 1.2 s window + slide decay + sync, all on condition: the shooter's clock
  // opens and closes the window, then the victim's gk field settles once the
  // synced window closes and its slide is over
  await page.waitForFunction(
    () => window.dustValley.scene.scenes[0].locals[0].player.abilityActive > 0,
    null, { timeout: 15000 },
  );
  await page.waitForFunction(
    () => window.dustValley.scene.scenes[0].locals[0].player.abilityActive <= 0,
    null, { timeout: 20000 },
  );
  await victim.waitForFunction(
    () => {
      const p = window.dustValley.scene.scenes[0].locals[0].player;
      return Math.abs(p.gkx || 0) + Math.abs(p.gky || 0) < 25;
    },
    null, { timeout: 20000 },
  );

  const after = await localState(victim);
  const tint = await victim.evaluate(() => window.__tint);
  const gustPeak = await victim.evaluate(() => window.__gustPeak);
  const shooterAfter = await page.evaluate(() => {
    const l = window.dustValley.scene.scenes[0].locals[0];
    return {
      x: l.player.container.x,
      y: l.player.container.y,
      damage: l.roster[l.current].damage,
      peak: window.__peak,
    };
  });

  const dx = after.x - before.x;
  const dy = after.y - before.y;
  // measured ~280 px: the 900 px/s launch clears the 175 px corridor reach in
  // ~0.2 s, so the slide is the blow's tail (~GUST_BLOW/3.5 ≈ 260) plus a
  // brief wind burst — well clear of the ~200 the sustained wind alone gives
  expect(dx, 'victim was thrown forward down the lane by the blow + wind').toBeGreaterThan(200);
  expect(Math.abs(dy), 'the push is forward, not lateral').toBeLessThan(25);
  // §26 blow-away: the sustained wind alone plateaus near GUST_ACC*scale/3.5
  // ≈ 184 px/s, so a peak above 700 can only be the one-shot GUST_BLOW throw
  expect(gustPeak.gk, 'the first cloud touch spiked gk to the blow').toBeGreaterThan(700);
  expect(gustPeak.blown, "the victim's one-shot flag fired").toBe(true);
  expect(after.damage).toBe(before.damage); // the gust deals no damage
  expect(after.abilityActive).toBe(0);      // the victim wasn't the shooter
  expect(tint.tintSeen, 'remote lavender tint landed').toBe(true);
  expect(tint.cloudSeen, 'remote Sparkle rode the gust cloud').toBe(true);
  // the shooter never pushes itself
  expect(
    Math.hypot(shooterAfter.x - shooterBefore.x, shooterAfter.y - shooterBefore.y),
    'shooter moved under its own gust',
  ).toBeLessThan(2);
  expect(shooterAfter.damage).toBe(shooterBefore.damage);
  // surge hook (sand terrain: 350*0.55 = 192.5 -> *1.35 = 259.9)
  expect(shooterAfter.peak.ems, 'effectiveMaxSpeed rose during the window').toBeGreaterThan(250);

  // ---- phase 2: immunities — the wind doesn't touch active abilities ----
  // updateGustWind is the only push path now. We inject a synthetic Sparkle
  // source through gustList and run the corridor push by hand on the victim
  // tab: phase 1 proved the network chain, so this isolates the immunity gate
  // (ability kind + abilityActive). Eight 60 fps frames build a clear field.
  const immunity = await victim.evaluate(() => {
    const s = window.dustValley.scene.scenes[0];
    const l = s.locals[0];
    const p = l.player;
    const origGustList = s.remotes.gustList;
    // a Sparkle 30 px behind the victim, facing east, dead-centre in the lane
    const probeSrc = () => [{ id: 'probe-src', x: 2000, y: 1000, heading: Math.PI / 2 }];
    s.remotes.gustList = probeSrc;
    if (!window.__origAbility) window.__origAbility = l.roster[l.current].ability;
    const reset = () => {
      p.container.x = 2030;
      p.container.y = 1008;
      p.gkx = 0;
      p.gky = 0;
      p.abilityActive = 0;
    };
    const run = () => { for (let i = 0; i < 8; i++) updateGustWind(s, 1 / 60); };
    const results = {};
    // control: an ordinary car is thrown forward (east) by the §26 blow —
    // 900 px/s one-shot + 8 frames of wind build-up, no decay in between
    reset();
    run();
    results.control = { gkx: p.gkx || 0, gky: p.gky || 0 };
    // §26 re-arm: leaving the line clears the flag, re-entering throws again
    // (one-shot per contact, not per window)
    reset();
    p.container.x = 1700; // 300 px behind the source: fwd <= 0, out of the line
    run();
    results.rearm = { gkx: p.gkx || 0, blown: !!p.gustBlown };
    p.container.x = 2030;
    run();
    results.reblow = { gkx: p.gkx || 0 };
    // §26 window close: with no window anywhere the sweep re-arms the flag
    s.remotes.gustList = () => [];
    run();
    results.noWindow = { blown: !!p.gustBlown };
    s.remotes.gustList = probeSrc;
    for (const kind of ['nitro', 'charge', 'silk', 'flight']) {
      reset();
      l.roster[l.current].ability = Object.assign({}, window.__origAbility, { kind });
      p.abilityActive = 0.5; // mid-ability: i-frames / unstoppable / silk / flying
      run();
      results[kind] = { gkx: p.gkx || 0, gky: p.gky || 0 };
    }
    // restore the victim's real car + state and the real gust source list
    l.roster[l.current].ability = window.__origAbility;
    reset();
    s.remotes.gustList = origGustList;
    return results;
  });
  expect(immunity.control.gkx, 'control was thrown forward by the §26 blow').toBeGreaterThan(400);
  expect(immunity.control.gky, 'the blow has no lateral component').toBeCloseTo(0, 5);
  expect(immunity.rearm.gkx, 'out of the line the wind is idle').toBe(0);
  expect(immunity.rearm.blown, 'leaving the corridor re-armed the flag').toBe(false);
  expect(immunity.reblow.gkx, 're-entering the cloud threw again').toBeGreaterThan(400);
  expect(immunity.noWindow.blown, 'a closed window re-armed the flag').toBe(false);
  for (const kind of ['nitro', 'charge', 'silk', 'flight']) {
    expect(immunity[kind].gkx, `${kind} mid-ability was pushed`).toBe(0);
    expect(immunity[kind].gky).toBe(0);
  }

  // ---- phase 3: surge on road — top speed 350 -> 472.5, actual speed > 400 ----
  // The mechanic driveway (x 1250-1350, y 450-800) is road terrain and off
  // every AI waypoint (the ring corners only); belt and braces: wait for the
  // zone to be clear of traffic anyway. The server AI's service errands use
  // this driveway as their corridor (creep in, dwell at the pump / GAS node at
  // 1300,788, queue at the mouth, crawl out), so cars anywhere in that
  // corridor are servicing, not patrolling traffic — and the surge lane runs
  // straight down it, with the player plowing through AI. Excluded from the
  // check; patrolling traffic anywhere else still has to stay out of the zone.
  // (On the dedicated server above no errand can exist during this run at all
  // — the exclusion only matters if the probe ever moves back to the shared
  // world.)
  await page.waitForFunction(() => {
    const s = window.dustValley.scene.scenes[0];
    if (!s.remotes) return false;
    return s.remotes.aiDots().every((a) => {
      if (a.x > 1140 && a.x < 1360 && a.y > 250 && a.y < 860) return true;
      return Math.hypot(a.x - 1300, a.y - 620) > 450;
    });
  }, null, { timeout: 30000 });

  await page.evaluate(() => {
    const l = window.dustValley.scene.scenes[0].locals[0];
    const p = l.player;
    p.container.x = 1300;
    p.container.y = 480;
    p.heading = Math.PI; // facing south, down the driveway
    p.vx = 0;
    p.vy = 330; // seeded forward speed (heading PI -> forward is +y)
    p.gkx = 0;
    p.gky = 0;
    p.abilityCd = 0;
    window.__peak.speed = 0;
    window.__peak.ems = 0;
  });
  await page.evaluate(() => { DustKeys.setVirtual(0, 'up', true); });
  await page.waitForTimeout(120);
  await page.evaluate(() => {
    DustKeys.setVirtual(0, 'ability', true);
    DustKeys.setVirtual(0, 'ability', false);
  });
  // peak lands well inside the 1.2 s window: wait for the window to open,
  // then poll the sampler's recorded speed — the window closing is the
  // backstop, so a dead window can't hang the run
  await page.waitForFunction(
    () => window.dustValley.scene.scenes[0].locals[0].player.abilityActive > 0,
    null, { timeout: 15000 },
  );
  await page.waitForFunction(
    () => {
      const p = window.dustValley.scene.scenes[0].locals[0].player;
      return window.__peak.speed > 400 || p.abilityActive <= 0;
    },
    null, { timeout: 20000 },
  );
  await page.evaluate(() => { DustKeys.setVirtual(0, 'up', false); });

  const surge = await page.evaluate(() => window.__peak);
  expect(surge.speed, 'surge drove past 400 px/s').toBeGreaterThan(400);
  expect(surge.ems, 'effectiveMaxSpeed reached 350*1.35').toBeGreaterThan(465);

  expect(errors).toEqual([]);
});