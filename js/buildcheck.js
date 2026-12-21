// js/buildcheck.js — the stale-build handshake (§26 addendum).
//
// The symptom this kills: a tab left open across a redeploy keeps running the
// OLD js forever. Cache-Control: no-cache only helps the NEXT page load — an
// open tab never revalidates, so a player can drive for minutes against brand-
// new server code with stale client mechanics (this is exactly how the §26
// gust blow "didn't work" in real play while every fresh-browser probe passed).
//
// server.py stamps the page at load (window.DV_BUILD, injected into <head>)
// and serves the same id at /api/build. This module polls it; on drift it
// shows a toast and reloads itself. Pages served without the stamp (file://,
// the editor) opt out silently.
//
// The first check runs at load, not 30 s in: a page that reached the browser
// stale (a cache entry that predated the no-cache headers, or a bfcache resume
// that revalidated nothing) is caught BEFORE the player is in — the reload
// lands while the scene is still booting instead of yanking them mid-drive.
// A page that just loaded from the server matches by construction, so fresh
// first loads never wave; the 30 s cycle still covers tabs left open across a
// redeploy (§26 proper).
(() => {
  const expected = window.DV_BUILD;
  if (typeof expected !== 'string' || !expected) return;

  const POLL_MS = 30_000;
  const RELOAD_DELAY_MS = 1_200; // let the toast land before the reload
  let reloading = false;
  let inFlight = false;

  function showToast(msg) {
    if (document.getElementById('dv-build-toast')) return;
    const el = document.createElement('div');
    el.id = 'dv-build-toast';
    el.textContent = msg;
    el.style.cssText = [
      'position:fixed', 'top:18px', 'left:50%', 'transform:translateX(-50%)',
      'z-index:99999', 'padding:10px 18px', 'border-radius:10px',
      'background:rgba(20, 16, 10, 0.92)', 'color:#f0e6d2',
      'font:600 15px/1.3 "Trebuchet MS", sans-serif', 'text-align:center',
      'border:1px solid rgba(240, 220, 170, 0.35)',
      'box-shadow:0 4px 18px rgba(0,0,0,0.45)', 'pointer-events:none',
      'transition:opacity 0.4s', 'opacity:1',
    ].join(';');
    (document.body || document.documentElement).appendChild(el);
  }

  async function poll() {
    if (reloading || inFlight) return;
    inFlight = true;
    try {
      const res = await fetch('api/build', { cache: 'no-store' });
      if (res.ok) {
        const data = await res.json();
        if (data && typeof data.build === 'string' && data.build !== expected) {
          reloading = true;
          showToast('Server updated to a new build — reloading…');
          const el = document.getElementById('dv-build-toast');
          if (el) setTimeout(() => { el.style.opacity = '0'; }, RELOAD_DELAY_MS - 400);
          setTimeout(() => location.reload(), RELOAD_DELAY_MS);
          return;
        }
      }
    } catch (e) {
      // server restarting / offline: keep the old tab alive, retry next tick
    } finally {
      inFlight = false;
    }
    setTimeout(poll, POLL_MS);
  }

  // First check at load: a page that just came off the server matches by
  // construction and falls straight into the 30 s cycle; a stale one is
  // caught before the player is in.
  poll();

  // A bfcache resume re-runs no script and revalidates nothing — the restored
  // page can be hours old. Re-check the moment it comes back instead of
  // trusting the frozen timer.
  window.addEventListener('pageshow', (e) => {
    if (e.persisted) poll();
  });
})();