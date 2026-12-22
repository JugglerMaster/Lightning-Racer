// js/net.js
// Multiplayer connection: join overlay, cookies, input streaming, reconnect.
// §50: the server is the sole simulation authority for every car — each
// client streams its seat's resolved input state (~60 Hz) and renders the
// interpolated snapshots that come back. No local prediction, no corrections.
//
// Split-screen: one client per local seat. window.DustNet stays the seat-1
// client for compatibility; window.DustNet2 is the seat-2 client. DustLocal
// reads/writes how many seats this PC runs (localStorage.dv_local_players,
// toggled by the PLAYERS button on the join panel).
//
// Courses (PLAN.md §15 Phase 1): the join form's map list reads the course
// registry (assets/courses/courses.json); the chosen id rides in `join` and
// the server echoes it back in `welcome`. Switching courses re-parses world
// geometry, which only happens at boot, so the choice is remembered in
// localStorage (dv_course) and the page reloads.

const DustNet = (() => {
  const COOKIE_AGE = 60 * 60 * 24 * 365;
  // Derived from js/cars.js ROSTER — index.html loads cars.js before this
  // script and classic scripts share the global scope (js/trafficbrain.js
  // reads ROSTER the same way), so the client keeps exactly one car list.
  const VALID_CARS = new Set(ROSTER.map((c) => c.key));
  const SEAT_SETTING_KEY = 'dv_local_players';
  const COURSE_STORAGE_KEY = 'dv_course';

  // ------------------------------------------------------------ seat count
  const DustLocal = {
    count() {
      try {
        return parseInt(localStorage.getItem(SEAT_SETTING_KEY), 10) === 2 ? 2 : 1;
      } catch {
        return 1;
      }
    },
    setCount(n) {
      try {
        localStorage.setItem(SEAT_SETTING_KEY, n === 2 ? '2' : '1');
      } catch { /* private mode etc. */ }
    },
  };
  window.DustLocal = DustLocal;

  // ------------------------------------------------------------ shared helpers
  function readCookie(name) {
    const pattern = new RegExp('(?:^|; )' + name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '=([^;]*)');
    const match = document.cookie.match(pattern);
    if (!match) return null;
    try {
      return decodeURIComponent(match[1]);
    } catch {
      return match[1];
    }
  }

  function writeCookie(name, value) {
    document.cookie = name + '=' + encodeURIComponent(value) +
      '; Max-Age=' + COOKIE_AGE + '; Path=/; SameSite=Lax';
  }

  function cleanName(raw) {
    const name = String(raw || '').replace(/\s+/g, ' ').trim().slice(0, 16).trim();
    return name || 'Driver';
  }

  function validCar(key) {
    return VALID_CARS.has(key) ? key : 'car_comet';
  }

  // §58: a paintway is one of the car's baked AI colourways (CAR_SCHEME_KEYS
  // in js/world.js); anything else — null included — means STOCK paint. The
  // server validates join the same way (server.py _SCHEMES_BY_CAR).
  function validScheme(car, key) {
    const pairs = typeof CAR_SCHEME_KEYS !== 'undefined' ? CAR_SCHEME_KEYS : null;
    const pair = pairs && pairs[car];
    if (!pair || !pair.length) return null;
    return pair.indexOf(key) >= 0 ? key : null;
  }

  function socketUrl() {
    const protocol = location.protocol === 'https:' ? 'wss://' : 'ws://';
    return protocol + location.host + '/ws';
  }

  // ------------------------------------------------------------ client factory
  function createClient(seat) {
    const nameCookie = seat === 0 ? 'dv_name' : 'dv_name2';
    const carCookie = seat === 0 ? 'dv_car' : 'dv_car2';
    // §58: the seat's paintway persists like its car (empty value = STOCK)
    const schemeCookie = seat === 0 ? 'dv_scheme' : 'dv_scheme2';
    const listeners = new Map();

    const net = {
      seat,
      ws: null,
      joined: false,
      multiplayer: false,
      playerId: null,
      online: 0,
      max: 10,
      name: 'Driver',
      car: 'car_comet',
      // §58: the seat's paintway overlay (a baked ai_* key or null = STOCK).
      // desiredScheme rides the join and the cookie; the sim owns the live
      // value online and the snapshot's sc field syncs it back.
      scheme: null,
      // Course to join (§15 Phase 1). boot() sets it from the map list's
      // saved choice; the join message carries it and the server refuses
      // ids it does not know.
      course: 'dust-valley',
      desiredName: 'Driver',
      desiredCar: 'car_comet',
      desiredScheme: null,
      lastWelcome: null,
      _reconnectTimer: null,
      _full: false,
      _kicked: false,
    };

    function on(event, fn) {
      if (!listeners.has(event)) listeners.set(event, new Set());
      listeners.get(event).add(fn);
      return () => {
        const set = listeners.get(event);
        if (set) set.delete(fn);
      };
    }

    function emit(event, payload) {
      const set = listeners.get(event);
      if (!set) return;
      for (const fn of set) {
        try {
          fn(payload);
        } catch (error) {
          console.error('[DustNet] listener error', error);
        }
      }
    }

    function closeSocket() {
      const ws = net.ws;
      net.ws = null;
      if (ws && ws.readyState <= WebSocket.OPEN) {
        try {
          ws.close();
        } catch {
          /* already gone */
        }
      }
    }

    function open() {
      closeSocket();
      let ws;
      try {
        ws = new WebSocket(socketUrl());
      } catch (error) {
        setStatus("CAN'T REACH THE SERVER — RETRYING…", true);
        scheduleReconnect();
        return;
      }
      net.ws = ws;

      ws.addEventListener('open', () => {
        if (net.ws !== ws) return;
        ws.send(JSON.stringify({ t: 'join', name: net.desiredName, car: net.desiredCar, scheme: net.desiredScheme, course: net.course }));
      });

      ws.addEventListener('message', (event) => {
        if (net.ws !== ws) return;
        handleMessage(event.data);
      });

      ws.addEventListener('close', () => {
        if (net.ws !== ws) return;
        net.ws = null;
        handleClose();
      });

      ws.addEventListener('error', () => {
        // close follows and handles the retry
      });
    }

    function handleMessage(raw) {
      let msg;
      try {
        msg = JSON.parse(raw);
      } catch {
        return;
      }
      if (!msg || typeof msg !== 'object') return;

      switch (msg.t) {
        case 'welcome': {
          net.joined = true;
          net.multiplayer = true;
          net.playerId = msg.id || null;
          net.name = msg.name || net.desiredName;
          net.car = validCar(msg.car);
          net.desiredName = net.name;
          net.desiredCar = net.car;
          // §58: the server's validated paintway (null = STOCK) — an unknown
          // or off-model key arrives as null and lands the car on STOCK
          net.scheme = validScheme(net.car, msg.scheme);
          net.desiredScheme = net.scheme;
          writeCookie(schemeCookie, net.scheme || '');
          net.online = Number(msg.online) || 1;
          net.max = Number(msg.max) || 10;
          // server-confirmed echo of the course we joined
          if (msg.course) net.course = msg.course;
          net.lastWelcome = msg;
          writeCookie(nameCookie, net.name);
          writeCookie(carCookie, net.car);
          setBusy(false);
          if (allActiveJoined()) {
            hideOverlay();
            setStatus('');
          }
          emit('welcome', msg);
          emit('online', { online: net.online, max: net.max, connected: true });
          break;
        }
        case 'snap': {
          net.online = Number(msg.online) || 0;
          if (!net.joined) break;
          emit('snapshot', msg);
          emit('online', { online: net.online, max: net.max, connected: true });
          break;
        }
        case 'hit': {
          if (net.joined) emit('hit', msg);
          break;
        }
        case 'crash': {
          if (net.joined) emit('crash', msg);
          break;
        }
        // fountain plaza modes (§6.2-6.5): the server arbitrates everything
        // and broadcasts these; each client just reacts
        case 'mode': {
          if (net.joined) emit('mode', msg);
          break;
        }
        case 'laps': {
          // §59: the room's race total changed at the fountain
          if (net.joined) emit('laps', msg);
          break;
        }
        case 'stage': {
          if (net.joined) emit('stage', msg);
          break;
        }
        case 'countdown': {
          if (net.joined) emit('countdown', msg);
          break;
        }
        case 'go': {
          if (net.joined) emit('go', msg);
          break;
        }
        case 'blast': {
          if (net.joined) emit('blast', msg);
          break;
        }
        case 'tagged': {
          if (net.joined) emit('tagged', msg);
          break;
        }
        case 'raceEnd': {
          if (net.joined) emit('raceEnd', msg);
          break;
        }
        // §60 race entry: the server's answer to a race_enter — ok carries
        // the grid slot, a refusal carries a reason for the seat's popup
        case 'race_enter_ack': {
          if (net.joined) emit('race_enter_ack', msg);
          break;
        }
        // §19 best-lap record: a lap just beat the room's record for this
        // car — every tab hears the same server number
        case 'bestlap': {
          if (net.joined) emit('bestlap', msg);
          break;
        }
        // §56 time attack: ta_run/ta_split/ta_finish ride the driver's own
        // connection (per-seat handlers in main.js); ta_info/ta_board are
        // room-wide and land on every connection (shared scene state)
        case 'ta_run':
        case 'ta_split':
        case 'ta_finish':
        case 'ta_info':
        case 'ta_board': {
          if (net.joined) emit(msg.t, msg);
          break;
        }
        case 'modeEnd': {
          if (net.joined) emit('modeEnd', msg);
          break;
        }
        case 'full': {
          net._full = true;
          net.joined = false;
          showOverlay();
          const entry = courseEntries.find((c) => c.id === net.course);
          const room = entry ? String(entry.name || entry.id).toUpperCase() : 'THE DESERT';
          setStatus(room + ' IS FULL (' + (msg.max || 10) + ') — TRY AGAIN SOON', true);
          setBusy(false);
          emit('offline', { reason: 'full' });
          break;
        }
        case 'error': {
          net.joined = false;
          showOverlay();
          setStatus('SERVER SAID: ' + String(msg.message || 'UNKNOWN ERROR').toUpperCase(), true);
          setBusy(false);
          break;
        }
        case 'kicked': {
          // admin kick (§16): deliberate, not a dropout — suppress the
          // automatic reconnect and park on the join screen with the reason
          net._kicked = true;
          net.joined = false;
          showOverlay();
          setStatus('KICKED BY A MARSHAL: ' + String(msg.reason || 'removed from the server').toUpperCase(), true);
          setBusy(false);
          emit('offline', { reason: 'kicked', wasJoined: true });
          break;
        }
        case 'admin_ack':
        case 'admin_error':
        case 'admin_note':
        case 'admin_apply':
        case 'force_drive': {
          // admin channel (§16): forwarded to the marshal dock and any
          // state appliers (main.js applies admin_apply / force_drive)
          emit('admin-message', msg);
          break;
        }
        default:
          break;
      }
    }

    function handleClose() {
      const wasJoined = net.joined;
      net.joined = false;

      if (net._full) {
        net._full = false;
        return;
      }

      if (net._kicked) {
        // kicked (§16): stay on the join screen — reconnecting would just
        // re-join the room we were removed from
        net._kicked = false;
        return;
      }

      if (net.multiplayer) {
        // dropped mid-session: keep the world visible, retry in the background
        emit('offline', { reason: 'disconnected', wasJoined });
        emit('online', { online: 0, max: net.max, connected: false });
        scheduleReconnect();
        return;
      }

      showOverlay();
      setStatus("CAN'T REACH THE SERVER — RETRYING…", true);
      setBusy(false);
      scheduleReconnect();
    }

    function scheduleReconnect() {
      if (net._reconnectTimer) return;
      net._reconnectTimer = setTimeout(() => {
        net._reconnectTimer = null;
        if (!net.joined && !net._full) open();
      }, 1800);
    }

    function cancelReconnect() {
      if (net._reconnectTimer) {
        clearTimeout(net._reconnectTimer);
        net._reconnectTimer = null;
      }
    }

    function connect(name, car, scheme) {
      cancelReconnect();
      net.desiredName = cleanName(name);
      net.desiredCar = validCar(car);
      net.desiredScheme = validScheme(net.desiredCar, scheme);
      net._full = false;
      net._kicked = false;
      writeCookie(nameCookie, net.desiredName);
      writeCookie(carCookie, net.desiredCar);
      writeCookie(schemeCookie, net.desiredScheme || '');
      open();
    }

    function retry() {
      if (net.joined) return;
      cancelReconnect();
      net._full = false;
      open();
    }

    function reset() {
      cancelReconnect();
      closeSocket();
      net._full = false;
      net.joined = false;
      net.multiplayer = false;
      net.playerId = null;
      net.online = 0;
    }

    function setCar(key) {
      if (!VALID_CARS.has(key)) return;
      net.car = key;
      net.desiredCar = key;
      writeCookie(carCookie, key);
    }

    // §58: track the seat's paintway for the next join — cookie + desired
    // value only, no wire message. The live scheme belongs to the sim: online
    // it cycles from scheme presses and the snapshot's sc field syncs it back
    // through remote.js. The optional car argument overrides net.car for the
    // validation — net.car can lag a server-driven swap (the online mirror
    // never calls setCar), and the caller's car is the authoritative one.
    function setScheme(key, car) {
      key = validScheme(car || net.car, key);
      if (key === net.scheme && key === net.desiredScheme) return;
      net.scheme = key;
      net.desiredScheme = key;
      writeCookie(schemeCookie, key || '');
    }

    // course choice for the next join (§15 Phase 1); the map list calls this
    // before the form is submitted
    function setCourse(id) {
      if (typeof id === 'string' && id) net.course = id;
    }

    // §50: stream this seat's resolved input state (~60 Hz) — the server is
    // the sole simulation authority and this message is the only way its car
    // moves. holds = binary actions, presses = the one-shot buffer (ability +
    // car1..car6), axis = analog throttle/steer. The per-seat display fields
    // (interactName/boostName/touch/swapRange/sens) let the ported prompt
    // strings name the seat's actual keys.
    //
    // AI fold: the staging convoy and the assist driver write local.aiCmd /
    // local.aiFull every frame. The offline sim folds them inside
    // updatePlayer, but the server never sees an aiCmd — so the fold happens
    // here, reproducing js/cars.js updatePlayer's semantics exactly:
    // - steer: whenever aiCmd exists the AI's steer replaces the player's —
    //   left/right holds are suppressed so the sim's `axis or holds` cannot
    //   resurrect the player's steering on top of it;
    // - throttle: aiFull replaces the pedals (the AI's value rides the axis,
    //   up/down suppressed); otherwise the player's own axis/holds;
    // - boost: suppressed while aiFull (kid mode / service errand);
    // - handbrake: stays with the player — the sim ignores ai.handbrake, so
    //   the autopilot's brake-before-overshoot intent is dropped online
    //   (accepted);
    // - interact: aiCmd.interact folds into the interact hold.
    function sendInput(local) {
      if (!net.joined || !net.ws || net.ws.readyState !== WebSocket.OPEN) return;
      const keys = window.DustKeys;
      if (!keys || !local) return;
      const seat = local.seat;
      const ai = local.aiCmd;
      const aiFull = !!ai && !!local.aiFull;

      const holds = {};
      for (const action of ['up', 'down', 'left', 'right', 'boost', 'handbrake']) {
        holds[action] = keys.isDown(seat, action);
      }
      holds.interact = keys.isDown(seat, 'interact') || keys.isDown(seat, 'interactAlt')
        || !!(ai && ai.interact);

      let throttle = keys.axisValue(seat, 'throttleY')
        || ((holds.up ? 1 : 0) - (holds.down ? 1 : 0));
      let steer = keys.axisValue(seat, 'steerX')
        || ((holds.right ? 1 : 0) - (holds.left ? 1 : 0));
      if (aiFull) throttle = Number(ai.throttle) || 0;
      if (ai) {
        steer = Number(ai.steer) || 0;
        holds.left = false;
        holds.right = false;
      }
      if (aiFull) {
        holds.up = false;
        holds.down = false;
        holds.boost = false;
      }

      // presses: drain the seat's queue wholesale — it carries 'ability' and
      // car1..car6. The sim consumes 'ability' unconditionally every frame,
      // so it must NEVER be consumed client-side online.
      const presses = [];
      const queue = keys.pressQueues && keys.pressQueues[seat];
      if (queue) {
        for (const action of queue) presses.push(action);
        queue.clear();
      }

      // autopilot fountain pick (§6.2): aiCmd.fmAction carries an FM_LABELS
      // entry when the AI driver stops at the plaza. Online the sim owns the
      // menu, so the pick folds into the car key the number keys would press
      // — the sim gates it, fires it, and refuses through fm_hint. One-shot:
      // cleared after the fold so a stale pick can't re-queue every frame.
      if (ai && ai.fmAction) {
        const labels = typeof FM_LABELS !== 'undefined'
          ? FM_LABELS : ['RACE', 'TAG', 'STOP', 'RESTART', 'DANCE'];
        const idx = labels.indexOf(String(ai.fmAction).toUpperCase());
        ai.fmAction = null;
        if (idx >= 0) presses.push('car' + (idx + 1));
      }

      const binds = keys.bindsFor(seat);
      const carKeys = ['car1', 'car2', 'car3', 'car4', 'car5', 'car6'];
      const swapKeys = carKeys.map((a) => prettyKeyName(binds[a].code)).join(' / ');
      net.ws.send(JSON.stringify({
        t: 'input',
        holds,
        presses,
        axis: {
          throttle: Phaser.Math.Clamp(throttle, -1, 1),
          steer: Phaser.Math.Clamp(steer, -1, 1),
        },
        interactName: prettyKeyName(binds.interact.code),
        boostName: prettyKeyName(binds.boost.code),
        touch: document.documentElement.classList.contains('touch-mode'),
        // compact '1-6' while the car keys sit on the default digits; a
        // rebind sends the full pretty list instead (the sim splices this
        // into the shop prompt)
        swapRange: binds.car1.code === 'Digit1' && binds.car6.code === 'Digit6'
          ? '1-6' : swapKeys,
        sens: window.DustHandling ? DustHandling.steer(seat) : 1,
      }));
    }

    // raw send for the admin channel (§16) and probes — returns false when
    // the socket isn't open so callers can report instead of throwing
    function sendRaw(obj) {
      if (!net.ws || net.ws.readyState !== WebSocket.OPEN) return false;
      try {
        net.ws.send(JSON.stringify(obj));
        return true;
      } catch {
        return false;
      }
    }

    // fountain menu (§6.2): ask the server to start / stop / restart a mode
    function sendMode(action, mode) {
      if (!net.joined || !net.ws || net.ws.readyState !== WebSocket.OPEN) return false;
      net.ws.send(JSON.stringify({ t: 'mode', action, mode: mode || null }));
      return true;
    }

    // §60 race entry: ask for a grid slot in the staged race — the seat is
    // only enrolled if the server answers race_enter_ack ok (stage +
    // countdown window only; the server refuses outside it)
    function sendRaceEnter() {
      if (!net.joined || !net.ws || net.ws.readyState !== WebSocket.OPEN) return false;
      net.ws.send(JSON.stringify({ t: 'race_enter' }));
      return true;
    }

    function emitOfflineMode() {
      emit('offline-mode', {});
    }

    return {
      seat,
      on,
      connect,
      retry,
      reset,
      sendInput,
      sendMode,
      sendRaceEnter,
      sendRaw,
      setCar,
      setScheme,
      setCourse,
      emitOfflineMode,
      get joined() { return net.joined; },
      get multiplayer() { return net.multiplayer; },
      get playerId() { return net.playerId; },
      get online() { return net.online; },
      get max() { return net.max; },
      get name() { return net.name; },
      get car() { return net.car; },
      get scheme() { return net.scheme; },
      get course() { return net.course; },
    };
  }

  const clients = [createClient(0), createClient(1)];

  // ------------------------------------------------------------ join overlay
  let overlay = null;
  let form = null;
  let input = null;
  let input2 = null;
  let p2Row = null;
  let playersBtn = null;
  let deviceBtn = null;
  let deviceBtn2 = null;
  let joinBtn = null;
  let offlineBtn = null;
  let statusEl = null;
  let activeSeats = 1; // how many seats the current join attempt targets

  function showOverlay() {
    if (overlay) overlay.classList.remove('hidden');
  }

  function hideOverlay() {
    if (overlay) overlay.classList.add('hidden');
    // give the keyboard back to the game: a focused name input swallows
    // ENTER/SPACE (and types stray characters) instead of starting the drive
    const ae = document.activeElement;
    if (ae && /^(INPUT|TEXTAREA|SELECT)$/.test(ae.tagName)) ae.blur();
  }

  function setStatus(text, isError) {
    if (!statusEl) return;
    statusEl.textContent = text || '';
    statusEl.classList.toggle('error', !!isError);
  }

  function setBusy(busy) {
    if (joinBtn) joinBtn.disabled = busy;
    if (offlineBtn) offlineBtn.disabled = false;
    if (playersBtn) playersBtn.disabled = busy;
  }

  function allActiveJoined() {
    for (let s = 0; s < activeSeats; s++) {
      if (!clients[s].joined) return false;
    }
    return true;
  }

  // tell the scene how many local seats this join attempt needs (creates the
  // seat-2 player/camera/HUD when needed)
  function applyLocalPlayers(count) {
    const game = window.dustValley;
    const scene = game && game.scene ? game.scene.getScene('dust-valley') : null;
    if (scene && typeof scene.setLocalPlayers === 'function') scene.setLocalPlayers(count);
  }

  function renderPlayersToggle() {
    const count = DustLocal.count();
    if (playersBtn) playersBtn.textContent = 'PLAYERS: ' + count;
    if (p2Row) p2Row.style.display = count === 2 ? 'block' : 'none';
  }

  // §55: per-seat input-device declaration — each button cycles the seat
  // between KEYBOARD and GAMEPAD (session-only seat state; the join overlay
  // reappears after a reload, which is where it gets set again). The seat-2
  // button lives inside p2Row, so it shows/hides with the seat count like the
  // P2 name row; offline join gets the same toggle for free.
  function renderDeviceToggles() {
    if (!window.DustKeys) return;
    const label = (seat) => 'PLAYER ' + (seat + 1) + ': ' +
      (DustKeys.deviceMode(seat) === 'gamepad' ? 'GAMEPAD' : 'KEYBOARD');
    if (deviceBtn) deviceBtn.textContent = label(0);
    if (deviceBtn2) deviceBtn2.textContent = label(1);
  }

  function wireDeviceToggle(btn, seat) {
    if (!btn || !window.DustKeys) return;
    btn.addEventListener('click', () => {
      DustKeys.setDeviceMode(seat,
        DustKeys.deviceMode(seat) === 'gamepad' ? 'keyboard' : 'gamepad');
      renderDeviceToggles();
    });
  }

  // ------------------------------------------------------------ course list
  // §15 Phase 1: the map list. Entries come from the course registry
  // (assets/courses/courses.json); the chosen id rides in `join`. Switching
  // courses re-parses world geometry (bootGame in main.js), so a choice is
  // remembered in localStorage and the page reloads.
  let courseEntries = [];
  let selectedCourse = 'dust-valley';

  async function loadCourses() {
    try {
      const res = await fetch('assets/courses/courses.json');
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const manifest = await res.json();
      const list = Array.isArray(manifest.courses) ? manifest.courses : [];
      courseEntries = list.filter((c) => c && c.id && c.file);
    } catch (error) {
      console.warn('[DustNet] course manifest unavailable, single-course mode:', error);
      courseEntries = [];
    }
    // remember the saved choice (or fall back to the first manifest entry)
    let saved = null;
    try { saved = localStorage.getItem(COURSE_STORAGE_KEY); } catch { /* private mode */ }
    selectedCourse = courseEntries.some((c) => c.id === saved)
      ? saved
      : (courseEntries[0] ? courseEntries[0].id : 'dust-valley');
    for (const client of clients) client.setCourse(selectedCourse);
    renderCourseList();
  }

  function renderCourseList() {
    const list = document.getElementById('courseList');
    if (!list) return;
    list.textContent = '';
    for (const entry of courseEntries) {
      const item = document.createElement('button');
      item.type = 'button';
      item.className = 'course-item' + (entry.id === selectedCourse ? ' selected' : '');
      item.dataset.course = entry.id;
      // preview: a hex colour swatch, or a data: URI image
      const swatch = document.createElement('span');
      swatch.className = 'swatch';
      const preview = String(entry.preview || '#d4a56a');
      if (/^data:/i.test(preview)) {
        swatch.style.backgroundImage = `url("${preview}")`;
        swatch.style.backgroundSize = 'cover';
      } else {
        swatch.style.background = preview;
      }
      const name = document.createElement('span');
      name.className = 'cname';
      name.textContent = String(entry.name || entry.id);
      item.append(swatch, name);
      if (entry.author) {
        const author = document.createElement('span');
        author.className = 'cauthor';
        author.textContent = String(entry.author);
        item.append(author);
      }
      item.addEventListener('click', () => selectCourse(entry.id));
      list.append(item);
    }
    // the seat-cap line follows the selected course's own limit
    const entry = courseEntries.find((c) => c.id === selectedCourse);
    const maxEl = document.querySelector('#join .max');
    if (maxEl) {
      const max = entry && entry.max ? Number(entry.max) : 10;
      maxEl.textContent = 'UP TO ' + max + ' DRIVER' + (max === 1 ? '' : 'S') +
        ' · SAME WORLD';
    }
  }

  function selectCourse(id) {
    if (id === selectedCourse) return;
    selectedCourse = id;
    try { localStorage.setItem(COURSE_STORAGE_KEY, id); } catch { /* private mode */ }
    // keep typed names across the reload (cookies are read back by boot())
    if (input && input.value.trim()) writeCookie('dv_name', input.value.trim());
    if (input2 && input2.value.trim()) writeCookie('dv_name2', input2.value.trim());
    location.reload();
  }

  function boot() {
    if (overlay === null) {
      overlay = document.getElementById('join');
      form = document.getElementById('joinForm');
      input = document.getElementById('nameInput');
      input2 = document.getElementById('nameInput2');
      p2Row = document.getElementById('p2Row');
      playersBtn = document.getElementById('playersBtn');
      deviceBtn = document.getElementById('deviceBtn');
      deviceBtn2 = document.getElementById('deviceBtn2');
      joinBtn = document.getElementById('joinBtn');
      offlineBtn = document.getElementById('offlineBtn');
      statusEl = document.getElementById('joinStatus');
      if (!overlay) return; // no join panel in this build
    }

    const savedName = readCookie('dv_name');
    const savedCar = readCookie('dv_car');
    if (savedName && input) input.value = savedName;
    if (savedCar && VALID_CARS.has(savedCar)) {
      clients[0].desiredCar = savedCar;
    }
    // §58: the paintway restores with the car it belongs to (validated
    // against the seat's car — an off-model cookie key lands on STOCK)
    const savedScheme = readCookie('dv_scheme');
    if (savedScheme) clients[0].desiredScheme = validScheme(clients[0].desiredCar, savedScheme);
    const savedName2 = readCookie('dv_name2');
    const savedCar2 = readCookie('dv_car2');
    if (savedName2 && input2) input2.value = savedName2;
    if (savedCar2 && VALID_CARS.has(savedCar2)) {
      clients[1].desiredCar = savedCar2;
    }
    const savedScheme2 = readCookie('dv_scheme2');
    if (savedScheme2) clients[1].desiredScheme = validScheme(clients[1].desiredCar, savedScheme2);
    renderPlayersToggle();
    renderDeviceToggles();
    wireDeviceToggle(deviceBtn, 0);
    wireDeviceToggle(deviceBtn2, 1);
    loadCourses();

    if (playersBtn) {
      playersBtn.addEventListener('click', () => {
        DustLocal.setCount(DustLocal.count() === 1 ? 2 : 1);
        renderPlayersToggle();
      });
    }

    form.addEventListener('submit', (event) => {
      event.preventDefault();
      const count = DustLocal.count();
      activeSeats = count;
      applyLocalPlayers(count);
      showOverlay();
      setBusy(true);
      setStatus('CONNECTING TO DUST VALLEY…');
      clients[0].connect(input ? input.value : 'Driver', clients[0].desiredCar, clients[0].desiredScheme);
      if (count === 2) {
        clients[1].connect(input2 ? input2.value : 'Driver 2', clients[1].desiredCar, clients[1].desiredScheme);
      }
    });

    offlineBtn.addEventListener('click', goOffline);

    // retry when the user clicks the status line while disconnected
    statusEl.addEventListener('click', () => {
      if (joinBtn && joinBtn.disabled) return;
      let any = false;
      for (let s = 0; s < activeSeats; s++) {
        if (!clients[s].joined) {
          clients[s].retry();
          any = true;
        }
      }
      if (any) {
        setBusy(true);
        setStatus('RECONNECTING…');
      }
    });

    setTimeout(() => { if (input) input.focus(); }, 60);
  }

  function goOffline() {
    const count = DustLocal.count();
    activeSeats = count;
    applyLocalPlayers(count);
    for (const client of clients) client.reset();
    const name = cleanName(input ? input.value : 'Driver');
    clients[0].desiredName = name;
    writeCookie('dv_name', name);
    const name2 = cleanName(input2 ? input2.value : 'Driver 2');
    clients[1].desiredName = name2;
    writeCookie('dv_name2', name2);
    setBusy(false);
    hideOverlay();
    clients[0].emitOfflineMode();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot, { once: true });
  } else {
    boot();
  }

  window.DustNet = clients[0];
  window.DustNet2 = clients[1];

  return clients[0];
})();