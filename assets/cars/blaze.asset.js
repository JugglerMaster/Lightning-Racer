// Blaze — the flying orange hot rod (js/cars.js ROSTER; PLAN.md §9). Sprite
// 'hotrod' in js/textures.js drawCarShape: long flat hood with a blower,
// chopped roof, side exhausts, wide rear slicks and #88 on the roof. Rebuilt
// as a 3D block model on the sprite grid (see carkit.js): 22 x 36 px,
// 1 px = 0.09 m, nose at +Z. Colours follow the car_blaze palette; `body` is
// a param so traffic variants could reuse this asset.
import * as THREE from 'three';
import { X, Z, OUTLINE, WINDOW, HEADLIGHT, TAIL, TIRE, WHEEL_R, WHEEL_W, WHEEL_X, slab, merge, paintMaterial, mirrors, wheelClip, tire, glyph } from './carkit.js';

export const asset = {
  format: 1,
  type: 'vehicle',
  name: 'Blaze',
  tags: ['lightning-racer', 'car', 'hotrod'],
  budget: { triangles: 3000, materials: 2 },
};

export const params = {
  body: { type: 'color', default: '#e8641f', label: 'Body' },
  number: { type: 'boolean', default: true, label: 'Roof number' },
};

export default function build({ body, number = true }) {
  const stripe = '#e8e2d4';
  const parts = [];
  const push = (x0, x1, z0, z1, y0, y1, c) => parts.push(slab(x0, x1, z0, z1, y0, y1, c));
  // The same box mirrored to both sides of the centreline.
  const both = (x0, x1, z0, z1, y0, y1, c) => {
    push(-x1, -x0, z0, z1, y0, y1, c);
    push(x0, x1, z0, z1, y0, y1, c);
  };

  // Sprite silhouette: the same 14 -> 18 px footprint as the racer family —
  // the hot rod reads by what sits on it, not by the outline
  const sections = [
    [1.62, 1.35, 0.63, 0.54], // nose tip (sprite y 0..3)
    [1.35, 0.99, 0.72, 0.63], // y 3..7
    [0.99, -0.99, 0.81, 0.72], // widest (y 7..29)
    [-0.99, -1.44, 0.63, 0.54], // tail (y 29..35; slab runs on to -1.62 for the taillights)
  ];
  for (const [z0, z1, half, bodyHalf] of sections) {
    push(-half, half, z1, z0, 0.2, 0.44, OUTLINE);
    push(-bodyHalf, bodyHalf, z1, z0, 0.26, 0.6, body);
  }
  push(-0.63, 0.63, -1.35, -1.62, 0.2, 0.44, OUTLINE); // tail slab, behind the body
  // no rear wing: the chopped hot rod tail ends at the slab

  // Hood blower (sprite (8,5,6,4) + roller lid (9,4,4,2)): a dark slab punched
  // through the hood with a bright lid poking forward of it
  push(-0.27, 0.27, 0.81, 1.17, 0.6, 0.72, OUTLINE);
  push(-0.18, 0.18, 1.08, 1.26, 0.72, 0.78, '#6a6a6a');

  // Long centre stripe, nose to tail (sprite (10,2,2,31)), then the #88 roof
  // glyphs (sprite (7,16)/(12,16)); the `number` param suppresses them for
  // prop renders
  push(-0.09, 0.09, -1.35, 1.44, 0.6, 0.615, stripe);
  if (number) parts.push(...glyph('8', X(7), Z(16), 0.6, stripe), ...glyph('8', X(12), Z(16), 0.6, stripe));

  // Glass: one tiny chopped windscreen (sprite (6,11,10,3)) — no rear window,
  // no side strips: the roof is a low slab and the body shows through
  push(-0.45, 0.45, 0.36, 0.63, 0.6, 0.64, WINDOW);

  // Side exhausts: chrome pipes running down both flanks (sprite (2,15,1,7) /
  // (19,15,1,7)), flush with the outline rim
  both(0.72, 0.81, -0.36, 0.27, 0.34, 0.46, '#b8b8b8');

  // Head and tail lights.
  both(0.36, 0.54, 1.44, 1.53, 0.6, 0.62, HEADLIGHT);
  both(0.36, 0.63, -1.62, -1.44, 0.44, 0.47, TAIL);
  parts.push(...mirrors());

  const root = new THREE.Group();
  root.name = 'blaze';
  const mat = paintMaterial();
  const shell = new THREE.Mesh(merge(parts), mat);
  shell.name = 'shell';
  root.add(shell);
  // Wheels: slim fronts, wide rear slicks — the hot rod's stance. Built by
  // hand rather than via carkit's wheels() so the rears can run bigger; the
  // group names match what wheelClip spins. Rear centres sit at x +-0.85 so
  // the slicks land at the sprite edge like the fallback's 3 px tyres.
  for (const [name, x, z, r, w] of [
    ['wheel-fl', -WHEEL_X, 0.99, WHEEL_R, WHEEL_W],
    ['wheel-fr', WHEEL_X, 0.99, WHEEL_R, WHEEL_W],
    ['wheel-rl', -0.85, -0.54, WHEEL_R * 1.2, WHEEL_W * 1.5],
    ['wheel-rr', 0.85, -0.54, WHEEL_R * 1.2, WHEEL_W * 1.5],
  ]) {
    const group = new THREE.Group();
    group.name = name;
    const geo = tire(TIRE, r, w);
    geo.computeBoundingBox();
    group.position.set(x, -geo.boundingBox.min.y, z); // the tyre's flat bottom rests on y = 0
    const m = new THREE.Mesh(geo, mat);
    m.name = `${name}-tire`;
    group.add(m);
    root.add(group);
  }
  return root;
}

export const clips = { wheels: wheelClip() };
