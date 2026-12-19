// Boulder — the slow, tough pickup (js/cars.js ROSTER; sprite 'pickup' in js/textures.js drawCarShape).
// Rebuilt as a 3D block model on the sprite grid (see carkit.js): 22 x 36 px, 1 px = 0.09 m, nose at +Z.
// Colours follow the car_boulder palette; `body` is a param so the ai_boulder traffic variant (#d4c4a4)
// can reuse this asset.
import * as THREE from 'three';
import { X, Z, OUTLINE, WINDOW, HEADLIGHT, TAIL, slab, merge, paintMaterial, mirrors, wheels, axles, wheelClip, glyph, worldUV, grunge } from './carkit.js';

export const asset = {
  format: 1,
  type: 'vehicle',
  name: 'Boulder',
  tags: ['lightning-racer', 'car', 'pickup'],
  budget: { triangles: 3000, materials: 2, texture: 512 },
};

export const params = {
  body: { type: 'color', default: '#c8a878', label: 'Body' },
  number: { type: 'boolean', default: true, label: 'Roof number' },
  texture: { type: 'boolean', default: true, label: 'Surface grunge' },
};

const BED = '#4a3327'; // bed interior, from the sprite

export default function build({ body, number = true, texture = true }) {
  const stripe = '#5d4030';
  const parts = [];
  const push = (x0, x1, z0, z1, y0, y1, c) => parts.push(slab(x0, x1, z0, z1, y0, y1, c));
  const both = (x0, x1, z0, z1, y0, y1, c) => {
    push(-x1, -x0, z0, z1, y0, y1, c);
    push(x0, x1, z0, z1, y0, y1, c);
  };

  // Dark outline slab: nose 16 px wide, 18 px from y 3 back (sprite rects (3,0,16,36), (2,3,18,30)).
  push(-0.72, 0.72, 1.35, 1.62, 0.2, 0.44, OUTLINE);
  push(-0.81, 0.81, -1.35, 1.35, 0.2, 0.44, OUTLINE);
  push(-0.72, 0.72, -1.62, -1.35, 0.2, 0.44, OUTLINE);

  // Cab (sprite body fill (4,1,14,34) and (3,4,16,28)): windscreen to the bed divider at y 19.
  push(-0.63, 0.63, 1.35, 1.53, 0.26, 0.8, body);
  push(-0.72, 0.72, -0.09, 1.35, 0.26, 0.8, body);
  push(-0.63, 0.63, -0.27, -0.09, 0.3, 0.86, OUTLINE); // cab back / bed front wall (sprite (4,19,14,2))

  // Open cargo bed: floor, dark side walls, body-coloured tailgate, two slats (sprite y 21..32).
  push(-0.72, 0.72, -1.26, -0.27, 0.3, 0.4, BED);
  both(0.72, 0.81, -1.26, -0.27, 0.3, 0.66, OUTLINE);
  push(-0.72, 0.72, -1.44, -1.26, 0.3, 0.66, body);
  both(0.45, 0.54, -1.08, -0.45, 0.4, 0.44, stripe);

  // Windscreen, side windows and the bonnet stripe (sprite y 7..11, 12..18, 2..7).
  push(-0.54, 0.54, 0.63, 0.99, 0.8, 0.84, WINDOW);
  both(0.54, 0.63, 0.0, 0.54, 0.8, 0.82, WINDOW);
  push(-0.09, 0.09, 0.99, 1.44, 0.8, 0.82, stripe);

  // #8 on the cab roof between the windscreen and the bed divider (sprite (9,12)).
  if (number) parts.push(...glyph('8', X(9), Z(12), 0.8, stripe));

  // Headlights on the bonnet, taillights on the rear deck behind the tailgate.
  both(0.36, 0.63, 1.44, 1.53, 0.8, 0.82, HEADLIGHT);
  both(0.36, 0.72, -1.62, -1.44, 0.44, 0.47, TAIL);
  parts.push(...mirrors());

  // Pickup stance: tall chunky tyres all round on a wide track, axle shafts
  // reading through the gap between the bed sides and the rubber.
  const stance = { x: 0.97, front: { r: 0.32, w: 0.18 }, rear: { r: 0.32, w: 0.18 } };
  parts.push(...axles(0.99, -0.54, stance));

  const root = new THREE.Group();
  root.name = 'boulder';
  // Surface grunge: world-space UVs keep the tile real-world sized
  // across every merged part; the map multiplies over the vertex colours.
  const mat = paintMaterial(texture ? { map: grunge({ seed: 8, grain: 0.10, blotch: 0.16, rust: 0.55 }) } : {});
  const shellGeo = merge(parts);
  const shell = new THREE.Mesh(texture ? worldUV(shellGeo, 0.5) : shellGeo, mat);
  shell.name = 'shell';
  root.add(shell);
  for (const g of wheels(mat, 0.99, -0.54, stance)) root.add(g);
  return root;
}

export const clips = { wheels: wheelClip() };