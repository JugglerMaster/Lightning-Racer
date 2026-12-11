// tests/course-boot-probe.spec.js — boot regression for editor-published
// courses. The template the editor starts from carries no fountain bands and
// no gas / mechanic / burger services; the world renderer and the AI brains
// used to deref those unconditionally and took the whole scene down at
// create (the visible symptom was a "static" dust-valley minimap: the custom
// course never finished booting). Publish the template raw and with services,
// boot each offline, and assert the page is error-free and the course
// geometry plus the minimap's per-service labels land.
//
// Publishes go to a PRIVATE courses dir (COURSES_DIR env on the probe server,
// seeded with the built-in course by server.py) so they can't race the shared
// on-disk manifest other specs read; the dir is removed afterwards.
const { test, expect } = require('@playwright/test');
const { startDedicatedServer, stopDedicatedServer } = require('./dedicated-server');
const fs = require('fs');
const os = require('os');
const path = require('path');

const DEDICATED_PORT = 8239;
const PRIVATE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'dv-boot-courses-'));

let dedicated = null;

test.beforeAll(async () => {
  dedicated = await startDedicatedServer(DEDICATED_PORT, { COURSES_DIR: PRIVATE_DIR });
});

test.afterAll(async () => {
  stopDedicatedServer(dedicated);
  dedicated = null;
  fs.rmSync(PRIVATE_DIR, { recursive: true, force: true });
});

test('editor-published courses boot error-free, with and without services', async ({ page }) => {
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e.message || e)));

  await page.goto(`${dedicated.base}/editor.html`);
  await page.waitForFunction(() => !!window.__editor);

  // publish both variants up front — the editor page has to stay open
  const variants = [
    { id: 'boot-raw', services: false, labels: 0 },
    { id: 'boot-svc', services: true, labels: 3 },
  ];
  for (const variant of variants) {
    const res = await page.evaluate(async (v) => {
      const ed = window.__editor;
      ed.newMap();
      if (v.services) {
        const doc = ed.state.doc;
        doc.services.gas = { x: 700, y: 250, r: 90, label: 'GAS' };
        doc.services.mechanic = { x: 1700, y: 1350, r: 90, label: 'GARAGE' };
        doc.services.burger = { x: 250, y: 800, r: 90, label: 'BURGER' };
      }
      const r = await fetch('/api/publish', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: v.id, name: v.id, author: 'probe', max: 4,
          preview: '#d4a56a', ldtk: ed.buildProjectJson(),
        }),
      });
      return { status: r.status, body: await r.text() };
    }, variant);
    expect(res.status, `${variant.id} publishes: ${res.body}`).toBe(200);
  }

  for (const variant of variants) {
    await page.evaluate((id) => localStorage.setItem('dv_course', id), variant.id);
    await page.goto(`${dedicated.base}/`);
    await page.click('#offlineBtn');
    await page.waitForTimeout(2500);

    expect(errors, variant.id + ' boots without exceptions').toEqual([]);
    const state = await page.evaluate(() => {
      const sc = window.dustValley.scene.scenes[0];
      return {
        running: !!window.dustValley.isRunning && !!(sc.huds && sc.huds[0]),
        bands: roadBands().length,
        labels: sc.huds && sc.huds[0] ? sc.huds[0].mapLabels.length : -1,
      };
    });
    expect(state.running, variant.id + ' scene is live').toBe(true);
    expect(state.bands, variant.id + ' course geometry landed').toBe(4);
    expect(state.labels, variant.id + ' minimap labels match its services')
      .toBe(variant.labels);
  }
});
