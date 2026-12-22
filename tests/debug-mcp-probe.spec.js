// tests/debug-mcp-probe.spec.js — MCP-DEBUG-PLAN.md scenarios 1-7 against
// four PRIVATE server.py instances, each born with its own debug-gate env:
//
//   :8256  all gates open   DV_DEBUG_WRITE=1 + DV_DEBUG_REPORT=1, gh
//                          redirected to the fake (DV_GH_BIN), report sinks
//                          redirected to a temp dir, short ping watch
//                          (DV_PING_WATCH_S=4)
//   :8257  token generated  DV_DEBUG_TOKEN unset — the boot must print it
//   :8258  token disabled   DV_DEBUG_TOKEN="" — every route answers 403
//   :8259  gates closed     token only: previews work, applies and gh
//                          filing refuse
//
// The servers are spawned directly (child_process), never via
// startDedicatedServer: that helper reuses a healthy orphan already on the
// port, and an orphan keeps the env it was born with — fatal for a probe
// whose whole point is env-sensitive gate behaviour.
//
// The fake gh (race_debug's DV_GH_BIN override) logs every invocation, so
// the filing path is exercised without ever near a real issue — the real gh
// IS installed on this box and issues #1-#4 were filed by accident before
// this guard existed. A PATH-prepended fake is NOT enough on Windows: the
// loader tries every PATHEXT extension across all PATH dirs, so an installed
// gh.exe beats a fake gh.cmd wherever the fake sits — hence the override.
const { test, expect, chromium } = require('@playwright/test');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

// Python interpreter: tools/*.py shebang python3; Windows names it python.
// Override with $PYTHON if neither name is on PATH.
const PY = process.env.PYTHON || (process.platform === 'win32' ? 'python' : 'python3');

const REPO = path.resolve(__dirname, '..');
test.setTimeout(300_000);

const ADMIN_PASSWORD = 'debug-probe-admin';
const ROOM = 'dust-valley';
const PORTS = { allGates: 8256, generated: 8257, disabled: 8258, closed: 8259 };
const TOKEN_ALL = 'probe-allgates-token';
const TOKEN_CLOSED = 'probe-closed-token';

// Debug env keys this probe owns — wiped from every spawned server's env so
// a stray export in the shell can't leak into (or mask) a gate under test.
const DEBUG_ENV_KEYS = [
  'DV_DEBUG_TOKEN', 'DV_DEBUG_WRITE', 'DV_DEBUG_REPORT', 'DV_DEBUG_ALLOW_LAN',
  'DV_INCIDENTS_DIR', 'DV_REPORTS_DIR', 'DV_BUGS_FILE', 'DV_GH_BIN',
  'DV_PING_WATCH_S', 'DV_PING_RADIUS',
];

function cleanEnv(extra = {}) {
  const env = { ...process.env };
  // case-insensitive: Windows may carry these keys in any casing
  for (const key of Object.keys(env)) {
    if (DEBUG_ENV_KEYS.includes(key.toUpperCase())) delete env[key];
  }
  return { ...env, DUSTVALLEY_FORCE_CANVAS: '1', ADMIN_PASSWORD, ...extra };
}

// ---- server plumbing ----------------------------------------------------

function spawnServer(port, extraEnv = {}) {
  const env = cleanEnv(extraEnv);
  const child = spawn(PY, ['server.py', '--port', String(port)], {
    cwd: REPO, env, stdio: ['ignore', 'pipe', 'pipe'],
  });
  const state = { child, port, stdout: '', stderr: '', exit: null,
    spawnError: null };
  child.stdout.on('data', (d) => { state.stdout += d; });
  child.stderr.on('data', (d) => { state.stderr += d; });
  child.on('exit', (code) => { state.exit = code; });
  child.on('error', (err) => { state.spawnError = err; });
  return state;
}

async function waitReady(state, timeoutMs = 30_000) {
  const { port } = state;
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (state.spawnError) {
      throw new Error(`server on :${port} failed to spawn: ${state.spawnError}`);
    }
    try {
      const res = await fetch(`http://127.0.0.1:${port}/`);
      if (res.status < 500) return;
    } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`server on :${port} did not come up` +
    (state.stderr ? `; stderr: ${state.stderr.slice(-400)}` : ''));
}

async function stopServer(state) {
  if (!state || state.exit !== null) return;
  state.child.kill('SIGTERM');
  await new Promise((resolve) => {
    const timer = setTimeout(() => state.child.kill('SIGKILL'), 5000);
    state.child.once('exit', () => { clearTimeout(timer); resolve(); });
  });
}

// ---- HTTP helper ----------------------------------------------------------

async function api(port, method, p, { token = TOKEN_ALL, query, body } = {}) {
  const url = new URL(`http://127.0.0.1:${port}${p}`);
  for (const [k, v] of Object.entries(query || {})) {
    if (v !== undefined && v !== null) url.searchParams.set(k, String(v));
  }
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(url, {
    method, headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let json = null;
  try { json = await res.json(); } catch { /* non-JSON body */ }
  return { status: res.status, json };
}

// The room-scoped view answers with the SINGULAR "room" key (the "rooms"
// list stays empty when a room filter is given) — see race_debug.view().
async function roomEntry(port, token = TOKEN_ALL) {
  const res = await api(port, 'GET', '/api/debug/room',
    { token, query: { room: ROOM } });
  expect(res.status).toBe(200);
  expect(res.json.room, `room view for ${ROOM}`).toBeTruthy();
  return res.json.room;
}

async function waitFor(pred, fn, timeoutMs = 30_000, intervalMs = 500,
                      what = 'condition') {
  const deadline = Date.now() + timeoutMs;
  let last;
  while (Date.now() < deadline) {
    last = await fn();
    if (pred(last)) return last;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  throw new Error(`${what} not met within ${timeoutMs}ms; last: ` +
    `${JSON.stringify(last).slice(0, 300)}`);
}

// ---- fake gh ---------------------------------------------------------------

// The log only exists once the fake gh has been invoked at least once.
async function ghLogLines() {
  return fsp.readFile(fakeGh.log, 'utf8')
    .then((t) => t.split('\n').filter(Boolean))
    .catch(() => []);
}

async function makeFakeGh(dir) {
  const ghDir = path.join(dir, 'fake-gh');
  await fsp.mkdir(ghDir, { recursive: true });
  const log = path.join(dir, 'gh-calls.log');
  // race_debug spawns gh with no shell, so the fake must be a directly
  // executable format and race_debug must be told where it lives (DV_GH_BIN):
  // a PATH-prepended fake loses to an installed gh.exe on Windows, because
  // the loader tries every PATHEXT extension across ALL PATH dirs before it
  // settles on one match.
  if (process.platform === 'win32') {
    const bin = path.join(ghDir, 'gh.cmd');
    // cmd.exe shim with the same contract as the /bin/sh script below: one
    // log line per invocation, a fake issue URL on stdout.
    await fsp.writeFile(bin,
      '@echo off\r\n' +
      `echo %*>>"${log}"\r\n` +
      'echo https://github.com/probe/fake/issues/1\r\n');
    return { dir: ghDir, log, bin };
  }
  const bin = path.join(ghDir, 'gh');
  await fsp.writeFile(bin,
    `#!/bin/sh\nprintf '%s\\n' "$*" >> ${JSON.stringify(log)}\n` +
    'echo https://github.com/probe/fake/issues/1\n',
    { mode: 0o755 });
  return { dir: ghDir, log, bin };
}

// ---- MCP stdio client -------------------------------------------------------

class McpClient {
  constructor(child) {
    this.child = child;
    this.buf = '';
    this.pending = new Map();
    this.seq = 0;
    child.stderr.resume(); // discard — logs, not protocol
    child.stdout.on('data', (chunk) => {
      this.buf += chunk;
      let nl;
      while ((nl = this.buf.indexOf('\n')) >= 0) {
        const line = this.buf.slice(0, nl).trim();
        this.buf = this.buf.slice(nl + 1);
        if (!line) continue;
        let msg;
        try { msg = JSON.parse(line); } catch { continue; }
        if (msg.id !== undefined && this.pending.has(msg.id)) {
          const { resolve, reject } = this.pending.get(msg.id);
          this.pending.delete(msg.id);
          if (msg.error) reject(new Error(msg.error.message));
          else resolve(msg.result);
        }
      }
    });
  }

  async call(method, params, timeoutMs = 15_000) {
    const id = ++this.seq;
    const promise = new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`MCP ${method} timed out`));
      }, timeoutMs);
      this.pending.set(id, {
        resolve: (r) => { clearTimeout(timer); resolve(r); },
        reject: (e) => { clearTimeout(timer); reject(e); },
      });
    });
    this.child.stdin.write(JSON.stringify(
      { jsonrpc: '2.0', id, method, params: params || {} }) + '\n');
    return promise;
  }

  dispose() { try { this.child.kill('SIGKILL'); } catch { /* gone */ } }
}

function spawnMcp(port, extraEnv = {}) {
  const child = spawn(process.execPath,
    [path.join(REPO, 'tools', 'mcp-debug-server.mjs')], {
      cwd: REPO,
      env: cleanEnv({
        DV_DEBUG_URL: `http://127.0.0.1:${port}`,
        DV_DEBUG_TOKEN: TOKEN_ALL,
        ...extraEnv,
      }),
      stdio: ['pipe', 'pipe', 'pipe'],
    });
  return new McpClient(child);
}

function runDvctl(args, extraEnv = {}) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath,
      [path.join(REPO, 'tools', 'dvctl.mjs'), ...args], {
        cwd: REPO,
        env: cleanEnv({
          DV_DEBUG_URL: `http://127.0.0.1:${PORTS.allGates}`,
          DV_DEBUG_TOKEN: TOKEN_ALL,
          ...extraEnv,
        }),
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    let out = '';
    let err = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; });
    child.on('close', (code) => resolve({ code, out, err }));
  });
}

// ---- browser helpers (cannon-probe patterns) ---------------------------------

async function joinGame(page, base, name) {
  await page.goto(base + '/');
  await page.fill('#nameInput', name);
  await page.click('#joinBtn');
  await page.waitForFunction(
    () => window.dustValley && window.dustValley.scene &&
      window.dustValley.scene.scenes.length > 0,
    null, { timeout: 20000 },
  );
  await page.waitForFunction(
    () => {
      const s = window.dustValley.scene.scenes[0];
      return !!(s && s.locals && s.locals.length && s.locals[0].net &&
        s.locals[0].net.joined);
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

// The local seat's settled world spot + id (the server's truth as this tab
// renders it: online, the container position is interpolated server state).
async function settleLocal(page) {
  // reset the retention window first: a retained stationary span from an
  // earlier settle would pass on the first poll and record the pre-move
  // spot instead of waiting for a fresh >=250 ms still window
  await page.evaluate(() => { window.__settleHist = []; });
  await page.waitForFunction(() => {
    const p = window.dustValley.scene.scenes[0].locals[0].player;
    const h = (window.__settleHist = window.__settleHist || []);
    const now = performance.now();
    h.push({ x: p.container.x, y: p.container.y, t: now });
    while (h.length > 2 && h[0].t < now - 500) h.shift();
    const a = h[0], b = h[h.length - 1];
    return Math.hypot(b.x - a.x, b.y - a.y) < 1 && b.t - a.t >= 250;
  }, null, { timeout: 15000 });
  return page.evaluate(() => {
    const l = window.dustValley.scene.scenes[0].locals[0];
    const p = l.player;
    return { x: p.container.x, y: p.container.y, id: l.net.playerId };
  });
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

// One marshal command + the single ack/error it draws back.
async function adminCmd(page, msg) {
  await page.evaluate((m) => {
    window.__cmdBase = window.__acks.length;
    window.DustNet.sendRaw(m);
  }, msg);
  await page.waitForFunction(
    () => window.__acks.length > window.__cmdBase,
    null, { timeout: 8000 },
  );
  return page.evaluate(() => window.__acks[window.__cmdBase]);
}

async function adminTeleport(page, targetId, x, y) {
  await page.evaluate(({ targetId, x, y }) => {
    window.__cmdBase = window.__acks.length;
    window.DustNet.sendRaw({
      t: 'admin', cmd: 'teleport', target: targetId, x, y,
    });
  }, { targetId, x, y });
  // the ack proves the marshal processed the command; a rejection would
  // otherwise leave the car parked and the next settle would silently
  // measure the old spot (scan past any apply/note first — see cannon)
  await page.waitForFunction(
    () => window.__acks.slice(window.__cmdBase).some((a) => a.t === 'admin_error'
      || (a.t === 'admin_ack' && a.action === 'teleport')),
    null, { timeout: 8000 },
  );
  const reply = await page.evaluate(() => window.__acks.slice(window.__cmdBase).find(
    (a) => a.t === 'admin_error' || (a.t === 'admin_ack' && a.action === 'teleport'),
  ));
  if (reply.t === 'admin_error') {
    throw new Error('admin teleport rejected: ' + String(reply.message));
  }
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

// ---- fixtures ----------------------------------------------------------------

let tmp;
let fakeGh;
let paths;
const servers = {};
let browser;
let page;   // the marshal/admin tab on :8256
let pageB;  // a joined tab on :8259 so the closed server has a room
let playerId;

test.beforeAll(async () => {
  tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'dvdebug-probe-'));
  fakeGh = await makeFakeGh(tmp);
  paths = {
    incidents: path.join(tmp, 'incidents'),
    reports: path.join(tmp, 'reports'),
    bugs: path.join(tmp, 'BUGS.md'),
  };
  const bugsSrc = path.join(REPO, 'BUGS.md');
  if (fs.existsSync(bugsSrc)) fs.copyFileSync(bugsSrc, paths.bugs);
  else fs.writeFileSync(paths.bugs, '# Bugs\n\n## Open\n\n(none)\n');

  // :8257 — no DV_DEBUG_TOKEN at all: the boot generates + prints one
  servers.generated = spawnServer(PORTS.generated);
  // :8258 — blank token disables the whole surface
  servers.disabled = spawnServer(PORTS.disabled, { DV_DEBUG_TOKEN: '' });
  // :8259 — token only, no WRITE/REPORT; its own temp sinks so any capture
  // it performs can't touch the repo either
  servers.closed = spawnServer(PORTS.closed, {
    DV_DEBUG_TOKEN: TOKEN_CLOSED,
    DV_INCIDENTS_DIR: path.join(tmp, 'incidents-closed'),
    DV_REPORTS_DIR: path.join(tmp, 'reports-closed'),
    DV_BUGS_FILE: path.join(tmp, 'BUGS-closed.md'),
  });
  // :8256 — every gate open, gh redirected to the fake, short ping watch
  servers.allGates = spawnServer(PORTS.allGates, {
    DV_DEBUG_TOKEN: TOKEN_ALL,
    DV_DEBUG_WRITE: '1',
    DV_DEBUG_REPORT: '1',
    DV_INCIDENTS_DIR: paths.incidents,
    DV_REPORTS_DIR: paths.reports,
    DV_BUGS_FILE: paths.bugs,
    DV_GH_BIN: fakeGh.bin,
    DV_PING_WATCH_S: '4',
    DV_PING_RADIUS: '400',
  });

  await Promise.all(Object.values(servers).map((s) => waitReady(s)));

  browser = await chromium.launch();
  page = await browser.newPage();
  await joinGame(page, `http://127.0.0.1:${PORTS.allGates}`, 'DebugProbeAdmin');
  await waitPlaying(page);
  playerId = await page.evaluate(
    () => window.dustValley.scene.scenes[0].locals[0].net.playerId,
  );
  await adminLogin(page);

  // :8259 needs a joined tab too: rooms only exist after a first join, and
  // the act-route resolves the room BEFORE the write gate — without a room
  // the closed server answers 404 and the gate itself is unobservable.
  pageB = await browser.newPage();
  await joinGame(pageB, `http://127.0.0.1:${PORTS.closed}`, 'DebugProbeClosed');
  await waitPlaying(pageB);
});

test.afterAll(async () => {
  if (browser) await browser.close();
  // The servers' stdout/stderr is the only window into route/gate behaviour;
  // overwrite the previous run's dump so a failing run can be post-mortemed
  // without re-running (best-effort diagnostics).
  const logDir = path.join(os.tmpdir(), 'dvdebug-probe-logs');
  try {
    await fsp.mkdir(logDir, { recursive: true });
    for (const [name, state] of Object.entries(servers)) {
      const text = `=== ${name} :${state.port} exit=${state.exit}` +
        ` spawnError=${state.spawnError} ===\n` +
        `--- stdout ---\n${state.stdout}\n` +
        `--- stderr ---\n${state.stderr}\n`;
      await fsp.writeFile(path.join(logDir, `${name}.log`), text, 'utf8');
    }
  } catch { /* diagnostics are best-effort */ }
  for (const state of Object.values(servers)) await stopServer(state);
  if (tmp) await fsp.rm(tmp, { recursive: true, force: true });
});

// ---- scenario 1: auth ------------------------------------------------------

test('auth: the boot-generated token guards every route (401/401/200)', async () => {
  const token = (servers.generated.stdout.match(/debug token:\s+(\S+)/) || [])[1];
  expect(token, 'a generated token is printed at boot').toBeTruthy();

  const noTok = await api(PORTS.generated, 'GET', '/api/debug/rooms',
    { token: null });
  expect(noTok.status).toBe(401);
  const wrong = await api(PORTS.generated, 'GET', '/api/debug/rooms',
    { token: 'not-the-token' });
  expect(wrong.status).toBe(401);
  const ok = await api(PORTS.generated, 'GET', '/api/debug/rooms', { token });
  expect(ok.status).toBe(200);
  expect(ok.json.ok).toBe(true);
  expect(ok.json.rooms).toEqual([]); // nobody has joined this private server

  // every GET route rejects the two bad ways identically
  for (const p of ['/api/debug/rooms', '/api/debug/room?room=x',
    '/api/debug/diagnose', '/api/debug/events', '/api/debug/pings',
    '/api/debug/ping-evidence']) {
    expect((await api(PORTS.generated, 'GET', p, { token: null })).status,
      `GET ${p} without a token`).toBe(401);
    expect((await api(PORTS.generated, 'GET', p,
      { token: 'not-the-token' })).status, `GET ${p} with a wrong token`).toBe(401);
  }
  // and the POST routes too
  for (const p of ['/api/debug/act', '/api/debug/capture',
    '/api/debug/report', '/api/debug/local-report']) {
    expect((await api(PORTS.generated, 'POST', p,
      { token: null, body: {} })).status, `POST ${p} without a token`).toBe(401);
  }
});

test('auth: a blank DV_DEBUG_TOKEN disables the whole surface (403)', async () => {
  const getPaths = ['/api/debug/rooms', '/api/debug/room?room=dust-valley',
    '/api/debug/diagnose', '/api/debug/events', '/api/debug/pings',
    '/api/debug/ping-evidence'];
  for (const p of getPaths) {
    const res = await api(PORTS.disabled, 'GET', p, { token: 'guessed-token' });
    expect(res.status, `GET ${p}`).toBe(403);
    expect(res.json.error).toContain('disabled');
  }
  for (const p of ['/api/debug/act', '/api/debug/capture',
    '/api/debug/report', '/api/debug/local-report']) {
    const res = await api(PORTS.disabled, 'POST', p,
      { token: 'guessed-token', body: {} });
    expect(res.status, `POST ${p}`).toBe(403);
  }
});

// ---- scenario 6 (server half): gate behaviour on a token-only server --------

test('gates closed: previews work; applies and gh filing refuse', async () => {
  const closedB = { token: TOKEN_CLOSED };
  const bodyBase = { room: ROOM, player: 'p-someone', reason: 'probe' };

  // the draft path is a READ tool: reachable with token auth alone, and it
  // only 404s because no incident exists (no env gate involved)
  const draft = await api(PORTS.closed, 'POST', '/api/debug/report',
    { ...closedB, body: { incident_id: 'inc-nope' } });
  expect(draft.status).toBe(404);
  expect(draft.json.error).toContain('no incident');

  // confirm is checked BEFORE the write gate (ordering is the point)
  const kick = await api(PORTS.closed, 'POST', '/api/debug/act',
    { ...closedB, body: { ...bodyBase, kind: 'kick', dry_run: false } });
  expect(kick.status).toBe(400);
  expect(kick.json.error).toContain('confirm');

  // with confirm past, the write gate still refuses the apply
  const apply = await api(PORTS.closed, 'POST', '/api/debug/act',
    { ...closedB, body: { ...bodyBase, kind: 'kick', dry_run: false,
      confirm: true } });
  expect(apply.status).toBe(400);
  expect(apply.json.error).toContain('DV_DEBUG_WRITE');

  // a dry-run preview needs neither gate — but it resolves the room first,
  // so it must find :8259's room (the joined pageB proves the room exists)
  const preview = await api(PORTS.closed, 'POST', '/api/debug/act',
    { ...closedB, body: { ...bodyBase, kind: 'unstuck',
      player: (await roomEntry(PORTS.closed, TOKEN_CLOSED)).players[0].id } });
  expect(preview.status).toBe(200);
  expect(preview.json.ok).toBe(true);
  expect(preview.json.dry_run).toBe(true);

  // gh filing refuses on the report gate even with confirm
  const file = await api(PORTS.closed, 'POST', '/api/debug/report',
    { ...closedB, body: { incident_id: 'inc-nope', confirm: true } });
  expect(file.status).toBe(400);
  expect(file.json.error).toContain('DV_DEBUG_REPORT');
});

// ---- scenario 2: the authoritative view -------------------------------------

test('the debug view is the server\'s truth and matches the client render', async () => {
  const settled = await settleLocal(page);
  const entry = await roomEntry(PORTS.allGates);
  expect(entry.id).toBe(ROOM);
  const row = entry.players.find((r) => r.id === settled.id);
  expect(row, 'the server sees this tab as a joined player').toBeTruthy();
  expect(row.name).toBe('DebugProbeAdmin');
  expect(Math.hypot(row.x - settled.x, row.y - settled.y),
    'server x/y and the rendered container agree').toBeLessThan(10);
  expect(row.gate).toBeDefined();
  expect(row.lap).toBeDefined();

  // the room list agrees about population
  const rooms = await api(PORTS.allGates, 'GET', '/api/debug/rooms');
  const listed = rooms.json.rooms.find((r) => r.id === ROOM);
  expect(listed.players).toBe(1);
  expect(listed.mode, 'free-roam before any mode test').toBeNull();
});

// ---- scenario 2 (plan): no_input ranks first --------------------------------

test('no_input ranks first and reads as a network problem', async () => {
  // freeze the client's input stream the way a dead connection would: the
  // frame loop keeps running, but nothing reaches the server
  await page.evaluate(() => {
    window.__origSendInput = window.DustNet.sendInput;
    window.DustNet.sendInput = () => {};
  });
  try {
    await page.waitForTimeout(2600); // STALE_INPUT_S = 2.0
    const res = await api(PORTS.allGates, 'GET', '/api/debug/diagnose',
      { query: { room: ROOM, player: playerId } });
    expect(res.status).toBe(200);
    expect(res.json.ok).toBe(true);
    expect(res.json.reasons.length, 'a diagnosis is always returned')
      .toBeGreaterThan(0);
    expect(res.json.reasons[0].reason,
      'no_input outranks everything else').toBe('no_input');
    expect(res.json.primary).toBe('no_input');
    expect(JSON.stringify(res.json.hints)).toContain('network problem');
  } finally {
    await page.evaluate(() => {
      window.DustNet.sendInput = window.__origSendInput;
    });
  }

  // inputs flowing again clears it
  await page.waitForTimeout(400);
  const after = await api(PORTS.allGates, 'GET', '/api/debug/diagnose',
    { query: { room: ROOM, player: playerId } });
  expect(after.json.reasons.some((r) => r.reason === 'no_input'),
    'a live input stream clears no_input').toBe(false);
});

// ---- scenario 3: stuck -> diagnose -> preview -> apply ----------------------

test('wall-stuck car: diagnosis, dry-run preview, applied recovery, idempotent replay', async () => {
  // Park hard against the NW corner: the server clamps teleports to
  // wall+radius, so the car settles wall-adjacent with no overlap — no
  // collision push-out to upset the geometry, whatever the exact constants.
  await adminTeleport(page, playerId, 1, 1);
  const corner = await settleLocal(page);

  const diag = await api(PORTS.allGates, 'GET', '/api/debug/diagnose',
    { query: { room: ROOM, player: playerId } });
  const reasons = diag.json.reasons.map((r) => r.reason);
  expect(reasons, 'the wall corner reads as wall contact')
    .toContain('wall_contact');

  // dry-run previews nothing (the default when dry_run is omitted)
  const dry = await api(PORTS.allGates, 'POST', '/api/debug/act',
    { body: { kind: 'unstuck', room: ROOM, player: playerId,
      reason: 'probe: wall corner', key: 'probe-unstuck-1' } });
  expect(dry.status).toBe(200);
  expect(dry.json.ok).toBe(true);
  expect(dry.json.dry_run).toBe(true);
  expect(dry.json.preview_ok).toBe(true);
  expect(dry.json.dest).toBeTruthy();
  const still = await roomEntry(PORTS.allGates);
  const stillRow = still.players.find((r) => r.id === playerId);
  expect(Math.hypot(stillRow.x - corner.x, stillRow.y - corner.y),
    'the preview moved nothing').toBeLessThan(10);

  // apply: needs DV_DEBUG_WRITE=1 (:8256 has it)
  const applied = await api(PORTS.allGates, 'POST', '/api/debug/act',
    { body: { kind: 'unstuck', room: ROOM, player: playerId,
      reason: 'probe: wall corner', key: 'probe-unstuck-1',
      dry_run: false } });
  expect(applied.status).toBe(200);
  expect(applied.json.ok).toBe(true);
  expect(applied.json.race_fields_unchanged,
    'recovery never touches race fields').toBe(true);

  // the car actually moved off the corner, and the client interpolates there
  await page.waitForFunction(
    (target) => {
      const p = window.dustValley.scene.scenes[0].locals[0].player;
      return Math.hypot(p.container.x - target.x,
        p.container.y - target.y) < 15;
    },
    dry.json.dest, { timeout: 8000 },
  );
  const moved = await settleLocal(page);
  expect(Math.hypot(moved.x - corner.x, moved.y - corner.y),
    'the car left the corner').toBeGreaterThan(50);

  // idempotent replay: the same key replays the first applied result
  const replay = await api(PORTS.allGates, 'POST', '/api/debug/act',
    { body: { kind: 'unstuck', room: ROOM, player: playerId,
      reason: 'probe: wall corner replay', key: 'probe-unstuck-1',
      dry_run: false } });
  expect(replay.status).toBe(200);
  expect(replay.json.idempotent).toBe(true);
  expect(replay.json.race_fields_unchanged).toBe(true);
});

// ---- scenario 4: race-aware recovery ----------------------------------------

test('race-aware recovery: race fields preserved, confirm gates hold', async () => {
  const rival = await browser.newPage();
  await joinGame(rival, `http://127.0.0.1:${PORTS.allGates}`, 'DebugProbeRival');
  await waitPlaying(rival);
  const rivalId = await rival.evaluate(
    () => window.dustValley.scene.scenes[0].locals[0].net.playerId,
  );

  const act = (body) => api(PORTS.allGates, 'POST', '/api/debug/act',
    { body: { room: ROOM, player: playerId, reason: 'probe: race', ...body } });

  // race start without confirm refuses
  const noConfirm = await act({ kind: 'control_mode', action: 'start',
    mode: 'race', dry_run: false });
  expect(noConfirm.status).toBe(400);
  expect(noConfirm.json.error).toContain('confirm');
  expect((await roomEntry(PORTS.allGates)).mode,
    'the refusal changed nothing').toBeFalsy();

  // the preview path needs no confirm
  const preview = await act({ kind: 'control_mode', action: 'start',
    mode: 'race', dry_run: true });
  expect(preview.status).toBe(200);
  expect(preview.json.dry_run).toBe(true);

  // apply with confirm: the race starts
  const started = await act({ kind: 'control_mode', action: 'start',
    mode: 'race', dry_run: false, confirm: true });
  expect(started.status).toBe(200);
  expect(started.json.ok).toBe(true);
  // §60: the race stages an EMPTY grid — both seats press E during the stage
  // window to enroll (the real-player path; pre-§60 conscription enrolled them
  // automatically). The enrollment answers re-broadcast the slot list, which
  // arms each seat's convoy; the cars drive to their grid slots and the stage
  // advances on arrival (or its 20 s deadline).
  await waitFor((e) => e.mode === 'race' && e.phase === 'stage',
    () => roomEntry(PORTS.allGates), 10_000, 200, 'the race to stage');
  await pressE(page);
  await pressE(rival);
  await waitFor((e) => e.mode === 'race' && e.phase === 'racing',
    () => roomEntry(PORTS.allGates), 40_000, 500, 'the race to go live');

  // recover mid-race: road strategy, fields preserved, no false gate credit
  const before = (await roomEntry(PORTS.allGates))
    .players.find((r) => r.id === playerId);
  const rec = await act({ kind: 'unstuck', dry_run: false });
  expect(rec.status).toBe(200);
  expect(rec.json.ok).toBe(true);
  expect(rec.json.race_fields_unchanged).toBe(true);
  const after = (await roomEntry(PORTS.allGates))
    .players.find((r) => r.id === playerId);
  expect(after.gate, 'no false gate credit from a recovery').toBe(before.gate);
  expect(after.lap).toBe(before.lap);
  expect(after.pos).toBe(before.pos);
  expect(after.fin).toBe(before.fin);

  // re-gridding DURING a live race is disruptive: it needs confirm too
  const grid = await act({ kind: 'unstuck', strategy: 'grid', dry_run: false });
  expect(grid.status).toBe(400);
  expect(grid.json.error).toContain('confirm');

  // stop needs no confirm; the room returns to free-roam
  const stopped = await act({ kind: 'control_mode', action: 'stop',
    dry_run: false });
  expect(stopped.status).toBe(200);
  expect(stopped.json.ok).toBe(true);
  await waitFor((e) => e.mode === null,
    () => roomEntry(PORTS.allGates), 15_000, 300, 'the race to stop');

  await rival.close();
});

// ---- scenario 7: the marshal ping end-to-end ---------------------------------

test('marshal ping: validation, native watch, evidence pull, repo filing, cleanup', async () => {
  // validation refusals
  const badNum = await adminCmd(page,
    { t: 'admin', cmd: 'ping', x: 'abc', y: 5 });
  expect(badNum.t).toBe('admin_error');
  expect(badNum.message).toContain('numeric');
  const badFar = await adminCmd(page,
    { t: 'admin', cmd: 'ping', x: -100, y: 5 });
  expect(badFar.message).toContain('outside the course');
  const badFar2 = await adminCmd(page,
    { t: 'admin', cmd: 'ping', x: 99999, y: 99999 });
  expect(badFar2.message).toContain('outside the course');

  // a valid ping right where the car sits: the ping ITSELF opens the watch —
  // no agent has to ask for recording
  const settled = await settleLocal(page);
  const ack = await adminCmd(page, {
    t: 'admin', cmd: 'ping', x: settled.x, y: settled.y,
    note: 'probe: car parked here',
  });
  expect(ack.t).toBe('admin_ack');
  expect(ack.action).toBe('ping');
  expect(ack.id).toMatch(/^ping-[0-9a-f]{6}$/);
  expect(ack.watch_s).toBeCloseTo(4); // DV_PING_WATCH_S

  // the watch accrues with nobody connected: the parked car lands a row per
  // tick inside the radius
  await page.waitForTimeout(1200);
  const list = await api(PORTS.allGates, 'GET', '/api/debug/pings',
    { query: { room: ROOM } });
  expect(list.status).toBe(200);
  const row = list.json.pings.find((p) => p.id === ack.id);
  expect(row, 'the ping is listed').toBeTruthy();
  expect(row.rows, 'the watch is accruing rows').toBeGreaterThan(0);
  expect(['active', 'complete']).toContain(row.state);

  // the full evidence pull: record + pre-snapshot + watch rows
  const ev = await api(PORTS.allGates, 'GET', '/api/debug/ping-evidence',
    { query: { room: ROOM, ping: ack.id } });
  expect(ev.status).toBe(200);
  expect(ev.json.ok).toBe(true);
  expect(ev.json.ping.id).toBe(ack.id);
  expect(ev.json.ping.note).toContain('probe');
  expect(ev.json.ping.pre, 'the pre-snapshot rode the ping itself')
    .toBeTruthy();
  expect(ev.json.ping.watch.length).toBeGreaterThan(0);
  expect(ev.json.ping.watch.every((w) => {
    const a = w.actor;
    return a && Math.hypot(a.x - ack.x, a.y - ack.y) <= 405;
  }), 'every watch row is an actor inside the radius').toBe(true);

  // a note longer than NOTE_MAX is capped, not rejected
  const longAck = await adminCmd(page, {
    t: 'admin', cmd: 'ping', x: settled.x, y: settled.y,
    note: 'x'.repeat(300),
  });
  const longEv = await api(PORTS.allGates, 'GET', '/api/debug/ping-evidence',
    { query: { room: ROOM, ping: longAck.id } });
  expect(longEv.json.ping.note).toHaveLength(200);

  // capture embeds the ping's evidence; the incident is redacted
  const cap = await api(PORTS.allGates, 'POST', '/api/debug/capture',
    { body: { room: ROOM, player: playerId,
      label: 'probe: parked-car ping', ping: ack.id } });
  expect(cap.status).toBe(200);
  const incidentId = cap.json.incident_id;
  expect(incidentId).toMatch(/^inc-\d{8}-\d{6}-[0-9a-f]{6}$/);
  const incident = JSON.parse(
    await fsp.readFile(path.join(paths.incidents, `${incidentId}.json`), 'utf8'));
  expect(incident.ping.id).toBe(ack.id);
  expect(incident.ping.watch.length).toBeGreaterThan(0);
  expect(JSON.stringify(incident),
    'the debug token never rides an incident').not.toContain(TOKEN_ALL);

  // the local report files into the repo sinks automatically — no confirm,
  // no env gate — and the REAL BUGS.md is never touched
  const realBugs = path.join(REPO, 'BUGS.md');
  const bugsBefore = await fsp.readFile(realBugs, 'utf8');
  const filed = await api(PORTS.allGates, 'POST', '/api/debug/local-report',
    { body: { incident_id: incidentId } });
  expect(filed.status).toBe(200);
  expect(filed.json.ok).toBe(true);
  expect(filed.json.report.startsWith(paths.reports),
    'the report lands under DV_REPORTS_DIR').toBe(true);
  expect(fs.existsSync(filed.json.report)).toBe(true);
  const reportName = path.basename(filed.json.report);
  expect(reportName).toMatch(/^\d{8}-inc-\d{8}-\d{6}-[0-9a-f]{6}\.md$/);
  const bugsText = await fsp.readFile(paths.bugs, 'utf8');
  expect(bugsText, 'the stub links the report').toContain(reportName);
  expect(bugsText, 'the stub names the ping').toContain(ack.id);
  expect(await fsp.readFile(realBugs, 'utf8'),
    'the real BUGS.md is untouched').toBe(bugsBefore);

  // idempotent re-file: same report name -> already stubbed, no duplicate
  const again = await api(PORTS.allGates, 'POST', '/api/debug/local-report',
    { body: { incident_id: incidentId } });
  expect(again.json.ok).toBe(true);
  expect(again.json.bugs_stub).toBe('already stubbed');
  const stubCount = (bugsText.match(new RegExp(reportName, 'g')) || []).length;
  const bugsAfter = await fsp.readFile(paths.bugs, 'utf8');
  expect((bugsAfter.match(new RegExp(reportName, 'g')) || []).length,
    'the stub is not duplicated').toBe(stubCount);

  // the watch seals when its window expires
  await waitFor(
    (pings) => pings.find((p) => p.id === ack.id).state === 'complete',
    async () => (await api(PORTS.allGates, 'GET', '/api/debug/pings',
      { query: { room: ROOM } })).json.pings,
    15_000, 500, 'the ping watch to seal');

  // cleanup: a ping that is resolved (or mis-pinged) leaves the ring for
  // good — record, pre-snapshot and watch rows included
  const gone = await api(PORTS.allGates, 'POST', '/api/debug/ping-delete',
    { body: { room: ROOM, ping: ack.id } });
  expect(gone.status).toBe(200);
  expect(gone.json.ok).toBe(true);
  expect(gone.json.deleted.id).toBe(ack.id);
  const afterDelete = await api(PORTS.allGates, 'GET', '/api/debug/pings',
    { query: { room: ROOM } });
  expect(afterDelete.json.pings.find((p) => p.id === ack.id),
    'the deleted ping is gone from the list').toBeUndefined();
  expect(afterDelete.json.pings.find((p) => p.id === longAck.id),
    'other pings survive the delete').toBeTruthy();
  const goneTwice = await api(PORTS.allGates, 'POST', '/api/debug/ping-delete',
    { body: { room: ROOM, ping: ack.id } });
  expect(goneTwice.status).toBe(404);
  expect(goneTwice.json.error).toContain('unknown ping');

  // and the token never left the server through any artifact: not the filed
  // report, not the stub, not the (fake) gh invocation. The boot banner's
  // token print is the operator's retrieval path, not a leak — it is
  // asserted separately in the auth test.
  const reportText = await fsp.readFile(filed.json.report, 'utf8');
  expect(reportText, 'the report carries no token').not.toContain(TOKEN_ALL);
  expect(await ghLogLines(), 'the gh log carries no token')
    .not.toContain(TOKEN_ALL);
});

// ---- scenario 5: incidents, drafts, gh filing -------------------------------

test('incidents: draft is a read tool; publishing needs confirm + the report gate; mock gh gets --body-file', async () => {
  const cap = await api(PORTS.allGates, 'POST', '/api/debug/capture',
    { body: { room: ROOM, player: playerId, label: 'probe: gh path' } });
  expect(cap.status).toBe(200);
  const incidentId = cap.json.incident_id;

  // the draft carries build/course identity — and needs no env gate
  const draft = await api(PORTS.allGates, 'POST', '/api/debug/report',
    { body: { incident_id: incidentId } });
  expect(draft.status).toBe(200);
  expect(draft.json.ok).toBe(true);
  expect(draft.json.draft).toContain(ROOM);
  expect(draft.json.draft).toContain('Build:');
  expect(draft.json.draft).toContain('probe: gh path');
  expect(draft.json.draft, 'redacted again on the way out')
    .not.toContain(TOKEN_ALL);

  // confirm: false never files — it stays a draft
  const before = await ghLogLines();
  const noFile = await api(PORTS.allGates, 'POST', '/api/debug/report',
    { body: { incident_id: incidentId, confirm: false } });
  expect(noFile.status).toBe(200);
  expect(noFile.json.draft).toBeTruthy();
  expect(await ghLogLines(), 'confirm:false filed nothing').toEqual(before);

  // confirm: true files through gh --body-file (the fake one)
  const filed = await api(PORTS.allGates, 'POST', '/api/debug/report',
    { body: { incident_id: incidentId, confirm: true } });
  expect(filed.status).toBe(200);
  expect(filed.json.ok).toBe(true);
  const calls = await ghLogLines();
  expect(calls.length).toBe(before.length + 1);
  expect(calls[calls.length - 1]).toContain('issue create');
  expect(calls[calls.length - 1]).toContain('--body-file');
  expect(calls[calls.length - 1]).toContain(incidentId);
  expect(fs.existsSync(path.join(paths.incidents, `${incidentId}.md`)),
    'the body went through a file, never a command line').toBe(true);
});

// ---- kick: the last confirm gate ---------------------------------------------

test('kick: confirm gate holds, then the marshal can remove a player', async () => {
  const rival = await browser.newPage();
  await joinGame(rival, `http://127.0.0.1:${PORTS.allGates}`, 'DebugProbeKick');
  await waitPlaying(rival);
  const rivalId = await rival.evaluate(
    () => window.dustValley.scene.scenes[0].locals[0].net.playerId,
  );

  const kick = (extra) => api(PORTS.allGates, 'POST', '/api/debug/act',
    { body: { kind: 'kick', room: ROOM, player: rivalId,
      reason: 'probe: kick gate', ...extra } });

  const noConfirm = await kick({ dry_run: false });
  expect(noConfirm.status).toBe(400);
  expect(noConfirm.json.error).toContain('confirm');
  expect((await roomEntry(PORTS.allGates)).players.some((r) => r.id === rivalId),
    'the refusal left the player joined').toBe(true);

  const done = await kick({ dry_run: false, confirm: true });
  expect(done.status).toBe(200);
  expect(done.json.ok).toBe(true);
  await waitFor(
    (e) => !e.players.some((r) => r.id === rivalId),
    () => roomEntry(PORTS.allGates), 10_000, 300, 'the kick to land');
  await rival.close();
});

// ---- scenario 6 (client half): CLI + MCP mapping -----------------------------

test('dvctl maps onto the same routes, dry-run by default', async () => {
  const rooms = await runDvctl(['rooms']);
  expect(rooms.code, rooms.err).toBe(0);
  const parsed = JSON.parse(rooms.out);
  expect(parsed.ok).toBe(true);
  expect(parsed.rooms.some((r) => r.id === ROOM)).toBe(true);

  // act defaults to dry-run even without --apply
  const actDry = await runDvctl(['act', 'unstuck', '--room', ROOM,
    '--player', playerId, '--reason', 'cli probe']);
  expect(actDry.code, actDry.err).toBe(0);
  const actJson = JSON.parse(actDry.out);
  expect(actJson.ok).toBe(true);
  expect(actJson.dry_run).toBe(true);

  // and the CLI sees the marshal's pings
  const pings = await runDvctl(['pings', '--room', ROOM]);
  expect(pings.code, pings.err).toBe(0);
  const pingRows = JSON.parse(pings.out).pings;
  expect(pingRows.length, `raw pings output: ${pings.out}`)
    .toBeGreaterThan(0);
  expect(pingRows.some((p) => /^ping-[0-9a-f]{6}$/.test(p.id))).toBe(true);

  // and the CLI can delete one: a resolved ping leaves the ring for good
  const victim = pingRows[pingRows.length - 1];
  const del = await runDvctl(['ping-delete', ROOM, victim.id]);
  expect(del.code, del.err).toBe(0);
  expect(JSON.parse(del.out).deleted.id).toBe(victim.id);
  const after = await runDvctl(['pings', '--room', ROOM]);
  expect(after.code, after.err).toBe(0);
  expect(JSON.parse(after.out).pings.some((p) => p.id === victim.id),
    'the deleted ping is gone from the ring').toBe(false);
});

test('MCP adapter: gate-aware tool listing + JSON-RPC calls', async () => {
  const READ_TOOLS = ['list_rooms', 'get_room_state', 'diagnose_player',
    'get_recent_events', 'get_pings', 'get_ping_evidence', 'delete_ping',
    'capture_incident', 'draft_bug_report', 'file_local_report'];
  const WRITE_TOOLS = ['unstuck_player', 'set_gauge', 'repair_player',
    'refuel_player', 'request_autopilot', 'set_ai_pace', 'control_mode',
    'kick_player'];

  // no gates: reads only, and a gated tool answers as unknown
  const mcpNone = spawnMcp(PORTS.allGates);
  try {
    const init = await mcpNone.call('initialize', {
      protocolVersion: '2024-11-05', capabilities: {},
      clientInfo: { name: 'dvdebug-probe', version: '0' },
    });
    expect(init.serverInfo.name).toBe('dvdebug');

    const names = (await mcpNone.call('tools/list')).tools.map((t) => t.name);
    for (const n of READ_TOOLS) expect(names).toContain(n);
    for (const n of [...WRITE_TOOLS, 'file_bug_report']) {
      expect(names, `${n} is gated out without its env`).not.toContain(n);
    }

    const call = await mcpNone.call('tools/call', {
      name: 'diagnose_player', arguments: { room: ROOM, player: playerId },
    });
    expect(call.isError).toBeUndefined();
    const payload = JSON.parse(call.content[0].text);
    expect(payload.ok).toBe(true);
    expect(payload.player).toBe(playerId);
    // a healthy car legitimately ranks no reasons at all — what matters is
    // that the call answered with a diagnosis, not an error
    expect(Array.isArray(payload.reasons)).toBe(true);
    expect(payload.summary).toBeTruthy();

    const gated = await mcpNone.call('tools/call', {
      name: 'unstuck_player', arguments: {},
    });
    expect(gated.isError).toBe(true);
    expect(gated.content[0].text).toContain('DV_DEBUG_WRITE');
  } finally {
    mcpNone.dispose();
  }

  // DV_DEBUG_WRITE=1: write tools appear, the report tool still does not
  const mcpWrite = spawnMcp(PORTS.allGates, { DV_DEBUG_WRITE: '1' });
  try {
    const names = (await mcpWrite.call('tools/list')).tools.map((t) => t.name);
    for (const n of WRITE_TOOLS) expect(names).toContain(n);
    expect(names).not.toContain('file_bug_report');
  } finally {
    mcpWrite.dispose();
  }

  // both gates: everything listed; confirm:false still files nothing
  const mcpAll = spawnMcp(PORTS.allGates,
    { DV_DEBUG_WRITE: '1', DV_DEBUG_REPORT: '1' });
  try {
    const names = (await mcpAll.call('tools/list')).tools.map((t) => t.name);
    expect(names).toContain('file_bug_report');

    const cap = await mcpAll.call('tools/call', {
      name: 'capture_incident',
      arguments: { room: ROOM, player: playerId, label: 'probe: mcp' },
    });
    const incidentId = JSON.parse(cap.content[0].text).incident_id;

    const before = await ghLogLines();
    const draft = await mcpAll.call('tools/call', {
      name: 'file_bug_report',
      arguments: { incident_id: incidentId, confirm: false },
    });
    expect(draft.isError).toBeUndefined();
    expect(JSON.parse(draft.content[0].text).draft,
      'confirm:false stays a draft').toBeTruthy();
    expect(await ghLogLines(), 'nothing was filed').toEqual(before);

    const filed = await mcpAll.call('tools/call', {
      name: 'file_bug_report',
      arguments: { incident_id: incidentId, confirm: true },
    });
    expect(filed.isError).toBeUndefined();
    expect(JSON.parse(filed.content[0].text).ok).toBe(true);
    const calls = await ghLogLines();
    expect(calls.length).toBe(before.length + 1);
    expect(calls[calls.length - 1]).toContain('--body-file');
  } finally {
    mcpAll.dispose();
  }
});
