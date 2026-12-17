// tools/dump-car-roster.mjs
// Regenerates assets/cars/roster.json from js/cars.js (ROSTER + CAR_HALF) —
// the single-source car manifest for the server side of the game.
//
// server.py can't import the client's JS, so the validated car lists it
// derives — VALID_CARS, AI_FUEL_DRAIN, PHASING_CARS and the collision
// half-extents — come from this checked-in manifest instead of hand-copied
// constants that drift (the same pattern as assets/courses/courses.json).
// After editing ROSTER or CAR_HALF: `node tools/dump-car-roster.mjs`.
// `npm run check:roster` (wired into `npm test`) fails on a stale manifest.
//
// Usage:  node tools/dump-car-roster.mjs          # regenerate
//         node tools/dump-car-roster.mjs --check  # CI: exit 1 when stale
import { readFileSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT_REL = join('assets', 'cars', 'roster.json');

// js/cars.js is a classic browser script: its top-level const/function
// declarations live in the context's global lexical scope (no exports), so
// run it, then evaluate the accessors as a second script in the same
// context — the same trick tools/check-parity.mjs uses for world.js. Every
// window./Phaser. reference inside cars.js sits in a function body, so a
// bare context boots it without shims.
function loadRoster() {
  const src = readFileSync(join(ROOT, 'js', 'cars.js'), 'utf8');
  const ctx = vm.createContext({ console, Math });
  vm.runInNewContext(src, ctx, { filename: 'js/cars.js' });
  return vm.runInNewContext('({ ROSTER, CAR_HALF, CAR_HALF_DEFAULT })', ctx,
    { filename: 'js/cars.js (eval)' });
}

const { ROSTER, CAR_HALF, CAR_HALF_DEFAULT } = loadRoster();

// §50: the server simulates player physics too, so the manifest carries the
// full physics stat block — not just the fuel/ability/half bits the relay
// era needed. Every field maps 1:1 onto the ROSTER entry (no derivation):
// a typo'd stat fails `npm run check:roster` here instead of diverging in
// a sim run.
const PHYS_KEYS = [
  'maxSpeed', 'accel', 'grip', 'turn', 'fuelDrain', 'damageMult',
  'sandSpeed', 'sandGrip',
];

const seen = new Set();
const cars = ROSTER.map((c) => {
  if (!/^car_[a-z0-9_]+$/.test(c.key)) {
    throw new Error(`ROSTER entry ${JSON.stringify(c.key)} is not a car_<name> key`);
  }
  if (seen.has(c.key)) throw new Error(`ROSTER has a duplicate key ${c.key}`);
  seen.add(c.key);
  const entry = {
    key: c.key,
    name: c.name,
    abilityKind: c.ability ? c.ability.kind : null,
    half: CAR_HALF[c.key] || CAR_HALF_DEFAULT,
  };
  for (const k of PHYS_KEYS) {
    const v = c[k];
    if (!Number.isFinite(v)) {
      throw new Error(`ROSTER entry ${c.key} is missing finite physics stat ${k}`);
    }
    entry[k] = v;
  }
  // boostRegen is optional in the roster (the default lives in js/cars.js);
  // carry it only when set so the server applies its own default
  if (Number.isFinite(c.boostRegen)) entry.boostRegen = c.boostRegen;
  if (c.ability) {
    const a = c.ability;
    entry.ability = { kind: a.kind, cd: a.cd };
    if (Number.isFinite(a.dur)) entry.ability.dur = a.dur;
  }
  return entry;
});

const text = JSON.stringify({
  _comment: 'Generated from js/cars.js by tools/dump-car-roster.mjs — do not edit. Regenerate: node tools/dump-car-roster.mjs (npm run check:roster fails on drift).',
  cars,
}, null, 2) + '\n';

if (process.argv.includes('--check')) {
  let current = null;
  try { current = readFileSync(join(ROOT, OUT_REL), 'utf8'); } catch { /* missing */ }
  if (current === text) {
    console.log(`roster parity: ${OUT_REL} matches js/cars.js (${cars.length} cars)`);
    process.exit(0);
  }
  console.error(`roster parity: ${OUT_REL} is stale or missing — run: node tools/dump-car-roster.mjs`);
  if (current !== null) {
    const a = current.split('\n');
    const b = text.split('\n');
    for (let i = 0; i < Math.max(a.length, b.length); i++) {
      if (a[i] !== b[i]) {
        console.error(`  first difference at line ${i + 1}:`
          + `\n    manifest: ${a[i] ?? '<end of file>'}`
          + `\n    roster:   ${b[i] ?? '<end of file>'}`);
        break;
      }
    }
  }
  process.exit(1);
}

writeFileSync(join(ROOT, OUT_REL), text);
console.log(`wrote ${OUT_REL} (${cars.length} cars: ${cars.map((c) => c.name).join(', ')})`);
