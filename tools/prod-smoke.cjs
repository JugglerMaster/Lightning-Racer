// tools/prod-smoke.cjs — live smoke for a running multiplayer server.
//
// Runs against :8000 by default (override with PROD_SMOKE_BASE) and reads the
// admin password from ADMIN_PASSWORD (the server takes it from the same env
// var; it is set at user level on the dev box). Joins ONE headless tab,
// admin-slows the AI, rams it and asserts the live contracts:
//   - ping-1cb022: ramming AI traffic raises its damage and the hit relay
//     carries traffic:true (so the client can show/paint the hit)
//   - cars v2: the room's rolled AI scheme keys ride the snapshot, all four
//     cars are present and every key resolves to a baked sprite (no texture
//     warnings)
//   - ping-9e4f33: the rammed seat hurts too — own damage climbs off the
//     traffic:true relay (the server lands the player-side crash; the
//     client-only crash() is overwritten by the next snapshot)
//   - ping-9e4f33 follow-up: the hit must be FELT, not just counted — the
//     crunch sound + particle burst ride the client's crash(), which every
//     online hit used to skip (onNetWelcome's 0.6 s spawn grace was
//     decremented only by the offline updatePlayer, so the cooldown gate
//     blocked crash() forever; remote.js now decays it per frame)
// It restores the AI pace and leaves either way. Run: node tools/prod-smoke.cjs
const { chromium } = require('playwright');

const BASE = process.env.PROD_SMOKE_BASE || 'http://localhost:8000';
const PW = process.env.ADMIN_PASSWORD;
// The eight baked AI scheme keys (js/car-sprites.js): canonical = scheme A,
// _<label> = scheme B. A room rolls one per car at room start.
const AI_KEYS = new Set([
  'ai_comet', 'ai_comet_soot',
  'ai_boulder', 'ai_boulder_dust',
  'ai_mosey', 'ai_mosey_moss',
  'ai_ridge', 'ai_ridge_scout',
]);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  if (!PW) {
    console.error('ADMIN_PASSWORD is not set — the server needs it too; export it first');
    process.exit(1);
  }
  const fails = [];
  const textureWarnings = [];
  let paceRestored = false;
  const browser = await chromium.launch({ headless: true });
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  page.on('pageerror', (e) => console.log('pageerror:', e.message));
  page.on('console', (msg) => {
    const t = msg.text();
    if (/not found in TextureManager/i.test(t)) textureWarnings.push(t);
    else if (/texture|not found/i.test(t)) console.log('console:', t);
  });
  try {
    await page.goto(BASE + '/');
    await page.fill('#nameInput', 'ProdSmoke');
    await page.click('#joinBtn');
    await page.waitForFunction(
      () => window.dustValley && window.dustValley.scene && window.dustValley.scene.scenes.length > 0,
      null, { timeout: 20000 },
    );
    await page.waitForFunction(
      () => {
        const s = window.dustValley.scene.scenes[0];
        return !!(s && s.locals && s.locals.length && s.locals[0].net && s.locals[0].net.joined
          && s.locals[0].net.playerId);
      },
      null, { timeout: 20000 },
    );
    console.log('joined:', await page.evaluate(
      () => window.dustValley.scene.scenes[0].locals[0].net.playerId));

    // admin login + observers. sendRaw returns false when the socket isn't
    // OPEN (the client auto-reconnects 1.8 s after a drop) — a false here
    // means the server dropped us mid-handshake, which would otherwise
    // surface as an opaque login timeout.
    const loginSent = await page.evaluate((pw) => {
      window.__acks = []; window.__ai = {}; window.__hits = [];
      window.DustNet.on('admin-message', (m) => window.__acks.push(m));
      // hit-FX instrumentation: the crunch sound + the crash burst are the
      // only client-side feedback of a landed hit (the gauges are the
      // server's) — count both so a silent hit reads as a failure
      window.__fx = { audio: 0, burst: 0 };
      if (window.DustAudio) {
        const origCrash = window.DustAudio.crash.bind(window.DustAudio);
        window.DustAudio.crash = (...a) => { window.__fx.audio++; return origCrash(...a); };
      }
      const scFx = window.dustValley.scene.scenes[0];
      if (scFx.crashBurst) {
        const origBurst = scFx.crashBurst.emitParticleAt.bind(scFx.crashBurst);
        scFx.crashBurst.emitParticleAt = (...a) => { window.__fx.burst++; return origBurst(...a); };
      }
      return window.DustNet.sendRaw({ t: 'admin_login', password: pw });
    }, PW);
    if (!loginSent) fails.push('admin_login could not be sent — socket not open (server dropped the connection?)');
    await page.waitForFunction(
      () => window.__acks.some((a) => a.t === 'admin_ack' && a.action === 'login'),
      null, { timeout: 8000 },
    );
    const slowed = await page.evaluate(() => {
      window.DustNet.on('snapshot', (m) => {
        for (const a of m.ai || []) window.__ai[a.id] = a;
      });
      window.DustNet.on('hit', (m) => window.__hits.push(m));
      return window.DustNet.sendRaw({ t: 'admin', cmd: 'ai_speed', pct: 10 });
    });
    if (!slowed) fails.push('ai_speed 10% could not be sent — socket not open');
    await sleep(1500);
    // cars v2: the room rolls one AI scheme per car at room start; the rolled
    // keys must ride the snapshot and resolve to baked textures
    const keys = await page.evaluate(() => Object.values(window.__ai).map((a) => a.key));
    console.log('AI keys:', JSON.stringify(keys));
    if (keys.length !== 4) fails.push(`expected 4 AI cars in the snapshot, saw ${keys.length}`);
    for (const k of keys) {
      if (!AI_KEYS.has(k)) fails.push(`AI key "${k}" is not one of the baked scheme keys`);
    }

    // deterministic ram: the marshal teleport accepts heading + speed and
    // seeds the sim car's velocity (server.py _sim_warp), so park the player
    // just behind an AI facing it and kick it in at 400 px/s. That guarantees
    // the OBB overlap and a closing speed far over the 80 px/s hit threshold
    // no matter how the AI is patrolling — throttle-from-rest was flaky (the
    // AI turns and the player can stall short of a real hit).
    let ramOk = false;
    let before = null;
    for (let attempt = 0; attempt < 6 && !ramOk; attempt++) {
      const box = await page.evaluate(
        () => window.dustValley.scene.scenes[0].remotes.aiBoxes()[0] || null);
      if (!box) { await sleep(800); continue; }
      const fx = Math.sin(box.heading), fy = -Math.cos(box.heading);
      const id = await page.evaluate(
        () => window.dustValley.scene.scenes[0].locals[0].net.playerId);
      before = await page.evaluate(() => {
        const l = window.dustValley.scene.scenes[0].locals[0];
        return { ai: { ...window.__ai }, own: l.roster[l.current].damage };
      });
      await page.evaluate(() => { window.__hits.length = 0; });
      await page.evaluate(() => window.DustKeys.setVirtualAxis(0, 'throttleY', 1));
      await page.evaluate(({ id, x, y, h }) => {
        window.DustNet.sendRaw({
          t: 'admin', cmd: 'teleport', target: id, x, y, heading: h, speed: 400,
        });
      }, { id, x: box.x - fx * 110, y: box.y - fy * 110, h: box.heading });
      await sleep(1300);
      ramOk = await page.evaluate(() => window.__hits.some((h) => h.traffic === true));
    }
    if (!ramOk) {
      fails.push('no AI car could be reached for the ram');
    } else {
      await page.evaluate(() => window.DustKeys.setVirtualAxis(0, 'throttleY', 0));
      const after = await page.evaluate(() => ({
        ai: { ...window.__ai }, hits: window.__hits.slice(),
      }));
      let climbed = 0;
      for (const id of Object.keys(before.ai)) {
        const d0 = before.ai[id].damage, d1 = after.ai[id] ? after.ai[id].damage : null;
        if (d1 !== null && d1 > d0) {
          climbed++;
          console.log(`AI ${id}: damage ${d0.toFixed(3)} -> ${d1.toFixed(3)}`);
        }
      }
      const relays = after.hits.filter((h) => h.traffic === true);
      console.log('hit relays:', after.hits.length, 'traffic relays:', relays.length,
        'payloads:', JSON.stringify(after.hits.slice(-2)));
      const ownAfter = await page.evaluate(() => {
        const l = window.dustValley.scene.scenes[0].locals[0];
        return l.roster[l.current].damage;
      });
      console.log(`own damage: ${before.own.toFixed(3)} -> ${ownAfter.toFixed(3)}`);
      if (climbed === 0) fails.push('no AI damage climbed from the ram (ping-1cb022 regression?)');
      if (relays.length === 0) fails.push('no hit relay carried traffic:true (ping-1cb022 regression?)');
      // ping-9e4f33: the struck seat must hurt too. The server lands the
      // player-side crash (the sim owns the gauges — a client-only crash()
      // is overwritten by the next snapshot), so a traffic:true relay with
      // a flat own-damage bar is the bug, not a pass.
      if (ownAfter <= before.own) fails.push('own damage did not climb from the traffic ram (ping-9e4f33 regression?)');
      // ping-9e4f33 follow-up: the hit must carry its sound + burst. Both
      // ride the client's crash(), gated on player.crashCooldown — online
      // that timer was armed at join (0.6 s) and never decremented (the
      // offline updatePlayer owns the decrement), so crash() returned at
      // the gate on every hit: silent hits, no particles, no shake.
      const fx = await page.evaluate(() => ({
        audio: window.__fx.audio, burst: window.__fx.burst,
        cooldown: window.dustValley.scene.scenes[0].locals[0].player.crashCooldown,
      }));
      console.log(`hit fx: crunch sound x${fx.audio}, burst x${fx.burst}, crashCooldown ${fx.cooldown.toFixed(3)}`);
      if (fx.audio === 0) fails.push('no crunch sound on the traffic ram (crash() gated — ping-9e4f33 follow-up)');
      if (fx.burst === 0) fails.push('no crash particle burst on the traffic ram (crash() gated — ping-9e4f33 follow-up)');
      // 0.46 sits between the two possible values: crash() sets 0.45 (the
      // fix let it run and it decayed toward 0), the stuck join grace is
      // 0.6 (the bug — crash() never got past the gate to re-set it)
      if (fx.cooldown > 0.46) fails.push(`crashCooldown stuck at ${fx.cooldown.toFixed(3)} — online decay never ran`);
    }
    // restore the production AI pace (the finally block retries on failure)
    const restored = await page.evaluate(
      () => window.DustNet.sendRaw({ t: 'admin', cmd: 'ai_speed', pct: 80 }));
    if (!restored) fails.push('AI pace restore (80%) could not be sent — room left at 10%');
    await sleep(300);
    paceRestored = true;
  } finally {
    if (!paceRestored) {
      try {
        await page.evaluate(() => window.DustNet.sendRaw({ t: 'admin', cmd: 'ai_speed', pct: 80 }));
        console.log('restored the AI pace after a failure');
      } catch { /* the page may already be gone */ }
    }
    await browser.close();
  }
  for (const t of textureWarnings) fails.push('texture warning: ' + t);
  if (fails.length) {
    console.error('FAIL:');
    for (const f of fails) console.error('  - ' + f);
    process.exit(1);
  }
  console.log('PASS: schemes rolled + baked, ram damage climbs, traffic:true relays, hit fx live, no texture warnings');
}

main().catch((e) => { console.error(e); process.exit(1); });
