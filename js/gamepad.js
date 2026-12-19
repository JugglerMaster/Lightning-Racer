// js/gamepad.js — gamepad support (§29, reworked by §55): arcade mapping,
// CONTROLS-assigned seats.
//
// A pad drives a seat by feeding the same DustKeys virtual path the touch
// overlay uses (§3/§23) — cars.js, the HUD and the net layer never learn the
// difference between keys, thumbs and a controller. Polling (instead of the
// gamepadconnected event) because Firefox only starts reporting button state
// after the page has seen a user gesture, and a sparse getGamepads() array
// needs re-reading every frame anyway; the rAF loop pauses with the tab, which
// is exactly when input shouldn't flow.
//
// Default arcade layout (standard mapping — Firefox reports Xbox/PS/Switch
// pads as standard). The buttons are defaults from DustKeys' pad bind table —
// every one is remappable in CONTROLS (the pad column, §29):
//   left stick X   steer (analog axis, deadzone — structural, not remappable)
//   A              accelerate          X   boost
//   B              brake / reverse     Y   car ability
//   LB             interact            RB  cycle car (next)
//   RS click       handbrake           D-pad ←/→  binary steer fallback
//   Select         mute                Start   pause
//
// §55: seats are no longer press-to-claim. Each seat declares its input device
// at login (KEYBOARD / GAMEPAD, DustKeys.deviceMode) and a GAMEPAD seat is
// driven only by the pad assigned to it in the CONTROLS panel's GAMEPAD
// ASSIGNMENT row (session-only; the button table keeps persisting as §29
// built it). An unassigned pad does nothing but toast a CONTROLS hint on
// input; a keyboard-mode seat ignores pads entirely, even an assigned one; a
// gamepad-mode seat with no pad assigned simply stays still — no seat is ever
// taken by a stray press and no pairing survives a reload. Disconnect drops
// the pad's holds and clears the assignment pointing at it, so a reconnecting
// pad must be reassigned. While the marshal dock or the CONTROLS panel owns
// input the pad holds still — and drops what it held the moment input is
// taken over — instead of driving the car out from under the panel. While the
// panel is capturing a pad rebind, presses are the new bind: no feed.
(() => {
  if (typeof navigator === 'undefined' || !navigator.getGamepads) return;

  const DEADZONE = 0.12; // stick drift floor (touch's stick uses 0.15)
  const BTN_ON = 0.5;    // press threshold — analog buttons report a value

  // held actions and one-shots all come from DustKeys' per-seat pad bind
  // table (§29) — remappable in the CONTROLS panel, defaults = the arcade
  // layout above. 'mute'/'cycle'/'pause' are one-shots with their own direct
  // paths below; everything else feeds the virtual hold map.
  function padBinds(seat) {
    return window.DustKeys ? DustKeys.padBindsFor(seat) : null;
  }

  function buttonOf(binds, action) {
    const v = binds && binds[action];
    return v && Number.isFinite(v.button) ? v.button : -1;
  }

  const tracked = new Map(); // pad index -> { id, prev, noSeat }
  const padSeat = new Map(); // pad index -> seat

  // ---- toast (buildcheck's styling, parked lower so both can show) ----

  let toastEl = null;
  let toastTimer = 0;

  function toast(msg) {
    if (!toastEl) {
      toastEl = document.createElement('div');
      toastEl.id = 'dv-gp-toast';
      toastEl.style.cssText = [
        'position:fixed', 'top:54px', 'left:50%', 'transform:translateX(-50%)',
        'z-index:99999', 'padding:8px 16px', 'border-radius:10px',
        'background:rgba(20, 16, 10, 0.92)', 'color:#f0e6d2',
        'font:600 14px/1.3 "Trebuchet MS", sans-serif', 'text-align:center',
        'border:1px solid rgba(240, 220, 170, 0.35)',
        'box-shadow:0 4px 18px rgba(0,0,0,0.45)', 'pointer-events:none',
        'transition:opacity 0.4s', 'opacity:1',
      ].join(';');
      document.body.appendChild(toastEl);
    }
    toastEl.textContent = msg;
    toastEl.style.opacity = '1';
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { if (toastEl) toastEl.style.opacity = '0'; }, 2400);
  }

  function scene() {
    return window.dustValley && window.dustValley.scene
      ? window.dustValley.scene.getScene('dust-valley') : null;
  }

  function btnOn(pad, i) {
    const b = pad.buttons && pad.buttons[i];
    return !!(b && (b.pressed || b.value > BTN_ON));
  }

  // index of the first held button (-1 when nothing is pressed) — the pad
  // rebind capture's input source
  function firstOnButton(pad) {
    const buttons = pad.buttons || [];
    for (let i = 0; i < buttons.length; i++) {
      if (btnOn(pad, i)) return i;
    }
    return -1;
  }

  function anyInput(pad) {
    for (const b of pad.buttons || []) {
      if (b && (b.pressed || b.value > BTN_ON)) return true;
    }
    for (const a of pad.axes || []) {
      if (Number.isFinite(a) && Math.abs(a) > DEADZONE) return true;
    }
    return false;
  }

  // ---- assignment / release (§55) ----
  // The pad→seat map is fed exclusively by explicit CONTROLS assignments
  // (the panel row or the DustGamepad.assign API below) — never by a stray
  // press. Session-only: nothing here is written to storage.

  // clear everything a pad was holding for `seat` (the virtual map is shared
  // with touch, so a dropped feed clears the action even if a thumb happens
  // to hold the same button on the same seat — re-pressing re-arms a frame)
  function dropHolds(seat) {
    const binds = padBinds(seat);
    if (binds) {
      for (const action of Object.keys(binds)) {
        DustKeys.setVirtual(seat, action, false);
      }
    }
    DustKeys.setVirtualAxis(seat, 'steerX', 0);
  }

  // Point `padIndex` at `seat`, enforcing one pad per seat and one seat per
  // pad: any other assignment touching either side is cleared (and its holds
  // dropped) first. Returns false when the seat is not a usable index.
  function assign(padIndex, seat) {
    const s = Number(seat);
    if (!Number.isInteger(s) || s < 0) return false;
    for (const [p, oldSeat] of Array.from(padSeat.entries())) {
      if (p !== padIndex && oldSeat !== s) continue;
      const st = tracked.get(p);
      if (st && st.fed) {
        dropHolds(oldSeat);
        st.fed = false;
      }
      padSeat.delete(p);
    }
    padSeat.set(padIndex, s);
    return true;
  }

  function unassign(padIndex) {
    if (!padSeat.has(padIndex)) return;
    const st = tracked.get(padIndex);
    const seat = padSeat.get(padIndex);
    if (st && st.fed) {
      dropHolds(seat);
      st.fed = false;
    }
    padSeat.delete(padIndex);
  }

  function release(idx) {
    const st = tracked.get(idx);
    tracked.delete(idx);
    const seat = padSeat.get(idx);
    if (seat === undefined) return; // never assigned — nothing to release
    // §55: the assignment dies with the pad — a reconnecting pad must be
    // reassigned (no sticky pairing)
    padSeat.delete(idx);
    dropHolds(seat);
    toast('GAMEPAD ' + (idx + 1) + ' DISCONNECTED');
  }

  // ---- feed ----

  function feed(idx, pad, st) {
    const seat = padSeat.get(idx);
    const s = scene();
    const prev = st.prev;
    const binds = padBinds(seat);
    if (!binds) return;

    // one-shots are edge-tracked even while a UI surface owns input, so a
    // button held across the dock opening/closing never fires late
    const cycleB = buttonOf(binds, 'cycle');
    const muteB = buttonOf(binds, 'mute');
    const pauseB = buttonOf(binds, 'pause');
    const cycle = cycleB >= 0 && btnOn(pad, cycleB);
    const mute = muteB >= 0 && btnOn(pad, muteB);
    const pause = pauseB >= 0 && btnOn(pad, pauseB);

    const ready = !!(s && s.locals && s.locals[seat] && s.locals[seat].player);
    // A UI surface owns input while a capture is open (marshal dock) or the
    // CONTROLS panel is up: the pad holds still instead of driving the car out
    // from under the panel. The transition into that state drops everything the
    // pad held, so the car stops immediately instead of coasting on the last
    // fed state; resuming re-feeds from the physical state, so a button still
    // held drives again the moment the panel closes.
    const uiBusy = DustKeys.keyboardCaptured || DustKeys.panelOpen;
    if (uiBusy && !st.uiBusy && ready) {
      for (const action of Object.keys(binds)) DustKeys.setVirtual(seat, action, false);
      DustKeys.setVirtualAxis(seat, 'steerX', 0);
    }
    st.uiBusy = uiBusy;

    if (ready && !uiBusy) {
      // left stick X only: the arcade layout drives the throttle from A/B, the
      // stick is pure steering (cars.js prefers a non-zero axis over binary
      // holds); the D-pad ←/→ buttons ride the bind table beside it
      const lx = Number(pad.axes[0]) || 0;
      DustKeys.setVirtualAxis(seat, 'steerX', Math.abs(lx) < DEADZONE ? 0 : lx);

      for (const action of Object.keys(binds)) {
        // one-shots take their direct paths below
        if (action === 'mute' || action === 'cycle' || action === 'pause') continue;
        const b = buttonOf(binds, action);
        if (b < 0) continue;
        DustKeys.setVirtual(seat, action, btnOn(pad, b));
      }

      if (cycle && !prev.cycle && window.DustTouch && DustTouch.cycleSeat) {
        // shop gating + refusal hint live in touch's cycle path (§18/§23)
        DustTouch.cycleSeat(seat);
      }
      if (mute && !prev.mute && window.DustAudio) {
        const muted = DustAudio.toggleMute();
        if (s.showPopup) s.showPopup(muted ? 'SOUND OFF' : 'SOUND ON', 0);
      }
      if (pause && !prev.pause) {
        const join = document.getElementById('join');
        const joinUp = !!join && !join.classList.contains('hidden');
        if (!joinUp && s.togglePause) s.togglePause();
      }
    }
    prev.cycle = cycle;
    prev.mute = mute;
    prev.pause = pause;
  }

  // ---- poll loop ----

  function tick() {
    let pads = [];
    try {
      pads = navigator.getGamepads() || [];
    } catch (e) {
      pads = []; // browser hiccup — next frame retries
    }
    const seen = new Set();
    const listening = window.DustKeys ? DustKeys.padListening : null;
    for (const pad of pads) {
      if (!pad || pad.connected === false) continue;
      const idx = pad.index;
      seen.add(idx);
      let st = tracked.get(idx);
      if (!st) {
        st = { id: pad.id || '', prev: Object.create(null), fed: false, uiBusy: false, hintAt: 0 };
        tracked.set(idx, st);
      }
      if (pad.id) st.id = pad.id;

      // capturing a pad rebind from the CONTROLS panel: the next button press
      // is the new bind — no feed, so the press can't drive the car mid-rebind
      if (listening) {
        const b = firstOnButton(pad);
        if (b >= 0) {
          DustKeys.assignGamepadButton(listening.action, b, listening.seat);
          DustKeys.cancelGamepadListen();
        }
        continue;
      }

      // §55: a pad feeds only while it is assigned to a seat AND that seat's
      // device mode is 'gamepad' — a keyboard-mode seat ignores pads entirely,
      // even an assigned one. Whatever the pad was holding when the gate
      // closes (mode flip, assignment cleared) drops exactly once here.
      const seat = padSeat.has(idx) ? padSeat.get(idx) : null;
      const canFeed = seat !== null &&
        window.DustKeys && DustKeys.deviceMode(seat) === 'gamepad';
      if (canFeed) {
        feed(idx, pad, st);
        st.fed = true;
      } else {
        if (st.fed && seat !== null) dropHolds(seat);
        st.fed = false;
        // an unassigned pad does nothing but point at CONTROLS — no seat is
        // ever taken by a stray press (§29's claim is gone). Rate-limited per
        // pad, and silent while a UI surface is up: the user is already in
        // CONTROLS, or the dock owns input and nothing can feed anyway.
        if (seat === null && anyInput(pad) &&
            !DustKeys.panelOpen && !DustKeys.keyboardCaptured) {
          const now = performance.now();
          if (now - st.hintAt > 3000) {
            st.hintAt = now;
            toast('GAMEPAD ' + (idx + 1) + ' — ASSIGN IT IN CONTROLS');
          }
        }
      }
    }
    // pads that vanished from the list are gone — Firefox keeps reporting a
    // disconnected slot as null rather than firing the event
    for (const idx of Array.from(tracked.keys())) {
      if (!seen.has(idx)) release(idx);
    }
    requestAnimationFrame(tick);
  }

  requestAnimationFrame(tick);

  // introspection + assignment API (CONTROLS row, tests/gamepad-probe.spec.js)
  window.DustGamepad = {
    pads: () => Array.from(tracked.entries()).map(([index, st]) => ({
      index, id: st.id, seat: padSeat.has(index) ? padSeat.get(index) : null,
    })),
    seatOf: (index) => (padSeat.has(index) ? padSeat.get(index) : null),
    // §55: explicit pad→seat wiring (the CONTROLS GAMEPAD ASSIGNMENT row's
    // backing store — session-only, never persisted)
    assign,
    unassign,
    assignmentOf: (seat) => {
      for (const [p, s] of padSeat.entries()) {
        if (s === seat) return p;
      }
      return null;
    },
    connectedIndices: () => {
      let pads = [];
      try {
        pads = navigator.getGamepads() || [];
      } catch (e) {
        return [];
      }
      const out = [];
      for (const pad of pads) {
        if (pad && pad.connected !== false) out.push(pad.index);
      }
      return out;
    },
    resetAssignments: () => {
      for (const [p, s] of Array.from(padSeat.entries())) {
        const st = tracked.get(p);
        if (st && st.fed) {
          dropHolds(s);
          st.fed = false;
        }
        padSeat.delete(p);
      }
    },
  };
})();