// js/jitter.js — ?jitter=1 driving-judder sampler.
//
// Since §50 the server owns the sim (server.py TICK_HZ = 60, one snapshot
// broadcast per tick) and the client renders interpolated positions
// (remote.js k = 1 - exp(-dt*18), snap only past 400 px). Judder can
// therefore come from three layers with different signatures, and this
// overlay tells them apart on the player's own machine:
//
//   frames     the browser's frame pacing (rAF deltas). Spikes mean the
//              tab can't hold 60 fps — CPU/GPU saturation, a software-GL
//              fallback, or GC stalls.
//   snapshots  the arrival cadence of 'snapshot' messages. Gaps mean the
//              server tick or the network is the source, not the renderer.
//   longtask   main-thread stalls > 50 ms (PerformanceObserver).
//
// Gated behind ?jitter=1 — main.js enableSeat starts it for seat 0 only, so
// normal play never loads it and no probe sees it. Read-only: nothing here
// feeds back into the sim.
(function () {
  'use strict';

  const WINDOW = 600;      // sample cap (~10 s at 60 fps)
  const REFRESH_MS = 500;  // DOM refresh cadence

  function pct(sorted, p) {
    if (!sorted.length) return NaN;
    return sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))];
  }

  function fmt(x, unit) {
    return Number.isFinite(x) ? x.toFixed(1) + (unit || '') : '–';
  }

  function start(scene, net) {
    if (window.__dustJitter) return; // once per page
    window.__dustJitter = true;

    // ---- overlay (DOM, not Pixi: zero renderer cost, reads like a console) ----
    const el = document.createElement('div');
    el.style.cssText = 'position:fixed;top:8px;right:8px;z-index:9999;' +
      'pointer-events:none;white-space:pre;font:11px/1.45 ui-monospace,Consolas,monospace;' +
      'color:#b8e6c8;background:rgba(10,8,6,.78);padding:6px 9px;border-radius:6px;' +
      'border:1px solid rgba(150,220,170,.25)';
    document.body.appendChild(el);

    // ---- samples ----
    const frames = []; // rAF deltas, ms
    const snaps = [];  // snapshot arrival gaps, ms
    let longTasks = 0;
    let lastFrame = 0;
    let lastSnap = 0;
    const t0 = performance.now();

    const tick = (now) => {
      if (lastFrame) frames.push(now - lastFrame);
      lastFrame = now;
      if (frames.length > WINDOW) frames.splice(0, frames.length - WINDOW);
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);

    net.on('snapshot', () => {
      const now = performance.now();
      if (lastSnap) snaps.push(now - lastSnap);
      lastSnap = now;
      if (snaps.length > WINDOW) snaps.splice(0, snaps.length - WINDOW);
    });

    if (typeof PerformanceObserver === 'function' &&
        PerformanceObserver.supportedEntryTypes &&
        PerformanceObserver.supportedEntryTypes.indexOf('longtask') >= 0) {
      try {
        new PerformanceObserver((list) => {
          longTasks += list.getEntries().length;
        }).observe({ entryTypes: ['longtask'] });
      } catch (e) { /* unsupported engine — the row stays 0 */ }
    }

    // ---- refresh ----
    const rendererName = () => {
      const t = scene.game && scene.game.renderer && scene.game.renderer.type;
      // Phaser renderer constants: CANVAS = 1, WEBGL = 2
      return t === 2 ? 'WebGL' : t === 1 ? 'Canvas2D' : 'renderer?';
    };

    const refresh = () => {
      const fs = frames.slice().sort((a, b) => a - b);
      const ss = snaps.slice().sort((a, b) => a - b);
      const fP95 = pct(fs, 0.95);
      const fMax = fs.length ? fs[fs.length - 1] : NaN;
      const sP95 = pct(ss, 0.95);
      const sMax = ss.length ? ss[ss.length - 1] : NaN;
      const frameMean = frames.length > 10
        ? frames.reduce((a, b) => a + b, 0) / frames.length : NaN;
      const fps = frameMean > 0 ? 1000 / frameMean : NaN;
      const snapMean = ss.length > 4
        ? ss.reduce((a, b) => a + b, 0) / ss.length : NaN;
      const snapRate = snapMean > 0 ? 1000 / snapMean : NaN;

      let verdict;
      if (frames.length < 30) {
        verdict = 'warming up…';
      } else {
        const parts = [];
        // > 22 ms p95 ≈ dropping below 45 fps on the 95th percentile frame
        if (fP95 > 22) parts.push('frames judder → CPU/GPU saturation');
        // snapshots should land every ~16.7 ms (per-tick broadcast); a p95
        // over 25 ms or any 80 ms+ hole is a server-tick/network gap
        if (sP95 > 25 || sMax > 80) parts.push('snapshots judder → server tick or network');
        if (!parts.length) {
          verdict = 'frames + snapshots steady — judder is elsewhere (camera/effects?)';
        } else {
          verdict = parts.join(' · ');
        }
      }

      const note = rendererName() === 'Canvas2D'
        ? '\nnote: Canvas2D software rendering — CPU-bound by design' : '';
      el.textContent =
        'DUST JITTER · ' + ((performance.now() - t0) / 1000).toFixed(0) + ' s\n' +
        'fps       ' + fmt(fps) +
        '   frame p95 ' + fmt(fP95, ' ms') + '  max ' + fmt(fMax, ' ms') + '\n' +
        'snapshots ' + fmt(snapRate, '/s') +
        '   gap p95 ' + fmt(sP95, ' ms') + '  max ' + fmt(sMax, ' ms') + '\n' +
        'longtask  ' + longTasks +
        '   renderer ' + rendererName() + '\n' +
        verdict + note;
    };
    setInterval(refresh, REFRESH_MS);
  }

  window.DustJitter = { start };
})();
