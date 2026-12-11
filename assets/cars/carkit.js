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

/** The one material every car part shares. */
export function paintMaterial() {
  return new THREE.MeshStandardMaterial({ name: 'paint', vertexColors: true, roughness: 0.6, metalness: 0.05 });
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
 *  the jeep, big pickup rubber for Ridge. Defaults are the original shared tyre
 *  at the shared track -- the 22 px sprite rim lands at x + w/2 = 0.99 m, flush
 *  with the crop, so the bake never squashes the body sideways. */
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
    const geo = tire(TIRE, o.r ?? WHEEL_R, o.w ?? WHEEL_W);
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