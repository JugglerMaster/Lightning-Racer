// tests/editor.spec.js — §15 Phase 2: the map editor + the publish endpoint.
//
// Surfaces covered:
//   1. the editor page boots (tools, template, validation panel) and the
//      join form links to it.
//   2. the publish round-trip: build the project JSON in-page, POST it to
//      /api/publish, and verify the manifest + file landed AND the new map
//      is immediately joinable (welcome echoes the course back) — the
//      registry is updated in memory, not just on disk.
//   3. publish refuses what the client would refuse: duplicate id, a map
//      missing a ring band, an invalid roadgraph, a malformed id, a
//      one-gate map, duplicate gate indices, a max above the spawn ring,
//      a malformed course file, and an oversized body.
//   4. a registered course loads in the editor, validates, and round-trips
//      through the serializer without losing validity.
//
// Publish writes into the courses dir, so everything runs against a private
// server instance (port 8242, nobody else's — flight owns 8236 and ramp-jump
// owns 8238, and startDedicatedServer REUSES an orphan on a shared port, so
// two specs claiming one would cross-wire publishes) with a PRIVATE courses
// dir (COURSES_DIR env, seeded with the built-in course by server.py) —
// publishes can't race the shared on-disk manifest other specs read, and
// the dir is removed afterwards.
const { test, expect } = require('@playwright/test');
const { startDedicatedServer, stopDedicatedServer } = require('./dedicated-server');
const fs = require('fs');
const os = require('os');
const path = require('path');

const DEDICATED_PORT = 8242;
const PRIVATE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'dv-editor-courses-'));
const PROBE_ID = 'editor-probe-map';

let dedicated = null;

test.beforeAll(async () => {
  dedicated = await startDedicatedServer(DEDICATED_PORT, { COURSES_DIR: PRIVATE_DIR });
});

test.afterAll(async () => {
  stopDedicatedServer(dedicated);
  dedicated = null;
  fs.rmSync(PRIVATE_DIR, { recursive: true, force: true });
});

async function publishFrom(page, payload) {
  return page.evaluate(async (body) => {
    const res = await fetch('/api/publish', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    return { status: res.status, json: await res.json().catch(() => null) };
  }, payload);
}

// Build a publish payload in-page from the editor's live document, with the
// meta fields + ldtk filled in.
async function buildPayload(page, { id, name = 'Probe Map', author = 'probe', max, preview = '#d4a56a' }) {
  return page.evaluate(({ id, name, author, max, preview }) => {
    const ed = window.__editor;
    ed.newMap();
    return {
      id, name, author, max, preview,
      ldtk: ed.buildProjectJson(),
    };
  }, { id, name, author, max, preview });
}

// Open one raw socket, send a join carrying the given course, resolve with
// the first server reply.
function joinProbe(page, course) {
  return page.evaluate((courseId) => new Promise((resolve) => {
    const ws = new WebSocket('ws://' + location.host + '/ws');
    let settled = false;
    const settle = (result) => {
      if (settled) return;
      settled = true;
      try { ws.close(); } catch { /* already gone */ }
      resolve(result);
    };
    ws.onopen = () => ws.send(JSON.stringify({
      t: 'join', name: 'EditorProbe', car: 'car_comet', course: courseId,
    }));
    ws.onmessage = (ev) => settle({ kind: 'message', data: JSON.parse(ev.data) });
    ws.onclose = (ev) => settle({ kind: 'close', code: ev.code });
    ws.onerror = () => settle({ kind: 'error' });
    setTimeout(() => settle({ kind: 'timeout' }), 8000);
  }), course);
}

test('the editor page boots with a publishable template', async ({ page }) => {
  await page.goto(`${dedicated.base}/editor.html`);
  await page.waitForFunction(() => !!window.__editor);
  // the template ring + loop is valid: no errors, publish enabled
  const issues = await page.evaluate(() => window.__editor.state.issues);
  expect(issues.filter((i) => i.level === 'error')).toEqual([]);
  await expect(page.locator('#publishBtn')).toBeEnabled();
  // every tool button is present
  for (const tool of ['select', 'band', 'gate', 'node', 'edge', 'spawn',
    'service', 'fountain', 'delete']) {
    await expect(page.locator(`#palette .tool[data-tool="${tool}"]`)).toHaveCount(1);
  }
});

test('the join form links to the editor', async ({ page }) => {
  await page.goto(`${dedicated.base}/`);
  await expect(page.locator('a.course-new[href="/editor.html"]')).toHaveCount(1);
});

test('publish round-trips: manifest, file and an immediate join', async ({ page }) => {
  await page.goto(`${dedicated.base}/editor.html`);
  await page.waitForFunction(() => !!window.__editor);
  const payload = await buildPayload(page, { id: PROBE_ID, name: 'Editor Probe' });
  const res = await publishFrom(page, payload);
  expect(res.status).toBe(200);
  expect(res.json.ok).toBe(true);
  expect(res.json.id).toBe(PROBE_ID);

  // the file + manifest entry landed in the private courses dir
  expect(fs.existsSync(path.join(PRIVATE_DIR, `${PROBE_ID}.ldtk`))).toBe(true);
  const manifest = JSON.parse(fs.readFileSync(path.join(PRIVATE_DIR, 'courses.json'), 'utf-8'));
  const entry = manifest.courses.find((c) => c.id === PROBE_ID);
  expect(entry).toMatchObject({ id: PROBE_ID, name: 'Editor Probe',
    file: `${PROBE_ID}.ldtk` });

  // and the map is joinable RIGHT NOW — the registry is updated in memory,
  // not just on disk (the server parses the course at publish time)
  const join = await joinProbe(page, PROBE_ID);
  expect(join.kind).toBe('message');
  expect(join.data.t).toBe('welcome');
  expect(join.data.course).toBe(PROBE_ID);
});

test('publish refuses duplicate ids', async ({ page }) => {
  await page.goto(`${dedicated.base}/editor.html`);
  await page.waitForFunction(() => !!window.__editor);
  const payload = await buildPayload(page, { id: PROBE_ID });
  const res = await publishFrom(page, payload);
  expect(res.status).toBe(400);
  expect(res.json.ok).toBe(false);
  expect(res.json.error).toMatch(/already/i);
});

test('publish refuses malformed ids', async ({ page }) => {
  await page.goto(`${dedicated.base}/editor.html`);
  await page.waitForFunction(() => !!window.__editor);
  for (const bad of ['', 'Has Spaces', 'UPPER', 'a'.repeat(33), 'bad_underscore']) {
    const payload = await buildPayload(page, { id: bad || 'x' });
    payload.id = bad;
    const res = await publishFrom(page, payload);
    expect(res.status, `id '${bad}'`).toBe(400);
  }
});

test('publish refuses a one-gate map', async ({ page }) => {
  await page.goto(`${dedicated.base}/editor.html`);
  await page.waitForFunction(() => !!window.__editor);
  const payload = await buildPayload(page, { id: 'probe-onegate' });
  const res = await page.evaluate(async (body) => {
    const ed = window.__editor;
    // keep only the finish gate: a race needs gate 0 plus at least one
    // checkpoint, and the race logic presets p.gate = 1 at GO
    ed.state.doc.gates = ed.state.doc.gates.slice(0, 1);
    body.ldtk = ed.buildProjectJson();
    const r = await fetch('/api/publish', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    return { status: r.status, json: await r.json().catch(() => null) };
  }, payload);
  expect(res.status).toBe(400);
  expect(res.json.error).toMatch(/two gates/i);
});

test('publish refuses a max above the spawn ring', async ({ page }) => {
  await page.goto(`${dedicated.base}/editor.html`);
  await page.waitForFunction(() => !!window.__editor);
  // player spawns are a fixed 10-point ring: max 15 would drop the 11th+
  // joiner on a missing spawn point
  const payload = await buildPayload(page, { id: 'probe-toomany', max: 15 });
  const res = await publishFrom(page, payload);
  expect(res.status).toBe(400);
  expect(res.json.error).toMatch(/max/i);
});

test('publish refuses a map missing a ring band', async ({ page }) => {
  await page.goto(`${dedicated.base}/editor.html`);
  await page.waitForFunction(() => !!window.__editor);
  const payload = await buildPayload(page, { id: 'probe-noring' });
  // drop the 'top' ring band from the document, rebuild
  const res = await page.evaluate(async (body) => {
    const ed = window.__editor;
    ed.state.doc.bands = ed.state.doc.bands.filter((b) => b.band !== 'top');
    body.ldtk = ed.buildProjectJson();
    const r = await fetch('/api/publish', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    return { status: r.status, json: await r.json().catch(() => null) };
  }, payload);
  expect(res.status).toBe(400);
  expect(res.json.error).toMatch(/ring band/i);
});

test('publish refuses an invalid roadgraph', async ({ page }) => {
  await page.goto(`${dedicated.base}/editor.html`);
  await page.waitForFunction(() => !!window.__editor);
  const payload = await buildPayload(page, { id: 'probe-badgraph' });
  const res = await page.evaluate(async (body) => {
    const ed = window.__editor;
    // break the loop: remove the edge that closes it
    ed.state.doc.graph.edges = ed.state.doc.graph.edges.slice(0, -1);
    body.ldtk = ed.buildProjectJson();
    const r = await fetch('/api/publish', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    return { status: r.status, json: await r.json().catch(() => null) };
  }, payload);
  expect(res.status).toBe(400);
  expect(res.json.error).toMatch(/roadgraph|loop/i);
});

test('publish refuses duplicate gate indices', async ({ page }) => {
  await page.goto(`${dedicated.base}/editor.html`);
  await page.waitForFunction(() => !!window.__editor);
  const payload = await buildPayload(page, { id: 'probe-dupgate' });
  const res = await page.evaluate(async (body) => {
    // copy the first gate's index onto the second: both sides sort gates by
    // index, so a duplicate leaves the pair's order to file-order luck
    const layer = body.ldtk.levels[0].layerInstances
      .find((l) => l.__identifier === 'gates');
    const idx = (inst) => inst.fieldInstances.find((f) => f.__identifier === 'index');
    idx(layer.entityInstances[1]).__value = idx(layer.entityInstances[0]).__value;
    const r = await fetch('/api/publish', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    return { status: r.status, json: await r.json().catch(() => null) };
  }, payload);
  expect(res.status).toBe(400);
  expect(res.json.error).toMatch(/unique/i);
});

test('publish refuses a malformed course file with a 400, not a 500', async ({ page }) => {
  await page.goto(`${dedicated.base}/editor.html`);
  await page.waitForFunction(() => !!window.__editor);
  const payload = await buildPayload(page, { id: 'probe-mangled' });
  const res = await page.evaluate(async (body) => {
    // mangle the first entity instance's px into a string: the scan used to
    // raise TypeError straight out of the endpoint (a 500); publish must
    // refuse instead of crashing
    for (const layer of body.ldtk.levels[0].layerInstances) {
      const insts = layer.entityInstances || [];
      if (insts.length) { insts[0].px = 'oops'; break; }
    }
    const r = await fetch('/api/publish', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    return { status: r.status, json: await r.json().catch(() => null) };
  }, payload);
  expect(res.status).toBe(400);
  expect(res.json.error).toMatch(/malformed/i);
});

test('publish refuses an oversized body with a 413', async ({ page }) => {
  await page.goto(`${dedicated.base}/editor.html`);
  // client_max_size is wired to the 8 MB publish cap: aiohttp refuses the
  // body mid-read (bounded memory) instead of buffering it whole
  const res = await page.evaluate(async () => {
    const r = await fetch('/api/publish', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: 'probe-huge', ldtk: 'x'.repeat(9 * 1024 * 1024) }),
    });
    return { status: r.status, json: await r.json().catch(() => null) };
  });
  expect(res.status).toBe(413);
});

test('a registered course loads, validates and round-trips', async ({ page }) => {
  await page.goto(`${dedicated.base}/editor.html?course=dust-valley`);
  await page.waitForFunction(() => !!window.__editor);
  await page.waitForFunction(() => window.__editor.state.doc
    && window.__editor.state.doc.bands.length >= 4);
  const doc = await page.evaluate(() => {
    const ed = window.__editor;
    return {
      id: ed.state.meta.id,
      gates: ed.state.doc.gates.length,
      errors: ed.state.issues.filter((i) => i.level === 'error'),
      roundTrip: (() => {
        // serialize then re-parse: the document must survive the trip with
        // the same gates, bands and a still-valid graph
        const project = ed.buildProjectJson();
        // bare identifiers: RoadGraph/world consts are global-lexical (top-level
        // const in a classic script), not window properties — DustLdk is
        // explicitly assigned to window, RoadGraph is not
        const reparsed = window.DustLdk.parse(JSON.parse(JSON.stringify(project)));
        const graphOk = reparsed.graph.nodes.length
          ? RoadGraph.validate(reparsed.graph).ok : true;
        return {
          gates: reparsed.gates.length,
          bands: reparsed.bands.length,
          graphOk,
          sameWorld: reparsed.world.width === ed.state.doc.world.width,
        };
      })(),
    };
  });
  expect(doc.id).toBe('dust-valley');
  expect(doc.errors).toEqual([]);
  expect(doc.roundTrip.graphOk).toBe(true);
  expect(doc.roundTrip.sameWorld).toBe(true);
  expect(doc.roundTrip.gates).toBeGreaterThanOrEqual(1);
  expect(doc.roundTrip.bands).toBeGreaterThanOrEqual(4);
});
