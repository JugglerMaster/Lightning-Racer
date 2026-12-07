// js/net.js
// Multiplayer connection: join overlay, cookies, state sync, reconnect.
// The server owns AI traffic and dynamic contacts; this client just sends its
// own car state and applies snapshots/corrections.

const DustNet = (() => {
  const COOKIE_AGE = 60 * 60 * 24 * 365;
  const VALID_CARS = new Set(['car_comet', 'car_boulder', 'car_mosey', 'car_ridge']);
  const listeners = new Map();

  const net = {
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
    _started: false,
  };

  // ------------------------------------------------------------ tiny events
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

  // ------------------------------------------------------------ cookies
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

  // ------------------------------------------------------------ connection
  function socketUrl() {
    const protocol = location.protocol === 'https:' ? 'wss://' : 'ws://';
    return protocol + location.host + '/ws';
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
        writeCookie('dv_name', net.name);
        writeCookie('dv_car', net.car);
        hideOverlay();
        setStatus('');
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
      case 'crash': {
        if (net.joined) emit('crash', msg);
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

  // ------------------------------------------------------------ public calls
  function connect(name, car) {
    cancelReconnect();
    net.desiredName = cleanName(name);
    net.desiredCar = validCar(car);
    net._full = false;
    writeCookie('dv_name', net.desiredName);
    writeCookie('dv_car', net.desiredCar);
    showOverlay();
    setBusy(true);
    setStatus('CONNECTING TO DUST VALLEY…');
    open();
  }

  function retry() {
    if (net.joined) return;
    cancelReconnect();
    net._full = false;
    setBusy(true);
    setStatus('RECONNECTING…');
    open();
  }

  function goOffline() {
    cancelReconnect();
    closeSocket();
    net._full = false;
    net.joined = false;
    net.multiplayer = false;
    net.playerId = null;
    net.online = 0;
    const name = cleanName(input ? input.value : net.desiredName);
    net.desiredName = name;
    writeCookie('dv_name', name);
    writeCookie('dv_car', net.desiredCar);
    hideOverlay();
    emit('offline-mode', {});
  }

  function setCar(key) {
    if (!VALID_CARS.has(key)) return;
    net.car = key;
    net.desiredCar = key;
    writeCookie('dv_car', key);
  }

  function sendState(player, carKey) {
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
    }));
  }

  // ------------------------------------------------------------ join overlay
  let overlay = null;
  let form = null;
  let input = null;
  let joinBtn = null;
  let offlineBtn = null;
  let statusEl = null;

  function showOverlay() {
    if (overlay) overlay.classList.remove('hidden');
  }

  function hideOverlay() {
    if (overlay) overlay.classList.add('hidden');
  }

  function setStatus(text, isError) {
    if (!statusEl) return;
    statusEl.textContent = text || '';
    statusEl.classList.toggle('error', !!isError);
  }

  function setBusy(busy) {
    if (joinBtn) joinBtn.disabled = busy;
    if (offlineBtn) offlineBtn.disabled = false;
  }

  function boot() {
    if (net._started) return;
    net._started = true;

    overlay = document.getElementById('join');
    form = document.getElementById('joinForm');
    input = document.getElementById('nameInput');
    joinBtn = document.getElementById('joinBtn');
    offlineBtn = document.getElementById('offlineBtn');
    statusEl = document.getElementById('joinStatus');

    const savedName = readCookie('dv_name');
    const savedCar = readCookie('dv_car');
    if (savedName) input.value = savedName;
    if (savedCar && VALID_CARS.has(savedCar)) {
      net.car = savedCar;
      net.desiredCar = savedCar;
    }

    form.addEventListener('submit', (event) => {
      event.preventDefault();
      connect(input.value, net.desiredCar);
    });

    offlineBtn.addEventListener('click', goOffline);

    // retry when the user clicks the status line while disconnected
    statusEl.addEventListener('click', () => {
      if (!net.joined) retry();
    });

    setTimeout(() => input.focus(), 60);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot, { once: true });
  } else {
    boot();
  }

  return {
    on,
    connect,
    retry,
    sendState,
    setCar,
    get joined() { return net.joined; },
    get multiplayer() { return net.multiplayer; },
    get playerId() { return net.playerId; },
    get online() { return net.online; },
    get max() { return net.max; },
    get name() { return net.name; },
  };
})();

window.DustNet = DustNet;
