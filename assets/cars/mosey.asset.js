// Mosey — the balanced sedan (js/cars.js ROSTER; sprite 'sedan' in js/textures.js drawCarShape).
// Rebuilt as a 3D block model on the sprite grid (see carkit.js): 22 x 36 px, 1 px = 0.09 m, nose at +Z.
// Softer volumes than the other cars, to match the rounded sprite; `body` is a param so the ai_mosey
// traffic variant (#6b8a9a) can reuse this asset.
import * as THREE from 'three';
import { X, Z, OUTLINE, WINDOW, HEADLIGHT, TAIL, slab, rbox, merge, paintMaterial, mirrors, wheels, axles, wheelClip, glyph, worldUV, grunge } from './carkit.js';

export const asset = {
  format: 1,
  type: 'vehicle',
  name: 'Mosey',
  tags: ['lightning-racer', 'car', 'sedan'],
  budget: { triangles: 4000, materials: 2, texture: 512 },
};

export const params = {
  body: { type: 'color', default: '#3d5d6b', label: 'Body' },
  number: { type: 'boolean', default: true, label: 'Roof number' },
  texture: { type: 'boolean', default: true, label: 'Surface grunge' },
};

export default function build({ body, number = true, texture = true }) {
  const stripe = '#e8e2d4';
  const parts = [];
  const push = (x0, x1, z0, z1, y0, y1, c) => parts.push(slab(x0, x1, z0, z1, y0, y1, c));
  const both = (x0, x1, z0, z1, y0, y1, c) => {
    push(-x1, -x0, z0, z1, y0, y1, c);
    push(x0, x1, z0, z1, y0, y1, c);
  };

  // Dark outline slab, stepped like the sprite (nose and tail 14 px wide, the middle 18).
  push(-0.63, 0.63, 1.35, 1.62, 0.2, 0.42, OUTLINE);
  push(-0.81, 0.81, -1.35, 1.35, 0.2, 0.42, OUTLINE);
  push(-0.63, 0.63, -1.62, -1.35, 0.2, 0.42, OUTLINE);

  // Rounded nose, cabin/body and boot (sprite body fill (5,1,12,34), (3,4,16,28), (3,9,16,18)).
  parts.push(
    rbox(-0.54, 0.54, 0.28, 0.74, 1.44, 1.62, 0.06, body),
    rbox(-0.72, 0.72, 0.26, 0.78, -1.35, 1.44, 0.06, body),
    rbox(-0.54, 0.54, 0.28, 0.74, -1.62, -1.35, 0.06, body),
  );

  // Bonnet and boot stripes with their 1 px caps (sprite (10,2,2,6), (9,2,4,1), (9,34,4,1)).
  push(-0.09, 0.09, 0.9, 1.44, 0.78, 0.8, stripe);
  push(-0.18, 0.18, 1.5, 1.55, 0.74, 0.76, stripe);
  push(-0.18, 0.18, -1.55, -1.5, 0.74, 0.76, stripe);

  // Glass: windscreen, rear window, side strips (sprite y 8..13, 24..28, 14..22).
  push(-0.54, 0.54, 0.45, 0.9, 0.78, 0.82, WINDOW);
  push(-0.54, 0.54, -0.81, -0.54, 0.78, 0.82, WINDOW);
  both(0.54, 0.63, -0.36, 0.36, 0.78, 0.8, WINDOW);

  // #21 on the roof between the windscreen and the rear window (sprite (7,16)/(12,16)).
  if (number) parts.push(...glyph('2', X(7), Z(16), 0.78, stripe), ...glyph('1', X(12), Z(16), 0.78, stripe));

  // Headlights on the nose, taillights on the boot.
  both(0.3, 0.48, 1.48, 1.55, 0.74, 0.76, HEADLIGHT);
  both(0.3, 0.48, -1.55, -1.48, 0.74, 0.76, TAIL);
  parts.push(...mirrors());

  // Kit-standard rubber (user request 2026-12-10): the sedan's small tucked
  // wheels (r 0.25 at x 0.96) read small against the body; the shared carkit
  // tyre at the shared track sits flush with the 22 px rim, so the bake stops
  // squashing the body sideways and the axles keep peeking out behind the rims.
  parts.push(...axles(0.99, -0.54));

  const root = new THREE.Group();
  root.name = 'mosey';
  // Surface grunge: world-space UVs keep the tile real-world sized
  // across every merged part; the map multiplies over the vertex colours.
  const mat = paintMaterial(texture ? { map: grunge({ seed: 55, grain: 0.10, blotch: 0.14, rust: 0.20 }) } : {});
  const shellGeo = merge(parts);
  const shell = new THREE.Mesh(texture ? worldUV(shellGeo, 0.5) : shellGeo, mat);
  shell.name = 'shell';
  root.add(shell);
  for (const g of wheels(mat, 0.99, -0.54)) root.add(g);
  return root;
}

export const clips = { wheels: wheelClip() };