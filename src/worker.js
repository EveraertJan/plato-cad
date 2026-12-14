// Geometry worker: rebuilds the feature history with OpenCascade (exact B-rep, via replicad).
import opencascade from 'replicad-opencascadejs';
import * as r from 'replicad';
import { evalParams, evaluate } from './expr.js';
import { solveSketch, extractRegions } from './solver.js';
import { makeZip } from './zip.js';
import { matchEdges, matchFace, frameFromFace, makeFaceRef, makeEdgeRef } from './match.js';

let lastBodies = [];
// Results are remembered per part: a step whose inputs (its settings, the parameters, and the part it works on) haven't
// changed reuses its stored shape. So editing one part only recalculates that part.
let shapeCache = new Map(); let meshCache = new Map(); let gen = 0;
const KEEP_BUILDS = 40, MAX_ENTRIES = 600; // how long unused results stay remembered (turned-off parts, undo)
function H(...xs) { let h1 = 0xdeadbeef, h2 = 0x41c6ce57; for (const x of xs) { const t = String(x); for (let i = 0; i < t.length; i++) { const c = t.charCodeAt(i); h1 = Math.imul(h1 ^ c, 2654435761); h2 = Math.imul(h2 ^ c, 1597334677); } h1 = Math.imul(h1 ^ 0x9e37, 2246822507); } return (h2 >>> 0).toString(36) + (h1 >>> 0).toString(36); }
const featKey = (f) => { const { name, owner, bodyName, suppressed, ...rest } = f; return JSON.stringify(rest); };
let quality = { tolerance: 0.03, angularTolerance: 0.15 };
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a, b, k = 1) => [a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const len = (a) => Math.hypot(a[0], a[1], a[2]);
const norm = (a) => { const l = len(a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
const T = (v) => v.toTuple();

async function init(wasmUrl) {
  const res = await fetch(wasmUrl);
  let total = Number(res.headers.get('content-length')) || 0; if (total < 2e7) total = 22942327; // compressed transfers report the smaller size
  const reader = res.body.getReader(); const chunks = []; let loaded = 0; let lastPost = 0;
  for (;;) { const { done, value } = await reader.read(); if (done) break; chunks.push(value); loaded += value.length; if (loaded - lastPost > 250000) { if (loaded > total) total = loaded; postMessage({ type: 'progress', loaded, total }); lastPost = loaded; } }
  const buf = new Uint8Array(loaded); let o = 0; for (const c of chunks) { buf.set(c, o); o += c.length; }
  postMessage({ type: 'progress', loaded, total: loaded });
  const oc = await opencascade({ wasmBinary: buf.buffer, locateFile: () => wasmUrl });
  r.setOC(oc);
}
export function setOC(oc) { r.setOC(oc); }

const NAMED = {
  XY: { o: [0, 0, 0], x: [1, 0, 0], y: [0, 1, 0], n: [0, 0, 1] },
  XZ: { o: [0, 0, 0], x: [1, 0, 0], y: [0, 0, 1], n: [0, -1, 0] },
  YZ: { o: [0, 0, 0], x: [0, 1, 0], y: [0, 0, 1], n: [1, 0, 0] },
};
const plane = (fr, o = fr.o) => new r.Plane(o, fr.x, fr.n);
const to3 = (fr, x, y) => add(add(fr.o, fr.x, x), fr.y, y);

// ---------------------------------------------------------------- topology helpers
function circumcenter(A, B, C) {
  const ab = sub(B, A), ac = sub(C, A); const nn = cross(ab, ac); const d2 = 2 * dot(nn, nn); if (d2 < 1e-12) return null;
  const t = add(cross(nn, ab).map((x) => x * dot(ac, ac)), cross(ac, nn), dot(ab, ab));
  return add(A, t.map((x) => x / d2));
}
function edgeInfo(e) {
  const type = e.geomType; const a = T(e.startPoint), b = T(e.endPoint);
  const info = { type: type === 'LINE' ? 'LINE' : type === 'CIRCLE' ? 'CIRCLE' : 'CURVE', a, b, mid: T(e.pointAt(0.5)), dir: null };
  if (info.type === 'LINE') info.dir = norm(sub(b, a));
  if (info.type === 'CIRCLE') {
    const p0 = T(e.pointAt(0)), p1 = T(e.pointAt(0.33)), p2 = T(e.pointAt(0.66)); const c = circumcenter(p0, p1, p2);
    if (c) { info.center = c; info.r = len(sub(p0, c)); info.dir = norm(cross(sub(p1, p0), sub(p2, p0))); if (len(sub(a, b)) < 1e-6) info.mid = c; }
  }
  return info;
}
function faceInfo(f) { let normal = null; if (f.geomType === 'PLANE') normal = norm(T(f.normalAt())); return { normal, center: T(f.center) }; }
// Faces, edges and which faces each edge joins (seams of round faces only touch one face and are hidden)
function topology(shape) {
  if (shape.__topo) return shape.__topo;
  const faces = shape.faces, edges = shape.edges;
  const eIdx = new Map(); edges.forEach((e, i) => { const h = e.hashCode; if (!eIdx.has(h)) eIdx.set(h, i); });
  const adj = edges.map(() => []);
  faces.forEach((f, fi) => { for (const e of f.edges) { const i = eIdx.get(e.hashCode); if (i != null && !adj[i].includes(fi)) adj[i].push(fi); } });
  const finfo = faces.map(faceInfo);
  const einfo = edges.map((e, i) => {
    const fs = adj[i]; let tangent = fs.length < 2;
    // smooth joins (e.g. a fillet meeting a flat face) aren't drawn, like on paper
    if (!tangent && fs.length === 2) { try { const m = e.pointAt(0.5); const n1 = faces[fs[0]].normalAt(m), n2 = faces[fs[1]].normalAt(m); tangent = Math.abs(dot(norm(T(n1)), norm(T(n2)))) > 0.9995; } catch { /* keep */ } }
    return { ...edgeInfo(e), faces: fs.length === 1 ? [fs[0], fs[0]] : fs.slice(0, 2), tangent };
  });
  shape.__topo = { faces, edges, finfo, einfo, eIdx };
  return shape.__topo;
}
const boundsOf = (s) => s.boundingBox.bounds;

// ---------------------------------------------------------------- 2D profiles
function profileDrawing(sketch) {
  const regions = extractRegions(sketch);
  if (!regions.length) throw new Error('The sketch has no closed shape. Make sure the lines connect into a loop.');
  const toDrawing = (f) => {
    if (f.kind === 'circle') return r.drawCircle(f.r).translate(f.c[0], f.c[1]);
    let pen = r.draw(f.pts[0]); for (let i = 1; i < f.pts.length; i++) pen = pen.lineTo(f.pts[i]); return pen.close();
  };
  const maxDepth = Math.max(...regions.map((f) => f.depth)); let dr = null;
  for (let d = 0; d <= maxDepth; d++) for (const f of regions.filter((g) => g.depth === d)) { const x = toDrawing(f); dr = d % 2 === 0 ? (dr ? dr.fuse(x) : x) : dr ? dr.cut(x) : dr; }
  return dr;
}
function sketchFaces(sk) { return sk.sketches ? sk.sketches.map((s) => s.face()) : [sk.face()]; }
// Round the edges that run along an extrusion (its sides), leaving the two end faces sharp
function roundSides(solid, rad, startO, n, dist) {
  if (!(rad > 0)) return solid;
  const tp = topology(solid); const keep = new Set();
  const onCap = (x) => Math.abs(x) < 1e-5 || Math.abs(x - dist) < 1e-5;
  tp.einfo.forEach((e, i) => {
    if (e.tangent) return; const da = dot(sub(e.a, startO), n), db = dot(sub(e.b, startO), n), dm = dot(sub(e.mid, startO), n);
    if (onCap(da) && onCap(db) && onCap(dm)) return; keep.add(tp.edges[i].hashCode);
  });
  if (!keep.size) return solid;
  try { return solid.fillet((e) => (keep.has(e.hashCode) ? rad : null)); }
  catch { throw new Error('Round corners: that radius is too big for this shape. Try a smaller one.'); }
}

// ---------------------------------------------------------------- face sketch helpers
function faceSketchRefs(face, fr) {
  const to2 = (p) => { const d = sub(p, fr.o); return [dot(d, fr.x), dot(d, fr.y)]; };
  const pts = []; const outline = [];
  const addPt = (p) => { const q = to2(p); if (!pts.some((s) => Math.hypot(s[0] - q[0], s[1] - q[1]) < 1e-4)) pts.push(q); };
  for (const e of face.edges) {
    const info = edgeInfo(e);
    if (info.type === 'LINE') { addPt(info.a); addPt(info.b); outline.push(...to2(info.a), ...to2(info.b)); continue; }
    if (info.type === 'CIRCLE' && info.center) addPt(info.center);
    if (!(len(sub(info.a, info.b)) < 1e-6)) { addPt(info.a); addPt(info.b); }
    let prev = to2(T(e.pointAt(0))); for (let i = 1; i <= 32; i++) { const q = to2(T(e.pointAt(i / 32))); outline.push(...prev, ...q); prev = q; }
  }
  return { pts, outline };
}
function syncRefPoints(sk, pts) {
  const old = sk.points.filter((p) => p.ref); const pairs = [];
  old.forEach((o, i) => pts.forEach((q, j) => pairs.push([Math.hypot(o.x - q[0], o.y - q[1]), i, j])));
  pairs.sort((a, b) => a[0] - b[0]);
  const oi = new Set(), nj = new Set(); const assign = new Map();
  for (const [, i, j] of pairs) { if (oi.has(i) || nj.has(j)) continue; oi.add(i); nj.add(j); assign.set(j, old[i].id); }
  const usedIds = new Set(); sk.constraints.forEach((c) => c.refs.forEach((x) => usedIds.add(x))); sk.lines.forEach((l) => { usedIds.add(l.p1); usedIds.add(l.p2); }); sk.circles.forEach((c) => usedIds.add(c.c));
  let n = 0; const taken = new Set([...sk.points.map((p) => p.id), ...assign.values()]);
  const fresh = () => { let id; do { id = 'r' + n++; } while (taken.has(id)); taken.add(id); return id; };
  const out = pts.map((q, j) => ({ id: assign.get(j) || fresh(), x: q[0], y: q[1], ref: true }));
  old.forEach((o, i) => { if (!oi.has(i) && usedIds.has(o.id)) out.push({ ...o }); });
  sk.points = [...sk.points.filter((p) => !p.ref), ...out];
  return out;
}

// ---------------------------------------------------------------- shell / edge finders
function openFaceFinder(shape, which) {
  const [[x0, y0, z0], [x1, y1, z1]] = boundsOf(shape);
  const map = { top: ['XY', [0, 0, z1]], bottom: ['XY', [0, 0, z0]], front: ['XZ', [0, y0, 0]], back: ['XZ', [0, y1, 0]], left: ['YZ', [x0, 0, 0]], right: ['YZ', [x1, 0, 0]] };
  const one = (k) => (g) => g.inPlane(map[k][0], map[k][1]);
  if (which === 'topbottom') return (f) => f.either([one('top'), one('bottom')]);
  return (f) => one(map[which] ? which : 'top')(f);
}
function groupEdges(tp, bb, which) {
  const near = (a, b) => Math.abs(a - b) < 1e-4;
  return tp.einfo.map((e, k) => k).filter((k) => {
    const e = tp.einfo[k]; if (e.tangent) return false;
    if (which === 'vertical') return e.type === 'LINE' && Math.abs(e.dir[2]) > 0.9999;
    if (which === 'top') return [e.a, e.b, e.mid].every((p) => near(p[2], bb[1][2]));
    if (which === 'bottom') return [e.a, e.b, e.mid].every((p) => near(p[2], bb[0][2]));
    return true;
  });
}
// Shell: the normal OpenCascade offset first; if that fails (e.g. a small chamfer under a thicker wall), retry in intersection mode
function shellSolid(sh, t, which) {
  try { const out = sh.shell(t, openFaceFinder(sh, which)); if (r.measureVolume(out) > 1e-6) return out; } catch { /* retry below */ }
  const oc = r.getOC(); const finder = openFaceFinder(sh, which)(new r.FaceFinder()); const faces = finder.find(sh);
  if (!faces.length) throw new Error('There is no flat face on that side to leave open.');
  const list = new oc.NCollection_List_TopoDS_Shape(); faces.forEach((f) => list.Append(f.wrapped));
  const b = new oc.BRepOffsetAPI_MakeThickSolid();
  try {
    b.MakeThickSolidByJoin(sh.wrapped, list, -t, 1e-3, oc.BRepOffset_Mode.BRepOffset_Skin, true, false, oc.GeomAbs_JoinType.GeomAbs_Arc, false);
    const out = r.cast(b.Shape()); if (!(r.measureVolume(out) > 1e-6)) throw new Error('empty'); return out;
  } finally { list.delete(); b.delete(); }
}
// Rotate a vector around a unit axis (Rodrigues)
function rotVec(p, k, deg) { const a = (deg * Math.PI) / 180, c = Math.cos(a), sn = Math.sin(a); return add(add(p.map((x) => x * c), cross(k, p), sn), k, dot(k, p) * (1 - c)); }
// Turn a sketch plane around its own origin: tilt around its X, then its (new) Y, then turn around its normal
function rotateFrame(fr, f, v) {
  const deg = (k, label) => (f[k] != null && String(f[k]).trim() !== '' ? v(f[k], label) : 0);
  const ax = deg('rx', 'Tilt around sketch X'), ay = deg('ry', 'Tilt around sketch Y'), az = deg('rz', 'Turn in its plane');
  let { x, y, n } = fr;
  if (ax) { y = rotVec(y, x, ax); n = rotVec(n, x, ax); }
  if (ay) { x = rotVec(x, y, ay); n = rotVec(n, y, ay); }
  if (az) { x = rotVec(x, n, az); y = rotVec(y, n, az); }
  return ax || ay || az ? { ...fr, x: norm(x), y: norm(y), n: norm(n) } : fr;
}
// Turn a placed box or cylinder around its own position point: first X, then Y, then Z (in degrees)
function placeRotation(solid, f, v, pivot) {
  const deg = (k, label) => (f[k] != null && String(f[k]).trim() !== '' ? v(f[k], label) : 0);
  const a = [deg('rx', 'Rotate around X'), deg('ry', 'Rotate around Y'), deg('rz', 'Rotate around Z')];
  [[1, 0, 0], [0, 1, 0], [0, 0, 1]].forEach((dir, i) => { if (Math.abs(a[i] % 360) > 1e-9) solid = solid.rotate(a[i], pivot, dir); });
  return solid;
}
const niceError = (e, f) => {
  const m = String(e?.message || e);
  const ours = /^(Pick|The |There|Body|Part|This |Nothing|No |Round|Angle|Sizes|Wall|Must|Distance|Top size|A dimension|Can’t|\d+ of)/.test(m);
  if (!ours) {
    if (f.type === 'fillet') return 'Couldn’t round these edges. Try a smaller radius, or round before the shell.';
    if (f.type === 'chamfer') return 'Couldn’t bevel these edges. Try a smaller distance.';
    if (f.type === 'shell') return 'Couldn’t hollow this out. Try a thinner wall, or do round edges after the shell.';
    if (f.type === 'revolve') return 'Couldn’t revolve this sketch. Check it doesn’t cross the axis.';
  }
  return m.length > 180 ? m.slice(0, 180) + '…' : m;
};

// ---------------------------------------------------------------- build
export function build(doc) {
  const { scope, errors: paramErrors } = evalParams(doc.params || []);
  const v = (expr, label) => { try { return evaluate(expr, scope); } catch (e) { throw new Error(`${label}: ${e.message}`); } };
  if (doc.quality === 'fine') quality = { tolerance: 0.01, angularTolerance: 0.06 };
  else if (doc.quality === 'draft') quality = { tolerance: 0.1, angularTolerance: 0.35 };
  else quality = { tolerance: 0.03, angularTolerance: 0.15 };
  // a part is named after the step that creates it (its id), so names, on/off and grouping never shift to another part
  const bodies = []; const results = []; const sketches = {}; let bodyCounter = 0; const created = [];
  class HiddenTarget { constructor(name) { this.name = name; } }
  const skippedSketch = new Map(); // sketches of parts that are off
  const scopeKey = JSON.stringify(scope) + '|' + JSON.stringify(quality);
  gen++;
  const cached = (key, make) => {
    let e = shapeCache.get(key);
    if (!e) { try { e = { v: make() }; } catch (err) { e = { err }; } shapeCache.set(key, e); } // failures are remembered too
    e.gen = gen; if (e.err) throw e.err; return e.v;
  };
  const hidden = new Set(doc.hiddenBodies || []); const labels = doc.bodyLabels || {};
  const defaultName = /^(Extrude|Revolve|Box|Cylinder|Block|Cut|Sketch) ?\d*$/;
  const labelFor = (name, f) => labels[name] || ((f.name || '').trim() && !defaultName.test(f.name.trim()) ? f.name.trim() : `Part ${bodyCounter}`);
  const makesPart = (f) => ['extrude', 'revolve', 'box', 'cylinder'].includes(f.type) && ((f.mode || 'add') === 'new' || ((f.mode || 'add') === 'add' && !created.length));
  const targetBody = (f) => {
    if (!created.length) throw new Error('There is no solid yet. Start with an extrude, box or cylinder.');
    const name = f.body != null && f.body !== '' && f.body !== 'last' ? f.body : created[created.length - 1];
    if (hidden.has(name)) throw new HiddenTarget(name); // works on a part that is turned off: skip it too
    const i = bodies.findIndex((b) => b.name === name);
    if (i < 0) throw new Error(`Part “${labels[name] || name}” doesn’t exist (anymore). Pick another part.`);
    return i;
  };
  const overlaps = (a, b) => { const A = boundsOf(a), B = boundsOf(b); return [0, 1, 2].every((k) => A[0][k] <= B[1][k] + 1e-6 && B[0][k] <= A[1][k] + 1e-6); };
  // make() builds the new solid; it only runs when the result isn't remembered yet
  const addSolid = (f, make, toolSig) => {
    const mode = f.mode || 'add'; let tool = null; const getTool = () => (tool ??= make());
    if (makesPart(f)) {
      const name = f.id; ++bodyCounter; created.push(name); const sig = H('new', toolSig);
      bodies.push({ name, label: labelFor(name, f), shape: cached(sig, getTool), sig }); return [name];
    }
    if (mode === 'add') { const b = bodies[targetBody(f)]; const sig = H(b.sig, 'add', toolSig); b.shape = cached(sig, () => b.shape.fuse(getTool())); b.sig = sig; return [b.name]; }
    if (!bodies.length) { if (created.length) throw new HiddenTarget(created[created.length - 1]); throw new Error('Nothing to cut from yet.'); } // only parts that are off
    const hit = []; const only = f.body && f.body !== 'last' ? f.body : null; // a cut can be limited to one part
    if (only && hidden.has(only)) throw new HiddenTarget(only);
    if (only && !bodies.some((b) => b.name === only)) throw new Error(`Part “${labels[only] || only}” doesn’t exist (anymore). Pick another part.`);
    for (const b of bodies) {
      if (only && b.name !== only) continue;
      const sig = H(b.sig, 'cut', toolSig);
      const e = cached(sig, () => (overlaps(b.shape, getTool()) ? { hit: true, shape: b.shape.cut(getTool()) } : { hit: false }));
      if (e.hit) { b.shape = e.shape; b.sig = sig; hit.push(b.name); }
    }
    return hit;
  };
  const stopAt = doc.rollback ?? Infinity;
  for (let fi = 0; fi < doc.features.length; fi++) {
    const f = doc.features[fi];
    if (fi >= stopAt) { results.push({ id: f.id, state: 'rolled' }); continue; }
    if (f.suppressed) { results.push({ id: f.id, state: 'suppressed' }); continue; }
    // part turned off: skip the step that makes it (and, below, every step that works on it); sketches follow their part
    if (makesPart(f) && hidden.has(f.id)) { bodyCounter++; created.push(f.id); results.push({ id: f.id, state: 'hidden', bodies: [f.id] }); continue; }
    if (f.type === 'sketch' && f.owner && hidden.has(f.owner)) { skippedSketch.set(f.id, f.owner); results.push({ id: f.id, state: 'hidden', bodies: [f.owner] }); continue; }
    if ((f.type === 'extrude' || f.type === 'revolve') && skippedSketch.has(f.sketchId) && !makesPart(f)) { results.push({ id: f.id, state: 'hidden', bodies: [skippedSketch.get(f.sketchId)] }); continue; }
    const fkey = featKey(f);
    try {
      if (f.type === 'sketch') {
        const sk = JSON.parse(JSON.stringify(f.sketch));
        let frame, refPts = null, outline = null, faceRef = null;
        if (f.plane === 'face') {
          const ref = f.face; if (!ref) throw new Error('Pick a face for this sketch.');
          const bi = bodies.findIndex((b) => b.name === ref.body);
          if (bi < 0) throw new Error(hidden.has(ref.body) ? `This sketch sits on ${labels[ref.body] || ref.body}, which is turned off.` : `The body this sketch sits on (${ref.body}) isn’t there at this point.`);
          const tp = topology(bodies[bi].shape); const idx = matchFace(ref, tp.finfo, boundsOf(bodies[bi].shape));
          if (idx < 0) throw new Error('Can’t find the face this sketch was on any more. Select the sketch and pick a face again.');
          const fc = tp.finfo[idx]; frame = frameFromFace(fc.center, fc.normal);
          faceRef = { body: ref.body, ...makeFaceRef(fc, boundsOf(bodies[bi].shape)), frame };
          const fr = faceSketchRefs(tp.faces[idx], frame); refPts = syncRefPoints(sk, fr.pts); outline = fr.outline;
        } else frame = { ...NAMED[f.plane || 'XY'] };
        frame = { ...frame, o: add(frame.o, frame.n, v(f.offset || 0, 'Offset')) };
        { const sx = v(f.shiftX || 0, 'Shift X'), sy = v(f.shiftY || 0, 'Shift Y'); if (sx || sy) frame = { ...frame, o: add(add(frame.o, frame.x, sx), frame.y, sy) }; }
        frame = rotateFrame(frame, f, v);
        const st = solveSketch(sk, scope);
        if (!st.ok) throw new Error('The sketch constraints can’t all be satisfied. Open the sketch to fix it.');
        const dimErr = Object.values(st.dimErrors)[0]; if (dimErr) throw new Error('A dimension has a problem: ' + dimErr);
        sketches[f.id] = { sk, frame, sig: H(fkey, scopeKey, f.plane === 'face' ? bodies.find((b) => b.name === f.face.body)?.sig : '') };
        results.push({ id: f.id, state: 'ok', dof: st.dof, frame, refPts, outline, faceRef, bodies: f.plane === 'face' ? [f.face.body] : [] });
      } else if (f.type === 'extrude') {
        const s = sketches[f.sketchId];
        if (!s) throw new Error('Pick a sketch to extrude (it must come before this step and work).');
        const d = f.throughAll ? 1000 : v(f.distance, 'Distance');
        if (d <= 0) throw new Error('Distance must be more than 0');
        const cr = f.corner ? v(f.corner, 'Round corners') : 0; if (cr < 0) throw new Error('Round corners can’t be negative');
        let taper = 1;
        if (!f.throughAll && f.taper != null && String(f.taper).trim() !== '') { taper = v(f.taper, 'Top size') / 100; if (taper < 0) throw new Error('Top size can’t be negative'); if (taper > 10) throw new Error('Top size is too big (max 1000%)'); }
        const make = () => { const fr = s.frame; let dr = profileDrawing(s.sk);
        const tapered = Math.abs(taper - 1) > 1e-9;
        // a taper scales around the middle of the shape: move that middle onto the plane origin first
        let c2 = [0, 0]; if (tapered) { const bb = dr.boundingBox.bounds; c2 = [(bb[0][0] + bb[1][0]) / 2, (bb[0][1] + bb[1][1]) / 2]; dr = dr.translate(-c2[0], -c2[1]); }
        const sym = f.direction === 'symmetric' || f.throughAll; const rev = f.direction === 'reverse';
        const piece = (startShift, dist, factor) => {
          const o = add(to3(fr, c2[0], c2[1]), fr.n, startShift);
          const opts = Math.abs(factor - 1) > 1e-9 ? { extrusionProfile: { profile: 'linear', endFactor: Math.max(factor, 1e-3) } } : undefined;
          const sol = dr.sketchOnPlane(plane(fr, o)).extrude(dist, opts);
          return roundSides(sol, cr, o, dist >= 0 ? fr.n : fr.n.map((x) => -x), Math.abs(dist));
        };
        let solid;
        if (sym && tapered) solid = piece(-d / 2, d, taper); // symmetric + taper: grows from one end to the other
        else if (sym) solid = piece(-d / 2, d, 1);
        else solid = piece(0, rev ? -d : d, taper);
        return solid; }; results.push({ id: f.id, state: 'ok', bodies: addSolid(f, make, H(fkey, s.sig, scopeKey)) });
      } else if (f.type === 'revolve') {
        const s = sketches[f.sketchId];
        if (!s) throw new Error('Pick a sketch to revolve (it must come before this step and work).');
        const ang = v(f.angle ?? 360, 'Angle'); if (!(Math.abs(ang) > 0.01) || Math.abs(ang) > 360) throw new Error('Angle must be between 0 and 360°');
        let P = [0, 0], D = [0, 1], axisLine = null;
        if (f.axis === 'x') D = [1, 0];
        else if (f.axis && f.axis !== 'y') {
          const l = s.sk.lines.find((x) => x.id === f.axis); if (!l) throw new Error('The axis line isn’t in the sketch any more. Pick another axis.');
          const a2 = s.sk.points.find((p) => p.id === l.p1), b2 = s.sk.points.find((p) => p.id === l.p2); const L = Math.hypot(b2.x - a2.x, b2.y - a2.y);
          if (L < 1e-9) throw new Error('The axis line has no length.'); P = [a2.x, a2.y]; D = [(b2.x - a2.x) / L, (b2.y - a2.y) / L]; axisLine = l;
        }
        const sk2 = axisLine?.construction ? { ...s.sk, lines: s.sk.lines.filter((l) => l.id !== axisLine.id) } : s.sk;
        const regions = extractRegions(sk2); const R = [D[1], -D[0]]; const sd = [];
        for (const g of regions) {
          if (g.kind === 'circle') { const m = (g.c[0] - P[0]) * R[0] + (g.c[1] - P[1]) * R[1]; sd.push(m - g.r, m + g.r); }
          else for (const q of g.pts) sd.push((q[0] - P[0]) * R[0] + (q[1] - P[1]) * R[1]);
        }
        if (Math.min(...sd) < -1e-6 && Math.max(...sd) > 1e-6) throw new Error('The shape crosses the axis. Keep it on one side of the axis (it may touch it).');
        const make = () => { const dr = profileDrawing(sk2);
        const fr = s.frame; const O = to3(fr, P[0], P[1]); const Dir = norm([0, 1, 2].map((k) => fr.x[k] * D[0] + fr.y[k] * D[1]));
        let solid = null;
        for (const face of sketchFaces(dr.sketchOnPlane(plane(fr)))) { const part = r.revolution(face, O, Dir, ang); solid = solid ? solid.fuse(part) : part; }
        return solid; }; results.push({ id: f.id, state: 'ok', bodies: addSolid(f, make, H(fkey, s.sig, scopeKey)) });
      } else if (f.type === 'box') {
        const sx = v(f.sx, 'Width'), sy = v(f.sy, 'Depth'), sz = v(f.sz, 'Height');
        if (sx <= 0 || sy <= 0 || sz <= 0) throw new Error('Sizes must be more than 0');
        const x = v(f.x || 0, 'X'), y = v(f.y || 0, 'Y'), z = v(f.z || 0, 'Z');
        const ox = f.centered ? x - sx / 2 : x, oy = f.centered ? y - sy / 2 : y;
        const cr = f.corner ? v(f.corner, 'Round corners') : 0;
        if (cr > 0 && cr * 2 >= Math.min(sx, sy) - 1e-9) throw new Error('Round corners must be less than half the width and depth.');
        const make = () => { let solid = r.makeBox([ox, oy, z], [ox + sx, oy + sy, z + sz]);
        solid = roundSides(solid, cr, [0, 0, z], [0, 0, 1], sz);
        solid = placeRotation(solid, f, v, [x, y, z]);
        return solid; }; results.push({ id: f.id, state: 'ok', bodies: addSolid(f, make, H(fkey, scopeKey)) });
      } else if (f.type === 'cylinder') {
        const dia = v(f.d, 'Diameter'), h = v(f.h, 'Height');
        if (dia <= 0 || h <= 0) throw new Error('Sizes must be more than 0');
        const base = [v(f.x || 0, 'X'), v(f.y || 0, 'Y'), v(f.z || 0, 'Z')];
        const make = () => placeRotation(r.makeCylinder(dia / 2, h, base, [0, 0, 1]), f, v, base);
        results.push({ id: f.id, state: 'ok', bodies: addSolid(f, make, H(fkey, scopeKey)) });
      } else if (f.type === 'shell') {
        const i = targetBody(f); const t = v(f.thickness, 'Wall');
        if (t <= 0) throw new Error('Wall must be more than 0');
        { const b = bodies[i]; const sig = H(b.sig, fkey, scopeKey); b.shape = cached(sig, () => shellSolid(b.shape, t, f.open || 'top')); b.sig = sig; }
        results.push({ id: f.id, state: 'ok', bodies: [bodies[i].name] });
      } else if (f.type === 'fillet' || f.type === 'chamfer') {
        const i = targetBody(f); const dd = v(f.radius, f.type === 'fillet' ? 'Radius' : 'Distance');
        if (dd <= 0) throw new Error('Must be more than 0');
        const b = bodies[i]; const sig = H(b.sig, fkey, scopeKey);
        const e = cached(sig, () => {
          const sh = b.shape; const tp = topology(sh); const bb = boundsOf(sh);
          let idx, newPicks;
          if (f.edges === 'pick') {
            const picks = f.picks || []; if (!picks.length) throw new Error('No edges picked yet. Click “Pick edges in 3D”, then click edges.');
            idx = matchEdges(picks, tp.einfo, bb);
            const lost = idx.filter((x) => x < 0).length;
            if (lost) throw new Error(`${lost} of the picked edges can’t be found after the change. Pick them again.`);
            newPicks = idx.map((k) => makeEdgeRef(tp.einfo[k], bb));
          } else idx = groupEdges(tp, bb, f.edges || 'vertical');
          if (!idx.length) throw new Error('No edges match this choice.');
          const hs = new Set(idx.map((k) => tp.edges[k].hashCode)); const fn = (ed) => (hs.has(ed.hashCode) ? dd : null);
          return { shape: f.type === 'fillet' ? sh.fillet(fn) : sh.chamfer(fn), picks: newPicks };
        });
        b.shape = e.shape; b.sig = sig;
        results.push({ id: f.id, state: 'ok', bodies: [b.name], picks: f.edges === 'pick' ? e.picks : undefined });
      } else results.push({ id: f.id, state: 'ok' });
    } catch (e) {
      if (e instanceof HiddenTarget) { results.push({ id: f.id, state: 'hidden', bodies: [e.name] }); continue; }
      results.push({ id: f.id, state: 'error', error: niceError(e, f) });
    }
  }
  lastBodies = bodies;
  const meshes = bodies.map((b) => { const k = H(b.sig, JSON.stringify(quality)); let e = meshCache.get(k); if (!e) { e = { v: meshBody(b) }; meshCache.set(k, e); } e.gen = gen; return { ...e.v, name: b.name, label: b.label }; });
  for (const c of [shapeCache, meshCache]) { // forget results unused for a while, oldest first
    for (const [k, e] of c) if (gen - e.gen > KEEP_BUILDS) c.delete(k);
    if (c.size > MAX_ENTRIES) [...c.entries()].sort((a, b) => a[1].gen - b[1].gen).slice(0, c.size - MAX_ENTRIES).forEach(([k]) => c.delete(k));
  }
  return { results, meshes, paramErrors, scope };
}

function meshBody(b) {
  const tp = topology(b.shape);
  const m = b.shape.mesh(quality);
  const e = b.shape.meshEdges(quality);
  const fIdx = new Map(); tp.faces.forEach((f, k) => { if (!fIdx.has(f.hashCode)) fIdx.set(f.hashCode, k); });
  const faceGroups = Int32Array.from(m.faceGroups.flatMap((g) => [g.start, g.count, fIdx.get(g.faceId) ?? -1]));
  // edge polylines → line segment pairs, minus seams and smooth joins
  const lines = []; const groups = [];
  for (const g of e.edgeGroups) {
    const k = tp.eIdx.get(g.edgeId); if (k == null || tp.einfo[k].tangent) continue;
    const start = lines.length / 3;
    for (let q = g.start + 1; q < g.start + g.count; q++) lines.push(e.lines[(q - 1) * 3], e.lines[(q - 1) * 3 + 1], e.lines[(q - 1) * 3 + 2], e.lines[q * 3], e.lines[q * 3 + 1], e.lines[q * 3 + 2]);
    groups.push(start, lines.length / 3 - start, k);
  }
  let volume = 0; try { volume = r.measureVolume(b.shape); } catch { /* */ }
  return { name: b.name, label: b.label, vertices: Float32Array.from(m.vertices), normals: Float32Array.from(m.normals), triangles: Uint32Array.from(m.triangles), lines: Float32Array.from(lines), faceGroups, edgeGroups: Int32Array.from(groups), bounds: boundsOf(b.shape), volume, faceInfo: tp.finfo, edgeInfo: tp.einfo.map((x) => ({ type: x.type, a: x.a, b: x.b, mid: x.mid, dir: x.dir, faces: x.faces, tangent: x.tangent })) };
}

// ---------------------------------------------------------------- section caps: the exact cut faces at a plane
export function section(axis, pos) {
  const k = { x: 0, y: 1, z: 2 }[axis]; const out = [];
  for (const b of lastBodies) {
    const bb = boundsOf(b.shape); const empty = { name: b.name, vertices: new Float32Array(0), triangles: new Uint32Array(0), lines: new Float32Array(0) };
    if (pos <= bb[0][k] + 1e-6 || pos >= bb[1][k] - 1e-6) { out.push(empty); continue; }
    const lo = bb[0].map((x) => x - 10), hi = bb[1].map((x) => x + 10); lo[k] = pos; // remove everything above the cut
    let kept; try { kept = b.shape.cut(r.makeBox(lo, hi)); } catch { out.push(empty); continue; }
    const tp = topology(kept); const capIdx = new Set();
    tp.finfo.forEach((f, i) => { if (f.normal && Math.abs(Math.abs(f.normal[k]) - 1) < 1e-6 && Math.abs(f.center[k] - pos) < 1e-5) capIdx.add(i); });
    if (!capIdx.size) { out.push(empty); continue; }
    const m = kept.mesh(quality); const fIdx = new Map(tp.faces.map((f, i) => [f.hashCode, i]));
    const tris = []; for (const g of m.faceGroups) if (capIdx.has(fIdx.get(g.faceId))) for (let q = g.start; q < g.start + g.count; q++) tris.push(m.triangles[q]);
    const lines = [];
    for (const i of capIdx) for (const ed of tp.faces[i].edges) { let prev = T(ed.pointAt(0)); const n = ed.geomType === 'LINE' ? 1 : 48; for (let s = 1; s <= n; s++) { const q = T(ed.pointAt(s / n)); lines.push(...prev, ...q); prev = q; } }
    out.push({ name: b.name, vertices: Float32Array.from(m.vertices), triangles: Uint32Array.from(tris), lines: Float32Array.from(lines) });
  }
  return out;
}

// Outline of one flat face as closed 2D loops (mm), seen from outside the part
export function faceOutline(bodyName, g) {
  const b = lastBodies.find((x) => x.name === bodyName); if (!b) throw new Error('That part is gone.');
  const tp = topology(b.shape); const fi = tp.finfo[g]; if (!fi?.normal) throw new Error('Pick a flat face.');
  const fr = frameFromFace(fi.center, fi.normal); const to2 = (p) => { const d = sub(p, fr.o); return [dot(d, fr.x), dot(d, fr.y)]; };
  const pieces = tp.faces[g].edges.map((e) => { const n = e.geomType === 'LINE' ? 1 : 64; return Array.from({ length: n + 1 }, (_, s) => to2(T(e.pointAt(s / n)))); });
  const near = (a, c) => Math.hypot(a[0] - c[0], a[1] - c[1]) < 1e-4; const loops = [];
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

export async function exportFile(format, which = 'all') {
  const bodies = which === 'all' ? lastBodies : lastBodies.filter((b) => b.name === which);
  if (!bodies.length) throw new Error('Nothing to export yet.');
  if (format === 'step') {
    const blob = r.exportSTEP(bodies.map((b) => ({ shape: b.shape, name: b.label || b.name })));
    return await blob.arrayBuffer();
  }
  // export is finer than the screen; the smoothness setting scales both
  if (format === '3mf') return await make3MF(bodies);
  const fine = { tolerance: quality.tolerance / 3, angularTolerance: quality.angularTolerance / 1.5 };
  const shape = bodies.length === 1 ? bodies[0].shape : r.makeCompound(bodies.map((b) => b.shape));
  return await shape.blobSTL({ ...fine, binary: true }).arrayBuffer();
}

// 3MF: one zip with an XML model; every part is its own named object (slicers show them as separate parts)
const esc = (t) => String(t).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[c]);
async function make3MF(bodies) {
  const opts = { tolerance: quality.tolerance / 3, angularTolerance: quality.angularTolerance / 1.5 };
  const objs = bodies.map((b, i) => {
    const m = b.shape.mesh(opts); const key = new Map(); const remap = new Int32Array(m.vertices.length / 3); const vx = [];
    for (let k = 0; k < remap.length; k++) { // weld the copies at face borders so the mesh is closed
      const x = m.vertices[k * 3], y = m.vertices[k * 3 + 1], z = m.vertices[k * 3 + 2]; const h = `${Math.round(x * 1e4)},${Math.round(y * 1e4)},${Math.round(z * 1e4)}`;
      let j = key.get(h); if (j == null) { j = vx.length; key.set(h, j); vx.push(`<vertex x="${+x.toFixed(5)}" y="${+y.toFixed(5)}" z="${+z.toFixed(5)}"/>`); } remap[k] = j;
    }
    const tr = []; for (let t = 0; t < m.triangles.length; t += 3) { const a = remap[m.triangles[t]], c = remap[m.triangles[t + 1]], d = remap[m.triangles[t + 2]]; if (a !== c && c !== d && a !== d) tr.push(`<triangle v1="${a}" v2="${c}" v3="${d}"/>`); }
    return `<object id="${i + 1}" name="${esc(b.label || b.name)}" type="model"><mesh><vertices>${vx.join('')}</vertices><triangles>${tr.join('')}</triangles></mesh></object>`;
  });
  const model = `<?xml version="1.0" encoding="UTF-8"?>\n<model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02"><metadata name="Application">Plato</metadata><resources>${objs.join('')}</resources><build>${bodies.map((_, i) => `<item objectid="${i + 1}"/>`).join('')}</build></model>`;
  const types = '<?xml version="1.0" encoding="UTF-8"?>\n<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/></Types>';
  const rels = '<?xml version="1.0" encoding="UTF-8"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>';
  const enc = new TextEncoder();
  return await makeZip([{ name: '[Content_Types].xml', data: enc.encode(types) }, { name: '_rels/.rels', data: enc.encode(rels) }, { name: '3D/3dmodel.model', data: enc.encode(model) }]).arrayBuffer();
}

let ready = null;
if (typeof self !== 'undefined' && typeof window === 'undefined' && typeof self.postMessage === 'function') self.onmessage = async (ev) => {
  const msg = ev.data;
  try {
    if (msg.type === 'init') { ready = init(msg.wasmUrl); await ready; postMessage({ type: 'ready' }); return; }
    await ready;
    if (msg.type === 'build') {
      const t0 = performance.now(); const out = build(msg.doc);
      // meshes are copied, not transferred: the worker keeps them to reuse for parts that didn't change
      postMessage({ type: 'built', id: msg.id, ...out, ms: performance.now() - t0 });
    } else if (msg.type === 'faceOutline') {
      postMessage({ type: 'outline', id: msg.id, loops: faceOutline(msg.body, msg.face) });
    } else if (msg.type === 'section') {
      const caps = section(msg.axis, msg.pos);
      postMessage({ type: 'sectioned', id: msg.id, caps }, caps.flatMap((c) => [c.vertices.buffer, c.triangles.buffer, c.lines.buffer]));
    } else if (msg.type === 'export') {
      const fmt = msg.format || 'stl'; const buf = await exportFile(fmt, msg.which || 'all');
      postMessage({ type: 'exported', id: msg.id, format: fmt, buf }, [buf]);
    }
  } catch (e) {
    postMessage({ type: 'fatal', id: msg.id, error: String(e?.message || e) });
  }
};
