// tools/check-parity.mjs
// Course-parity check: client vs server over assets/course.ldtk.
//
// The two LDtk parsers — js/ldtk.js (client, applied by world.js
// applyCourse) and server.py _course_ldtk() — are deliberately tolerant and
// independent, so a hand edit in the LDtk editor can satisfy one parser's
// expectations and break the other's. When that happens the client and the
// server silently disagree about the same course: gates the server races on
// but the client draws elsewhere, AI spawns that exist on one side only, a
// fountain gate radius that differs, a world size that clips one side's walls.
//
// This script parses the file on both sides and diffs the EFFECTIVE geometry:
//   client   DustLdk.parse() -> applyCourse() -> world() constants
//   server   import server   -> module globals (tools/dump-course-state.py)
//
// Exit code 1 when any check disagrees — including when either side silently
// fell back to its built-in constants, which is the same drift shape.
//
// Usage:  node tools/check-parity.mjs   (or npm run check:course;
//         npm test runs it first)

import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import vm from 'node:vm';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const COURSE = 'assets/course.ldtk';
// Both parsers do the same arithmetic on the same JSON doubles, so values
// should match exactly; this is only a safety net for representation noise.
const EPS = 1e-6;

const read = (rel) => readFileSync(path.join(ROOT, rel), 'utf8');
const show = (v) => (typeof v === 'number' ? String(v) : JSON.stringify(v));
const close = (a, b) => Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) <= EPS;
const fmtPt = (p) => `(${p[0]}, ${p[1]})`;
const fmtRect = (r) => `(${r[0]}, ${r[1]}, ${r[2]}x${r[3]})`;
const byRect = (rs) => [...rs].sort((a, b) =>
  a[0] - b[0] || a[1] - b[1] || a[2] - b[2] || a[3] - b[3]);

// ------------------------------------------------------------------- client
// js/ldtk.js and js/world.js are classic browser scripts with no exports —
// run them in a bare vm context the way tools/make-course-ldtk.mjs does.
// ldtk.js assigns window.DustLdk, so the context gets a window shim.
function loadClient(json) {
  const ldtk = vm.createContext({ console, Math, window: {} });
  vm.runInNewContext(read('js/ldtk.js'), ldtk, { filename: 'js/ldtk.js' });
  const parsed = ldtk.window.DustLdk.parse(json);
  if (!parsed) throw new Error('DustLdk.parse() returned null (no levels)');
  // applyCourse() is the client's own acceptance gate — main.js bootGame()
  // calls it the same way, and on a throw the boot falls back to the
  // built-in world.js constants. Fresh context per run: a partial apply
  // must not leak into the fallback measurement.
  const worldSrc = read('js/world.js');
  const runWorld = (tail) => vm.runInNewContext(
    `${worldSrc}\n${tail}`,
    vm.createContext({ console, Math, __course: parsed }),
    { filename: 'js/world.js' },
  );
  try {
    return { parsed, geometry: runWorld('applyCourse(__course);\nworld();'), applied: true, error: null };
  } catch (err) {
    return { parsed, geometry: runWorld('world();'), applied: false, error: err.message };
  }
}

// ------------------------------------------------------------------- server
// tools/dump-course-state.py imports the real server.py (real _course_ldtk
// parse) and prints the globals it ended up using as one JSON object.
function loadServer() {
  const out = execFileSync('python', [path.join(ROOT, 'tools', 'dump-course-state.py')], {
    cwd: ROOT, encoding: 'utf8', timeout: 60000,
  });
  return JSON.parse(out);
}

// ------------------------------------------------------------------- checks
function compare({ parsed, geometry, applied, error }, server) {
  const results = [];
  const add = (name, problems, summary) => results.push({ name, problems, summary });

  // ---- world size + wall: exact, ints straight off the same JSON ----
  const cw = geometry.WORLD;
  const worldProblems = [];
  if (cw.width !== server.world_w) worldProblems.push(`width: client ${show(cw.width)} vs server ${show(server.world_w)}`);
  if (cw.height !== server.world_h) worldProblems.push(`height: client ${show(cw.height)} vs server ${show(server.world_h)}`);
  if (cw.wall !== server.wall) worldProblems.push(`wall: client ${show(cw.wall)} vs server ${show(server.wall)}`);
  add('world', worldProblems, `${cw.width}x${cw.height}, wall ${cw.wall}`);

  // ---- gates + waypoints: sorted by index, compared as (x, y) lists ----
  for (const [name, ents, clientPts] of [
    ['gates', parsed.gates, geometry.RACE_GATES.map((g) => [g.x, g.y])],
    ['waypoints', parsed.waypoints, geometry.AI_WAYPOINTS.map((w) => [w.x, w.y])],
  ]) {
    const problems = [];
    // Indexes must be 0..n-1 exactly once: the client sorts stably by index
    // while the server breaks ties by (x, y), so duplicates would order the
    // two sides differently.
    if (!ents.map((e) => e.index).every((i, k) => i === k)) {
      problems.push(`${name} indexes are not 0..${ents.length - 1} in order — duplicate indexes would order the client (file order) and the server (x, y tie-break) differently`);
    }
    const srv = name === 'gates' ? server.gates : server.waypoints;
    if (clientPts.length !== srv.length) problems.push(`count: client ${clientPts.length} vs server ${srv.length}`);
    for (let i = 0; i < Math.min(clientPts.length, srv.length); i++) {
      if (!close(clientPts[i][0], srv[i][0]) || !close(clientPts[i][1], srv[i][1])) {
        problems.push(`#${i}: client ${fmtPt(clientPts[i])} vs server ${fmtPt(srv[i])}`);
      }
    }
    add(name, problems, `${clientPts.length} by index`);
  }

  // ---- road bands: multiset of (x, y, w, h) rects (the server drops the
  // band names). The client also requires the four ring bands — applyCourse
  // enforces it, assert the parse carries them. ----
  const bandProblems = [];
  const missing = ['top', 'bottom', 'left', 'right'].filter((n) => !parsed.bands.some((b) => b.band === n));
  if (missing.length) bandProblems.push(`client parse missing ring band(s) ${missing.join(', ')} — applyCourse would refuse the course`);
  const cb = byRect(geometry.roadBands().map((b) => [b.x, b.y, b.w, b.h]));
  const sb = byRect(server.bands);
  if (cb.length !== sb.length) bandProblems.push(`count: client ${cb.length} vs server ${sb.length}`);
  for (let i = 0; i < Math.max(cb.length, sb.length); i++) {
    const c = cb[i];
    const s = sb[i];
    if (!c || !s) bandProblems.push(`${i + 1}. rect: ${c ? `client-only ${fmtRect(c)}` : `server-only ${fmtRect(s)}`}`);
    else if (!c.every((v, k) => close(v, s[k]))) bandProblems.push(`${i + 1}. rect: client ${fmtRect(c)} vs server ${fmtRect(s)}`);
  }
  add('bands', bandProblems,
    `${cb.length} rects, ring bands ${missing.length ? `MISSING ${missing.join('/')}` : 'present'}`);

  // ---- AI spawns: file order on both sides; server ids must be a0..aN ----
  const spawnProblems = [];
  const cs = geometry.AI_SPAWN;
  if (cs.length !== server.ai_defs.length) spawnProblems.push(`count: client ${cs.length} vs server ${server.ai_defs.length}`);
  for (let i = 0; i < Math.min(cs.length, server.ai_defs.length); i++) {
    const c = cs[i];
    const s = server.ai_defs[i];
    const label = `AI #${i} (${s.key ?? c.key})`;
    if (s.id !== `a${i}`) spawnProblems.push(`${label}: server id is "${s.id}" — ids must be a0..aN in file order`);
    if (c.key !== s.key) spawnProblems.push(`${label}: key client ${show(c.key)} vs server ${show(s.key)}`);
    if (c.name !== s.name) spawnProblems.push(`${label}: name client ${show(c.name)} vs server ${show(s.name)}`);
    for (const f of ['x', 'y', 'heading']) {
      if (!close(c[f], s[f])) spawnProblems.push(`${label}: ${f} client ${show(c[f])} vs server ${show(s[f])}`);
    }
    for (const f of ['cruise', 'wp']) {
      if (c[f] !== s[f]) spawnProblems.push(`${label}: ${f} client ${show(c[f])} vs server ${show(s[f])}`);
    }
  }
  add('spawns', spawnProblems, `${cs.length} AI defs, ids a0..a${cs.length - 1}`);

  // ---- fountain gate: server FOUNTAIN_X/Y/R vs the client's services-layer
  // kind='fountain' InteractPoint — NOT the misc-layer visual basin ----
  const fountainProblems = [];
  const cf = geometry.INTERACT.fountain;
  const sf = server.fountain;
  if (!cf) {
    fountainProblems.push(`client course has no services kind='fountain' — the server gate is ${fmtPt([sf[0], sf[1]])} r${sf[2]} but the client has no plaza gate at all (main.js would throw on INTERACT.fountain.r)`);
  } else {
    if (!close(cf.x, sf[0])) fountainProblems.push(`x: client ${show(cf.x)} vs server ${show(sf[0])}`);
    if (!close(cf.y, sf[1])) fountainProblems.push(`y: client ${show(cf.y)} vs server ${show(sf[1])}`);
    if (!close(cf.r, sf[2])) fountainProblems.push(`radius: client ${show(cf.r)} vs server ${show(sf[2])}`);
  }
  add('fountain', fountainProblems, cf ? `${fmtPt([cf.x, cf.y])} r${cf.r}` : 'client has no fountain service point');

  // ---- sources: either side falling back to built-ins is the drift shape,
  // even when the fallback constants happen to agree ----
  const sourceProblems = [];
  if (!applied) sourceProblems.push(`client fell back to built-in constants (applyCourse threw: ${error})`);
  if (!server.source.course) sourceProblems.push('server fell back to built-in constants (_course_ldtk rejected the file)');
  if (!server.source.bands) sourceProblems.push('server ignored the roads layer (missing/incomplete ring) — built-in ROAD_BANDS in force');
  if (!server.source.spawns) sourceProblems.push('server ignored the traffic layer (no AiSpawn entities) — built-in AI_DEFS in force');
  if (!server.source.fountain) sourceProblems.push('server ignored the services fountain (missing/malformed) — built-in FOUNTAIN_X/Y/R in force');
  add('sources', sourceProblems,
    sourceProblems.length ? 'fallbacks in force' : 'both sides read the file');

  return results;
}

function main() {
  let json;
  try {
    json = JSON.parse(read(COURSE));
  } catch (err) {
    console.error(`course parity: cannot read ${COURSE}: ${err.message}`);
    process.exitCode = 1;
    return;
  }
  let client;
  try {
    client = loadClient(json);
  } catch (err) {
    console.error(`course parity: client side failed: ${err.message}`);
    process.exitCode = 1;
    return;
  }
  let server;
  try {
    server = loadServer();
  } catch (err) {
    const detail = [err.stdout, err.stderr].filter(Boolean).join('\n').trim() || err.message;
    console.error('course parity: server side failed (importing server.py):');
    for (const line of detail.split('\n')) console.error(`  ${line}`);
    process.exitCode = 1;
    return;
  }

  const results = compare(client, server);
  const failed = results.filter((r) => r.problems.length);
  console.log(`course parity — ${COURSE}`);
  console.log('  client   js/ldtk.js DustLdk.parse -> js/world.js applyCourse -> world()');
  console.log('  server   server.py module globals (tools/dump-course-state.py)');
  console.log('');
  for (const r of results) {
    console.log(`  ${r.problems.length ? 'FAIL' : 'ok  '}  ${r.name.padEnd(9)} ${r.summary}`);
    for (const p of r.problems) console.log(`          - ${p}`);
  }
  console.log('');
  if (failed.length) {
    console.log(`course parity FAILED: ${failed.length} of ${results.length} checks disagree —`);
    console.log('the client and the server do not see the same course. Fix the file (or the');
    console.log('parser tolerance) and re-run: npm run check:course');
    process.exitCode = 1;
  } else {
    console.log(`course parity OK: client and server agree on all ${results.length} checks.`);
  }
}

main();
