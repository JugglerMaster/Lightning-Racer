// tests/dedicated-server.js — spin up a private server.py on its own port.
//
// Probes that need a private world run against their own server.py instance:
// cannon and tag assert world isolation (a stranger tab could intercept a
// cannon shell or be picked IT in tag — on the shared suite server (:8124)
// other tests' pages are legitimate strangers, so the isolation wait
// (remotes.playerCount === 1) can never succeed while they run), and gust's
// surge measurement needs a world without fuel-errand traffic (the fuel
// probe's aidev hook drains every AI car on the shared server). Hence a
// dedicated instance per probe.
//
// Reuse rule: a probe spawned WITHOUT env may reuse a healthy Dust Valley
// server already answering on the port (an orphan from a crashed previous
// run — same convention as playwright's reuseExistingServer). A probe spawned
// WITH env does not: the orphan keeps whatever env it was born with, so an
// env-dependent probe (gust's ADMIN_PASSWORD, a private COURSES_DIR, …) would
// silently talk to a server that never got it — server.py then generates a
// random admin password (server.py:1981-1989) and the probe's login
// ack-wait times out with no distinct failure signal (the exact gust failure
// this rule prevents). Env-bearing spawns kill the port owner first; if the
// port survives the kill, that's a loud throw, not a mystery timeout.
const { spawn, execSync } = require('child_process');
const net = require('net');
const path = require('path');

// Python interpreter: tools/*.py shebang python3; Windows names it python.
// Override with $PYTHON if neither name is on PATH.
const PY = process.env.PYTHON || (process.platform === 'win32' ? 'python' : 'python3');

const ROOT = path.join(__dirname, '..');
const MARKER = '<title>Dust Valley</title>';

function portOpen(port) {
  return new Promise((resolve) => {
    const s = net.connect({ port, host: '127.0.0.1' });
    s.setTimeout(500);
    s.on('connect', () => { s.destroy(); resolve(true); });
    s.on('error', () => resolve(false));
    s.on('timeout', () => { s.destroy(); resolve(false); });
  });
}

// Best-effort kill of whatever listens on the port (the same PowerShell
// incantation the laps/solo probes carry as local copies — exported here so
// env-dependent probes don't have to remember their own kill block).
async function killPortOwner(port) {
  try {
    if (process.platform === 'win32') {
      execSync(
        `powershell -NoProfile -Command "Get-NetTCPConnection -State Listen -LocalPort ${port} -ErrorAction Stop | ForEach-Object { Stop-Process -Id $_.OwningProcess -Force -ErrorAction SilentlyContinue }"`,
        { stdio: 'ignore' },
      );
    } else {
      execSync(`fuser -k ${port}/tcp`, { stdio: 'ignore' });
    }
  } catch { /* nothing listening — the common case */ }
  for (let i = 0; i < 40 && (await portOpen(port)); i++) {
    await new Promise((r) => setTimeout(r, 250));
  }
}

async function isDustValley(port) {
  try {
    // '/' is the routed page (there is no /index.html route — see the
    // `index` handler in server.py)
    const res = await fetch(`http://127.0.0.1:${port}/`,
      { signal: AbortSignal.timeout(2000) });
    if (!res.ok) return false;
    return (await res.text()).includes(MARKER);
  } catch {
    return false;
  }
}

// Returns { base, proc }. proc is null when an existing healthy server was
// reused — that path is env-less spawns only. `env` is an optional extra
// environment for a freshly spawned server (e.g. the admin probe's
// ADMIN_PASSWORD); env-bearing spawns own their port: the owner is killed
// first so the spawn is guaranteed fresh, and a port that survives the kill
// throws instead of serving a server with the wrong birth env.
async function startDedicatedServer(port, env) {
  if (env) {
    await killPortOwner(port);
    if (await isDustValley(port)) {
      throw new Error(
        `port ${port} is held by a server that survived the kill — ` +
        `an env-dependent probe cannot safely reuse it`);
    }
  } else if (await isDustValley(port)) {
    return { base: `http://127.0.0.1:${port}`, proc: null };
  }
  const proc = spawn(PY, ['server.py', '--port', String(port)], {
    cwd: ROOT,
    stdio: 'ignore',
    windowsHide: true,
    // DUSTVALLEY_FORCE_CANVAS: same test-only Canvas2D forcing as the suite
    // server (playwright.config.js webServer.env) — private worlds need it
    // too, or their pages render at SwiftShader's ~12 fps.
    env: Object.assign({}, process.env,
      { DUSTVALLEY_FORCE_CANVAS: '1' }, env || {}),
  });
  // swallow spawn/exit errors — the readiness poll below reports failures
  proc.on('error', () => {});
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    if (await isDustValley(port)) {
      return { base: `http://127.0.0.1:${port}`, proc };
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  proc.kill();
  throw new Error(`dedicated server did not come up on port ${port}`);
}

function stopDedicatedServer(server) {
  if (server && server.proc && !server.proc.killed) server.proc.kill();
}

module.exports = { startDedicatedServer, stopDedicatedServer, killPortOwner };
