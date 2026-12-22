# MCP-DEBUG-PLAN.md — live race debug + incident reporting (proposal)

Status: **done** — all steps shipped: `race_debug.py` + the `/api/debug/*`
routes and record hooks (§50 steps 1-7), `diagnose`/`dry_run`/guarded `act`,
incident capture + redaction + report drafts, the marshal ping surface
(dock `PING SPOT`, pings ring, native spot watch, `GET /api/debug/pings` /
`ping-evidence`, `file_local_report`), `tools/dvctl.mjs` + the `dvdebug` MCP
adapter, and the :8256 probe (PLAN.md §51, commit f410b8a).
Owner: opencode (Qwen4-35B-A3B) — the AGENT_NOTES.md claim table tracks this.

## Goal

Give an operator/agent a controlled way to:

1. inspect a **live** race from the server's authoritative state,
2. diagnose and safely recover stuck players,
3. capture a bounded incident bundle,
4. draft (and only on explicit approval) a bug report, and
5. take a marshal **ping** on the map — the spot is watched natively, from the
   ping itself — and file the resulting bug report into the local repo.

The MCP server is an **adapter**, not a gameplay authority. All truth stays in
`server.py` + `sim.py` after §50.

## Non-goals

- No AI driving loop in MCP. Assist/kid autopilot stays a client-side input
  generator; MCP may only *request* that mode.
- No replacing browser probes. Dedicated Playwright probes remain the
  regression harness.
- No second physics/gauge/race-rule implementation in the MCP server.
- No auto-publishing public issues. Reports are drafts until confirmed — the
  local-repo sink (below) files automatically by design; GitHub filing keeps
  its confirm gate.
- No anti-cheat or threat model expansion; §50 is LAN-only.

## Fit with §50 (server as source of truth)

§50 settles that the server owns motion, collisions, gauges, abilities,
interactions and projectiles for every car; clients stream input and render
interpolated snapshots. This plan deliberately lands **after §50 step 5**
("server integration: 60 Hz tick, `input` handling, snapshot expansion,
server-emitted events, marshal dock on server-owned gauges").

Consequences:

- The pre-§50 `admin_apply` mirror disappears for physics/gauges. Recovery must
  mutate authoritative `Player` / `sim.py` state on the server, then let the
  normal snapshot broadcast drive the client.
- `force_drive` survives only as an **input-generator request** (kid/assist),
  never as authority over car state.
- The marshal dock is the first adapter over the new debug seam; MCP is the
  second. That makes the seam real rather than hypothetical.

Using deep-module terms: build one **module**, `race_debug.py`, with a small
**interface** and a deep implementation hiding geometry, race rules, gate-credit
safety, ring buffers, redaction and audit. The **seam** is the server's debug
API; the HTTP API, CLI and MCP server are **adapters** at that seam.

## Architecture

```
Operator / agent
      |
      v
MCP server (tools.dvdebug.*)  -- local stdio, read-only by default
      |
      v
tools/dvctl.mjs CLI           -- same calls, human-usable
      |
      v
POST /api/debug/*             -- aiohttp routes on the game server
      |
      v
race_debug.py                 -- authoritative inspection/recovery/incident module
      |
      +<-- marshal dock (js/admin.js): admin WS cmd ping flags a spot (x, y)
      |
      +--> server Room / Player / sim.py state
      +--> Course geometry + road graph + gate rules
      +--> bounded event/input ring buffers + pings ring
      +--> audit log + incident files
```

### Why HTTP, not another WebSocket client

An MCP client joining `/ws` would consume a roster slot and could disturb race
quorum/staging. Add authenticated JSON routes beside the existing
`/api/publish` and `/api/build` routes instead. No client slot, no fake seat.

Auth:

- `DV_DEBUG_TOKEN` env. Unset = generated at boot and printed next to the
  admin password. Explicit blank = debug API disabled.
- `Authorization: Bearer <token>` required on every debug route.
- Loopback-only by default. `DV_DEBUG_ALLOW_LAN=1` permits LAN peers, still
  token-gated.
- Tokens/passwords never enter incident bundles or logs.

## The debug module interface

Keep the external interface small; hide the complexity inside.

```python
# race_debug.py
def view(room=None, player=None, include=()) -> dict
def diagnose(room, player) -> dict
def act(command) -> dict
def capture(room, player, label, ping=None) -> dict
```

`view` is read-only. `include` may request `events`, `inputs`, `race`, `course`,
`audit` but never client DOM/Phaser state.

`diagnose` returns a ranked reason list plus evidence, e.g. `no_input`,
`sand_speed_cap`, `wall_contact`, `gate_post_contact`, `building_contact`,
`car_stack`, `fuel_empty`, `damage_cap`, `ability_lock`, `assist_wedge`,
`offroad`, `phase_grace`. It reads the latest stored input timestamp/held
controls, authoritative position/velocity, terrain, nearby collision surface,
gauges, cooldowns and race phase.

`act(command)` accepts one command object:

```json
{
  "kind": "unstuck",
  "room": "dust-valley",
  "target": "player-id",
  "reason": "spectator: stuck at MR gate post",
  "strategy": "road",
  "dry_run": true,
  "idempotency_key": "inc-2026-12-17-001",
  "confirm": false,
  "args": {}
}
```

Kinds:

- `unstuck` (`road` | `grid` | `service`)
- `set_gauge` (`fuel` / `damage` / `boost`, 0..1)
- `repair`, `refuel`
- `request_autopilot` (`manual` | `assist` | `kid`) — advisory only
- `set_ai_pace` (room-wide, same bounds as marshal dock)
- `control_mode` (`start` | `stop` | `restart`; confirm required for
  `restart` and race `start`)
- `kick` (confirm required)

Every mutating command requires a non-empty `reason`, supports `dry_run`, is
idempotent by key, and records before/after state plus caller identity in the
audit log. Only `act` can change authoritative state.

`capture` freezes a read-only incident bundle: room/course/build identity,
tick, timestamps, player state, brief event/input history, relevant audit rows
and server log tail. With a `ping` reference it also embeds that ping's
pre-snapshot and watch rows (see "Marshal ping → AI bug report"). Bounded ring
buffers (default 600 ticks = 10 s at 60 Hz) live in `race_debug.py`; no
unbounded growth.

## Stuck-player recovery rules

Default `strategy: road`:

- Choose the nearest safe point on the course road graph / road band, clear of
  walls, buildings, gate posts, fountain basin, parked cars and other cars.
- Reuse the server's parsed collision surface from §50 step 2; do not re-derive
  geometry in MCP.
- Set authoritative `x/y/heading/vx/vy` through the server's sim state, zero
  transient velocity, clear only stuck-related effect timers (e.g. a dead
  cooldown that pins input). Preserve fuel/damage/boost unless a `service`
  strategy explicitly fixes them.
- Set `prev_x/prev_y` (and equivalent crossing seed) to the destination so a
  recovery teleport **cannot** credit a gate line. Do not touch `last_gate_at`,
  `gate`, `lap_at`, `pos`, `fin` or best-lap records.
- Broadcast the normal snapshot; send the target a `admin_note` toast only.
  No `admin_apply` for state.

`strategy: grid`:

- Intended for stage/countdown recovery; in `racing` it requires `confirm`.
- Uses a free/assigned grid slot and runs the same race-field reset rules as
  `_reset_race_fields` where appropriate.

`strategy: service`:

- Sends to gas/mech bay landmark and repairs/refuels via authoritative gauge
  setters when diagnosis says `fuel_empty` / `damage_cap`.

Race-aware guardrails:

- Respect §38 phase window, §36 G2 placement, `GATE_MIN_GAP`/`last_gate_at`
  anti-teleport rule, finish quorum and standings.
- A recovery across a gate line is a bug in the recovery path; dry-run preview
  must show gate/race fields unchanged before apply.
- Stale input (`no_input`) is reported as a network/input-health problem; do not
  teleport just to mask it.

## MCP server

Local stdio server, `tools/mcp-debug-server.mjs`, using the same calls as
`tools/dvctl.mjs`. Expose read tools always; expose write/report tools only when
`DV_DEBUG_WRITE=1` / `DV_DEBUG_REPORT=1` are set at server start. This is a
harder gate than permissions alone.

Read tools:

- `list_rooms`
- `get_room_state(room)`
- `diagnose_player(room, player)`
- `get_recent_events(room, limit)`
- `get_pings(room, limit)` — the spots a marshal flagged (see below)
- `get_ping_evidence(room, ping)` — pre-snapshot + watch rows for one ping
- `capture_incident(room, player, label, ping=None)`
- `draft_bug_report(incident_id)`

Write tools (`DV_DEBUG_WRITE=1`):

- `unstuck_player(..., dry_run=True)` — preview first; apply only with
  `confirm: true`.
- `set_gauge`, `repair_player`, `refuel_player`
- `request_autopilot` (tool description says "request", not "set")
- `set_ai_pace`, `control_mode`, `kick_player`

Report tool (`DV_DEBUG_REPORT=1`):

- `file_bug_report(incident_id, confirm)` — generates Markdown and calls
  `gh issue create --body-file ...` only with explicit confirm. Never automatic.

Local report tool (token-gated like any debug route; always exposed — no env
gate, no confirm):

- `file_local_report(incident_id)` — files the report into the repo: a
  `reports/` markdown plus a BUGS.md stub. Automatic by design; publishes
  nothing. See "Marshal ping → AI bug report".

Cleanup tool (token-gated like any debug route; always exposed — no env
gate, no confirm):

- `delete_ping(room, ping)` — drop a resolved marshal ping (record +
  pre-snapshot + watch rows) from the room's ring. Permanent: the records
  are RAM-only, never written to disk. See "Marshal ping → AI bug report".

OpenCode registration (project-local, after implementation):

```sh
opencode mcp add dvdebug \
  --env DV_DEBUG_URL=http://127.0.0.1:8092 \
  --env DV_DEBUG_TOKEN='{env:DV_DEBUG_TOKEN}' \
  -- node tools/mcp-debug-server.mjs
```

Equivalent config shape (V2 `mcp.servers`, local stdio, Code Mode default):

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "mcp": {
    "servers": {
      "dvdebug": {
        "type": "local",
        "command": ["node", "tools/mcp-debug-server.mjs"],
        "cwd": ".",
        "environment": {
          "DV_DEBUG_URL": "http://127.0.0.1:8092",
          "DV_DEBUG_TOKEN": "{env:DV_DEBUG_TOKEN}"
        }
      }
    }
  }
}
```

Keep the server name short (`dvdebug`) so Code Mode tools are
`tools.dvdebug.*`.

## Incident bundles and bug reports

`capture_incident` writes JSON under `DV_INCIDENTS_DIR` (default
`incidents/`, gitignored), named by timestamp + short id. Contents:

- build identity: `DV_BUILD` / git sha if available
- course id + hash from the §50 authoritative course parse
- room id, mode/phase, tick, monotonic + wall timestamps
- target and nearby player/AI rows (authoritative)
- last N input samples and collision/gate/ability/admin events
- diagnosis, any dry-run preview, applied action with before/after
- server log tail; optional client console evidence only if a future opt-in
  telemetry hook exists (evidence only, never authority)

Redact tokens, passwords, cookies and raw WebSocket frames.

`draft_bug_report` produces Markdown with:

- title `[Bug] <diagnosis> on <course> (<mode/phase>)`
- impact, observed vs expected
- reproduction steps derived from the incident sequence
- environment (build sha, course hash, server tick, renderer if known)
- evidence (incident id, short state/event excerpt)
- suspected cause, fix applied (if any), follow-up questions

`file_bug_report` requires `confirm: true` and `DV_DEBUG_REPORT=1`; publish only
after the operator sees the draft. Full evidence stays local by default.

## Marshal ping → AI bug report

The marshal flags a spot on the map from the marshal panel; the spot is recorded
**natively** — the server starts collecting evidence the moment the ping lands,
with no agent round-trip — and the AI later pulls that evidence, analyzes it and
files a bug report into the local repo. A ping is an **annotation, not a
mutation**: it never moves a car or changes race state, so it rides the existing
admin channel rather than `race_debug.act`.

### Marshal panel (`js/admin.js`, `index.html`)

- A `PING SPOT` button beside `PICK SPOT ON MAP` arms the same capture-phase
  map pick the teleport picker uses (`screenToWorld`, `stopImmediatePropagation`
  so the game never sees the click).
- The click sends `{t:'admin', cmd:'ping', x, y, note?}` over the admin seat —
  gated by `admin_login` like every dock command, so no new auth surface.
  `note` is optional short text ("wedge at the G2 corner"); the server caps it
  (200 chars) and validates x/y inside the world.
- The dock logs that the ping landed and the watch started ("watching the spot
  for 30 s"), so the marshal knows the recorder is running. Client-side only:
  a brief on-screen ping marker. No room-wide broadcast — the race view stays
  clean, and the AI reads pings over HTTP, not WebSocket.

### Native spot watch — automatic log collection

The bounded room rings are only ~10 s deep; by the time the AI looks, the
moment that earned the ping is gone. So the ping **is** the recording trigger:
the server opens a per-ping watch at once and never waits to be asked.

- On `cmd: ping` the server attaches a **pre-snapshot**: nearby actor rows
  (players + AI within `DV_PING_RADIUS` px, default 300) and a slice of the
  room's events/inputs/ticks rings up to that moment — the *before* context,
  preserved from the live rings before they scroll away.
- It then opens a **watch window**: for the next `DV_PING_WATCH_S` seconds
  (default 30) every tick records a row per nearby actor — x/y/heading/speed/
  terrain/fuel/dmg/boost/gate/lap — plus any sim event inside the radius. Both
  are bounded: 1800 rows per ping (30 s at 60 Hz), watch data kept for the 8
  most recent pings (≈2 MB worst case); older pings keep their record and
  pre-snapshot only.
- The watch runs in the server's tick loop, so evidence accrues even when no
  agent or CLI is connected — the AI reads it afterwards; it never has to ask
  for the recording up front. When the window closes the watch seals
  (`complete`); re-pinging the same spot simply opens a fresh window.
- Env overrides: `DV_PING_WATCH_S`, `DV_PING_RADIUS`.

### Server recording (`server.py`, `race_debug.py`)

- `handle_admin` grows a `ping` command → `race_debug.note_ping(game, player,
  x, y, note)`, which records the ping and opens its watch.
- `RoomDebug` grows a bounded `pings` ring (maxlen 50): `{id, t, wall, x, y,
  by, note, watch}`, `id = "ping-" + 6 hex` — the stable reference a report
  cites. `by` is the pinging marshal's name; `wall` an ISO timestamp.

### Debug surface

- `GET /api/debug/pings?room=&limit=` — read-only, token-gated; `room` omitted
  lists every room's recent pings. Each row carries its watch state
  (`active`/`complete`/`none`) and row count.
- `GET /api/debug/ping-evidence?room=&ping=&limit=` — the full pull for one
  ping: record + pre-snapshot + watch rows.
- `POST /api/debug/ping-delete {room, ping}` — drop one ping (record +
  pre-snapshot + watch rows) from the ring: marshal cleanup once a spot is
  resolved or mis-pinged. RAM-only records, never written to disk, so a
  delete is permanent; an active watch simply stops.
- MCP read tools `get_pings(room, limit)` and `get_ping_evidence(room, ping)`
  — the AI's entry points for "what did the marshal flag, and what happened
  there?".
- `capture_incident(room, player, label, ping=...)` — an optional ping
  reference embeds that ping's pre-snapshot and watch rows in the bundle, so a
  report filed later carries the evidence even if the rings have moved on.

### The AI loop

1. `get_pings(room)` — pick up the pings not yet filed (the agent tracks which
   ids it has reported). Recording already started at ping time; nothing to
   ask for.
2. For a ping: `get_room_state` → find the nearest player/AI to the spot;
   `diagnose_player` on it; `get_ping_evidence` for what happened there.
3. When a stuck/bug condition is confirmed: `capture_incident` with the ping
   reference (`ping-abc123: wedge at G2 corner`).
4. `draft_bug_report(incident_id)` → review the draft.
5. `file_local_report(incident_id)` — files into the repo (below). Automatic:
   no confirm step and no `DV_DEBUG_REPORT` gate — that gate stays on the
   GitHub path. Token auth still applies; it's a debug route like any other.
6. Done with it? `delete_ping(room, ping)` drops the resolved ping from the
   ring — cleanup, not required (the ring is bounded either way).

### Local report sink (`reports/` + a BUGS.md stub)

`file_local_report(incident_id)` writes two files, both redacted (the incident
JSON is already redacted at capture; the stub is scrubbed again, defense in
depth):

- `reports/<date>-<incident_id>.md` — the full evidence report (the
  `draft_bug_report` markdown: diagnosis, race fields, event/input excerpts,
  the ping's watch excerpt, audit rows, log tail, build/course identity).
  `reports/` is tracked; `incidents/` stays the gitignored raw-evidence store.
  Once filed, the evidence outlives the in-memory rings.
- a stub at the top of BUGS.md's `## Open` section, matching its format:
  `- **<title>** (reported in play <date> via marshal ping <ping-id>;
  evidence: reports/<file>.md): <1–3 sentence summary>`. If the section holds
  only the `(none)` placeholder, the stub replaces it.

Env overrides keep probes out of the real files: `DV_REPORTS_DIR` (default
`reports/`) and `DV_BUGS_FILE` (default `BUGS.md`); the :8256 probe points both
at a temp dir.

Files land **uncommitted** — committing follows the repo's normal protocol, and
the GitHub path (`file_bug_report`) is unchanged and independent: local filing
never publishes anything.

## Tests

New `tests/debug-mcp-probe.spec.js` on dedicated port **:8256** (reserve in
`AGENT_NOTES.md` when the §50 claim is released):

1. Disabled token / unauthenticated calls refused; read route works; write
   tools absent unless `DV_DEBUG_WRITE=1`.
2. `view`/`diagnose` reflect authoritative server state, not client DOM —
   use raw HTTP from the test plus one or two joined browser tabs.
3. Stuck scenario: seed a car near a wall/gate post via existing admin
   teleport, diagnose reason, dry-run preview, apply `unstuck`, assert server
   state changed, client interpolates, no gate/lap/pos change.
4. Race-aware recovery: stage/countdown grid recovery and mid-race road
   recovery preserve `last_gate_at`, `gate`, `lap_at`, `fin`, best laps; no
   false G0 credit.
5. Incident ring buffer bounded; token redacted; draft Markdown includes
   build/course identity; `file_bug_report` does nothing without confirm
   (mock `gh`).
6. CLI/MCP adapter mapping: env gating, HTTP errors, idempotency, no secrets
   in tool output.
7. Marshal ping: an admin WS `ping` lands in `GET /api/debug/pings` with an
   active watch; `get_ping_evidence` returns the pre-snapshot and accruing
   watch rows (bounded); `capture_incident(..., ping=...)` embeds them;
   `file_local_report` with `DV_REPORTS_DIR` / `DV_BUGS_FILE` pointed at a
   temp dir writes the report markdown + BUGS.md stub, redacted; the repo's
   real BUGS.md is untouched by the probe.

Suite gates: `npm test`, `python -m py_compile server.py race_debug.py`,
`node --check tools/*.mjs`, `npm run check:course`, §50 trajectory parity
unchanged. Keep the new probe small; suite wall-time is already ~4.8 m.

## Execution order

0. **This proposal only.** No repo files touched until §50 claim releases.
1. After §50 step 5 lands: add `race_debug.py` + read-only HTTP routes +
   token auth + ring buffers. Probes 1–2.
2. Add `diagnose` + `dry_run` recovery preview. Probe 3.
3. Add guarded `act` commands; make the marshal dock a second adapter over the
   same module (or keep it thin until later). Probe 3–4.
4. Add incident capture, redaction and report draft. Probe 5.
5. Add the marshal ping surface: dock `PING SPOT` button, admin `cmd: ping`,
   the pings ring + the native spot watch + `GET /api/debug/pings` /
   `ping-evidence` + `get_pings` / `get_ping_evidence`, and `file_local_report`
   (reports/ + BUGS.md stub). Probe 7.
6. Add `tools/dvctl.mjs`, then the MCP adapter. Probe 6.
7. Register `dvdebug` in OpenCode config; full suite green; update
   `PLAN.md` (new §51), `AGENT_NOTES.md` (claim + :8256 port), `README.md`
   and `TOOLING.md`.

## Risks / mitigations

- **Authority leak:** debug tool starts setting client state again. Mitigate:
  all mutation through `race_debug.act` on the server; no new `admin_apply` for
  physics/gauges; `force_drive` stays input-only.
- **Race corruption:** recovery teleport credits a gate or alters standings.
  Mitigate: crossing seed reset, dry-run, race-aware strategies, audits.
- **False diagnosis from rendering:** client shows one thing, server another.
  Mitigate: diagnosis uses only authoritative state; client evidence is
  optional and labelled as such.
- **Credential/public-report leak:** tokens in logs or auto-issued issues.
  Mitigate: bearer token from env, redaction, loopback default, explicit
  confirm for publishing.
- **Scope creep:** MCP becomes an AI driver or anti-cheat engine. Mitigate:
  keep the interface to view/diagnose/act/capture; no per-tick tool calls.

## Open questions

- Loopback-only default vs LAN access with token? Proposal: loopback default,
  `DV_DEBUG_ALLOW_LAN=1` opt-in.
- Rewrite marshal dock onto `race_debug.act` in the same pass? Proposal: yes
  after §50 step 5, to keep one authority seam.
- Publish to GitHub at all? Proposal: draft first; publish only with explicit
  confirm and `DV_DEBUG_REPORT=1`. (Resolved for the local path: marshal-ping
  reports file into `reports/` + a BUGS.md stub, with the spot watched natively
  from the ping itself — see "Marshal ping → AI bug report". The GitHub path
  keeps its gate.)
- Port :8256 acceptable? No current reservation found; add it to the claim
  table when docs are unblocked.
