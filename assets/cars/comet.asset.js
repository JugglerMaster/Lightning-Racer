// Comet — the fast, fragile racer (js/cars.js ROSTER; sprite 'racer' in js/textures.js drawCarShape).
// Rebuilt as a 3D block model on the sprite grid (see carkit.js): 22 x 36 px, 1 px = 0.09 m, nose at +Z.
// Colours follow the car_comet palette; `body` is a param so the ai_comet traffic variant (#2b4a6b)
// can reuse this asset.
import * as THREE from 'three';
import { X, Z, OUTLINE, WINDOW, HEADLIGHT, TAIL, slab, merge, paintMaterial, mirrors, wheels, axles, wheelClip, glyph, worldUV, grunge } from './carkit.js';

export const asset = {
  format: 1,
  type: 'vehicle',
  name: 'Comet',
  tags: ['lightning-racer', 'car', 'racer'],
  budget: { triangles: 3000, materials: 2, texture: 512 },
};

export const params = {
  body: { type: 'color', default: '#d43f2f', label: 'Body' },
  number: { type: 'boolean', default: true, label: 'Roof number' },
  texture: { type: 'boolean', default: true, label: 'Surface grunge' },
};

export default function build({ body, number = true, texture = true }) {
  const stripe = '#e8e2d4';
  const parts = [];
  const push = (x0, x1, z0, z1, y0, y1, c) => parts.push(slab(x0, x1, z0, z1, y0, y1, c));
  // The same box mirrored to both sides of the centreline.
  const both = (x0, x1, z0, z1, y0, y1, c) => {
    push(-x1, -x0, z0, z1, y0, y1, c);
    push(x0, x1, z0, z1, y0, y1, c);
  };

  // Sprite silhouette: a 14 px nose widening to 18 px, tapering to the tail. The dark slab is the
  // 1 px outline; the body sits 0.09 m inside it (1 px) so the rim reads from above.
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

  // Rear wing on two posts (sprite y 29..33).
  push(-0.81, 0.81, -1.17, -1.35, 0.56, 0.68, OUTLINE);
  push(-0.72, 0.72, -1.17, -1.35, 0.66, 0.72, body);
  both(0.09, 0.27, -1.08, -1.17, 0.3, 0.6, OUTLINE);

  // Centre stripes and the #27 roof glyphs (sprite (10,2,2,9), (10,26,2,6), glyphs at (7,16)/(12,16));
  // the `number` param suppresses them for prop renders.
  push(-0.09, 0.09, 0.63, 1.44, 0.6, 0.615, stripe);
  push(-0.09, 0.09, -1.26, -0.72, 0.6, 0.615, stripe);
  if (number) parts.push(...glyph('2', X(7), Z(16), 0.6, stripe), ...glyph('7', X(12), Z(16), 0.6, stripe));

  // Glass: windshield, rear window, side strips (sprite y 7..11, 25..28, 12..22). Taller than the
  // stripes so it wins where they overlap.
  push(-0.54, 0.54, 0.63, 0.99, 0.6, 0.64, WINDOW);
  push(-0.54, 0.54, -0.9, -0.63, 0.6, 0.64, WINDOW);
  both(0.54, 0.63, -0.36, 0.54, 0.6, 0.62, WINDOW);

  // Head and tail lights.
  both(0.36, 0.54, 1.44, 1.53, 0.6, 0.62, HEADLIGHT);
  both(0.36, 0.63, -1.62, -1.44, 0.44, 0.47, TAIL);
  parts.push(...mirrors());

  // Kit-standard rubber (user request 2026-12-10): the old racer stance rode
  // at Blaze-front size (r 0.25 pushed out to x 0.96) and read small against
  // the body. The shared carkit tyre at the shared track sits flush with the
  // 22 px rim, so the bake stops squashing the body sideways and the grey axle
  // shafts still peek out in the track gap.
  parts.push(...axles(0.99, -0.54));

  const root = new THREE.Group();
  root.name = 'comet';
  // Surface grunge: world-space UVs keep the tile real-world sized
  // across every merged part; the map multiplies over the vertex colours.
  const mat = paintMaterial(texture ? { map: grunge({ seed: 11, grain: 0.10, blotch: 0.10, rust: 0 }) } : {});
  const shellGeo = merge(parts);
  const shell = new THREE.Mesh(texture ? worldUV(shellGeo, 0.5) : shellGeo, mat);
  shell.name = 'shell';
  root.add(shell);
  for (const g of wheels(mat, 0.99, -0.54)) root.add(g);
  return root;
}

export const clips = { wheels: wheelClip() };