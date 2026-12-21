// Ridge - the boxy off-roader that owns the sand (js/cars.js ROSTER). 3D block
// model on the sprite grid (see carkit.js): 22 x 36 px, 1 px = 0.09 m, nose at
// +Z. Cars v2 depth model (review verdict 2026-12-19):
//   - body / trim / accent colour params (one model renders every scheme)
//   - lightly bevelled body (rbox, small radius -- the box stays boxy)
//   - rim shading on the top + panel-gap seams at the hood and tailgate breaks
//   - light bar on the front roof-rack bar, roll bar behind the rack
//   - accent tie-down straps on the tailgate spare, trim fender flares
//   - treaded (mud) tyres, 10 lugs
// The AI traffic schemes bake from the colour params (random per game — see
// tools/bake-car-sprites.mjs and server.py's _AI_SCHEME_KEYS).
import * as THREE from 'three';
import { X, Z, OUTLINE, WINDOW, TIRE, HEADLIGHT, TAIL, slab, rbox, merge, paint, paintMaterial, mirrors, wheels, axles, wheelClip, glyph, crown, gap, flares, rollBar, lightBar, glint, worldUV, grunge } from './carkit.js';

export const asset = {
  format: 1,
  type: 'vehicle',
  name: 'Ridge',
  tags: ['lightning-racer', 'car', 'jeep'],
  budget: { triangles: 4000, materials: 2, texture: 512 },
};

export const params = {
  body: { type: 'color', default: '#3d7a3d', label: 'Body' },
  trim: { type: 'color', default: '#5d4030', label: 'Trim' },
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

  // One boxy body on the dark outline slab (sprite (2,0,18,36) outline, (3,1,16,34) fill).
  // Review v2: lightly bevelled so the edges catch light without losing the box.
  push(-0.81, 0.81, -1.62, 1.62, 0.2, 0.44, OUTLINE);
  parts.push(rbox(-0.72, 0.72, 0.26, 0.86, -1.44, 1.53, 0.03, body));

  // Rim shading along both outer edges of the top face.
  crown(parts, -0.72, 0.72, -1.44, 1.53, 0.86, body);

  // Bonnet stripe, windscreen and rear window (sprite y 2..6, 6..10, 25..27).
  push(-0.09, 0.09, 1.08, 1.44, 0.86, 0.88, trim);
  push(-0.63, 0.63, 0.72, 1.08, 0.86, 0.9, WINDOW);
  push(-0.63, 0.63, -0.81, -0.63, 0.86, 0.9, WINDOW);
  glint(parts, -0.63, 0.63, 0.72, 1.08, 0.9);

  // Panel-gap seams across the top at the hood break and behind the rear window
  // (both clear of the roof rack).
  gap(parts, -0.72, 0.72, 1.2, 0.86);
  gap(parts, -0.72, 0.72, -0.9, 0.86);

  // Roof rack: two side rails and four cross bars (sprite y 9..26, bars at y 10, 14, 18, 22).
  both(0.72, 0.81, -0.45, 0.81, 0.86, 0.94, OUTLINE);
  for (const [z0, z1] of [[0.63, 0.72], [0.27, 0.36], [-0.09, 0.0], [-0.45, -0.36]]) push(-0.72, 0.72, z0, z1, 0.86, 0.9, OUTLINE);

  // Review v2: light bar on the front rack bar, roll bar behind the rack.
  lightBar(parts, -0.63, 0.63, 0.675, 0.9, HEADLIGHT, 5);
  rollBar(parts, -0.54, 0.86, 0.72, OUTLINE);

  // #13 stencilled over the roof rack (sprite (7,16)/(12,16)); the bars show
  // through the glyph gaps. Cream, not the trim brown: too dark on green.
  if (number) parts.push(...glyph('1', X(7), Z(16), 0.9, HEADLIGHT), ...glyph('3', X(12), Z(16), 0.9, HEADLIGHT));

  // Spare tire on the tailgate (sprite y 29..36): mounted VERTICALLY against
  // the tailgate like a real off-roader's, so from above it reads as a tread
  // strip poking out behind the body. Review v2: accent tie-down straps.
  push(-0.3, 0.3, -1.62, -1.44, 0.44, 0.88, OUTLINE);
  parts.push(
    paint(new THREE.CylinderGeometry(0.27, 0.27, 0.16, 16).rotateX(Math.PI / 2).translate(0, 0.55, -1.7), TIRE),
  );
  push(-0.28, 0.28, -1.76, -1.72, 0.82, 0.835, accent);
  push(-0.28, 0.28, -1.68, -1.64, 0.82, 0.835, accent);

  // Trim fender flares hugging the wheel openings.
  flares(parts, { color: trim, x: 0.99, zFront: 1.08, zRear: -0.45, y: 0.62 });

  // Headlights, taillights, mirrors.
  both(0.36, 0.63, 1.44, 1.53, 0.86, 0.88, HEADLIGHT);
  both(0.45, 0.72, -1.62, -1.44, 0.44, 0.47, TAIL);
  parts.push(...mirrors());

  // Off-road stance: tall wide tyres on the widest track of the roster, axle
  // shafts reading through the gap between the boxy rims and the rubber.
  // Review v2: mud-terrain tread.
  const stance = { x: 0.99, front: { r: 0.37, w: 0.2 }, rear: { r: 0.37, w: 0.2 }, tread: 10 };
  parts.push(...axles(1.08, -0.45, stance));

  const root = new THREE.Group();
  root.name = 'ridge';
  // Review v2 surface grunge: world-space UVs keep the tile real-world sized
  // across every merged part; the map multiplies over the vertex colours.
  const mat = paintMaterial(texture ? { map: grunge({ seed: 22, grain: 0.12, blotch: 0.20, rust: 0.45 }) } : {});
  const shellGeo = merge(parts);
  const shell = new THREE.Mesh(texture ? worldUV(shellGeo, 0.5) : shellGeo, mat);
  shell.name = 'shell';
  root.add(shell);
  for (const g of wheels(mat, 1.08, -0.45, stance)) root.add(g);
  return root;
}

export const clips = { wheels: wheelClip() };
