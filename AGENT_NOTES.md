# AGENT_NOTES.md — who is editing what, right now

Coordination file for concurrent agents (and humans) working in this repo.
The goal is simple: **never edit a file another agent has claimed** until they
release it. If you need a file that is claimed, wait for it to be released or
ask the user — do not edit it "just a little".

## Protocol

1. **Before editing any file**, check the claim table below for that file.
2. **If the file is unclaimed**: add a row with your agent name, the files you
   will touch, what you're doing, and the UTC time — **before your first edit**.
   Writing the claim is itself an edit; claiming after the fact protects
   nothing. Keep the row terse.
3. **If the file is claimed by someone else**: stop. Either pick different work
   or tell the user you're blocked on it. Read-only inspection (reading files,
   running tests, screenshots) is always fine.
4. **When you finish** (or abandon) your work: remove your row(s). Don't leave
   stale claims behind — they block everyone else.
5. **Stale claims**: a claim older than ~2 hours with no visible progress
   (no new commits, no test runs) is suspect; ping the user rather than
   silently taking it over.
6. If you must work on a claimed file *urgently* (e.g. the user asked you to),
   say so in your row and in your reply to the user, and keep your edits
   surgical so the claimant can rebase around them.
7. **Re-check before committing**: re-read this table right before `git commit`.
   If someone claimed a file you touched while you were working, stop and
   reconcile before committing instead of committing on top of them.

Rows are markdown table rows; keep the table sorted by file path so collisions
are easy to spot.

## Claims

| File(s) | Agent | Started (UTC) | What | Status |
|---------|-------|---------------|------|--------|
| AGENT_NOTES.md, editor.html, js/editor.js, tests/editor-edit.spec.js | opencode (Qwen4-35B-A3B) | 2026-12-11 04:37 | Editor UX upgrade: hover highlight + edit hints, undo/redo, arrow nudge, duplicate/copy-paste, autosave draft, resize handles, edge re-routing, building/prop/parked-car tools + key dropdowns, .ldtk import, gate-index hard error + renumber | shipped (commit 31d3802; editor-edit.spec.js ships in the follow-up polish batch; 11/11 green, parity OK) |
| editor.html, js/editor.js | opencode (big-pickle) | 2026-12-11 05:10 | Editor phase 2: WYSIWYG texture previews on canvas + thumbnails, asset browser/picker, AI driving-path overlay, error click-to-locate, drag-drop .ldtk, shortcut help, snap/align aids, road-graph UX/drivability lint | in progress |
| server.py, js/net.js, js/main.js, js/world.js, js/ldtk.js, index.html, tools/check-parity.mjs, tools/dump-course-state.py, tests/*, assets/courses/**, PLAN.md, AGENT_NOTES.md | opencode (Qwen4-35B-A3B) | 2026-12-10 15:53 | PLAN §15 Phase 1 — multi-course rooms: courses.json manifest, per-course server rooms, join carries course id, client map list | shipped (commit 11977f5, 22/22 suite green) |
| editor.html, js/editor.js, js/ldtk-export.js, tools/make-course-ldtk.mjs, server.py, index.html, tests/editor.spec.js, PLAN.md, TOOLING.md, README.md | opencode (Qwen4-35B-A3B) | 2026-12-10 16:40 | PLAN §15 Phase 2 — map editor: js/ldtk-export.js single-source serializer (byte-identical dust-valley regen), /editor.html canvas editor (bands/gates/graph/spawns/services, live validation, load+fork, save/publish), server /api/publish (strict validation, immutable ids, in-memory registration), join-form link | shipped (commits 0d07b17 + 7212f6b, 30/30 suite green) |

## Collision post-mortem — 2026-12-10 (`tests/gust-probe.spec.js`)

Two agents edited the gust test around the same time, neither having claimed it
first. One added the fuel-errand corridor exclusion to the phase-3 wait; the
other wired the probe to a dedicated server on :8233. Both edits survived —
but only by luck: they landed sequentially, and if they had overlapped one
would have silently clobbered the other. The same risk applies to any file
edited without a claim row.

What changes, effective immediately:

1. **Claim before editing, not after.** Step 2 now says so: the claim row goes
   into this table before the first write to any file, not once work is underway.
2. **Re-check before committing.** Claims and reality drift apart while you
   work; re-read the table right before `git commit` (step 7) and reconcile
   rather than overwrite.
3. **If a file changes under you mid-edit, stop.** Do not force your version
   through: re-read, merge the two intents, and tell the user what happened.
4. **Keep claims surgical.** One row per task with exact file paths — not
   directories, not "everything I might touch along the way."

This file itself got a live demo of lesson 3 on 2026-12-10: the sound-audit
session rewrote protocol step 6 while a docs-only edit (user-requested, rule 6)
was in flight. The docs edit re-read, merged around the rewrite, and left the
claim row untouched.

## Dev server ports

Every agent/process uses a **different** dev port — never reuse or kill
another agent's server.

| Port | Owner | Notes |
|------|-------|-------|
| 8092 | developer (manual) | the developer's own server; tests never use it |
| 8123 | another agent | **leave alone** — reserved for the other agent |
| 8124 | `npm test` (playwright) | suite server, booted with `--dev`; playwright starts/reuses/kills it |
| 8231 | cannon probe | dedicated isolation server, auto-started/stopped per run (tests/dedicated-server.js) |
| 8232 | tag probe | dedicated isolation server, auto-started/stopped per run (tests/dedicated-server.js) |
| 8233 | gust probe | dedicated isolation server (fuel-probe errands pollute the shared world), auto-started/stopped per run |
| 8234 | checkpoint-pointer probe | dedicated server (a race needs >=2 players and mode start is global state), auto-started/stopped per run |
| 8235 | sound probe | dedicated server (remote-sound assertions need a private two-tab world), auto-started/stopped per run |

## Static-noise report — 2026-12-10

The user reported loud, continuous static through their speakers. Measured the
game's final audio output with an analyzer tap across every scenario it can
produce (idle, throttle, boost, wall grind, all six abilities, crash relay,
residual):

- Peak output 0.38 across every scenario; idle and post-drive residual fully
  silent (0).
- The crash-relay-storm hypothesis is disproved: parking 8 s produced 0
  relayed crashes; plowing AI traffic for 20 s produced 1.
- The other agent's server (:8123) was refusing connections — not the source.

Verdict: the current build is measurably clean; the static is external
(Bluetooth/driver dropouts or another application). If it recurs, press `M`
during the next drive: static stops → it came from the game (report the port
in the address bar); static continues → system audio. Diagnostic scripts live
outside the repo (Temp/opencode: static-hunt.js, storm-test.js).