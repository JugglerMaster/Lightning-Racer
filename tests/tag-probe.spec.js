// tests/tag-probe.spec.js — §6 tag mode probe, two live tabs against
// server.py (see playwright.config.js).
//
// Tag arbitration is entirely server-side (server.py resolve_contacts +
// _tick_tag): IT is picked at random when the mode starts, and the role
// changes hands ONLY when a runner physically collides with IT — proximity
// alone does nothing, and there is no round timer. Phasing cars never make
// contact (resolve_contacts skips them), and two charging Boulders pass
// through each other without contact, so neither case tags; a charging
// Boulder runner is exempt while its `ab` flag is up. Clients only react:
// the 'mode' broadcast seeds the banner state, 'tagged' swaps IT and
// 'modeEnd' clears it (js/main.js onNetMode/onNetTagged, js/hud.js banner +
// minimap gating).
//
// IT is random.choice over EVERY joined player (server.py _start_tag), so
// sibling probes sharing the server world could take the role — and then
// this pair's cars could never swap it. The probe runs against a dedicated
// server instance (below) so its world holds only its own two tabs, and
// retries the start (direct sendMode from the plaza) until IT lands on one
// of them.
//
// Covers PLAN §6's tag verification list end to end:
//   - fountain menu start: key 2 selects TAG, a single E press fires it,
//     and the server's fountain-position gate accepts the request
//   - banner/minimap-off: hud.tagText reads 'IT — NAME' (no timer any more),
//     and the minimap service labels stay hidden
//   - hit swap: cars driven into each other (server-side overlap
//     resolution) trade IT; the new IT gets the 'YOU ARE IT' popup
//   - no proximity tag: cars parked 40 px apart — inside the OLD 60 px tag
//     radius but outside the 22 x 36 px car footprints — do NOT swap
//   - Boulder exemption: a car_boulder runner with `ab` up rams IT without
//     being tagged; the swap lands on the next collision after the flag
//     drops
//   - STOP: the mode ends cleanly on both tabs — banner hides, minimap
//     labels return
//
// Skipped branches (noted, not covered): the IT-disconnect reassignment
// (needs 3+ players — the mode ends under 2).
//
// Geometry: both cars park on the open-sand west field (700,1000) — 300 px
// clear of the left ring road's outer edge (x=400) and hundreds of px from
// the other bands, so no traffic interferes — and deliberately NOT the
// (2000,1000) lane the gust/flight probes use: probes run in parallel
// workers against one server world, and a car parked 13 px from another
// probe's victim would get shoved by the player separation rule. The
// losing-IT car is shoved 550 px east by an in-page guard (installRole-
// Escape) the instant it loses the role — landing around (1250,1000), clear
// of every building — so the pair separates and can't re-collide into a
// reverse swap once the server's pair cooldown expires.
//
// Headless Chromium keeps every page "visible" with rAF running (verified),
// so both tabs simulate physics and sync state simultaneously.
const { test, expect } = require('@playwright/test');
const { startDedicatedServer, stopDedicatedServer } = require('./dedicated-server');

test.setTimeout(120_000);

// IT is random.choice over EVERY joined player, so the probe needs a world
// where only its own two tabs exist — hence a private server instance; on the
// shared suite server siblings legitimately hold slots and could take IT.
// See tests/dedicated-server.js.
const DEDICATED_PORT = 8232;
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
  await page.waitForFunction(
    () => {
      const g = window.dustValley;
      const s = g && g.scene && g.scene.scenes[0];
      return !!(s && s.state && s.state.mode === 'playing');
    },
    null, { timeout: 20000 },
  );
}

async function placeCar(page, x, y) {
  await page.evaluate(({ x, y }) => {
    const l = window.dustValley.scene.scenes[0].locals[0];
    const p = l.player;
    p.container.x = x;
    p.container.y = y;
    p.heading = Math.PI / 2; // facing east, down the lane
    p.vx = 0;
    p.vy = 0;
  }, { x, y });
}

async function whoAmI(page) {
  return page.evaluate(() => {
    const l = window.dustValley.scene.scenes[0].locals[0];
    return { id: l.net.playerId, name: l.net.name };
  });
}

async function hudState(page) {
  return page.evaluate(() => {
    const s = window.dustValley.scene.scenes[0];
    const hud = s.huds[0];
    return {
      tagIt: s.tagIt,
      tagText: hud.tagText.text,
      tagVisible: hud.tagText.visible,
      mapGasVisible: hud.mapLabels && hud.mapLabels.length ? hud.mapLabels[0].visible : null,
      popup: hud.popupText.text,
    };
  });
}

// In-page guard: the instant a car stops being IT (right after a swap), shove
// it 550 px east so the pair separates — otherwise two still drivers sitting
// in contact would re-collide once the server's 1.5 s pair cooldown expires
// and flip the role straight back. Hooked on the 'tagged' relay directly: the
// event fires synchronously when the swap message lands, and msg.from === myId
// picks out exactly the car that LOST the role — so it can never fire on a car
// that merely watches a swap (the mid-exemption Boulder runner included). The
// earlier rAF-scan + "was IT within 1.5 s" window kept missing the shove under
// suite load: a starved renderer either stalled past the window or never
// scanned at all, leaving the pair sitting in the collision.
async function installRoleEscape(page) {
  await page.evaluate(() => {
    const hook = () => {
      const s = window.dustValley && window.dustValley.scene && window.dustValley.scene.scenes[0];
      const l = s && s.locals && s.locals[0];
      const myId = l && l.net && l.net.playerId;
      if (!l || !l.net || !myId) {
        // net isn't wired up yet — retry on a timer (never rAF: under suite
        // load the renderer's frame loop can stall for seconds at a time)
        setTimeout(hook, 100);
        return;
      }
      // After a shove, the test's own re-pair placeCar can revert the escape
      // (the observed failure mode: placeCar landing 43 ms after the shove).
      // x0 is the pre-shove position: while the test arms a re-shove
      // (window.__escArm, set right before the phase-2 re-pair), any return
      // within 60 px of x0 is that revert — nobody drives the car back to the
      // collision — so re-shove it clear again.
      const watch = (p, x0) => {
        const t0 = performance.now();
        const w = setInterval(() => {
          if (window.__escArm && Math.abs(p.container.x - x0) < 60) {
            p.container.x = x0 + 550;
            p.vx = 0;
            p.vy = 0;
          }
          if (performance.now() - t0 > 2500) clearInterval(w);
        }, 20);
      };
      l.net.on('tagged', (msg) => {
        if (!msg || msg.from !== myId) return;
        // fire on EVERY swap this car loses: the seed IT is random, so the
        // same tab can be the old IT in both phase 1 and phase 2 — a one-shot
        // gate made the phase-2 shove depend on the seed
        const p = l.player;
        const x0 = p.container.x;
        p.container.x += 550;
        p.vx = 0;
        p.vy = 0;
        watch(p, x0);
      });
    };
    hook();
  });
}

// Popup log: the 'YOU ARE IT' checks read the HUD popup AFTER the swap banner
// poll resolves, and the zone-label popup (updateProximity, 240 px radius) can
// legitimately land in between — showHudPopup is last-wins with a 2.4 s fade
// (js/hud.js). An observed run had 'DINER' overwrite 'YOU ARE IT' 2 ms later:
// the Boulder's car chased the spinning IT proxy (its self-push against the
// remote box runs every frame for a non-charge ability) into the label radius.
// Hook the global popup entry point and keep a timestamped log instead — the
// assertions then check the popup FIRED for the right tab (strict: it must
// fire, and never on the wrong tab), not that no later popup replaced it.
async function armPopupLog(page) {
  await page.evaluate(() => {
    window.__popupLog = [];
    const orig = window.showHudPopup;
    window.showHudPopup = (hud, msg) => {
      if (window.__popupLog.length < 64) {
        window.__popupLog.push({ msg: String(msg), t: Math.round(performance.now()) });
      }
      return orig(hud, msg);
    };
  });
}

// Every popup the tab has shown, oldest first: [{ msg, t }].
async function popupLog(page) {
  return page.evaluate(() => window.__popupLog || []);
}

test('tag probe: menu start, banner, hit swap, no proximity tag, Boulder exemption, clean stop', async ({ page, context }) => {
  const rival = await context.newPage();
  const errors = [];
  for (const [tag, p] of [['host', page], ['rival', rival]]) {
    p.on('pageerror', (e) => errors.push(`${tag} pageerror: ${e.message}`));
    p.on('console', (m) => {
      if (m.type() === 'error' && !m.text().includes('favicon')) errors.push(`${tag} console: ${m.text()}`);
    });
  }

  // ---- join both tabs (staggered: two handshakes at once flake) ----
  await joinGame(page, 'TagHost');
  await joinGame(rival, 'TagRival');
  await waitPlaying(page);
  await waitPlaying(rival);

  // each tab drives its own single local seat
  expect(await page.evaluate(() => window.dustValley.scene.scenes[0].locals.length)).toBe(1);
  expect(await rival.evaluate(() => window.dustValley.scene.scenes[0].locals.length)).toBe(1);

  // no mode running yet, plus the roster sanity the probe leans on
  expect(await page.evaluate(() => window.dustValley.scene.scenes[0].modeInfo)).toBeNull();
  expect(await rival.evaluate(() => window.dustValley.scene.scenes[0].modeInfo)).toBeNull();
  const roster = await page.evaluate(() => ({
    len: ROSTER.length,
    boulder: ROSTER[1] && { key: ROSTER[1].key, kind: ROSTER[1].ability.kind },
  }));
  expect(roster.len).toBe(6);
  expect(roster.boulder).toEqual({ key: 'car_boulder', kind: 'charge' });

  const host = await whoAmI(page);
  const riv = await whoAmI(rival);
  expect(host.id, 'host has a player id').toBeTruthy();
  expect(riv.id, 'rival has a player id').toBeTruthy();
  const ids = new Set([host.id, riv.id]);

  // ---- role-escape guard on both tabs (see installRoleEscape) ----
  await installRoleEscape(page);
  await installRoleEscape(rival);

  // ---- popup log on both tabs (see armPopupLog) ----
  await armPopupLog(page);
  await armPopupLog(rival);

  // ---- phase 0: start TAG through the fountain menu ----
  // Wait for world quiescence first: every tab counts as a remote on the
  // other (playerCount excludes your own seat), so === 1 means this pair is
  // the whole world and a stranger can't be picked IT at the start.
  for (const p of [page, rival]) {
    await p.waitForFunction(
      () => window.dustValley.scene.scenes[0].remotes.playerCount === 1,
      null, { timeout: 60000 },
    );
  }
  // The server gates mode requests on being parked at the plaza (130 px):
  // teleport first and let the position sync land before selecting + pressing.
  await placeCar(page, 1600, 1200);
  await page.waitForTimeout(300);
  // key 2 selects TAG in the open menu (fmSel 0 -> 1)
  await page.evaluate(() => {
    DustKeys.setVirtual(0, 'car2', true);
    DustKeys.setVirtual(0, 'car2', false);
  });
  await page.waitForTimeout(150);
  // A single E press activates the item (§6.2 — no hold any more). The panel
  // must be open first: a press that lands before it opens is drained as a
  // stale one, so wait for fmOpen, then tap.
  await page.waitForFunction(
    () => window.dustValley.scene.scenes[0].locals[0].fmOpen,
    null, { timeout: 5000 },
  );
  await page.evaluate(() => {
    DustKeys.setVirtual(0, 'interact', true);
    DustKeys.setVirtual(0, 'interact', false);
  });
  await page.waitForFunction(
    () => {
      const s = window.dustValley.scene.scenes[0];
      return !!(s.modeInfo && s.modeInfo.kind === 'tag' && s.huds[0].tagText.visible);
    },
    null, { timeout: 10000 },
  );

  for (const p of [page, rival]) {
    await p.waitForFunction(
      () => {
        const s = window.dustValley.scene.scenes[0];
        return !!(s.modeInfo && s.modeInfo.kind === 'tag' && s.huds[0].tagText.visible);
      },
      null, { timeout: 5000 },
    );
  }

  // The mode is up on both tabs with the banner seeded: both tabs agree on
  // IT, the banner names someone — with NO round timer (§6.5, the role only
  // moves on a physical hit) — and the minimap service labels are hidden.
  // IT itself may still be a stranger who joined during the start — the
  // retry loop below fixes that before any mechanic is exercised.
  const started = await Promise.all([hudState(page), hudState(rival)]);
  expect(started[1].tagIt, 'both tabs agree on IT').toBe(started[0].tagIt);
  for (const st of started) {
    expect(st.tagVisible).toBe(true);
    expect(st.tagText).toMatch(/^IT — /);
    expect(st.tagText, 'no round timer on the banner').not.toMatch(/·/);
    expect(st.mapGasVisible, 'minimap service labels hide for tag').toBe(false);
  }

  // ownership retry: a late joiner can take IT (random over all joined
  // players), so stop and re-start directly from the plaza — the host never
  // left the fountain — until IT lands on one of the two probe tabs
  let it = started[0].tagIt;
  for (let attempt = 0; attempt < 5 && !ids.has(it); attempt++) {
    expect(await page.evaluate(() => {
      const l = window.dustValley.scene.scenes[0].locals[0];
      return l.net.sendMode('stop', null);
    }), 'the stop request went out').toBe(true);
    for (const p of [page, rival]) {
      await p.waitForFunction(
        () => window.dustValley.scene.scenes[0].modeInfo === null,
        null, { timeout: 5000 },
      );
    }
    expect(await page.evaluate(() => {
      const l = window.dustValley.scene.scenes[0].locals[0];
      return l.net.sendMode('start', 'tag');
    }), 'the re-start request went out').toBe(true);
    for (const p of [page, rival]) {
      await p.waitForFunction(
        () => {
          const s = window.dustValley.scene.scenes[0];
          return !!(s.modeInfo && s.modeInfo.kind === 'tag' && s.huds[0].tagText.visible);
        },
        null, { timeout: 5000 },
      );
    }
    it = (await hudState(page)).tagIt;
  }
  expect(ids.has(it), 'IT lands on one of the two probe tabs').toBe(true);

  // ---- phase 1: proximity alone does nothing, a real hit swaps IT ----
  // Park the pair 40 px apart on the west field — inside the OLD 60 px tag
  // radius but outside the car footprints (22 x 36 px boxes, 11 px wide for
  // Blaze). The old sustained-contact rule would have flipped the role here;
  // the hit-only rule must not, and with no round timer nothing forces a reset
  // either.
  const start = await hudState(page);
  const itTab = start.tagIt === host.id ? page : rival;
  const runTab = start.tagIt === host.id ? rival : page;
  const itId = start.tagIt;
  const runId = itId === host.id ? riv.id : host.id;
  const runName = (itId === host.id ? riv : host).name;

  await placeCar(itTab, 700, 1000);
  await placeCar(runTab, 740, 1000);

  // well past the old 0.15 s contact window: proximity must not tag
  await page.waitForTimeout(1500);
  for (const p of [page, rival]) {
    const st = await hudState(p);
    expect(st.tagIt, '40 px proximity does not tag').toBe(itId);
  }

  // now bring the two cars together: 18 px apart overlaps the 22 px-wide
  // boxes, resolve_contacts records the hit and _tick_tag arbitrates the swap
  await placeCar(runTab, 718, 1000);

  // the swap lands on both tabs; wait for the banner to catch up too
  for (const p of [itTab, runTab]) {
    await p.waitForFunction(
      ({ id, name }) => {
        const s = window.dustValley.scene.scenes[0];
        const hud = s.huds[0];
        return s.tagIt === id && hud.tagText.visible &&
               hud.tagText.text.includes(name.toUpperCase());
      },
      { id: runId, name: runName }, { timeout: 5000, polling: 50 },
    );
  }

  // the new IT gets the 'YOU ARE IT' popup; the old IT never does. Checked
  // against the popup log, not the live HUD text: showHudPopup is last-wins
  // and a zone-label popup can legitimately overwrite the text between the
  // swap and this read (see armPopupLog). 'YOU ARE IT' fires only from
  // onNetTagged for the new IT, so the log is unambiguous.
  const after = await Promise.all([hudState(runTab), hudState(itTab)]);
  const runLog = await popupLog(runTab);
  const itLog = await popupLog(itTab);
  expect(runLog.some((e) => e.msg === 'YOU ARE IT'),
    'the new IT is told (popup log: ' + JSON.stringify(runLog) + ')').toBe(true);
  expect(itLog.some((e) => e.msg === 'YOU ARE IT'),
    'the old IT is not told (popup log: ' + JSON.stringify(itLog) + ')').toBe(false);
  expect(after[0].mapGasVisible, 'minimap stays hidden through the mode').toBe(false);

  // the banner carries no timer any more (§6.5)
  expect(after[0].tagText, 'no round timer on the banner').not.toMatch(/·/);

  // ---- phase 2: the Boulder exemption ----
  // The non-IT tab drives a Boulder to the mechanic (key 2) and raises the
  // `ab` flag with a 3 s no-motion burst (a real CHARGE pins the throttle and
  // would drive the car out of the collision). resolve_contacts refuses to
  // record a hit on a charging Boulder runner: no swap through the window,
  // and the swap lands on the next collision after the flag drops.
  const curItId = (await hudState(page)).tagIt;
  const boulderTab = curItId === host.id ? rival : page;
  const itTab2 = curItId === host.id ? page : rival;
  const boulderId = curItId === host.id ? riv.id : host.id;
  const boulderName = (curItId === host.id ? riv : host).name;

  // car switch at the mechanic (the shop gate)
  await boulderTab.evaluate(() => {
    const l = window.dustValley.scene.scenes[0].locals[0];
    const p = l.player;
    p.container.x = INTERACT.mechanic.x;
    p.container.y = INTERACT.mechanic.y;
    p.vx = 0;
    p.vy = 0;
  });
  await boulderTab.waitForTimeout(200); // settle: nearMech && speed <= 45
  await boulderTab.evaluate(() => {
    DustKeys.setVirtual(0, 'car2', true);
    DustKeys.setVirtual(0, 'car2', false);
  });
  await boulderTab.waitForTimeout(250);
  const sel2 = await boulderTab.evaluate(() => {
    const l = window.dustValley.scene.scenes[0].locals[0];
    return { current: l.current, texture: l.player.sprite.texture.key };
  });
  expect(sel2).toEqual({ current: 1, texture: 'car_boulder' });

  // the server must see car_boulder before the exemption means anything
  await itTab2.waitForFunction(
    (want) => {
      const row = window.dustValley.scene.scenes[0].remotes.row(want);
      return !!(row && row.car === 'car_boulder');
    },
    boulderId, { timeout: 15000 },
  );

  // swap the ability to a no-motion kind for the window, then press: the
  // server sees `ab` before the cars come together (press first, park second)
  await boulderTab.evaluate(() => {
    const l = window.dustValley.scene.scenes[0].locals[0];
    const car = l.roster[l.current];
    if (!window.__origAbility) window.__origAbility = car.ability;
    car.ability = Object.assign({}, window.__origAbility, { kind: 'silk', dur: 3 });
    const p = l.player;
    p.abilityCd = 0;
    p.abilityActive = 0;
    DustKeys.setVirtual(0, 'ability', true);
    DustKeys.setVirtual(0, 'ability', false);
  });
  await itTab2.waitForFunction(
    (want) => {
      const row = window.dustValley.scene.scenes[0].remotes.row(want);
      return !!(row && row.ab === 1);
    },
    boulderId, { timeout: 3000 },
  );

  // park the pair 18 px apart inside the ab window: a real overlap, but the
  // charging Boulder runner is untaggable, so resolve_contacts records nothing
  await placeCar(itTab2, 700, 1000);
  await placeCar(boulderTab, 718, 1000);

  // hold: IT stays IT through the whole ab window
  await boulderTab.waitForTimeout(1200);
  for (const p of [page, rival]) {
    expect((await hudState(p)).tagIt, 'exemption holds IT off').toBe(curItId);
  }

  // the flag expires on its own; the overlap was pushed apart while `ab` was
  // up, so bring the pair back together — the next collision lands the swap.
  // Generous timeout: the window is dur:3 GAME seconds, and headless pages
  // simulate at ~30-50% real time, so it takes 6-11 s of wall time to expire.
  await itTab2.waitForFunction(
    (want) => {
      const row = window.dustValley.scene.scenes[0].remotes.row(want);
      return !!(row && row.ab === 0);
    },
    boulderId, { timeout: 20000 },
  );
  // Arm the guard's re-shove: if the swap landed before this re-pair (the
  // push-apart during the ab window never fully separated the pair — the
  // server only shoves the non-charging car a few px per tick), the re-park's
  // placeCar would revert the escape shove. The guard re-shoves any return
  // to the pre-shove x while armed. Only itTab2 arms: the OTHER tab was also
  // shoved in phase 1 and the test legitimately re-parks it at 718 here as
  // the Boulder — a blanket re-shove would drag the Boulder off the pair.
  await itTab2.evaluate(() => { window.__escArm = true; });
  await placeCar(itTab2, 700, 1000);
  await placeCar(boulderTab, 718, 1000);
  for (const p of [itTab2, boulderTab]) {
    await p.waitForFunction(
      ({ id, name }) => {
        const s = window.dustValley.scene.scenes[0];
        const hud = s.huds[0];
        return s.tagIt === id && hud.tagText.text.includes(name.toUpperCase());
      },
      { id: boulderId, name: boulderName }, { timeout: 6000, polling: 50 },
    );
  }
  // Boulder-takes-the-role via the popup log (see armPopupLog): boulderTab
  // never held the role before this swap, so its only 'YOU ARE IT' entry can
  // be from the landing one. itTab2 was told in phase 1 and must not be told
  // again when it loses the role here — exactly one entry, ever.
  const bLog = await popupLog(boulderTab);
  const iLog = await popupLog(itTab2);
  expect(bLog.some((e) => e.msg === 'YOU ARE IT'),
    'the Boulder takes the role (popup log: ' + JSON.stringify(bLog) + ')').toBe(true);
  expect(iLog.filter((e) => e.msg === 'YOU ARE IT').length,
    'the old IT is not re-told (popup log: ' + JSON.stringify(iLog) + ')').toBe(1);

  // no flip-back: the escaped car is far clear of the collision now
  await itTab2.waitForTimeout(600);
  expect((await hudState(itTab2)).tagIt, 'no reverse swap').toBe(boulderId);
  const esc = await itTab2.evaluate(() => {
    const l = window.dustValley.scene.scenes[0].locals[0];
    return Math.hypot(l.player.container.x - 718, l.player.container.y - 1000);
  });
  expect(esc, 'the old IT was shoved clear of the collision').toBeGreaterThan(400);

  // ---- phase 3: STOP ends the mode cleanly ----
  // sendMode carries the same server-side fountain gate as the menu press:
  // park at the plaza, let the position sync land, then stop.
  await placeCar(page, 1600, 1200);
  await page.waitForTimeout(300);
  const sent = await page.evaluate(() => {
    const l = window.dustValley.scene.scenes[0].locals[0];
    return l.net.sendMode('stop', null);
  });
  expect(sent, 'the stop request went out from the plaza').toBe(true);

  for (const p of [page, rival]) {
    await p.waitForFunction(
      () => {
        const s = window.dustValley.scene.scenes[0];
        return s.modeInfo === null && s.tagIt === null && !s.huds[0].tagText.visible;
      },
      null, { timeout: 5000 },
    );
  }
  for (const p of [page, rival]) {
    const st = await hudState(p);
    expect(st.tagVisible, 'banner hides after modeEnd').toBe(false);
    if (st.mapGasVisible !== null) {
      expect(st.mapGasVisible, 'minimap labels return').toBe(true);
    }
  }

  expect(errors).toEqual([]);
});