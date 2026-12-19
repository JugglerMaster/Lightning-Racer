// Ridge — the boxy off-roader that owns the sand (js/cars.js ROSTER; sprite 'jeep' in js/textures.js
// drawCarShape). Rebuilt as a 3D block model on the sprite grid (see carkit.js): 22 x 36 px,
// 1 px = 0.09 m, nose at +Z. `body` is a param so the ai_ridge traffic variant (#4a6b3d) can reuse it.
import * as THREE from 'three';
import { X, Z, OUTLINE, WINDOW, TIRE, HEADLIGHT, TAIL, slab, merge, paint, paintMaterial, mirrors, wheels, axles, wheelClip, glyph, worldUV, grunge } from './carkit.js';

export const asset = {
  format: 1,
  type: 'vehicle',
  name: 'Ridge',
  tags: ['lightning-racer', 'car', 'jeep'],
  budget: { triangles: 4000, materials: 2, texture: 512 },
};

export const params = {
  body: { type: 'color', default: '#3d7a3d', label: 'Body' },
  number: { type: 'boolean', default: true, label: 'Roof number' },
  texture: { type: 'boolean', default: true, label: 'Surface grunge' },
};

export default function build({ body, number = true, texture = true }) {
  const stripe = '#5d4030';
  const parts = [];
  const push = (x0, x1, z0, z1, y0, y1, c) => parts.push(slab(x0, x1, z0, z1, y0, y1, c));
  const both = (x0, x1, z0, z1, y0, y1, c) => {
    push(-x1, -x0, z0, z1, y0, y1, c);
    push(x0, x1, z0, z1, y0, y1, c);
  };

  // One boxy body on the dark outline slab (sprite (2,0,18,36) outline, (3,1,16,34) fill).
  push(-0.81, 0.81, -1.62, 1.62, 0.2, 0.44, OUTLINE);
  push(-0.72, 0.72, -1.44, 1.53, 0.26, 0.86, body);

  // Bonnet stripe, windscreen and rear window (sprite y 2..6, 6..10, 25..27).
  push(-0.09, 0.09, 1.08, 1.44, 0.86, 0.88, stripe);
  push(-0.63, 0.63, 0.72, 1.08, 0.86, 0.9, WINDOW);
  push(-0.63, 0.63, -0.81, -0.63, 0.86, 0.9, WINDOW);

  // Roof rack: two side rails and four cross bars (sprite y 9..26, bars at y 10, 14, 18, 22).
  both(0.72, 0.81, -0.45, 0.81, 0.86, 0.94, OUTLINE);
  for (const [z0, z1] of [[0.63, 0.72], [0.27, 0.36], [-0.09, 0.0], [-0.45, -0.36]]) push(-0.72, 0.72, z0, z1, 0.86, 0.9, OUTLINE);

  // #13 stencilled over the roof rack (sprite (7,16)/(12,16)); the bars show
  // through the glyph gaps. Cream, not the brown stripe: too dark on green.
  if (number) parts.push(...glyph('1', X(7), Z(16), 0.9, HEADLIGHT), ...glyph('3', X(12), Z(16), 0.9, HEADLIGHT));

  // Spare tire on the tailgate (sprite y 29..36): mounted VERTICALLY against
  // the tailgate like a real off-roader's, so from above it reads as a tread
  // strip poking out behind the body -- not a flat disc lying on the deck.
  push(-0.3, 0.3, -1.62, -1.44, 0.44, 0.88, OUTLINE);
  parts.push(
    paint(new THREE.CylinderGeometry(0.27, 0.27, 0.16, 16).rotateX(Math.PI / 2).translate(0, 0.55, -1.7), TIRE),
  );

  // Headlights, taillights, mirrors.
  both(0.36, 0.63, 1.44, 1.53, 0.86, 0.88, HEADLIGHT);
  both(0.45, 0.72, -1.62, -1.44, 0.44, 0.47, TAIL);
  parts.push(...mirrors());

  // Off-road stance: tall wide tyres on the widest track of the roster, axle
  // shafts reading through the gap between the boxy rims and the rubber.
  const stance = { x: 0.99, front: { r: 0.37, w: 0.2 }, rear: { r: 0.37, w: 0.2 } };
  parts.push(...axles(1.08, -0.45, stance));

  const root = new THREE.Group();
  root.name = 'ridge';
  // Surface grunge: world-space UVs keep the tile real-world sized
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