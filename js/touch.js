// js/touch.js
// On-screen controls for phones and tablets (PLAN.md §3).
//
// One drive stick (bottom-left) + F and boost buttons (bottom-right) + the
// rest of the buttons along the top. The stick is analog: its offset feeds
// DustKeys axes 'steerX' / 'throttleY', which cars.js prefers over binary
// holds; the buttons feed the same action names DustKeys polls, so
// updatePlayer() and the rest of the game never learn whether input came
// from keys or thumbs.
// Multi-touch is tracked per pointerId: every button keeps receiving its own
// pointer's up/cancel (via pointer capture) even when a thumb slides off it,
// and a button only releases when the last finger holding it lifts.
//
// Detection: a coarse pointer that also reports touch, or ?touch=1 to force
// the overlay on any device for testing. One phone = one seat (seat 0);
// split-screen on a phone isn't a thing. The game loads in any orientation —
// portrait just letterboxes the 640x400 canvas.
//
// Layout editing: tap MOVE to enter edit mode, drag any icon (the stick
// included) to reposition it, tap DONE when ready. Positions persist in
// localStorage, so left-handed and right-handed thumb setups each keep their
// own arrangement.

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

  // ---- drive stick: one knob = steer (x) + gas/brake (y), bottom-left ----
  // Analog: the knob's offset from center feeds DustKeys axes 'steerX' and
  // 'throttleY' (screen-up = forward); cars.js prefers a non-zero axis over
  // binary holds. Only one finger can own the stick at a time.

  let stick = null; // { el, knob, id }

  function stickMove(e) {
    if (!stick || e.pointerId !== stick.id) return;
    const r = stick.el.getBoundingClientRect();
    const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
    const kr = stick.knob.getBoundingClientRect();
    const maxR = Math.max(8, r.width / 2 - kr.width / 2);
    let dx = e.clientX - cx, dy = e.clientY - cy;
    const len = Math.hypot(dx, dy);
    if (len > maxR) { dx = dx / len * maxR; dy = dy / len * maxR; }
    stick.knob.style.transform = 'translate(' + dx + 'px,' + dy + 'px)';
    const nx = dx / maxR, ny = -dy / maxR; // screen y runs down; up = forward
    const dead = 0.15;
    DustKeys.setVirtualAxis(SEAT, 'steerX', Math.abs(nx) < dead ? 0 : nx);
    DustKeys.setVirtualAxis(SEAT, 'throttleY', Math.abs(ny) < dead ? 0 : ny);
  }

  function resetStick() {
    if (!stick) return;
    stick.id = null;
    stick.el.classList.remove('on');
    if (stick.knob) stick.knob.style.transform = '';
    DustKeys.setVirtualAxis(SEAT, 'steerX', 0);
    DustKeys.setVirtualAxis(SEAT, 'throttleY', 0);
  }

  function bindStick(el) {
    const knob = el.querySelector('#tcStickKnob') || el.firstElementChild;
    stick = { el, knob, id: null };
    el.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      if (editing) { startDrag(el, e); return; }
      stick.id = e.pointerId;
      try { el.setPointerCapture(e.pointerId); } catch (err) { /* synthetic events */ }
      el.classList.add('on');
      stickMove(e);
    });
    el.addEventListener('pointermove', (e) => {
      if (drag && drag.el === el) { moveDrag(e); return; }
      stickMove(e);
    });
    const release = (e) => {
      if (drag && drag.el === el) { endDrag(e); return; }
      if (stick.id !== e.pointerId) return;
      resetStick();
    };
    el.addEventListener('pointerup', release);
    el.addEventListener('pointercancel', release);
    el.addEventListener('lostpointercapture', release);
  }

  // ---- hold buttons (F ability, boost, handbrake, interact) ----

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
  }

  function clearAll() {
    abortDrag();
    resetStick();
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
      if (action === 'stick') bindStick(el);
      else if (action === 'pause') bindTap(el, action);
      else if (action === 'move') bindMove(el);
      else if (action === 'reset') bindReset(el);
      else bindHold(el, action);
      el.addEventListener('pointermove', moveDrag);
    }
    applyLayout();
    window.addEventListener('blur', clearAll);
    window.addEventListener('orientationchange', reclampLayout);
    window.addEventListener('resize', reclampLayout);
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