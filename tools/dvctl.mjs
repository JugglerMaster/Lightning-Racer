// tools/dvctl.mjs
// Human-usable CLI over the /api/debug/* surface (MCP-DEBUG-PLAN.md). Same
// calls the dvdebug MCP adapter makes; thin on purpose — every rule (token
// auth, dry_run default, reason requirement, env gates, redaction) lives in
// race_debug.py on the server, never re-implemented here. The HTTP helper is
// exported so tools/mcp-debug-server.mjs can reuse it verbatim.
//
// Usage:  node tools/dvctl.mjs rooms
//         node tools/dvctl.mjs view dust-valley
//         node tools/dvctl.mjs diagnose dust-valley p1
//         node tools/dvctl.mjs events dust-valley --kind inputs --limit 50
//         node tools/dvctl.mjs act unstuck --room dust-valley --player p1 \
//             --reason "wedged at the G2 post"                 # dry-run
//         node tools/dvctl.mjs act unstuck --room dust-valley --player p1 \
//             --reason "..." --apply --key inc-001             # needs DV_DEBUG_WRITE=1
//         node tools/dvctl.mjs capture dust-valley p1 "stuck at G2" [--ping ping-abc123]
//         node tools/dvctl.mjs draft inc-20261217-...          # markdown only
//         node tools/dvctl.mjs file inc-20261217-... --confirm # GitHub (DV_DEBUG_REPORT=1)
//         node tools/dvctl.mjs local-report inc-20261217-...   # reports/ + BUGS.md stub
//         node tools/dvctl.mjs pings [--room dust-valley] [--limit 20]
//         node tools/dvctl.mjs ping-evidence dust-valley ping-abc123 [--limit 500]
//         node tools/dvctl.mjs ping-delete dust-valley ping-abc123
//
// Env: DV_DEBUG_URL (default http://127.0.0.1:8000 — the server's default
// port), DV_DEBUG_TOKEN (required; the server prints its generated token at
// boot). The token never appears in output.
//
// Exit codes: 0 ok, 1 usage/network/server error.

import { pathToFileURL } from 'node:url';

export const BASE =
  (process.env.DV_DEBUG_URL || 'http://127.0.0.1:8000').replace(/\/+$/, '');
export const TOKEN = process.env.DV_DEBUG_TOKEN;

export function fail(message) {
  throw new Error(message);
}

// ------------------------------------------------------------------ arg parse

function parseArgs(argv) {
  const positional = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--') { positional.push(...argv.slice(i + 1)); break; }
    if (a.startsWith('--')) {
      const name = a.slice(2);
      const next = argv[i + 1];
      const BOOLEAN = new Set(['confirm', 'apply', 'help']);
      if (BOOLEAN.has(name)) {
        flags[name] = true;
      } else {
        if (next === undefined || next.startsWith('--')) {
          fail(`--${name} needs a value`);
        }
        flags[name] = next;
        i++;
      }
    } else {
      positional.push(a);
    }
  }
  return { positional, flags };
}

// ------------------------------------------------------------------ HTTP

export async function api(method, path, { query, body } = {}) {
  if (!TOKEN) {
    fail('DV_DEBUG_TOKEN is not set (the game server prints its debug token at boot)');
  }
  const url = new URL(path, BASE);
  for (const [key, value] of Object.entries(query || {})) {
    if (value !== undefined && value !== null) url.searchParams.set(key, String(value));
  }
  let res;
  try {
    res = await fetch(url, {
      method,
      headers: {
        Authorization: `Bearer ${TOKEN}`,
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(15000),
    });
  } catch (error) {
    fail(`cannot reach ${BASE} — ` +
         `${error.cause ? error.cause.code || error.message : error.message}`);
  }
  const text = await res.text();
  let data;
  try { data = text ? JSON.parse(text) : null; } catch { data = { raw: text.slice(0, 400) }; }
  if (!res.ok) {
    const detail = (data && (data.error || data.message)) || `HTTP ${res.status}`;
    fail(`${res.status}: ${detail}`);
  }
  return data;
}

function out(data) {
  console.log(JSON.stringify(data, null, 2));
}

function num(value, name) {
  const n = Number(value);
  if (!Number.isFinite(n)) fail(`--${name} needs a number (got ${JSON.stringify(value)})`);
  return n;
}

// ------------------------------------------------------------------ commands

async function cmdRooms() {
  out(await api('GET', '/api/debug/rooms'));
}

async function cmdView(pos, flags) {
  const room = pos[0];
  if (!room) fail('view needs a room id (e.g. dust-valley)');
  out(await api('GET', '/api/debug/room', {
    query: { room, player: flags.player, include: flags.include },
  }));
}

async function cmdDiagnose(pos) {
  const [room, player] = pos;
  if (!room || !player) fail('diagnose needs <room> <player>');
  out(await api('GET', '/api/debug/diagnose', { query: { room, player } }));
}

async function cmdEvents(pos, flags) {
  const room = pos[0];
  if (!room) fail('events needs a room id');
  const data = await api('GET', '/api/debug/events', {
    query: { room, kind: flags.kind, player: flags.player },
  });
  const limit = flags.limit === undefined ? data.rows.length : num(flags.limit, 'limit');
  out({ ...data, rows: data.rows.slice(-Math.max(1, limit)) });
}

async function cmdAct(pos, flags) {
  let command;
  if (flags.json) {
    try { command = JSON.parse(flags.json); } catch { fail('--json is not valid JSON'); }
  } else {
    const kind = pos[0];
    if (!kind) fail('act needs a kind or --json');
    command = { kind, room: flags.room, reason: flags.reason };
    if (flags.player !== undefined) command.player = flags.player;
    if (flags.strategy !== undefined) command.strategy = flags.strategy;
    if (flags.gauge !== undefined) command.gauge = flags.gauge;
    if (flags.value !== undefined) command.value = num(flags.value, 'value');
    if (flags.mode !== undefined) command.mode = flags.mode;
    if (flags.pct !== undefined) command.pct = num(flags.pct, 'pct');
    if (flags.action !== undefined) command.action = flags.action;
    if (flags['kick-reason'] !== undefined) command.kick_reason = flags['kick-reason'];
    if (flags.key !== undefined) command.key = flags.key;
    if (flags.confirm) command.confirm = true;
    if (flags.apply) command.dry_run = false; // default stays dry-run
  }
  if (!command.room) command.room = flags.room;
  out(await api('POST', '/api/debug/act', { body: command }));
}

async function cmdCapture(pos, flags) {
  const [room, player, label] = pos;
  if (!room || !player || !label) {
    fail('capture needs <room> <player> <label> [--ping ping-id]');
  }
  out(await api('POST', '/api/debug/capture', {
    body: { room, player, label, ...(flags.ping ? { ping: flags.ping } : {}) },
  }));
}

async function cmdDraft(pos, flags) {
  const incident = pos[0];
  if (!incident) fail('draft needs an incident id');
  if (flags.confirm) fail('draft never confirms — use: file <incident> --confirm');
  out(await api('POST', '/api/debug/report', { body: { incident_id: incident } }));
}

async function cmdFile(pos, flags) {
  const incident = pos[0];
  if (!incident) fail('file needs an incident id');
  if (!flags.confirm) {
    fail('publishing needs --confirm (and DV_DEBUG_REPORT=1 on the server); see: draft <incident>');
  }
  out(await api('POST', '/api/debug/report', {
    body: { incident_id: incident, confirm: true },
  }));
}

async function cmdLocalReport(pos) {
  const incident = pos[0];
  if (!incident) fail('local-report needs an incident id');
  out(await api('POST', '/api/debug/local-report', { body: { incident_id: incident } }));
}

async function cmdPings(pos, flags) {
  out(await api('GET', '/api/debug/pings', {
    query: { room: pos[0] || flags.room, limit: flags.limit },
  }));
}

async function cmdPingEvidence(pos, flags) {
  const [room, ping] = pos;
  if (!room || !ping) fail('ping-evidence needs <room> <ping-id>');
  out(await api('GET', '/api/debug/ping-evidence', {
    query: { room, ping, limit: flags.limit },
  }));
}

async function cmdPingDelete(pos) {
  const [room, ping] = pos;
  if (!room || !ping) fail('ping-delete needs <room> <ping-id>');
  out(await api('POST', '/api/debug/ping-delete', { body: { room, ping } }));
}

const COMMANDS = {
  rooms: cmdRooms,
  view: cmdView,
  diagnose: cmdDiagnose,
  events: cmdEvents,
  act: cmdAct,
  capture: cmdCapture,
  draft: cmdDraft,
  file: cmdFile,
  'local-report': cmdLocalReport,
  pings: cmdPings,
  'ping-evidence': cmdPingEvidence,
  'ping-delete': cmdPingDelete,
};

// ------------------------------------------------------------------ main

const HELP = `dvctl — the /api/debug/* CLI (MCP-DEBUG-PLAN.md)

Usage: node tools/dvctl.mjs <command> [args] [--flags]

  rooms                                    list live rooms
  view <room> [--player ID] [--include a,b,c]
  diagnose <room> <player>                 ranked stuck diagnosis
  events <room> [--kind events|inputs|ticks] [--player ID] [--limit N]
  act <kind> [--room R] [--player P] --reason "..." [kind flags]
      --strategy road|grid|service   --gauge fuel|damage|boost --value 0..1
      --mode manual|assist|kid|race|tag|dance
      --pct 10..200                    --action start|stop|restart
      --kick-reason TEXT               --key KEY (idempotency)
      --confirm                        --apply (needs DV_DEBUG_WRITE=1)
      --json '{...}'                   (whole command object instead of flags)
  capture <room> <player> <label> [--ping ping-id]
  draft <incident-id>                     markdown draft only
  file <incident-id> --confirm            publish via gh (DV_DEBUG_REPORT=1)
  local-report <incident-id>              file into reports/ + BUGS.md stub
  pings [--room R] [--limit N]            marshal-flagged spots
  ping-evidence <room> <ping-id> [--limit N]
  ping-delete <room> <ping-id>            drop a resolved ping + its evidence

Env: DV_DEBUG_URL (default http://127.0.0.1:8000), DV_DEBUG_TOKEN (required).`;

async function main() {
  const argv = process.argv.slice(2);
  if (argv.length === 0 || argv[0] === '--help' || argv[0] === '-h') {
    console.log(HELP);
    return;
  }
  const name = argv[0];
  const fn = COMMANDS[name];
  if (!fn) fail(`unknown command ${JSON.stringify(name)} — try --help`);
  const { positional, flags } = parseArgs(argv.slice(1));
  if (flags.help) { console.log(HELP); return; }
  await fn(positional, flags);
}

// Only run when invoked directly — tools/mcp-debug-server.mjs imports api().
if (process.argv[1] &&
    import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(`dvctl: ${error.message}`);
    process.exit(1);
  });
}
