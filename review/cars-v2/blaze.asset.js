// Blaze — the flying orange hot rod: REVIEW v2 model, DRAGSTER rebuild.
// Review verdict 2026-12-19: the half-width hot rod "didn't pass" — rebuilt
// from the ground up as a dragster (user request: "make it look like a
// dragster with the big back wheels that are each almost as wide as the car
// body"). Production assets are untouched; this file is review-only.
//
// Silhouette (top-down, nose at +Z, HALF WIDTH: 11 px / 0.99 m grid):
//   - a narrow dragster fuselage: pin-thin snout ahead of the front axle,
//     cockpit pods, a raised exposed engine block behind the cockpit, then a
//     tapering tail running between the slicks
//   - tiny smooth front slicks outboard of the snout (no front fenders)
//   - MASSIVE rear slicks: 1.16 m across and 0.46 m wide each — each wheel is
//     almost as wide as the whole body (max body width 0.48 m) and together
//     they span the full 0.99 m grid, the dragster stance the ask called for
//   - blower scoop + accent lid on the nose, exposed headers hugging both
//     flanks, trim spine, accent #8 on the tail deck
// The half-width grid and the squashed-tyre construction stay: the squash
// (REAR_SQUASH) keeps the tyre crowns under the 0.6 m body top so the body
// wins the top-down overlap where a slick meets the fuselage.
import * as THREE from 'three';
import { S, Z, OUTLINE, WINDOW, HEADLIGHT, TAIL, TIRE, WHEEL_R, WHEEL_W, slab, rbox, merge, paintMaterial, wheelClip, treadTire, tire, glyph, crown, gap, glint, exhaust, worldUV, grunge } from './lib/carkit.js';

export const asset = {
  format: 1,
  type: 'vehicle',
  name: 'Blaze',
  tags: ['lightning-racer', 'car', 'dragster', 'review-v2'],
  budget: { triangles: 3000, materials: 2, texture: 512 },
};

export const params = {
  body: { type: 'color', default: '#e8641f', label: 'Body' },
  trim: { type: 'color', default: '#e8e2d4', label: 'Trim' },
  accent: { type: 'color', default: '#8a8a8a', label: 'Accent' },
  number: { type: 'boolean', default: true, label: 'Tail number' },
  texture: { type: 'boolean', default: true, label: 'Surface grunge' },
};

export default function build({ body, trim, accent, number = true, texture = false }) {
  const parts = [];
  const push = (x0, x1, z0, z1, y0, y1, c) => parts.push(slab(x0, x1, z0, z1, y0, y1, c));
  // The same box mirrored to both sides of the centreline.
  const both = (x0, x1, z0, z1, y0, y1, c) => {
    push(-x1, -x0, z0, z1, y0, y1, c);
    push(x0, x1, z0, z1, y0, y1, c);
  };

  // Fuselage sections: [z0 (tail side), z1 (nose side), outline half, body
  // half]. A dragster beam — never wider than 0.24 m half (0.48 m) so the rear
  // slicks (0.46 m wide) read as "almost as wide as the car body".
  const sections = [
    [1.62, 1.30, 0.135, 0.10],  // pin snout ahead of the front axle
    [1.30, 0.55, 0.175, 0.14],  // snout / blower zone
    [0.55, 0.05, 0.255, 0.21],  // cockpit pods
    [0.05, -0.55, 0.285, 0.24], // engine bay (widest point of the body)
    [-0.55, -1.30, 0.185, 0.15], // tail taper, running between the slicks
  ];
  for (const [z0, z1, half, bodyHalf] of sections) {
    push(-half, half, z1, z0, 0.2, 0.44, OUTLINE);
    parts.push(rbox(-bodyHalf, bodyHalf, 0.26, 0.6, z1, z0, 0.02, body));
    crown(parts, -bodyHalf, bodyHalf, z1, z0, 0.6, body, { rim: 0.05 });
  }
  push(-0.15, 0.15, -1.30, -1.62, 0.2, 0.44, OUTLINE); // tail slab behind the taper
  // no rear wing: a dragster tails clean between its slicks

  // Panel-gap seams at the section breaks.
  gap(parts, -0.14, 0.14, 0.55, 0.6);
  gap(parts, -0.21, 0.21, 0.05, 0.6);
  gap(parts, -0.24, 0.24, -0.55, 0.6);

  // Blower scoop punched through the snout with the lid poking forward of it
  // (the hot-rod blower, kept as the dragster's nose furniture).
  push(-0.085, 0.085, 0.62, 0.95, 0.6, 0.74, OUTLINE);
  push(-0.07, 0.07, 0.95, 1.12, 0.74, 0.80, accent);

  // Exposed engine block above the beam behind the cockpit, valve covers in
  // accent, so the top-down reads as machinery and not a plain hood.
  push(-0.14, 0.14, -0.45, -0.05, 0.58, 0.72, '#333333');
  both(0.05, 0.12, -0.42, -0.08, 0.72, 0.75, accent);

  // Headers: chrome pipes hugging both flanks from the engine to the tail,
  // accent tip caps at the rear exit (they ride outboard of the taper on
  // purpose — dragster headers are exposed).
  exhaust(parts, 0.19, -1.18, -0.12, 0.5, '#b8b8b8', accent);

  // Trim spine nose to tail; the engine block covers its middle naturally.
  push(-0.035, 0.035, 0.05, 1.55, 0.6, 0.615, trim);
  push(-0.035, 0.035, -1.30, -0.45, 0.6, 0.615, trim);
  // Accent #8 on the tail deck (the half-width beam is too narrow for the
  // production pair of roof glyphs; one contrasting number reads as race
  // furniture). `number` suppresses it for prop renders.
  if (number) parts.push(...glyph('8', -1.5 * S, Z(25), 0.62, accent));

  // Open cockpit: a narrow glass slit with a glint strip — no roof, no rear
  // window: the dragster is an open wheel car.
  push(-0.11, 0.11, 0.28, 0.52, 0.6, 0.64, WINDOW);
  glint(parts, -0.11, 0.11, 0.28, 0.52, 0.64);

  // Front axle struts: the tiny front slicks sit outboard of the pin snout
  // with a 0.075 m air gap, so a thin axle bar bridges snout-to-wheel in both
  // 3D and the top-down projection (the bake keeps only connected components
  // plus near satellites — detached front wheels would drop out).
  both(0.10, 0.32, 1.27, 1.37, 0.10, 0.22, OUTLINE);

  // Head and tail lights. The tail pair rides the exposed strip of tail slab
  // BEHIND the slicks (slick rear edge z -1.53, slab runs to -1.62) so the
  // 0.53 m tyre crowns never swallow it from above.
  both(0.05, 0.10, 1.55, 1.62, 0.6, 0.62, HEADLIGHT);
  both(0.06, 0.12, -1.62, -1.55, 0.44, 0.47, TAIL);

  const root = new THREE.Group();
  root.name = 'blaze';
  // Review v2 surface grunge: world-space UVs keep the tile real-world sized
  // across every merged part; the map multiplies over the vertex colours.
  const mat = paintMaterial(texture ? { map: grunge({ seed: 44, grain: 0.14, blotch: 0.18, rust: 0.10 }) } : {});
  const shellGeo = merge(parts);
  const shell = new THREE.Mesh(texture ? worldUV(shellGeo, 0.5) : shellGeo, mat);
  shell.name = 'shell';
  root.add(shell);
  // Wheels: tiny smooth front slicks outboard of the snout, MASSIVE squashed
  // rear slicks each 0.46 m wide — almost as wide as the 0.48 m body — spanning
  // the full 0.99 m grid. Built by hand (group names match what wheelClip
  // spins); the squash keeps the tyre crowns under the 0.6 m body top.
  const REAR_SQUASH = 0.46; // crown 2 * 0.58 * 0.46 = 0.534 m, under the 0.6 m body top
  for (const [name, x, z, r, w, lugs, squash] of [
    ['wheel-fl', -0.30, 1.32, 0.17, 0.10, 0, 1],
    ['wheel-fr', 0.30, 1.32, 0.17, 0.10, 0, 1],
    ['wheel-rl', -0.265, -0.95, 0.58, 0.46, 10, REAR_SQUASH],
    ['wheel-rr', 0.265, -0.95, 0.58, 0.46, 10, REAR_SQUASH],
  ]) {
    const group = new THREE.Group();
    group.name = name;
    const geo = lugs ? treadTire(TIRE, r, w, lugs) : tire(TIRE, r, w, 12);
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
