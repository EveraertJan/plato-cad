// Geometry worker: rebuilds the feature history with Manifold (mesh CSG, ~0.6 MB WASM).
import Module from 'manifold-3d';
import { evalParams, evaluate } from './expr.js';
import { solveSketch, extractRegions } from './solver.js';
import { matchEdges, matchFace, frameFromFace, makeFaceRef, makeEdgeRef } from './match.js';
import { analyze, edgeLines, displayMesh, edgePublicInfo, sub, add, dot, cross, norm } from './topo.js';

let W = null; // manifold module
let lastBodies = [];
let arena = [];
const T = (x) => { arena.push(x); return x; };

async function init(wasmUrl) {
  const res = await fetch(wasmUrl);
  const total = Number(res.headers.get('content-length')) || 610000;
  const reader = res.body.getReader(); const chunks = []; let loaded = 0;
  for (;;) { const { done, value } = await reader.read(); if (done) break; chunks.push(value); loaded += value.length; postMessage({ type: 'progress', loaded, total }); }
  const buf = new Uint8Array(loaded); let o = 0; for (const c of chunks) { buf.set(c, o); o += c.length; }
  W = await Module({ wasmBinary: buf.buffer, locateFile: () => wasmUrl });
  W.setup();
}
export function initWith(mod) { W = mod; }

const NAMED = {
  XY: { o: [0, 0, 0], x: [1, 0, 0], y: [0, 1, 0], n: [0, 0, 1] },
  XZ: { o: [0, 0, 0], x: [1, 0, 0], y: [0, 0, 1], n: [0, -1, 0] },
  YZ: { o: [0, 0, 0], x: [0, 1, 0], y: [0, 0, 1], n: [1, 0, 0] },
};
const mat = (fr) => [...fr.x, 0, ...fr.y, 0, ...fr.n, 0, ...fr.o, 1]; // column-major local→world
const segsFor = (r) => Math.max(24, Math.min(160, Math.round((2 * Math.PI * r) / 0.6)));

// ---------------------------------------------------------------- 2D profiles
function rounded(cs, r) {
  if (!(r > 0)) return cs;
  const q = segsFor(r);
  return T(T(T(cs.offset(r, 'Round', 2, q)).offset(-2 * r, 'Round', 2, q)).offset(r, 'Round', 2, q));
}
function profile(sk, cornerR) {
  const { CrossSection } = W;
  const regions = extractRegions(sk);
  if (!regions.length) throw new Error('The sketch has no closed shape. Make sure the lines connect into a loop.');
  const toCS = (f) => (f.kind === 'circle' ? T(T(CrossSection.circle(f.r, segsFor(f.r))).translate([f.c[0], f.c[1]])) : T(new CrossSection([f.pts.map((p) => [p[0], p[1]])], 'NonZero')));
  const maxDepth = Math.max(...regions.map((f) => f.depth));
  let cs = null;
  for (let d = 0; d <= maxDepth; d++) for (const f of regions.filter((g) => g.depth === d)) {
    const c = toCS(f); cs = d % 2 === 0 ? (cs ? T(cs.add(c)) : c) : cs ? T(cs.subtract(c)) : cs;
  }
  return rounded(cs, cornerR);
}
// taper: size of the far end as a fraction (1 = straight walls, 0 = a point), scaled around the profile's centre
function taperedUp(cs, h, taper) {
  if (Math.abs(taper - 1) < 1e-9) return T(cs.extrude(h));
  const b = cs.bounds(); const c = [(b.min[0] + b.max[0]) / 2, (b.min[1] + b.max[1]) / 2];
  return T(T(T(cs.translate([-c[0], -c[1]])).extrude(h, 0, 0, [taper, taper])).translate([c[0], c[1], 0]));
}
function extrudeCS(cs, frame, shift, dist, taper = 1, symmetric = false) {
  let m;
  if (symmetric && Math.abs(taper - 1) > 1e-9) { const half = taperedUp(cs, dist / 2, taper); m = T(half.add(T(half.mirror([0, 0, 1])))); }
  else if (symmetric) m = T(T(cs.extrude(dist)).translate([0, 0, -dist / 2]));
  else { m = taperedUp(cs, Math.abs(dist), taper); if (dist < 0) m = T(m.mirror([0, 0, 1])); m = T(m.translate([0, 0, shift])); }
  return T(m.transform(mat(frame)));
}

// ---------------------------------------------------------------- face sketch helpers
function faceSketchRefs(topo, g, fr) {
  const to2 = (p) => { const d = sub(p, fr.o); return [dot(d, fr.x), dot(d, fr.y)]; };
  const pts = []; const outline = [];
  const addPt = (p) => { const q = to2(p); if (!pts.some((r) => Math.hypot(r[0] - q[0], r[1] - q[1]) < 1e-4)) pts.push(q); };
  for (const e of topo.edges) {
    if (e.faces[0] !== g && e.faces[1] !== g) continue;
    if (e.type === 'CIRCLE') addPt(e.center); else if (!e.closed) { addPt(e.a); addPt(e.b); }
    for (let k = 1; k < e.pts.length; k++) outline.push(...to2(e.pts[k - 1]), ...to2(e.pts[k]));
  }
  return { pts, outline };
}
function syncRefPoints(sk, pts) {
  const old = sk.points.filter((p) => p.ref); const pairs = [];
  old.forEach((o, i) => pts.forEach((q, j) => pairs.push([Math.hypot(o.x - q[0], o.y - q[1]), i, j])));
  pairs.sort((a, b) => a[0] - b[0]);
  const oi = new Set(), nj = new Set(); const assign = new Map();
  for (const [, i, j] of pairs) { if (oi.has(i) || nj.has(j)) continue; oi.add(i); nj.add(j); assign.set(j, old[i].id); }
  const usedIds = new Set(); sk.constraints.forEach((c) => c.refs.forEach((r) => usedIds.add(r))); sk.lines.forEach((l) => { usedIds.add(l.p1); usedIds.add(l.p2); }); sk.circles.forEach((c) => usedIds.add(c.c));
  let n = 0; const taken = new Set([...sk.points.map((p) => p.id), ...assign.values()]);
  const fresh = () => { let id; do { id = 'r' + n++; } while (taken.has(id)); taken.add(id); return id; };
  const out = pts.map((q, j) => ({ id: assign.get(j) || fresh(), x: q[0], y: q[1], ref: true }));
  old.forEach((o, i) => { if (!oi.has(i) && usedIds.has(o.id)) out.push({ ...o }); });
  sk.points = [...sk.points.filter((p) => !p.ref), ...out];
  return out;
}

// ---------------------------------------------------------------- shell
const ROT_TO_Z = { // rotation (column-major Mat4) that maps the open direction onto +Z
  top: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
  bottom: [1, 0, 0, 0, 0, -1, 0, 0, 0, 0, -1, 0, 0, 0, 0, 1],
  front: [1, 0, 0, 0, 0, 0, -1, 0, 0, 1, 0, 0, 0, 0, 0, 1], // -Y → +Z
  back: [1, 0, 0, 0, 0, 0, 1, 0, 0, -1, 0, 0, 0, 0, 0, 1], //  +Y → +Z
  left: [0, 0, -1, 0, 0, 1, 0, 0, 1, 0, 0, 0, 0, 0, 0, 1], //  -X → +Z
  right: [0, 0, 1, 0, 0, 1, 0, 0, -1, 0, 0, 0, 0, 0, 0, 1], // +X → +Z
};
const transpose3 = (m) => [m[0], m[4], m[8], 0, m[1], m[5], m[9], 0, m[2], m[6], m[10], 0, 0, 0, 0, 1];

function isPrismZ(man) {
  const m = man.getMesh(); const P = m.vertProperties, np = m.numProp, Tv = m.triVerts;
  for (let t = 0; t < Tv.length; t += 3) {
    const a = Tv[t] * np, b = Tv[t + 1] * np, c = Tv[t + 2] * np;
    const ux = P[b] - P[a], uy = P[b + 1] - P[a + 1], uz = P[b + 2] - P[a + 2], vx = P[c] - P[a], vy = P[c + 1] - P[a + 1], vz = P[c + 2] - P[a + 2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx; const l = Math.hypot(nx, ny, nz); if (l < 1e-12) continue;
    const z = Math.abs(nz / l); if (z > 1e-6 && z < 1 - 1e-9) return false;
  }
  return true;
}
// Erosion of a Z-prismatic solid: sideways by t with round joins, up/down exactly t. All in 2D, so it is fast.
function erodeZ(man, t) {
  const { Manifold } = W;
  const m = man.getMesh(); const P = m.vertProperties, np = m.numProp;
  const zs = []; for (let i = 2; i < P.length; i += np) zs.push(P[i]);
  const levels = [...new Set(zs.map((z) => Math.round(z * 1e6) / 1e6))].sort((a, b) => a - b);
  const bands = [];
  for (let i = 0; i + 1 < levels.length; i++) {
    const z0 = levels[i], z1 = levels[i + 1]; if (z1 - z0 < 1e-7) continue;
    const sec = T(man.slice((z0 + z1) / 2)); bands.push({ z0, z1, off: T(sec.offset(-t, 'Round', 2, 64)) });
  }
  if (!bands.length) return null;
  const zmin = levels[0], zmax = levels[levels.length - 1];
  const cuts = new Set([zmin + t, zmax - t]);
  for (const b of bands) for (const z of [b.z0 - t, b.z0 + t, b.z1 - t, b.z1 + t]) if (z > zmin + t + 1e-9 && z < zmax - t - 1e-9) cuts.add(Math.round(z * 1e6) / 1e6);
  const L = [...cuts].sort((a, b) => a - b); const parts = [];
  for (let i = 0; i + 1 < L.length; i++) {
    const a = L[i], b = L[i + 1]; if (b - a < 1e-7) continue; const mid = (a + b) / 2;
    const over = bands.filter((bd) => bd.z1 > mid - t + 1e-9 && bd.z0 < mid + t - 1e-9);
    if (!over.length) continue;
    let cs = over[0].off; for (const bd of over.slice(1)) cs = T(cs.intersect(bd.off));
    if (cs.isEmpty()) continue;
    parts.push(T(T(cs.extrude(b - a)).translate([0, 0, a])));
  }
  if (!parts.length) return null;
  return T(Manifold.union(parts));
}
function shellSolid(man, t, open) {
  const { Manifold } = W;
  const both = open === 'topbottom'; if (both) open = 'top';
  const R = ROT_TO_Z[open] || ROT_TO_Z.top; const Rinv = transpose3(R);
  const s = T(man.transform(R));
  const inner = isPrismZ(s) ? erodeZ(s, t) : T(s.minkowskiDifference(T(Manifold.cube([2 * t, 2 * t, 2 * t], true))));
  if (!inner || inner.isEmpty()) throw new Error('The wall is too thick for this part: nothing is left inside.');
  const ib = inner.boundingBox(); const top = ib.max[2];
  const sec = T(inner.slice(top - 1e-3));
  let cavity = T(inner.add(T(T(sec.extrude(1e4)).translate([0, 0, top - 1e-3]))));
  if (both) { const bot = ib.min[2]; const secB = T(inner.slice(bot + 1e-3)); cavity = T(cavity.add(T(T(secB.extrude(1e4)).translate([0, 0, bot + 1e-3 - 1e4])))); } // open at both ends: a tube
  return T(T(s.subtract(cavity)).transform(Rinv));
}

// ---------------------------------------------------------------- chamfer
const ccw = (pts) => { let a = 0; for (let i = 0; i < pts.length; i++) { const p = pts[i], q = pts[(i + 1) % pts.length]; a += p[0] * q[1] - q[0] * p[1]; } return a < 0 ? [...pts].reverse() : pts; };
function intoFace(topo, g, seg) {
  // direction from the edge into face g, using the triangle of g that touches this mesh segment
  const [u, v, t1, t2] = seg; const t = topo.triGroup[t1] === g ? t1 : t2;
  let w = null; for (let k = 0; k < 3; k++) { const vi = topo.V(t, k); if (vi !== u && vi !== v) w = topo.pos(vi); }
  const p = topo.pos(u), q = topo.pos(v); const d = norm(sub(q, p));
  const pw = sub(w, p); return norm(sub(pw, d.map((x) => x * dot(pw, d))));
}
// One clean, mitered triangular tube along a chain of mesh edges (rounded outlines, arcs).
function sweepWedge(topo, e, d) {
  const { Manifold, Mesh } = W;
  const [g1, g2] = e.faces; const ids = e.ids; const pts = e.pts;
  const segMap = new Map(e.segs.map((sg) => [Math.min(sg[0], sg[1]) + ',' + Math.max(sg[0], sg[1]), sg]));
  const S = []; let cv = 0;
  for (let k = 1; k < pts.length; k++) {
    const sg = segMap.get(Math.min(ids[k - 1], ids[k]) + ',' + Math.max(ids[k - 1], ids[k])); if (!sg) return null;
    const w1 = intoFace(topo, g1, sg), w2 = intoFace(topo, g2, sg); const so = norm(add(w1, w2));
    const n2 = topo.tn[topo.triGroup[sg[2]] === g2 ? sg[2] : sg[3]]; if (dot(w1, n2) < 0) cv++; else cv--;
    S.push({ w1, w2, so, dir: norm(sub(pts[k], pts[k - 1])) });
  }
  const closed = e.closed; const n = closed ? pts.length - 1 : pts.length;
  const miter = (a, b) => { const c = 1 + dot(a, b); return c < 0.2 ? a : add(a, b).map((x) => x / c); };
  const ring = [];
  for (let i = 0; i < n; i++) {
    const sin = closed ? S[(i - 1 + S.length) % S.length] : S[Math.max(0, i - 1)], sout = closed ? S[i % S.length] : S[Math.min(S.length - 1, i)];
    let p = pts[i];
    if (!closed && i === 0) p = sub(p, sout.dir.map((x) => x * 0.01)); if (!closed && i === n - 1) p = add(p, sin.dir, 0.01);
    ring.push(add(p, miter(sin.w1, sout.w1), d), add(p, miter(sin.w2, sout.w2), d), add(p, miter(sin.so, sout.so), -d));
  }
  const tri = [];
  const segN = closed ? n : n - 1;
  for (let i = 0; i < segN; i++) {
    const a = i * 3, b = ((i + 1) % n) * 3;
    for (let k = 0; k < 3; k++) { const k2 = (k + 1) % 3; tri.push(a + k, b + k, b + k2, a + k, b + k2, a + k2); }
  }
  if (!closed) tri.push(0, 1, 2, (n - 1) * 3, (n - 1) * 3 + 2, (n - 1) * 3 + 1); // caps wind opposite to the side walls they close
  const vp = Float32Array.from(ring.flat()); let tv = Uint32Array.from(tri);
  // orient outward (positive volume)
  let vol = 0; for (let t = 0; t < tv.length; t += 3) { const A = ring[tv[t]], B = ring[tv[t + 1]], C = ring[tv[t + 2]]; vol += dot(A, cross(B, C)); }
  if (vol < 0) for (let t = 0; t < tv.length; t += 3) { const x = tv[t + 1]; tv[t + 1] = tv[t + 2]; tv[t + 2] = x; }
  try { const man = T(new Manifold(T(new Mesh({ numProp: 3, vertProperties: vp, triVerts: tv })))); if (man.isEmpty()) return null; return { man, convex: cv >= 0 }; }
  catch { return null; }
}
function chamferSolid(man, d, edgeIdx, topo) {
  const { CrossSection, Manifold } = W;
  const cuts = [], adds = []; let skipped = 0;
  for (const i of edgeIdx) {
    const e = topo.edges[i]; const [g1, g2] = e.faces; const seg = e.segs[0];
    const u1 = intoFace(topo, g1, seg), u2 = intoFace(topo, g2, seg);
    const n2 = topo.tn[topo.triGroup[seg[2]] === g2 ? seg[2] : seg[3]];
    const convex = dot(u1, n2) < 0;
    if (e.type === 'LINE') {
      const dir = e.dir; const e1 = u1; const e2 = cross(dir, e1);
      const P1 = [d, 0], P2 = [dot(u2, e1) * d, dot(u2, e2) * d];
      const so = norm(add(u1, u2)); const Eo = [-dot(so, e1) * d, -dot(so, e2) * d];
      const eps = 0.01; const L = e.length + 2 * eps;
      const fr = { x: e1, y: e2, n: dir, o: sub(e.a, dir.map((x) => x * eps)) };
      const cs = T(new CrossSection([ccw([P1, P2, Eo])], 'NonZero'));
      (convex ? cuts : adds).push(T(T(cs.extrude(L)).transform(mat(fr))));
    } else if (e.type === 'CIRCLE') {
      const a = e.axis; const rv = sub(e.pts[0], e.center); const rhat = norm(sub(rv, a.map((x) => x * dot(rv, a))));
      const tdir = cross(a, rhat);
      const proj = (u) => norm(sub(u, tdir.map((x) => x * dot(u, tdir))));
      const v1 = proj(u1), v2 = proj(u2); const so = norm(add(v1, v2));
      const P1 = [e.r + dot(v1, rhat) * d, dot(v1, a) * d], P2 = [e.r + dot(v2, rhat) * d, dot(v2, a) * d];
      const Eo = [e.r - dot(so, rhat) * d, -dot(so, a) * d];
      if ([P1, P2, Eo].some((p) => p[0] <= 0)) { skipped++; continue; }
      const cs = T(new CrossSection([ccw([P1, P2, Eo])], 'NonZero'));
      const ring = T(cs.revolve(e.pts.length - 1));
      (convex ? cuts : adds).push(T(ring.transform(mat({ x: rhat, y: tdir, n: a, o: e.center }))));
    } else {
      const sw = sweepWedge(topo, e, d);
      if (sw) (sw.convex ? cuts : adds).push(sw.man); else skipped++;
    }
  }
  let out = man;
  if (adds.length) out = T(out.add(T(Manifold.union(adds))));
  if (cuts.length) out = T(out.subtract(T(Manifold.union(cuts))));
  return { out, skipped };
}

// ---------------------------------------------------------------- build
const topoCache = new WeakMap();
const topoOf = (man) => { let t = topoCache.get(man); if (!t) { t = analyze(man.getMesh()); topoCache.set(man, t); } return t; };
const boundsOf = (man) => { const b = man.boundingBox(); return [[...b.min], [...b.max]]; };
const niceError = (e) => { const m = String(e?.message || e); return m.length > 180 ? m.slice(0, 180) + '…' : m; };

export function build(doc) {
  const { CrossSection } = W;
  const prevArena = arena; arena = [];
  const { scope, errors: paramErrors } = evalParams(doc.params || []);
  const v = (expr, label) => { try { return evaluate(expr, scope); } catch (e) { throw new Error(`${label}: ${e.message}`); } };
  const bodies = []; const results = []; const sketches = {}; let bodyCounter = 0;
  const targetBody = (f) => {
    if (!bodies.length) throw new Error('There is no solid yet. Start with an extrude, box or cylinder.');
    const i = f.body != null && f.body !== '' && f.body !== 'last' ? bodies.findIndex((b) => b.name === f.body) : bodies.length - 1;
    if (i < 0) throw new Error(`Body “${f.body}” doesn’t exist (anymore).`);
    return i;
  };
  // returns the names of the bodies this step changed (for greying out steps of hidden parts)
  const overlaps = (a, b) => { const A = a.boundingBox(), B = b.boundingBox(); return [0, 1, 2].every((k) => A.min[k] <= B.max[k] + 1e-6 && B.min[k] <= A.max[k] + 1e-6); };
  const addSolid = (f, solid) => {
    const mode = f.mode || 'add';
    if (mode === 'new' || (!bodies.length && mode === 'add')) { bodies.push({ name: `Body ${++bodyCounter}`, label: (f.name || '').trim() || `Body ${bodyCounter}`, shape: solid }); return [bodies[bodies.length - 1].name]; }
    if (mode === 'add') { const i = targetBody(f); bodies[i].shape = T(bodies[i].shape.add(solid)); return [bodies[i].name]; }
    if (!bodies.length) throw new Error('Nothing to cut from yet.');
    const hit = [];
    for (const b of bodies) if (overlaps(b.shape, solid)) { b.shape = T(b.shape.subtract(solid)); hit.push(b.name); }
    return hit;
  };
  const stopAt = doc.rollback ?? Infinity;
  for (let fi = 0; fi < doc.features.length; fi++) {
    const f = doc.features[fi];
    if (fi >= stopAt) { results.push({ id: f.id, state: 'rolled' }); continue; }
    if (f.suppressed) { results.push({ id: f.id, state: 'suppressed' }); continue; }
    try {
      if (f.type === 'sketch') {
        const sk = JSON.parse(JSON.stringify(f.sketch));
        let frame, refPts = null, outline = null, faceRef = null;
        if (f.plane === 'face') {
          const ref = f.face; if (!ref) throw new Error('Pick a face for this sketch.');
          const bi = bodies.findIndex((b) => b.name === ref.body);
          if (bi < 0) throw new Error(`The body this sketch sits on (${ref.body}) isn’t there at this point.`);
          const topo = topoOf(bodies[bi].shape); const idx = matchFace(ref, topo.faceInfo, boundsOf(bodies[bi].shape));
          if (idx < 0) throw new Error('Can’t find the face this sketch was on any more. Select the sketch and pick a face again.');
          const fc = topo.faceInfo[idx]; frame = frameFromFace(fc.center, fc.normal);
          faceRef = { body: ref.body, ...makeFaceRef(fc, boundsOf(bodies[bi].shape)), frame }; // remember where the face is now, so further changes are followed too
          const fr = faceSketchRefs(topo, idx, frame); refPts = syncRefPoints(sk, fr.pts); outline = fr.outline;
        } else frame = { ...NAMED[f.plane || 'XY'] };
        frame = { ...frame, o: add(frame.o, frame.n, v(f.offset || 0, 'Offset')) };
        { const sx = v(f.shiftX || 0, 'Shift X'), sy = v(f.shiftY || 0, 'Shift Y'); if (sx || sy) frame = { ...frame, o: add(add(frame.o, frame.x, sx), frame.y, sy) }; } // move the whole sketch, constraints untouched
        const st = solveSketch(sk, scope);
        if (!st.ok) throw new Error('The sketch constraints can’t all be satisfied. Open the sketch to fix it.');
        const dimErr = Object.values(st.dimErrors)[0]; if (dimErr) throw new Error('A dimension has a problem: ' + dimErr);
        sketches[f.id] = { sk, frame };
        results.push({ id: f.id, state: 'ok', dof: st.dof, frame, refPts, outline, faceRef, bodies: f.plane === 'face' ? [f.face.body] : [] });
      } else if (f.type === 'extrude') {
        const s = sketches[f.sketchId];
        if (!s) throw new Error('Pick a sketch to extrude (it must come before this step and work).');
        const d = f.throughAll ? 1000 : v(f.distance, 'Distance');
        if (d <= 0) throw new Error('Distance must be more than 0');
        const cr = f.corner ? v(f.corner, 'Round corners') : 0; if (cr < 0) throw new Error('Round corners can’t be negative');
        const cs = profile(s.sk, cr);
        if (cs.isEmpty()) throw new Error('The shape disappeared: the corner radius is too big for it.');
        let taper = 1;
        if (!f.throughAll && f.taper != null && String(f.taper).trim() !== '') { taper = v(f.taper, 'Top size') / 100; if (taper < 0) throw new Error('Top size can’t be negative'); if (taper > 10) throw new Error('Top size is too big (max 1000%)'); }
        const sym = f.direction === 'symmetric' || f.throughAll;
        const hit = addSolid(f, extrudeCS(cs, s.frame, 0, sym ? d : f.direction === 'reverse' ? -d : d, taper, sym));
        results.push({ id: f.id, state: 'ok', bodies: hit });
      } else if (f.type === 'revolve') {
        // spin a closed sketch around an axis in its plane: the sketch's vertical or horizontal axis, or one of its lines
        const s = sketches[f.sketchId];
        if (!s) throw new Error('Pick a sketch to revolve (it must come before this step and work).');
        const ang = v(f.angle ?? 360, 'Angle'); if (!(Math.abs(ang) > 0.01) || Math.abs(ang) > 360) throw new Error('Angle must be between 0 and 360°');
        let P = [0, 0], D = [0, 1], axisLine = null;
        if (f.axis === 'x') D = [1, 0];
        else if (f.axis && f.axis !== 'y') {
          const l = s.sk.lines.find((x) => x.id === f.axis); if (!l) throw new Error('The axis line isn’t in the sketch any more. Pick another axis.');
          const a2 = s.sk.points.find((p) => p.id === l.p1), b2 = s.sk.points.find((p) => p.id === l.p2);
          const L = Math.hypot(b2.x - a2.x, b2.y - a2.y); if (L < 1e-9) throw new Error('The axis line has no length.');
          P = [a2.x, a2.y]; D = [(b2.x - a2.x) / L, (b2.y - a2.y) / L]; axisLine = l.id;
        }
        // the axis line itself must not become part of the shape when it is a construction line; a normal line may form an edge of it
        const sk2 = axisLine ? { ...s.sk, lines: s.sk.lines.filter((l) => l.id !== axisLine || !l.construction) } : s.sk;
        let cs = profile(sk2, 0);
        const theta = (Math.atan2(D[1], D[0]) * 180) / Math.PI - 90; // turn the axis onto the 2D Y axis
        cs = T(T(cs.translate([-P[0], -P[1]])).rotate(-theta));
        const bb = cs.bounds();
        if (bb.min[0] < -1e-6 && bb.max[0] > 1e-6) throw new Error('The shape crosses the axis. Keep it on one side of the axis (it may touch it).');
        let R = [D[1], -D[0]];
        if (bb.max[0] <= 1e-6) { cs = T(cs.mirror([1, 0])); R = [-R[0], -R[1]]; } // shape on the other side: flip
        const fr = s.frame; const to3 = (q) => [0, 1, 2].map((k) => fr.x[k] * q[0] + fr.y[k] * q[1]);
        const X = to3(R), Z = to3(D), Y = cross(Z, X); const O = add(fr.o, to3(P));
        const solid = T(T(cs.revolve(segsFor(Math.max(Math.abs(bb.min[0]), Math.abs(bb.max[0]))), ang)).transform([...X, 0, ...Y, 0, ...Z, 0, ...O, 1]));
        results.push({ id: f.id, state: 'ok', bodies: addSolid(f, solid) });
      } else if (f.type === 'box') {
        const sx = v(f.sx, 'Width'), sy = v(f.sy, 'Depth'), sz = v(f.sz, 'Height');
        if (sx <= 0 || sy <= 0 || sz <= 0) throw new Error('Sizes must be more than 0');
        const x = v(f.x || 0, 'X'), y = v(f.y || 0, 'Y'), z = v(f.z || 0, 'Z');
        const ox = f.centered ? x - sx / 2 : x, oy = f.centered ? y - sy / 2 : y;
        const cr = f.corner ? v(f.corner, 'Round corners') : 0;
        if (cr > 0 && cr * 2 >= Math.min(sx, sy) - 1e-9) throw new Error('Round corners must be less than half the width and depth.');
        const cs = rounded(T(CrossSection.square([sx, sy])), cr);
        results.push({ id: f.id, state: 'ok', bodies: addSolid(f, T(T(cs.extrude(sz)).translate([ox, oy, z]))) });
      } else if (f.type === 'cylinder') {
        const dia = v(f.d, 'Diameter'), h = v(f.h, 'Height');
        if (dia <= 0 || h <= 0) throw new Error('Sizes must be more than 0');
        const solid = T(T(T(CrossSection.circle(dia / 2, segsFor(dia / 2))).extrude(h)).translate([v(f.x || 0, 'X'), v(f.y || 0, 'Y'), v(f.z || 0, 'Z')]));
        results.push({ id: f.id, state: 'ok', bodies: addSolid(f, solid) });
      } else if (f.type === 'shell') {
        const i = targetBody(f); const t = v(f.thickness, 'Wall');
        if (t <= 0) throw new Error('Wall must be more than 0');
        bodies[i].shape = shellSolid(bodies[i].shape, t, f.open || 'top');
        results.push({ id: f.id, state: 'ok', bodies: [bodies[i].name] });
      } else if (f.type === 'chamfer') {
        const i = targetBody(f); const dd = v(f.radius, 'Distance');
        if (dd <= 0) throw new Error('Must be more than 0');
        const sh = bodies[i].shape; const topo = topoOf(sh); const bb = boundsOf(sh);
        let idx;
        if (f.edges === 'pick') {
          const picks = f.picks || []; if (!picks.length) throw new Error('No edges picked yet. Click “Pick edges in 3D”, then click edges.');
          idx = matchEdges(picks, topo.edges.map(edgePublicInfo), bb);
          const lost = idx.filter((x) => x < 0).length;
          if (lost) throw new Error(`${lost} of the picked edges can’t be found after the change. Pick them again.`);
          var newPicks = idx.map((k) => makeEdgeRef(edgePublicInfo(topo.edges[k]), bb));
        } else {
          const near = (a, b) => Math.abs(a - b) < 1e-4;
          idx = topo.edges.map((e, k) => k).filter((k) => {
            const e = topo.edges[k]; if (e.tangent) return false;
            if (f.edges === 'vertical') return e.type === 'LINE' && Math.abs(e.dir[2]) > 0.9999;
            if (f.edges === 'top') return e.pts.every((p) => near(p[2], bb[1][2]));
            if (f.edges === 'bottom') return e.pts.every((p) => near(p[2], bb[0][2]));
            return true;
          });
        }
        const { out, skipped } = chamferSolid(sh, dd, idx, topo);
        if (out.isEmpty()) throw new Error('The chamfer removed everything. Try a smaller distance.');
        bodies[i].shape = out;
        results.push({ id: f.id, state: 'ok', bodies: [bodies[i].name], picks: f.edges === 'pick' ? newPicks : undefined, note: skipped ? `${skipped} curved edge(s) skipped: chamfers work on straight edges and round hole/post edges.` : null });
      } else if (f.type === 'fillet') {
        throw new Error('3D fillets aren’t available. Use “Round corners” on the Extrude or Box instead, or a Chamfer.');
      } else results.push({ id: f.id, state: 'ok' });
    } catch (e) {
      results.push({ id: f.id, state: 'error', error: niceError(e) });
    }
  }
  const meshes = bodies.map((b) => {
    const topo = topoOf(b.shape); const dm = displayMesh(topo); const el = edgeLines(topo);
    return { name: b.name, label: b.label, ...dm, ...el, bounds: boundsOf(b.shape), volume: b.shape.volume(), faceInfo: topo.faceInfo, edgeInfo: topo.edges.map(edgePublicInfo) };
  });
  // free WASM memory of everything except the final bodies
  const keep = new Set(bodies.map((b) => b.shape));
  for (const x of prevArena) { try { x.delete(); } catch { /* already freed */ } }
  arena = arena.filter((x) => { if (keep.has(x)) return true; try { x.delete(); } catch { /* */ } return false; });
  lastBodies = bodies;
  return { results, meshes, paramErrors, scope };
}

// Cross-section: the cut face of every part at a plane across X, Y or Z
const AXIS_ROT = { x: ROT_TO_Z.right, y: ROT_TO_Z.back, z: ROT_TO_Z.top };
export function section(axis, pos) {
  const R = AXIS_ROT[axis]; const Rinv = transpose3(R);
  const toWorld = (x, y, z) => [Rinv[0] * x + Rinv[4] * y + Rinv[8] * z, Rinv[1] * x + Rinv[5] * y + Rinv[9] * z, Rinv[2] * x + Rinv[6] * y + Rinv[10] * z];
  const keep = []; const out = [];
  for (const b of lastBodies) {
    const s = b.shape.transform(R); const sec = s.slice(pos); keep.push(s, sec);
    if (sec.isEmpty()) { out.push({ name: b.name, vertices: new Float32Array(0), triangles: new Uint32Array(0), lines: new Float32Array(0) }); continue; }
    const slab = sec.extrude(0.0005); const m1 = slab.translate([0, 0, pos - 0.00025]); const m2 = m1.transform(Rinv); keep.push(slab, m1, m2);
    const mesh = m2.getMesh(); const np = mesh.numProp; const P = mesh.vertProperties; const vtx = new Float32Array((P.length / np) * 3);
    for (let i = 0, j = 0; i < P.length; i += np, j += 3) { vtx[j] = P[i]; vtx[j + 1] = P[i + 1]; vtx[j + 2] = P[i + 2]; }
    const lines = [];
    for (const poly of sec.toPolygons()) for (let k = 0; k < poly.length; k++) { const a = poly[k], c = poly[(k + 1) % poly.length]; lines.push(...toWorld(a[0], a[1], pos), ...toWorld(c[0], c[1], pos)); }
    out.push({ name: b.name, vertices: vtx, triangles: Uint32Array.from(mesh.triVerts), lines: Float32Array.from(lines) });
  }
  for (const x of keep) { try { x.delete(); } catch { /* */ } }
  return out;
}

// Outline of one flat face as closed 2D loops (mm), seen from outside the part
export function faceOutline(bodyName, g) {
  const b = lastBodies.find((x) => x.name === bodyName); if (!b) throw new Error('That part is gone.');
  const topo = topoOf(b.shape); const fi = topo.faceInfo[g]; if (!fi?.normal) throw new Error('Pick a flat face.');
  const fr = frameFromFace(fi.center, fi.normal); const to2 = (p) => { const d = sub(p, fr.o); return [dot(d, fr.x), dot(d, fr.y)]; };
  const pieces = topo.edges.filter((e) => e.faces[0] === g || e.faces[1] === g).map((e) => e.pts.map(to2));
  const near = (a, c) => Math.hypot(a[0] - c[0], a[1] - c[1]) < 1e-4;
  const loops = [];
  while (pieces.length) {
    let L = pieces.shift();
    for (let guard = 0; guard < 10000 && !(L.length > 2 && near(L[0], L[L.length - 1])); guard++) {
      const end = L[L.length - 1]; const i = pieces.findIndex((p) => near(p[0], end) || near(p[p.length - 1], end)); if (i < 0) break;
      const p = pieces.splice(i, 1)[0]; L = L.concat((near(p[0], end) ? p : p.slice().reverse()).slice(1));
    }
    if (near(L[0], L[L.length - 1])) L = L.slice(0, -1);
    if (L.length >= 2) loops.push(L);
  }
  return loops;
}

export function exportSTL(which = 'all') {
  const bodies = which === 'all' ? lastBodies : lastBodies.filter((b) => b.name === which);
  if (!bodies.length) throw new Error('Nothing to export yet.');
  let n = 0; const meshes = bodies.map((b) => { const m = b.shape.getMesh(); n += m.triVerts.length / 3; return m; });
  const buf = new ArrayBuffer(84 + n * 50); const dv = new DataView(buf);
  const head = 'Plato STL (mm)'; for (let i = 0; i < head.length; i++) dv.setUint8(i, head.charCodeAt(i));
  dv.setUint32(80, n, true); let o = 84;
  for (const m of meshes) {
    const P = m.vertProperties, np = m.numProp, Tv = m.triVerts;
    const at = (i) => [P[i * np], P[i * np + 1], P[i * np + 2]];
    for (let t = 0; t < Tv.length; t += 3) {
      const a = at(Tv[t]), b = at(Tv[t + 1]), c = at(Tv[t + 2]);
      const nn = norm(cross(sub(b, a), sub(c, a)));
      for (const vv of [nn, a, b, c]) for (const x of vv) { dv.setFloat32(o, x, true); o += 4; }
      dv.setUint16(o, 0, true); o += 2;
    }
  }
  return buf;
}

if (typeof self !== 'undefined' && typeof window === 'undefined' && typeof self.postMessage === 'function') self.onmessage = async (ev) => {
  const msg = ev.data;
  try {
    if (msg.type === 'init') { await init(msg.wasmUrl); postMessage({ type: 'ready' }); return; }
    if (msg.type === 'build') {
      const t0 = performance.now(); const out = build(msg.doc);
      const transfer = out.meshes.flatMap((m) => [m.vertices.buffer, m.normals.buffer, m.triangles.buffer, m.lines.buffer, m.faceGroups.buffer, m.edgeGroups.buffer]);
      postMessage({ type: 'built', id: msg.id, ...out, ms: performance.now() - t0 }, transfer);
    } else if (msg.type === 'faceOutline') {
      postMessage({ type: 'outline', id: msg.id, loops: faceOutline(msg.body, msg.face) });
    } else if (msg.type === 'section') {
      const caps = section(msg.axis, msg.pos);
      postMessage({ type: 'sectioned', id: msg.id, caps }, caps.flatMap((c) => [c.vertices.buffer, c.triangles.buffer, c.lines.buffer]));
    } else if (msg.type === 'export') {
      const buf = exportSTL(msg.which || 'all');
      postMessage({ type: 'exported', id: msg.id, format: 'stl', buf }, [buf]);
    }
  } catch (e) {
    postMessage({ type: 'fatal', id: msg.id, error: String(e?.message || e) });
  }
};
