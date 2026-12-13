// js/keys.js
// Key bindings: a polling input abstraction plus the rebind UI.
//
// Game code polls actions every frame through player.input.down(action) —
// no Phaser JustDown anywhere — so the same call sites work for keyboard
// today and for gamepad/touch later. One-shot semantics (car switching,
// mute) go through consumePress() / onEdge(). Binds persist in
// localStorage and are per-seat: seat 1 defaults to WASD so split-screen
// works on one keyboard (P1 arrows / P2 WASD).

const KEYBOARD_ACTIONS = [
  { action: 'up',          label: 'Accelerate',      code: 'ArrowUp',   group: 'Driving' },
  { action: 'down',        label: 'Brake / Reverse', code: 'ArrowDown', group: 'Driving' },
  { action: 'left',        label: 'Steer Left',      code: 'ArrowLeft', group: 'Driving' },
  { action: 'right',       label: 'Steer Right',     code: 'ArrowRight', group: 'Driving' },
  { action: 'boost',       label: 'Boost',           code: 'Space',     group: 'Driving' },
  { action: 'handbrake',   label: 'Handbrake',       code: 'ShiftLeft', group: 'Driving' },
  { action: 'interact',    label: 'Interact',        code: 'KeyE',      group: 'World & Cars' },
  { action: 'interactAlt', label: 'Interact (alt)',  code: 'Numpad0',   group: 'World & Cars' },
  { action: 'ability',     label: 'Car Ability',     code: 'KeyF',      group: 'World & Cars' },
  { action: 'car1',        label: 'Car 1',           code: 'Digit1',    group: 'World & Cars' },
  { action: 'car2',        label: 'Car 2',           code: 'Digit2',    group: 'World & Cars' },
  { action: 'car3',        label: 'Car 3',           code: 'Digit3',    group: 'World & Cars' },
  { action: 'car4',        label: 'Car 4',           code: 'Digit4',    group: 'World & Cars' },
  { action: 'car5',        label: 'Car 5',           code: 'Digit5',    group: 'World & Cars' },
  { action: 'car6',        label: 'Car 6',           code: 'Digit6',    group: 'World & Cars' },
  { action: 'mute',        label: 'Mute Sound',      code: 'KeyM',      group: 'System', edge: true },
];

// seat-2 defaults: everything fits the left hand on WASD and avoids the
// keys seat 1 already uses (car select 1-6 and mute M stay shared)
const SEAT_2_BINDS = {
  up: 'KeyW', down: 'KeyS', left: 'KeyA', right: 'KeyD',
  boost: 'KeyQ', handbrake: 'KeyC',
  interact: 'KeyF', interactAlt: 'KeyR',
  ability: 'KeyG',
};

const BIND_STORAGE_KEY = 'dustValleyBinds';

// bare modifiers aren't valid rebinding targets on their own
const MODIFIER_CODES = new Set([
  'ShiftLeft', 'ShiftRight', 'ControlLeft', 'ControlRight',
  'AltLeft', 'AltRight', 'MetaLeft', 'MetaRight', 'CapsLock',
]);

function defaultBinds(seat) {
  const out = {};
  for (const def of KEYBOARD_ACTIONS) {
    let code = def.code;
    if (seat === 1 && SEAT_2_BINDS[def.action]) code = SEAT_2_BINDS[def.action];
    out[def.action] = { code };
  }
  return out;
}

// storage format: { "0": {action: {code}}, "1": {...} }; the legacy flat
// {action: {code}} object is treated as seat 0's binds
function loadBinds(seat) {
  try {
    const raw = localStorage.getItem(BIND_STORAGE_KEY);
    if (!raw) return defaultBinds(seat);
    const parsed = JSON.parse(raw);
    let table = null;
    if (parsed && typeof parsed === 'object') {
      if (parsed[seat] && typeof parsed[seat] === 'object') table = parsed[seat];
      else if (seat === 0 && parsed.up && typeof parsed.up === 'object') table = parsed;
    }
    const base = defaultBinds(seat);
    if (!table) return base;
    for (const def of KEYBOARD_ACTIONS) {
      const v = table[def.action];
      if (v && typeof v.code === 'string' && v.code) base[def.action].code = v.code;
    }
    return base;
  } catch (e) {
    return defaultBinds(seat);
  }
}

function saveBinds(binds) {
  try {
    localStorage.setItem(BIND_STORAGE_KEY, JSON.stringify(binds));
  } catch (e) { /* private mode etc. — bindings just won't persist */ }
}

class KeybindManager {
  constructor() {
    this.playerBinds = [loadBinds(0), loadBinds(1)];
    this.keyState = Object.create(null); // event.code -> true while held
    // virtual (on-screen / gamepad) state: action -> true while held, per seat.
    // Merged into isDown() so game code can't tell keys from thumbs.
    this.virtual = [Object.create(null), Object.create(null)];
    // analog axes (touch drive stick): seat -> axis name -> value in [-1, 1].
    // Cars read 'steerX' / 'throttleY' through makeInput().axis(); binary
    // virtual holds take precedence-free fallback when an axis is centered.
    this.axes = [Object.create(null), Object.create(null)];
    this.pressQueues = [new Set(), new Set()]; // actions pressed since last consume, per seat
    this.listening = null;               // {action, seat} awaiting a rebind
    this.panelOpen = false;
    this.uiCaptures = new Set();         // UI surfaces that own the keyboard
    this.activeSeat = 0;                 // which seat the rebind panel shows
    this.edgeHandlers = new Map();       // action -> [fn]

    this._onKeyDown = this._handleKeyDown.bind(this);
    this._onKeyUp = this._handleKeyUp.bind(this);
    this._onBlur = this._handleBlur.bind(this);
    window.addEventListener('keydown', this._onKeyDown, true);
    window.addEventListener('keyup', this._onKeyUp, true);
    window.addEventListener('blur', this._onBlur);
  }

  // ---- polling API (per seat) ----

  seatCount() {
    return window.DustLocal ? DustLocal.count() : 1;
  }

  bindsFor(playerIdx) {
    while (this.playerBinds.length <= playerIdx) this.playerBinds.push(defaultBinds(playerIdx));
    return this.playerBinds[playerIdx];
  }

  makeInput(playerIdx) {
    return {
      down: (action) => this.isDown(playerIdx, action),
      pressed: (action) => this.consumePress(playerIdx, action),
      axis: (name) => this.axisValue(playerIdx, name),
    };
  }

  // analog axis value in [-1, 1] (0 when nothing is pushing it)
  axisValue(playerIdx, name) {
    const map = this.axes[playerIdx];
    const v = map ? Number(map[name]) : 0;
    return Number.isFinite(v) ? Math.max(-1, Math.min(1, v)) : 0;
  }

  setVirtualAxis(playerIdx, name, value) {
    const map = this.axes[playerIdx] || (this.axes[playerIdx] = Object.create(null));
    const v = Number(value);
    map[name] = Number.isFinite(v) ? Math.max(-1, Math.min(1, v)) : 0;
  }

  isDown(playerIdx, action) {
    if (this.virtual[playerIdx] && this.virtual[playerIdx][action]) return true;
    const bind = this.bindsFor(playerIdx)[action];
    return !!(bind && this.keyState[bind.code]);
  }

  // Virtual hold/press input (touch buttons, gamepads). Mirrors the keyboard
  // path: rising edge on a non-edge action queues a one-shot press.
  setVirtual(playerIdx, action, down) {
    down = !!down;
    const map = this.virtual[playerIdx] || (this.virtual[playerIdx] = Object.create(null));
    const was = !!map[action];
    map[action] = down;
    if (down && !was) {
      const def = KEYBOARD_ACTIONS.find((d) => d.action === action);
      if (def && !def.edge) this.pressQueues[playerIdx].add(def.action);
    }
  }

  clearVirtual() {
    for (const map of this.virtual) {
      for (const action of Object.keys(map)) map[action] = false;
    }
    for (const map of this.axes) {
      for (const axis of Object.keys(map)) map[axis] = 0;
    }
  }

  consumePress(playerIdx, action) {
    const queue = this.pressQueues[playerIdx];
    if (!queue || !queue.has(action)) return false;
    queue.delete(action);
    return true;
  }

  clearPresses() {
    for (const queue of this.pressQueues) queue.clear();
  }

  onEdge(action, fn) {
    if (!this.edgeHandlers.has(action)) this.edgeHandlers.set(action, []);
    this.edgeHandlers.get(action).push(fn);
  }

  // ---- keyboard capture (an open UI surface owns the keyboard) ----
  // The marshal dock sits over a live game loop: while it is open, keystrokes
  // are UI input (typing coords, Space on a focused button), not driving — the
  // car must not move or refuel underneath the panel. Capture drops held and
  // queued game input, so opening the panel stops the car instead of letting a
  // held arrow coast until keyup. Keyup still clears state so nothing sticks.
  holdKeyboard(source) {
    if (this.uiCaptures.has(source)) return;
    this.uiCaptures.add(source);
    this.keyState = Object.create(null);
    this.clearPresses();
  }

  releaseKeyboard(source) {
    this.uiCaptures.delete(source);
  }

  get keyboardCaptured() {
    return this.uiCaptures.size > 0;
  }

  // ---- rebinding API ----

  startListen(action, seat) {
    this.listening = { action, seat: seat === undefined ? this.activeSeat : seat };
    renderBindsPanel();
  }

  cancelListen() {
    if (!this.listening) return;
    this.listening = null;
    renderBindsPanel();
  }

  resetDefaults() {
    const seat = this.activeSeat;
    this.playerBinds[seat] = defaultBinds(seat);
    const out = {};
    for (let s = 0; s < this.playerBinds.length; s++) out[s] = this.playerBinds[s];
    saveBinds(out);
    // the panel's HANDLING group is part of "defaults" too — without this an
    // AI driver mode (assist / kid) or a tweaked steering sensitivity would
    // survive the reset and keep driving the seat after "RESET DEFAULTS"
    if (window.DustHandling) window.DustHandling.reset(seat);
    this.keyState = Object.create(null);
    renderBindsPanel();
  }

  // Assign a code to an action; if another action already holds it, the two
  // swap (classic rebind behaviour — no action ends up silently unbound).
  _assign(action, code, seat) {
    const binds = this.playerBinds[seat] || (this.playerBinds[seat] = defaultBinds(seat));
    const prev = binds[action] ? binds[action].code : null;
    for (const def of KEYBOARD_ACTIONS) {
      if (def.action === action) continue;
      if (binds[def.action] && binds[def.action].code === code) {
        binds[def.action].code = prev;
      }
    }
    binds[action] = { code };
    const out = {};
    for (let s = 0; s < this.playerBinds.length; s++) out[s] = this.playerBinds[s];
    saveBinds(out);
    this.keyState = Object.create(null); // held keys may now mean something else
  }

  _isTyping() {
    const active = document.activeElement;
    if (!active || active === document.body) return false;
    const tag = active.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
    return !!active.isContentEditable;
  }

  _handleKeyDown(event) {
    const code = event.code;

    // capturing a rebind: swallow everything
    if (this.listening) {
      event.preventDefault();
      event.stopImmediatePropagation();
      if (code === 'Escape') {
        this.cancelListen();
        return;
      }
      if (MODIFIER_CODES.has(code)) return; // wait for a real key
      this._assign(this.listening.action, code, this.listening.seat);
      this.listening = null;
      renderBindsPanel();
      return;
    }

    // panel open: only Esc (close) is intercepted; typing must still work
    if (this.panelOpen) {
      if (code === 'Escape') {
        event.preventDefault();
        event.stopImmediatePropagation();
        closeBindsPanel();
      }
      return;
    }

    // a UI surface owns the keyboard (open marshal dock / password lock) or a
    // form field has focus: none of it is a driving key. This covers held and
    // one-shot actions, not just the edge actions guarded below.
    if (this.keyboardCaptured || this._isTyping()) return;

    this.keyState[code] = true;
    if (event.repeat) return;

    // match the key against every active seat's binds; shared keys (1-4, M)
    // reach both seats — that's a hardware reality of one keyboard
    const seats = this.seatCount();
    const firedEdges = new Set(); // one edge fire per physical keypress
    for (let s = 0; s < seats; s++) {
      const binds = this.bindsFor(s);
      for (const def of KEYBOARD_ACTIONS) {
        const bind = binds[def.action];
        if (!bind || bind.code !== code) continue;
        if (def.edge) {
          if (firedEdges.has(def.action)) continue;
          firedEdges.add(def.action);
          const fns = this.edgeHandlers.get(def.action);
          if (fns) for (const fn of fns) fn(event);
        } else {
          this.pressQueues[s].add(def.action);
        }
      }
    }
  }

  _handleKeyUp(event) {
    // always clear, even while the panel is open, so nothing sticks
    this.keyState[event.code] = false;
  }

  _handleBlur() {
    this.keyState = Object.create(null);
    this.clearVirtual();
    this.clearPresses();
  }
}

const DustKeys = new KeybindManager();

// top-level const isn't a window property in classic scripts — expose it so
// late-loaded scripts (hud.js) can guard on window.DustKeys
window.DustKeys = DustKeys;

// ---- rebind panel (DOM) ----

function openBindsPanel() {
  DustKeys.panelOpen = true;
  DustKeys.cancelListen();
  DustKeys.clearPresses();
  // a held arrow before opening the panel would otherwise keep the car
  // accelerating underneath it (keydown is ignored while the panel is up)
  DustKeys.keyState = Object.create(null);
  const el = document.getElementById('binds');
  if (el) el.classList.remove('hidden');
  renderBindsPanel();
}

function closeBindsPanel() {
  DustKeys.panelOpen = false;
  DustKeys.cancelListen();
  const el = document.getElementById('binds');
  if (el) el.classList.add('hidden');
}

function prettyKeyName(code) {
  if (!code) return '—';
  const map = {
    ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→',
    Space: 'SPACE', Enter: 'ENTER', Escape: 'ESC', Tab: 'TAB',
    Backspace: 'BKSP', Delete: 'DEL', Insert: 'INS', Home: 'HOME',
    End: 'END', PageUp: 'PGUP', PageDown: 'PGDN',
    ShiftLeft: 'SHIFT', ShiftRight: 'R SHIFT',
    ControlLeft: 'CTRL', ControlRight: 'R CTRL',
    AltLeft: 'ALT', AltRight: 'R ALT',
  };
  if (map[code]) return map[code];
  if (code.startsWith('Key')) return code.slice(3);
  if (code.startsWith('Digit')) return code.slice(5);
  if (code.startsWith('Numpad')) {
    const sym = { Add: '+', Subtract: '−', Multiply: '*', Divide: '/', Decimal: '.' };
    return 'NUM ' + (sym[code.slice(6)] || code.slice(6));
  }
  return code;
}

function renderBindsPanel() {
  const rowsEl = document.getElementById('bindRows');
  if (!rowsEl) return;
  const two = DustKeys.seatCount() === 2;
  const seat = two ? DustKeys.activeSeat : 0;
  const binds = DustKeys.bindsFor(seat);
  rowsEl.innerHTML = '';

  if (two) {
    const tabs = document.createElement('div');
    tabs.className = 'binds-seat-tabs';
    for (const s of [0, 1]) {
      const tab = document.createElement('button');
      tab.type = 'button';
      tab.className = 'binds-seat-tab' + (s === seat ? ' active' : '');
      tab.textContent = 'PLAYER ' + (s + 1);
      tab.addEventListener('click', () => {
        DustKeys.activeSeat = s;
        DustKeys.cancelListen();
        renderBindsPanel();
      });
      tabs.appendChild(tab);
    }
    rowsEl.appendChild(tabs);
  }

  let lastGroup = null;
  for (const def of KEYBOARD_ACTIONS) {
    if (def.group !== lastGroup) {
      lastGroup = def.group;
      const h = document.createElement('div');
      h.className = 'binds-group';
      h.textContent = def.group.toUpperCase();
      rowsEl.appendChild(h);
    }
    const row = document.createElement('div');
    row.className = 'bind-row';

    const label = document.createElement('span');
    label.className = 'bind-label';
    label.textContent = def.label;

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'bind-key';
    if (DustKeys.listening && DustKeys.listening.action === def.action && DustKeys.listening.seat === seat) {
      btn.classList.add('listening');
      btn.textContent = 'PRESS KEY…';
    } else {
      const bind = binds[def.action];
      btn.textContent = prettyKeyName(bind ? bind.code : '');
    }
    btn.addEventListener('click', () => DustKeys.startListen(def.action, seat));

    row.appendChild(label);
    row.appendChild(btn);
    rowsEl.appendChild(row);
  }

  // ---- handling: steering sensitivity + AI driver mode (per seat) ----
  const hHead = document.createElement('div');
  hHead.className = 'binds-group';
  hHead.textContent = 'HANDLING';
  rowsEl.appendChild(hHead);

  const steerRow = document.createElement('div');
  steerRow.className = 'bind-row';
  const steerLabel = document.createElement('span');
  steerLabel.className = 'bind-label';
  steerLabel.textContent = 'Steering sensitivity';
  const steerSlider = document.createElement('input');
  steerSlider.type = 'range';
  steerSlider.min = '25';
  steerSlider.max = '200';
  steerSlider.step = '5';
  steerSlider.value = String(Math.round(DustHandling.steer(seat) * 100));
  steerSlider.className = 'handling-slider';
  const steerVal = document.createElement('span');
  steerVal.className = 'handling-value';
  steerVal.textContent = steerSlider.value + '%';
  steerSlider.addEventListener('input', () => {
    steerVal.textContent = steerSlider.value + '%';
    DustHandling.setSteer(seat, steerSlider.value / 100);
  });
  steerRow.appendChild(steerLabel);
  steerRow.appendChild(steerSlider);
  steerRow.appendChild(steerVal);
  rowsEl.appendChild(steerRow);

  const driveRow = document.createElement('div');
  driveRow.className = 'bind-row';
  const driveLabel = document.createElement('span');
  driveLabel.className = 'bind-label';
  driveLabel.textContent = 'AI driver';
  const driveBtn = document.createElement('button');
  driveBtn.type = 'button';
  const driveMode = DustHandling.mode(seat);
  driveBtn.className = 'bind-key kid-toggle' + (driveMode !== 'manual' ? ' on' : '');
  driveBtn.textContent = driveMode === 'kid'
    ? 'KID AUTOPILOT'
    : driveMode === 'assist' ? 'ASSISTANT DRIVER' : 'MANUAL';
  driveBtn.title = driveMode === 'kid'
    ? 'Full autopilot — the AI drives, services and repairs the car'
    : driveMode === 'assist'
      ? 'Assistant driver — the AI steers and routes to gas/repairs; you keep gas, brakes, handbrake and boost'
      : 'You drive — click to switch to assistant driver or kid autopilot';
  driveBtn.addEventListener('click', () => {
    DustHandling.cycleMode(seat);
    renderBindsPanel();
  });
  driveRow.appendChild(driveLabel);
  driveRow.appendChild(driveBtn);
  rowsEl.appendChild(driveRow);

  const hint = document.getElementById('bindsHint');
  if (hint) {
    const who = two ? ' — PLAYER ' + (seat + 1) : '';
    hint.textContent = DustKeys.listening
      ? 'PRESS A KEY — ESC CANCELS' + who
      : 'CLICK A KEY TO REBIND · A KEY ALREADY BOUND TO ANOTHER ACTION SWAPS WITH IT';
  }
}

function wireBindsPanel() {
  const reset = document.getElementById('bindsReset');
  const close = document.getElementById('bindsClose');
  if (reset) reset.addEventListener('click', () => DustKeys.resetDefaults());
  if (close) close.addEventListener('click', closeBindsPanel);
  const controls = document.getElementById('controlsBtn');
  if (controls) controls.addEventListener('click', openBindsPanel);
  const pauseControls = document.getElementById('pauseControls');
  if (pauseControls) pauseControls.addEventListener('click', openBindsPanel);
  // resume: the pause screen used to offer only CONTROLS / EXIT TO MENU, so a
  // mouse-only player who pressed ESC had no way back into the game
  const pauseResume = document.getElementById('pauseResume');
  if (pauseResume) pauseResume.addEventListener('click', () => {
    const scene = window.dustValley && window.dustValley.scene
      ? window.dustValley.scene.getScene('dust-valley') : null;
    if (scene && scene.togglePause) scene.togglePause();
  });
  // exit to the main menu: a full reload is the only safe teardown — the
  // browser releases the multiplayer slot on unload, and names / seat count /
  // handling settings all persist, so the join panel comes back ready to go
  const pauseMenu = document.getElementById('pauseMenu');
  if (pauseMenu) pauseMenu.addEventListener('click', () => location.reload());
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', wireBindsPanel);
} else {
  wireBindsPanel();
}