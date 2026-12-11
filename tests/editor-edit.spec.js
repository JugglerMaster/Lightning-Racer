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
