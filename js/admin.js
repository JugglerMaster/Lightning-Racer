// js/admin.js — server admin (§16 of PLAN.md): the marshal dock.
//
// Nothing is on screen until the connection is unlocked with the server's
// ADMIN_PASSWORD (an env var on server.py — unset means the surface is
// inert). The password is entered once per connection: reconnecting requires
// entering it again, no token is stored anywhere.
//
// Surfaces:
//   #adminLock — password prompt, opened by Ctrl+Shift+L (or ?admin=1 on
//                load). Inline error + strike feedback comes from the server.
//   #adminDock — right-side collapsible panel, draggable by its header
//                (double-click the header to reset): live player list
//                (built from the snapshot this seat already receives, plus
//                the local roster for the admin's own row) with per-player
//                refuel / repair / kick, a target detail section (teleport
//                coords / landmark, fuel / damage / boost apply, driver-mode
//                set, car swap, teleport-to-me), a PING SPOT button (flag a
//                map spot — the server watches it for the AI and files a bug
//                report), a
//                room-wide AI traffic pace control
//                (ai_speed — % of the fastest player car's top speed) and a
//                six-line action log. The little
//                MARSHAL tab is the collapsed-state handle only — it hides
//                while the panel is open.
//   #adminToast — the subtle fading line a targeted player sees when a
//                 marshal acts on them ({t:'admin_note'}).
//
// Commands go out as {t:'admin', cmd, ...} over the seat-0 socket; the
// server applies them, echoes {t:'admin_ack'} here, relays
// {t:'admin_apply'}/{t:'force_drive'} to the target (main.js applies those)
// and toasts the target. Every state change is also console-logged server-side.
(function () {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const els = {
    lock: $('adminLock'), pass: $('adminPass'), lockStatus: $('adminLockStatus'),
    unlock: $('adminUnlock'), cancel: $('adminCancel'),
    dock: $('adminDock'), tab: $('adTab'), collapse: $('adCollapse'),
    status: $('adStatus'), players: $('adPlayers'),
    targetName: $('adTargetName'),
    x: $('adX'), y: $('adY'), landmark: $('adLandmark'), go: $('adGo'),
    pick: $('adPick'), ping: $('adPing'), pingNote: $('adPingNote'),
    fuel: $('adFuel'), damage: $('adDamage'), boost: $('adBoost'), apply: $('adApply'),
    drive: $('adDrive'), autopilot: $('adAutopilot'), tpMe: $('adTeleportMe'),
    car: $('adCar'), carApply: $('adCarApply'),
    aiSpeed: $('adAiSpeed'), aiSpeedSet: $('adAiSpeedSet'),
    mode: $('adMode'), modeStart: $('adModeStart'),
    modeStop: $('adModeStop'), modeRestart: $('adModeRestart'),
    log: $('adLog'), toast: $('adminToast'),
  };

  let unlocked = false;   // this connection is admin-marked (server ack)
  let course = '';        // course id echoed by the ack
  let selfId = null;      // this seat's player id
  let players = new Map(); // id -> latest public() row from snapshots
  let targetId = null;    // selected target in the detail section
  let logLines = [];      // newest-last action log
  let toastTimer = null;
  let renderPending = false;
  let coordsDirty = false; // marshal typed a spot — don't live-sync over it

  const net = () => window.DustNet;

  // ---- keyboard ownership ----
  // The lock and the dock sit over a live game loop. While the lock is up the
  // keyboard belongs to the panel (it's full-screen). The dock is a floating
  // panel: it captures the keyboard while it is open AND the marshal's last
  // pointer interaction was inside it, so clicking back on the game screen
  // hands the driving keys straight back — no collapse round-trip needed.
  // Clicking back into the dock re-captures. Capture is also dropped when the
  // dock is collapsed (= "give me back the car") or hidden.
  let dockPointerInside = true;
  function syncKeyboardCapture() {
    if (!window.DustKeys) return;
    const dockOpen = unlocked &&
      !els.dock.classList.contains('hidden') &&
      !els.dock.classList.contains('ad-collapsed');
    const lockOpen = !els.lock.classList.contains('hidden');
    if (lockOpen || (dockOpen && dockPointerInside)) {
      DustKeys.holdKeyboard('marshal');
    } else {
      DustKeys.releaseKeyboard('marshal');
    }
  }

  // every show / hide / collapse goes through a class toggle, so one observer
  // keeps the capture flag in step with the DOM instead of sprinkling calls
  const visibilityObserver = new MutationObserver(syncKeyboardCapture);
  visibilityObserver.observe(els.dock, { attributes: true, attributeFilter: ['class'] });
  visibilityObserver.observe(els.lock, { attributes: true, attributeFilter: ['class'] });

  // last pointer touch decides ownership: outside the dock (game canvas, HUD)
  // releases the driving keys, inside re-captures them for the panel. The
  // lock's own buttons are exempt — clicking UNLOCK shouldn't mark the dock
  // as "outside".
  document.addEventListener('pointerdown', (e) => {
    if (!unlocked) return;
    if (els.lock.contains(e.target)) return;
    dockPointerInside = els.dock.contains(e.target);
    syncKeyboardCapture();
  }, true);

  // player-controlled strings go through here before touching innerHTML
  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;')
      .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  function fmtPct(v) {
    const n = Math.round((Number(v) || 0) * 100);
    return n + '%';
  }

  function now() {
    const d = new Date();
    return String(d.getHours()).padStart(2, '0') + ':' +
           String(d.getMinutes()).padStart(2, '0');
  }

  function addLog(text, bad) {
    logLines.push({ t: now(), text, bad: !!bad });
    while (logLines.length > 6) logLines.shift();
    els.log.innerHTML = logLines
      .map((l) => '<div' + (l.bad ? ' style="color:#e07a5a"' : '') + '>' +
                  '<b>' + l.t + '</b> ' + esc(l.text) + '</div>')
      .join('');
  }

  // ---- local seat info (for the admin's own row and teleport-to-me) ----
  function gameScene() {
    const g = window.dustValley;
    return g && g.scene ? g.scene.getScene('dust-valley') : null;
  }

  function localSeatInfo() {
    const scene = gameScene();
    const local = scene && scene.locals ? scene.locals[0] : null;
    if (!local || !local.player) return null;
    const car = local.roster && local.roster[local.current]
      ? local.roster[local.current] : null;
    return {
      x: Math.round(local.player.container.x),
      y: Math.round(local.player.container.y),
      fuel: car ? car.fuel : 1,
      damage: car ? car.damage : 0,
    };
  }

  // ---- player rows ----
  // The gauges carry data-g/data-v markers so render() can refresh them in
  // place: the row markup is only rebuilt when the roster composition changes,
  // so the marshal's buttons are never swapped out from under a cursor.
  function rowHtml(p, you) {
    const sel = p.id === targetId ? ' sel' : '';
    const car = String(p.car || '').replace(/^car_/, '');
    const name = esc(p.name || p.id);
    return '<div class="ad-prow' + sel + '" data-id="' + esc(p.id) + '">' +
      '<div class="ad-pname">' + name +
        (you ? ' <span class="you">(you)</span>' : '') +
        ' <span class="ad-pcar" style="color:#8a7a62">' + esc(car) + '</span></div>' +
      '<div class="ad-pmeta">' +
        '<span class="ad-gauge" data-g="fu"><i style="transform:scaleX(' +
          (Number(p.fu) || 0) + ')"></i></span>' +
        '<span data-v="fu">' + fmtPct(p.fu) + '</span> &nbsp;' +
        '<span class="ad-gauge dmg" data-g="dmg"><i style="transform:scaleX(' +
          (Number(p.dmg) || 0) + ')"></i></span>' +
        '<span data-v="dmg">' + fmtPct(p.dmg) + '</span>' +
      '</div>' +
      '<div class="ad-row-btns">' +
        '<button class="ad-mini" data-cmd="refuel">REFUEL</button>' +
        '<button class="ad-mini" data-cmd="repair">REPAIR</button>' +
        '<button class="ad-mini danger" data-cmd="kick">KICK</button>' +
      '</div></div>';
  }

  let rosterKey = null;   // last rendered row composition (ids + names + you)

  function render() {
    if (!unlocked) return;
    const n = net();
    if (!n || !n.joined) {
      els.status.textContent = '○ offline';
      els.status.className = 'off';
      return;
    }
    els.status.textContent = '● connected' + (course ? ' · ' + course : '');
    els.status.className = '';

    const rows = [];
    for (const p of players.values()) {
      if (p.id === selfId) continue; // own row is built from the local roster
      rows.push({ ...p, you: false });
    }
    const self = localSeatInfo();
    if (selfId) {
      rows.push({
        id: selfId, name: n.name, car: n.car,
        fu: self ? self.fuel : 1, dmg: self ? self.damage : 0,
        you: true,
      });
    }
    rows.sort((a, b) => (a.you === b.you ? 0 : a.you ? -1 : 1));

    // Rebuild the row markup only when the roster composition changes;
    // otherwise refresh gauges + selection in place (see rowHtml's markers).
    const key = rows.length
      ? rows.map((p) => p.id + '|' + (p.name || '') + '|' + (p.you ? 1 : 0))
          .join(';')
      : '';
    if (key !== rosterKey) {
      rosterKey = key;
      els.players.innerHTML = rows.length
        ? rows.map((p) => rowHtml(p, p.you)).join('')
        : '<div class="ad-pmeta">no drivers yet</div>';
    } else if (rows.length) {
      for (const el of els.players.querySelectorAll('.ad-prow')) {
        const p = rows.find((r) => r.id === el.dataset.id);
        if (!p) continue;
        el.classList.toggle('sel', p.id === targetId);
        const bar = el.querySelector('[data-g="fu"] i');
        if (bar) bar.style.transform = 'scaleX(' + (Number(p.fu) || 0) + ')';
        const val = el.querySelector('[data-v="fu"]');
        if (val) val.textContent = fmtPct(p.fu);
        const bar2 = el.querySelector('[data-g="dmg"] i');
        if (bar2) bar2.style.transform = 'scaleX(' + (Number(p.dmg) || 0) + ')';
        const val2 = el.querySelector('[data-v="dmg"]');
        if (val2) val2.textContent = fmtPct(p.dmg);
        // §52: the car tag follows the seat's current car — a marshal swap
        // or a mechanic visit both ride the next snapshot round-trip
        const carTag = el.querySelector('.ad-pcar');
        if (carTag) {
          const tag = String(p.car || '').replace(/^car_/, '');
          if (carTag.textContent !== tag) carTag.textContent = tag;
        }
      }
    }

    // keep the detail section's coords in step with the target's live position
    // — but only until the marshal types their own spot. Live-syncing over an
    // edited field silently rewrote the destination (and, after a click away
    // from the input, GO then teleported the target to its own position).
    const t = players.get(targetId);
    if (t && !coordsDirty &&
        document.activeElement !== els.x && document.activeElement !== els.y) {
      els.x.value = Math.round(Number(t.x) || 0);
      els.y.value = Math.round(Number(t.y) || 0);
    }
    const tn = rows.find((p) => p.id === targetId);
    els.targetName.textContent = tn ? tn.name : '—';
  }

  // ---- commands ----
  function send(obj) {
    const n = net();
    if (!n || !n.sendRaw(obj)) {
      addLog('send failed — socket not open', true);
      return false;
    }
    return true;
  }

  function cmdFor(target, cmd, extra) {
    send(Object.assign({ t: 'admin', cmd, target }, extra || {}));
  }

  function nameOf(id) {
    const p = players.get(id);
    return p ? p.name : (id === selfId ? (net().name || id) : id);
  }

  // §52: the CAR select follows the selected target's current car — the
  // snapshot row carries it (the marshal's own row falls back to the local
  // seat's net state). The options come from ROSTER, so an unrecognized
  // key is ignored rather than blanking the select.
  function syncCarSelect(id) {
    const p = players.get(id);
    const car = (p && p.car) ||
      (id === selfId && net() ? net().car : null);
    if (car && els.car.querySelector('option[value="' + car + '"]')) {
      els.car.value = car;
    }
  }

  // delegated clicks on the player rows
  els.players.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-cmd]');
    const row = e.target.closest('.ad-prow');
    if (row) {
      // a new target re-arms the live x/y sync unless the marshal had typed
      // coords, and the CAR select follows the target's current car (§52)
      if (row.dataset.id !== targetId) {
        coordsDirty = false;
        syncCarSelect(row.dataset.id);
      }
      targetId = row.dataset.id;
    }
    render();
    if (!btn || !row) return;
    const id = row.dataset.id;
    const cmd = btn.dataset.cmd;
    if (cmd === 'kick' && !window.confirm('Kick ' + nameOf(id) + ' from the server?')) {
      return;
    }
    cmdFor(id, cmd);
  });

  // typed coordinates win over the live position until a teleport lands
  for (const field of [els.x, els.y]) {
    field.addEventListener('input', () => { coordsDirty = true; });
  }

  els.go.addEventListener('click', () => {
    if (!targetId) { addLog('pick a target first', true); return; }
    const landmark = els.landmark.value;
    if (landmark) {
      cmdFor(targetId, 'teleport', { landmark });
      return;
    }
    const x = Number(els.x.value), y = Number(els.y.value);
    if (!Number.isFinite(x) || !Number.isFinite(y)) {
      addLog('teleport needs x+y or a landmark', true);
      return;
    }
    cmdFor(targetId, 'teleport', { x, y });
  });

  els.apply.addEventListener('click', () => {
    if (!targetId) { addLog('pick a target first', true); return; }
    const extra = {};
    const f = Number(els.fuel.value), d = Number(els.damage.value),
          b = Number(els.boost.value);
    if (els.fuel.value !== '' && Number.isFinite(f)) extra.fuel = f;
    if (els.damage.value !== '' && Number.isFinite(d)) extra.damage = d;
    if (els.boost.value !== '' && Number.isFinite(b)) extra.boost = b;
    if (!Object.keys(extra).length) {
      addLog('set needs at least one field', true);
      return;
    }
    cmdFor(targetId, 'set', extra);
  });

  els.autopilot.addEventListener('click', () => {
    if (!targetId) { addLog('pick a target first', true); return; }
    cmdFor(targetId, 'autopilot', { mode: els.drive.value });
  });

  // §52: the car swap — same shape, no confirmation (a swap is reversible
  // at the booth and from the dock itself)
  els.carApply.addEventListener('click', () => {
    if (!targetId) { addLog('pick a target first', true); return; }
    cmdFor(targetId, 'car', { car: els.car.value });
  });

  els.tpMe.addEventListener('click', () => {
    if (!targetId) { addLog('pick a target first', true); return; }
    const self = localSeatInfo();
    if (!self) { addLog('no local seat info', true); return; }
    cmdFor(targetId, 'teleport', { x: self.x, y: self.y });
  });

  // room-wide AI traffic pace (§35/§37): no target — it goes out direct, and
  // the ack carries the new pct so the control stays in step with the server
  els.aiSpeedSet.addEventListener('click', () => {
    const pct = Number(els.aiSpeed.value);
    if (!Number.isFinite(pct) || pct < 10 || pct > 200) {
      addLog('ai speed must be 10..200', true);
      return;
    }
    send({ t: 'admin', cmd: 'ai_speed', pct });
  });

  // room mode controls (§37): same arbitration the fountain menu drives —
  // START doubles as a switch (a running mode is stopped first), STOP ends
  // any mode, RESTART replays the current one. All work from anywhere.
  els.modeStart.addEventListener('click', () => {
    send({ t: 'admin', cmd: 'mode', action: 'start', mode: els.mode.value });
  });
  els.modeStop.addEventListener('click', () => {
    send({ t: 'admin', cmd: 'mode', action: 'stop' });
  });
  els.modeRestart.addEventListener('click', () => {
    send({ t: 'admin', cmd: 'mode', action: 'restart' });
  });

  // ---- pick a spot on the map (click-to-teleport / click-to-ping) ----
  // With PICK SPOT or PING SPOT armed, the next pointerdown on the game
  // canvas becomes the target's new position / the spot the marshal flags.
  // The listener runs in the capture phase and stops immediate propagation,
  // so the game's own input never sees that click (no stray cannon shot or
  // fountain interaction on the marshal's behalf).
  let pickMode = null; // null | 'teleport' | 'ping'
  let pickHandler = null;

  function screenToWorld(e) {
    const scene = gameScene();
    if (!scene || !scene.game) return null;
    const cam = scene.cameras.main;
    const canvas = scene.game.canvas;
    const rect = canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;
    // client px -> canvas backing px: FIT scaling keeps the backing store at
    // the game's logical size, so this lands in game pixels
    const gx = (e.clientX - rect.left) * (canvas.width / rect.width);
    const gy = (e.clientY - rect.top) * (canvas.height / rect.height);
    // Phaser 3.90 dropped camera.viewport: the camera's own x/y/width/height
    // ARE the viewport rect (setViewport writes them directly)
    const vp = { x: cam.x, y: cam.y, width: cam.width, height: cam.height };
    // split-screen: clicks outside seat 0's camera half have no world point
    if (gx < vp.x || gx > vp.x + vp.width || gy < vp.y || gy > vp.y + vp.height) {
      return null;
    }
    const wv = cam.worldView;
    return {
      x: Math.round(wv.x + (gx - vp.x) * (wv.width / vp.width)),
      y: Math.round(wv.y + (gy - vp.y) * (wv.height / vp.height)),
    };
  }

  function setPicking(mode) {
    pickMode = mode;
    els.pick.classList.toggle('active', mode === 'teleport');
    els.pick.textContent = mode === 'teleport'
      ? 'CLICK THE MAP… (ESC cancels)' : 'PICK SPOT ON MAP';
    els.ping.classList.toggle('active', mode === 'ping');
    els.ping.textContent = mode === 'ping'
      ? 'CLICK MAP… (ESC)' : 'PING SPOT';
    const scene = gameScene();
    const canvas = scene && scene.game ? scene.game.canvas : null;
    if (!canvas) return;
    if (pickHandler) {
      canvas.removeEventListener('pointerdown', pickHandler, true);
      pickHandler = null;
    }
    if (!mode) return;
    pickHandler = (e) => {
      e.preventDefault();
      e.stopImmediatePropagation();
      const was = pickMode;
      setPicking(null);
      const pt = screenToWorld(e);
      if (!pt) { addLog('pick: click inside your own camera view', true); return; }
      if (was === 'ping') {
        // room-wide command — no target needed; the server opens an evidence
        // watch on the spot at once (MCP-DEBUG-PLAN.md marshal ping)
        const note = els.pingNote.value.trim();
        send({ t: 'admin', cmd: 'ping', x: pt.x, y: pt.y,
               ...(note ? { note } : {}) });
        addLog('pinged spot (' + pt.x + ', ' + pt.y + ')');
        els.pingNote.value = '';
      } else {
        if (!targetId) { addLog('pick spot: no target selected', true); return; }
        cmdFor(targetId, 'teleport', { x: pt.x, y: pt.y });
        addLog('picked spot (' + pt.x + ', ' + pt.y + ')');
      }
    };
    canvas.addEventListener('pointerdown', pickHandler, true);
  }

  els.pick.addEventListener('click', () => {
    if (!targetId) { addLog('pick a target first', true); return; }
    setPicking(pickMode === 'teleport' ? null : 'teleport');
  });

  els.ping.addEventListener('click', () => {
    setPicking(pickMode === 'ping' ? null : 'ping');
  });

  // ---- lock dialog ----
  function openLock() {
    els.lock.classList.remove('hidden');
    els.lockStatus.textContent = '';
    els.lockStatus.className = '';
    els.pass.value = '';
    els.pass.focus();
  }

  function closeLock() {
    els.lock.classList.add('hidden');
  }

  function submitLogin() {
    const n = net();
    if (!n || !n.joined) {
      els.lockStatus.textContent = 'JOIN THE DESERT FIRST';
      return;
    }
    send({ t: 'admin_login', password: els.pass.value });
    els.pass.value = '';
  }

  els.unlock.addEventListener('click', submitLogin);
  els.cancel.addEventListener('click', closeLock);
  els.pass.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); submitLogin(); }
  });

  // ---- open triggers: Ctrl+Shift+L anywhere, ?admin=1 on load ----
  // (Ctrl+Shift+M is off-limits: Chrome and Waterfox both bind it to the
  // device-mode / responsive-design toggle, so the dock would never see it)
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && pickMode) { setPicking(null); return; }
    if (!(e.ctrlKey && e.shiftKey && e.code === 'KeyL')) return;
    const tag = (e.target && e.target.tagName) || '';
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
    if (!unlocked) {
      openLock();
    } else if (!els.dock.classList.contains('hidden') &&
               !els.dock.classList.contains('ad-collapsed')) {
      // already up: collapse it and hand the keyboard back to the car
      els.dock.classList.add('ad-collapsed');
    } else {
      els.dock.classList.remove('hidden');
      els.dock.classList.remove('ad-collapsed');
      // re-opening the panel from hidden is an explicit "I'm using the
      // panel" signal — hand it the keyboard regardless of where the last
      // pointer click landed (the unlock ack does the same)
      dockPointerInside = true;
      applyDockPos();
      render();
    }
  });

  els.tab.addEventListener('click', () => {
    els.dock.classList.remove('ad-collapsed');
    applyDockPos();
    render();
  });
  els.collapse.addEventListener('click', () => {
    els.dock.classList.add('ad-collapsed');
  });

  // A command button that keeps keyboard focus re-fires on the next Space or
  // Enter — the classic accident: click REFUEL, then press Space to boost and
  // refuel the same car again. Mouse clicks release focus; keyboard users
  // (Tab + Enter) still keep it and can operate the panel without a mouse.
  els.dock.addEventListener('click', (e) => {
    const btn = e.target.closest('button');
    if (btn) btn.blur();
  });

  // ---- movable panel: drag by the header, position persisted ----
  // The dock is right-anchored by default; the first drag pins it at its
  // current screen position (left/top, right/bottom released) and every
  // move after that is free. The spot survives reloads via localStorage;
  // double-clicking the header drops it back to the anchored default.
  const DOCK_POS_KEY = 'dv_admin_dock';

  function dockPosRead() {
    try {
      const p = JSON.parse(localStorage.getItem(DOCK_POS_KEY) || 'null');
      return p && Number.isFinite(p.left) && Number.isFinite(p.top) ? p : null;
    } catch (e) { return null; }
  }

  // Re-anchor the saved spot, clamped so the header always stays reachable
  function applyDockPos() {
    const p = dockPosRead();
    if (!p) return;
    const vw = window.innerWidth, vh = window.innerHeight;
    els.dock.style.left = Math.max(4, Math.min(vw - 60, p.left)) + 'px';
    els.dock.style.top = Math.max(4, Math.min(vh - 40, p.top)) + 'px';
    els.dock.style.right = 'auto';
    els.dock.style.bottom = 'auto';
  }

  let dockDrag = null;
  const adHead = els.dock.querySelector('.ad-head');
  adHead.addEventListener('pointerdown', (e) => {
    // the collapse button (and anything else clickable in the header) keeps
    // its own clicks; only a plain drag on the header moves the panel
    if (e.button !== 0 || e.target.closest('button')) return;
    const r = els.dock.getBoundingClientRect();
    dockDrag = { dx: e.clientX - r.left, dy: e.clientY - r.top };
    // switch from the right-anchored layout to free positioning once, so
    // the panel stays exactly where it is on screen at drag start
    els.dock.style.left = r.left + 'px';
    els.dock.style.top = r.top + 'px';
    els.dock.style.right = 'auto';
    els.dock.style.bottom = 'auto';
    adHead.setPointerCapture(e.pointerId);
    e.preventDefault();
  });
  adHead.addEventListener('pointermove', (e) => {
    if (!dockDrag) return;
    const vw = window.innerWidth, vh = window.innerHeight;
    els.dock.style.left =
      Math.max(4, Math.min(vw - 60, e.clientX - dockDrag.dx)) + 'px';
    els.dock.style.top =
      Math.max(4, Math.min(vh - 40, e.clientY - dockDrag.dy)) + 'px';
  });
  function dockDragEnd() {
    if (!dockDrag) return;
    dockDrag = null;
    const r = els.dock.getBoundingClientRect();
    try {
      localStorage.setItem(DOCK_POS_KEY,
        JSON.stringify({ left: Math.round(r.left), top: Math.round(r.top) }));
    } catch (e) { /* storage blocked (private mode): the drag still works */ }
  }
  adHead.addEventListener('pointerup', dockDragEnd);
  adHead.addEventListener('pointercancel', dockDragEnd);
  adHead.addEventListener('dblclick', () => {
    try { localStorage.removeItem(DOCK_POS_KEY); } catch (e) { /* ignore */ }
    els.dock.style.left = '';
    els.dock.style.top = '';
    els.dock.style.right = '';
    els.dock.style.bottom = '';
  });
  // a smaller window can strand a saved spot off-screen — re-clamp on resize
  window.addEventListener('resize', () => {
    if (unlocked && !els.dock.classList.contains('hidden')) applyDockPos();
  });

  // ---- admin channel messages ----
  const n0 = net();
  if (n0) {
    n0.on('welcome', (msg) => {
      selfId = msg.id || null;
      course = msg.course || course;
    });
    n0.on('snapshot', (msg) => {
      if (!msg || !Array.isArray(msg.players)) return;
      players.clear();
      for (const p of msg.players) {
        if (p && typeof p.id === 'string') players.set(p.id, p);
      }
      renderPending = true;
    });
    n0.on('admin-message', (msg) => {
      if (msg.t === 'admin_ack') {
        if (msg.action === 'login') {
          // admin_login ack: the dock is unlocked
          unlocked = true;
          course = msg.course || course;
          // the room's current AI pace seeds the control (10 is the floor —
          // only seed when the server actually sent one)
          if (Number.isFinite(Number(msg.ai_speed))) {
            els.aiSpeed.value = Number(msg.ai_speed);
          }
          // the running mode seeds the selector, if any
          if (msg.mode === 'race' || msg.mode === 'tag' || msg.mode === 'dance') {
            els.mode.value = msg.mode;
          }
          // §52: seed the CAR select from the client roster manifest — the
          // same keys VALID_CARS validates server-side, so the list can
          // never drift from what the server accepts (cars.js loads before
          // this script; classic scripts share the global scope)
          if (els.car.options.length === 0) {
            const roster = typeof ROSTER !== 'undefined' ? ROSTER : [];
            for (const c of roster) {
              const opt = document.createElement('option');
              opt.value = c.key;
              opt.textContent = c.name;
              els.car.appendChild(opt);
            }
          }
          syncCarSelect(targetId);
          // unlocking came from the panel itself: the dock starts out owning
          // the keyboard until the marshal clicks back on the game screen
          dockPointerInside = true;
          closeLock();
          els.dock.classList.remove('hidden');
          els.dock.classList.remove('ad-collapsed');
          applyDockPos();
          addLog('marshal dock unlocked');
          render();
        } else if (msg.action === 'ai_speed') {
          // room-wide setting: keep the input in step with the server's value
          els.aiSpeed.value = msg.pct;
          addLog('ai_speed → ' + Math.round(Number(msg.pct) || 0) + '%');
        } else if (msg.action === 'mode') {
          addLog(msg.mode ? 'mode → ' + msg.mode : 'mode → stopped');
          if (msg.mode) els.mode.value = msg.mode;
        } else if (msg.action === 'ping') {
          // the server accepted the ping and opened its evidence watch
          addLog('watching the spot for ' +
                 Math.round(Number(msg.watch_s) || 0) + 's (' + msg.id + ')');
        } else if (msg.action === 'car') {
          // §52: the swap landed — keep the select on the car we asked for
          // (the next snapshot round-trip confirms the seat's real car)
          addLog('car → ' + nameOf(msg.target) + ' (' +
                 String(msg.car || '').replace(/^car_/, '') + ')');
          if (msg.target === targetId) els.car.value = msg.car;
        } else {
          addLog(msg.action + ' → ' + nameOf(msg.target));
          // a teleport landed: resume tracking the target's live position
          if (msg.action === 'teleport' && msg.target === targetId) {
            coordsDirty = false;
          }
        }
        return;
      }
      if (msg.t === 'admin_error') {
        if (!unlocked) {
          els.lockStatus.textContent = String(msg.message || 'rejected');
        }
        addLog('rejected: ' + (msg.message || '?'), true);
        return;
      }
      if (msg.t === 'admin_note') {
        // subtle toast for the targeted player — small corner line, fades
        els.toast.textContent = String(msg.text || '');
        els.toast.classList.remove('hidden', 'fading');
        if (toastTimer) clearTimeout(toastTimer);
        toastTimer = setTimeout(() => {
          els.toast.classList.add('fading');
          toastTimer = setTimeout(() => {
            els.toast.classList.add('hidden');
            els.toast.classList.remove('fading');
          }, 700);
        }, 2400);
      }
    });
    // a dropped socket kills the admin mark server-side: hide the dock,
    // the next Ctrl+Shift+L re-enters the password
    n0.on('online', (info) => {
      if (unlocked && info && info.connected === false) {
        unlocked = false;
        els.dock.classList.add('hidden');
        addLog('connection lost — admin lock expired', true);
      }
    });
  }

  // live gauges: repaint a few times a second while the dock is open
  setInterval(() => {
    if (renderPending && !els.dock.classList.contains('hidden') &&
        !els.dock.classList.contains('ad-collapsed')) {
      renderPending = false;
      render();
    }
  }, 400);

  // ?admin=1: open the lock once the join handshake lands — opening it over
  // the join screen would block the JOIN button (the lock is full-screen).
  // Ctrl+Shift+L still opens it immediately; submitLogin then tells the user
  // to join the desert first if they haven't.
  if (new URLSearchParams(location.search).get('admin') === '1') {
    const started = Date.now();
    const waitJoin = setInterval(() => {
      const n = net();
      if ((n && n.joined) || Date.now() - started > 300000) {
        clearInterval(waitJoin);
        if (n && n.joined) openLock();
      }
    }, 250);
  }
})();
