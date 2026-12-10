# AGENT_NOTES.md — who is editing what, right now

Coordination file for concurrent agents (and humans) working in this repo.
The goal is simple: **never edit a file another agent has claimed** until they
release it. If you need a file that is claimed, wait for it to be released or
ask the user — do not edit it "just a little".

## Protocol

1. **Before editing any file**, check the claim table below for that file.
2. **If the file is unclaimed**: add a row with your agent name, the files you
   will touch, what you're doing, and the UTC time. Keep the row terse.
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

Rows are markdown table rows; keep the table sorted by file path so collisions
are easy to spot.

## Claims

| File(s) | Agent | Started (UTC) | What | Status |
|---------|-------|---------------|------|--------|
| assets/cars/**, js/car-sprites.js, js/cars.js, js/ldtk.js, js/hud.js, js/main.js, js/textures.js, js/world.js, tools/make-course-ldtk.mjs, assets/course.ldtk, tests/gust-probe.spec.js | opencode/qwen4 | 2026-12-10 04:12 | asphalt race loop + light-pavement spurs (data-driven surfaces); per-car wheels/axles/spare stances, colour-tinted flames, sparkle+blaze GLB exports + renders; gust-probe errand-corridor fix | done — full suite green, awaiting commit |
<!-- Example row (delete when adding real claims):
| js/main.js | opencode/qwen4 | 2026-12-09 22:00 | raising internal render resolution to 1280x800 | in progress |
-->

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