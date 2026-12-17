// tools/mcp-debug-server.mjs — the dvdebug MCP server (MCP-DEBUG-PLAN.md).
//
// A local stdio MCP adapter over the game server's /api/debug/* surface —
// the same calls tools/dvctl.mjs makes (shared api() helper, no second
// implementation of any rule). An adapter, never a gameplay authority: all
// truth stays in server.py + sim.py + race_debug.py.
//
// Gating (harder than permissions alone — the tools are not even listed):
//   read tools                always
//   write tools (act kinds)   only when DV_DEBUG_WRITE=1 at server start
//   file_bug_report (GitHub)  only when DV_DEBUG_REPORT=1 at server start
//   file_local_report         always (token-gated route, publishes nothing)
//   delete_ping               always (token-gated cleanup of resolved pings)
// The server side re-checks every gate on top of this (race_debug.act and
// file_bug_report), so a stale listing cannot apply anything.
//
// Env: DV_DEBUG_URL (default http://127.0.0.1:8000), DV_DEBUG_TOKEN
// (required — the game server prints its debug token at boot). Register
// with OpenCode (project-local):
//   opencode mcp add dvdebug \
//     --env DV_DEBUG_URL=http://127.0.0.1:8000 \
//     --env DV_DEBUG_TOKEN='{env:DV_DEBUG_TOKEN}' \
//     -- node tools/mcp-debug-server.mjs
//
// Everything printed here is JSON-RPC on stdout; diagnostics go to stderr
// only. Tool output is whatever the server returned — race_debug.redact()
// has already scrubbed tokens/passwords/cookies, and this file never
// echoes the bearer token.

import { api } from './dvctl.mjs';

const WRITE_ENABLED = process.env.DV_DEBUG_WRITE === '1';
const REPORT_ENABLED = process.env.DV_DEBUG_REPORT === '1';

// ------------------------------------------------------------------ helpers

function need(args, ...names) {
  for (const name of names) {
    const value = args[name];
    if (value === undefined || value === null || value === '') {
      throw new Error(`${name} is required`);
    }
  }
}

function str(value) {
  if (typeof value !== 'string') throw new Error('must be a string');
  return value;
}

// The write tools preview first: dry_run defaults to true and only
// confirm: true applies (the server additionally requires DV_DEBUG_WRITE=1
// to apply at all, and re-checks reason/key/rules).
function actCommand(args, kind, extra) {
  const apply = args.confirm === true;
  const command = {
    kind,
    room: str(args.room),
    reason: str(args.reason),
    dry_run: !apply,
    ...extra,
  };
  if (args.player !== undefined) command.player = args.player;
  if (args.key !== undefined) command.key = args.key;
  if (apply) command.confirm = true;
  return command;
}

const TOOL_DEFS = [
  // -- read tools -------------------------------------------------------
  {
    name: 'list_rooms',
    description: 'List the live race rooms (course id, name, joined players, ' +
      'max, mode/phase, AI pace). Read-only.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    gate: null,
    handler: () => api('GET', '/api/debug/rooms'),
  },
  {
    name: 'get_room_state',
    description: 'Authoritative room/player state from the server (never the ' +
      'client DOM): player rows with position, speed, terrain, gauges, race ' +
      'fields. include may name events/inputs/ticks/ai to pull ring slices.',
    inputSchema: {
      type: 'object',
      properties: {
        room: { type: 'string', description: 'course id, e.g. dust-valley' },
        player: { type: 'string', description: 'narrow to one player id' },
        include: { type: 'array', items: { type: 'string' },
                   description: 'events|inputs|ticks|ai' },
      },
      required: ['room'],
      additionalProperties: false,
    },
    gate: null,
    handler: (a) => api('GET', '/api/debug/room', {
      query: { room: str(a.room), player: a.player,
               include: Array.isArray(a.include) ? a.include.join(',') : undefined },
    }),
  },
  {
    name: 'diagnose_player',
    description: 'Ranked stuck diagnosis for one player (no_input, ' +
      'wall_contact, fuel_empty, ...): reasons, evidence, primary, summary. ' +
      'Read-only; stale input is reported as a network problem, not fixed ' +
      'by teleporting.',
    inputSchema: {
      type: 'object',
      properties: {
        room: { type: 'string' },
        player: { type: 'string' },
      },
      required: ['room', 'player'],
      additionalProperties: false,
    },
    gate: null,
    handler: (a) => api('GET', '/api/debug/diagnose', {
      query: { room: str(a.room), player: str(a.player) },
    }),
  },
  {
    name: 'get_recent_events',
    description: 'The room\'s bounded ring buffers (events/inputs/ticks, ' +
      '~10 s deep), newest last; limit takes the tail. Read-only.',
    inputSchema: {
      type: 'object',
      properties: {
        room: { type: 'string' },
        kind: { type: 'string', enum: ['events', 'inputs', 'ticks'] },
        player: { type: 'string', description: 'narrow to one seat' },
        limit: { type: 'integer', minimum: 1 },
      },
      required: ['room'],
      additionalProperties: false,
    },
    gate: null,
    handler: async (a) => {
      const data = await api('GET', '/api/debug/events', {
        query: { room: str(a.room), kind: a.kind, player: a.player },
      });
      if (a.limit !== undefined) {
        data.rows = data.rows.slice(-Math.max(1, Math.trunc(a.limit)));
      }
      return data;
    },
  },
  {
    name: 'get_pings',
    description: 'The spots a marshal flagged from the panel, newest first, ' +
      'with each watch\'s state (active/complete) and evidence row count. ' +
      'Recording starts at ping time — nothing to ask for. Read-only.',
    inputSchema: {
      type: 'object',
      properties: {
        room: { type: 'string', description: 'omit to list every room' },
        limit: { type: 'integer', minimum: 1 },
      },
      additionalProperties: false,
    },
    gate: null,
    handler: (a) => api('GET', '/api/debug/pings', {
      query: { room: a.room, limit: a.limit },
    }),
  },
  {
    name: 'get_ping_evidence',
    description: 'One marshal ping\'s full pull: record + pre-snapshot ' +
      '(nearby actors and ring slices at ping time) + the accruing watch ' +
      'rows (bounded). Read-only.',
    inputSchema: {
      type: 'object',
      properties: {
        room: { type: 'string' },
        ping: { type: 'string', description: 'ping id, e.g. ping-abc123' },
        limit: { type: 'integer', minimum: 1, description: 'watch-row tail cap' },
      },
      required: ['room', 'ping'],
      additionalProperties: false,
    },
    gate: null,
    handler: (a) => api('GET', '/api/debug/ping-evidence', {
      query: { room: str(a.room), ping: str(a.ping), limit: a.limit },
    }),
  },
  {
    name: 'delete_ping',
    description: 'Drop a resolved marshal ping — record, pre-snapshot and ' +
      'watch rows — from the room\'s ring. Cleanup once the flagged spot is ' +
      'filed/fixed (or a mis-ping is spotted). Destructive and permanent: ' +
      'the records are RAM-only, never written to disk, so once gone the ' +
      'evidence is gone. Delete only what you are done with.',
    inputSchema: {
      type: 'object',
      properties: {
        room: { type: 'string' },
        ping: { type: 'string', description: 'ping id, e.g. ping-abc123' },
      },
      required: ['room', 'ping'],
      additionalProperties: false,
    },
    gate: null,
    handler: (a) => {
      need(a, 'room', 'ping');
      return api('POST', '/api/debug/ping-delete', {
        body: { room: str(a.room), ping: str(a.ping) },
      });
    },
  },
  {
    name: 'capture_incident',
    description: 'Freeze a redacted incident bundle (build/course identity, ' +
      'authoritative state, event/input history, audit rows, log tail) under ' +
      'the server\'s incidents dir. Read-only against race state. With ping, ' +
      'the bundle embeds that marshal ping\'s evidence, so a report filed ' +
      'later carries it even if the rings moved on.',
    inputSchema: {
      type: 'object',
      properties: {
        room: { type: 'string' },
        player: { type: 'string' },
        label: { type: 'string', description: 'short incident label' },
        ping: { type: 'string', description: 'optional marshal ping id to embed' },
      },
      required: ['room', 'player', 'label'],
      additionalProperties: false,
    },
    gate: null,
    handler: (a) => api('POST', '/api/debug/capture', {
      body: { room: str(a.room), player: str(a.player), label: str(a.label),
              ...(a.ping !== undefined ? { ping: a.ping } : {}) },
    }),
  },
  {
    name: 'draft_bug_report',
    description: 'Render an incident\'s Markdown bug report (impact, ' +
      'observed vs expected, repro steps, environment, evidence). Draft ' +
      'only — publishes nothing.',
    inputSchema: {
      type: 'object',
      properties: { incident_id: { type: 'string' } },
      required: ['incident_id'],
      additionalProperties: false,
    },
    gate: null,
    handler: (a) => api('POST', '/api/debug/report', {
      body: { incident_id: str(a.incident_id) },
    }),
  },

  // -- write tools (DV_DEBUG_WRITE=1 at server start) --------------------
  {
    name: 'unstuck_player',
    description: 'Recover a stuck player through the only mutation path. ' +
      'Preview first (dry_run defaults to true); apply ONLY with ' +
      'confirm: true (server also needs DV_DEBUG_WRITE=1). strategy: road ' +
      '(default, nearest safe road point) | grid (re-grid; live race needs ' +
      'confirm) | service (gas/mech bay when diagnosis says fuel_empty or ' +
      'damage_cap). Race fields are never touched by a recovery.',
    inputSchema: {
      type: 'object',
      properties: {
        room: { type: 'string' },
        player: { type: 'string' },
        reason: { type: 'string', description: 'why — required, audited' },
        strategy: { type: 'string', enum: ['road', 'grid', 'service'] },
        confirm: { type: 'boolean', description: 'true applies; absent previews' },
        key: { type: 'string', description: 'idempotency key' },
      },
      required: ['room', 'player', 'reason'],
      additionalProperties: false,
    },
    gate: 'write',
    handler: (a) => {
      need(a, 'room', 'player', 'reason');
      return api('POST', '/api/debug/act', {
        body: actCommand(a, 'unstuck',
          a.strategy !== undefined ? { strategy: a.strategy } : {}),
      });
    },
  },
  {
    name: 'set_gauge',
    description: 'Set one authoritative gauge (fuel/damage/boost, 0..1). ' +
      'Preview first; apply only with confirm: true.',
    inputSchema: {
      type: 'object',
      properties: {
        room: { type: 'string' },
        player: { type: 'string' },
        reason: { type: 'string' },
        gauge: { type: 'string', enum: ['fuel', 'damage', 'boost'] },
        value: { type: 'number', minimum: 0, maximum: 1 },
        confirm: { type: 'boolean' },
        key: { type: 'string' },
      },
      required: ['room', 'player', 'reason', 'gauge', 'value'],
      additionalProperties: false,
    },
    gate: 'write',
    handler: (a) => {
      need(a, 'room', 'player', 'reason', 'gauge', 'value');
      return api('POST', '/api/debug/act', {
        body: actCommand(a, 'set_gauge', { gauge: a.gauge, value: a.value }),
      });
    },
  },
  {
    name: 'repair_player',
    description: 'Repair a player\'s car (damage to 0) through act. Preview ' +
      'first; apply only with confirm: true.',
    inputSchema: {
      type: 'object',
      properties: {
        room: { type: 'string' },
        player: { type: 'string' },
        reason: { type: 'string' },
        confirm: { type: 'boolean' },
        key: { type: 'string' },
      },
      required: ['room', 'player', 'reason'],
      additionalProperties: false,
    },
    gate: 'write',
    handler: (a) => {
      need(a, 'room', 'player', 'reason');
      return api('POST', '/api/debug/act', { body: actCommand(a, 'repair') });
    },
  },
  {
    name: 'refuel_player',
    description: 'Refuel a player\'s car (fuel to full) through act. Preview ' +
      'first; apply only with confirm: true.',
    inputSchema: {
      type: 'object',
      properties: {
        room: { type: 'string' },
        player: { type: 'string' },
        reason: { type: 'string' },
        confirm: { type: 'boolean' },
        key: { type: 'string' },
      },
      required: ['room', 'player', 'reason'],
      additionalProperties: false,
    },
    gate: 'write',
    handler: (a) => {
      need(a, 'room', 'player', 'reason');
      return api('POST', '/api/debug/act', { body: actCommand(a, 'refuel') });
    },
  },
  {
    name: 'request_autopilot',
    description: 'REQUEST (not set) a client-side driving mode — assist/kid ' +
      'stay input generators; the server can only ask, via a toast. Preview ' +
      'first; apply only with confirm: true.',
    inputSchema: {
      type: 'object',
      properties: {
        room: { type: 'string' },
        player: { type: 'string' },
        reason: { type: 'string' },
        mode: { type: 'string', enum: ['manual', 'assist', 'kid'] },
        confirm: { type: 'boolean' },
        key: { type: 'string' },
      },
      required: ['room', 'player', 'reason', 'mode'],
      additionalProperties: false,
    },
    gate: 'write',
    handler: (a) => {
      need(a, 'room', 'player', 'reason', 'mode');
      return api('POST', '/api/debug/act', {
        body: actCommand(a, 'request_autopilot', { mode: a.mode }),
      });
    },
  },
  {
    name: 'set_ai_pace',
    description: 'Set the room-wide AI traffic pace (10..200% of the fastest ' +
      'player car\'s top speed). Preview first; apply only with confirm: true.',
    inputSchema: {
      type: 'object',
      properties: {
        room: { type: 'string' },
        reason: { type: 'string' },
        pct: { type: 'number', minimum: 10, maximum: 200 },
        confirm: { type: 'boolean' },
        key: { type: 'string' },
      },
      required: ['room', 'reason', 'pct'],
      additionalProperties: false,
    },
    gate: 'write',
    handler: (a) => {
      need(a, 'room', 'reason', 'pct');
      return api('POST', '/api/debug/act', {
        body: actCommand(a, 'set_ai_pace', { pct: a.pct }),
      });
    },
  },
  {
    name: 'control_mode',
    description: 'Control the room\'s game mode through act: start (race/tag/' +
      'dance), stop, restart. restart and race start need confirm: true. ' +
      'Preview first; apply only with confirm: true.',
    inputSchema: {
      type: 'object',
      properties: {
        room: { type: 'string' },
        reason: { type: 'string' },
        action: { type: 'string', enum: ['start', 'stop', 'restart'] },
        mode: { type: 'string', enum: ['race', 'tag', 'dance'],
                description: 'required for start' },
        confirm: { type: 'boolean' },
        key: { type: 'string' },
      },
      required: ['room', 'reason', 'action'],
      additionalProperties: false,
    },
    gate: 'write',
    handler: (a) => {
      need(a, 'room', 'reason', 'action');
      const extra = { action: a.action };
      if (a.mode !== undefined) extra.mode = a.mode;
      return api('POST', '/api/debug/act', { body: actCommand(a, 'control_mode', extra) });
    },
  },
  {
    name: 'kick_player',
    description: 'Remove a player from the room through act. Needs ' +
      'confirm: true to apply.',
    inputSchema: {
      type: 'object',
      properties: {
        room: { type: 'string' },
        player: { type: 'string' },
        reason: { type: 'string' },
        kick_reason: { type: 'string', description: 'shown to the kicked player' },
        confirm: { type: 'boolean' },
        key: { type: 'string' },
      },
      required: ['room', 'player', 'reason'],
      additionalProperties: false,
    },
    gate: 'write',
    handler: (a) => {
      need(a, 'room', 'player', 'reason');
      const extra = {};
      if (a.kick_reason !== undefined) extra.kick_reason = a.kick_reason;
      return api('POST', '/api/debug/act', { body: actCommand(a, 'kick', extra) });
    },
  },

  // -- report tools ------------------------------------------------------
  {
    name: 'file_bug_report',
    description: 'File an incident as a GitHub issue via the gh CLI ' +
      '(--body-file, redacted output). Requires confirm: true AND the ' +
      'server\'s DV_DEBUG_REPORT=1; never automatic. Listed only when ' +
      'DV_DEBUG_REPORT=1 was set at this server\'s start.',
    inputSchema: {
      type: 'object',
      properties: {
        incident_id: { type: 'string' },
        confirm: { type: 'boolean', description: 'must be true to publish' },
      },
      required: ['incident_id', 'confirm'],
      additionalProperties: false,
    },
    gate: 'report',
    handler: (a) => {
      need(a, 'incident_id');
      return api('POST', '/api/debug/report', {
        body: { incident_id: str(a.incident_id), confirm: a.confirm === true },
      });
    },
  },
  {
    name: 'file_local_report',
    description: 'File an incident into the local repo: a full evidence ' +
      'markdown under reports/ plus a BUGS.md stub, redacted. Automatic by ' +
      'design (no confirm, no env gate); publishes nothing — files land ' +
      'uncommitted. This is the marshal-ping report sink.',
    inputSchema: {
      type: 'object',
      properties: { incident_id: { type: 'string' } },
      required: ['incident_id'],
      additionalProperties: false,
    },
    gate: null,
    handler: (a) => {
      need(a, 'incident_id');
      return api('POST', '/api/debug/local-report', {
        body: { incident_id: str(a.incident_id) },
      });
    },
  },
];

function visibleTools() {
  return TOOL_DEFS.filter((t) =>
    t.gate === null ||
    (t.gate === 'write' && WRITE_ENABLED) ||
    (t.gate === 'report' && REPORT_ENABLED));
}

// ------------------------------------------------------------------ JSON-RPC

const PROTOCOL_DEFAULT = '2024-11-05';

function reply(id, result) {
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\n');
}

function replyError(id, code, message) {
  process.stdout.write(
    JSON.stringify({ jsonrpc: '2.0', id, error: { code, message } }) + '\n');
}

function toolResult(payload) {
  return { content: [{ type: 'text', text: JSON.stringify(payload, null, 1) }] };
}

function toolError(message) {
  return { content: [{ type: 'text', text: message }], isError: true };
}

async function handle(request) {
  const { id, method, params } = request;
  if (method === 'initialize') {
    reply(id, {
      protocolVersion: (params && typeof params.protocolVersion === 'string'
        && params.protocolVersion) || PROTOCOL_DEFAULT,
      capabilities: { tools: {} },
      serverInfo: { name: 'dvdebug', version: '1.0.0' },
    });
    return;
  }
  if (method === 'ping') { reply(id, {}); return; }
  if (method === 'tools/list') {
    reply(id, {
      tools: visibleTools().map(({ name, description, inputSchema }) =>
        ({ name, description, inputSchema })),
    });
    return;
  }
  if (method === 'tools/call') {
    const name = params && params.name;
    const args = (params && params.arguments) || {};
    const tool = visibleTools().find((t) => t.name === name);
    if (!tool) {
      // unknown OR gated out — one message so the caller can't probe the
      // difference; the gates are the point. isError rides at the top
      // level of the CallToolResult (toolError is the result shape itself
      // — wrapping it in toolResult would nest it inside the text).
      reply(id, toolError(
        `unknown tool ${JSON.stringify(name)} (write tools need ` +
        `DV_DEBUG_WRITE=1, file_bug_report needs DV_DEBUG_REPORT=1 at ` +
        `server start)`));
      return;
    }
    try {
      reply(id, toolResult(await tool.handler(args)));
    } catch (error) {
      reply(id, toolError(String(error.message || error)));
    }
    return;
  }
  if (typeof method === 'string' && method.startsWith('notifications/')) {
    return; // initialized/cancelled/progress — nothing to answer
  }
  if (id !== undefined) replyError(id, -32601, `method not found: ${method}`);
}

// stdin is newline-delimited JSON (the MCP stdio transport). A half-read
// line stays in the buffer; a bad line is one error reply, then on.
let buffer = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  buffer += chunk;
  let newline;
  while ((newline = buffer.indexOf('\n')) !== -1) {
    const line = buffer.slice(0, newline).trim();
    buffer = buffer.slice(newline + 1);
    if (!line) continue;
    let request;
    try {
      request = JSON.parse(line);
    } catch {
      replyError(null, -32700, 'parse error');
      continue;
    }
    if (request && typeof request === 'object' && request.id !== undefined) {
      handle(request).catch((error) => {
        replyError(request.id, -32603, String(error.message || error));
      });
    } else {
      // notification (or junk without id): handle() ignores it anyway
      handle(request).catch(() => {});
    }
  }
});
process.stdin.on('end', () => process.exit(0));
