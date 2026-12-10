// Find picked edges / faces again after the model changed.
// A reference remembers the edge's type, direction and position *relative to the body's bounding box*,
// so it follows the part when parameters make it bigger or smaller.
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const len = (a) => Math.hypot(a[0], a[1], a[2]);

export function relPos(p, bounds) {
  const [mn, mx] = bounds;
  return [0, 1, 2].map((k) => { const s = mx[k] - mn[k]; return s > 1e-6 ? (p[k] - mn[k]) / s : 0.5; });
}
function expected(ref, bounds) {
  const [mn, mx] = bounds;
  return [0, 1, 2].map((k) => { const s = mx[k] - mn[k]; return s > 1e-6 ? mn[k] + ref.rel[k] * s : ref.mid[k]; });
}

export function makeEdgeRef(info, bounds) { return { type: info.type, mid: info.mid, dir: info.dir, rel: relPos(info.mid, bounds) }; }
export function makeFaceRef(info, bounds) { return { normal: info.normal, center: info.center, rel: relPos(info.center, bounds) }; }

// infos: [{type, mid, dir}] ; returns array of indices (or -1)
// Score = how far it moved (relative to the part's size) + how much it turned. Small turns are allowed, so
// a tapered or re-angled face or edge is still found; the best-scoring candidate wins.
export function matchEdges(refs, infos, bounds) {
  const diag = len(sub(bounds[1], bounds[0])) || 1; const used = new Set();
  return refs.map((ref) => {
    const exp = expected(ref, bounds); let best = -1, bs = Infinity;
    infos.forEach((e, i) => {
      if (used.has(i) || e.type !== ref.type) return;
      const c = ref.dir && e.dir ? Math.abs(dot(ref.dir, e.dir)) : 1; if (c < 0.85) return;
      const score = Math.min(len(sub(e.mid, exp)), len(sub(e.mid, ref.mid)) * 1.5) / diag + (1 - c) * 1.5;
      if (score < bs) { bs = score; best = i; }
    });
    if (best >= 0 && bs <= Math.max(1.5 / diag, 0.2)) { used.add(best); return best; }
    return -1;
  });
}
export function matchFace(ref, infos, bounds) {
  const diag = len(sub(bounds[1], bounds[0])) || 1; const exp = expected(ref, bounds); let best = -1, bs = Infinity;
  infos.forEach((f, i) => {
    if (!f.normal) return; const c = dot(f.normal, ref.normal); if (c < 0.5) return; // turned by less than 60°
    const score = Math.min(len(sub(f.center, exp)), len(sub(f.center, ref.center)) * 1.5) / diag + (1 - c) * 1.5;
    if (score < bs) { bs = score; best = i; }
  });
  return best >= 0 && bs <= Math.max(2 / diag, 0.45) ? best : -1;
}

// Sketch frame on a plane through `point` with normal n: x follows world X (or the horizontal when the face is vertical).
export function frameFromFace(point, n) {
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const norm = (a) => { const l = len(a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
  let x, y;
  if (Math.abs(n[2]) > 0.9) { x = norm(sub([1, 0, 0], n.map((v) => v * n[0]))); y = cross(n, x); }
  else { y = norm(sub([0, 0, 1], n.map((v) => v * n[2]))); x = cross(y, n); }
  const t = dot(point, n); const o = n.map((v) => v * t); // world origin projected onto the plane
  return { o, x, y, n };
}
