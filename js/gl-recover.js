// js/gl-recover.js — WebGL context-loss guard (PLAN.md §33 + addendum).
//
// A GPU driver hang (the i915 resets that froze mediamachine's screen on
// 2026-12-14, Ubuntu 26.04 with kernel 7.0.0 + Mesa 26.2.4) kills the
// page's WebGL context mid-race. Phaser 3.90's renderer catches
// webglcontextlost, logs "WebGL Context lost. Renderer disabled" and stops
// drawing — but the game loop, audio and the WebSocket keep running
// underneath, so the canvas holds the last drawn frame forever: a frozen
// screen that is really still racing, and "desyncs" the moment the player
// reloads to escape it. Neither the engine nor this game used to surface
// that state.
//
// The watcher turns it into a self-diagnosing, self-healing state:
//   - on loss it shows #glToast, a DOM overlay styled like #adminToast —
//     the browser compositor draws it, so it survives the dead canvas
//     (a Phaser-drawn HUD banner could never be seen here);
//   - browsers normally restore the context within seconds and Phaser
//     rebuilds its programs on webglcontextrestored ("Renderer running
//     again"); the toast fades out;
//   - a restore that still reports the context lost (half-dead driver)
//     re-arms the countdown instead of freezing silently a second time;
//   - if nothing comes back within GL_RECOVER_MS the driver is not coming
//     back on its own — the page shows "STILL DOWN — RELOADING…" and
//     reloads, rejoining as a fresh client instead of sitting on a corpse.
//
// The addendum (mediamachine, 2026-12-15): the same i915 hang recurred, but
// this time the browser "restored" the context while every texture upload
// kept failing with GL_OUT_OF_MEMORY — thousands of texImage errors a
// second, 72% CPU in the retry loop, and a fresh GPU hang every few
// minutes. isContextLost() said false the whole time, so the event-driven
// checks above were blind to it and the game raced into a dead renderer for
// 40+ minutes. Events alone cannot see a corpse that claims to be alive,
// so the watcher also runs an upload heartbeat: every GL_PROBE_MS it
// uploads a 1x1 texture and checks gl.getError(). Two consecutive failed
// heartbeats mean the context is dead despite its claims — show the toast
// and reload once; a sessionStorage flag stops the retry loop when the GPU
// is genuinely gone and a reload cannot help.
//
// ?glRecoverMs=<ms> overrides the wait and ?glProbeMs=<ms> the heartbeat
// interval (probes/tuning). Loaded before js/main.js on index.html and
// sandbox.html (byte-identical pages); the editor is pure canvas-2d and has
// no WebGL context to lose.
window.GlRecover = (function () {
  'use strict';

  const params = new URLSearchParams(window.location.search);
  const override = Number(params.get('glRecoverMs'));
  const GL_RECOVER_MS = override > 0 ? override : 5000;
  const probeOverride = Number(params.get('glProbeMs'));
  const GL_PROBE_MS = probeOverride > 0 ? probeOverride : 5000;
  const PROBE_FAIL_LIMIT = 2;   // two failed heartbeats in a row = corpse
  const PROBE_KEY = 'glProbeReloaded';
  const FADE_MS = 700;        // matches #glToast's CSS opacity transition
  const RECHECK_MS = 1200;    // after a "restore", confirm the context lives
  const RELOAD_DELAY_MS = 600; // let the user read "RELOADING…" first

  // Shared state — watch() wires these up, the heartbeat and the event
  // listeners below read them.
  let toast = null;
  let watchCanvas = null;
  let armed = false;
  let reloadTimer = null;
  let probeTimer = null;
  let failStreak = 0;

  function showToast(text) {
    if (!toast) return;
    toast.textContent = text;
    toast.classList.remove('hidden', 'fading');
  }

  function hideToast() {
    if (!toast) return;
    toast.classList.add('fading');
    window.setTimeout(function () {
      toast.classList.add('hidden');
      toast.classList.remove('fading');
    }, FADE_MS);
  }

  // One minimal upload that must succeed on a living context: a 1x1
  // texture. Stale errors the game itself queued are drained first —
  // getError() reports the oldest one and clears, so a leftover error
  // would fault a healthy probe. Returns false for a lost context, a
  // failing upload, or a context that throws on basic calls.
  function probeUpload(gl) {
    try {
      for (let i = 0; i < 8; i++) { if (gl.getError() === 0) break; }
      if (gl.isContextLost()) return false;
      const prev = gl.getParameter(gl.TEXTURE_BINDING_2D);
      const tex = gl.createTexture();
      let ok = false;
      if (tex) {
        gl.bindTexture(gl.TEXTURE_2D, tex);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA,
          gl.UNSIGNED_BYTE, new Uint8Array([0, 0, 0, 0]));
        ok = gl.getError() === 0;
        gl.deleteTexture(tex);
      }
      gl.bindTexture(gl.TEXTURE_2D, prev);
      return ok;
    } catch (e) {
      return false;
    }
  }

  function probeReloaded() {
    try { return sessionStorage.getItem(PROBE_KEY) === '1'; } catch (e) { return false; }
  }

  function brokenContext() {
    if (probeReloaded()) {
      // Already auto-reloaded once and the GPU is still dead — stop
      // looping, leave the explanation up for whoever is at the machine.
      console.warn('[gl-recover] graphics context still dead after reload — holding toast');
      showToast('GRAPHICS CONTEXT DEAD — RELOAD THE PAGE');
      return;
    }
    try { sessionStorage.setItem(PROBE_KEY, '1'); } catch (e) { /* private mode */ }
    window.clearTimeout(reloadTimer);
    console.warn('[gl-recover] graphics uploads failing — reloading the page');
    showToast('GRAPHICS CONTEXT DEAD — RELOADING…');
    window.setTimeout(function () { window.location.reload(); }, RELOAD_DELAY_MS);
  }

  // One heartbeat cycle. glOverride exists for the probes (the suite runs
  // on the forced-Canvas2D renderer, where no real WebGL context exists).
  function heartbeat(glOverride) {
    let gl = glOverride || null;
    if (!gl) {
      if (!watchCanvas) return 'skipped';
      gl = watchCanvas.getContext('webgl2') || watchCanvas.getContext('webgl');
    }
    if (!gl) return 'skipped'; // canvas-2d renderer: nothing to probe
    const ok = probeUpload(gl);
    failStreak = ok ? 0 : failStreak + 1;
    if (failStreak >= PROBE_FAIL_LIMIT) brokenContext();
    return ok;
  }

  function arm() {
    if (armed) return;
    armed = true;
    console.warn('[gl-recover] WebGL context lost — showing recovery toast');
    showToast('GRAPHICS DRIVER HUNG — RECOVERING…');
    window.clearTimeout(reloadTimer);
    reloadTimer = window.setTimeout(function () {
      console.warn('[gl-recover] no restore after ' + GL_RECOVER_MS + ' ms — reloading the page');
      showToast('STILL DOWN — RELOADING…');
      window.setTimeout(function () { window.location.reload(); }, RELOAD_DELAY_MS);
    }, GL_RECOVER_MS);
  }

  function disarm() {
    armed = false;
    failStreak = 0;
    window.clearTimeout(reloadTimer);
    console.log('[gl-recover] WebGL context restored — renderer back on');
    hideToast();
  }

  function attach(canvas) {
    watchCanvas = canvas;
    canvas.addEventListener('webglcontextlost', function () {
      // Phaser's own handler runs first and calls preventDefault(), so the
      // browser will attempt a restore; nothing to do but watch.
      arm();
    });
    canvas.addEventListener('webglcontextrestored', function () {
      // A "restored" event can still leave the context lost (Phaser logs
      // that case too) — verify before celebrating. And "not lost" is not
      // enough either: the 2026-12-15 corpse reported alive while every
      // upload failed, so probe an actual upload before disarming.
      window.setTimeout(function () {
        const gl = canvas.getContext('webgl2') || canvas.getContext('webgl');
        if (gl && gl.isContextLost()) {
          console.warn('[gl-recover] context still lost after restore — re-arming');
          arm();
        } else if (gl && !probeUpload(gl)) {
          console.warn('[gl-recover] context restored but uploads fail — re-arming');
          arm();
        } else {
          disarm();
        }
      }, RECHECK_MS);
    });
    if (!probeTimer) {
      probeTimer = window.setInterval(function () { heartbeat(); }, GL_PROBE_MS);
    }
  }

  function watch(game) {
    toast = document.getElementById('glToast');
    // The canvas appears when Phaser boots the renderer — DOMContentLoaded
    // at the latest, since bootGame() awaits network fetches before that.
    // Poll briefly rather than assume it is already there.
    function tryAttach(attempt) {
      const canvas = (game && game.canvas) || document.querySelector('canvas');
      if (canvas) { attach(canvas); return; }
      if (attempt < 40) window.setTimeout(function () { tryAttach(attempt + 1); }, 250);
      else console.warn('[gl-recover] no canvas found — context-loss guard not attached');
    }
    tryAttach(0);
  }

  return { watch: watch, GL_RECOVER_MS: GL_RECOVER_MS, probeUpload: probeUpload, heartbeat: heartbeat };
})();