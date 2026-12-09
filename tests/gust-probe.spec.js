// tests/gust-probe.spec.js — §7 Sparkle gust probe, two live tabs against
// server.py (see playwright.config.js).
//
// Covers PLAN §7's verification list end to end:
//   - roster length 6 (Sparkle is #5; §9's Blaze came after), key 5 selects
//     Sparkle (through the mechanic gate)
//   - two-tab gust: the victim's car slides ~35-45 px sideways, zero damage,
//     the shooter never pushes itself, remote tint visible
//   - gust immunities: nitro i-frames / mid-CHARGE / mid-SILK resist the wind
//   - surge: +35% top speed / +50% accel for the 0.4 s window
//
// Geometry (verified against js/cars.js applyGust):
//   shooter (2000,1000) heading PI/2 -> forward (1,0), lateral r = (0,1)
//   victim  (2030,1008): rel (30,8), d 31.0, scale 1-31/110 = 0.718,
//   push 180*0.718 = 129.2 -> gk (51.7, 129.2) -> slide gk/3.5 = (14.8, 36.9)
//
// Headless Chromium keeps every page "visible" with rAF running (verified),
// so both tabs simulate physics simultaneously.
const { test, expect } = require('@playwright/test');

test.setTimeout(120_000);

async function joinGame(page, name) {
  await page.goto('/');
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
  await page.waitForFunction(
    () => {
      const g = window.dustValley;
      const s = g && g.scene && g.scene.scenes[0];
      return !!(s && s.state && s.state.mode === 'playing');
    },
    null, { timeout: 20000 },
  );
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
// landed and remote.js glowed the proxy (§7 remote tint)
async function installTintScanner(page) {
  await page.evaluate(() => {
    window.__tint = { sparkleSeen: false, tintSeen: false };
    const walk = (list) => {
      for (const o of list) {
        if (o && o.texture && o.texture.key === 'car_sparkle') {
          window.__tint.sparkleSeen = true;
          if (o.tintTopLeft === 0xd9b8ff) window.__tint.tintSeen = true;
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

test('Sparkle gust probe: lane push, immunities, surge, remote tint', async ({ page, context }) => {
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

  // ---- phase 1: stationary gust -> lane push, zero damage, remote tint ----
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
    p.container.x = 2030;
    p.container.y = 1008; // 30 px ahead, 8 px to the right of the lane line
    p.heading = Math.PI / 2;
    p.vx = 0;
    p.vy = 0;
    p.gkx = 0;
    p.gky = 0;
  });
  // let the shooter's position reach the server (the gust origin is clamped
  // near the server's copy of it) and the snapshots settle
  await page.waitForTimeout(300);

  const before = await localState(victim);
  const shooterBefore = await localState(page);

  await page.evaluate(() => {
    DustKeys.setVirtual(0, 'ability', true);
    DustKeys.setVirtual(0, 'ability', false);
  });
  await page.waitForTimeout(1600); // 0.4 s surge window + slide decay + relay

  const after = await localState(victim);
  const tint = await victim.evaluate(() => window.__tint);
  const shooterAfter = await page.evaluate(() => {
    const l = window.dustValley.scene.scenes[0].locals[0];
    return {
      x: l.player.container.x,
      y: l.player.container.y,
      damage: l.roster[l.current].damage,
      peak: window.__peak,
    };
  });

  const dy = after.y - before.y;
  const dx = after.x - before.x;
  expect(dy, 'lateral slide ~37 px (PLAN: 35-45)').toBeGreaterThanOrEqual(30);
  expect(dy).toBeLessThanOrEqual(45);
  expect(dx, 'forward component ~15 px').toBeGreaterThanOrEqual(8);
  expect(dx).toBeLessThanOrEqual(25);
  expect(after.damage).toBe(before.damage); // the gust deals no damage
  expect(after.abilityActive).toBe(0);      // the victim wasn't the shooter
  expect(tint.tintSeen, 'remote lavender tint landed').toBe(true);
  // the shooter never pushes itself
  expect(
    Math.hypot(shooterAfter.x - shooterBefore.x, shooterAfter.y - shooterBefore.y),
    'shooter moved under its own gust',
  ).toBeLessThan(2);
  expect(shooterAfter.damage).toBe(shooterBefore.damage);
  // surge hook (sand terrain: 350*0.55 = 192.5 -> *1.35 = 259.9)
  expect(shooterAfter.peak.ems, 'effectiveMaxSpeed rose during the window').toBeGreaterThan(250);

  // ---- phase 2: immunities — the wind doesn't touch active abilities ----
  // Direct applyGust calls on the victim tab: the network chain is proven by
  // phase 1, and CHARGE pins its own throttle, so the impulse check (gk stays
  // zero) is the sound assertion for every kind.
  const immunity = await victim.evaluate(() => {
    const s = window.dustValley.scene.scenes[0];
    const l = s.locals[0];
    const p = l.player;
    if (!window.__origAbility) window.__origAbility = l.roster[l.current].ability;
    const reset = () => {
      p.container.x = 2030;
      p.container.y = 1008;
      p.vx = 0;
      p.vy = 0;
      p.gkx = 0;
      p.gky = 0;
      p.abilityActive = 0;
    };
    // control: an ordinary car does get the push
    reset();
    applyGust(s, 2000, 1000, 1, 0, 'probe-control');
    const control = { gkx: p.gkx || 0, gky: p.gky || 0 };
    const results = {};
    for (const kind of ['nitro', 'charge', 'silk']) {
      reset();
      l.roster[l.current].ability = Object.assign({}, window.__origAbility, { kind });
      p.abilityActive = 0.5; // mid-ability: i-frames / unstoppable / silk-held
      applyGust(s, 2000, 1000, 1, 0, 'probe-immunity');
      results[kind] = { gkx: p.gkx || 0, gky: p.gky || 0 };
    }
    // restore the victim's real car + state
    l.roster[l.current].ability = window.__origAbility;
    reset();
    return { control, results };
  });
  expect(immunity.control.gky, 'control push landed').toBeGreaterThan(100);
  expect(immunity.control.gkx).toBeGreaterThan(30);
  for (const kind of ['nitro', 'charge', 'silk']) {
    expect(immunity.results[kind].gkx, `${kind} mid-ability was pushed`).toBe(0);
    expect(immunity.results[kind].gky).toBe(0);
  }

  // ---- phase 3: surge on road — top speed 350 -> 472.5, actual speed > 400 ----
  // The mechanic driveway (x 1250-1350, y 450-800) is road terrain and off
  // every AI waypoint (the ring corners only); belt and braces: wait for the
  // zone to be clear of traffic anyway.
  await page.waitForFunction(() => {
    const s = window.dustValley.scene.scenes[0];
    if (!s.remotes) return false;
    return s.remotes.aiDots().every((a) => Math.hypot(a.x - 1300, a.y - 620) > 450);
  }, null, { timeout: 20000 });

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
  await page.waitForTimeout(650); // 0.4 s surge window + clamp-back
  await page.evaluate(() => { DustKeys.setVirtual(0, 'up', false); });

  const surge = await page.evaluate(() => window.__peak);
  expect(surge.speed, 'surge drove past 400 px/s').toBeGreaterThan(400);
  expect(surge.ems, 'effectiveMaxSpeed reached 350*1.35').toBeGreaterThan(465);

  expect(errors).toEqual([]);
});