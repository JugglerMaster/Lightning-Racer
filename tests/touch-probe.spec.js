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

// js/touch.js healOverflow() is the backstop for viewport mechanics the box
// sync can't model (iOS Safari has parked fixed UI at the wrong screen corner
// when zoomed; stale saved layouts can predate a smaller visible area): a
// control rendered outside the visible region gets slid back with a transform.
// Park BOOST off-screen the way a misplacement would, trigger the heal, and
// check it comes home — and that repeating the heal doesn't drift it further.
test('an off-screen control is healed back into the visible area', async ({ page }) => {
  await page.setViewportSize({ width: 393, height: 852 });
  await joinWithTouchOn(page);
  await page.evaluate(() => {
    const boost = document.querySelector('#touchUI [data-touch="boost"]');
    boost.style.position = 'absolute';
    boost.style.left = '2000px';
    boost.style.top = '2000px';
  });
  await page.evaluate(() => window.dispatchEvent(new Event('resize')));
  await page.waitForFunction(() => {
    const r = document.querySelector('#touchUI [data-touch="boost"]').getBoundingClientRect();
    return r.right <= window.innerWidth && r.bottom <= window.innerHeight &&
           r.left >= 0 && r.top >= 0;
  }, null, { timeout: 5000 });
  const boostRect = () => page.evaluate(() => {
    const r = document.querySelector('#touchUI [data-touch="boost"]').getBoundingClientRect();
    return [r.left, r.top, r.right, r.bottom];
  });
  const healed = await boostRect();
  await page.evaluate(() => window.dispatchEvent(new Event('resize')));
  await page.waitForTimeout(150);
  const again = await boostRect();
  expect(again.map((v, i) => Math.abs(v - healed[i]))).toEqual([0, 0, 0, 0]);
});

// The box-sync mechanism itself: #touchUI must follow window.visualViewport
// across a resize (read the inline box styles, not the rect — the overlay is
// display:none until the game joins).
test('the overlay box tracks the visual viewport', async ({ page }) => {
  await page.setViewportSize({ width: 412, height: 915 });
  await page.goto('/?touch=1');
  await page.waitForFunction(
    () => document.getElementById('touchUI').style.width !== '',
    null, { timeout: 10000 },
  );
  const read = () => page.evaluate(() => {
    const ui = document.getElementById('touchUI');
    const vv = window.visualViewport;
    return {
      boxW: parseFloat(ui.style.width), boxH: parseFloat(ui.style.height),
      vvW: vv ? vv.width : window.innerWidth,
      vvH: vv ? vv.height : window.innerHeight,
    };
  });
  const before = await read();
  expect(before.boxW).toBeCloseTo(before.vvW, 0);
  expect(before.boxH).toBeCloseTo(before.vvH, 0);
  await page.setViewportSize({ width: 915, height: 412 });
  await page.waitForTimeout(150);
  const after = await read();
  expect(after.boxW).toBeCloseTo(after.vvW, 0);
  expect(after.boxH).toBeCloseTo(after.vvH, 0);
});