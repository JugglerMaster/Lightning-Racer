// tests/touch-probe.spec.js
// PLAN.md §11 touch UX audit — the measurement matrix that is its regression
// test. Forces the touch overlay on (?touch=1, js/touch.js), joins the world,
// then measures every visible [data-touch] control's bounding box across the
// device matrix and asserts each one lies fully inside the viewport, both
// orientations. Screenshots of every cell land in a temp dir for eyeballing
// contrast / overlap (sand + asphalt tiles, notch, home indicator).
//
// Baseline before the audit fixes: the single non-wrapping #tcTop row (~576 px
// of buttons) pushes HAND / II / MOVE past the right edge on portrait phones.
const { test, expect } = require('@playwright/test');
const fs = require('fs');
const os = require('os');
const path = require('path');

const DEVICES = [
  { name: 'iphone-se-portrait', viewport: { width: 375, height: 667 } },
  { name: 'iphone-15-pro-portrait', viewport: { width: 393, height: 852 } },
  { name: 'iphone-15-promax-landscape', viewport: { width: 932, height: 430 } },
  { name: 'ipad-mini-portrait', viewport: { width: 744, height: 1024 } },
  { name: 'ipad-mini-landscape', viewport: { width: 1024, height: 744 } },
  { name: 'narrow-landscape', viewport: { width: 568, height: 320 } },
];

const SHOT_DIR = path.join(os.tmpdir(), 'opencode', 'touch-matrix');

async function joinWithTouchOn(page) {
  await page.goto('/?touch=1');
  await page.fill('#nameInput', 'touch-audit');
  await page.click('#joinBtn');
  await page.waitForFunction(
    () => window.dustValley && window.dustValley.scene && window.dustValley.scene.scenes.length > 0,
    null, { timeout: 20000 },
  );
  // controls appear the moment the join panel hides (js/touch.js refresh)
  await page.waitForFunction(
    () => document.getElementById('touchUI').classList.contains('on'),
    null, { timeout: 10000 },
  );
}

async function measure(page) {
  return page.evaluate(() => {
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const boxes = [...document.querySelectorAll('#touchUI [data-touch]')]
      .filter((el) => getComputedStyle(el).display !== 'none')
      .map((el) => {
        const r = el.getBoundingClientRect();
        return {
          id: el.id || el.getAttribute('data-touch'),
          x: Math.round(r.x), y: Math.round(r.y),
          right: Math.round(r.right), bottom: Math.round(r.bottom),
        };
      });
    return { vw, vh, boxes };
  });
}

for (const d of DEVICES) {
  test(`touch controls stay on-screen: ${d.name}`, async ({ page }) => {
    await page.setViewportSize(d.viewport);
    await joinWithTouchOn(page);
    const { vw, vh, boxes } = await measure(page);
    expect(boxes.length, 'touch controls measured').toBeGreaterThan(8);

    fs.mkdirSync(SHOT_DIR, { recursive: true });
    await page.screenshot({ path: path.join(SHOT_DIR, `${d.name}.png`) });

    const off = boxes.filter(
      (b) => b.x < 0 || b.y < 0 || b.right > vw || b.bottom > vh,
    );
    expect(
      off,
      `controls off-screen on ${d.name} (${vw}x${vh}): ${JSON.stringify(off)}`,
    ).toEqual([]);

    // edit mode reveals RESET (and outlines every icon): it must land on-screen
    // too, otherwise nobody who can't see MOVE ever finds it
    await page.click('#tcMove');
    await page.waitForFunction(
      () => getComputedStyle(document.getElementById('tcReset')).display !== 'none',
      null, { timeout: 5000 },
    );
    const edit = await measure(page);
    await page.screenshot({ path: path.join(SHOT_DIR, `${d.name}-edit.png`) });
    const offEdit = edit.boxes.filter(
      (b) => b.x < 0 || b.y < 0 || b.right > edit.vw || b.bottom > edit.vh,
    );
    expect(
      offEdit,
      `controls off-screen in edit mode on ${d.name}: ${JSON.stringify(offEdit)}`,
    ).toEqual([]);
    await page.click('#tcMove'); // DONE — back out of edit mode
  });
}