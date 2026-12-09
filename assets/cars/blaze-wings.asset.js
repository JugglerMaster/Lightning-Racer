// Blaze's FLIGHT wings (§9) — the baked 3D pair that rides under the car
// while the ability window is up. Tapered, swept-back blades in Blaze's own
// orange, CENTERED on the car (the geometry straddles z = 0) and spanning
// ~33 px: the tips reach one car-width (the half-width body is 11 px) past
// the body line on each side. Baked top-down by tools/bake-car-sprites.mjs
// into js/car-sprites.js (key 'blaze_wings', 33 x 16 px grid) and drawn
// between shadow and sprite only while Blaze flies. Same conventions as the
// cars (carkit.js): 1 px = 0.09 m, the nose points at +Z, so the blades
// sweep back (-z) as they taper out. The centre spine ties both blades into
// one connected piece for the bake mask.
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
  // single connected component). Straddles z = 0 so the pair reads centred on
  // the car when the image is drawn at local (0, 0).
  parts.push(slab(-0.54, 0.54, 0.60, -0.66, 0.28, 0.44, spine));

  // One tapered, swept blade: three x slices with the leading edge walking
  // back (-z) and the chord shrinking as the span grows out. Mirrored for
  // the left wing. Root overlaps the spine so everything stays connected.
  // Tips land at x +-1.485 (16.5 px) — one car-width past the 11 px body.
  const slices = [
    [0.54, 0.86, 0.60, -0.66, main],
    [0.86, 1.17, 0.36, -0.78, main],
    [1.17, 1.485, 0.06, -0.84, tip],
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