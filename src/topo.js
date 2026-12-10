// Recover CAD-like topology (faces and edges) from a triangle mesh.
// Faces = groups of triangles joined across smooth edges; edges = chains of sharp mesh edges between two faces.
const SHARP_COS = Math.cos((25 * Math.PI) / 180);
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a, b, k = 1) => [a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const len = (a) => Math.hypot(a[0], a[1], a[2]);
const norm = (a) => { const l = len(a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
export { sub, add, dot, cross, len, norm };

export function analyze(mesh) {
  const P = mesh.vertProperties, np = mesh.numProp, T = mesh.triVerts;
  const nv = P.length / np, nt = T.length / 3;
  const pos = (i) => [P[i * np], P[i * np + 1], P[i * np + 2]];
  // merge vertices that the mesh keeps split (property seams)
  const merge = new Int32Array(nv).map((_, i) => i);
  if (mesh.mergeFromVert) for (let k = 0; k < mesh.mergeFromVert.length; k++) merge[mesh.mergeFromVert[k]] = mesh.mergeToVert[k];
  const V = (t, k) => merge[T[t * 3 + k]];
  const tn = []; const ta = [];
  for (let t = 0; t < nt; t++) { const a = pos(V(t, 0)), b = pos(V(t, 1)), c = pos(V(t, 2)); const n = cross(sub(b, a), sub(c, a)); ta.push(len(n) / 2); tn.push(norm(n)); }
  // half-edges
  const he = new Map();
  for (let t = 0; t < nt; t++) for (let k = 0; k < 3; k++) he.set(V(t, k) + ',' + V(t, (k + 1) % 3), t);
  // face groups by flood fill across smooth edges
  const parent = new Int32Array(nt).map((_, i) => i);
  const find = (x) => { while (parent[x] !== x) { parent[x] = parent[parent[x]]; x = parent[x]; } return x; };
  const all = []; // [u, v, t1, t2, sharp]
  for (let t = 0; t < nt; t++) for (let k = 0; k < 3; k++) {
    const u = V(t, k), v = V(t, (k + 1) % 3); if (u > v) continue;
    const t2 = he.get(v + ',' + u); if (t2 === undefined) continue;
    const isSharp = dot(tn[t], tn[t2]) < SHARP_COS;
    if (!isSharp) { const a = find(t), b = find(t2); if (a !== b) parent[a] = b; }
    all.push([u, v, t, t2, isSharp]);
  }
  const gid = new Map(); const triGroup = new Int32Array(nt);
  for (let t = 0; t < nt; t++) { const r = find(t); if (!gid.has(r)) gid.set(r, gid.size); triGroup[t] = gid.get(r); }
  let ng = gid.size;
  // A smooth group can mix real flat faces with the facets of curves (e.g. the flat sides of a box with rounded
  // corners blend tangentially into the arcs). Split out coplanar regions that are wide enough to be real faces:
  // facets of curves are thin strips (about 0.6 mm), real faces are not.
  {
    const groupPlanar = new Array(ng).fill(true); const n0 = new Array(ng).fill(null);
    for (let t = 0; t < nt; t++) { const g = triGroup[t]; if (!n0[g]) n0[g] = tn[t]; else if (dot(n0[g], tn[t]) < 0.99999) groupPlanar[g] = false; }
    const nbr = Array.from({ length: nt }, () => []);
    for (const [, , a, b] of all) { nbr[a].push(b); nbr[b].push(a); }
    const sub2 = new Int32Array(nt).fill(-1); let ns = 0; const regions = [];
    for (let t = 0; t < nt; t++) {
      if (groupPlanar[triGroup[t]] || sub2[t] >= 0) continue;
      const reg = [t]; sub2[t] = ns; const st = [t];
      while (st.length) { const x = st.pop(); for (const y of nbr[x]) if (sub2[y] < 0 && triGroup[y] === triGroup[t] && dot(tn[x], tn[y]) >= 0.99999) { sub2[y] = ns; reg.push(y); st.push(y); } }
      regions.push(reg); ns++;
    }
    for (const reg of regions) {
      if (reg.length < 2) continue;
      // width = the smallest extent measured across any of the region's edge directions
      const n = tn[reg[0]]; const pts = []; const dirs = [];
      for (const t of reg) for (let k = 0; k < 3; k++) { pts.push(pos(V(t, k))); const e = sub(pos(V(t, (k + 1) % 3)), pos(V(t, k))); if (len(e) > 1e-6) dirs.push(norm(e)); }
      let width = Infinity;
      for (const d of dirs.slice(0, 60)) { const q = cross(n, d); let lo = Infinity, hi = -Infinity; for (const p of pts) { const v = dot(p, q); lo = Math.min(lo, v); hi = Math.max(hi, v); } width = Math.min(width, hi - lo); }
      if (width >= 1.0) { for (const t of reg) triGroup[t] = ng; ng++; }
    }
  }
  // edges: wherever two faces meet (sharp edges are drawn; tangent ones only bound faces)
  const sharp = all.filter((e) => e[4] || triGroup[e[2]] !== triGroup[e[3]]);
  const faces = Array.from({ length: ng }, () => ({ tris: [], area: 0, c: [0, 0, 0], n0: null, planar: true }));
  for (let t = 0; t < nt; t++) {
    const f = faces[triGroup[t]]; f.tris.push(t); const a = pos(V(t, 0)), b = pos(V(t, 1)), c = pos(V(t, 2));
    const cc = [(a[0] + b[0] + c[0]) / 3, (a[1] + b[1] + c[1]) / 3, (a[2] + b[2] + c[2]) / 3];
    f.c = add(f.c, cc, ta[t]); f.area += ta[t];
    if (!f.n0) f.n0 = tn[t]; else if (dot(f.n0, tn[t]) < 0.99999) f.planar = false;
  }
  for (const f of faces) f.c = f.c.map((v) => v / (f.area || 1));
  // a smooth face whose triangles are not all coplanar may still contain coplanar tiny noise: fine
  // a face grouped as planar but non-coplanar (different offsets) cannot happen across shared edges
  const faceInfo = faces.map((f) => ({ normal: f.planar ? f.n0 : null, center: f.c }));
  // edges: chain sharp mesh edges per face pair
  const byPair = new Map();
  for (const [u, v, t1, t2, sh] of sharp) {
    const g1 = triGroup[t1], g2 = triGroup[t2]; const key = g1 < g2 ? g1 + '|' + g2 : g2 + '|' + g1;
    (byPair.get(key) || byPair.set(key, []).get(key)).push([u, v, t1, t2, sh]);
  }
  const edges = [];
  for (const [key, segs] of byPair) {
    const [g1, g2] = key.split('|').map(Number);
    // connected components (by shared vertex) → chains
    const adj = new Map(); segs.forEach((s, i) => { for (const p of [s[0], s[1]]) (adj.get(p) || adj.set(p, []).get(p)).push(i); });
    const seen = new Set();
    for (let i = 0; i < segs.length; i++) {
      if (seen.has(i)) continue;
      const comp = []; const stack = [i]; seen.add(i);
      while (stack.length) { const j = stack.pop(); comp.push(j); for (const p of [segs[j][0], segs[j][1]]) for (const k of adj.get(p)) if (!seen.has(k)) { seen.add(k); stack.push(k); } }
      // order the chain
      const deg = new Map(); comp.forEach((j) => { for (const p of [segs[j][0], segs[j][1]]) deg.set(p, (deg.get(p) || 0) + 1); });
      let start = [...deg.keys()].find((p) => deg.get(p) === 1); const closed = start === undefined; if (closed) start = segs[comp[0]][0];
      const used = new Set(); const order = [start]; let cur = start;
      for (;;) { const nxt = comp.find((j) => !used.has(j) && (segs[j][0] === cur || segs[j][1] === cur)); if (nxt === undefined) break; used.add(nxt); cur = segs[nxt][0] === cur ? segs[nxt][1] : segs[nxt][0]; order.push(cur); }
      const pts = order.map(pos);
      const ed = makeEdge(pts, closed, g1, g2, comp.map((j) => segs[j])); ed.ids = order; ed.tangent = comp.every((j) => !segs[j][4]); edges.push(ed);
    }
  }
  return { pos, V, nt, tn, triGroup, faces, faceInfo, edges };
}

function makeEdge(pts, closed, g1, g2, segs) {
  const a = pts[0], b = pts[pts.length - 1];
  // arc-length midpoint
  let L = 0; const cum = [0]; for (let i = 1; i < pts.length; i++) { L += len(sub(pts[i], pts[i - 1])); cum.push(L); }
  let mid = pts[0]; for (let i = 1; i < pts.length; i++) if (cum[i] >= L / 2) { const t = (L / 2 - cum[i - 1]) / ((cum[i] - cum[i - 1]) || 1); mid = add(pts[i - 1], sub(pts[i], pts[i - 1]), t); break; }
  const e = { type: 'CURVE', a, b, mid, dir: null, pts, closed, faces: [g1, g2], segs, length: L };
  const d = norm(sub(b, a));
  if (!closed && pts.every((p) => len(cross(sub(p, a), d)) < 1e-4 * Math.max(1, L))) { e.type = 'LINE'; e.dir = d; return e; }
  // circle test: centre from three well-spaced points, then every point must sit on that radius
  if (closed && pts.length >= 7) {
    const q = pts.slice(0, -1); const A = q[0], B = q[Math.floor(q.length / 3)], C = q[Math.floor((2 * q.length) / 3)];
    const ab = sub(B, A), ac = sub(C, A); const nn = cross(ab, ac); const d2 = 2 * dot(nn, nn);
    if (d2 > 1e-12) {
      const t = add(cross(ac, nn).map((x) => x * dot(ab, ab)), cross(nn, ab), dot(ac, ac)).map((x) => x / d2);
      const c0 = add(A, t); const n = norm(nn);
      const r = len(sub(A, c0));
      if (q.every((p) => Math.abs(len(sub(p, c0)) - r) < Math.max(1e-3, r * 0.005) && Math.abs(dot(sub(p, c0), n)) < 1e-3)) {
        e.type = 'CIRCLE'; e.center = c0; e.axis = n; e.r = r; e.mid = c0; e.dir = n;
      }
    }
  }
  return e;
}

// Lines for drawing + per-edge groups (start, count, edgeIndex) in vertex units
export function edgeLines(topo) {
  const out = []; const groups = [];
  topo.edges.forEach((e, i) => {
    if (e.tangent) return;
    const start = out.length / 3;
    for (let k = 1; k < e.pts.length; k++) out.push(...e.pts[k - 1], ...e.pts[k]);
    groups.push(start, out.length / 3 - start, i);
  });
  return { lines: Float32Array.from(out), edgeGroups: Int32Array.from(groups) };
}

// Non-indexed triangles ordered by face, flat normals on planar faces, smooth on curved ones
export function displayMesh(topo) {
  const { pos, V, tn, triGroup, faces } = topo;
  const smooth = new Map(); // vertex|group -> normal
  faces.forEach((f, g) => { if (f.planar) return; for (const t of f.tris) for (let k = 0; k < 3; k++) { const key = V(t, k) + '|' + g; smooth.set(key, add(smooth.get(key) || [0, 0, 0], tn[t])); } });
  const verts = [], norms = [], groups = [];
  faces.forEach((f, g) => {
    const start = verts.length / 3;
    for (const t of f.tris) for (let k = 0; k < 3; k++) { verts.push(...pos(V(t, k))); norms.push(...(f.planar ? tn[t] : norm(smooth.get(V(t, k) + '|' + g)))); }
    groups.push(start, verts.length / 3 - start, g);
  });
  void triGroup;
  const n = verts.length / 3;
  return { vertices: Float32Array.from(verts), normals: Float32Array.from(norms), triangles: Uint32Array.from({ length: n }, (_, i) => i), faceGroups: Int32Array.from(groups) };
}

export function edgePublicInfo(e) {
  return { type: e.type, a: e.a, b: e.b, mid: e.mid, dir: e.dir, faces: e.faces, tangent: !!e.tangent };
}
