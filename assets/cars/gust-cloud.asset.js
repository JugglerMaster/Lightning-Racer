// Sparkle's GUST cloud line (§7) — the sustained wind corridor modeled as a
// chain of puffy domes stretching ahead of the nose. Baked top-down by
// tools/bake-car-sprites.mjs into js/car-sprites.js (key 'gust_cloud', 44 x
// 128 px grid) and drawn in front of Sparkle only while her ability window
// is up. Same grid conventions as the cars (carkit.js): 1 px = 0.09 m, the
// cloud's long axis along +Z; the footprint is ~40 x 116 px centred on the
// origin, so the bake pads it to the 44 x 128 game grid.
import * as THREE from 'three';
import { paint, merge, paintMaterial } from './carkit.js';

export const asset = {
  format: 1,
  type: 'prop',
  name: 'Gust Cloud',
  tags: ['lightning-racer', 'effect', 'cloud'],
  budget: { triangles: 6000, materials: 1 },
};

export const params = {
  tint: { type: 'color', default: '#e4d8f6', label: 'Cloud' },
};

// A squashed dome puff centred at (x, z) px with radius r px, resting its
// flat bottom on y = 0.
function puff(x, z, r, color) {
  const g = new THREE.SphereGeometry(r * 0.09, 20, 14);
  g.scale(1, 0.42, 1);
  g.translate(x * 0.09, r * 0.09 * 0.42, z * 0.09);
  return paint(g, color);
}

export default function build({ tint = '#e4d8f6' }) {
  const parts = [
    // The main line: four overlapping domes with a car-sized cross-section,
    // tapering at both ends (px offsets along +Z, radii in px). Brighter at
    // the head (far end, +Z) so the top-down bake reads as a moving plume.
    puff(0, 42, 16, '#eae2f8'),
    puff(0, 14, 20, tint),
    puff(0, -14, 20, '#d9cbf0'),
    puff(0, -42, 16, '#cdbee6'),
    // Ragged edge wisps overlapping the end puffs.
    puff(9, 50, 8, '#ddd0f2'),
    puff(-9, -50, 8, '#c3b2dd'),
  ];
  const root = new THREE.Group();
  root.name = 'gust-cloud';
  const shell = new THREE.Mesh(merge(parts), paintMaterial());
  shell.name = 'shell';
  root.add(shell);
  return root;
}
