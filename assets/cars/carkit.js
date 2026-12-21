// Shared helpers for the Lightning Racer car assets (not an asset file itself).
//
// The game draws its cars as 22 x 36 px top-down sprites (js/textures.js, drawCarShape).
// These assets rebuild them as 3D block models on the same grid:
//   1 sprite px = S metres, the sprite centre (px 11, py 18) is the world origin,
//   the nose (sprite y = 0) points at +Z. Sprite (px, py) lands at
//   x = (px - 11) * S, z = 1.62 - py * S.
// All parts are vertex-coloured and merged into one 'shell' mesh per car; the four
// wheels are separate named groups so the 'wheels' clip can spin them.
import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { canvasTexture } from 'skap/kit';

export const S = 0.09; // metres per sprite pixel
export const X = (px) => (px - 11) * S;
export const Z = (py) => (18 - py) * S;

// Colours shared by all four cars (the palettes in js/textures.js).
export const OUTLINE = '#1a1a1a';
export const WINDOW = '#3d3d3d';
export const TIRE = '#2b2b2b';
export const HEADLIGHT = '#e8e2d4';
export const TAIL = '#c8402e';

// Wheels: 2 x 7 px at the sprite edges; axles at py 7 & 24 (py 6 & 23 for the jeep).
export const WHEEL_R = 0.315;
export const WHEEL_W = 0.18;
export const WHEEL_X = 0.9;

/** Vertex-colour a whole geometry (sRGB hex in, linear vertex colours out). */
export function paint(g, hex) {
  const c = new THREE.Color(hex);
  const a = new Float32Array(g.attributes.position.count * 3);
  for (let i = 0; i < a.length; i += 3) a.set([c.r, c.g, c.b], i);
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}

/** A box between two corners (any order), vertex-coloured. */
export function slab(x0, x1, z0, z1, y0, y1, color) {
  const [xa, xb] = x0 < x1 ? [x0, x1] : [x1, x0];
  const [za, zb] = z0 < z1 ? [z0, z1] : [z1, z0];
  const [ya, yb] = y0 < y1 ? [y0, y1] : [y1, y0];
  const g = new THREE.BoxGeometry(xb - xa, yb - ya, zb - za).translate((xa + xb) / 2, (ya + yb) / 2, (za + zb) / 2);
  return paint(g, color);
}

/** A rounded box between two corners, vertex-coloured. */
export function rbox(x0, x1, y0, y1, z0, z1, radius, color, segments = 2) {
  const [xa, xb] = x0 < x1 ? [x0, x1] : [x1, x0];
  const [za, zb] = z0 < z1 ? [z0, z1] : [z1, z0];
  const [ya, yb] = y0 < y1 ? [y0, y1] : [y1, y0];
  const g = new RoundedBoxGeometry(xb - xa, yb - ya, zb - za, segments, radius).translate((xa + xb) / 2, (ya + yb) / 2, (za + zb) / 2);
  return paint(g, color);
}

/** Merge pieces into one geometry (every piece must be vertex-coloured). */
export function merge(geos) {
  return mergeGeometries(geos.map((g) => (g.index ? g.toNonIndexed() : g)));
}

/** The one material every car part shares; opts.map adds a surface map
 *  (the grunge wear map) that multiplies over the vertex colours. */
export function paintMaterial(opts = {}) {
  const m = new THREE.MeshStandardMaterial({ name: 'paint', vertexColors: true, roughness: 0.6, metalness: 0.05 });
  if (opts.map) m.map = opts.map;
  return m;
}

/** A wing mirror on each side, at the sprite's py 13..15. */
export function mirrors(y0 = 0.46, y1 = 0.56) {
  return [
    slab(-WHEEL_X, -0.81, Z(15), Z(13), y0, y1, OUTLINE),
    slab(0.81, WHEEL_X, Z(15), Z(13), y0, y1, OUTLINE),
  ];
}

/** A cylinder with its axis along X (a wheel), centred on the origin, vertex-coloured. */
export function tire(color = TIRE, radius = WHEEL_R, width = WHEEL_W, segments = 14) {
  return paint(new THREE.CylinderGeometry(radius, radius, width, segments).rotateZ(Math.PI / 2), color);
}

/** A treaded tyre: the same silhouette as tire(), but the tread surface is
 *  built as circumferential lug bands -- rib / groove / base / groove per
 *  `lugs` lugs, with a rib centred at the top of the tyre -- so the top-down
 *  bakes (tools/bake-car-sprites.mjs) read as tread instead of a flat colour
 *  band. Each band is its own partial cylinder (crisp colour edges through
 *  the bake's box filter, no vertex-colour smear) painted like the rest of
 *  the kit, so the result merges with slab()/rbox() parts. The bands run
 *  across the tyre (perpendicular to the rolling direction), which is what
 *  shows in a top view; the cap faces sit edge-on to that view and never
 *  read. */
export function treadTire(color = TIRE, radius = WHEEL_R, width = WHEEL_W, lugs = 8) {
  const D = (Math.PI * 2) / lugs; // one lug of circumference
  // [phi0, phi1, hex] within one lug; phi = 0 is the tyre top, the pattern
  // is symmetric about it (rib centred on the top, grooves flanking it)
  const bands = [
    [-0.12 * D, 0.12 * D, '#454545'],
    [0.12 * D, 0.30 * D, '#171717'],
    [0.30 * D, 0.70 * D, color],
    [0.70 * D, 0.88 * D, '#171717'],
  ];
  const geos = [];
  for (let k = 0; k < lugs; k++) {
    const phiC = k * D; // this lug's centre (rib sits here)
    for (const [a, b, hex] of bands) {
      // CylinderGeometry runs theta around +Y before rotateZ(pi/2), which
      // maps theta -> phi as phi = pi/2 - theta: thetaStart/Length mirror
      const g = new THREE.CylinderGeometry(
        radius, radius, width, 2, 1, false,
        Math.PI / 2 - (phiC + b), b - a,
      ).rotateZ(Math.PI / 2);
      geos.push(paint(g, hex));
    }
  }
  return merge(geos);
}

/** The four wheels as named groups at the given axle z positions; add them to the root.
 *  opts.x sets the track (wheel-centre |x|), opts.front / opts.rear set per-axle
 *  { r, w } so a car family can carry its own rubber: tall off-road tyres for
 *  the jeep, big pickup rubber for Ridge. opts.tread (lug count) switches the
 *  rubber to treadTire. Defaults are the original shared tyre at the shared
 *  track -- the 22 px sprite rim lands at x + w/2 = 0.99 m, flush with the
 *  crop, so the bake never squashes the body sideways. */
export function wheels(mat, zFront, zRear, opts = {}) {
  const x = opts.x ?? WHEEL_X;
  const groups = [];
  for (const [name, x0, z, o] of [
    ['wheel-fl', -x, zFront, opts.front || {}],
    ['wheel-fr', x, zFront, opts.front || {}],
    ['wheel-rl', -x, zRear, opts.rear || {}],
    ['wheel-rr', x, zRear, opts.rear || {}],
  ]) {
    const group = new THREE.Group();
    group.name = name;
    const r = o.r ?? WHEEL_R, w = o.w ?? WHEEL_W;
    const geo = o.tread ? treadTire(TIRE, r, w, o.tread) : tire(TIRE, r, w);
    geo.computeBoundingBox();
    group.position.set(x0, -geo.boundingBox.min.y, z); // the tyre's flat bottom rests on y = 0
    const m = new THREE.Mesh(geo, mat);
    m.name = `${name}-tire`;
    group.add(m);
    groups.push(group);
  }
  return groups;
}

/** Visible axle shafts: one grey bar per axle, spanning wheel-to-wheel at axle
 *  height, returned as geometries to merge into the shell (static -- the wheel
 *  clip spins the tyres, not the shafts). From above they read in the gap
 *  between the body rim and each tyre's inner edge, which is what visually ties
 *  the wheels to the car; a car whose wheels tuck fully under its body hides
 *  them (Blaze's dragster stance). opts mirror wheels(): { x, front, rear }. */
export function axles(zFront, zRear, opts = {}) {
  const x = opts.x ?? WHEEL_X;
  const r = opts.r ?? 0.06;
  const y = opts.y ?? 0.3;
  const color = opts.color ?? '#454545';
  const out = [];
  for (const [z, o] of [[zFront, opts.front || {}], [zRear, opts.rear || {}]]) {
    const span = x + (o.w ?? WHEEL_W) / 2; // reach exactly to the tyre outer edges
    out.push(paint(
      new THREE.CylinderGeometry(r, r, span * 2, 10).rotateZ(Math.PI / 2).translate(0, y, z),
      color,
    ));
  }
  return out;
}

/** A spinning-wheels clip: every wheel group turns about X (forward roll = +Z). */
export function wheelClip(turnsPerSecond = 2) {
  return {
    duration: 1,
    loop: true,
    animate(root, t) {
      const a = t * Math.PI * 2 * turnsPerSecond;
      for (const name of ['wheel-fl', 'wheel-fr', 'wheel-rl', 'wheel-rr']) {
        root.getObjectByName(name).rotation.x = a;
      }
    },
  };
}

// 3 x 5 px racing-number digits -- keep identical to GLYPHS in js/textures.js.
const GLYPHS = {
  '0': ['111', '101', '101', '101', '111'],
  '1': ['010', '110', '010', '010', '111'],
  '2': ['111', '001', '111', '100', '111'],
  '3': ['111', '001', '111', '001', '111'],
  '4': ['101', '101', '111', '001', '001'],
  '5': ['111', '100', '111', '001', '111'],
  '6': ['111', '100', '111', '101', '111'],
  '7': ['111', '001', '010', '010', '010'],
  '8': ['111', '101', '111', '101', '111'],
  '9': ['111', '101', '111', '001', '111'],
};

/** The game's 3 x 5 px number glyphs as pixel boxes on a roof, top row at zTop. */
export function glyph(ch, x0, zTop, y, color) {
  const rows = GLYPHS[ch];
  const parts = [];
  for (let r = 0; r < rows.length; r++) {
    for (let c = 0; c < rows[r].length; c++) {
      if (rows[r][c] === '1') {
        const x = x0 + c * S;
        const z0 = zTop - r * S;
        parts.push(slab(x, x + S, z0 - S, z0, y, y + 0.02, color));
      }
    }
  }
  return parts;
}

// --------------------------------------------------------------------------
// depth + multi-tone helpers (cars v2, review verdict 2026-12-19) -- body
// shading, panel seams and the detail props the six v2 models are built from
// --------------------------------------------------------------------------

/** Mix a hex toward white (amt > 0) or black (amt < 0) in sRGB space: the
 *  paint-step generator for crown/shade strips derived from a scheme body. */
export function tint(hex, amt) {
  const n = parseInt(hex.slice(1), 16);
  const t = amt >= 0 ? 255 : 0, a = Math.abs(amt);
  const ch = (v) => Math.round(v + (t - v) * a);
  const r = ch((n >> 16) & 255), g = ch((n >> 8) & 255), b = ch(n & 255);
  return '#' + ((1 << 24) | (r << 16) | (g << 8) | b).toString(16).slice(1);
}

/** Cross-section shading on a flat body top: dark strips along both outer
 *  rims (and optionally a lighter spine down the centre), so the top reads
 *  as curvature instead of one flat colour (the top-down "depth of field"
 *  ask). Rim-only by default: a centre spine collides with the stripe/glyph
 *  zone most cars paint there. */
export function crown(parts, x0, x1, z0, z1, y, body, opts = {}) {
  const rim = opts.rim ?? 0.09;
  const spine = opts.spine ?? 0;
  const dark = opts.dark ?? 0.2;
  const light = opts.light ?? 0.13;
  const yy = y + 0.004;
  parts.push(slab(x0, x0 + rim, z0, z1, yy, yy + 0.01, tint(body, -dark)));
  parts.push(slab(x1 - rim, x1, z0, z1, yy, yy + 0.01, tint(body, -dark)));
  parts.push(slab(-spine / 2, spine / 2, z0, z1, yy, yy + 0.01, tint(body, light)));
}

/** A panel-gap line: a thin dark strip ON the top face. From a pure top-down
 *  view a raised dark line reads the same as a recessed seam, and it can never
 *  z-fight with the body under it. */
export function gap(parts, x0, x1, z, y, color = '#141414') {
  parts.push(slab(x0, x1, z - 0.022, z + 0.022, y, y + 0.008, color));
}

/** Fender flares: a trim-colour lip hugging each wheel opening, inboard of
 *  the sprite rim so the bake crop never squashes the car. */
export function flares(parts, opts = {}) {
  const x = opts.x ?? WHEEL_X;
  const inb = opts.inb ?? 0.72;
  const outb = opts.outb ?? 0.985;
  const y = opts.y ?? 0.5;
  const half = opts.half ?? 0.34;
  const color = opts.color;
  const rim = opts.rim ?? OUTLINE;
  for (const z of [opts.zFront, opts.zRear]) {
    for (const s of [-1, 1]) {
      parts.push(slab(s * inb, s * outb, z - half, z + half, y - 0.1, y, color));
      parts.push(slab(s * (outb - 0.03), s * outb, z - half, z + half, y, y + 0.014, rim));
    }
  }
}

/** A flat spare tyre lying disc-up (vertical axis): from above it reads as a
 *  wheel -- concentric tread rings plus a hub -- unlike Ridge's tailgate spare. */
export function spareFlat(parts, x, z, y, opts = {}) {
  const r = opts.r ?? 0.3;
  const hub = opts.hub ?? '#5a5a5a';
  const strap = opts.strap ?? OUTLINE;
  const disc = (rad, hex, dy, h = 0.09) => parts.push(paint(
    new THREE.CylinderGeometry(rad, rad, h, 18).translate(x, y + dy, z), hex));
  disc(r, TIRE, 0.045);
  disc(r - 0.05, '#171717', 0.052, 0.09);
  disc(r - 0.13, '#454545', 0.059, 0.09);
  disc(r - 0.17, hub, 0.066, 0.09);
  // two strap bars across the tyre
  parts.push(slab(x - r, x + r, z - 0.03, z + 0.03, y + 0.09, y + 0.104, strap));
  parts.push(slab(x - 0.03, x + 0.03, z - r, z + r, y + 0.09, y + 0.104, strap));
}

/** A roll bar across the roof: crossbar plus two upright end caps. */
export function rollBar(parts, z, y, half, color = OUTLINE) {
  parts.push(slab(-half, half, z - 0.05, z + 0.05, y, y + 0.07, color));
  parts.push(slab(-half - 0.07, -half + 0.02, z - 0.1, z + 0.1, y - 0.12, y + 0.02, color));
  parts.push(slab(half - 0.02, half + 0.07, z - 0.1, z + 0.1, y - 0.12, y + 0.02, color));
}

/** A row of headlight dots (light bar). */
export function lightBar(parts, x0, x1, z, y, color = HEADLIGHT, n = 5) {
  const w = (x1 - x0) / n;
  for (let i = 0; i < n; i++) {
    parts.push(slab(x0 + i * w + w * 0.18, x0 + i * w + w * 0.82, z - 0.05, z + 0.05, y, y + 0.03, color));
  }
}

/** Side exhaust pipe: an accent line hugging the flank with a brighter tip. */
export function exhaust(parts, x, z0, z1, y, color, tip) {
  for (const s of [-1, 1]) {
    parts.push(slab(s * x - 0.022, s * x + 0.022, z1, z0, y, y + 0.05, color));
    parts.push(slab(s * x - 0.03, s * x + 0.03, z0 - 0.07, z0, y, y + 0.06, tip));
  }
}

/** A bright glint strip inside a glass panel (offset to one side). */
export function glint(parts, x0, x1, z0, z1, y, color = '#6a6a6a') {
  parts.push(slab(x0, x0 + (x1 - x0) * 0.22, z0, z1, y, y + 0.012, color));
}

// --------------------------------------------------------------------------
// surface maps -- procedural grunge (promoted from review/cars-v2 after the
// 2026-12-19 review verdict; the review copy carries the same code)
// --------------------------------------------------------------------------

/** Remap a geometry's UVs to world space so a texture tile keeps its real
 *  size across every merged part (the boxes each carry 0..1 face UVs).
 *  Per triangle the dominant normal axis picks the projection plane, so top
 *  faces read as one continuous planar map -- what a top-down bake sees.
 *  `tile` is metres per texture repeat. Returns a (possibly new) geometry. */
export function worldUV(g, tile = 0.5) {
  const geo = g.index ? g.toNonIndexed() : g;
  const pos = geo.attributes.position;
  const n = pos.count;
  const uv = new Float32Array(n * 2);
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
  const ab = new THREE.Vector3(), cb = new THREE.Vector3();
  for (let i = 0; i < n; i += 3) {
    a.fromBufferAttribute(pos, i);
    b.fromBufferAttribute(pos, i + 1);
    c.fromBufferAttribute(pos, i + 2);
    ab.subVectors(b, a);
    cb.subVectors(c, a);
    ab.cross(cb); // face normal (x2 area)
    const ax = Math.abs(ab.x), ay = Math.abs(ab.y), az = Math.abs(ab.z);
    const plane = ay >= ax && ay >= az ? 0 : ax >= az ? 1 : 2; // 0: xz, 1: zy, 2: xy
    for (let k = 0; k < 3; k++) {
      const p = k === 0 ? a : k === 1 ? b : c;
      const [u, v] = plane === 0 ? [p.x, p.z] : plane === 1 ? [p.z, p.y] : [p.x, p.y];
      uv[(i + k) * 2] = u / tile;
      uv[(i + k) * 2 + 1] = v / tile;
    }
  }
  geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  return geo;
}

/** Grime / wear surface map for paintMaterial: mostly-white so it multiplies
 *  over the vertex colours -- fine per-pixel grain, soft low-frequency dirt
 *  blotches and optional rust flecks. Deterministic per seed; sRGB, repeat
 *  wrap, anisotropy 4 (canvasTexture defaults). */
export function grunge(opts = {}) {
  const seed = (opts.seed ?? 1) >>> 0 || 1;
  const grain = opts.grain ?? 0.1; // per-pixel speckle depth (0..1)
  const blotch = opts.blotch ?? 0.16; // dirt-blotch darkness (0..1)
  const rust = opts.rust ?? 0; // rust-fleck density (0..1)
  let s = seed;
  const rnd = () => (s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296;
  return canvasTexture(512, (ctx, size) => {
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, size, size);
    for (let i = 0; i < 26; i++) { // soft dirt blotches
      const x = rnd() * size, y = rnd() * size, r = size * (0.05 + rnd() * 0.15);
      const alpha = blotch * (0.35 + rnd() * 0.65);
      const g = ctx.createRadialGradient(x, y, 0, x, y, r);
      g.addColorStop(0, `rgba(38,30,24,${alpha})`);
      g.addColorStop(1, 'rgba(38,30,24,0)');
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fill();
    }
    if (rust > 0) { // rust flecks
      const n = Math.round(rust * 260);
      for (let i = 0; i < n; i++) {
        const x = rnd() * size, y = rnd() * size, r = 1 + rnd() * 3;
        ctx.fillStyle = `rgba(${(118 + rnd() * 64) | 0},${(56 + rnd() * 30) | 0},${(26 + rnd() * 20) | 0},${0.25 + rnd() * 0.4})`;
        ctx.beginPath();
        ctx.arc(x, y, r, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    const img = ctx.getImageData(0, 0, size, size); // fine grain last, over everything
    const d = img.data;
    for (let i = 0; i < d.length; i += 4) {
      const m = 1 - grain * rnd();
      d[i] *= m;
      d[i + 1] *= m;
      d[i + 2] *= m;
    }
    ctx.putImageData(img, 0, 0);
  });
}
