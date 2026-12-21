// tools/bake-car-sprites.mjs
// Bakes top-down sprites for the 2D game from the skap 3D models: the six
// roster cars + their AI/parked variants, Sparkle's gust cloud line (§7,
// assets/cars/gust-cloud.asset.js -- baked on its own 44 x 128 grid), Blaze
// (§9 -- half width, so its own 11 x 36 grid) and Blaze's flight wings
// (assets/cars/blaze-wings.asset.js -- 33 x 16).
//
// For each sprite: `skap render --views top` (orthographic, nose-down), then
// key out the render's blue-grey grid background, keep the subject (largest
// connected component plus any small satellite parts like mirrors), crop to
// its bounds, flip it top-bottom (the render is a vertical mirror of the game
// sprite: nose-down render + roof digits drawn top-toward-nose), and
// box-filter down to SCALE x the sprite's game grid. The result is raw RGBA,
// base64-encoded into js/car-sprites.js (synchronous putImageData at
// boot; no binary assets, no loader ordering).
//
// SCALE (default 4) keeps the 3D models' detail alive: the game's world
// footprints stay their game grids (22 x 36 for the racer family, 11 x 36
// for Blaze), but the texture carries 4x the texels, so rotation and the
// browser's upscale sample real shading instead of blocky pixels. Sprites
// scale themselves back down at creation (see CAR_BASE_SCALE in
// js/textures.js); the tool emits CAR_SPRITE_SCALE next to the pixel table
// so the client can derive it.
//
// Usage:  node tools/bake-car-sprites.mjs [--out <js file>] [--preview <dir>]
//                                  [--scale <n>]
// Requires the `skap` CLI on PATH.

import { execSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';
import os from 'node:os';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'js', 'car-sprites.js');
const SPRITE_W = 22, SPRITE_H = 36;
const RENDER_SIZE = 512;
// Texture texels per world pixel. 4 keeps the 512 px renders' shading alive
// for rotation and for any later resolution bump; the game's world footprints
// are unchanged because sprites scale back down by 1/SCALE (js/textures.js).
const SCALE = process.argv.includes('--scale')
  ? Math.max(1, parseInt(process.argv[process.argv.indexOf('--scale') + 1], 10) || 1)
  : 4;

// key, asset source, optional body/trim/accent param overrides (AI traffic
// colours, parked greys + number suppression) and an optional [w, h] output
// grid (default 22 x 36, the car sprite; the gust cloud is wider and longer)
const SPRITES = [
  { key: 'car_comet', asset: 'comet' },
  { key: 'car_boulder', asset: 'boulder' },
  { key: 'car_mosey', asset: 'mosey' },
  { key: 'car_ridge', asset: 'ridge' },
  { key: 'car_sparkle', asset: 'sparkle' },
  // Blaze is HALF WIDTH (§9): its body is 11 px across instead of the racer
  // family's 22, so it bakes on its own grid — otherwise the shared 22 x 36
  // crop-to-grid stretch would widen the narrow model straight back out.
  { key: 'car_blaze', asset: 'blaze', grid: [11, 36] },
  // AI traffic colourways (review verdict 2026-12-19): each model bakes its
  // two approved schemes from review/cars-v2/tools/review-sheet.py SCHEMES --
  // the canonical key carries scheme A, the _<label> key scheme B. A room
  // picks one at random per car at room start (server.py _AI_SCHEME_KEYS);
  // offline traffic picks at boot (js/world.js aiSchemeKey). The scheme hexes
  // stay out of the bake's backdrop key family (review README palette rules).
  { key: 'ai_comet', asset: 'comet', body: '#55524c', trim: '#d8d8d8', accent: '#b8b4ac' },
  { key: 'ai_comet_soot', asset: 'comet', body: '#2a2a2c', trim: '#8a8a8a', accent: '#6b6259' },
  { key: 'ai_boulder', asset: 'boulder', body: '#8a4a2a', trim: '#3d2a1e', accent: '#b8b0a4' },
  { key: 'ai_boulder_dust', asset: 'boulder', body: '#b8a888', trim: '#6b5a44', accent: '#8a8a8a' },
  { key: 'ai_mosey', asset: 'mosey', body: '#72706a', trim: '#d8d8d8', accent: '#a29e96' },
  { key: 'ai_mosey_moss', asset: 'mosey', body: '#5d6b4a', trim: '#c8c0a8', accent: '#8a7a5a' },
  { key: 'ai_ridge', asset: 'ridge', body: '#2a4a30', trim: '#5d4030', accent: '#8a8a8a' },
  { key: 'ai_ridge_scout', asset: 'ridge', body: '#6b6250', trim: '#4a3a2a', accent: '#b0a894' },
  // Grey Mosey re-render with the #21 suppressed: a generic prop, not a
  // roster car (PLAN.md §8 -- the parked car stays plain).
  { key: 'parked_car', asset: 'mosey', body: '#9a9a9a', set: { number: 'false' } },
  // Sparkle's sustained gust corridor (§7): the cloud line modeled in
  // assets/cars/gust-cloud.asset.js, baked on its own 44 x 128 grid and
  // drawn ahead of the nose only while the ability window is up.
  { key: 'gust_cloud', asset: 'gust-cloud', grid: [44, 128] },
  // Blaze's flight wings (§9): the tapered orange pair modeled in
  // assets/cars/blaze-wings.asset.js, baked on its own 33 x 16 grid and
  // drawn under the sprite only while the FLIGHT window is up.
  { key: 'blaze_wings', asset: 'blaze-wings', grid: [33, 16] },
];

// ---- PNG decode (8-bit RGBA only, which is all skap writes) ----
function decodePNG(buf) {
  let off = 8, w = 0, h = 0;
  const idat = [];
  while (off < buf.length) {
    const len = buf.readUInt32BE(off);
    const type = buf.toString('ascii', off + 4, off + 8);
    const data = buf.subarray(off + 8, off + 8 + len);
    if (type === 'IHDR') { w = data.readUInt32BE(0); h = data.readUInt32BE(4); }
    else if (type === 'IDAT') idat.push(data);
    else if (type === 'IEND') break;
    off += 12 + len;
  }
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const stride = w * 4;
  const px = Buffer.alloc(h * stride);
  let prev = Buffer.alloc(stride), p = 0;
  for (let y = 0; y < h; y++) {
    const filter = raw[p++];
    const line = raw.subarray(p, p + stride); p += stride;
    const cur = px.subarray(y * stride, (y + 1) * stride);
    for (let x = 0; x < stride; x++) {
      const a = x >= 4 ? cur[x - 4] : 0, b = prev[x], c = x >= 4 ? prev[x - 4] : 0;
      let v = line[x];
      if (filter === 1) v += a;
      else if (filter === 2) v += b;
      else if (filter === 3) v += (a + b) >> 1;
      else if (filter === 4) {
        const pa = Math.abs(b - c), pb = Math.abs(a - c), pc = Math.abs(a + b - 2 * c);
        v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      cur[x] = v & 0xff;
    }
    prev = Buffer.from(cur);
  }
  return { w, h, px };
}

// ---- PNG encode (for previews only) ----
const CRC_TABLE = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c;
  }
  return t;
})();
function crc32(buf) {
  let c = ~0;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return ~c;
}
function chunk(type, data) {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([Buffer.from(type, 'ascii'), data])) >>> 0, 0);
  return Buffer.concat([head, data, crc]);
}
function encodePNG(w, h, rgba) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; ihdr[9] = 6; // 8-bit RGBA
  const raw = Buffer.alloc(h * (w * 4 + 1));
  for (let y = 0; y < h; y++) {
    raw[y * (w * 4 + 1)] = 0; // filter: none
    rgba.copy(raw, y * (w * 4 + 1) + 1, y * w * 4, (y + 1) * w * 4);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

// ---- segmentation ----
// skap's render background is a blue-grey grid: every background pixel has
// b - r >= 3, is dark, and is nearly neutral (g - r <= 6). The car palette
// never matches: neutral greys/black fail b - r, and the teal bodies
// (#3d5d6b family, including their shaded faces) have a strong g - r step.
// The label furniture (corner view tag, bottom dimension bar) is
// background-family too, so a single test separates car from furniture;
// connected components drop the furniture islands that remain.
function isBackground(px, i) {
  const r = px[i], g = px[i + 1], b = px[i + 2];
  return b - r >= 3 && g - r <= 6 && r < 90;
}

function carMask(img) {
  const { w, h, px } = img;
  const mask = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) mask[i] = isBackground(px, i * 4) ? 0 : 1;

  // connected components (4-way), with per-component bounds
  const comp = new Int32Array(w * h).fill(-1);
  const sizes = [], bounds = [];
  const stack = [];
  for (let s = 0; s < w * h; s++) {
    if (!mask[s] || comp[s] >= 0) continue;
    const id = sizes.length;
    let size = 0, bx0 = w, bx1 = -1, by0 = h, by1 = -1;
    stack.push(s);
    comp[s] = id;
    while (stack.length) {
      const cur = stack.pop();
      size++;
      const x = cur % w, y = (cur / w) | 0;
      if (x < bx0) bx0 = x; if (x > bx1) bx1 = x;
      if (y < by0) by0 = y; if (y > by1) by1 = y;
      if (x > 0 && mask[cur - 1] && comp[cur - 1] < 0) { comp[cur - 1] = id; stack.push(cur - 1); }
      if (x < w - 1 && mask[cur + 1] && comp[cur + 1] < 0) { comp[cur + 1] = id; stack.push(cur + 1); }
      if (y > 0 && mask[cur - w] && comp[cur - w] < 0) { comp[cur - w] = id; stack.push(cur - w); }
      if (y < h - 1 && mask[cur + w] && comp[cur + w] < 0) { comp[cur + w] = id; stack.push(cur + w); }
    }
    sizes.push(size);
    bounds.push({ x0: bx0, x1: bx1, y0: by0, y1: by1 });
  }
  if (!sizes.length) throw new Error('empty mask');

  // largest component = the car; satellites (mirrors, wing tips) are small
  // components fully inside the car's bounds plus an 8 px margin
  let big = 0;
  for (let i = 1; i < sizes.length; i++) if (sizes[i] > sizes[big]) big = i;
  const bb = bounds[big];
  const keep = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) {
    const id = comp[i];
    if (id < 0) continue;
    if (id === big) { keep[i] = 1; continue; }
    const b = bounds[id];
    if (sizes[id] >= 30 && b.x0 >= bb.x0 - 8 && b.x1 <= bb.x1 + 8 && b.y0 >= bb.y0 - 8 && b.y1 <= bb.y1 + 8) keep[i] = 1;
  }
  return { keep, x0: bb.x0, x1: bb.x1, y0: bb.y0, y1: bb.y1 };
}

// ---- bake one sprite ----
function bake(spec, tmpDir) {
  const png = join(tmpDir, `${spec.key}.png`);
  let cmd = `skap render assets/cars/${spec.asset}.asset.js --views top --size ${RENDER_SIZE} --out "${png}"`;
  if (spec.body) cmd += ` --set body=${spec.body}`;
  if (spec.trim) cmd += ` --set trim=${spec.trim}`;
  if (spec.accent) cmd += ` --set accent=${spec.accent}`;
  for (const [name, value] of Object.entries(spec.set || {})) cmd += ` --set ${name}=${value}`;
  execSync(cmd, { cwd: ROOT, stdio: 'pipe' });

  const img = decodePNG(readFileSync(png));
  const { keep, x0, x1, y0, y1 } = carMask(img);
  const cw = x1 - x0 + 1, ch = y1 - y0 + 1;
  const [bw, bh] = spec.grid || [SPRITE_W, SPRITE_H];
  const gw = bw * SCALE, gh = bh * SCALE;

  // box-filter down, sampling with a vertical flip: the render is nose-down
  // (+Z at image bottom) while the roof digits are drawn top-toward-nose per
  // the sprite convention, so the raw render is a top-bottom mirror of the
  // game sprite -- not a 180 deg rotation (rotating would mirror the digits
  // left-right). Left-right already matches; only rows are reversed.
  const out = Buffer.alloc(gw * gh * 4);
  for (let ty = 0; ty < gh; ty++) {
    const e0 = Math.floor(ty * ch / gh);
    const e1 = Math.max(Math.floor((ty + 1) * ch / gh), e0 + 1);
    const sy0 = y0 + (ch - 1 - e1);
    const sy1 = y0 + (ch - 1 - e0);
    for (let tx = 0; tx < gw; tx++) {
      const f0 = Math.floor(tx * cw / gw);
      const f1 = Math.max(Math.floor((tx + 1) * cw / gw), f0 + 1);
      const sx0 = x0 + f0;
      const sx1 = x0 + f1 - 1;
      let r = 0, g = 0, b = 0, n = 0, total = 0;
      for (let sy = sy0; sy <= sy1; sy++) {
        for (let sx = sx0; sx <= sx1; sx++) {
          total++;
          const i = (sy * img.w + sx);
          if (!keep[i]) continue;
          n++;
          const o = i * 4;
          r += img.px[o]; g += img.px[o + 1]; b += img.px[o + 2];
        }
      }
      const o = (ty * gw + tx) * 4;
      if (n) {
        out[o] = Math.round(r / n);
        out[o + 1] = Math.round(g / n);
        out[o + 2] = Math.round(b / n);
        out[o + 3] = Math.round(255 * n / total);
      }
    }
  }
  return { out, cw, ch, gw, gh };
}

// ---- main ----
const previewDir = process.argv.includes('--preview') ? process.argv[process.argv.indexOf('--preview') + 1] : null;
const outFile = process.argv.includes('--out') ? process.argv[process.argv.indexOf('--out') + 1] : OUT;
const tmpDir = join(os.tmpdir(), 'opencode', 'cars-bake');
mkdirSync(tmpDir, { recursive: true });

const entries = [];
for (const spec of SPRITES) {
  const { out, cw, ch, gw, gh } = bake(spec, tmpDir);
  entries.push(`  ${spec.key}: '${out.toString('base64')}'`);
  console.log(`${spec.key}: baked from ${cw}x${ch} render crop -> ${gw}x${gh}`);
  if (previewDir) {
    mkdirSync(previewDir, { recursive: true });
    // nearest preview so the sprite is legible; the factor keeps the preview
    // pixels-per-world-pixel constant as SCALE changes
    const pf = Math.max(1, Math.round(8 / SCALE));
    const pw = gw * pf, ph = gh * pf;
    const prev = Buffer.alloc(pw * ph * 4);
    for (let y = 0; y < ph; y++) for (let x = 0; x < pw; x++) {
      const s = (((y / pf) | 0) * gw + ((x / pf) | 0)) * 4;
      const d = (y * pw + x) * 4;
      out.copy(prev, d, s, s + 4);
    }
    writeFileSync(join(previewDir, `${spec.key}.png`), encodePNG(pw, ph, prev));
  }
}

const header = `// js/car-sprites.js
// GENERATED by tools/bake-car-sprites.mjs -- do not edit by hand.
// Top-down bakes of the skap 3D models in assets/cars/: orthographic top
// view, background keyed out, rotated nose-up, box-filtered to the game's
// sprite grids (22 x 36 for the cars, 11 x 36 for the half-width Blaze,
// 44 x 128 for the gust cloud line, 33 x 16 for Blaze's wings).
// Raw RGBA pixels, base64, decoded synchronously at boot. Textures are
// CAR_SPRITE_SCALE x the world grid; sprites scale back down by 1/scale
// (js/textures.js CAR_BASE_SCALE) so world footprints stay 22 x 36 etc.
// Re-run the tool after editing any assets/cars/*.asset.js, the SCALE below,
// or the AI/parked colour overrides in the SPRITES table.
const CAR_SPRITE_SCALE = ${SCALE};
const CAR_SPRITE_PIXELS = {
`;
writeFileSync(outFile, header + entries.join(',\n') + '\n};\n');
console.log(`wrote ${outFile} (${entries.length} sprites)`);