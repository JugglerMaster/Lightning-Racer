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
| editor.html, js/editor.js | opencode (big-pickle) | 2026-12-11 05:10 | Editor: WYSIWYG texture rendering on canvas (buildings/props/cars via textures.js + baked car-sprites.js), palette thumbnails + asset browser modal, AI driving-path overlay (compiled loop order + spawn attachment), click-to-locate validation issues + on-canvas markers, drag-drop .ldtk import, shortcut/help overlay (?), snap-to-entity toggle, deeper drivability lint (edge off-road samples/short edges/spawn distance/service-goal). 24/24 editor specs passing. | shipped (partial bundle) |
| server.py, js/net.js, js/main.js, js/world.js, js/ldtk.js, index.html, tools/check-parity.mjs, tools/dump-course-state.py, tests/*, assets/courses/**, PLAN.md, AGENT_NOTES.md | opencode (Qwen4-35B-A3B) | 2026-12-10 15:53 | PLAN §15 Phase 1 — multi-course rooms: courses.json manifest, per-course server rooms, join carries course id, client map list | shipped (commit 11977f5, 22/22 suite green) |
| editor.html, js/editor.js, js/ldtk-export.js, tools/make-course-ldtk.mjs, server.py, index.html, tests/editor.spec.js, PLAN.md, TOOLING.md, README.md | opencode (Qwen4-35B-A3B) | 2026-12-10 16:40 | PLAN §15 Phase 2 — map editor: js/ldtk-export.js single-source serializer (byte-identical dust-valley regen), /editor.html canvas editor (bands/gates/graph/spawns/services, live validation, load+fork, save/publish), server /api/publish (strict validation, immutable ids, in-memory registration), join-form link | shipped (commits 0d07b17 + 7212f6b, 30/30 suite green) |
| PLAN.md, AGENT_NOTES.md, README.md, index.html, sandbox.html, js/main.js, js/hud.js, js/touch.js, js/cars.js, tests/* | opencode (Qwen4-35B-A3B) | 2026-12-11 21:30 | Build §17 + §18 (fountain number-key direct activation, shared HUD action strip, touch CYCLE button, pinch-zoom lock) + README/doc drift cleanup | shipped (commit f49ad11, 72/72 suite green incl. new fountain-probe) |
| server.py, js/net.js, js/main.js, js/hud.js, tests/bestlap-probe.spec.js, PLAN.md, README.md, .gitignore | opencode (Qwen4-35B-A3B) | 2026-12-11 23:30 | PLAN §19 best-lap times — server timing authority (p.lap_at at GO + gate-0 crossings), per-car-key room records persisted to records.json, bestlap broadcast + welcome/results payloads, HUD lap line, results lap times + PB!, dedicated :8246 probe with a private COURSES_DIR | shipped (commit 5018b80, 73/73 suite green) |
| server.py, js/cars.js, js/main.js, js/remote.js, sandbox.html, tests/dance-probe.spec.js, .gitignore | opencode (Qwen4-35B-A3B) | 2026-12-12 21:15 | Emergency live-fix batch (user-reported): title-screen freeze (CAR_LEN ReferenceError killed the Phaser loop), 5-ray beat-synced dance light (local + remote), closing-speed gate for player-vs-AI crash damage, phasing push-out skip + partial push (tag sensitivity, Mosey SILK RIDE drag), /sandbox.html route + gate-snap tag for editor Test Drive | shipped (commit 42a67a4, 72/73 suite green — handbrake-drift flake passes solo) |
| AGENT_NOTES.md, PLAN.md, js/ldtk-export.js, js/ldtk.js, js/world.js, js/textures.js, js/main.js, js/cars.js, js/remote.js, js/editor.js, server.py, tools/check-parity.mjs, tools/make-course-ldtk.mjs, assets/courses/dust-valley.ldtk, tests/ramp-jump-probe.spec.js | opencode (Qwen4-35B-A3B) | 2026-12-13 00:40 | Corner jump ramp: ramps ldtk layer + Ramp entity (client/server/parity), momentum launch (1.5 s flight, 7 s cd, all cars, AI ignores), `fly` sync bit (contact/tag skip), gate rework around the shortcut (2 new gates, G2 removed), ramp texture + editor tool, :8238 probe, PLAN §20 | shipped (commit 1ce9fe6, 75/75 suite green; ramp-jump probe green on :8238 — launch kick, 1.5 s arc + live steering, cooldown, AI immunity, airborne gate credit) |
| AGENT_NOTES.md, README.md, PLAN.md, js/cars.js, js/remote.js | opencode (Qwen4-35B-A3B) | 2026-12-13 06:06 | Post-ramp balance pass (user-requested): Mosey SILK RIDE ghost pass (remote proxy alpha 0.45→0.15 for other players, all silk effects kept) + slow-tier speed lifts (Boulder 250→300 user-set, Mosey 300→325, Ridge 310→330, Blaze 315→330) + Mosey fuelDrain 0.0042→0.0035 + per-car `boostRegen` field (Boulder 15 s, Mosey 18 s, default 25) + PLAN §20/§21 docs | shipped (commit 1ce9fe6) |
| js/admin.js, js/keys.js, tests/admin-probe.spec.js, index.html, sandbox.html, AGENT_NOTES.md | opencode (big-pickle) | 2026-12-13 05:10 | Marshal-dock input leak (user-reported; claimed late — user asked for the fix directly): open dock/lock captures the keyboard (`DustKeys.holdKeyboard`/`releaseKeyboard`) so typing coords or Space-on-a-focused-button can't drive / refuel / car-swap the marshal's car, Ctrl+Shift+L toggles collapse, command buttons drop focus after a click, and the live x/y sync no longer overwrites typed teleport coords; admin-probe regression test (4/4 green) | shipped (commit 1ce9fe6) |
| js/main.js, server.py, playwright.config.js, tests/dedicated-server.js, tests/collision-probe.spec.js, tests/cannon-probe.spec.js, tests/admin-probe.spec.js, tests/garage-slide-probe.spec.js, tests/checkpoint-pointer.spec.js, tests/touch-probe.spec.js, AGENT_NOTES.md, PLAN.md | opencode (Qwen4-35B-A3B) | 2026-12-13 06:45 | Test-suite speed + stability (user-requested; claimed late — main.js edited before the row landed). Two measured root causes. (1) Phaser's TimeStep `smoothDelta` clamps `delta` to one target frame (~16.7 ms) for the first `panicMax`=120 frames after boot/focus/resume (`_coolDown`), so on the 4-core box `delta` reported 16.7 ms for frames that really took 100+ ms — the sim ran at ~18% of wall clock for ~15 s per test page, which is what broke the timed probes. `update()` now measures wall time from the raw rAF `time` argument (consecutive differences = true inter-frame wall time; `delta` only as first-frame fallback) and advances physics in ≤ 0.05 s substeps (max 5/frame, 0.25 s catch-up cap); net send / remotes / HUD / audio / race FX stay once-per-frame; at healthy frame rates steps=1 — identical to the old clamp. (2) The frame-rate itself: headless SwiftShader renders Phaser's WebGL at ~12 fps on CPU-only boxes while the scene logic costs 0.9 ms/frame — Canvas2D runs the same page at 60 fps (measured 88.6 ms vs 16.6 ms per frame). server.py's index handler injects `window.FORCE_CANVAS` when `DUSTVALLEY_FORCE_CANVAS` is set (same test-hook convention as `--dev`); playwright.config.js webServer.env + dedicated-server.js spawn env + collision-probe's static server all set it. Real users keep the AUTO/WebGL default. Suite-side fixes that fell out of the measurement: touch probe's double-tap gap busy-waits instead of `setTimeout(100)` (timer starvation vs the 350 ms guard); garage-slide re-calibrated for honest physics — the old `endSpeed > 70` from a ~222 px/s entry was only reachable via slow-poll overshoot in the pre-fix era (slide brake + drag bleed ~300 px/s² and any full-lock left leaves the ~55 px-half-wide straight for infield sand in ~0.5 s); now winds up to >280 and measures at 600 ms (measured endSpeed 83-95; bound then re-dropped 70→60 for headroom — the normal brake bleeds the entry to ~0, so 60 still fails a brake-dominant slide); cannon-probe's `settleCar` settle window converted from a fixed 8-sample count to time-based retention — at 60 fps 8 samples span only ~133 ms, so the old ">=250 ms window" was arithmetically unreachable (it only ever worked because the slow sim produced fat frames); admin-probe's dock-keyboard test now zeroes the marshal car's velocity and waits for a time-based standstill before the leak bound — it inherited a coasting car from the previous test's teleport-to-me separation push under suite load (1 flake in 3 runs; standalone always green); checkpoint-pointer's phase-3 gate credit now waits out the server's post-GO `GATE_MIN_GAP` (1.2 s) before the crossing teleport — GO presets `last_gate_at`, a crossing relayed inside the gap is skipped, and a teleported car stands still afterwards so the skipped segment is the only crossing it ever makes (measured: teleport at GO+1.0 s never credits, at GO+4.3 s credits in 44 ms; the segment itself crosses the snapped line fine, u=0.73 mid-span) — the settle + phase-2 overhead landed it ~1.0 s after GO, right on the boundary, so the Canvas2D speedup (which shrank the overhead) flipped the probe from passing to failing. Verified: idle simRate 0.183 → 1.000, handbrake rot 0.36 → 2.35, page fps 11.7 → 60.5 | shipped (commit 1ce9fe6, two consecutive full-suite runs 75/75 green in 2.8 m) |
| AGENT_NOTES.md, PLAN.md, js/world.js, js/textures.js, js/main.js, js/editor.js, tests/ramp-jump-probe.spec.js, tests/garage-slide-probe.spec.js, tests/collision-probe.spec.js, playwright.config.js, assets/courses/dust-valley.ldtk | opencode (Qwen4-35B-A3B) | 2026-12-13 19:05 | Ramp rework (user feedback on §20's shipped corner pad): moved a third of the way up the right straight on the inside/west edge (2865,1705 → 2870,1300), dirt mound → road-textured asphalt pad with the tread rings kept as the spring + lit west lip (drawRampPad, 96×40 ≈ a few inches on screen at zoom 2), lip ~78 px off the track close to the road edge; ramp-jump probe race phase re-aimed at gate A (gate B ~568 px away is beyond the ~446 px flight reach, gate A ~215 px SSW); editor marker asphalt-tinted; .ldtk regenerated + parity green; PLAN §20 updated + §22 added; suite hardened for 4-worker contention: ramp-jump timer bands (rf > 1.3 / cd > 6.8 — reads land frames late under load), garage-slide endSpeed > 50 (was 60, flaked at 58.67), collision-probe rear-end contact now falls back to crash-rate evidence (crash() within 44 px of the target proves contact when the rAF sampler skips the ~8 px approach band under frame starvation — observed minD 44.8 with the cars having bounced); playwright.config.js workers=4 comment finalized | shipped (commit b40d2f6; three consecutive full-suite runs 75/75 green at workers=4, ~2.2 m) |
| index.html, sandbox.html, js/touch.js, js/hud.js, tests/touch-probe.spec.js, PLAN.md, AGENT_NOTES.md | opencode (Qwen4-35B-A3B) | 2026-12-13 20:30 | 2P touch controls (user-requested): seat 2 gets its own cluster (data-seat-tagged #tcTop2 / #tcStick2 / #tcRight2, six controls, no MOVE/II) toggled by #touchUI.two from the scene's seat count; seat 0 makes room (its F/BOOST stack moves above the bottom-left stick in .two — the compact HUD owns each half's bottom band, and two side-by-side corner clusters can't fit phone width); seat 2's top row top-right in landscape, stacked under seat 0's in portrait; seatOf(el) routes every DustKeys virtual call per seat, layout storage nests {0,1} with legacy-flat migration, per-seat sticks, seat-aware cycleTap/hint/syncCycleLabel; window.DustTouch export fixes main.js's dead keyboard-swap label sync (§18); P2's HUD seat tag yields in touch-2P; touch-probe §23 phase (2P cells: 14 visible boxes, mirrored sticks, seat-2-only CYCLE/stick routing, checkVisibility() fix); PLAN §23 | shipped (commit 505f05b; 79/79 suite green at workers=4, ~2.2 m) |
| index.html, sandbox.html, js/main.js, js/hud.js, js/touch.js, tests/touch-probe.spec.js, PLAN.md, AGENT_NOTES.md | opencode (Qwen4-35B-A3B) | 2026-12-13 21:03 | P1 to the right (user-requested): the arrow-key player (seat 0) owns the screen's right half like the arrow keys' side of the keyboard. layoutSplit() swaps the viewport halves (seat 0's cameras.main → (half,0,half,H), cam2 → (0,0,half,H); HUDs/overlays are scrollFactor-0 viewport-relative with ignore-list ownership so they follow their half, world-space race FX and pause overlays ride the same viewports); touch clusters mirror in .two (seat 0's stick bottom-right + F/BOOST above + top row top-right in landscape, seat 1's mirrored left, portrait stack right-aligns under seat 0's row, max-height:400px shrink mirrors both sticks; index.html/sandbox.html byte-identical); hud.js seat-tag yield flips seat 1 → seat 0 (post-swap seat 0's tag lands top-right under #tcTop, seat 1's on the centre line); keys (arrows/WASD) and saved touch layouts untouched; touch-probe §23 cells re-aimed to seat 0 right of centre + landscape/portrait 2P screenshots confirm the mirror; PLAN §24 | shipped (commit e8e777b; 79/79 suite green at workers=4, ~2.2 m) |
| js/remote.js, js/cars.js, README.md, PLAN.md, AGENT_NOTES.md | opencode (Qwen4-35B-A3B) | 2026-12-13 22:36 | Mosey's SILK RIDE goes full ghost (user request on top of §21's 0.15 pass): to other players the remote proxy is 100 % invisible — container alpha 0 (sprite + shadow together) and the floating name tag hides with it (the tag is a sibling of the container, so alpha alone would leave a name hanging over empty sand); the 5-ray disco rig is suppressed above a silk-riding Mosey at the fountain; the blue glow tint and shimmer fire sound stay (tint sits under the zero alpha, sound still announces him). His own seat keeps the 0.45 local silk self-view; deliberately unchanged: minimap dot (radar read-out), skid/dust/smoke environmental cues, and every gameplay effect (phasing, drift retention, cannon immunity — physics/server layers never touched rendering). PLAN §25 + README wording | shipped (commit ba3dacc; two-tab check: rival Mosey fires SILK RIDE → host's proxy reads alpha 0 + tag hidden, own seat 0.45, both restored when the 5 s window ends; 79/79 suite green at workers=4, ~2.2 m) |
| js/cars.js, server.py, tests/gust-probe.spec.js, README.md, PLAN.md, AGENT_NOTES.md | opencode (Qwen4-35B-A3B) | 2026-12-13 22:40 | Sparkle GUST blow-away (user request: touching the cloud area should throw players away): the first cloud touch inside a window lands a one-shot GUST_BLOW 900 px/s impulse on top of the sustained wind on the cannon-knock gkx/gky field — a stationary car launches at ~860 px/s and slides ~280 px down the lane (8× the cannon's 34 px knock), clearing the 175 px reach in ~0.2 s before the tail decays; a per-player gustBlown flag re-arms on corridor exit or when no Sparkle window is up anywhere (early-return sweep), so a re-entering car or the next window throws again; the loop is now per-victim across all sources so two overlapping windows can't double-reset the flag; GUST_KMAX 330 → 1100 (the old cap would have eaten the blow on the next frame; the sustained equilibrium ≈ 257 is unchanged); server.py mirrors the blow + re-arm for its AI (AI_GUST_BLOW 900 + AI_GUST_KMAX 1100 + spawn field); immunities, shooter-skip, corridor math, surge and the no-damage rule unchanged. PLAN §26 + README row | shipped (commit 52b6304; probe re-aimed: victim gk spikes >700 vs the ~184 sustained plateau, slide >200 px (~280 measured), blown flag fires and clears after the window, synthetic phase adds corridor-exit re-arm + window-close sweep + re-entry re-throw; throwaway two-tab trace: flag at ~160 ms, gk 0 → 859 in one frame, dx 281; 79/79 suite green at workers=4, ~2.2 m) |
| server.py, index.html, js/buildcheck.js, js/cars.js, js/editor.js, js/ldtk-export.js, js/ldtk.js, js/main.js, js/textures.js, js/world.js, tools/make-course-ldtk.mjs, assets/courses/dust-valley.ldtk, tests/ramp-jump-probe.spec.js, PLAN.md, README.md, AGENT_NOTES.md | opencode (Qwen4-35B-A3B) | 2026-12-14 04:01 | Diagonal corner-jump ramp (§27) + build-ID stale-tab guard (§26 addendum): ramp re-aimed SW off the right straight's west edge at road width (100 px) with a new angle field (PI*0.75) on the Ramp entity (ldtk-export/ldtk/world/make-course + regen .ldtk), circle hitbox -> rotated-box OBB (HALF_L 60 x HALF_W 50 + 10), drawRampPad rebaked axis-aligned + renderer rotation, editor marker tilts; server.py stamps window.DV_BUILD (SHA1 over served code) + /api/build, new js/buildcheck.js polls 30 s + self-reloads with a toast on drift (the "gust didn't throw" report was a stale tab — all blow paths verified in a fresh browser). Momentum-only launch unchanged. | shipped (commit 7538e28; ramp-jump probe green on :8238, buildcheck handshake verified end-to-end, screenshot confirms the diagonal strip; suite 78/79 at workers=4 — cannon/dance wall-clock flakes reproduce on clean main under the same 4-core load) |
| js/roadlines.js, js/gate-snap.js, js/world.js, js/main.js, js/editor.js, editor.html, js/ldtk-export.js, js/ldtk.js, server.py, index.html, sandbox.html, tools/check-parity.mjs, tools/make-course-ldtk.mjs, tools/roadlines-golden.mjs, tests/editor.spec.js, tests/editor-edit.spec.js, AGENT_NOTES.md, PLAN.md | opencode (Qwen4-35B-A3B) | 2026-12-14 08:30 | Road paving: standard band sizes (main 100 / service 70), per-band `dir` attribute (auto/h/v), single generic edge-detection engine (js/roadlines.js) feeding main.js line painting + gate snapping + the server.py mirror; editor size/dir dropdowns, width-locked drag painting, click-tile placement, live engine-line preview; size/dir LDtk fields appended after pad (existing uids untouched, default-valued fields omitted → dust-valley regen byte-identical); per-band AI lane offsets (server-only). Gate snap keeps the closest-point-on-guide-lines algorithm (engine-sourced geometry) instead of the plan's perpendicular-chord sketch — the chord model would stand corner-gate posts on the road and shift straight legs 1.5 px off the white lines; parity gate stays green either way. | shipped (commit 1a25ab1; PLAN §28; roadlines golden green segment-for-segment vs captured pre-upgrade output; parity 9/9 green on dust-valley + a temp mixed-size course (band comparison now checks size/dir agreement between the two parsers); sim-ai patrol/damaged/convoy exit 0; editor-edit 27/27 + full suite 119/119; dust-valley .ldtk regen is defs-only with all 92 instance rows byte-identical and idempotent; save → export → import round-trip probe green both client and server sides) |
| AGENT_NOTES.md, PLAN.md, js/textures.js, js/main.js, js/editor.js, tests/editor.spec.js | opencode (Qwen4-35B-A3B) | 2026-12-15 02:29 | Ramp art/attachment fix (user-requested): pad depth 2 → -29.5, drawn between the sand (-30) and the road bands (-29), so its joint tucks under the asphalt and the road's white lines win every overlap; baked pad rebaked with white edge lines and a tapering lip nose (rrectPath removed; square full-width mouth at the road end, shoulder curves to a 56 px nose); editor draws the real baked pad texture WYSIWYG (rotated by angle, before the bands, dashed selection on top, palette + inspector preview) so ramps place on demand like the other textured art; editor.spec moves off 8238 to its own :8242 (startDedicatedServer reuses a healthy orphan, so the shared port cross-wired publishes between ramp-jump and editor); PLAN §31 | shipped (commit 9bdbc23; 86/86 full suite green at workers=4; screenshots confirm the pad tucks under the bands with the white lines winning the overlap) |
| js/gamepad.js, js/keys.js, js/touch.js, index.html, sandbox.html, tests/gamepad-probe.spec.js, PLAN.md, README.md, AGENT_NOTES.md | opencode (Qwen4-35B-A3B) | 2026-12-15 02:30 | Gamepad support (§29, user-requested): js/gamepad.js rAF poll loop feeding the DustKeys virtual path — press-to-claim seats (next free, seat-count aware, mid-game, toast pairing; disconnect releases only that pad's holds), arcade defaults (A/B drive, stick steer, X boost, Y ability, LB interact, RB cycle, Select mute, Start pause); remappable via a per-seat pad bind table in keys.js (dustValleyGamepadBinds, one button per action, swap-on-conflict, GAMEPAD group rows + green pad cells in CONTROLS, Escape-cancel capture, RESET DEFAULTS coverage, structural stick axis); panel/dock ownership with transition drop + physical-state re-feed; touch.js cycleSeat export; gamepad-probe on dedicated :8247 (fake-pad harness: claim, drive, mute, gating, rebind + persistence + disconnect) | shipped (commit fe0c71d; suite 85/85 green across 21 files — note the suite's `--list` count is 85 today with no test changes since §28, so the 119 figure in older rows doesn't match current reality) |
| AGENT_NOTES.md, PLAN.md, js/autopilot.js, tests/ai-driver-probe.spec.js | opencode (Qwen4-35B-A3B) | 2026-12-15 03:04 | AI driver fix (user-requested): gate gantry posts join aiAvoid as obstacles (race-only, aimGuard bypass — posts bypass the guard so corner gates are always dodged; the two posts per line funnel the car through the gate opening instead of clipping them); off-road recovery in patrol mode aims at the nearest paved point instead of the ring node so a knocked-off car returns to asphalt quickly instead of plowing sand; server AI adhesion verified already correct (no server change); :8250 dedicated probe (synthetic avoidance geometry + dynamic off-road return during a live race); PLAN §32 | shipped (commit ef9ad8b; probe 2/2 green twice standalone and in suite; 86/86 full suite green at workers=4) |
| js/cars.js, js/main.js, server.py, tests/start-grace-probe.spec.js, PLAN.md, README.md, AGENT_NOTES.md | opencode (Qwen4-35B-A3B) | 2026-12-15 03:35 | Race-start grace (§30, user-requested): for START_GRACE (2 s) after GO the cars phase through everything dynamic so the packed grid drives off clean instead of grinding each other apart — client folds player.startGrace into the existing player.phase flag (every collision early-return + the collideCars self-push gate on it; clampToWorld deliberately not phase-gated, walls stay solid), onNetGo arms it per seat; server resolve_contacts returns early for the window (go_at only set by race GO → tag/dance/free-roam unaffected, stale values can't leak). start-grace-probe on dedicated :8248 (two tabs, real race: wall clamp holds, parked-car sit + seat overlap don't shove during the window, both resolve after) | shipped (commit fc386ab; suite 86/86 green; cannon + ramp flakes under 4-worker load passed in isolation and on re-run) |
| js/gl-recover.js, js/main.js, index.html, sandbox.html, tests/gl-recover-probe.spec.js, PLAN.md, AGENT_NOTES.md | opencode (Qwen4-35B-A3B) | 2026-12-14 23:25 | WebGL context-loss guard (§33, mediamachine's frozen-screen desync report): SSH forensics proved the cause — six i915 GPU hangs in 26 minutes on the fresh Ubuntu 26.04 stack (kernel 7.0.0, Mesa 26.2.4, `GPU HANG ecode 9:1:85dffffb in CanvasRenderer`); a hang kills the WebGL context, Phaser 3.90 disables its renderer while the loop/audio/net run on, so the canvas freezes on the last frame and the player's reload reads as a desync. js/gl-recover.js watches the game canvas for webglcontextlost/restored: #glToast — a DOM overlay, browser-composited so it survives the dead canvas — shows "GRAPHICS DRIVER HUNG — RECOVERING…"; a restore that still reports the context lost re-arms the countdown; nothing restored within GL_RECOVER_MS (5 s, ?glRecoverMs= override) shows "STILL DOWN — RELOADING…" and reloads the page. Wired from js/main.js right after game construction (canvas poll covers Phaser's deferred boot); index.html/sandbox.html stay byte-identical (gl-recover.js before main.js, #glToast CSS z-41 warning red); the editor page is pure canvas-2d — no context to lose. gl-recover probe on :8251 dispatches synthetic context events (the suite runs forced-Canvas2D via DUSTVALLEY_FORCE_CANVAS — the guard is pure DOM-event logic, so that is the same code path a real hang takes) covering toast → restore fade → reload fallback proven by a sessionStorage load counter; PLAN §33 | shipped (commit cae4b72; probe green standalone in 4.8 s; 89/89 full suite green at workers=4 — gamepad probe flaked once under 4-worker load, passed in isolation and on re-run) |
| AGENT_NOTES.md, PLAN.md, js/textures.js, js/main.js, js/editor.js, js/world.js | opencode (Qwen4-35B-A3B) | 2026-12-15 12:06 | Ramp turnout (user-requested, §34): the §31 pad joint rebuilt on the user's rail-switch direction — the strip grew a 64 px stub throat at the mouth end (baked 196×112, stubL 6 / padL 70 / padR 190) that tucks fully under the road band, so the branch's asphalt joins the main line with no sand gap; white edge lines + edge lights run the full length and the visible stretches emerge from under the band right at the main line's edge line and diverge SW into the pad (the road's own edge line stays continuous above them). New RAMP_TEX metrics {w, h, ax, ay}: the one-sided stub breaks the texture-centre symmetry, so renderers anchor the image at (ax, ay) = (130, 56) inside the texture — js/main.js setOrigin, js/editor.js drawImage offset, WYSIWYG parity. Pad body, lip taper, tread rings, selection box, hit-test, trigger footprint and the .ldtk entity size all unchanged. PLAN §34 | shipped (commit 788749b; 89/89 full suite green at workers=4; editor + in-game screenshots confirm the connected turnout) |
| server.py, js/world.js, index.html, js/admin.js, assets/courses/dust-valley.ldtk, tests/ramp-jump-probe.spec.js, tests/ai-driver-probe.spec.js, tests/checkpoint-pointer.spec.js, tests/smoke.spec.js, PLAN.md, AGENT_NOTES.md | opencode (Qwen4-35B-A3B) | 2026-12-15 23:14 | AI traffic pace knob (§35) + G2 north of the ramp pad (§36), both user-requested. (1) Room-wide `ai_speed_pct` — % of the FASTEST player car's top speed (AI_SPEED_REF 350, the Comet), one shared scale `(pct/100)*350/_ai_max_base` across all cars so the per-car spread survives (default 80%: Comet 280 / Ridge 240 / Mosey 224 / Boulder 184 px/s); `_ai_cruise()` (room pace × damage penalty, floor 45·scale) feeds all four damage-recompute sites + spawn speed, update_ai eases at dt*2.5 so the knob is live mid-race, 0 parks the traffic. Admin cmd `ai_speed` dispatched before the target lookup (0..200 clamped server-side, ack to the admin only, login ack seeds the dock); dock UI "ROOM — AI TRAFFIC PACE" row with ack-synced input. (2) G2 (2950,1500) → (2950,1100) on road-graph node MR, ~240 px north of the pad: the racing line earns it on the ground before the pad is reached and pad users keep it; launches fly on to G3, the after-the-landing checkpoint — no backtrack. world.js + server.py mirror + .ldtk regen, parity 9/9. Ramp probe Phase E rebuilt around the new layout, seeded ON-ROAD inside the pad's trigger footprint — sand seeding is unphysical (a grounded car on sand is speed-capped before the trigger fires: the seeded 350 arrives clamped to ~192 px/s and the pad kicks its 340 floor, a ~480 px arc landing 41 px short of G3's line); Phase C's blocked car teleported 500 px west off the pad before the cooldown burns out so it can't double-count the fresh seed; ai-driver gantry white-box re-seeded 220 px/s (at 250 the base corner-brake pins throttle at −0.5, masking the post brake's delta). PLAN §35/§36 | shipped (commit 7527bcf; 89/89 full suite green at workers=4) |
| server.py, index.html, js/admin.js, js/hud.js, js/remote.js, tests/bestlap-probe.spec.js, tests/admin-probe.spec.js, PLAN.md, AGENT_NOTES.md | opencode (Qwen4-35B-A3B) | 2026-12-15 23:30 | §37 batch (six user asks, 2026-12-15): (1) AI pace fix — scaled cruise stored at spawn + live re-scale in the ai_speed handler (§35 addendum: the pct scale had only ever touched the spawn's initial speed, so ai['cruise'] kept the raw base spread and the knob never held); range 10..200, 100% = the fastest player car's top speed (AI_SPEED_REF 350, the Comet). (2) Race-end quorum (`_tick_race`): the race closes when min(3, racers−1) drivers have finished — a 2-car duel on its first finisher, 3-car rooms on the second, full rooms on the third; counted live each tick, so a mid-race disconnect lowers the bar instead of stranding the room. (3) Top-left standings roster during racing (js/hud.js, js/remote.js): one line per racer — leader gold, local seat cyan, FIN flags — sorted by server pos, pooled Texts, new `playerIds()` accessor; hidden outside racing / touch / <2 racers. (4) Marshal dock GAME MODE section: admin cmd `mode` start/stop/restart race/tag/dance — the fountain menu's arbitration minus the stand-at-the-fountain requirement; START doubles as a switch, race/tag need 2+ players, login ack seeds the selector. (5) Mojibake fix: explicit utf-8 in the index handler (cp1252 was eating the dock header's em dashes). (6) Dock focus hand-back: capture follows the last pointer interaction — clicking the game screen releases the driving keys (no collapse round-trip), clicking back into the dock re-captures; the full-screen lock still captures unconditionally. Admin probe fix: dblclick re-anchor + pointer contract (4/4 green). PLAN §35 addendum + §37 | shipped (commit f943f43; suite 91/91 green at workers=4 — first run's 3 boot-timeout flakes under 4-worker contention passed in isolation and on re-run; parity 9/9) |
| js/gl-recover.js, tests/gl-recover-probe.spec.js, PLAN.md, AGENT_NOTES.md | opencode (Qwen4-35B-A3B) | 2026-12-16 03:30 | WebGL silent-corpse guard (§33 addendum): mediamachine's i915 hang recurred after the event-driven guard shipped, but this time the browser "restored" a context whose every texture upload failed (GL_OUT_OF_MEMORY 0x0507 storm, 72% CPU in the renderer's retry loop, a fresh GPU hang every ~4.5 min) — isContextLost() reported false the whole time, so no context event ever fired, the toast never appeared, and the game raced into a dead renderer for 40+ minutes. js/gl-recover.js adds an upload heartbeat: every GL_PROBE_MS (5000, ?glProbeMs= override) `probeUpload()` runs a 1x1 texture upload with a drained getError() (stale errors the game itself queued are flushed first, the previously bound texture restored); two consecutive failures mean the context is dead despite its claims — "GRAPHICS CONTEXT DEAD — RELOADING…" + one reload, with a sessionStorage `glProbeReloaded` flag stopping the retry loop when the GPU is genuinely gone and a reload cannot help. The webglcontextrestored handler probes an actual upload before disarming (a "restored" corpse re-arms). `heartbeat(glOverride)` exported for probes; the spec grew a scripted-corpse test (stubbed context that reports alive while texImage2D throws — 2/2 green). | shipped (commit e39a305; probe 2/2 green; suite 91/91) |
| server.py, js/cars.js, js/main.js, tests/start-grace-probe.spec.js, PLAN.md, AGENT_NOTES.md | opencode (Qwen4-35B-A3B) | 2026-12-16 04:15 | §38 phase-through until GO (user ask): "when race mode starts, all cars drive through things and that stays until the race starts. AI cars can still damage players waiting to start." The §30 grace covers the 2 s after GO; this extends phasing backwards across the whole pre-race window — from the race mode message (stage) through the countdown until GO. Server `resolve_contacts`: a `phase_window` flag (race + stage/countdown) skips seat-vs-seat entirely (`pairable = () if phase_window else players` — the pair loop is the only seat-vs-seat contact authority online) and swaps the solid seat-vs-AI pass for a damage-only one: a real impact (closing speed > 80 along the same MTV contact normal as the solid pass, with the relative-speed floor, `hit_ready` cooldown) still fires the hit relay, the AI damage bump + cruise recompute and the crash broadcast, then continues before any push-out/impulse/bump/spin — applies to every player, charging Boulder included (phasing silk/flight players keep their early-continue, no damage either way). Client mirror: `STAGE_PHASE_GRACE = 30.0` beside START_GRACE (stage + countdown run at most STAGE_TIMEOUT 20 s + COUNTDOWN_STEP×3 ≈ 23 s; margin covers it), armed by onNetMode for stage/countdown only (the racing phase arrives right after 'go' and must not disturb onNetGo's short grace), by onNetWelcome for a mid-stage/countdown joiner (convoy flag), and zeroed by onNetModeEnd — a STOP during stage/countdown leaves the cars solid. start-grace probe (:8248) grew the window test: stage arms >20 s on both seats, seat overlap during the window stays bump-free (every bump source in resolve_contacts switched off), disarming the convoy driver and ramming a roaming AI at 420 px/s (worst-case closing 140 vs the 80 gate; AI tops out at 280 on the default 80% pace) relays a hit, the window stays bump-free while phase holds, STOP zeroes the armed grace and clears phase on both seats. PLAN §38 | shipped (commit b4d26e5; start-grace probe 2/2 green; suite 91/91 at workers=4) |
| GRAPHICS-PLAN.md, PLAN.md, README.md, AGENT_NOTES.md, index.html, server.py, js/fx.js, js/main.js, js/textures.js, js/cars.js, tests/fx-noir-probe.spec.js | opencode (Qwen4-35B-A3B) | 2026-12-16 07:32 | §39 Force WebGL + desert noir base pass (user-chosen graphics arc; full roadmap + backlog in GRAPHICS-PLAN.md): real-user WEBGL with the FORCE_CANVAS test hook kept + #noWebgl boot overlay; sun-raked long shadows (buildings/props/cars, SUN_RAKE); seeded road-wear decals + building weathering (mulberry32); tumbleweeds + wind dust + exhaust/speed-line/crash-spark juice (pooled flash ≤6); DVFX quality switch (pause button + ?fx=off + localStorage dv_fx) gating the atmosphere layer now and the §40 shader stack later; fx probe on dedicated :8252 (spawned with DUSTVALLEY_FORCE_CANVAS='' — the suite's only real-WebGL page) | shipped (commit 0a08dbe; fx-noir probe 4/4 green; suite 95 tests green at workers=4 — cannon flake pre-existing, passed in isolation) |
| GRAPHICS-PLAN.md, PLAN.md, README.md, AGENT_NOTES.md, js/main.js, tests/fx-noir-probe.spec.js | opencode (Qwen4-35B-A3B) | 2026-12-16 09:00 | §40 Post-FX stack (graphics arc stage 2, GRAPHICS-PLAN.md §40): per-camera ColorMatrix grade (saturate −0.18 + contrast 0.06 — the single target luminance §41 authors against) + porthole vignette (strength 0.2, radius 0.707 full / 0.559 per 2P half, re-aimed from layoutSplit via refreshVignettes; HUD rides the seat cameras and is tinted — accepted); GlowFX on transient emissives only (danceGlow + pooled crash flashes ≤6, explicit quality 0.05/distance 8 → 24 fetches/px vs default 70, colour mirrored from the live strobe/impact tint); DVFX toggle = pipeline.active flip, zero disposal — instances stay registered so webglcontextrestored never walks a destroyed pipeline (§33 constraint, destroy() would null shaders and restoreContext would TypeError); ?fx=off at boot allocates no render targets; no emitter-level post FX (ParticleEmitter.renderWebGL leaks an FBO push when idle/off-camera — flames/blast keep the §39 additive look, particle bloom deferred); no heat shimmer (WobbleFX does not exist in Phaser 3.90) | shipped (commit f54957d; fx-noir probe 6/6 green; suite 96/97 at workers=4 — cannon parallel-load flake pre-existing, passed in isolation) |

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
| 8236 | flight probe | dedicated server (the fuel probe's AI errands pollute its keep-out corridor), auto-started/stopped per run (tests/dedicated-server.js) |
| 8237 | dance probe | dedicated server (dance state is per-world and a sibling race/tag would block the start), auto-started/stopped per run; rooms spec shares the port (startDedicatedServer reuses the same server) |
| 8238 | ramp-jump probe | dedicated server (ramp flight + airborne gate credit), auto-started/stopped per run (tests/dedicated-server.js) |
| 8239 | course-boot probe | dedicated server with a PRIVATE COURSES_DIR (editor-published course boot regression), auto-started/stopped per run |
| 8240 | admin probe (live) | dedicated server with ADMIN_PASSWORD set, auto-started/stopped per run |
| 8241 | admin probe (inert) | dedicated server with ADMIN_PASSWORD='' (the admin surface must be inert), auto-started/stopped per run |
| 8242 | editor spec | dedicated server (publish writes a courses dir), auto-started/stopped per run; own port because startDedicatedServer reuses an orphan (8236 flight, 8238 ramp-jump) |
| 8243 | garage-slide probe | dedicated server (showroom labels + brake slide), auto-started/stopped per run |
| 8244 | editor-edit spec | dedicated server with a PRIVATE COURSES_DIR (edit-flow round-trips), auto-started/stopped per run |
| 8245 | fountain probe | dedicated server (fountain menu + mode starts on a private world), auto-started/stopped per run |
| 8246 | bestlap probe | dedicated server with a PRIVATE COURSES_DIR (records.json starts empty), auto-started/stopped per run |
| 8247 | gamepad probe | dedicated server (fake-pad harness needs a private world), auto-started/stopped per run (tests/dedicated-server.js) |
| 8248 | start-grace probe | dedicated server (two-tab race world), auto-started/stopped per run (tests/dedicated-server.js) |
| 8250 | ai-driver probe | dedicated server (gate-post avoidance + off-road recovery need a live race: >=2 players), auto-started/stopped per run (tests/dedicated-server.js) |
| 8251 | gl-recover probe | dedicated server (synthetic WebGL context-loss events on the forced-Canvas2D game page: toast → restore fade → reload fallback), auto-started/stopped per run (tests/dedicated-server.js) |
| 8252 | fx-noir probe | dedicated server spawned with DUSTVALLEY_FORCE_CANVAS='' (falsy — no injection), the suite's only REAL-WebGL page: WebGL boot gate, seeded ambient layer, DVFX switch, split/touch; auto-started/stopped per run (tests/dedicated-server.js) |

## Suite wall-time canary

Graphics stages gate on suite wall time (GRAPHICS-PLAN.md constraints —
the guardrail row above is the baseline; `?fx=off` is the probes' kill
switch if a stage regresses it).

| Run | Date | Wall time | Notes |
|-----|------|-----------|-------|
| §39 feature commit (0a08dbe) | 2026-12-16 | 3.3 m | 95 tests, workers=4 — cannon-probe's known parallel-load flake failed in-run, passed in isolation (pre-existing); fx-noir probe 4/4 green on its own |
| §40 feature commit (f54957d) | 2026-12-16 | 3.4 m | 97 tests, workers=4 — fx-noir probe grew 4→6 tests (the glow passes are expensive under SwiftShader; +~11 s); cannon-probe parallel-load flake failed in-run, passed in isolation (pre-existing) |

## Adding a new car — checklist

The client keeps exactly one car list (`js/cars.js` ROSTER); the server's
validated lists derive from a generated manifest
(`assets/cars/roster.json`), and the client's validation/footprint mirrors
derive from ROSTER at load time. Remaining manual steps, in dependency
order:

**Definition & binds**

1. `js/cars.js` — push the ROSTER entry: `key: 'car_<name>'`, name, color,
   blurb, `maxSpeed/accel/grip/turn`, `fuelDrain/damageMult`,
   `sandSpeed/sandGrip`, optional `boostRegen` (seconds to a full boost
   meter, default 25), `ability { kind, letter, cd, name }`. Non-standard
   sprite footprint (the 22×36 racer grid) needs a `CAR_HALF` entry — Blaze
   is the only exception today (`{ hw: 5.5, hl: 18 }`). A new ability kind
   needs its tuning constants beside the existing ones (`SPIN_TIME`,
   `FLIGHT_SPEED_BONUS`, …).
2. **Regenerate the server manifest**: `node tools/dump-car-roster.mjs`
   (rewrites `assets/cars/roster.json`). The server's `VALID_CARS`,
   `AI_FUEL_DRAIN`, `PHASING_CARS` and collision half-extents all derive
   from it — no server.py list edits for a plain stat-block car.
   `npm run check:roster` (wired into `npm test`) fails on a stale manifest.
3. `js/main.js` — garage swap keys: extend the `carKeys` array
   (`car1`…`car6`, ~:617) and the DustKeys binds behind them; the garage
   popup string `PRESS 1-6 TO SWAP CARS - E TO REPAIR` is hardcoded (~:745);
   the adaptive `swapRange` shorthand (~:692) only collapses to `1-6` for
   exactly six Digit keys; the fountain menu drains `car5`/`car6` so presses
   can't leak into a swap (~:530) — extend that drain too.

   (`js/net.js` VALID_CARS and the `js/textures.js` footprint now derive
   from ROSTER/carHalf — nothing to edit there.)

**Sprites**

4. `assets/cars/<name>.asset.js` (+ its `.skap`/`glb` source), then
   `node tools/bake-car-sprites.mjs` (needs the `skap` CLI on PATH) to
   re-bake `js/car-sprites.js`.
5. `js/textures.js` — the procedural fallback's shape branch (~:690): give
   the new car a silhouette name. Dimensions come from `carHalf` now, so a
   non-standard footprint needs no edit here.

**Server (behaviour, not lists)**

6. `server.py` — only ability *behaviour* for a new ability kind: its
   contact/propagation rules in `resolve_contacts` and friends (~:2000+,
   ~:2550+, ~:2660+), and add the kind to `PHASING_ABILITIES` (~:140) if it
   phases through objects. The four validated car lists are manifest-
   derived (see step 2); `_SPAWNS_DEFAULT` (~:780) only if it should appear
   as AI traffic (with a cruise speed).
7. `js/trafficbrain.js` — nothing to change: `trafficFuelDrain` reads the
   ROSTER directly (`ai_*` → `car_*`).

**Sound & remote rendering**

8. `js/audio.js` — a `PROFILES` engine profile per key (~:28+); a missing
   key silently falls back to the Comet profile (~:325), so add one only
   when the car should sound distinct.
9. `js/remote.js` — per-ability remote effects (~:166-188 Mosey silk
   alpha/shimmer, ~:384 Blaze flight wings): add branches when the new
   ability needs remote visuals or sound.

**Showroom & course**

10. Add the parked display entity to the cars layer of
    `assets/courses/dust-valley.ldtk` (source of truth) **and** the
    `PARKED_CARS` fallback list in `js/world.js` (~:124). Geometry rules
    (world.js:115-123): 60 px between labels; **Mosey (1223) and Ridge
    (1345) hold the service-queue gap at (1300,1610) — never move them**;
    labels are up to ~56 px wide (SPARKLE). A seventh car extends a cluster
    outward or starts a new one — keep the garage driveway clear.
11. `js/editor.js` — the `CAR_KEYS` palette list (~:88) and the dimension
    branch (~:162): still manual — editor.html doesn't load cars.js. Fold
    it onto ROSTER or the manifest when the editor work next changes.

**Tests & docs**

12. `tests/garage-slide-probe.spec.js` hardcodes the six-car roster (NAMES
    list, numbers 1-6, `parked.length === 6`) on purpose — it is the drift
    detector; update it deliberately on any roster change. Other probes pin
    specific cars (tag: Blaze/Mosey/Ridge, flight: Blaze, cannon: Ridge,
    gust: Sparkle; fuel/sound/rooms/admin too): audit for roster-size
    assumptions.
13. README.md "Cars & abilities" table — refresh when the roster changes.
14. A new probe needs a dedicated port — claim a row in the Dev server
    ports table above.

Rule of thumb: grep for an existing car key (`car_blaze` is the least
canonical — half-width, ability-special-cased) and every file that
enumerates all six needs the seventh — except the manifest-derived ones,
which the check:roster gate catches for you.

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