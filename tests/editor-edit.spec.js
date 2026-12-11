// tests/editor-edit.spec.js — the map editor's edit-flow upgrade suite.
//
// Surfaces covered:
//   1. undo/redo over whole-document snapshots (nudge runs coalesce),
//   2. delete + undo, duplicate (+20,+20) with the duplicate-gate-index
//      hard error and the "Renumber gates" fix,
//   3. copy/paste — gates land at the cursor, node names stay unique,
//   4. resize handles on bands/buildings (anchored-corner math),
//   5. edge endpoint re-routing by dragging onto another node,
//   6. the building / prop / parked-car placement tools and their palette
//      dropdowns (keys come from the renderer's registries),
//   7. unknown-texture-key validation warnings,
//   8. the localStorage draft: autosaved on edit, restored after a reload,
//      never overriding an explicit ?course= load, cleared by import,
//   9. .ldtk import through the file picker.
//
// Runs against a private server instance (port 8239) with a private courses
// dir, same isolation story as editor.spec.js.
const { test, expect } = require('@playwright/test');
const { startDedicatedServer, stopDedicatedServer } = require('./dedicated-server');
const fs = require('fs');
const os = require('os');
const path = require('path');

const DEDICATED_PORT = 8244;
const PRIVATE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'dv-editor-edit-courses-'));
const IMPORT_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'dv-editor-edit-import-'));

let dedicated = null;

test.beforeAll(async () => {
  dedicated = await startDedicatedServer(DEDICATED_PORT, { COURSES_DIR: PRIVATE_DIR });
});

test.afterAll(async () => {
  stopDedicatedServer(dedicated);
  dedicated = null;
  fs.rmSync(PRIVATE_DIR, { recursive: true, force: true });
  fs.rmSync(IMPORT_DIR, { recursive: true, force: true });
});

// Open the editor and hand back coordinate + state helpers. World points are
// the template's: gate 0 (1200,250), gate 1 (2150,800), the top ring band
// (200,200 2000x100), nodes n1..n4 on the 250/2150 x 250/1350 corners, and
// the AI spawn Rex at (600,250).
async function openEditor(page) {
  await page.goto(`${dedicated.base}/editor.html`);
  await page.waitForFunction(() => !!window.__editor);
  const box = await page.locator('#cv').boundingBox();
  const w2p = async (wx, wy) => {
    const p = await page.evaluate(([x, y]) => window.__editor.toScreen(x, y), [wx, wy]);
    return { x: box.x + p.x, y: box.y + p.y };
  };
  const st = (fn, arg) => page.evaluate(fn, arg);
  return { w2p, st };
}

test('arrow nudge moves the selection and undo/redo walks the history', async ({ page }) => {
  const { w2p, st } = await openEditor(page);
  const g0 = await w2p(1200, 250);
  await page.mouse.click(g0.x, g0.y);
  expect(await st(() => window.__editor.state.sel.kind)).toBe('gate');

  await page.keyboard.press('ArrowRight');
  expect(await st(() => window.__editor.state.doc.gates[0].x)).toBe(1201);
  await page.keyboard.press('Shift+ArrowRight');
  expect(await st(() => window.__editor.state.doc.gates[0].x)).toBe(1211);
  // same-direction presses coalesce into one undo step
  await page.keyboard.press('Control+z');
  expect(await st(() => window.__editor.state.doc.gates[0].x)).toBe(1200);
  await page.keyboard.press('Control+y');
  expect(await st(() => window.__editor.state.doc.gates[0].x)).toBe(1211);
  await page.keyboard.press('Control+z');
  expect(await st(() => window.__editor.state.doc.gates[0].x)).toBe(1200);
  // the walk is reported in the status bar
  await expect(page.locator('#msg')).toHaveText(/undid/i);
});

test('delete removes the selection and undo restores it', async ({ page }) => {
  const { w2p, st } = await openEditor(page);
  const g0 = await w2p(1200, 250);
  await page.mouse.click(g0.x, g0.y);
  await page.keyboard.press('Delete');
  expect(await st(() => window.__editor.state.doc.gates.length)).toBe(1);
  await page.keyboard.press('Control+z');
  expect(await st(() => window.__editor.state.doc.gates.length)).toBe(2);
  expect(await st(() => window.__editor.state.doc.gates[0].x)).toBe(1200);
});

test('duplicate offsets +20,+20, flags the duplicate index, renumber fixes it', async ({ page }) => {
  const { w2p, st } = await openEditor(page);
  const g0 = await w2p(1200, 250);
  await page.mouse.click(g0.x, g0.y);
  await page.keyboard.press('Control+d');
  const dup = await st(() => {
    const ed = window.__editor;
    return {
      gates: ed.state.doc.gates.length,
      sel: { kind: ed.state.sel.kind, x: ed.state.sel.ref.x, y: ed.state.sel.ref.y },
      errors: ed.state.issues.filter((i) => i.level === 'error').map((i) => i.m),
      domErrors: document.querySelectorAll('#issues .issue.error').length,
    };
  });
  expect(dup.gates).toBe(3);
  expect(dup.sel).toEqual({ kind: 'gate', x: 1220, y: 270 });
  // the server refuses duplicate indices on publish, so the editor raises a
  // hard error the moment one appears
  expect(dup.errors.join(' ')).toMatch(/used twice/i);
  expect(dup.domErrors).toBeGreaterThan(0);

  await page.click('#renumberBtn');
  const fixed = await st(() => {
    const ed = window.__editor;
    return {
      indices: ed.state.doc.gates.map((g) => g.index).sort((a, b) => a - b),
      errors: ed.state.issues.filter((i) => i.level === 'error').length,
      domErrors: document.querySelectorAll('#issues .issue.error').length,
    };
  });
  expect(fixed.indices).toEqual([0, 1, 2]);
  expect(fixed.errors).toBe(0);
  expect(fixed.domErrors).toBe(0);

  // the duplicate is still selected after renumbering — deleting it cleans up
  await page.keyboard.press('Delete');
  expect(await st(() => window.__editor.state.doc.gates.length)).toBe(2);
});

test('copy/paste lands gates at the cursor and keeps node names unique', async ({ page }) => {
  const { w2p, st } = await openEditor(page);

  // gate copy/paste: the paste follows the cursor, snapped
  const g1 = await w2p(2150, 800);
  await page.mouse.click(g1.x, g1.y);
  await page.keyboard.press('Control+c');
  const cursor = await w2p(600, 600);
  await page.mouse.move(cursor.x, cursor.y);
  await page.keyboard.press('Control+v');
  const paste = await st(() => {
    const ed = window.__editor;
    return { gates: ed.state.doc.gates.length, sel: { ...ed.state.sel.ref } };
  });
  expect(paste.gates).toBe(3);
  expect(paste.sel.x).toBe(600);
  expect(paste.sel.y).toBe(600);

  // node copy/paste: names must not collide (edges reference names)
  const n1 = await w2p(250, 250);
  await page.mouse.click(n1.x, n1.y);
  expect(await st(() => window.__editor.state.sel.kind)).toBe('node');
  await page.keyboard.press('Control+c');
  const spot = await w2p(700, 500);
  await page.mouse.move(spot.x, spot.y);
  await page.keyboard.press('Control+v');
  const nodePaste = await st(() => {
    const ed = window.__editor;
    return {
      nodes: ed.state.doc.graph.nodes.map((n) => n.name),
      sel: { ...ed.state.sel.ref },
      edges: ed.state.doc.graph.edges.length,
    };
  });
  expect(nodePaste.sel).toMatchObject({ name: 'n1-1', x: 700, y: 500 });
  expect(new Set(nodePaste.nodes).size).toBe(nodePaste.nodes.length);
  expect(nodePaste.edges).toBe(4); // the clone has no edges of its own
});

test('the SE handle resizes a band from its anchored corner; undo reverts', async ({ page }) => {
  const { w2p, st } = await openEditor(page);
  const inside = await w2p(1600, 295); // top band, clear of gate 0 and the n1->n2 edge
  await page.mouse.click(inside.x, inside.y);
  expect(await st(() => window.__editor.state.sel.kind)).toBe('band');

  const se = await w2p(2200, 300); // the band's south-east corner
  await page.mouse.move(se.x, se.y);
  await page.mouse.down();
  await page.mouse.move(se.x + 60, se.y + 40, { steps: 6 });
  await page.mouse.up();
  const resized = await st(() => {
    const b = window.__editor.state.doc.bands.find((x) => x.band === 'top');
    return { x: b.x, y: b.y, w: b.w, h: b.h };
  });
  // bands are top-left anchored: the corner moves, the origin does not
  expect(resized.x).toBe(200);
  expect(resized.y).toBe(200);
  expect(resized.w).toBeGreaterThan(2000);
  expect(resized.h).toBeGreaterThan(100);

  await page.keyboard.press('Control+z');
  const reverted = await st(() => {
    const b = window.__editor.state.doc.bands.find((x) => x.band === 'top');
    return { w: b.w, h: b.h };
  });
  expect(reverted).toEqual({ w: 2000, h: 100 });
});

test('dragging an edge endpoint handle onto a node re-routes the edge', async ({ page }) => {
  const { w2p, st } = await openEditor(page);
  // (900,250) sits on the n1->n2 edge, clear of Rex (600,250), gate 0 and nodes
  const onEdge = await w2p(900, 250);
  await page.mouse.click(onEdge.x, onEdge.y);
  expect(await st(() => window.__editor.state.sel.kind)).toBe('edge');

  const n1 = await w2p(250, 250);
  const n4 = await w2p(250, 1350);
  await page.mouse.move(n1.x, n1.y);
  await page.mouse.down();
  await page.mouse.move(n4.x, n4.y, { steps: 8 });
  await page.mouse.up();
  const rerouted = await st(() => ({ ...window.__editor.state.doc.graph.edges[0] }));
  expect(rerouted).toMatchObject({ from: 'n4', to: 'n2' });

  await page.keyboard.press('Control+z');
  const reverted = await st(() => ({ ...window.__editor.state.doc.graph.edges[0] }));
  expect(reverted.from).toBe('n1');
});

test('building, prop and parked-car tools place with their palette options', async ({ page }) => {
  const { w2p, st } = await openEditor(page);

  // building: kind + label + service flags come from the palette options row
  await page.click('#palette .tool[data-tool="building"]');
  await page.selectOption('#buildingKind', 'diner');
  await page.fill('#buildingLabel', "Denny's");
  await page.check('#buildingRefuel');
  const bPt = await w2p(700, 700);
  await page.mouse.click(bPt.x, bPt.y);
  const building = await st(() => {
    const ed = window.__editor;
    return { n: ed.state.doc.buildings.length, b: ed.state.doc.buildings[0], sel: ed.state.sel.kind };
  });
  expect(building.n).toBe(1);
  expect(building.sel).toBe('building');
  expect(building.b).toMatchObject({
    key: 'diner', label: "Denny's", refuel: true, x: 700, y: 700, w: 80, h: 48,
  });

  // the property panel retextures through the registry-backed dropdown
  const buildingOptions = await page.locator('#props .row select option').allTextContents();
  expect(buildingOptions).toContain('diner');
  expect(buildingOptions).toContain('motel');
  await page.selectOption('#props .row select', 'motel');
  expect(await st(() => window.__editor.state.doc.buildings[0].key)).toBe('motel');

  // prop
  await page.click('#palette .tool[data-tool="prop"]');
  const pPt = await w2p(800, 700);
  await page.mouse.click(pPt.x, pPt.y);
  const prop = await st(() => ({ n: window.__editor.state.doc.props.length, p: window.__editor.state.doc.props[0] }));
  expect(prop.n).toBe(1);
  expect(prop.p).toMatchObject({ key: 'cactus', x: 800, y: 700 });
  await page.selectOption('#props .row select', 'rock');
  expect(await st(() => window.__editor.state.doc.props[0].key)).toBe('rock');

  // parked car with a rotation from the palette
  await page.click('#palette .tool[data-tool="car"]');
  await page.fill('#carRotation', '1.57');
  const cPt = await w2p(900, 700);
  await page.mouse.click(cPt.x, cPt.y);
  const car = await st(() => ({ n: window.__editor.state.doc.cars.length, c: window.__editor.state.doc.cars[0] }));
  expect(car.n).toBe(1);
  expect(car.c).toMatchObject({ key: 'car_comet', rotation: 1.57, x: 900, y: 700 });

  // the spawn dropdown offers exactly the four trafficbrain sprites
  await page.click('#palette .tool[data-tool="select"]');
  const rex = await w2p(600, 250);
  await page.mouse.click(rex.x, rex.y);
  expect(await st(() => window.__editor.state.sel.kind)).toBe('spawn');
  const spawnOptions = await page.locator('#props .row select option').allTextContents();
  expect(spawnOptions).toEqual(['ai_comet', 'ai_boulder', 'ai_mosey', 'ai_ridge']);
});

test('unknown texture keys raise validation warnings, not errors', async ({ page }) => {
  const { w2p, st } = await openEditor(page);
  await page.click('#palette .tool[data-tool="building"]');
  const bPt = await w2p(700, 700);
  await page.mouse.click(bPt.x, bPt.y);
  await page.click('#palette .tool[data-tool="prop"]');
  const pPt = await w2p(800, 700);
  await page.mouse.click(pPt.x, pPt.y);
  await page.click('#palette .tool[data-tool="car"]');
  const cPt = await w2p(900, 700);
  await page.mouse.click(cPt.x, cPt.y);

  const report = await st(() => {
    const ed = window.__editor;
    // keys the renderer would silently miss: warn now, don't ship invisible
    ed.state.doc.buildings[0].key = 'mystery_station';
    ed.state.doc.props[0].key = 'bush';
    ed.state.doc.cars[0].key = 'batmobile';
    ed.state.doc.spawns[0].key = 'ai_ghost';
    ed.validate();
    return {
      warns: ed.state.issues.filter((i) => i.level === 'warn').map((i) => i.m).join(' | '),
      errors: ed.state.issues.filter((i) => i.level === 'error').map((i) => i.m),
      domWarns: document.querySelectorAll('#issues .issue.warn').length,
    };
  });
  expect(report.warns).toMatch(/mystery_station/);
  expect(report.warns).toMatch(/bush/);
  expect(report.warns).toMatch(/batmobile/);
  expect(report.warns).toMatch(/ai_ghost/);
  expect(report.errors).toEqual([]); // a cosmetic key never blocks publishing
  expect(report.domWarns).toBeGreaterThanOrEqual(4);
});

test('unsaved work autosaves to a draft and survives a reload', async ({ page }) => {
  const { w2p, st } = await openEditor(page);
  await page.click('#palette .tool[data-tool="building"]');
  const bPt = await w2p(700, 700);
  await page.mouse.click(bPt.x, bPt.y);
  await page.waitForTimeout(1000); // the autosave debounce is 800 ms

  const draft = await st(() => localStorage.getItem('lr-editor-draft'));
  expect(draft).toBeTruthy();
  expect(JSON.parse(draft).doc.buildings.length).toBe(1);

  const before = await st(() => ({
    gates: window.__editor.state.doc.gates.length,
    buildings: window.__editor.state.doc.buildings.length,
    props: window.__editor.state.doc.props.length,
    cars: window.__editor.state.doc.cars.length,
  }));
  await page.reload();
  await page.waitForFunction(() => !!window.__editor);
  const after = await st(() => ({
    gates: window.__editor.state.doc.gates.length,
    buildings: window.__editor.state.doc.buildings.length,
    props: window.__editor.state.doc.props.length,
    cars: window.__editor.state.doc.cars.length,
    dirty: window.__editor.state.dirty,
    msg: document.getElementById('msg').textContent,
  }));
  expect(after).toMatchObject({ ...before, dirty: true });
  expect(after.msg).toMatch(/draft/i);
});

test('an explicit ?course= load is never overridden by a stale draft', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('lr-editor-draft', JSON.stringify({
      meta: { name: 'Draft Map' },
      doc: {
        world: { width: 800, height: 800, wall: 40 },
        bands: [], gates: [], graph: { nodes: [], edges: [] },
      },
    }));
  });
  await page.goto(`${dedicated.base}/editor.html?course=dust-valley`);
  await page.waitForFunction(() => !!window.__editor);
  // loadCourse runs async off loadManifest; wait until the course has landed
  await page.waitForFunction(() => window.__editor.state.meta.id === 'dust-valley');
  const state = await page.evaluate(() => ({
    id: window.__editor.state.meta.id,
    name: window.__editor.state.meta.name,
    draft: localStorage.getItem('lr-editor-draft'),
  }));
  expect(state.id).toBe('dust-valley');
  expect(state.name).not.toBe('Draft Map');
  // loading a course is a deliberate replace: the draft is consumed
  expect(state.draft).toBe(null);
});

test('importing a .ldtk file loads it, clears the draft, and New resets', async ({ page }) => {
  page.on('dialog', (d) => d.accept());
  const { w2p, st } = await openEditor(page);
  // any unsaved work triggers the discard confirmation on import
  await page.click('#palette .tool[data-tool="prop"]');
  const pPt = await w2p(800, 700);
  await page.mouse.click(pPt.x, pPt.y);
  expect(await st(() => window.__editor.state.dirty)).toBe(true);

  const projectJson = await st(() => JSON.stringify(window.__editor.buildProjectJson()));
  const importPath = path.join(IMPORT_DIR, 'imported-course.ldtk');
  fs.writeFileSync(importPath, projectJson, 'utf-8');
  await page.setInputFiles('#importFile', importPath);
  await page.waitForFunction(() => /imported/.test(document.getElementById('msg').textContent));

  const imported = await st(() => ({
    name: window.__editor.state.meta.name,
    gates: window.__editor.state.doc.gates.length,
    props: window.__editor.state.doc.props.length,
    dirty: window.__editor.state.dirty,
    draft: localStorage.getItem('lr-editor-draft'),
  }));
  expect(imported.name).toBe('imported-course');
  expect(imported.gates).toBe(2);
  expect(imported.props).toBe(1);
  expect(imported.dirty).toBe(false);
  expect(imported.draft).toBe(null);

  // the file input resets, so the same file can be imported again after edits
  await page.click('#newBtn');
  const fresh = await st(() => ({
    gates: window.__editor.state.doc.gates.length,
    name: window.__editor.state.meta.name,
  }));
  expect(fresh).toEqual({ gates: 2, name: 'New Map' });
});

test('test drive stores a local sandbox draft and opens sandbox without touching server course', async ({ page }) => {
  const { st } = await openEditor(page);
  // stub window.open so the test doesn't spawn a full game tab
  await page.evaluate(() => {
    window.__opened = null;
    window.open = (url) => { window.__opened = String(url); return { closed: false }; };
  });
  await page.click('#testDriveBtn');
  await page.waitForFunction(() => /sandbox test drive/i.test(document.getElementById('msg').textContent));
  const out = await st(() => {
    const raw = localStorage.getItem('lr-editor-testdrive-course');
    const draft = raw ? JSON.parse(raw) : null;
    return {
      opened: window.__opened,
      draft: !!draft,
      hasLevels: !!(draft && Array.isArray(draft.levels)),
      msg: document.getElementById('msg').textContent,
    };
  });
  expect(out.opened).toContain('/sandbox.html');
  expect(out.draft).toBe(true);
  expect(out.hasLevels).toBe(true);
});

test('help modal, asset browser, and layer/AI-path toggles work', async ({ page }) => {
  await openEditor(page);
  await page.keyboard.press('?');
  await expect(page.locator('#helpModal.open')).toBeVisible();
  await expect(page.locator('#helpBody')).toContainText('Test Drive');
  await page.keyboard.press('Escape');
  await expect(page.locator('#helpModal.open')).toHaveCount(0);

  await page.click('#assetBrowserBtn');
  await expect(page.locator('#assetBrowser.open')).toBeVisible();
  const counts = await page.evaluate(() => {
    const cards = Array.from(document.querySelectorAll('#assetBrowser .assetCard'));
    return {
      total: cards.length,
      prop: cards.filter((c) => c.dataset.kind === 'prop').length,
      building: cards.filter((c) => c.dataset.kind === 'building').length,
      car: cards.filter((c) => c.dataset.kind === 'car').length,
    };
  });
  expect(counts.total).toBeGreaterThan(10);
  expect(counts.prop).toBeGreaterThan(0);
  expect(counts.building).toBeGreaterThan(0);
  expect(counts.car).toBeGreaterThan(0);
  // programmatic selection path (same as card click handler)
  const picked = await page.evaluate(() => {
    window.__editor.setTool('prop');
    document.getElementById('propKind').value = 'cactus';
    document.getElementById('assetBrowserClose').click();
    return true;
  });
  expect(picked).toBe(true);
  await expect(page.locator('#assetBrowser.open')).toHaveCount(0);

  const toggles = await page.evaluate(() => {
    const ai = document.getElementById('aiPathChk');
    const graph = document.getElementById('layerGraph');
    if (ai) { ai.checked = false; ai.dispatchEvent(new Event('change')); }
    const aiOff = window.__editor.state.showAiPath;
    if (graph) { graph.checked = false; graph.dispatchEvent(new Event('change')); }
    const graphOff = window.__editor.state.layers.graph;
    return { aiOff, graphOff, hasAi: !!ai, hasGraph: !!graph };
  });
  expect(toggles.hasAi).toBe(true);
  expect(toggles.hasGraph).toBe(true);
  expect(toggles.aiOff).toBe(false);
  expect(toggles.graphOff).toBe(false);
});

test('validation issue click locates an entity and multi-select align works', async ({ page }) => {
  const { w2p, st } = await openEditor(page);
  // create an error: duplicate gate index via direct state, then validate
  await page.evaluate(() => {
    const g = { index: 0, kind: 'checkpoint', x: 900, y: 900 };
    window.__editor.state.doc.gates.push(g);
    window.__editor.validate();
  });
  await expect(page.locator('#issues .issue.error').first()).toContainText('used twice');
  const located = await page.evaluate(() => {
    const issue = window.__editor.state.issues.find((i) => /used twice/i.test(i.m));
    if (!issue) return null;
    // exercise locate path directly (same as click handler)
    window.__editor.validate();
    const fresh = window.__editor.state.issues.find((i) => /used twice/i.test(i.m));
    if (!fresh || !fresh.target) return { hasTarget: !!fresh?.target };
    // simulate click handler
    const evtTarget = fresh.target;
    // call internal locate by clicking matching DOM node
    const el = Array.from(document.querySelectorAll('#issues .issue.error')).find((n) => /used twice/i.test(n.textContent));
    if (el) el.click();
    return { kind: window.__editor.state.sel?.kind, index: window.__editor.state.sel?.ref?.index, hasTarget: !!evtTarget };
  });
  expect(located).not.toBeNull();
  expect(located.hasTarget).toBe(true);
  expect(located.kind).toBe('gate');
  expect(located.index).toBe(0);

  // multi-select + align: use two existing gate refs deterministically
  const aligned = await page.evaluate(() => {
    const gates = window.__editor.state.doc.gates.slice(0, 2);
    // ensure distinct positions
    gates[0].x = 500; gates[0].y = 500;
    gates[1].x = 620; gates[1].y = 560;
    window.__editor.state.sel = { kind: 'gate', ref: gates[1] };
    window.__editor.state.sels = [{ kind: 'gate', ref: gates[0] }, { kind: 'gate', ref: gates[1] }];
    document.getElementById('alignLeftBtn').click();
    return {
      count: window.__editor.state.sels.length,
      xs: window.__editor.state.sels.map((s) => s.ref.x),
      ys: window.__editor.state.sels.map((s) => s.ref.y),
    };
  });
  expect(aligned.count).toBe(2);
  expect(aligned.xs[0]).toBe(aligned.xs[1]);
  expect(aligned.ys[0]).not.toBe(aligned.ys[1]);
});

test('batch property edit applies to multi-selected same-kind entities and graph stats show when unselected', async ({ page }) => {
  const { st } = await openEditor(page);
  const result = await page.evaluate(() => {
    // place/select two props directly for deterministic batch edit
    const p1 = { key: 'cactus', x: 700, y: 700 };
    const p2 = { key: 'cactus', x: 760, y: 700 };
    window.__editor.state.doc.props.push(p1, p2);
    window.__editor.state.sel = { kind: 'prop', ref: p2 };
    window.__editor.state.sels = [{ kind: 'prop', ref: p1 }, { kind: 'prop', ref: p2 }];
    window.__editor.renderProps();

    // batch edit through the exposed UI control
    const selectEl = Array.from(document.querySelectorAll('#props select')).find((el) => el.options.length > 1);
    if (!selectEl) return { ok: false, reason: 'no select', selects: Array.from(document.querySelectorAll('#props select')).length };
    const next = Array.from(selectEl.options).map((o) => o.value).find((v) => v && v !== selectEl.value) || selectEl.options[1].value;
    selectEl.value = next;
    selectEl.dispatchEvent(new Event('change', { bubbles: true }));

    const keys = [p1.key, p2.key];
    // clear selection to show graph stats panel
    window.__editor.setSelection(null);
    window.__editor.renderProps();
    const propsText = document.getElementById('props').textContent || '';
    return { ok: true, keys, next, propsText };
  });

  if (!result.ok) throw new Error(result.reason || 'batch edit failed');
  expect(result.ok).toBe(true);
  expect(result.keys).toEqual([result.next, result.next]);
  expect(result.propsText).toContain('Road graph');
  expect(result.propsText).toContain('nodes:');
  expect(result.propsText).toContain('edges:');
});

test('graph panel selects spur/loop edges and reverses selected edge', async ({ page }) => {
  await openEditor(page);
  const res = await page.evaluate(() => {
    // add a spur edge to make selection distinguishable
    window.__editor.state.doc.graph.nodes.push({ name: 'spur1', kind: 'service', goal: 'refuel', x: 700, y: 700 });
    window.__editor.state.doc.graph.edges.push({ from: 'n1', to: 'spur1', through: false });
    window.__editor.validate();
    document.getElementById('selSpursBtn').click();
    const spurCount = window.__editor.state.sels.filter((s) => s.kind === 'edge' && s.ref.through === false).length;
    const selCount = window.__editor.state.sels.length;
    // reverse selected spur edge(s)
    const before = window.__editor.state.sels.map((s) => `${s.ref.from}->${s.ref.to}`);
    document.getElementById('reverseEdgeBtn').click();
    const after = window.__editor.state.sels.map((s) => `${s.ref.from}->${s.ref.to}`);
    document.getElementById('selLoopBtn').click();
    const loopCount = window.__editor.state.sels.filter((s) => s.kind === 'edge' && s.ref.through === true).length;
    const stats = document.getElementById('graphStats').textContent || '';
    return { spurCount, selCount, before, after, loopCount, stats };
  });
  expect(res.spurCount).toBeGreaterThan(0);
  expect(res.selCount).toBe(res.spurCount);
  expect(res.after[0]).not.toBe(res.before[0]);
  expect(res.loopCount).toBeGreaterThan(0);
  expect(res.stats).toContain('nodes:');
  expect(res.stats).toContain('edges:');
});

test('orphan node selection and edge type selection work', async ({ page }) => {
  await openEditor(page);
  const res = await page.evaluate(() => {
    window.__editor.state.doc.graph.nodes.push({ name: 'loner', kind: 'junction', goal: '', x: 1234, y: 900 });
    window.__editor.validate();
    document.getElementById('selOrphansBtn').click();
    const orphanCount = window.__editor.state.sels.length;
    const orphanName = window.__editor.state.sel?.ref?.name;
    document.getElementById('selectType').value = 'edge';
    document.getElementById('selectTypeBtn').click();
    const edgeCount = window.__editor.state.sels.length;
    const allEdges = window.__editor.state.sels.every((s) => s.kind === 'edge');
    return { orphanCount, orphanName, edgeCount, allEdges, stats: document.getElementById('graphStats').textContent || '' };
  });
  expect(res.orphanCount).toBe(1);
  expect(res.orphanName).toBe('loner');
  expect(res.edgeCount).toBeGreaterThan(0);
  expect(res.allEdges).toBe(true);
  expect(res.stats).toContain('orphan');
});

test('select connected picks edges touching selected node', async ({ page }) => {
  await openEditor(page);
  const res = await page.evaluate(() => {
    const node = window.__editor.state.doc.graph.nodes[0];
    window.__editor.setSelection({ kind: 'node', ref: node });
    document.getElementById('selConnectedBtn').click();
    const sels = window.__editor.state.sels;
    return {
      count: sels.length,
      hasNode: sels.some((s) => s.kind === 'node' && s.ref.name === node.name),
      hasEdge: sels.some((s) => s.kind === 'edge' && (s.ref.from === node.name || s.ref.to === node.name)),
    };
  });
  expect(res.count).toBeGreaterThan(1);
  expect(res.hasNode).toBe(true);
  expect(res.hasEdge).toBe(true);
});

test('select issue targets button selects entities referenced by validation issues', async ({ page }) => {
  await openEditor(page);
  const res = await page.evaluate(() => {
    // create duplicate gate index issue (has target)
    window.__editor.state.doc.gates[1].index = window.__editor.state.doc.gates[0].index;
    window.__editor.validate();
    const issueCount = window.__editor.state.issues.filter((i) => i.target).length;
    document.getElementById('selectIssueTargetsBtn').click();
    return {
      issueCount,
      selCount: window.__editor.state.sels.length,
      kinds: window.__editor.state.sels.map((s) => s.kind),
    };
  });
  expect(res.issueCount).toBeGreaterThan(0);
  expect(res.selCount).toBeGreaterThan(0);
  expect(res.kinds).toContain('gate');
});

test('select-by-type and focus selection work', async ({ page }) => {
  await openEditor(page);
  const res = await page.evaluate(() => {
    document.getElementById('selectType').value = 'prop';
    // no props yet
    document.getElementById('selectTypeBtn').click();
    const none = window.__editor.state.sels.length;
    // add props and select
    window.__editor.state.doc.props.push({ key: 'cactus', x: 500, y: 500 }, { key: 'rock', x: 900, y: 700 });
    document.getElementById('selectTypeBtn').click();
    const count = window.__editor.state.sels.length;
    const before = { x: window.__editor.state.view.x, y: window.__editor.state.view.y, scale: window.__editor.state.view.scale };
    document.getElementById('focusSelBtn').click();
    const after = { x: window.__editor.state.view.x, y: window.__editor.state.view.y, scale: window.__editor.state.view.scale };
    return { none, count, moved: before.x !== after.x || before.y !== after.y || before.scale !== after.scale };
  });
  expect(res.none).toBe(0);
  expect(res.count).toBe(2);
  expect(res.moved).toBe(true);
});

test('frame all recenters view to content', async ({ page }) => {
  await openEditor(page);
  const moved = await page.evaluate(() => {
    window.__editor.state.view.x = -5000;
    window.__editor.state.view.y = -5000;
    const before = { x: window.__editor.state.view.x, y: window.__editor.state.view.y };
    document.getElementById('frameAllBtn').click();
    const after = { x: window.__editor.state.view.x, y: window.__editor.state.view.y };
    return before.x !== after.x || before.y !== after.y;
  });
  expect(moved).toBe(true);
});

test('graph inspector shows node degree and edge length details', async ({ page }) => {
  await openEditor(page);
  const res = await page.evaluate(() => {
    const node = window.__editor.state.doc.graph.nodes[0];
    window.__editor.setSelection({ kind: 'node', ref: node });
    window.__editor.renderProps();
    const nodeText = document.getElementById('graphInspect').textContent || '';
    const edge = window.__editor.state.doc.graph.edges[0];
    window.__editor.setSelection({ kind: 'edge', ref: edge });
    window.__editor.renderProps();
    const edgeText = document.getElementById('graphInspect').textContent || '';
    return { nodeText, edgeText };
  });
  expect(res.nodeText).toContain('degree:');
  expect(res.nodeText).toContain('loop:');
  expect(res.edgeText).toContain('type:');
  expect(res.edgeText).toContain('length:');
});
