// Mosey - the balanced sedan (js/cars.js ROSTER). 3D block model on the
// sprite grid (see carkit.js): 22 x 36 px, 1 px = 0.09 m, nose at +Z. Cars v2
// depth model (review verdict 2026-12-19):
//   - body / trim / accent colour params (one model renders every scheme)
//   - rim shading on the rounded tops (crown) + panel-gap seams
//   - trim running boards between the wheels
//   - low roll hoop behind the cabin, glinting glass, treaded road tyres
// No rear spare (the sedan's boot is too shallow for a readable one) and the
// roll bar is a low hoop rather than a full cage, to keep the sedan silhouette.
// The AI traffic schemes bake from the colour params (random per game — see
// tools/bake-car-sprites.mjs and server.py's _AI_SCHEME_KEYS).
import * as THREE from 'three';
import { X, Z, OUTLINE, WINDOW, HEADLIGHT, TAIL, slab, rbox, merge, paintMaterial, mirrors, wheels, axles, wheelClip, glyph, crown, gap, rollBar, glint, worldUV, grunge } from './carkit.js';

export const asset = {
  format: 1,
  type: 'vehicle',
  name: 'Mosey',
  tags: ['lightning-racer', 'car', 'sedan'],
  budget: { triangles: 4000, materials: 2, texture: 512 },
};

export const params = {
  body: { type: 'color', default: '#3d5d6b', label: 'Body' },
  trim: { type: 'color', default: '#e8e2d4', label: 'Trim' },
  accent: { type: 'color', default: '#8a8a8a', label: 'Accent' },
  number: { type: 'boolean', default: true, label: 'Roof number' },
  texture: { type: 'boolean', default: true, label: 'Surface grunge' },
};

export default function build({ body, trim, accent, number = true, texture = false }) {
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

  // Review v2: rim shading on all three top faces so the rounded volumes read
  // as curvature, and panel-gap seams where nose / boot meet the cabin.
  crown(parts, -0.54, 0.54, 1.44, 1.62, 0.74, body);
  crown(parts, -0.72, 0.72, -1.35, 1.44, 0.78, body);
  crown(parts, -0.54, 0.54, -1.62, -1.35, 0.74, body);
  gap(parts, -0.54, 0.54, 1.41, 0.78);
  gap(parts, -0.54, 0.54, -1.31, 0.78);

  // Trim running boards between the wheels, tucked under the body edge.
  both(0.63, 0.72, -0.6, 0.6, 0.24, 0.36, trim);

  // Bonnet and boot stripes with their 1 px caps (sprite (10,2,2,6), (9,2,4,1), (9,34,4,1)).
  push(-0.09, 0.09, 0.9, 1.44, 0.78, 0.8, trim);
  push(-0.18, 0.18, 1.5, 1.55, 0.74, 0.76, trim);
  push(-0.18, 0.18, -1.55, -1.5, 0.74, 0.76, trim);

  // Glass: windscreen, rear window, side strips (sprite y 8..13, 24..28, 14..22).
  // Review v2: glint strip on the windscreen.
  push(-0.54, 0.54, 0.45, 0.9, 0.78, 0.82, WINDOW);
  glint(parts, -0.54, 0.54, 0.45, 0.9, 0.82);
  push(-0.54, 0.54, -0.81, -0.54, 0.78, 0.82, WINDOW);
  both(0.54, 0.63, -0.36, 0.36, 0.78, 0.8, WINDOW);

  // #21 on the roof between the windscreen and the rear window (sprite (7,16)/(12,16)).
  if (number) parts.push(...glyph('2', X(7), Z(16), 0.78, trim), ...glyph('1', X(12), Z(16), 0.78, trim));

  // Low roll hoop on the roof, just behind the rear window (review v2).
  rollBar(parts, -0.9, 0.78, 0.54, trim);

  // Headlights on the nose, taillights on the boot.
  both(0.3, 0.48, 1.48, 1.55, 0.74, 0.76, HEADLIGHT);
  both(0.3, 0.48, -1.55, -1.48, 0.74, 0.76, TAIL);
  parts.push(...mirrors());

  // Kit-standard rubber on the shared track; review v2 with tread lugs.
  parts.push(...axles(0.99, -0.54));

  const root = new THREE.Group();
  root.name = 'mosey';
  // Review v2 surface grunge: world-space UVs keep the tile real-world sized
  // across every merged part; the map multiplies over the vertex colours.
  const mat = paintMaterial(texture ? { map: grunge({ seed: 55, grain: 0.10, blotch: 0.14, rust: 0.20 }) } : {});
  const shellGeo = merge(parts);
  const shell = new THREE.Mesh(texture ? worldUV(shellGeo, 0.5) : shellGeo, mat);
  shell.name = 'shell';
  root.add(shell);
  for (const g of wheels(mat, 0.99, -0.54, { tread: 8 })) root.add(g);
  return root;
}

export const clips = { wheels: wheelClip() };
