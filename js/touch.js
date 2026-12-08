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
//
// Layout editing: tap MOVE to enter edit mode, drag any icon to reposition it,
// tap DONE when ready. Positions persist in localStorage, so left-handed and
// right-handed thumb setups each keep their own arrangement.

const DustTouch = (() => {
  const params = new URLSearchParams(location.search);
  const forced = params.has('touch');
  const coarse = !!(window.matchMedia && window.matchMedia('(pointer: coarse)').matches);
  const touchy = ('ontouchstart' in window) || (navigator.maxTouchPoints || 0) > 0;
  const enabled = forced || (coarse && touchy);

  const SEAT = 0;
  const LAYOUT_KEY = 'dustValleyTouchLayout';
  const heldBy = new Map(); // button element -> Set(pointerId)
  let layout = loadLayout();
  let editing = false;
  let drag = null; // { el, id, sx, sy, ox, oy, moved }

  function uiEl() {
    return document.getElementById('touchUI');
  }

  function scene() {
    return window.dustValley && window.dustValley.scene
      ? window.dustValley.scene.getScene('dust-valley') : null;
  }

  function joinVisible() {
    const el = document.getElementById('join');
    return !!el && !el.classList.contains('hidden');
  }

  function loadLayout() {
    try {
      const parsed = JSON.parse(localStorage.getItem(LAYOUT_KEY) || '{}');
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch (e) { return {}; }
  }

  function saveLayout() {
    try { localStorage.setItem(LAYOUT_KEY, JSON.stringify(layout)); } catch (e) { /* private mode */ }
  }

  function hint(msg) {
    const s = scene();
    const hud = s && s.huds && s.huds[0];
    if (hud && hud.popupText) showHudPopup(hud, msg);
  }

  // ---- saved layout: apply / clear / pull back on-screen after rotation ----

  function clampXY(el, x, y) {
    const r = el.getBoundingClientRect();
    const w = r.width || 60, h = r.height || 60;
    return {
      x: Math.min(Math.max(4, x), window.innerWidth - w - 4),
      y: Math.min(Math.max(4, y), window.innerHeight - h - 4),
    };
  }

  function applyLayout() {
    const ui = uiEl();
    if (!ui) return;
    for (const el of ui.querySelectorAll('[data-touch]')) {
      const pos = layout[el.getAttribute('data-touch')];
      if (pos && Number.isFinite(pos.x) && Number.isFinite(pos.y)) {
        el.style.position = 'fixed';
        el.style.left = pos.x + 'px';
        el.style.top = pos.y + 'px';
      }
    }
  }

  function clearLayout() {
    layout = {};
    saveLayout();
    const ui = uiEl();
    if (!ui) return;
    for (const el of ui.querySelectorAll('[data-touch]')) {
      el.style.position = '';
      el.style.left = '';
      el.style.top = '';
    }
  }

  // rotation / resize can push saved positions off-screen — pull them back in
  function reclampLayout() {
    const ui = uiEl();
    if (!ui) return;
    let changed = false;
    for (const el of ui.querySelectorAll('[data-touch]')) {
      const action = el.getAttribute('data-touch');
      if (action === 'reset') continue;
      const pos = layout[action];
      if (!pos) continue;
      const c = clampXY(el, pos.x, pos.y);
      if (c.x !== pos.x || c.y !== pos.y) { pos.x = c.x; pos.y = c.y; changed = true; }
      el.style.left = pos.x + 'px';
      el.style.top = pos.y + 'px';
    }
    if (changed) saveLayout();
  }

  // ---- drag-to-move (edit mode) ----

  function startDrag(el, e) {
    const r = el.getBoundingClientRect();
    drag = { el, id: e.pointerId, sx: e.clientX, sy: e.clientY, ox: r.left, oy: r.top, moved: false };
    try { el.setPointerCapture(e.pointerId); } catch (err) { /* synthetic events */ }
    el.classList.add('dragging');
  }

  function moveDrag(e) {
    if (!drag || e.pointerId !== drag.id) return;
    const dx = e.clientX - drag.sx, dy = e.clientY - drag.sy;
    if (!drag.moved && Math.abs(dx) + Math.abs(dy) > 6) drag.moved = true;
    if (!drag.moved) return;
    const p = clampXY(drag.el, drag.ox + dx, drag.oy + dy);
    drag.el.style.position = 'fixed';
    drag.el.style.left = p.x + 'px';
    drag.el.style.top = p.y + 'px';
    layout[drag.el.getAttribute('data-touch')] = { x: p.x, y: p.y };
  }

  // returns true when the gesture actually moved the icon (vs. a tap)
  function endDrag(e) {
    if (!drag || e.pointerId !== drag.id) return false;
    const moved = drag.moved;
    drag.el.classList.remove('dragging');
    drag = null;
    if (moved) saveLayout();
    return moved;
  }

  function abortDrag() {
    if (!drag) return;
    drag.el.classList.remove('dragging');
    drag = null;
  }

  function setEditing(on) {
    editing = on;
    const ui = uiEl();
    if (ui) ui.classList.toggle('editing', on);
    const move = ui && ui.querySelector('[data-touch="move"]');
    if (move) move.textContent = on ? 'DONE' : 'MOVE';
    if (on) clearAll(); // a thumb still holding gas shouldn't drive during edits
    hint(on ? 'DRAG ICONS TO MOVE — TAP DONE WHEN READY' : 'TOUCH LAYOUT SAVED');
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
      if (editing) { startDrag(el, e); return; }
      try { el.setPointerCapture(e.pointerId); } catch (err) { /* synthetic events */ }
      let set = heldBy.get(el);
      if (!set) { set = new Set(); heldBy.set(el, set); }
      const first = set.size === 0;
      set.add(e.pointerId);
      el.classList.add('on');
      if (first) DustKeys.setVirtual(SEAT, action, true);
    });
    const release = (e) => {
      if (drag && drag.el === el) { endDrag(e); return; }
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
      if (editing) { startDrag(el, e); return; }
      try { el.setPointerCapture(e.pointerId); } catch (err) { /* synthetic events */ }
      if (action === 'pause') {
        const s = scene();
        if (s && s.togglePause && !joinVisible()) s.togglePause();
      } else {
        DustKeys.setVirtual(SEAT, action, true);
      }
    });
    const release = (e) => {
      if (drag && drag.el === el) { endDrag(e); return; }
      if (action !== 'pause') DustKeys.setVirtual(SEAT, action, false);
    };
    el.addEventListener('pointerup', release);
    el.addEventListener('pointercancel', release);
    el.addEventListener('lostpointercapture', release);
  }

  // ---- MOVE / DONE: tap outside edit mode to enter, tap (no drag) inside to
  // leave; dragging it moves it like any other icon ----

  function bindMove(el) {
    el.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      if (editing) { startDrag(el, e); return; }
      try { el.setPointerCapture(e.pointerId); } catch (err) { /* synthetic events */ }
    });
    el.addEventListener('pointerup', (e) => {
      if (drag && drag.el === el) {
        if (!endDrag(e)) setEditing(false);
        return;
      }
      if (!editing) setEditing(true);
    });
    el.addEventListener('pointercancel', (e) => { if (drag && drag.el === el) abortDrag(); });
  }

  // ---- RESET: only visible in edit mode; drops the saved arrangement ----

  function bindReset(el) {
    el.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      try { el.setPointerCapture(e.pointerId); } catch (err) { /* synthetic events */ }
    });
    el.addEventListener('pointerup', () => {
      if (!editing) return;
      clearLayout();
      hint('TOUCH LAYOUT RESET');
    });
  }

  // ---- visibility: controls only once the game has started ----

  function refresh() {
    const ui = uiEl();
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
    abortDrag();
    for (const [el] of heldBy) releaseElement(el);
    heldBy.clear();
  }

  function init() {
    if (!enabled) return;
    document.documentElement.classList.add('touch-mode');
    const ui = uiEl();
    if (!ui) return;
    ui.addEventListener('contextmenu', (e) => e.preventDefault());
    for (const el of ui.querySelectorAll('[data-touch]')) {
      const action = el.getAttribute('data-touch');
      if (action === 'pause') bindTap(el, action);
      else if (action === 'move') bindMove(el);
      else if (action === 'reset') bindReset(el);
      else bindHold(el, action);
      el.addEventListener('pointermove', moveDrag);
    }
    applyLayout();
    window.addEventListener('blur', clearAll);
    window.addEventListener('orientationchange', () => { updateRotate(); reclampLayout(); });
    window.addEventListener('resize', reclampLayout);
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

  return {
    enabled, refresh, clearAll,
    isEditing: () => editing,
    layout: () => layout,
  };
})();