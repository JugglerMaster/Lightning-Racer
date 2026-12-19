// Blaze — the flying orange hot rod (js/cars.js ROSTER; PLAN.md §9). Sprite
// 'hotrod' in js/textures.js drawCarShape: long flat hood with a blower,
// chopped roof, side exhausts, wide rear slicks and #88 on the roof. Rebuilt
// as a 3D block model on the sprite grid (see carkit.js): 1 px = 0.09 m,
// nose at +Z. The body is HALF WIDTH (user request 2026-12-09): every x
// extent is halved so the car reads ~11 px across instead of 22 -- a narrow
// dragster stance that leaves room for the FLIGHT wings to span past it.
// Bakes on its own 11 x 36 grid (tools/bake-car-sprites.mjs). Colours follow
// the car_blaze palette; `body` is a param so traffic variants could reuse
// this asset.
import * as THREE from 'three';
import { S, Z, OUTLINE, WINDOW, HEADLIGHT, TAIL, TIRE, WHEEL_R, WHEEL_W, slab, merge, paintMaterial, wheelClip, treadTire, glyph, worldUV, grunge } from './carkit.js';

export const asset = {
  format: 1,
  type: 'vehicle',
  name: 'Blaze',
  tags: ['lightning-racer', 'car', 'hotrod'],
  budget: { triangles: 3000, materials: 2, texture: 512 },
};

export const params = {
  body: { type: 'color', default: '#e8641f', label: 'Body' },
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

  // Sprite silhouette: HALF the racer family's footprint — 11 px across
  // instead of 22 (user request 2026-12-09). The narrow dragster stance is
  // what gives the FLIGHT wings room to span past the body line.
  const sections = [
    [1.62, 1.35, 0.315, 0.27], // nose tip (sprite y 0..3)
    [1.35, 0.99, 0.36, 0.315], // y 3..7
    [0.99, -0.99, 0.405, 0.36], // widest (y 7..29)
    [-0.99, -1.44, 0.315, 0.27], // tail (y 29..35; slab runs on to -1.62 for the taillights)
  ];
  for (const [z0, z1, half, bodyHalf] of sections) {
    push(-half, half, z1, z0, 0.2, 0.44, OUTLINE);
    push(-bodyHalf, bodyHalf, z1, z0, 0.26, 0.6, body);
  }
  push(-0.315, 0.315, -1.35, -1.62, 0.2, 0.44, OUTLINE); // tail slab, behind the body
  // no rear wing: the chopped hot rod tail ends at the slab

  // Hood blower (sprite (4,5,3,4) + roller lid (4,4,3,2)): a dark slab punched
  // through the hood with a bright lid poking forward of it
  push(-0.135, 0.135, 0.81, 1.17, 0.6, 0.72, OUTLINE);
  push(-0.135, 0.135, 1.08, 1.26, 0.72, 0.78, '#6a6a6a');

  // Long centre stripe, nose to tail (sprite (5,2,1,31)), then the #88 roof
  // glyphs (sprite (2,16)/(6,16)); the `number` param suppresses them for
  // prop renders
  push(-0.045, 0.045, -1.35, 1.44, 0.6, 0.615, stripe);
  if (number) parts.push(...glyph('8', -3.5 * S, Z(16), 0.6, stripe), ...glyph('8', 0.5 * S, Z(16), 0.6, stripe));

  // Glass: one tiny chopped windscreen (sprite (3,11,5,3)) — no rear window,
  // no side strips: the roof is a low slab and the body shows through
  push(-0.225, 0.225, 0.36, 0.63, 0.6, 0.64, WINDOW);

  // Side exhausts: chrome pipes running down both flanks (sprite (1,15,1,7) /
  // (9,15,1,7)), flush with the outline rim
  both(0.36, 0.405, -0.36, 0.27, 0.34, 0.46, '#b8b8b8');

  // Head and tail lights.
  both(0.18, 0.27, 1.44, 1.53, 0.6, 0.62, HEADLIGHT);
  both(0.18, 0.315, -1.62, -1.44, 0.44, 0.47, TAIL);
  // Wing mirrors (sprite py 13..15) — carkit's mirrors() is 22-grid, so the
  // half-width pair is inlined: flush with the outline rim, py 13..15
  parts.push(slab(-0.45, -0.405, Z(15), Z(13), 0.46, 0.56, OUTLINE));
  parts.push(slab(0.405, 0.45, Z(15), Z(13), 0.46, 0.56, OUTLINE));

  const root = new THREE.Group();
  root.name = 'blaze';
  // Surface grunge: world-space UVs keep the tile real-world sized
  // across every merged part; the map multiplies over the vertex colours.
  const mat = paintMaterial(texture ? { map: grunge({ seed: 44, grain: 0.14, blotch: 0.18, rust: 0.10 }) } : {});
  const shellGeo = merge(parts);
  const shell = new THREE.Mesh(texture ? worldUV(shellGeo, 0.5) : shellGeo, mat);
  shell.name = 'shell';
  root.add(shell);
  // Wheels (user request 2026-12-10): textured tread on all four, rears
  // massively upsized. Built by hand rather than via carkit's wheels() so the
  // rears can run their own rubber; group names match what wheelClip spins.
  // The grid is the limit: the bake crops to content bounds, so anything past
  // the 11 px rim squashes the whole car -- rears are as wide as fits with a
  // 1 px centreline gap (5 px each, outer edges flush with the rim; the roof
  // stripe shows through the gap), ~2x the front radius, and the fronts shrink
  // to 0.8x for the dragster stance. The rear axle slides back (py 24 -> 27)
  // so the 13 px slicks fit between the #88 roof glyphs (py 16..20) and the
  // taillights (py 34..36) with half a pixel to spare; the fronts stay at the
  // shared axle. No axle shafts: at half width the tyres tuck flush to the
  // body edge with no track gap to bridge.
  // The bake is an orthographic top-down view and the tallest geometry wins
  // each pixel: at full radius the slicks crown 1.17 m over the 0.6 m body and
  // paint the whole rear over it (user report 2026-12-10), so the rears are
  // squashed in Y only -- top-down footprint, tread rows and rolling length
  // keep their size, but the body now wins the overlap and the tyres read as
  // starting at the body edge. The game ships baked sprites and never spins
  // the wheel clip, so the squat profile cannot wobble anywhere.
  const REAR_SQUASH = 0.47; // crown 1.1655 * 0.47 = 0.55 m, under the 0.6 m body top
  for (const [name, x, z, r, w, lugs, squash] of [
    ['wheel-fl', -0.405, 0.99, WHEEL_R * 0.8, WHEEL_W * 0.8, 6, 1],
    ['wheel-fr', 0.405, 0.99, WHEEL_R * 0.8, WHEEL_W * 0.8, 6, 1],
    ['wheel-rl', -0.27, -0.81, WHEEL_R * 1.85, WHEEL_W * 2.5, 8, REAR_SQUASH],
    ['wheel-rr', 0.27, -0.81, WHEEL_R * 1.85, WHEEL_W * 2.5, 8, REAR_SQUASH],
  ]) {
    const group = new THREE.Group();
    group.name = name;
    const geo = treadTire(TIRE, r, w, lugs);
    if (squash !== 1) geo.scale(1, squash, 1);
    geo.computeBoundingBox();
    group.position.set(x, -geo.boundingBox.min.y, z); // the tyre's flat bottom rests on y = 0
    const m = new THREE.Mesh(geo, mat);
    m.name = `${name}-tire`;
    group.add(m);
    root.add(group);
  }
  return root;
}

export const clips = { wheels: wheelClip() };
