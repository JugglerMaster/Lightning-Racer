// js/gl-recover.js — WebGL context-loss guard (PLAN.md §33).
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
// ?glRecoverMs=<ms> overrides the wait (probes/tuning). Loaded before
// js/main.js on index.html and sandbox.html (byte-identical pages); the
// editor is pure canvas-2d and has no WebGL context to lose.
window.GlRecover = (function () {
  'use strict';

  const params = new URLSearchParams(window.location.search);
  const override = Number(params.get('glRecoverMs'));
  const GL_RECOVER_MS = override > 0 ? override : 5000;
  const FADE_MS = 700;        // matches #glToast's CSS opacity transition
  const RECHECK_MS = 1200;    // after a "restore", confirm the context lives
  const RELOAD_DELAY_MS = 600; // let the user read "RELOADING…" first

  function watch(game) {
    const toast = document.getElementById('glToast');
    let armed = false;
    let reloadTimer = null;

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
      window.clearTimeout(reloadTimer);
      console.log('[gl-recover] WebGL context restored — renderer back on');
      hideToast();
    }

    function attach(canvas) {
      canvas.addEventListener('webglcontextlost', function () {
        // Phaser's own handler runs first and calls preventDefault(), so the
        // browser will attempt a restore; nothing to do but watch.
        arm();
      });
      canvas.addEventListener('webglcontextrestored', function () {
        // A "restored" event can still leave the context lost (Phaser logs
        // that case too) — verify before celebrating.
        window.setTimeout(function () {
          const gl = canvas.getContext('webgl2') || canvas.getContext('webgl');
          if (gl && gl.isContextLost()) {
            console.warn('[gl-recover] context still lost after restore — re-arming');
            arm();
          } else {
            disarm();
          }
        }, RECHECK_MS);
      });
    }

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

  return { watch: watch, GL_RECOVER_MS: GL_RECOVER_MS };
})();
