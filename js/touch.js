// js/touch.js
// On-screen controls for phones and tablets (PLAN.md §3).
//
// Virtual buttons feed the same action names DustKeys polls, so updatePlayer()
// and the rest of the game never learn whether input came from keys or thumbs.
// Multi-touch is tracked per pointerId: every button keeps receiving its own
// pointer's up/cancel (via pointer capture) even when a thumb slides off it,
// and a button only releases when the last finger holding it lifts.
//
// Detection: a coarse pointer that also reports touch, or ?touch=1 to force
// the overlay on any device for testing. One phone = one seat (seat 0);
// split-screen on a phone isn't a thing.

const DustTouch = (() => {
  const params = new URLSearchParams(location.search);
  const forced = params.has('touch');
  const coarse = !!(window.matchMedia && window.matchMedia('(pointer: coarse)').matches);
  const touchy = ('ontouchstart' in window) || (navigator.maxTouchPoints || 0) > 0;
  const enabled = forced || (coarse && touchy);

  const SEAT = 0;
  const heldBy = new Map(); // button element -> Set(pointerId)

  function scene() {
    return window.dustValley && window.dustValley.scene
      ? window.dustValley.scene.getScene('dust-valley') : null;
  }

  function joinVisible() {
    const el = document.getElementById('join');
    return !!el && !el.classList.contains('hidden');
  }

  // ---- hold buttons (steer, gas, brake, boost, handbrake, interact) ----

  function releaseElement(el) {
    const action = el.getAttribute('data-touch');
    if (!action) return;
    el.classList.remove('on');
    DustKeys.setVirtual(SEAT, action, false);
  }

  function bindHold(el, action) {
    el.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      try { el.setPointerCapture(e.pointerId); } catch (err) { /* synthetic events */ }
      let set = heldBy.get(el);
      if (!set) { set = new Set(); heldBy.set(el, set); }
      const first = set.size === 0;
      set.add(e.pointerId);
      el.classList.add('on');
      if (first) DustKeys.setVirtual(SEAT, action, true);
    });
    const release = (e) => {
      const set = heldBy.get(el);
      if (!set || !set.has(e.pointerId)) return;
      set.delete(e.pointerId);
      if (set.size === 0) releaseElement(el);
    };
    el.addEventListener('pointerup', release);
    el.addEventListener('pointercancel', release);
    el.addEventListener('lostpointercapture', release);
  }

  // ---- tap buttons (car select, pause) ----

  function bindTap(el, action) {
    el.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      try { el.setPointerCapture(e.pointerId); } catch (err) { /* synthetic events */ }
      if (action === 'pause') {
        const s = scene();
        if (s && s.togglePause && !joinVisible()) s.togglePause();
      } else {
        DustKeys.setVirtual(SEAT, action, true);
      }
    });
    const release = () => {
      if (action !== 'pause') DustKeys.setVirtual(SEAT, action, false);
    };
    el.addEventListener('pointerup', release);
    el.addEventListener('pointercancel', release);
    el.addEventListener('lostpointercapture', release);
  }

  // ---- visibility: controls only once the game has started ----

  function refresh() {
    const ui = document.getElementById('touchUI');
    if (ui) ui.classList.toggle('on', enabled && !joinVisible());
    updateRotate();
  }

  function updateRotate() {
    const el = document.getElementById('rotate');
    if (!el) return;
    const portrait = !!(window.matchMedia && window.matchMedia('(orientation: portrait)').matches);
    el.classList.toggle('on', enabled && portrait);
  }

  function clearAll() {
    for (const [el] of heldBy) releaseElement(el);
    heldBy.clear();
  }

  function init() {
    if (!enabled) return;
    document.documentElement.classList.add('touch-mode');
    const ui = document.getElementById('touchUI');
    if (!ui) return;
    ui.addEventListener('contextmenu', (e) => e.preventDefault());
    for (const el of ui.querySelectorAll('[data-touch]')) {
      const action = el.getAttribute('data-touch');
      if (action === 'pause') bindTap(el, action);
      else bindHold(el, action);
    }
    window.addEventListener('blur', clearAll);
    window.addEventListener('orientationchange', updateRotate);
    if (window.matchMedia && window.matchMedia('(orientation: portrait)').addEventListener) {
      window.matchMedia('(orientation: portrait)').addEventListener('change', updateRotate);
    }
    // controls appear the moment the join panel hides (game start)
    const join = document.getElementById('join');
    if (join && window.MutationObserver) {
      new MutationObserver(refresh).observe(join, { attributes: true, attributeFilter: ['class'] });
    }
    refresh();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }

  return { enabled, refresh, clearAll };
})();