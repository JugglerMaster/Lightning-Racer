// Blaze's FLIGHT wings (§9) — the baked 3D pair that rides under the car
// while the ability window is up. Tapered, swept-back blades in Blaze's own
// orange, spanning ~28 px (a car's width plus a little overhang so the tips
// read past the body). Baked top-down by tools/bake-car-sprites.mjs into
// js/car-sprites.js (key 'blaze_wings', 32 x 16 px grid) and drawn between
// shadow and sprite only while Blaze flies. Same conventions as the cars
// (carkit.js): 1 px = 0.09 m, the nose points at +Z, so the wings mount
// toward the tail (negative z) and sweep back as they taper out. The centre
// spine ties both blades into one connected piece for the bake mask.
import * as THREE from 'three';
import { slab, merge, paintMaterial } from './carkit.js';

export const asset = {
  format: 1,
  type: 'prop',
  name: 'Blaze Wings',
  tags: ['lightning-racer', 'effect', 'wings'],
  budget: { triangles: 600, materials: 1 },
};

export const params = {
  body: { type: 'color', default: '#e8641f', label: 'Wings' },
};

// Blend the body colour toward a shade: t = 0 gives `body`, t = 1 the target.
function shade(body, target, t) {
  return '#' + new THREE.Color(body).lerp(new THREE.Color(target), t).getHexString();
}

export default function build({ body = '#e8641f' } = {}) {
  const main = body;                    // blade orange — Blaze's own
  const tip = shade(body, '#7a2d0a', 0.35); // shaded outer blades
  const spine = shade(body, '#ffd9b8', 0.30); // bright root fairing
  const parts = [];

  // Centre spine: the wing box both blades plug into (keeps the bake mask a
  // single connected component). Sprite py ~20..31, i.e. the rear half.
  parts.push(slab(-0.52, 0.52, -1.18, -0.18, 0.28, 0.44, spine));

  // One tapered, swept blade: three x slices with the leading edge walking
  // back (-z) and the chord shrinking as the span grows out. Mirrored for
  // the left wing. Root overlaps the spine so everything stays connected.
  const slices = [
    [0.42, 0.74, -0.16, -1.12, main],
    [0.74, 1.00, -0.38, -1.18, main],
    [1.00, 1.26, -0.60, -1.26, tip],
  ];
  for (const side of [-1, 1]) {
    for (const [x0, x1, z0, z1, color] of slices) {
      const a = side > 0 ? x0 : -x1;
      const b = side > 0 ? x1 : -x0;
      parts.push(slab(a, b, z0, z1, 0.30, 0.42, color));
    }
  }

  const root = new THREE.Group();
  root.name = 'blaze-wings';
  const shell = new THREE.Mesh(merge(parts), paintMaterial());
  shell.name = 'shell';
  root.add(shell);
  return root;
}