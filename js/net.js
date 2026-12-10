// js/net.js
// Multiplayer connection: join overlay, cookies, state sync, reconnect.
// The server owns AI traffic and dynamic contacts; each client just sends its
// own car state and applies snapshots/corrections.
//
// Split-screen: one client per local seat. window.DustNet stays the seat-1
// client for compatibility; window.DustNet2 is the seat-2 client. DustLocal
// reads/writes how many seats this PC runs (localStorage.dv_local_players,
// toggled by the PLAYERS button on the join panel).

const DustNet = (() => {
  const COOKIE_AGE = 60 * 60 * 24 * 365;
  const VALID_CARS = new Set(['car_comet', 'car_boulder', 'car_mosey', 'car_ridge', 'car_sparkle', 'car_blaze']);
  const SEAT_SETTING_KEY = 'dv_local_players';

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

  function socketUrl() {
    const protocol = location.protocol === 'https:' ? 'wss://' : 'ws://';
    return protocol + location.host + '/ws';
  }

  // ------------------------------------------------------------ client factory
  function createClient(seat) {
    const nameCookie = seat === 0 ? 'dv_name' : 'dv_name2';
    const carCookie = seat === 0 ? 'dv_car' : 'dv_car2';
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
      desiredName: 'Driver',
      desiredCar: 'car_comet',
      lastWelcome: null,
      _lastSend: 0,
      _reconnectTimer: null,
      _full: false,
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
        ws.send(JSON.stringify({ t: 'join', name: net.desiredName, car: net.desiredCar }));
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
          net.online = Number(msg.online) || 1;
          net.max = Number(msg.max) || 10;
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
        case 'bump': {
          if (net.joined) emit('bump', msg);
          break;
        }
        case 'hit': {
          if (net.joined) emit('hit', msg);
          break;
        }
        // Boulder spin-out (§6.6): the server relays this to the struck
        // player when a charging Boulder touches them
        case 'spin': {
          if (net.joined) emit('spin', msg);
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
        // cannon shell sync (§6.6): the server relays the shooter's launch
        // state so every other client can draw the shell in flight
        case 'shot': {
          if (net.joined) emit('shot', msg);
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
        case 'modeEnd': {
          if (net.joined) emit('modeEnd', msg);
          break;
        }
        case 'full': {
          net._full = true;
          net.joined = false;
          showOverlay();
          setStatus('DUST VALLEY IS FULL (' + (msg.max || 10) + '/10) — TRY AGAIN SOON', true);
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

    function connect(name, car) {
      cancelReconnect();
      net.desiredName = cleanName(name);
      net.desiredCar = validCar(car);
      net._full = false;
      writeCookie(nameCookie, net.desiredName);
      writeCookie(carCookie, net.desiredCar);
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

    function sendState(player, carKey, rosterCar) {
      if (!net.joined || !net.ws || net.ws.readyState !== WebSocket.OPEN) return;
      const now = performance.now();
      if (now - net._lastSend < 48) return;
      net._lastSend = now;
      const car = carKey && VALID_CARS.has(carKey) ? carKey : net.desiredCar;
      net.desiredCar = car;
      net.ws.send(JSON.stringify({
        t: 'state',
        x: Math.round(player.container.x * 10) / 10,
        y: Math.round(player.container.y * 10) / 10,
        heading: Math.round(player.heading * 1000) / 1000,
        vx: Math.round(player.vx * 10) / 10,
        vy: Math.round(player.vy * 10) / 10,
        car,
        // network particles (§5 of PLAN.md): skid flag + damage let other
        // clients emit dust / skid marks / damage smoke for this car
        sk: player.drifting ? 1 : 0,
        dmg: rosterCar && Number.isFinite(rosterCar.damage)
          ? Math.round(rosterCar.damage * 100) / 100 : 0,
        // ability flag (§6.6): the server uses it for tag exemptions and
        // blast rules; other clients use it for the glow
        ab: player.abilityActive > 0 ? 1 : 0,
      }));
    }

    // fire a cannon blast (§6.6): the server sanity-clamps the point and
    // relays {t:'blast', x, y, by} to everyone
    function sendBlast(x, y) {
      // returns true only when the event actually went out — callers
      // (detonate) fall back to a local blast when it didn't
      if (!net.joined || !net.ws || net.ws.readyState !== WebSocket.OPEN) return false;
      net.ws.send(JSON.stringify({
        t: 'blast',
        x: Math.round(x * 10) / 10,
        y: Math.round(y * 10) / 10,
      }));
      return true;
    }

    // fire a cannon shell (§6.6): the server clamps it near the shooter and
    // relays {t:'shot', x, y, vx, vy, by} so every other client can draw the
    // projectile in flight — the flight itself stays shooter-authoritative
    function sendShot(x, y, vx, vy) {
      if (!net.joined || !net.ws || net.ws.readyState !== WebSocket.OPEN) return false;
      net.ws.send(JSON.stringify({
        t: 'shot',
        x: Math.round(x * 10) / 10,
        y: Math.round(y * 10) / 10,
        vx: Math.round(vx),
        vy: Math.round(vy),
      }));
      return true;
    }

    // fountain menu (§6.2): ask the server to start / stop / restart a mode
    function sendMode(action, mode) {
      if (!net.joined || !net.ws || net.ws.readyState !== WebSocket.OPEN) return false;
      net.ws.send(JSON.stringify({ t: 'mode', action, mode: mode || null }));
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
      sendState,
      sendBlast,
      sendShot,
      sendMode,
      setCar,
      emitOfflineMode,
      get joined() { return net.joined; },
      get multiplayer() { return net.multiplayer; },
      get playerId() { return net.playerId; },
      get online() { return net.online; },
      get max() { return net.max; },
      get name() { return net.name; },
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

  function boot() {
    if (overlay === null) {
      overlay = document.getElementById('join');
      form = document.getElementById('joinForm');
      input = document.getElementById('nameInput');
      input2 = document.getElementById('nameInput2');
      p2Row = document.getElementById('p2Row');
      playersBtn = document.getElementById('playersBtn');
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
    const savedName2 = readCookie('dv_name2');
    const savedCar2 = readCookie('dv_car2');
    if (savedName2 && input2) input2.value = savedName2;
    if (savedCar2 && VALID_CARS.has(savedCar2)) {
      clients[1].desiredCar = savedCar2;
    }
    renderPlayersToggle();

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
      clients[0].connect(input ? input.value : 'Driver', clients[0].desiredCar);
      if (count === 2) {
        clients[1].connect(input2 ? input2.value : 'Driver 2', clients[1].desiredCar);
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