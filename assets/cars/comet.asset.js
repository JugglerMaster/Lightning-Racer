// Comet — the fast, fragile racer (js/cars.js ROSTER). 3D block model on the
// sprite grid (see carkit.js): 22 x 36 px, 1 px = 0.09 m, nose at +Z. Cars v2
// depth model (review verdict 2026-12-19):
//   - body / trim / accent colour params (one model renders every scheme)
//   - bevelled body sections (rbox) + rim shading on the flat tops (crown)
//   - panel-gap seams at the section breaks, dark hood vents flanking the stripe
//   - ducktail wing in trim with accent end plates
//   - twin exhausts with accent tips under the wing, glinting glass
//   - treaded tyres (carkit treadTire) instead of plain cylinders
// The AI traffic schemes bake from the colour params (random per game — see
// tools/bake-car-sprites.mjs and server.py's _AI_SCHEME_KEYS).
import * as THREE from 'three';
import { X, Z, OUTLINE, WINDOW, HEADLIGHT, TAIL, slab, rbox, merge, paintMaterial, mirrors, wheels, axles, wheelClip, glyph, crown, gap, exhaust, glint, tint, worldUV, grunge } from './carkit.js';

export const asset = {
  format: 1,
  type: 'vehicle',
  name: 'Comet',
  tags: ['lightning-racer', 'car', 'racer'],
  budget: { triangles: 3000, materials: 2, texture: 512 },
};

export const params = {
  body: { type: 'color', default: '#d43f2f', label: 'Body' },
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

  // Sprite silhouette: a 14 px nose widening to 18 px, tapering to the tail. The dark slab is the
  // 1 px outline; the body sits 0.09 m inside it (1 px) so the rim reads from above. Review v2:
  // the body sections are bevelled (rbox) so their edges catch the light.
  const sections = [
    [1.62, 1.35, 0.63, 0.54], // nose tip (sprite y 0..3)
    [1.35, 0.99, 0.72, 0.63], // y 3..7
    [0.99, -0.99, 0.81, 0.72], // widest (y 7..29)
    [-0.99, -1.44, 0.63, 0.54], // tail (y 29..35; slab runs on to -1.62 for the taillights)
  ];
  for (const [z0, z1, half, bodyHalf] of sections) {
    push(-half, half, z1, z0, 0.2, 0.44, OUTLINE);
    parts.push(rbox(-bodyHalf, bodyHalf, 0.26, 0.6, z1, z0, 0.03, body));
    // Rim shading along both outer edges of the top face: reads as curvature.
    crown(parts, -bodyHalf, bodyHalf, z1, z0, 0.6, body);
  }
  push(-0.63, 0.63, -1.35, -1.62, 0.2, 0.44, OUTLINE); // tail slab, behind the body

  // Panel-gap seams at the two section breaks (sized to the narrower side).
  gap(parts, -0.72, 0.72, 0.99, 0.6);
  gap(parts, -0.63, 0.63, -0.99, 0.6);

  // Rear wing on two posts (sprite y 29..33) — review v2: trim-coloured
  // ducktail with accent end plates instead of one body colour.
  push(-0.81, 0.81, -1.17, -1.35, 0.56, 0.68, OUTLINE);
  push(-0.72, 0.72, -1.17, -1.35, 0.66, 0.72, trim);
  both(0.72, 0.81, -1.14, -1.38, 0.58, 0.76, accent);
  both(0.09, 0.27, -1.08, -1.17, 0.3, 0.6, OUTLINE);

  // Twin exhausts with accent tips, tucked under the wing at the rear corners.
  exhaust(parts, 0.72, -1.55, -1.35, 0.5, '#3a3a3a', accent);

  // Centre stripes and the #27 roof glyphs (sprite (10,2,2,9), (10,26,2,6));
  // the `number` param suppresses them for prop renders.
  push(-0.09, 0.09, 0.63, 1.44, 0.6, 0.615, trim);
  push(-0.09, 0.09, -1.26, -0.72, 0.6, 0.615, trim);
  if (number) parts.push(...glyph('2', X(7), Z(16), 0.6, trim), ...glyph('7', X(12), Z(16), 0.6, trim));

  // Hood vents flanking the stripe (review v2): darker recessed-looking slots.
  both(0.18, 0.36, 1.08, 1.26, 0.6, 0.645, tint(body, -0.25));

  // Glass: windshield, rear window, side strips (sprite y 7..11, 25..28, 12..22). Taller than the
  // stripes so it wins where they overlap. Review v2: a glint strip on the glass.
  push(-0.54, 0.54, 0.63, 0.99, 0.6, 0.64, WINDOW);
  push(-0.54, 0.54, -0.9, -0.63, 0.6, 0.64, WINDOW);
  both(0.54, 0.63, -0.36, 0.54, 0.6, 0.62, WINDOW);
  glint(parts, -0.54, 0.54, 0.63, 0.99, 0.64);
  both(0.54, 0.63, -0.36, 0.54, 0.62, 0.632, tint(WINDOW, 0.25));

  // Head and tail lights.
  both(0.36, 0.54, 1.44, 1.53, 0.6, 0.62, HEADLIGHT);
  both(0.36, 0.63, -1.62, -1.44, 0.44, 0.47, TAIL);
  parts.push(...mirrors());

  // Kit-standard rubber on the shared track, review v2 with tread lugs.
  parts.push(...axles(0.99, -0.54));

  const root = new THREE.Group();
  root.name = 'comet';
  // Review v2 surface grunge: world-space UVs keep the tile real-world sized
  // across every merged part; the map multiplies over the vertex colours.
  const mat = paintMaterial(texture ? { map: grunge({ seed: 11, grain: 0.10, blotch: 0.10, rust: 0 }) } : {});
  const shellGeo = merge(parts);
  const shell = new THREE.Mesh(texture ? worldUV(shellGeo, 0.5) : shellGeo, mat);
  shell.name = 'shell';
  root.add(shell);
  for (const g of wheels(mat, 0.99, -0.54, { tread: 8 })) root.add(g);
  return root;
}

export const clips = { wheels: wheelClip() };
