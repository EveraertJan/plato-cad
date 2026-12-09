// CAD kernel worker: rebuilds the feature history with OpenCascade (via replicad).
import opencascade from 'replicad-opencascadejs';
import * as r from 'replicad';
import { evalParams, evaluate } from './expr.js';
import { solveSketch, extractRegions } from './solver.js';
import { matchEdges, matchFace, frameFromFace } from './match.js';

let ready = null;
let lastBodies = [];

async function init(wasmUrl) {
  const progress = (loaded, total) => postMessage({ type: 'progress', loaded, total });
  const res = await fetch(wasmUrl);
  const total = Number(res.headers.get('content-length')) || 22942327;
  const reader = res.body.getReader(); const chunks = []; let loaded = 0; let lastPost = 0;
  for (;;) { const { done, value } = await reader.read(); if (done) break; chunks.push(value); loaded += value.length; if (loaded - lastPost > 500000) { progress(loaded, total); lastPost = loaded; } }
  const buf = new Uint8Array(loaded); let o = 0; for (const c of chunks) { buf.set(c, o); o += c.length; }
  progress(loaded, loaded);
  const oc = await opencascade({ wasmBinary: buf.buffer, locateFile: () => wasmUrl });
  r.setOC(oc);
}

const NAMED = {
  XY: { o: [0, 0, 0], x: [1, 0, 0], y: [0, 1, 0], n: [0, 0, 1] },
  XZ: { o: [0, 0, 0], x: [1, 0, 0], y: [0, 0, 1], n: [0, -1, 0] },
  YZ: { o: [0, 0, 0], x: [0, 1, 0], y: [0, 0, 1], n: [1, 0, 0] },
};
const T = (v) => v.toTuple();
const addv = (a, b, k = 1) => [a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k];
const dot3 = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
function edgeInfo(e) {
  const type = e.geomType; const a = T(e.startPoint), b = T(e.endPoint), mid = T(e.pointAt(0.5));
  let dir = null; if (type === 'LINE') { const d = [b[0] - a[0], b[1] - a[1], b[2] - a[2]]; const l = Math.hypot(...d) || 1; dir = d.map((v) => v / l); }
  return { type, a, b, mid, dir };
}
function faceInfo(f) {
  if (f.geomType !== 'PLANE') return { normal: null, center: T(f.center) };
  return { normal: T(f.normalAt()), center: T(f.center) };
}
function circumcenter(A, B, C) { // 3D circumcenter of triangle ABC
  const a = [A[0] - C[0], A[1] - C[1], A[2] - C[2]], b = [B[0] - C[0], B[1] - C[1], B[2] - C[2]];
  const cr = (u, v) => [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
  const axb = cr(a, b); const d = 2 * dot3(axb, axb); if (d < 1e-12) return null;
  const t = cr(addv(b.map((v) => v * dot3(a, a)), a, -dot3(b, b)), axb);
  return [C[0] + t[0] / d, C[1] + t[1] / d, C[2] + t[2] / d];
}
// Reference points and outline of a face, in the sketch frame
function faceSketchRefs(face, fr) {
  const to2 = (p) => { const d = [p[0] - fr.o[0], p[1] - fr.o[1], p[2] - fr.o[2]]; return [dot3(d, fr.x), dot3(d, fr.y)]; };
  const pts = []; const outline = [];
  const add = (p) => { const q = to2(p); if (!pts.some((r) => Math.hypot(r[0] - q[0], r[1] - q[1]) < 1e-4)) pts.push(q); };
  for (const e of face.edges) {
    const info = edgeInfo(e);
    if (info.type === 'LINE') { add(info.a); add(info.b); outline.push(...to2(info.a), ...to2(info.b)); continue; }
    const closed = Math.hypot(info.a[0] - info.b[0], info.a[1] - info.b[1], info.a[2] - info.b[2]) < 1e-6;
    if (!closed) { add(info.a); add(info.b); }
    if (info.type === 'CIRCLE') { const c = circumcenter(T(e.pointAt(0)), T(e.pointAt(0.33)), T(e.pointAt(0.66))); if (c) add(c); }
    let prev = to2(T(e.pointAt(0)));
    for (let i = 1; i <= 32; i++) { const q = to2(T(e.pointAt(i / 32))); outline.push(...prev, ...q); prev = q; }
  }
  return { pts, outline };
}
// keep ids of face reference points stable when the face changes
function syncRefPoints(sk, pts) {
  const old = sk.points.filter((p) => p.ref); const pairs = [];
  old.forEach((o, i) => pts.forEach((q, j) => pairs.push([Math.hypot(o.x - q[0], o.y - q[1]), i, j])));
  pairs.sort((a, b) => a[0] - b[0]);
  const oi = new Set(), nj = new Set(); const assign = new Map();
  for (const [, i, j] of pairs) { if (oi.has(i) || nj.has(j)) continue; oi.add(i); nj.add(j); assign.set(j, old[i].id); }
  const usedIds = new Set(); sk.constraints.forEach((c) => c.refs.forEach((r) => usedIds.add(r))); sk.lines.forEach((l) => { usedIds.add(l.p1); usedIds.add(l.p2); }); sk.circles.forEach((c) => usedIds.add(c.c));
  let n = 0; const fresh = () => { let id; do { id = 'r' + n++; } while (sk.points.some((p) => p.id === id) || [...assign.values()].includes(id)); return id; };
  const out = pts.map((q, j) => ({ id: assign.get(j) || fresh(), x: q[0], y: q[1], ref: true }));
  old.forEach((o, i) => { if (!oi.has(i) && usedIds.has(o.id)) out.push({ ...o }); });
  sk.points = [...sk.points.filter((p) => !p.ref), ...out];
  return out;
}

function profileDrawing(sketch) {
  const regions = extractRegions(sketch);
  if (!regions.length) throw new Error('The sketch has no closed shape. Make sure the lines connect into a loop.');
  const toDrawing = (f) => {
    if (f.kind === 'circle') return r.drawCircle(f.r).translate(f.c[0], f.c[1]);
    let pen = r.draw(f.pts[0]);
    for (let i = 1; i < f.pts.length; i++) pen = pen.lineTo(f.pts[i]);
    return pen.close();
  };
  const maxDepth = Math.max(...regions.map((f) => f.depth));
  let result = null;
  for (let d = 0; d <= maxDepth; d++) {
    for (const f of regions.filter((g) => g.depth === d)) {
      const dr = toDrawing(f);
      if (d % 2 === 0) result = result ? result.fuse(dr) : dr;
      else if (result) result = result.cut(dr);
    }
  }
  return result;
}

function bounds(shape) { return shape.boundingBox.bounds; }

function faceFinder(shape, which) {
  const [[x0, y0, z0], [x1, y1, z1]] = bounds(shape);
  const map = {
    top: ['XY', [0, 0, z1]], bottom: ['XY', [0, 0, z0]],
    front: ['XZ', [0, y0, 0]], back: ['XZ', [0, y1, 0]],
    left: ['YZ', [x0, 0, 0]], right: ['YZ', [x1, 0, 0]],
  };
  const [pl, o] = map[which];
  return (f) => f.inPlane(pl, o);
}

function edgeFinder(shape, which) {
  if (which === 'all') return undefined;
  const [[, , z0], [, , z1]] = bounds(shape);
  if (which === 'vertical') return (e) => e.inDirection('Z');
  if (which === 'top') return (e) => e.inPlane('XY', [0, 0, z1]);
  if (which === 'bottom') return (e) => e.inPlane('XY', [0, 0, z0]);
  throw new Error('Unknown edge set');
}

function niceError(e, f) {
  const m = String(e?.message || e);
  if (/fillet|chamfer/i.test(f.type) || /fillet/i.test(m)) return `Couldn’t round these edges. Try a smaller ${f.type === 'chamfer' ? 'distance' : 'radius'}, or put this step before the shell.`;
  if (f.type === 'shell') return 'Couldn’t hollow this out. Try a thinner wall, or do the fillet after the shell.';
  if (/Unknown parameter|Expected|Unexpected|Empty value|Bad number|not a number/.test(m)) return m;
  return m.length > 160 ? m.slice(0, 160) + '…' : m;
}

export function build(doc) {
  const { scope, errors: paramErrors } = evalParams(doc.params || []);
  const v = (expr, label) => { try { return evaluate(expr, scope); } catch (e) { throw new Error(`${label}: ${e.message}`); } };
  const bodies = []; // {name, shape}
  const results = [];
  const sketches = {};
  let bodyCounter = 0;
  const targetBody = (f) => {
    if (!bodies.length) throw new Error('There is no solid yet. Start with an extrude, box or cylinder.');
    const i = f.body != null && f.body !== '' && f.body !== 'last' ? bodies.findIndex((b) => b.name === f.body) : bodies.length - 1;
    if (i < 0) throw new Error(`Body “${f.body}” doesn’t exist (anymore).`);
    return i;
  };
  const addSolid = (f, solid) => {
    const mode = f.mode || 'add';
    if (mode === 'new' || (!bodies.length && mode === 'add')) { bodies.push({ name: `Body ${++bodyCounter}`, shape: solid }); return; }
    if (mode === 'add') { const i = targetBody(f); bodies[i].shape = bodies[i].shape.fuse(solid); return; }
    if (mode === 'cut') {
      if (!bodies.length) throw new Error('Nothing to cut from yet.');
      for (const b of bodies) b.shape = b.shape.cut(solid);
    }
  };
  const stopAt = doc.rollback ?? Infinity;
  for (let fi = 0; fi < doc.features.length; fi++) {
    const f = doc.features[fi];
    if (fi >= stopAt) { results.push({ id: f.id, state: 'rolled' }); continue; }
    if (f.suppressed) { results.push({ id: f.id, state: 'suppressed' }); continue; }
    try {
      if (f.type === 'sketch') {
        const sk = JSON.parse(JSON.stringify(f.sketch));
        let frame, refPts = null, outline = null;
        if (f.plane === 'face') {
          const ref = f.face; if (!ref) throw new Error('Pick a face for this sketch.');
          const bi = bodies.findIndex((b) => b.name === ref.body);
          if (bi < 0) throw new Error(`The body this sketch sits on (${ref.body}) isn’t there at this point.`);
          const sh = bodies[bi].shape; const faces = sh.faces; const idx = matchFace(ref, faces.map(faceInfo), bounds(sh));
          if (idx < 0) throw new Error('Can’t find the face this sketch was on any more. Select the sketch and pick a face again.');
          const fi = faceInfo(faces[idx]); frame = frameFromFace(fi.center, fi.normal);
          const fr = faceSketchRefs(faces[idx], frame); refPts = syncRefPoints(sk, fr.pts); outline = fr.outline;
        } else frame = { ...NAMED[f.plane || 'XY'] };
        frame = { ...frame, o: addv(frame.o, frame.n, v(f.offset || 0, 'Offset')) };
        const st = solveSketch(sk, scope);
        if (!st.ok) throw new Error('The sketch constraints can’t all be satisfied. Open the sketch to fix it.');
        const dimErr = Object.values(st.dimErrors)[0]; if (dimErr) throw new Error('A dimension has a problem: ' + dimErr);
        sketches[f.id] = { sk, frame, dof: st.dof };
        results.push({ id: f.id, state: 'ok', dof: st.dof, frame, refPts, outline });
      } else if (f.type === 'extrude') {
        const s = sketches[f.sketchId];
        if (!s) throw new Error('Pick a sketch to extrude (it must come before this step and work).');
        let d = f.throughAll ? 1000 : v(f.distance, 'Distance');
        if (d <= 0) throw new Error('Distance must be more than 0');
        const dr = profileDrawing(s.sk);
        let shift = 0; let dist = d;
        if (f.direction === 'symmetric' || f.throughAll) shift = -d / 2;
        else if (f.direction === 'reverse') dist = -d;
        const fr = s.frame; const plane = new r.Plane(addv(fr.o, fr.n, shift), fr.x, fr.n);
        const solid = dr.sketchOnPlane(plane).extrude(dist);
        addSolid(f, solid);
        results.push({ id: f.id, state: 'ok' });
      } else if (f.type === 'box') {
        const sx = v(f.sx, 'Width'), sy = v(f.sy, 'Depth'), sz = v(f.sz, 'Height');
        if (sx <= 0 || sy <= 0 || sz <= 0) throw new Error('Sizes must be more than 0');
        const x = v(f.x || 0, 'X'), y = v(f.y || 0, 'Y'), z = v(f.z || 0, 'Z');
        const ox = f.centered ? x - sx / 2 : x, oy = f.centered ? y - sy / 2 : y;
        const solid = r.drawRectangle(sx, sy).translate(ox + sx / 2, oy + sy / 2).sketchOnPlane('XY', z).extrude(sz);
        addSolid(f, solid); results.push({ id: f.id, state: 'ok' });
      } else if (f.type === 'cylinder') {
        const dia = v(f.d, 'Diameter'), h = v(f.h, 'Height');
        if (dia <= 0 || h <= 0) throw new Error('Sizes must be more than 0');
        const solid = r.drawCircle(dia / 2).translate(v(f.x || 0, 'X'), v(f.y || 0, 'Y')).sketchOnPlane('XY', v(f.z || 0, 'Z')).extrude(h);
        addSolid(f, solid); results.push({ id: f.id, state: 'ok' });
      } else if (f.type === 'shell') {
        const i = targetBody(f); const t = v(f.thickness, 'Wall');
        if (t <= 0) throw new Error('Wall must be more than 0');
        const sh = bodies[i].shape;
        bodies[i].shape = sh.shell(t, faceFinder(sh, f.open || 'top'));
        results.push({ id: f.id, state: 'ok' });
      } else if (f.type === 'fillet' || f.type === 'chamfer') {
        const i = targetBody(f); const rad = v(f.radius, f.type === 'fillet' ? 'Radius' : 'Distance');
        if (rad <= 0) throw new Error('Must be more than 0');
        const sh = bodies[i].shape;
        if (f.edges === 'pick') {
          const picks = f.picks || []; if (!picks.length) throw new Error('No edges picked yet. Click “Pick edges”, then click edges in the 3D view.');
          const edges = sh.edges; const idx = matchEdges(picks, edges.map(edgeInfo), bounds(sh));
          const lost = idx.filter((x) => x < 0).length;
          if (lost) throw new Error(`${lost} of the picked edges can’t be found after the change. Pick them again.`);
          const hs = new Set(idx.map((k) => edges[k].hashCode));
          const fn = (e) => (hs.has(e.hashCode) ? rad : null);
          bodies[i].shape = f.type === 'fillet' ? sh.fillet(fn) : sh.chamfer(fn);
        } else {
          const ef = edgeFinder(sh, f.edges || 'vertical');
          bodies[i].shape = f.type === 'fillet' ? sh.fillet(rad, ef) : sh.chamfer(rad, ef);
        }
        results.push({ id: f.id, state: 'ok' });
      } else {
        results.push({ id: f.id, state: 'ok' });
      }
    } catch (e) {
      results.push({ id: f.id, state: 'error', error: niceError(e, f) });
    }
  }
  lastBodies = bodies;
  const meshes = bodies.map((b) => {
    const m = b.shape.mesh({ tolerance: 0.05, angularTolerance: 0.25 });
    const e = b.shape.meshEdges({ tolerance: 0.05, angularTolerance: 0.25 });
    const bb = b.shape.boundingBox.bounds;
    let volume = null; try { volume = r.measureVolume ? r.measureVolume(b.shape) : null; } catch { /* ignore */ }
    const faces = b.shape.faces, edges = b.shape.edges;
    const fIdx = new Map(faces.map((f, k) => [f.hashCode, k])), eIdx = new Map(edges.map((x, k) => [x.hashCode, k]));
    const faceGroups = Int32Array.from(m.faceGroups.flatMap((g) => [g.start, g.count, fIdx.get(g.faceId) ?? -1]));
    const edgeGroups = Int32Array.from(e.edgeGroups.flatMap((g) => [g.start, g.count, eIdx.get(g.edgeId) ?? -1]));
    return { name: b.name, vertices: Float32Array.from(m.vertices), normals: Float32Array.from(m.normals), triangles: Uint32Array.from(m.triangles), lines: Float32Array.from(e.lines), bounds: bb, volume,
      faceGroups, edgeGroups, faceInfo: faces.map(faceInfo), edgeInfo: edges.map(edgeInfo) };
  });
  return { results, meshes, paramErrors, scope };
}

export async function exportFile(format, which) {
  const bodies = which === 'all' ? lastBodies : lastBodies.filter((b) => b.name === which);
  if (!bodies.length) throw new Error('Nothing to export yet.');
  if (format === 'step') {
    let blob;
    try { blob = r.exportSTEP(bodies.map((b) => ({ shape: b.shape, name: b.name })), { unit: 'MM' }); }
    catch { blob = (bodies.length === 1 ? bodies[0].shape : r.makeCompound(bodies.map((b) => b.shape))).blobSTEP(); }
    return await blob.arrayBuffer();
  }
  const shape = bodies.length === 1 ? bodies[0].shape : r.makeCompound(bodies.map((b) => b.shape));
  const blob = shape.blobSTL({ tolerance: 0.01, angularTolerance: 0.1, binary: true });
  return await blob.arrayBuffer();
}

export function setOC(oc) { r.setOC(oc); }
if (typeof self !== 'undefined') self.onmessage = async (ev) => {
  const msg = ev.data;
  try {
    if (msg.type === 'init') { ready = init(msg.wasmUrl); await ready; postMessage({ type: 'ready' }); return; }
    await ready;
    if (msg.type === 'build') {
      const t0 = performance.now();
      const out = build(msg.doc);
      const transfer = out.meshes.flatMap((m) => [m.vertices.buffer, m.normals.buffer, m.triangles.buffer, m.lines.buffer, m.faceGroups.buffer, m.edgeGroups.buffer]);
      postMessage({ type: 'built', id: msg.id, ...out, ms: performance.now() - t0 }, transfer);
    } else if (msg.type === 'export') {
      const buf = await exportFile(msg.format, msg.which || 'all');
      postMessage({ type: 'exported', id: msg.id, format: msg.format, buf }, [buf]);
    }
  } catch (e) {
    postMessage({ type: 'fatal', id: msg.id, error: String(e?.message || e) });
  }
};
