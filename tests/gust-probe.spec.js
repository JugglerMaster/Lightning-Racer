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
//     lane (the row's drift rate spikes to the blow, ~280 px of slide), zero
//     damage, the shooter never pushes itself, remote tint + cloud visible
//   - §26 re-arm: leaving the corridor (or the window closing) re-arms the
//     one-shot flag, so a re-entering / next-window car is thrown again
//   - gust immunities: nitro i-frames / mid-CHARGE / mid-SILK / mid-FLIGHT
//     resist the wind (updateGustWind skips them)
//   - surge: +35% top speed / +50% accel for the 1.2 s window
//
// §50 migration (admin channel): the server sim owns car state online, so the
// old client-side placement writes (p.container.x/y, p.heading, p.vx/p.vy,
// p.gkx/gky, p.abilityCd) are inert here — placement goes through the marshal
// channel (admin login + ack-waiting teleport; the dedicated server carries
// ADMIN_PASSWORD), the car switch rides the car5 input key at the mechanic
// (the sim gates switches server-side on nearMech && speed <= 45), and every
// assertion reads server-authoritative state instead of client physics:
//   - positions come off the seat's raw snapshot row (no render lerp);
//   - the §26 blow kick shows up as the row's DRIFT RATE — the gk field is a
//     position-level impulse the server never mirrors, and the blow's
//     ~900 px/s kick is an order of magnitude above the ~184 px/s the
//     sustained wind alone plateaus at;
//   - the surge is proven with actual speed (effectiveMaxSpeed is offline
//     client math in updatePlayer that the sim never mirrors);
//   - the ability cooldown is sim-authoritative: phase 3 waits the mirrored
//     p.abilityCd out instead of zeroing it.
// Phase 2 (the immunities) stays a hand-run synchronous block: it calls the
// client's own updateGustWind inside one evaluate, and no server tick can
// interleave mid-evaluate, so the client gate code is still exercised
// directly even online.
//
// Geometry (verified against js/cars.js gustScaleAt):
//   shooter (2000,1000) heading PI/2 -> forward (1,0) (east)
//   victim  (2050,1008): rel (50,8), fwd 50 <= 175 and lat 8 <= 34 -> inside
//   the corridor, scale 1 - 50/175 = 0.714. The push is purely forward (east):
//   the blow + wind slide the victim down the lane with no lateral component
//   (the lane runs clear to the right road band at x 2900). The 50 px gap
//   is deliberate: cars are 36 px long, so anything under 36 px puts the two
//   boxes in contact and the car-on-car separation shoves the shooter out from
//   under the victim — the "shooter never moves" assertion below measures the
//   gust alone, not contact physics.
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
// tests/dedicated-server.js. ADMIN_PASSWORD unlocks the marshal channel both
// tabs place their cars through.
const DEDICATED_PORT = 8233;
const ADMIN_PASSWORD = 'gust-probe';
let dedicated = null;

test.beforeAll(async () => {
  dedicated = await startDedicatedServer(DEDICATED_PORT, { ADMIN_PASSWORD });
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

// Ack-waiting marshal teleport (cannon/ramp-probe pattern). spot is {x, y} or
// {landmark}; heading and speed are optional — speed seeds the landing
// momentum along the heading (it never re-aims), so a probe can kick a car
// off without driving it there.
async function adminTeleport(page, spot, heading, speed) {
  const id = await page.evaluate(
    () => window.dustValley.scene.scenes[0].locals[0].net.playerId,
  );
  await page.evaluate(({ id, spot, heading, speed }) => {
    window.__cmdMark = (window.__acks || []).length;
    const cmd = { t: 'admin', cmd: 'teleport', target: id };
    if (spot.landmark) cmd.landmark = spot.landmark;
    else { cmd.x = spot.x; cmd.y = spot.y; }
    if (heading !== null && heading !== undefined) cmd.heading = heading;
    if (speed !== null && speed !== undefined) cmd.speed = speed;
    window.DustNet.sendRaw(cmd);
  }, { id, spot, heading, speed });
  await page.waitForFunction(
    () => (window.__acks || []).slice(window.__cmdMark).some(
      (a) => a.t === 'admin_error' || (a.t === 'admin_ack' && a.action === 'teleport'),
    ),
    null, { timeout: 8000 },
  );
  const reply = await page.evaluate(
    () => (window.__acks || []).slice(window.__cmdMark).find(
      (a) => a.t === 'admin_error' || (a.t === 'admin_ack' && a.action === 'teleport'),
    ),
  );
  if (reply.t === 'admin_error') throw new Error('teleport rejected: ' + reply.message);
}

// peak speed recorder (runs on the shooter tab): p.speed is the sim's
// velocity magnitude mirrored off the row — the client's own p.vx/p.vy are
// never written online (§50)
async function installPeakSampler(page) {
  await page.evaluate(() => {
    window.__peak = { speed: 0 };
    const samp = () => {
      const g = window.dustValley;
      const s = g && g.scene && g.scene.scenes[0];
      if (s && s.locals && s.locals[0]) {
        const p = s.locals[0].player;
        window.__peak.speed = Math.max(window.__peak.speed, p.speed || 0);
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

// State read straight off the seat's raw snapshot row: positions are the
// sim's (no render lerp), damage is the mirrored gauge, and the ability bit
// is the window flag the row carries.
async function localState(page) {
  return page.evaluate(() => {
    const s = window.dustValley.scene.scenes[0];
    const l = s.locals[0];
    const row = s.remotes.row(l.net.playerId);
    return {
      x: row ? row.x : l.player.container.x,
      y: row ? row.y : l.player.container.y,
      damage: row ? row.dmg : l.roster[l.current].damage,
      abilityActive: row ? row.ab : (l.player.abilityActive > 0 ? 1 : 0),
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

  // both tabs place their cars through the marshal channel
  await adminLogin(page);
  await adminLogin(victim);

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
  // The sim gates car switches server-side (nearMech && speed <= 45), so the
  // car is placed at the mechanic through the marshal channel first — the
  // teleport lands it there with momentum zeroed — and the car5 press rides
  // the input stream (setVirtual's rising edge queues the press; the sim
  // swaps the seat's car and the row carries the new key back, remote.js
  // calls switchCar on the change).
  const mech = await page.evaluate(() => ({
    x: INTERACT.mechanic.x,
    y: INTERACT.mechanic.y,
  }));
  await adminTeleport(page, { x: mech.x, y: mech.y });
  await page.waitForTimeout(150); // settle: nearMech && speed <= 45
  await page.evaluate(() => {
    DustKeys.setVirtual(0, 'car5', true);
    DustKeys.setVirtual(0, 'car5', false);
  });
  // the swap lands server-side and rides the row back — poll for it instead
  // of a fixed wait
  await page.waitForFunction(() => {
    const l = window.dustValley.scene.scenes[0].locals[0];
    return l.current === 4 && l.player.sprite.texture.key === 'car_sparkle';
  }, null, { timeout: 8000 });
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
  // Place both cars through the marshal channel (heading PI/2 = facing east;
  // the teleport zeroes the sim's gk field on landing).
  await adminTeleport(page, { x: 2000, y: 1000 }, Math.PI / 2);
  await adminTeleport(victim, { x: 2050, y: 1008 }, Math.PI / 2);

  // §26: record the peak row DRIFT RATE across the window — the one-shot
  // blow kick spikes the victim's position-level gk field to ~GUST_BLOW
  // (900 px/s of drift, clamped at GUST_KMAX 1100), an order of magnitude
  // above the ~184 px/s the sustained wind alone plateaus at. The gk field
  // itself is server-authoritative and never mirrored, so the raw row's
  // x/y drift rate is the observable.
  await victim.evaluate(() => {
    window.__gustPeak = { drift: 0 };
    const samp = () => {
      const s = window.dustValley.scene.scenes[0];
      const l = s.locals[0];
      const row = s.remotes.row(l.net.playerId);
      const now = performance.now();
      if (row) {
        if (window.__gLast) {
          const dt = (now - window.__gLast.t) / 1000;
          if (dt >= 0.008) {
            const rate = Math.hypot(row.x - window.__gLast.x,
                                    row.y - window.__gLast.y) / dt;
            if (rate > window.__gustPeak.drift) window.__gustPeak.drift = rate;
            window.__gLast = { x: row.x, y: row.y, t: now };
          }
        } else {
          window.__gLast = { x: row.x, y: row.y, t: now };
        }
      }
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

  // the press rides the input stream like any other key (setVirtual's rising
  // edge queues it); the sim opens the window off the shooter's synced state
  await page.evaluate(() => {
    DustKeys.setVirtual(0, 'ability', true);
    DustKeys.setVirtual(0, 'ability', false);
  });
  // 1.2 s window + slide decay + sync, all on condition: the shooter's clock
  // opens and closes the window (the mirrored ab bit), then the victim's row
  // has to come to rest once the wind tail has fully decayed
  await page.waitForFunction(
    () => window.dustValley.scene.scenes[0].locals[0].player.abilityActive > 0,
    null, { timeout: 15000 },
  );
  await page.waitForFunction(
    () => window.dustValley.scene.scenes[0].locals[0].player.abilityActive <= 0,
    null, { timeout: 20000 },
  );
  // wait for the row to stop moving: a 250 ms observation span with less
  // than 1 px of travel means the blow's exponential tail (e^-3.5t) has
  // decayed to a crawl — restart the span if it hasn't
  await victim.waitForFunction(() => {
    const s = window.dustValley.scene.scenes[0];
    const l = s.locals[0];
    const row = s.remotes.row(l.net.playerId);
    if (!row) return false;
    const now = performance.now();
    if (!window.__restMark) {
      window.__restMark = { t: now, x: row.x, y: row.y };
      return false;
    }
    if (now - window.__restMark.t < 250) return false;
    const moved = Math.hypot(row.x - window.__restMark.x,
                             row.y - window.__restMark.y);
    if (moved < 1.0) return true;
    window.__restMark = { t: now, x: row.x, y: row.y };
    return false;
  }, null, { timeout: 20000 });

  const after = await localState(victim);
  const tint = await victim.evaluate(() => window.__tint);
  const gustPeak = await victim.evaluate(() => window.__gustPeak);
  const shooterAfter = await localState(page);

  const dx = after.x - before.x;
  const dy = after.y - before.y;
  // measured ~280 px: the 900 px/s launch clears the 175 px corridor reach in
  // ~0.2 s, so the slide is the blow's tail (~GUST_BLOW/3.5 ≈ 260) plus a
  // brief wind burst — well clear of the ~200 the sustained wind alone gives
  expect(dx, 'victim was thrown forward down the lane by the blow + wind').toBeGreaterThan(200);
  expect(Math.abs(dy), 'the push is forward, not lateral').toBeLessThan(25);
  // §26 blow-away: the sustained wind alone plateaus near 184 px/s of row
  // drift, so a peak above 500 can only be the one-shot GUST_BLOW kick
  expect(gustPeak.drift, 'the first cloud touch spiked the drift to the blow').toBeGreaterThan(500);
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
  // The surge's effectiveMaxSpeed lift (sand: 192.5 -> 259.9 at *1.35) is
  // offline client math in updatePlayer that the sim never mirrors — phase 3
  // below proves the surge with the car's actual speed instead.

  // ---- phase 2: immunities — the wind doesn't touch active abilities ----
  // updateGustWind is the only push path now. We inject a synthetic Sparkle
  // source through gustList and run the corridor push by hand on the victim
  // tab: phase 1 proved the network chain, so this isolates the immunity gate
  // (ability kind + abilityActive). Eight 60 fps frames build a clear field.
  // The whole block runs inside ONE synchronous evaluate — no server tick can
  // interleave mid-run — so the client's own gate code (cars.js
  // updateGustWind) is exercised directly even online; the snapshot rows keep
  // flowing around it but never touch these fields until it returns.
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
  // The shooter spent phase 1's 6 s ability cooldown; online the cooldown is
  // sim-authoritative (p.abilityCd mirrors the row's ac) — wait it out instead
  // of zeroing it (client writes are inert).
  await page.waitForFunction(
    () => window.dustValley.scene.scenes[0].locals[0].player.abilityCd <= 0,
    null, { timeout: 15000 },
  );
  await page.waitForFunction(() => {
    const s = window.dustValley.scene.scenes[0];
    if (!s.remotes) return false;
    return s.remotes.aiDots().every((a) => {
      if (a.x > 1140 && a.x < 1360 && a.y > 250 && a.y < 860) return true;
      return Math.hypot(a.x - 1300, a.y - 620) > 450;
    });
  }, null, { timeout: 30000 });

  // Place on the driveway facing south with a seeded 330 px/s (the teleport's
  // speed seed — heading PI points forward +y), hold the throttle, and fire:
  // the surge window lifts the sim's own top-speed ceiling and the sampler's
  // mirrored p.speed must cross 400 inside it.
  await page.evaluate(() => { DustKeys.setVirtual(0, 'up', true); });
  await adminTeleport(page, { x: 1300, y: 480 }, Math.PI, 330);
  await page.evaluate(() => {
    window.__peak.speed = 0;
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
  // effectiveMaxSpeed itself (350*1.35 = 472.5) is offline client math the
  // sim never mirrors — the >400 speed bound above is its online observable.

  expect(errors).toEqual([]);
});
