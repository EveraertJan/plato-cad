// 2D geometric constraint solver (Levenberg–Marquardt + rank analysis) and profile extraction.
import { evaluate } from './expr.js';

export const ORIGIN = 'O';

export function emptySketch() {
  return { points: [{ id: ORIGIN, x: 0, y: 0, origin: true }], lines: [], circles: [], constraints: [], nextId: 1 };
}

// --- constraint definitions -------------------------------------------------
// Each returns a list of residuals given an accessor.
const norm = (x, y) => Math.hypot(x, y) || 1e-12;

export const CONSTRAINT_INFO = {
  coincident: { label: 'Coincident', glyph: '●' },
  horizontal: { label: 'Horizontal', glyph: 'H' },
  vertical: { label: 'Vertical', glyph: 'V' },
  parallel: { label: 'Parallel', glyph: '∥' },
  perpendicular: { label: 'Perpendicular', glyph: '⊥' },
  equal: { label: 'Equal', glyph: '=' },
  midpoint: { label: 'Midpoint', glyph: 'M' },
  onLine: { label: 'Point on line', glyph: '⋯' },
  onCircle: { label: 'Point on circle', glyph: '◌' },
  concentric: { label: 'Concentric', glyph: '◎' },
  fix: { label: 'Fixed', glyph: '⚓' },
  length: { label: 'Length', dim: true },
  distance: { label: 'Distance', dim: true },
  hdist: { label: 'Horizontal distance', dim: true },
  vdist: { label: 'Vertical distance', dim: true },
  pointLine: { label: 'Point–line distance', dim: true },
  diameter: { label: 'Diameter', dim: true },
};

function residuals(c, g, val) {
  const P = (id) => g.pt(id);
  switch (c.type) {
    case 'coincident': { const a = P(c.refs[0]), b = P(c.refs[1]); return [a.x - b.x, a.y - b.y]; }
    case 'horizontal': { const [a, b] = g.ends(c.refs); return [a.y - b.y]; }
    case 'vertical': { const [a, b] = g.ends(c.refs); return [a.x - b.x]; }
    case 'parallel': case 'perpendicular': {
      const [a, b] = g.lineEnds(c.refs[0]), [d, e] = g.lineEnds(c.refs[1]);
      const ux = b.x - a.x, uy = b.y - a.y, vx = e.x - d.x, vy = e.y - d.y;
      const n = norm(ux, uy) * norm(vx, vy);
      return [c.type === 'parallel' ? (ux * vy - uy * vx) / n : (ux * vx + uy * vy) / n];
    }
    case 'equal': {
      const sz = (id) => { const ci = g.circle(id); if (ci) return g.r(id); const [a, b] = g.lineEnds(id); return norm(b.x - a.x, b.y - a.y); };
      return [sz(c.refs[0]) - sz(c.refs[1])];
    }
    case 'midpoint': { const p = P(c.refs[0]); const [a, b] = g.lineEnds(c.refs[1]); return [p.x - (a.x + b.x) / 2, p.y - (a.y + b.y) / 2]; }
    case 'onLine': {
      const p = P(c.refs[0]); const [a, b] = g.lineEnds(c.refs[1]);
      return [((p.x - a.x) * (b.y - a.y) - (p.y - a.y) * (b.x - a.x)) / norm(b.x - a.x, b.y - a.y)];
    }
    case 'onCircle': { const p = P(c.refs[0]); const ci = g.circle(c.refs[1]); const ctr = P(ci.c); return [norm(p.x - ctr.x, p.y - ctr.y) - g.r(c.refs[1])]; }
    case 'concentric': { const a = P(g.circle(c.refs[0]).c), b = P(g.circle(c.refs[1]).c); return [a.x - b.x, a.y - b.y]; }
    case 'fix': { const p = P(c.refs[0]); return [p.x - c.x, p.y - c.y]; }
    case 'length': { const [a, b] = g.lineEnds(c.refs[0]); return [norm(b.x - a.x, b.y - a.y) - val]; }
    case 'distance': { const a = P(c.refs[0]), b = P(c.refs[1]); return [norm(b.x - a.x, b.y - a.y) - val]; }
    case 'hdist': { const a = P(c.refs[0]), b = P(c.refs[1]); return [(b.x - a.x) * (c.sign || 1) - val]; }
    case 'vdist': { const a = P(c.refs[0]), b = P(c.refs[1]); return [(b.y - a.y) * (c.sign || 1) - val]; }
    case 'pointLine': {
      const p = P(c.refs[0]); const [a, b] = g.lineEnds(c.refs[1]);
      return [((p.x - a.x) * (b.y - a.y) - (p.y - a.y) * (b.x - a.x)) / norm(b.x - a.x, b.y - a.y) * (c.sign || 1) - val];
    }
    case 'diameter': return [2 * g.r(c.refs[0]) - val];
  }
  return [];
}

// --- system assembly --------------------------------------------------------
function buildSystem(sk, scope) {
  const vars = []; // {obj, key}
  const index = new Map(); // "id.key" -> var index
  for (const p of sk.points) if (!p.origin && !p.ref) { index.set(p.id + '.x', vars.length); vars.push({ obj: p, key: 'x' }); index.set(p.id + '.y', vars.length); vars.push({ obj: p, key: 'y' }); }
  for (const c of sk.circles) { index.set(c.id + '.r', vars.length); vars.push({ obj: c, key: 'r' }); }
  const pts = new Map(sk.points.map((p) => [p.id, p]));
  const lines = new Map(sk.lines.map((l) => [l.id, l]));
  const circles = new Map(sk.circles.map((c) => [c.id, c]));
  const values = {}; const errors = {};
  for (const c of sk.constraints) {
    if (CONSTRAINT_INFO[c.type]?.dim) {
      try { values[c.id] = evaluate(c.value, scope); if (c.type !== 'hdist' && c.type !== 'vdist' && c.type !== 'pointLine' && values[c.id] <= 0) throw new Error('Must be > 0'); }
      catch (e) { errors[c.id] = e.message; }
    }
  }
  return { vars, index, pts, lines, circles, values, errors };
}

function makeEval(sk, sys) {
  const { vars, pts, lines, circles, values } = sys;
  const x = new Float64Array(vars.length);
  const ptIdx = new Map(), rIdx = new Map();
  vars.forEach((v, i) => { x[i] = v.obj[v.key]; if (v.key === 'r') rIdx.set(v.obj.id, i); else ptIdx.set(v.obj.id + v.key, i); });
  const g = {
    xv: x,
    pt(id) { const p = pts.get(id); if (!p) throw new Error('missing point ' + id); if (p.origin) return { x: 0, y: 0 }; if (p.ref) return { x: p.x, y: p.y }; return { x: g.xv[ptIdx.get(id + 'x')], y: g.xv[ptIdx.get(id + 'y')] }; },
    lineEnds(id) { const l = lines.get(id); if (!l) throw new Error('missing line ' + id); return [g.pt(l.p1), g.pt(l.p2)]; },
    ends(refs) { return refs.length === 1 ? g.lineEnds(refs[0]) : [g.pt(refs[0]), g.pt(refs[1])]; },
    circle(id) { return circles.get(id); },
    r(id) { return g.xv[rIdx.get(id)]; },
  };
  const active = sk.constraints.filter((c) => !(c.id in sys.errors));
  const F = (xv) => { g.xv = xv; const out = []; for (const c of active) out.push(...residuals(c, g, values[c.id])); return out; };
  return { x, F };
}

function jacobian(F, x, f0) {
  const m = f0.length, n = x.length; const J = Array.from({ length: m }, () => new Float64Array(n));
  const xx = Float64Array.from(x);
  for (let j = 0; j < n; j++) {
    const h = 1e-7 * Math.max(1, Math.abs(x[j]));
    xx[j] = x[j] + h; const f1 = F(xx); xx[j] = x[j];
    for (let i = 0; i < m; i++) J[i][j] = (f1[i] - f0[i]) / h;
  }
  return J;
}

function solveLinear(A, b) { // Gaussian elimination with partial pivoting (A square, in place copies)
  const n = b.length; const M = A.map((r, i) => [...r, b[i]]);
  for (let k = 0; k < n; k++) {
    let p = k; for (let i = k + 1; i < n; i++) if (Math.abs(M[i][k]) > Math.abs(M[p][k])) p = i;
    [M[k], M[p]] = [M[p], M[k]];
    const d = M[k][k]; if (Math.abs(d) < 1e-14) continue;
    for (let i = k + 1; i < n; i++) { const f = M[i][k] / d; if (!f) continue; for (let j = k; j <= n; j++) M[i][j] -= f * M[k][j]; }
  }
  const out = new Float64Array(n);
  for (let k = n - 1; k >= 0; k--) { let s = M[k][n]; for (let j = k + 1; j < n; j++) s -= M[k][j] * out[j]; out[k] = Math.abs(M[k][k]) < 1e-14 ? 0 : s / M[k][k]; }
  return out;
}

const sq = (f) => f.reduce((s, v) => s + v * v, 0);

function lm(F, x0, iters = 200) {
  let x = Float64Array.from(x0); let f = F(x); let cost = sq(f); let lambda = 1e-3;
  const n = x.length;
  for (let it = 0; it < iters && cost > 1e-20; it++) {
    const J = jacobian(F, x, f);
    const JtJ = Array.from({ length: n }, () => new Float64Array(n)); const Jtf = new Float64Array(n);
    for (let i = 0; i < J.length; i++) { const r = J[i]; for (let a = 0; a < n; a++) { if (!r[a]) continue; Jtf[a] += r[a] * f[i]; for (let b = 0; b < n; b++) JtJ[a][b] += r[a] * r[b]; } }
    let improved = false;
    for (let tries = 0; tries < 12; tries++) {
      const A = JtJ.map((row, i) => { const rr = Array.from(row); rr[i] += lambda * (1 + row[i]); return rr; });
      const dx = solveLinear(A, Array.from(Jtf, (v) => -v));
      const xn = x.map((v, i) => v + dx[i]); const fn = F(xn); const cn = sq(fn);
      if (cn < cost) { x = xn; f = fn; cost = cn; lambda = Math.max(lambda / 3, 1e-9); improved = true; break; }
      lambda *= 4;
    }
    if (!improved) break;
  }
  return { x, cost };
}

// Rank & nullspace (via RREF) of matrix J (m x n)
function nullInfo(J, n) {
  const M = J.map((r) => Array.from(r)); const m = M.length; const pivots = []; let row = 0;
  const scale = Math.max(1e-9, ...M.flat().map(Math.abs));
  for (let col = 0; col < n && row < m; col++) {
    let p = row; for (let i = row + 1; i < m; i++) if (Math.abs(M[i][col]) > Math.abs(M[p][col])) p = i;
    if (Math.abs(M[p][col]) < 1e-7 * scale) continue;
    [M[row], M[p]] = [M[p], M[row]];
    const d = M[row][col]; for (let j = 0; j < n; j++) M[row][j] /= d;
    for (let i = 0; i < m; i++) if (i !== row && M[i][col]) { const f = M[i][col]; for (let j = 0; j < n; j++) M[i][j] -= f * M[row][j]; }
    pivots.push(col); row++;
  }
  const pivSet = new Set(pivots); const free = [];
  for (let j = 0; j < n; j++) if (!pivSet.has(j)) free.push(j);
  // determined[j] = no null vector has a component at j
  const determined = new Array(n).fill(true);
  for (const fj of free) {
    determined[fj] = false;
    pivots.forEach((pc, r) => { if (Math.abs(M[r][fj]) > 1e-7) determined[pc] = false; });
  }
  return { rank: pivots.length, determined };
}

// Solve the sketch in place. Returns status.
export function solveSketch(sk, scope = {}, opts = {}) {
  const sys = buildSystem(sk, scope);
  const { x, F } = makeEval(sk, sys);
  const n = x.length;
  let res = { x, cost: 0 };
  if (n && sk.constraints.length) res = lm(F, x, opts.iters || 200);
  const f = n ? F(res.x) : [];
  const ok = sq(f) < 1e-12;
  if (ok || opts.applyAlways) sys.vars.forEach((v, i) => { v.obj[v.key] = res.x[i]; });
  const J = n && f.length ? jacobian(F, res.x, f) : [];
  const { rank, determined } = n ? nullInfo(J, n) : { rank: 0, determined: [] };
  // per-entity "fully defined" flags
  const defined = new Set([ORIGIN]);
  for (const p of sk.points) if (p.ref) defined.add(p.id); else if (!p.origin) { const ix = sys.index.get(p.id + '.x'), iy = sys.index.get(p.id + '.y'); if (determined[ix] && determined[iy]) defined.add(p.id); }
  for (const l of sk.lines) if (defined.has(l.p1) && defined.has(l.p2)) defined.add(l.id);
  for (const c of sk.circles) if (defined.has(c.c) && determined[sys.index.get(c.id + '.r')]) defined.add(c.id);
  return { ok, residual: Math.sqrt(sq(f)), dof: n - rank, rank, nVars: n, nEq: f.length, defined, dimErrors: sys.errors };
}

// Try to add a constraint; reject if it conflicts or is redundant.
export function tryAddConstraint(sk, c, scope) {
  const before = solveSketch(sk, scope);
  const backup = JSON.stringify(sk);
  sk.constraints.push(c);
  const after = solveSketch(sk, scope);
  if (!after.ok || after.dimErrors[c.id]) {
    Object.assign(sk, JSON.parse(backup));
    return { ok: false, msg: after.dimErrors[c.id] ? `Value problem: ${after.dimErrors[c.id]}` : 'That conflicts with the existing constraints — they can’t all be true at once.' };
  }
  if (after.rank <= before.rank && after.nEq > before.nEq) {
    Object.assign(sk, JSON.parse(backup));
    return { ok: false, msg: 'Not needed: the other constraints already decide that (it would be over-defined).' };
  }
  return { ok: true, status: after };
}

// --- profile extraction -----------------------------------------------------
function polyArea(pts) { let a = 0; for (let i = 0; i < pts.length; i++) { const p = pts[i], q = pts[(i + 1) % pts.length]; a += p[0] * q[1] - q[0] * p[1]; } return a / 2; }
function inPoly(pt, poly) { let ins = false; for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) { const [xi, yi] = poly[i], [xj, yj] = poly[j]; if ((yi > pt[1]) !== (yj > pt[1]) && pt[0] < ((xj - xi) * (pt[1] - yi)) / (yj - yi) + xi) ins = !ins; } return ins; }

export function extractRegions(sk) {
  // union-find over coincident constraints
  const parent = new Map(); const find = (a) => { while (parent.has(a) && parent.get(a) !== a) a = parent.get(a); return a; };
  for (const c of sk.constraints) if (c.type === 'coincident') { const a = find(c.refs[0]), b = find(c.refs[1]); if (a !== b) parent.set(a, b); }
  const pmap = new Map(sk.points.map((p) => [p.id, p]));
  const edges = sk.lines.filter((l) => !l.construction).map((l) => [find(l.p1), find(l.p2)]).filter(([a, b]) => a !== b);
  // prune dangling edges
  let E = edges;
  for (;;) { const deg = new Map(); for (const [a, b] of E) { deg.set(a, (deg.get(a) || 0) + 1); deg.set(b, (deg.get(b) || 0) + 1); } const nE = E.filter(([a, b]) => deg.get(a) > 1 && deg.get(b) > 1); if (nE.length === E.length) break; E = nE; }
  const xy = (id) => { const p = pmap.get(id); return [p.x, p.y]; };
  // half-edge face traversal
  const out = new Map();
  for (const [a, b] of E) { (out.get(a) || out.set(a, []).get(a)).push(b); (out.get(b) || out.set(b, []).get(b)).push(a); }
  for (const [v, ns] of out) { const [vx, vy] = xy(v); ns.sort((p, q) => Math.atan2(xy(p)[1] - vy, xy(p)[0] - vx) - Math.atan2(xy(q)[1] - vy, xy(q)[0] - vx)); }
  const used = new Set(); const faces = [];
  for (const [a, b] of E.flatMap(([a, b]) => [[a, b], [b, a]])) {
    if (used.has(a + '>' + b)) continue;
    const loop = []; let u = a, v = b; let guard = 0;
    while (!used.has(u + '>' + v) && guard++ < 10000) {
      used.add(u + '>' + v); loop.push(u);
      const ns = out.get(v); const i = ns.indexOf(u);
      const w = ns[(i - 1 + ns.length) % ns.length]; // next edge clockwise from the reverse
      u = v; v = w;
    }
    const pts = loop.map(xy); const A = polyArea(pts);
    if (A > 1e-9) faces.push({ kind: 'poly', pts, area: A });
  }
  for (const c of sk.circles) if (!c.construction) { const p = pmap.get(c.c); faces.push({ kind: 'circle', c: [p.x, p.y], r: c.r, area: Math.PI * c.r * c.r }); }
  // nesting depth
  const sample = (f) => (f.kind === 'circle' ? [f.c[0] + f.r, f.c[1]] : f.pts[0]);
  const contains = (B, A) => {
    if (A === B || A.area >= B.area) return false;
    if (B.kind === 'circle') { const pts = A.kind === 'circle' ? [[A.c[0] + A.r, A.c[1]], [A.c[0] - A.r, A.c[1]]] : A.pts; return pts.every((p) => Math.hypot(p[0] - B.c[0], p[1] - B.c[1]) < B.r - 1e-9); }
    const probe = A.kind === 'circle' ? A.c : (() => { const s = A.pts; let cx = 0, cy = 0; s.forEach((p) => { cx += p[0]; cy += p[1]; }); const ctr = [cx / s.length, cy / s.length]; return inPoly(ctr, s) ? ctr : [(s[0][0] * 0.98 + ctr[0] * 0.02), (s[0][1] * 0.98 + ctr[1] * 0.02)]; })();
    const insideAll = (A.kind === 'circle' ? [A.c] : [probe]).every((p) => inPoly(p, B.pts));
    if (!insideAll) return false;
    // a polygon that shares vertices with B (split region) is not "inside"
    if (A.kind === 'poly') return A.pts.every((p) => !B.pts.some((q) => Math.hypot(p[0] - q[0], p[1] - q[1]) < 1e-6) || inPoly(p, B.pts));
    return true;
  };
  for (const f of faces) f.depth = faces.filter((g) => contains(g, f)).length;
  void sample;
  return faces;
}
