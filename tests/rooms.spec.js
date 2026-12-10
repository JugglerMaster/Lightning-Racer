// tests/rooms.spec.js — §15 Phase 1: course registry + per-course rooms.
//
// Three surfaces:
//   1. join protocol over raw sockets — the join carries a course id, the
//      server refuses ids it does not know (and joins with no id at all),
//      and welcome echoes the course back so every client parses the same
//      map. Two sockets on the same course share one room.
//   2. per-room capacity — a room refuses joins past its OWN max (the
//      manifest's per-course `max`), not a global cap. Needs an empty room,
//      so it runs against a private server instance (dedicated-server.js).
//   3. the join form's map list — names + preview swatches from the manifest,
//      the saved choice highlighted.
//
// The protocol + UI probes are harmless on the shared suite server (they
// join and disconnect immediately); only the capacity probe needs isolation.
const { test, expect } = require('@playwright/test');
const { startDedicatedServer, stopDedicatedServer } = require('./dedicated-server');

const DEDICATED_PORT = 8237;
let dedicated = null;

test.beforeAll(async () => {
  dedicated = await startDedicatedServer(DEDICATED_PORT);
});

test.afterAll(async () => {
  stopDedicatedServer(dedicated);
  dedicated = null;
});

// Open one raw socket, send `joinMsg`, resolve with the first server reply
// (and, when waitForClose is set, the socket's close code after it).
function joinProbe(page, joinMsg, waitForClose = false) {
  return page.evaluate(({ msg, waitForClose }) => new Promise((resolve) => {
    const ws = new WebSocket('ws://' + location.host + '/ws');
    let settled = false;
    let message = null;
    const settle = (result) => {
      if (settled) return;
      settled = true;
      try { ws.close(); } catch { /* already gone */ }
      resolve(result);
    };
    ws.onopen = () => ws.send(JSON.stringify(msg));
    ws.onmessage = (ev) => {
      message = JSON.parse(ev.data);
      if (!waitForClose) settle({ kind: 'message', data: message });
    };
    ws.onclose = (ev) => {
      settle(waitForClose
        ? { kind: 'close', data: message, code: ev.code }
        : { kind: 'close', code: ev.code });
    };
    ws.onerror = () => settle({ kind: 'error' });
    setTimeout(() => settle({ kind: 'timeout' }), 8000);
  }), { msg: joinMsg, waitForClose });
}

test('join carries the course and welcome echoes it back', async ({ page }) => {
  await page.goto('/');
  const res = await joinProbe(page, {
    t: 'join', name: 'RoomsProbe', car: 'car_comet', course: 'dust-valley',
  });
  expect(res.kind).toBe('message');
  expect(res.data.t).toBe('welcome');
  expect(res.data.course).toBe('dust-valley');
  expect(typeof res.data.max).toBe('number');
});

test('unknown course id is refused', async ({ page }) => {
  await page.goto('/');
  const res = await joinProbe(page, {
    t: 'join', name: 'RoomsProbe', car: 'car_comet', course: 'no-such-map',
  }, true);
  expect(res.data, 'an error message arrived before the close').not.toBeNull();
  expect(res.data.t).toBe('error');
  expect(res.data.message).toMatch(/course/i);
  expect(res.code).toBe(4000);
});

test('join without a course is refused', async ({ page }) => {
  await page.goto('/');
  const res = await joinProbe(page, {
    t: 'join', name: 'RoomsProbe', car: 'car_comet',
  }, true);
  expect(res.data, 'an error message arrived before the close').not.toBeNull();
  expect(res.data.t).toBe('error');
  expect(res.code).toBe(4000);
});

test('two sockets on the same course share one room', async ({ page }) => {
  await page.goto('/');
  const res = await page.evaluate(async () => {
    const base = location.origin.replace(/^http/, 'ws') + '/ws';
    const open = (name) => new Promise((resolve) => {
      const ws = new WebSocket(base);
      ws.onopen = () => ws.send(JSON.stringify({
        t: 'join', name, car: 'car_comet', course: 'dust-valley',
      }));
      ws.onmessage = (ev) => resolve({ ws, data: JSON.parse(ev.data) });
      ws.onerror = () => resolve({ ws, data: { t: 'error' } });
    });
    const a = await open('RoomShareA');
    const b = await open('RoomShareB');
    // wait for a snapshot on B that includes A's player id
    const saw = await new Promise((resolve) => {
      const timer = setTimeout(() => resolve(false), 5000);
      const onMsg = (ev) => {
        const d = JSON.parse(ev.data);
        if (d.t === 'snap' && (d.players || []).some((p) => p.id === a.data.id)) {
          clearTimeout(timer);
          b.ws.removeEventListener('message', onMsg);
          resolve(true);
        }
      };
      b.ws.addEventListener('message', onMsg);
    });
    a.ws.close();
    b.ws.close();
    return { aWelcome: a.data.t, bWelcome: b.data.t, saw };
  });
  expect(res.aWelcome).toBe('welcome');
  expect(res.bWelcome).toBe('welcome');
  expect(res.saw, 'socket B saw socket A in its room snapshot').toBe(true);
});

test('a room refuses joins past its own max', async ({ page }) => {
  // private server: an empty room, so the count is deterministic
  await page.goto(dedicated.base + '/');
  const res = await page.evaluate(async () => {
    const base = location.origin.replace(/^http/, 'ws') + '/ws';
    const open = (name) => new Promise((resolve) => {
      const ws = new WebSocket(base);
      ws.onopen = () => ws.send(JSON.stringify({
        t: 'join', name, car: 'car_comet', course: 'dust-valley',
      }));
      ws.onmessage = (ev) => resolve({ ws, data: JSON.parse(ev.data) });
      ws.onerror = () => resolve({ ws, data: { t: 'error' } });
    });
    const sockets = [];
    let welcomes = 0;
    for (let i = 0; i < 12; i++) {
      const { ws, data } = await open('RoomFill' + i);
      sockets.push(ws);
      if (data.t === 'welcome') { welcomes++; continue; }
      sockets.forEach((s) => { try { s.close(); } catch { /* gone */ } });
      return { welcomes, refused: data };
    }
    sockets.forEach((s) => { try { s.close(); } catch { /* gone */ } });
    return { welcomes, refused: null };
  });
  expect(res.refused, 'the room must refuse at least one of the 12 joins').not.toBeNull();
  expect(res.welcomes).toBe(res.refused.max);
  expect(res.refused.t).toBe('full');
});

test('the join form shows the course map list', async ({ page }) => {
  await page.goto('/');
  await page.waitForSelector('#courseList .course-item', { timeout: 10000 });
  const items = await page.$$eval('#courseList .course-item', (els) => els.map((el) => ({
    course: el.dataset.course,
    name: el.querySelector('.cname').textContent,
    selected: el.classList.contains('selected'),
    swatch: el.querySelector('.swatch').style.background
      || el.querySelector('.swatch').style.backgroundImage,
  })));
  expect(items.length).toBe(1);
  expect(items[0].course).toBe('dust-valley');
  expect(items[0].name).toBe('Dust Valley');
  expect(items[0].selected).toBe(true);
  expect(items[0].swatch, 'the preview swatch got a colour').toMatch(/rgb|#/);
  // the seat-cap line follows the selected course's own limit
  expect(await page.textContent('#join .max')).toContain('UP TO 10');
});
