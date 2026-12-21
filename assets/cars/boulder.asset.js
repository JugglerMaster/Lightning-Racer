// Boulder - the slow, tough pickup (js/cars.js ROSTER). 3D block model on the
// sprite grid (see carkit.js): 22 x 36 px, 1 px = 0.09 m, nose at +Z. Cars v2
// depth model (review verdict 2026-12-19):
//   - body / trim / accent colour params (one model renders every scheme)
//   - bevelled cab (rbox) + rim shading on the cab and tailgate tops (crown)
//   - trim-coloured bed walls and slats, panel-gap seam at the bed divider
//   - spare tyre strapped flat in the bed (carkit spareFlat)
//   - roll bar behind the cab, trim fender flares over the wheels
//   - treaded (mud-terrain) tyres, glinting windscreen
// No roof rack: the cab roof carries the #8 and a rack would cover it.
// The AI traffic schemes bake from the colour params (random per game — see
// tools/bake-car-sprites.mjs and server.py's _AI_SCHEME_KEYS).
import * as THREE from 'three';
import { X, Z, OUTLINE, WINDOW, HEADLIGHT, TAIL, slab, rbox, merge, paintMaterial, mirrors, wheels, axles, wheelClip, glyph, crown, gap, flares, spareFlat, rollBar, glint, worldUV, grunge } from './carkit.js';

export const asset = {
  format: 1,
  type: 'vehicle',
  name: 'Boulder',
  tags: ['lightning-racer', 'car', 'pickup'],
  budget: { triangles: 4000, materials: 2, texture: 512 },
};

export const params = {
  body: { type: 'color', default: '#c8a878', label: 'Body' },
  trim: { type: 'color', default: '#5d4030', label: 'Trim' },
  accent: { type: 'color', default: '#8a8a8a', label: 'Accent' },
  number: { type: 'boolean', default: true, label: 'Roof number' },
  texture: { type: 'boolean', default: true, label: 'Surface grunge' },
};

const BED = '#4a3327'; // bed interior, from the sprite

export default function build({ body, trim, accent, number = true, texture = false }) {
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
  // Review v2: bevelled cab so the edges catch the light.
  push(-0.63, 0.63, 1.35, 1.53, 0.26, 0.8, body);
  parts.push(rbox(-0.72, 0.72, 0.26, 0.8, -0.09, 1.35, 0.03, body));
  crown(parts, -0.72, 0.72, -0.09, 1.35, 0.8, body);
  push(-0.63, 0.63, -0.27, -0.09, 0.3, 0.86, OUTLINE); // cab back / bed front wall (sprite (4,19,14,2))

  // Panel-gap seam across the cab top at the bed divider.
  gap(parts, -0.72, 0.72, -0.06, 0.8);

  // Open cargo bed: floor, trim-coloured side walls with a dark top rim, body-coloured
  // tailgate, two slats (sprite y 21..32).
  push(-0.72, 0.72, -1.26, -0.27, 0.3, 0.4, BED);
  both(0.72, 0.81, -1.26, -0.27, 0.3, 0.66, trim);
  both(0.75, 0.81, -1.26, -0.27, 0.64, 0.665, OUTLINE);
  push(-0.72, 0.72, -1.44, -1.26, 0.3, 0.66, body);
  crown(parts, -0.72, 0.72, -1.44, -1.26, 0.66, body);
  both(0.45, 0.54, -1.08, -0.45, 0.4, 0.44, trim);

  // Spare tyre strapped flat in the bed (review v2): reads as a wheel from above.
  spareFlat(parts, 0, -0.75, 0.4, { r: 0.3, strap: accent });

  // Roll bar across the bed entry, behind the cab wall.
  rollBar(parts, -0.18, 0.86, 0.63, OUTLINE);

  // Trim fender flares hugging the wheel openings.
  flares(parts, { color: trim, x: 0.97, zFront: 0.99, zRear: -0.54, y: 0.62 });

  // Windscreen, side windows and the bonnet stripe (sprite y 7..11, 12..18, 2..7).
  push(-0.54, 0.54, 0.63, 0.99, 0.8, 0.84, WINDOW);
  both(0.54, 0.63, 0.0, 0.54, 0.8, 0.82, WINDOW);
  glint(parts, -0.54, 0.54, 0.63, 0.99, 0.84);
  push(-0.09, 0.09, 0.99, 1.44, 0.8, 0.82, trim);

  // #8 on the cab roof between the windscreen and the bed divider (sprite (9,12)).
  if (number) parts.push(...glyph('8', X(9), Z(12), 0.8, trim));

  // Headlights on the bonnet, taillights on the rear deck behind the tailgate.
  both(0.36, 0.63, 1.44, 1.53, 0.8, 0.82, HEADLIGHT);
  both(0.36, 0.72, -1.62, -1.44, 0.44, 0.47, TAIL);
  parts.push(...mirrors());

  // Pickup stance: tall chunky tyres all round on a wide track, axle shafts
  // reading through the gap between the bed sides and the rubber. Review v2:
  // mud-terrain tread.
  const stance = { x: 0.97, front: { r: 0.32, w: 0.18 }, rear: { r: 0.32, w: 0.18 }, tread: 10 };
  parts.push(...axles(0.99, -0.54, stance));

  const root = new THREE.Group();
  root.name = 'boulder';
  // Review v2 surface grunge: world-space UVs keep the tile real-world sized
  // across every merged part; the map multiplies over the vertex colours.
  const mat = paintMaterial(texture ? { map: grunge({ seed: 8, rust: 0.55 }) } : {});
  const shellGeo = merge(parts);
  const shell = new THREE.Mesh(texture ? worldUV(shellGeo, 0.5) : shellGeo, mat);
  shell.name = 'shell';
  root.add(shell);
  for (const g of wheels(mat, 0.99, -0.54, stance)) root.add(g);
  return root;
}

export const clips = { wheels: wheelClip() };
