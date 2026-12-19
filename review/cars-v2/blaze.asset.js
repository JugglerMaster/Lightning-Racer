// Blaze — the flying orange hot rod: REVIEW v2 model (review/cars-v2/).
// Vendored from assets/cars/blaze.asset.js (production, untouched) plus the
// depth / multi-tone upgrades under review. Blaze is HALF WIDTH (11 px grid)
// and builds its wheels by hand (squashed rear slicks), so it keeps that
// construction and gets a narrower crown rim:
//   - body / trim / accent colour params (one model renders every scheme)
//   - bevelled body sections (rbox) + narrow rim shading on the tops (crown)
//   - panel-gap seams, accent blower lid and exhaust tips
//   - glinting chopped windscreen
// The treaded rears/fronts and the REAR_SQUASH stance are production design
// (user requests 2026-12-09/10) and stay exactly as they are.
import * as THREE from 'three';
import { S, Z, OUTLINE, WINDOW, HEADLIGHT, TAIL, TIRE, WHEEL_R, WHEEL_W, slab, rbox, merge, paintMaterial, wheelClip, treadTire, glyph, crown, gap, glint } from './lib/carkit.js';

export const asset = {
  format: 1,
  type: 'vehicle',
  name: 'Blaze',
  tags: ['lightning-racer', 'car', 'hotrod', 'review-v2'],
  budget: { triangles: 3000, materials: 2 },
};

export const params = {
  body: { type: 'color', default: '#e8641f', label: 'Body' },
  trim: { type: 'color', default: '#e8e2d4', label: 'Trim' },
  accent: { type: 'color', default: '#8a8a8a', label: 'Accent' },
  number: { type: 'boolean', default: true, label: 'Roof number' },
};

export default function build({ body, trim, accent, number = true }) {
  const parts = [];
  const push = (x0, x1, z0, z1, y0, y1, c) => parts.push(slab(x0, x1, z0, z1, y0, y1, c));
  // The same box mirrored to both sides of the centreline.
  const both = (x0, x1, z0, z1, y0, y1, c) => {
    push(-x1, -x0, z0, z1, y0, y1, c);
    push(x0, x1, z0, z1, y0, y1, c);
  };

  // Sprite silhouette: HALF the racer family's footprint — 11 px across
  // instead of 22 (user request 2026-12-09). Review v2: bevelled sections,
  // narrow rim shading (the body is only 0.54-0.72 m wide).
  const sections = [
    [1.62, 1.35, 0.315, 0.27], // nose tip (sprite y 0..3)
    [1.35, 0.99, 0.36, 0.315], // y 3..7
    [0.99, -0.99, 0.405, 0.36], // widest (y 7..29)
    [-0.99, -1.44, 0.315, 0.27], // tail (y 29..35; slab runs on to -1.62 for the taillights)
  ];
  for (const [z0, z1, half, bodyHalf] of sections) {
    push(-half, half, z1, z0, 0.2, 0.44, OUTLINE);
    parts.push(rbox(-bodyHalf, bodyHalf, 0.26, 0.6, z1, z0, 0.02, body));
    crown(parts, -bodyHalf, bodyHalf, z1, z0, 0.6, body, { rim: 0.06 });
  }
  push(-0.315, 0.315, -1.35, -1.62, 0.2, 0.44, OUTLINE); // tail slab, behind the body
  // no rear wing: the chopped hot rod tail ends at the slab

  // Panel-gap seams at the two section breaks (sized to the narrower side).
  gap(parts, -0.315, 0.315, 0.99, 0.6);
  gap(parts, -0.27, 0.27, -0.99, 0.6);

  // Hood blower (sprite (4,5,3,4) + roller lid (4,4,3,2)): a dark slab punched
  // through the hood with the lid poking forward of it. Review v2: accent lid.
  push(-0.135, 0.135, 0.81, 1.17, 0.6, 0.72, OUTLINE);
  push(-0.135, 0.135, 1.08, 1.26, 0.72, 0.78, accent);

  // Long centre stripe, nose to tail (sprite (5,2,1,31)), then the #88 roof
  // glyphs (sprite (2,16)/(6,16)); the `number` param suppresses them for
  // prop renders
  push(-0.045, 0.045, -1.35, 1.44, 0.6, 0.615, trim);
  if (number) parts.push(...glyph('8', -3.5 * S, Z(16), 0.6, trim), ...glyph('8', 0.5 * S, Z(16), 0.6, trim));

  // Glass: one tiny chopped windscreen (sprite (3,11,5,3)) — no rear window,
  // no side strips: the roof is a low slab and the body shows through.
  // Review v2: glint strip on the glass.
  push(-0.225, 0.225, 0.36, 0.63, 0.6, 0.64, WINDOW);
  glint(parts, -0.225, 0.225, 0.36, 0.63, 0.64);

  // Side exhausts: chrome pipes running down both flanks (sprite (1,15,1,7) /
  // (9,15,1,7)), flush with the outline rim. Review v2: accent tip caps at
  // the rear exit.
  both(0.36, 0.405, -0.36, 0.27, 0.34, 0.46, '#b8b8b8');
  both(0.36, 0.405, -0.43, -0.36, 0.34, 0.47, accent);

  // Head and tail lights.
  both(0.18, 0.27, 1.44, 1.53, 0.6, 0.62, HEADLIGHT);
  both(0.18, 0.315, -1.62, -1.44, 0.44, 0.47, TAIL);
  // Wing mirrors (sprite py 13..15) — carkit's mirrors() is 22-grid, so the
  // half-width pair is inlined: flush with the outline rim, py 13..15
  parts.push(slab(-0.45, -0.405, Z(15), Z(13), 0.46, 0.56, OUTLINE));
  parts.push(slab(0.405, 0.45, Z(15), Z(13), 0.46, 0.56, OUTLINE));

  const root = new THREE.Group();
  root.name = 'blaze';
  const mat = paintMaterial();
  const shell = new THREE.Mesh(merge(parts), mat);
  shell.name = 'shell';
  root.add(shell);
  // Wheels (user request 2026-12-10): textured tread on all four, rears
  // massively upsized, squashed in Y only so the body wins the top-down
  // overlap. Built by hand rather than via carkit's wheels() — unchanged from
  // production; group names match what wheelClip spins.
  const REAR_SQUASH = 0.47; // crown 1.1655 * 0.47 = 0.55 m, under the 0.6 m body top
  for (const [name, x, z, r, w, lugs, squash] of [
    ['wheel-fl', -0.405, 0.99, WHEEL_R * 0.8, WHEEL_W * 0.8, 6, 1],
    ['wheel-fr', 0.405, 0.99, WHEEL_R * 0.8, WHEEL_W * 0.8, 6, 1],
    ['wheel-rl', -0.27, -0.81, WHEEL_R * 1.85, WHEEL_W * 2.5, 8, REAR_SQUASH],
    ['wheel-rr', 0.27, -0.81, WHEEL_R * 1.85, WHEEL_W * 2.5, 8, REAR_SQUASH],
  ]) {
    const group = new THREE.Group();
    group.name = name;
    const geo = treadTire(TIRE, r, w, lugs);
    if (squash !== 1) geo.scale(1, squash, 1);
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
