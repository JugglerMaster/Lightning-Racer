// js/touch.js
// On-screen controls for phones and tablets (PLAN.md §3).
//
// A drive stick (bottom-left), F and boost buttons, and the rest of the
// buttons along the top — one cluster per seat (§23 below). The stick is
// analog: its offset feeds DustKeys axes 'steerX' / 'throttleY', which
// cars.js prefers over binary holds; the buttons feed the same action names
// DustKeys polls, so updatePlayer() and the rest of the game never learn
// whether input came from keys or thumbs.
// Multi-touch is tracked per pointerId: every button keeps receiving its own
// pointer's up/cancel (via pointer capture) even when a thumb slides off it,
// and a button only releases when the last finger holding it lifts.
//
// Detection: a coarse pointer that also reports touch, or ?touch=1 to force
// the overlay on any device for testing. The game loads in any orientation —
// portrait just letterboxes the 640x400 canvas.
//
// Two seats on one phone (§23, mirrored in §24): when the scene runs two
// local seats the overlay grows a second cluster (#touchUI.two). Seat 0 —
// the arrow-key player, whose screen half is the right one — keeps the
// bottom-right stick with its F/BOOST stacked above it; seat 1 gets the
// mirrored bottom-left stick + F/BOOST plus its own CYCLE / E / HAND row —
// top-left in landscape, stacked under seat 0's row in portrait, where the
// two rows can't share the top edge. In 1P seat 2's controls stay hidden.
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

  const LAYOUT_KEY = 'dustValleyTouchLayout';
  const heldBy = new Map(); // button element -> Set(pointerId)
  let layout = loadLayout();
  let editing = false;
  let drag = null; // { el, id, sx, sy, ox, oy, moved }
  let zoomWarned = false; // pinch-zoom slip-through told the player once

  function uiEl() {
    return document.getElementById('touchUI');
  }

  // seat routing (§23): a control carries data-seat, or sits inside a
  // container that does — every DustKeys virtual call goes to that seat's
  // input map, so two thumbs on one phone drive two independent cars
  function seatOf(el) {
    const holder = el.closest('[data-seat]');
    return holder ? Number(holder.getAttribute('data-seat')) || 0 : 0;
  }

  function scene() {
    return window.dustValley && window.dustValley.scene
      ? window.dustValley.scene.getScene('dust-valley') : null;
  }

  function joinVisible() {
    const el = document.getElementById('join');
    return !!el && !el.classList.contains('hidden');
  }

  // iOS Safari: the layout viewport can be larger than the visible area —
  // pinch-zoom drops visualViewport.scale below 1 and toolbars shrink the
  // visible height — so corner-anchored fixed elements clip off-screen.
  // Park the overlay box exactly on the visual viewport instead; the inline
  // styles are cleared (CSS default inset: 0) where the API is missing.
  function syncViewport() {
    const ui = uiEl();
    if (!ui) return;
    const vv = window.visualViewport;
    if (!vv) {
      ui.style.left = ui.style.top = ui.style.width = ui.style.height = '';
      return;
    }
    ui.style.left = vv.offsetLeft + 'px';
    ui.style.top = vv.offsetTop + 'px';
    ui.style.width = vv.width + 'px';
    ui.style.height = vv.height + 'px';
  }

  // The visible region in the same coordinate space getBoundingClientRect
  // reports (page space): the visual viewport's rect, or the whole window
  // where the API is missing.
  function visibleBounds() {
    const vv = window.visualViewport;
    if (!vv) return { left: 0, top: 0, right: window.innerWidth, bottom: window.innerHeight };
    return {
      left: vv.offsetLeft, top: vv.offsetTop,
      right: vv.offsetLeft + vv.width, bottom: vv.offsetTop + vv.height,
    };
  }

  // Backstop for viewport mechanics the box sync can't model: iOS Safari has
  // parked fixed/absolute UI at the wrong corner of the screen when zoomed or
  // panned, and old saved layouts can predate a smaller visible area. Measure
  // every control where it actually rendered; anything sticking out of the
  // visible region gets slid back with a transform. Deterministic — the
  // previous correction is cleared before measuring, so repeated heals can't
  // accumulate drift.
  function healOverflow() {
    const ui = uiEl();
    if (!ui || !ui.classList.contains('on')) return;
    const b = visibleBounds();
    const m = 4; // same margin clampXY keeps
    for (const el of ui.querySelectorAll('[data-touch]')) {
      const cs = getComputedStyle(el);
      if (cs.display === 'none' || cs.visibility === 'hidden') continue;
      el.style.transform = '';
      const r = el.getBoundingClientRect();
      if (r.width === 0 && r.height === 0) continue;
      const wantLeft = Math.min(Math.max(r.left, b.left + m), b.right - m - r.width);
      const wantTop = Math.min(Math.max(r.top, b.top + m), b.bottom - m - r.height);
      const dx = wantLeft - r.left, dy = wantTop - r.top;
      if (dx !== 0 || dy !== 0) {
        el.style.transform = 'translate(' + dx + 'px,' + dy + 'px)';
      }
    }
  }

  // rAF-throttled: iOS fires visualViewport resize repeatedly through a zoom
  // gesture and each pass forces layout, so coalesce to one per frame
  let healQueued = false;
  function scheduleHeal() {
    if (healQueued) return;
    healQueued = true;
    requestAnimationFrame(() => { healQueued = false; healOverflow(); });
  }

  // nested per-seat buckets: { 0: {action: {x,y}}, 1: {action: {x,y}} } (§23).
  // The old flat format (action -> {x,y}) migrates wholesale onto seat 0 — it
  // predates seat 2's cluster and belonged to whoever held the phone solo.
  function blankLayout() { return { 0: {}, 1: {} }; }

  function loadLayout() {
    let parsed;
    try {
      parsed = JSON.parse(localStorage.getItem(LAYOUT_KEY) || '{}');
    } catch (e) { parsed = null; }
    if (!parsed || typeof parsed !== 'object') return blankLayout();
    const keys = Object.keys(parsed);
    if (keys.length && keys.every((k) => k === '0' || k === '1')) {
      const out = blankLayout();
      for (const k of keys) {
        const bucket = parsed[k];
        if (!bucket || typeof bucket !== 'object') continue;
        for (const [action, pos] of Object.entries(bucket)) {
          if (pos && Number.isFinite(pos.x) && Number.isFinite(pos.y)) out[Number(k)][action] = pos;
        }
      }
      return out;
    }
    const out = blankLayout();
    for (const [action, pos] of Object.entries(parsed)) {
      if (pos && Number.isFinite(pos.x) && Number.isFinite(pos.y)) out[0][action] = pos;
    }
    return out;
  }

  function saveLayout() {
    try { localStorage.setItem(LAYOUT_KEY, JSON.stringify(layout)); } catch (e) { /* private mode */ }
  }

  function layoutBucket(seat) {
    const s = seat || 0;
    if (!layout[s]) layout[s] = {};
    return layout[s];
  }

  function hint(msg, seat) {
    const s = scene();
    const hud = s && s.huds ? s.huds[seat || 0] : null;
    if (hud && hud.popupText) showHudPopup(hud, msg);
  }

  // ---- saved layout: apply / clear / pull back on-screen after rotation ----

  // clamp against the overlay box (the visual-viewport-sized #touchUI), not
  // window.innerWidth/innerHeight — when iOS zooms or shows a toolbar the
  // window is bigger than the visible screen and clamping to it parks
  // controls off-screen. Hidden overlay / no rect -> window fallback.
  function clampXY(el, x, y) {
    const r = el.getBoundingClientRect();
    const w = r.width || 60, h = r.height || 60;
    const ui = uiEl();
    const br = ui ? ui.getBoundingClientRect() : null;
    const vw = (br && br.width) || window.innerWidth;
    const vh = (br && br.height) || window.innerHeight;
    return {
      x: Math.min(Math.max(4, x), vw - w - 4),
      y: Math.min(Math.max(4, y), vh - h - 4),
    };
  }

  function applyLayout() {
    const ui = uiEl();
    if (!ui) return;
    for (const el of ui.querySelectorAll('[data-touch]')) {
      const bucket = layout[seatOf(el)];
      const pos = bucket ? bucket[el.getAttribute('data-touch')] : null;
      if (pos && Number.isFinite(pos.x) && Number.isFinite(pos.y)) {
        // absolute inside #touchUI — the box tracks the visual viewport
        el.style.position = 'absolute';
        el.style.left = pos.x + 'px';
        el.style.top = pos.y + 'px';
      }
    }
  }

  function clearLayout() {
    layout = blankLayout();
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
      const bucket = layout[seatOf(el)];
      const pos = bucket ? bucket[action] : null;
      if (!pos) continue;
      const c = clampXY(el, pos.x, pos.y);
      if (c.x !== pos.x || c.y !== pos.y) { pos.x = c.x; pos.y = c.y; changed = true; }
      el.style.left = pos.x + 'px';
      el.style.top = pos.y + 'px';
    }
    if (changed) saveLayout();
  }

  // zoom / toolbar / rotation: re-anchor the overlay box, pull any saved
  // arrangement back into the (possibly smaller) visible area, then verify
  // every control actually rendered inside it
  function onViewportChange() {
    syncViewport();
    reclampLayout();
    // zoom slipped through prevention (accessibility zoom, exotic builds):
    // there is no public API to reset iOS zoom, so heal immediately instead
    // of waiting for the rAF pass, and tell the player what happened
    const vv = window.visualViewport;
    if (vv && vv.scale > 1.05) {
      healOverflow();
      if (!zoomWarned) {
        zoomWarned = true;
        hint('PINCH-ZOOM BLOCKED — CONTROLS REALIGNED');
      }
    }
    scheduleHeal();
  }

  // ---- pinch-zoom prevention (§18B): the viewport meta's maximum-scale /
  // user-scalable=no has been ignored by iOS Safari since iOS 10 and Android
  // Chrome force-zooms anyway; touch-action: none (set on html/body in
  // touch-mode) blocks pan and scroll but not the browser's pinch gesture on
  // every build. Block the gesture itself, before it applies:
  //   - WebKit's gesture* events fire before the zoom is applied — cancel them;
  //   - multi-finger touches are never game input (one finger per control,
  //     and the stick/buttons track their own pointers), so a second finger
  //     landing is a zoom attempt — cancel its touch events;
  //   - two quick taps in the same spot are a double-tap-zoom attempt — the
  //     second tap's default is cancelled (touch-action: manipulation already
  //     removes most of it; this catches builds that ignore that too).
  // Pointer events are untouched by all of this (they fire before touchstart
  // and aren't cancelled by it), so single-finger controls keep working. ----

  function bindZoomPrevention() {
    for (const name of ['gesturestart', 'gesturechange', 'gestureend']) {
      document.addEventListener(name, (e) => e.preventDefault());
    }
    const multi = (e) => { if (e.touches.length > 1) e.preventDefault(); };
    document.addEventListener('touchstart', multi, { passive: false });
    document.addEventListener('touchmove', multi, { passive: false });
    let lastTapT = 0, lastTapX = 0, lastTapY = 0;
    document.addEventListener('touchend', (e) => {
      const t = e.changedTouches && e.changedTouches[0];
      if (!t) { lastTapT = 0; return; }
      const now = performance.now();
      const dbl = now - lastTapT < 350
        && Math.abs(t.clientX - lastTapX) < 30 && Math.abs(t.clientY - lastTapY) < 30;
      if (dbl) {
        e.preventDefault();
        lastTapT = 0;
      } else {
        lastTapT = now;
        lastTapX = t.clientX;
        lastTapY = t.clientY;
      }
    }, { passive: false });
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
    drag.el.style.position = 'absolute';
    drag.el.style.left = p.x + 'px';
    drag.el.style.top = p.y + 'px';
    layoutBucket(seatOf(drag.el))[drag.el.getAttribute('data-touch')] = { x: p.x, y: p.y };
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

  // ---- drive sticks: one knob = steer (x) + gas/brake (y) per seat ----
  // Analog: the knob's offset from center feeds DustKeys axes 'steerX' and
  // 'throttleY' (screen-up = forward); cars.js prefers a non-zero axis over
  // binary holds. Only one finger can own a stick at a time, and each seat's
  // stick drives only its own seat's input map (§23).

  const sticks = Object.create(null); // seat -> { el, knob, id }

  function stickMove(state, e) {
    if (!state || e.pointerId !== state.id) return;
    const r = state.el.getBoundingClientRect();
    const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
    const kr = state.knob.getBoundingClientRect();
    const maxR = Math.max(8, r.width / 2 - kr.width / 2);
    let dx = e.clientX - cx, dy = e.clientY - cy;
    const len = Math.hypot(dx, dy);
    if (len > maxR) { dx = dx / len * maxR; dy = dy / len * maxR; }
    state.knob.style.transform = 'translate(' + dx + 'px,' + dy + 'px)';
    const nx = dx / maxR, ny = -dy / maxR; // screen y runs down; up = forward
    const dead = 0.15;
    const seat = seatOf(state.el);
    DustKeys.setVirtualAxis(seat, 'steerX', Math.abs(nx) < dead ? 0 : nx);
    DustKeys.setVirtualAxis(seat, 'throttleY', Math.abs(ny) < dead ? 0 : ny);
  }

  function resetStick(state) {
    if (!state) return;
    state.id = null;
    state.el.classList.remove('on');
    if (state.knob) state.knob.style.transform = '';
    const seat = seatOf(state.el);
    DustKeys.setVirtualAxis(seat, 'steerX', 0);
    DustKeys.setVirtualAxis(seat, 'throttleY', 0);
  }

  function resetAllSticks() {
    for (const seat in sticks) resetStick(sticks[seat]);
  }

  function bindStick(el) {
    const knob = el.querySelector('[id$="StickKnob"]') || el.firstElementChild;
    const state = { el, knob, id: null };
    sticks[seatOf(el)] = state;
    el.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      if (editing) { startDrag(el, e); return; }
      state.id = e.pointerId;
      try { el.setPointerCapture(e.pointerId); } catch (err) { /* synthetic events */ }
      el.classList.add('on');
      stickMove(state, e);
    });
    el.addEventListener('pointermove', (e) => {
      if (drag && drag.el === el) { moveDrag(e); return; }
      stickMove(state, e);
    });
    const release = (e) => {
      if (drag && drag.el === el) { endDrag(e); return; }
      if (state.id !== e.pointerId) return;
      resetStick(state);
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
    DustKeys.setVirtual(seatOf(el), action, false);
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
      if (first) DustKeys.setVirtual(seatOf(el), action, true);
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
        DustKeys.setVirtual(seatOf(el), action, true);
      }
    });
    const release = (e) => {
      if (drag && drag.el === el) { endDrag(e); return; }
      if (action !== 'pause') DustKeys.setVirtual(seatOf(el), action, false);
    };
    el.addEventListener('pointerup', release);
    el.addEventListener('pointercancel', release);
    el.addEventListener('lostpointercapture', release);
  }

  // ---- CYCLE: one button replaces the six car buttons (§18). Each tap
  // advances to the next car in the roster (wrapping) through the same
  // switchCar path the number keys use — same shop gating (parked at the
  // mechanic, speed <= 45), same popup / engine sound. The label
  // reads out the car this seat is driving, so the tap target doubles as the
  // roster readout; keyboard swaps keep it honest via main.js.
  // §50 online: the server's sim owns the swap — the tap queues the car key
  // the number keys would press instead of switching locally. ----

  function cycleTap(seat) {
    const s = scene();
    if (!s || !s.locals || joinVisible()) return;
    const local = s.locals[seat || 0];
    if (!local || !local.roster || !local.roster.length || !local.player) return;
    const player = local.player;
    const speed = player.speed || 0;
    const mech = typeof INTERACT !== 'undefined' && INTERACT.mechanic;
    const nearMech = !!mech
      && Math.hypot(player.container.x - mech.x, player.container.y - mech.y) < mech.r;
    if (!nearMech || speed > 45) {
      // same refusal the keyboard path gives: the shop gate is the shop gate
      hint(nearMech ? 'STOP AT THE SHOP' : 'SWAP CARS AT THE MECHANIC SHOP', seat);
      return;
    }
    const next = (local.current + 1) % local.roster.length;
    if (local.net && local.net.joined) {
      // queue the car key for the target index (car{i} selects roster index
      // i-1); the sim gates + switches, and the row's car field syncs
      // local.current back through the remote manager
      const queue = window.DustKeys && DustKeys.pressQueues
        && DustKeys.pressQueues[local.seat];
      if (queue) queue.add('car' + (next + 1));
      return;
    }
    if (!window.switchCar || !switchCar(s, local, next)) return;
    if (local.net) {
      local.net.setCar(local.roster[next].key);
      // §58: a swap lands the car on STOCK paint — the cookie follows
      local.net.setScheme(null);
    }
    if (s.showPopup) s.showPopup('NOW DRIVING ' + local.roster[next].name.toUpperCase(), seat);
    syncCycleLabel();
  }

  // keep every CYCLE readout in sync with the car its seat drives
  function syncCycleLabel() {
    const ui = uiEl();
    if (!ui) return;
    const s = scene();
    for (const btn of ui.querySelectorAll('[data-touch="cycle"]')) {
      const local = s && s.locals ? s.locals[seatOf(btn)] : null;
      const car = local && local.roster ? local.roster[local.current] : null;
      btn.textContent = car ? car.name.toUpperCase() : 'CYCLE';
    }
  }

  function bindCycle(el) {
    let downId = null;
    el.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      if (editing) { startDrag(el, e); return; }
      try { el.setPointerCapture(e.pointerId); } catch (err) { /* synthetic events */ }
      downId = e.pointerId;
      el.classList.add('on');
    });
    const release = (e) => {
      if (drag && drag.el === el) { endDrag(e); return; }
      el.classList.remove('on');
      if (e.pointerId !== downId) return;
      downId = null;
      // fires on press-and-release over the button, not on landing: a stray
      // thumb that slides across the row shouldn't swap the car
      cycleTap(seatOf(el));
    };
    const cancel = (e) => {
      if (drag && drag.el === el) { endDrag(e); return; }
      el.classList.remove('on');
      downId = null;
    };
    el.addEventListener('pointerup', release);
    el.addEventListener('pointercancel', cancel);
    // capture lost without an up (browser took the pointer back): no tap
    el.addEventListener('lostpointercapture', cancel);
  }

  // ---- SCHEME (§58): the paintway cycle — each tap advances this seat's car
  // through its baked AI colourways (STOCK → scheme A → scheme B → STOCK)
  // through the same shop gate as the car swap (parked at the mechanic,
  // speed <= 45). The label reads out the active paintway, so the tap target
  // doubles as the scheme readout. §50 online: the server's sim owns the
  // cycle — the tap queues the scheme press instead of switching locally. ----

  function schemeTap(seat) {
    const s = scene();
    if (!s || !s.locals || joinVisible()) return;
    const local = s.locals[seat || 0];
    if (!local || !local.roster || !local.roster.length || !local.player) return;
    const player = local.player;
    const speed = player.speed || 0;
    const mech = typeof INTERACT !== 'undefined' && INTERACT.mechanic;
    const nearMech = !!mech
      && Math.hypot(player.container.x - mech.x, player.container.y - mech.y) < mech.r;
    if (!nearMech || speed > 45) {
      // same refusal the keyboard path gives: the shop gate is the shop gate
      hint(nearMech ? 'STOP AT THE SHOP' : 'SCHEME AT THE SHOP', seat);
      return;
    }
    const car = local.roster[local.current];
    const pair = typeof CAR_SCHEME_KEYS !== 'undefined' && CAR_SCHEME_KEYS[car.key];
    if (!pair || !pair.length) {
      // Sparkle/Blaze: review schemes, but no baked AI variants to drive as
      hint('NO SCHEME FOR ' + car.name.toUpperCase(), seat);
      return;
    }
    if (local.net && local.net.joined) {
      // queue the press the keyboard path sends — the sim gates + cycles,
      // and the row's sc field syncs the texture back through remote.js
      const queue = window.DustKeys && DustKeys.pressQueues
        && DustKeys.pressQueues[local.seat];
      if (queue) queue.add('scheme');
      return;
    }
    const key = cycleScheme(s, local);
    // keep the persistence cookie in step (the same place offline car swaps
    // write dv_car — join re-sends the value)
    if (local.net) local.net.setScheme(key);
    if (s.showPopup) {
      s.showPopup(key ? 'PAINTWAY ' + schemeLabel(key) : 'STOCK PAINT', seat);
    }
    syncSchemeLabel();
  }

  // the scheme readout: every seat's SCHEME button names the paintway its
  // seat drives (STOCK when the overlay is off)
  function schemeLabel(key) {
    const names = typeof CAR_SCHEME_NAMES !== 'undefined' ? CAR_SCHEME_NAMES : null;
    return key && names && names[key] ? names[key] : 'STOCK';
  }

  function syncSchemeLabel() {
    const ui = uiEl();
    if (!ui) return;
    const s = scene();
    for (const btn of ui.querySelectorAll('[data-touch="scheme"]')) {
      const local = s && s.locals ? s.locals[seatOf(btn)] : null;
      btn.textContent = local ? schemeLabel(local.scheme) : 'STOCK';
    }
  }

  function bindScheme(el) {
    let downId = null;
    el.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      if (editing) { startDrag(el, e); return; }
      try { el.setPointerCapture(e.pointerId); } catch (err) { /* synthetic events */ }
      downId = e.pointerId;
      el.classList.add('on');
    });
    const release = (e) => {
      if (drag && drag.el === el) { endDrag(e); return; }
      el.classList.remove('on');
      if (e.pointerId !== downId) return;
      downId = null;
      // fires on press-and-release over the button, not on landing (the
      // CYCLE rule): a stray thumb sliding across the row shouldn't repaint
      schemeTap(seatOf(el));
    };
    const cancel = (e) => {
      if (drag && drag.el === el) { endDrag(e); return; }
      el.classList.remove('on');
      downId = null;
    };
    el.addEventListener('pointerup', release);
    el.addEventListener('pointercancel', cancel);
    el.addEventListener('lostpointercapture', cancel);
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

  // ---- ?vvp=1: live viewport telemetry for debugging clipped UI on a phone
  // (Safari's console is awkward to reach mid-session; this strip travels in a
  // screenshot). Shows the visual viewport, the overlay box, and any control
  // rendering outside the visible region. ----

  function initVvpDebug() {
    if (!params.has('vvp')) return;
    const el = document.createElement('div');
    el.id = 'vvpDebug';
    el.classList.add('on');
    document.body.appendChild(el);
    const update = () => {
      const vv = window.visualViewport;
      const ui = uiEl();
      const br = ui ? ui.getBoundingClientRect() : { left: 0, top: 0, width: 0, height: 0 };
      const b = visibleBounds();
      const off = [];
      if (ui) {
        for (const c of ui.querySelectorAll('[data-touch]')) {
          if (getComputedStyle(c).display === 'none') continue;
          const r = c.getBoundingClientRect();
          if (r.left < b.left - 0.5 || r.top < b.top - 0.5 ||
              r.right > b.right + 0.5 || r.bottom > b.bottom + 0.5) {
            off.push(c.id || c.getAttribute('data-touch'));
          }
        }
      }
      const vvTxt = vv
        ? `${Math.round(vv.width)}x${Math.round(vv.height)} @${Math.round(vv.offsetLeft)},${Math.round(vv.offsetTop)} s${(vv.scale || 1).toFixed(2)}`
        : 'none';
      el.textContent =
        `vv ${vvTxt} | win ${window.innerWidth}x${window.innerHeight}` +
        ` | box ${Math.round(br.width)}x${Math.round(br.height)} @${Math.round(br.left)},${Math.round(br.top)}` +
        (off.length ? ` | OFF: ${off.join(',')}` : ' | all on-screen');
    };
    update();
    setInterval(update, 1000);
    window.addEventListener('resize', update);
    if (window.visualViewport) window.visualViewport.addEventListener('resize', update);
  }

  // ---- visibility: controls only once the game has started ----

  // seat count for the overlay: the scene's locals are authoritative once the
  // game boots, the saved seat count covers the pre-boot window (§23)
  function seatCount() {
    const s = scene();
    if (s && Array.isArray(s.locals) && s.locals.length) return s.locals.length;
    return window.DustLocal ? DustLocal.count() : 1;
  }

  function refresh() {
    const ui = uiEl();
    if (ui) ui.classList.toggle('on', enabled && !joinVisible());
    // §23: seat 2's cluster (second stick, F/BOOST, top row) only exists while
    // the scene runs two local seats
    if (ui) ui.classList.toggle('two', seatCount() >= 2);
    // the box may have changed while the join panel was up (rotation during
    // lobby) — re-anchor and re-clamp the moment the controls appear
    syncViewport();
    reclampLayout();
    scheduleHeal();
    // the CYCLE readout follows the seat's current car (§18) — re-sync when
    // the controls appear (join / rejoin can change the roster pick); §58's
    // SCHEME readout follows the seat's paintway overlay the same way
    syncCycleLabel();
    syncSchemeLabel();
    // iOS settles toolbar / zoom state a beat after the join panel hides —
    // re-check once more on a delay
    setTimeout(scheduleHeal, 400);
    setTimeout(scheduleHeal, 1500);
  }

  function clearAll() {
    abortDrag();
    resetAllSticks();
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
      else if (action === 'pause' || action === 'service') bindTap(el, action);
      else if (action === 'cycle') bindCycle(el);
      else if (action === 'scheme') bindScheme(el);
      else if (action === 'move') bindMove(el);
      else if (action === 'reset') bindReset(el);
      else bindHold(el, action);
      el.addEventListener('pointermove', moveDrag);
    }
    bindZoomPrevention();
    applyLayout();
    syncViewport();
    scheduleHeal();
    window.addEventListener('blur', clearAll);
    window.addEventListener('focus', scheduleHeal);
    window.addEventListener('orientationchange', onViewportChange);
    window.addEventListener('resize', onViewportChange);
    // iOS fires visualViewport resize/scroll when pinch-zoom or the toolbars
    // change the visible area — window resize alone misses those
    const vv = window.visualViewport;
    if (vv) {
      vv.addEventListener('resize', onViewportChange);
      vv.addEventListener('scroll', onViewportChange);
    }
    // controls appear the moment the join panel hides (game start)
    const join = document.getElementById('join');
    if (join && window.MutationObserver) {
      new MutationObserver(refresh).observe(join, { attributes: true, attributeFilter: ['class'] });
    }
    refresh();
    initVvpDebug();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }

  // §54 SERVICE: dim every seat's SERVICE button while that seat's errand is
  // in flight (a pending request waiting for GO, or an active ai.svc queue) —
  // a second tap would be a no-op anyway, so make it visibly inert. Called
  // once per frame from main.js.
  function syncServiceState() {
    const ui = uiEl();
    if (!ui) return;
    const s = scene();
    for (const btn of ui.querySelectorAll('[data-touch="service"]')) {
      const seat = seatOf(btn);
      const local = s && s.locals ? s.locals[seat] : null;
      const running = !!(local && local.ai && local.ai.svc && local.ai.svc.length);
      const pending = !!(window.DustAutopilot && DustAutopilot.servicePending
        && DustAutopilot.servicePending(seat));
      btn.classList.toggle('busy', running || pending);
    }
  }

  return {
    enabled, refresh, clearAll, syncCycleLabel, syncServiceState,
    syncSchemeLabel,
    isEditing: () => editing,
    layout: () => layout,
    // gamepad.js's RB cycle path (§29): shop gating + refusal hint live here
    cycleSeat: cycleTap,
  };
})();

// top-level const bindings don't become window properties — main.js syncs the
// CYCLE readout after a keyboard car swap behind a window.DustTouch guard (§18)
window.DustTouch = DustTouch;