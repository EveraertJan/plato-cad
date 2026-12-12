// 2D sketch editor drawn in SVG on top of the orthographic 3D view.
import { solveSketch, tryAddConstraint, CONSTRAINT_INFO, ORIGIN } from './solver.js';
import { evaluate } from './expr.js';

const fmt = (v) => (Math.round(v * 100) / 100).toString();
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const isNum = (s) => /^\s*-?\d+(\.\d+)?\s*$/.test(String(s));

export class SketchEditor {
  constructor(o) {
    Object.assign(this, o); // svg, host, viewer, getScope, beforeChange, onChange, onStatus, toast, popover
    this.view = { cx: 0, cy: 0, scale: 4 };
    this.tool = 'select'; this.sel = new Set(); this.hover = null; this.draft = null; this.feature = null;
    this.drawnAny = false; this.dragged = false;
    const s = this.svg;
    this.ptrs = new Map(); this.tolPx = 9; this.lastTap = null;
    s.addEventListener('pointerdown', (e) => this.pdown(e));
    s.addEventListener('pointermove', (e) => this.pmove(e));
    s.addEventListener('pointerup', (e) => this.pup(e));
    s.addEventListener('pointercancel', (e) => this.pup(e, true));
    s.addEventListener('contextmenu', (e) => e.preventDefault());
    s.addEventListener('dblclick', (e) => this.dbl(e));
    s.addEventListener('wheel', (e) => { e.preventDefault(); const [u, v] = this.toPlane(e); const k = Math.exp(-e.deltaY * 0.0015); this.zoomAt(u, v, k); }, { passive: false });
  }
  get sk() { return this.feature.sketch; }
  open(feature) {
    this.feature = feature; this.sel.clear(); this.tool = 'select'; this.draft = null;
    const pts = this.sk.points; const xs = pts.map((p) => p.x), ys = pts.map((p) => p.y);
    const w = this.host.clientWidth, h = this.host.clientHeight;
    const span = Math.max(60, Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys));
    this.view = { cx: (Math.max(...xs) + Math.min(...xs)) / 2, cy: (Math.max(...ys) + Math.min(...ys)) / 2, scale: Math.min(w, h) / (span * 1.8) };
    this.solve(); this.camera(); this.render();
  }
  isRef(id) { return !!this.pt(id)?.ref; }
  close() { this.feature = null; this.svg.innerHTML = ''; this.popover.hidden = true; }
  camera() { if (this.feature) this.viewer.setSketchCamera(this.getFrame(this.feature), this.view); }
  zoomAt(u, v, k) { const s = Math.min(200, Math.max(0.05, this.view.scale * k)); const kk = s / this.view.scale; this.view.cx = u - (u - this.view.cx) / kk; this.view.cy = v - (v - this.view.cy) / kk; this.view.scale = s; this.camera(); this.render(); }
  zoom(k) { this.zoomAt(this.view.cx, this.view.cy, k); }
  fit() { this.open(this.feature); }
  // coordinate transforms
  size() { return [this.host.clientWidth, this.host.clientHeight]; }
  toScreen(u, v) { const [w, h] = this.size(); return [w / 2 + (u - this.view.cx) * this.view.scale, h / 2 - (v - this.view.cy) * this.view.scale]; }
  toPlane(e) { const r = this.svg.getBoundingClientRect(); const [w, h] = this.size(); return [this.view.cx + (e.clientX - r.left - w / 2) / this.view.scale, this.view.cy - (e.clientY - r.top - h / 2) / this.view.scale]; }
  step() { const want = 9 / this.view.scale; return [0.5, 1, 2, 5, 10, 20, 50, 100].find((s) => s >= want) || 100; }
  snapGrid(u, v) { const s = this.step(); return [Math.round(u / s) * s, Math.round(v / s) * s]; }
  pt(id) { return this.sk.points.find((p) => p.id === id); }
  newId(prefix) { this.sk.nextId = (this.sk.nextId || 1) + 1; return prefix + this.sk.nextId; }

  solve() {
    this.status = solveSketch(this.sk, this.getScope());
    this.onStatus?.(this.status);
    return this.status;
  }
  // --- hit testing ---------------------------------------------------------
  hit(u, v, { pointsOnly = false, exclude = null } = {}) {
    const tol = this.tolPx / this.view.scale;
    let best = null; let bd = tol;
    for (const p of this.sk.points) { if (p.id === exclude) continue; const d = Math.hypot(p.x - u, p.y - v); if (d < bd * 1.2) { bd = d; best = 'p:' + p.id; } }
    if (best || pointsOnly) return best;
    // a constraint tag only wins if the pointer is nearer to it than to any line or circle
    let glyph = null, gd = Infinity; const [sx, sy] = this.toScreen(u, v);
    for (const g of this.glyphBoxes || []) { if (Math.abs(sx - g.x) < g.w / 2 + 2 && Math.abs(sy - g.y) < g.h / 2 + 2) { const d = Math.hypot(sx - g.x, sy - g.y); if (d < gd) { gd = d; glyph = 'k:' + g.id; } } }
    bd = tol;
    for (const l of this.sk.lines) {
      const a = this.pt(l.p1), b = this.pt(l.p2); const dx = b.x - a.x, dy = b.y - a.y; const L2 = dx * dx + dy * dy || 1e-9;
      const t = Math.max(0, Math.min(1, ((u - a.x) * dx + (v - a.y) * dy) / L2)); const d = Math.hypot(a.x + t * dx - u, a.y + t * dy - v);
      if (d < bd) { bd = d; best = 'l:' + l.id; }
    }
    for (const c of this.sk.circles) { const p = this.pt(c.c); const d = Math.abs(Math.hypot(p.x - u, p.y - v) - c.r); if (d < bd) { bd = d; best = 'c:' + c.id; } }
    if (glyph && (!best || gd < bd * this.view.scale)) return glyph;
    return best;
  }
  // --- pointer ---------------------------------------------------------------
  down(e) {
    if (!this.feature) return;
    this.svg.setPointerCapture(e.pointerId);
    this.popover.hidden = true;
    const [u, v] = this.toPlane(e);
    if (e.button === 1 || e.button === 2) { this.pan = { x: e.clientX, y: e.clientY, cx: this.view.cx, cy: this.view.cy }; return; }
    if (this.tool === 'select') {
      const h = this.hit(u, v);
      if (!h) { this.pan = { x: e.clientX, y: e.clientY, cx: this.view.cx, cy: this.view.cy, clear: true }; return; }
      if (!e.shiftKey && !this.sel.has(h) && !h.startsWith('k:') && this.sel.size && [...this.sel].every((s) => s.startsWith('k:'))) this.sel.clear();
      this.pressed = { key: h, u, v, toggled: false };
      if (!this.sel.has(h)) { this.sel.add(h); this.pressed.toggled = true; }
      const [kind, id] = h.split(':');
      if ((kind === 'p' && id !== ORIGIN && !this.isRef(id)) || kind === 'l' || kind === 'c') {
        this.drag = { kind, id, u0: u, v0: v, snap: JSON.stringify(this.sk), orig: this.sk.points.map((p) => [p.id, p.x, p.y]), r0: this.sk.circles.map((c) => c.r), moved: false };
      }
      this.render(); this.emitSel();
      return;
    }
    // drawing tools
    const snapKey = this.hit(u, v, { pointsOnly: true });
    const pos = snapKey ? (() => { const p = this.pt(snapKey.slice(2)); return [p.x, p.y]; })() : this.snapGrid(u, v);
    const snapId = snapKey ? snapKey.slice(2) : null;
    if (e.pointerType === 'touch') { // press-drag-release: the shape is visible while dragging and placed on release
      if (!this.draft) { this.draft = { tool: this.tool, start: pos, startId: snapId, cur: pos, curId: snapId }; this.touchPress = { startedDraft: true, x: e.clientX, y: e.clientY }; }
      else { this.draft.cur = pos; this.draft.curId = snapId; this.touchPress = { startedDraft: false, x: e.clientX, y: e.clientY }; }
      this.render(); return;
    }
    if (!this.draft) { this.draft = { tool: this.tool, start: pos, startId: snapId, cur: pos, curId: snapId }; this.render(); return; }
    this.finishDraft(pos, snapId);
  }
  move(e) {
    if (!this.feature) return;
    const [u, v] = this.toPlane(e);
    if (this.pan) { this.view.cx = this.pan.cx - (e.clientX - this.pan.x) / this.view.scale; this.view.cy = this.pan.cy + (e.clientY - this.pan.y) / this.view.scale; this.pan.moved = true; this.camera(); this.render(); return; }
    if (this.drag) { this.doDrag(u, v); return; }
    if (this.draft) {
      const snapKey = this.hit(u, v, { pointsOnly: true });
      this.draft.cur = snapKey ? (() => { const p = this.pt(snapKey.slice(2)); return [p.x, p.y]; })() : this.snapGrid(u, v);
      this.draft.curId = snapKey ? snapKey.slice(2) : null; this.render(); return;
    }
    const h = this.tool === 'select' ? this.hit(u, v) : this.hit(u, v, { pointsOnly: true });
    if (h !== this.hover) { this.hover = h; this.render(); }
  }
  // ---- touch layer: pinch-zoom, two-finger pan, double-tap, long-press ----
  pdown(e) {
    if (this.focus) { this.focus = null; }
    this.tolPx = e.pointerType === 'touch' ? 24 : e.pointerType === 'pen' ? 14 : 9;
    if (e.pointerType === 'touch') {
      this.ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (this.ptrs.size === 2) { this.startPinch(); return; }
      if (this.gesture) return;
      const now = performance.now(); const lt = this.lastTap;
      if (lt && now - lt.t < 350 && Math.hypot(e.clientX - lt.x, e.clientY - lt.y) < 30) { this.lastTap = null; this.dbl(e); return; }
      this.downAt = { x: e.clientX, y: e.clientY, t: now };
      clearTimeout(this.longT);
      this.longT = setTimeout(() => { // long-press a dimension to edit it
        if (!this.feature || this.gesture) return; const [u, v] = this.toPlane(e); const h = this.hit(u, v);
        if (h && h.startsWith('k:')) { const c = this.sk.constraints.find((x) => x.id === h.slice(2)); if (c && CONSTRAINT_INFO[c.type].dim) { this.longFired = true; this.cancelPress(); this.dimension(c.id); } }
      }, 550);
    }
    this.down(e);
  }
  pmove(e) {
    if (e.pointerType === 'touch' && this.ptrs.has(e.pointerId)) {
      this.ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (this.gesture) { if (this.ptrs.size >= 2) this.pinchMove(); return; }
      if (this.downAt && Math.hypot(e.clientX - this.downAt.x, e.clientY - this.downAt.y) > 8) clearTimeout(this.longT);
    }
    this.move(e);
  }
  pup(e, cancelled = false) {
    if (e.pointerType === 'touch') {
      this.ptrs.delete(e.pointerId); clearTimeout(this.longT);
      if (this.gesture) { if (!this.ptrs.size) { this.gesture = false; const P = this.pinch; if (P && performance.now() - P.t0 < 300 && P.moved < 12) this.onUndo?.(); } return; }
      if (this.longFired) { this.longFired = false; return; }
      const d = this.downAt; this.downAt = null;
      if (d && !cancelled && Math.hypot(e.clientX - d.x, e.clientY - d.y) < 10 && performance.now() - d.t < 300) this.lastTap = { t: performance.now(), x: e.clientX, y: e.clientY };
    }
    if (cancelled) { this.cancelPress(); return; }
    this.up(e);
  }
  cancelPress() { // abandon a half-done touch action (a second finger arrived, or long-press fired)
    if (this.drag) { const orig = new Map(this.drag.orig.map(([id, x, y]) => [id, [x, y]])); for (const p of this.sk.points) { const o = orig.get(p.id); if (o) { p.x = o[0]; p.y = o[1]; } } this.sk.circles.forEach((c, i) => { if (this.drag.r0[i] != null) c.r = this.drag.r0[i]; }); this.drag = null; this.solve(); }
    if (this.pressed?.toggled) this.sel.delete(this.pressed.key);
    this.pressed = null; this.pan = null;
    if (this.touchPress?.startedDraft) this.draft = null;
    this.touchPress = null; this.render(); this.emitSel();
  }
  startPinch() {
    clearTimeout(this.longT); this.cancelPress(); this.gesture = true;
    const [a, b] = [...this.ptrs.values()]; const r = this.svg.getBoundingClientRect(); const [w, h] = this.size();
    const mx = (a.x + b.x) / 2 - r.left, my = (a.y + b.y) / 2 - r.top;
    this.pinch = { t0: performance.now(), moved: 0, a0: { ...a }, b0: { ...b }, d0: Math.hypot(a.x - b.x, a.y - b.y) || 1, s0: this.view.scale, u0: this.view.cx + (mx - w / 2) / this.view.scale, v0: this.view.cy - (my - h / 2) / this.view.scale };
  }
  pinchMove() {
    const [a, b] = [...this.ptrs.values()]; const r = this.svg.getBoundingClientRect(); const [w, h] = this.size(); const P = this.pinch;
    P.moved = Math.max(P.moved, Math.hypot(a.x - P.a0.x, a.y - P.a0.y), Math.hypot(b.x - P.b0.x, b.y - P.b0.y));
    const s = Math.min(200, Math.max(0.05, P.s0 * Math.hypot(a.x - b.x, a.y - b.y) / P.d0));
    const mx = (a.x + b.x) / 2 - r.left, my = (a.y + b.y) / 2 - r.top;
    this.view.scale = s; this.view.cx = P.u0 - (mx - w / 2) / s; this.view.cy = P.v0 + (my - h / 2) / s;
    this.camera(); this.render();
  }
  up(e) {
    if (this.touchPress) {
      const tp = this.touchPress; this.touchPress = null; const moved = Math.hypot(e.clientX - tp.x, e.clientY - tp.y) > 10;
      if (this.draft && (!tp.startedDraft || moved)) this.finishDraft(this.draft.cur, this.draft.curId);
      return;
    }
    if (this.pan) { if (this.pan.clear && !this.pan.moved) { this.sel.clear(); this.emitSel(); this.render(); } this.pan = null; return; }
    if (this.drag) {
      const d = this.drag; this.drag = null;
      if (d.moved) {
        this.sel.delete(this.pressed?.key); this.dragged = true;
        // dropped a point onto another point → make them coincident
        if (d.kind === 'p') {
          const p = this.pt(d.id); const other = this.hit(p.x, p.y, { pointsOnly: true, exclude: d.id });
          if (other) {
            const oid = other.slice(2);
            const r = tryAddConstraint(this.sk, { id: this.newId('k'), type: 'coincident', refs: [d.id, oid] }, this.getScope());
            if (!r.ok) this.toast(r.msg, 'warn');
          }
        }
        this.history(d.snap); this.solve(); this.onChange('geometry');
      } else if (this.pressed && !this.pressed.toggled) { this.sel.delete(this.pressed.key); }
      this.pressed = null; this.render(); this.emitSel(); return;
    }
    if (this.pressed && !this.pressed.toggled) { this.sel.delete(this.pressed.key); this.emitSel(); this.render(); }
    this.pressed = null;
  }
  history(snapJson) { this.beforeChange(snapJson); }
  doDrag(u, v) {
    const d = this.drag; const du = u - d.u0, dv = v - d.v0;
    if (!d.moved && Math.hypot(du, dv) * this.view.scale < 3) return;
    d.moved = true;
    const orig = new Map(d.orig.map(([id, x, y]) => [id, [x, y]]));
    // restore originals then apply move
    for (const p of this.sk.points) { const o = orig.get(p.id); p.x = o[0]; p.y = o[1]; }
    this.sk.circles.forEach((c, i) => { c.r = d.r0[i]; });
    const movePt = (id) => { if (id === ORIGIN || this.isRef(id)) return; const p = this.pt(id); const o = orig.get(id); p.x = o[0] + du; p.y = o[1] + dv; };
    if (d.kind === 'p') { const p = this.pt(d.id); const [gu, gv] = [orig.get(d.id)[0] + du, orig.get(d.id)[1] + dv]; const s = this.step() / 2; p.x = Math.round(gu / s) * s; p.y = Math.round(gv / s) * s; }
    else if (d.kind === 'l') { const l = this.sk.lines.find((x) => x.id === d.id); movePt(l.p1); movePt(l.p2); }
    else if (d.kind === 'c') { const c = this.sk.circles.find((x) => x.id === d.id); const ctr = this.pt(c.c); c.r = Math.max(0.5, Math.hypot(u - ctr.x, v - ctr.y)); }
    const st = solveSketch(this.sk, this.getScope());
    if (!st.ok) { // could not follow: keep previous valid state
      for (const p of this.sk.points) { const o = orig.get(p.id); p.x = o[0]; p.y = o[1]; }
      this.sk.circles.forEach((c, i) => { c.r = d.r0[i]; });
      solveSketch(this.sk, this.getScope());
    }
    this.status = st; this.render();
  }
  addPoint(pos, id) { if (id) return id; const nid = this.newId('p'); this.sk.points.push({ id: nid, x: pos[0], y: pos[1] }); return nid; }
  finishDraft(pos, snapId) {
    const d = this.draft; const snap = JSON.stringify(this.sk);
    if (Math.hypot(pos[0] - d.start[0], pos[1] - d.start[1]) < 1e-6) return;
    const scope = this.getScope(); const auto = [];
    if (d.tool === 'line') {
      const a = this.addPoint(d.start, d.startId), b = this.addPoint(pos, snapId);
      const id = this.newId('l'); this.sk.lines.push({ id, p1: a, p2: b });
      const ang = Math.abs(Math.atan2(pos[1] - d.start[1], pos[0] - d.start[0]) * 180 / Math.PI);
      if (ang < 4 || ang > 176) auto.push({ type: 'horizontal', refs: [id] }); else if (Math.abs(ang - 90) < 4) auto.push({ type: 'vertical', refs: [id] });
      // continue the polyline unless we closed onto an existing point
      this.draft = snapId ? null : { tool: 'line', start: pos, startId: b, cur: pos, curId: null };
    } else if (d.tool === 'rect') {
      const [x0, y0] = d.start, [x1, y1] = pos;
      if (Math.abs(x1 - x0) < 1e-6 || Math.abs(y1 - y0) < 1e-6) return;
      const ids = [this.addPoint([x0, y0], d.startId), this.addPoint([x1, y0], null), this.addPoint([x1, y1], snapId), this.addPoint([x0, y1], null)];
      const L = ids.map((p, i) => { const id = this.newId('l'); this.sk.lines.push({ id, p1: p, p2: ids[(i + 1) % 4] }); return id; });
      auto.push({ type: 'horizontal', refs: [L[0]] }, { type: 'vertical', refs: [L[1]] }, { type: 'horizontal', refs: [L[2]] }, { type: 'vertical', refs: [L[3]] });
      this.draft = null;
    } else if (d.tool === 'polygon') {
      const n = Math.max(3, Math.min(12, Math.round(this.polySides || 6)));
      const [cx, cy] = d.start; const R = Math.hypot(pos[0] - cx, pos[1] - cy); const a0 = Math.atan2(pos[1] - cy, pos[0] - cx);
      if (R < 1e-6) return;
      const c = this.addPoint(d.start, d.startId); const cid = this.newId('c');
      this.sk.circles.push({ id: cid, c, r: R, construction: true });
      const ids = []; for (let i = 0; i < n; i++) { const a = a0 + (i * 2 * Math.PI) / n; ids.push(this.addPoint([cx + R * Math.cos(a), cy + R * Math.sin(a)], i === 0 ? snapId : null)); }
      const L = ids.map((p, i) => { const id = this.newId('l'); this.sk.lines.push({ id, p1: p, p2: ids[(i + 1) % n] }); return id; });
      // exact by construction, so these are added directly: corners on the circle, all sides equal
      ids.forEach((p) => this.sk.constraints.push({ id: this.newId('k'), type: 'onCircle', refs: [p, cid], grp: cid }));
      L.slice(1).forEach((l) => this.sk.constraints.push({ id: this.newId('k'), type: 'equal', refs: [L[0], l], grp: cid }));
      // level the side closest to horizontal, so a hexagon sits flat
      let best = -1, bd = 4; L.forEach((l, i) => { const a = this.pt(ids[i]), b = this.pt(ids[(i + 1) % n]); const ang = Math.abs(Math.atan2(b.y - a.y, b.x - a.x) * 180 / Math.PI); const dev = Math.min(ang, Math.abs(180 - ang)); if (dev < bd) { bd = dev; best = i; } });
      if (best >= 0) auto.push({ type: 'horizontal', refs: [L[best]] });
      this.draft = null;
    } else if (d.tool === 'circle') {
      const c = this.addPoint(d.start, d.startId); const id = this.newId('c');
      this.sk.circles.push({ id, c, r: Math.hypot(pos[0] - d.start[0], pos[1] - d.start[1]) });
      if (snapId) { const r = tryAddConstraint(this.sk, { id: this.newId('k'), type: 'onCircle', refs: [snapId, id] }, scope); void r; }
      this.draft = null;
    }
    for (const a of auto) tryAddConstraint(this.sk, { id: this.newId('k'), ...a }, scope);
    this.drawnAny = true;
    this.history(snap); this.solve(); this.onChange('geometry'); this.render();
  }
  cancel() { if (this.draft) { this.draft = null; this.render(); return true; } if (this.sel.size) { this.sel.clear(); this.emitSel(); this.render(); return true; } return false; }
  setTool(t) { this.tool = t; this.draft = null; this.render(); }
  // highlight a constraint and the geometry it ties together (from the constraint list)
  showConstraint(id) {
    const c = this.sk.constraints.find((x) => x.id === id); if (!c) return;
    const group = c.grp ? this.sk.constraints.filter((x) => x.grp === c.grp) : [c];
    this.focus = new Set(group.flatMap((x) => x.refs)); if (c.grp) this.focus.add(c.grp);
    this.sel = new Set(['k:' + id]); this.emitSel(); this.render();
  }
  deleteConstraint(id) { this.sel = new Set(['k:' + id]); this.focus = null; this.deleteSelection(); }
  // corners drawn on the origin share the origin point itself; this gives them their own point again
  detachOrigin() {
    const sk = this.sk; const snap = JSON.stringify(sk); const id = this.newId('p');
    sk.points.push({ id, x: 0, y: 0 });
    sk.lines.forEach((l) => { if (l.p1 === ORIGIN) l.p1 = id; if (l.p2 === ORIGIN) l.p2 = id; });
    sk.circles.forEach((c) => { if (c.c === ORIGIN) c.c = id; });
    this.history(snap); this.focus = null; this.sel.clear(); this.emitSel(); this.solve(); this.onChange('detach'); this.render();
  }
  emitSel() { this.onSelection?.(this.selection()); }
  selectAll() {
    const sk = this.feature.sketch; this.draft = null;
    this.sel = new Set([...sk.points.filter((p) => !p.origin && !p.ref).map((p) => 'p:' + p.id), ...sk.lines.map((l) => 'l:' + l.id), ...sk.circles.map((c) => 'c:' + c.id)]);
    this.emitSel(); this.render();
  }
  selection() {
    const s = { points: [], lines: [], circles: [], constraints: [] };
    for (const k of this.sel) { const [t, id] = k.split(':'); ({ p: s.points, l: s.lines, c: s.circles, k: s.constraints })[t].push(id); }
    return s;
  }
  // --- constraints ------------------------------------------------------------
  // returns list of {type, refs} for a constraint button given the selection, or null if not applicable
  plan(type) {
    const s = this.selection(); const P = s.points, L = s.lines, C = s.circles; const n = P.length + L.length + C.length;
    switch (type) {
      case 'coincident':
        if (P.length === 2 && n === 2) return [{ type: 'coincident', refs: P }];
        if (P.length === 1 && L.length === 1 && n === 2) return [{ type: 'onLine', refs: [P[0], L[0]] }];
        if (P.length === 1 && C.length === 1 && n === 2) return [{ type: 'onCircle', refs: [P[0], C[0]] }];
        if (C.length === 2 && n === 2) return [{ type: 'concentric', refs: C }];
        return null;
      case 'horizontal': case 'vertical':
        if (L.length >= 1 && n === L.length) return L.map((l) => ({ type, refs: [l] }));
        if (P.length === 2 && n === 2) return [{ type, refs: P }];
        return null;
      case 'parallel': case 'perpendicular': return L.length === 2 && n === 2 ? [{ type, refs: L }] : null;
      case 'equal':
        if (L.length >= 2 && n === L.length) return L.slice(1).map((l) => ({ type, refs: [L[0], l] }));
        if (C.length >= 2 && n === C.length) return C.slice(1).map((c) => ({ type, refs: [C[0], c] }));
        return null;
      case 'midpoint': return P.length === 1 && L.length === 1 && n === 2 ? [{ type, refs: [P[0], L[0]] }] : null;
      case 'concentric': return C.length === 2 && n === 2 ? [{ type, refs: C }] : null;
      case 'fix': return P.length >= 1 && n === P.length ? P.filter((p) => p !== ORIGIN && !this.isRef(p)).map((p) => { const q = this.pt(p); return { type, refs: [p], x: q.x, y: q.y }; }) : null;
    }
    return null;
  }
  dimPlan() {
    const s = this.selection(); const P = s.points, L = s.lines, C = s.circles; const n = P.length + L.length + C.length;
    const dist = (a, b) => Math.hypot(b.x - a.x, b.y - a.y);
    if (L.length === 1 && n === 1) { const l = this.sk.lines.find((x) => x.id === L[0]); return [{ type: 'length', refs: L, cur: dist(this.pt(l.p1), this.pt(l.p2)), label: 'Length' }]; }
    if (C.length === 1 && n === 1) { const c = this.sk.circles.find((x) => x.id === C[0]); return [{ type: 'diameter', refs: C, cur: 2 * c.r, label: 'Diameter' }]; }
    const pts = P.length === 1 && n === 1 ? [ORIGIN, P[0]] : P.length === 2 && n === 2 ? P : null;
    if (pts) {
      const a = this.pt(pts[0]), b = this.pt(pts[1]); const dx = b.x - a.x, dy = b.y - a.y; const out = [];
      if (Math.abs(dx) > 1e-6) out.push({ type: 'hdist', refs: pts, sign: Math.sign(dx), cur: Math.abs(dx), label: 'Horizontal' });
      if (Math.abs(dy) > 1e-6) out.push({ type: 'vdist', refs: pts, sign: Math.sign(dy), cur: Math.abs(dy), label: 'Vertical' });
      if (Math.abs(dx) > 1e-6 && Math.abs(dy) > 1e-6) out.push({ type: 'distance', refs: pts, cur: Math.hypot(dx, dy), label: 'Straight' });
      return out.length ? out : null;
    }
    if (P.length === 1 && L.length === 1 && n === 2) {
      const p = this.pt(P[0]); const l = this.sk.lines.find((x) => x.id === L[0]); const a = this.pt(l.p1), b = this.pt(l.p2);
      const cr = ((p.x - a.x) * (b.y - a.y) - (p.y - a.y) * (b.x - a.x)) / (dist(a, b) || 1);
      return [{ type: 'pointLine', refs: [P[0], L[0]], sign: Math.sign(cr) || 1, cur: Math.abs(cr), label: 'Distance' }];
    }
    if (L.length === 2 && n === 2) { // distance between parallel lines → point-line
      const l1 = this.sk.lines.find((x) => x.id === L[0]), l2 = this.sk.lines.find((x) => x.id === L[1]); const p = this.pt(l2.p1); const a = this.pt(l1.p1), b = this.pt(l1.p2);
      const cr = ((p.x - a.x) * (b.y - a.y) - (p.y - a.y) * (b.x - a.x)) / (dist(a, b) || 1);
      return [{ type: 'pointLine', refs: [l2.p1, L[0]], sign: Math.sign(cr) || 1, cur: Math.abs(cr), label: 'Distance' }];
    }
    return null;
  }
  applyConstraint(type) {
    const plan = this.plan(type);
    if (!plan) return false;
    const snap = JSON.stringify(this.sk); let added = 0; let msg = null;
    for (const c of plan) { const r = tryAddConstraint(this.sk, { id: this.newId('k'), ...c }, this.getScope()); if (r.ok) added++; else msg = r.msg; }
    if (added) { this.history(snap); this.sel.clear(); this.emitSel(); }
    if (msg) this.toast(msg, 'warn');
    this.solve(); this.onChange('constraint'); this.render();
    return true;
  }
  // Show the dimension popover for the selection (or for editing an existing dimension)
  dimension(existingId = null) {
    let options; let editing = null;
    if (existingId) { editing = this.sk.constraints.find((c) => c.id === existingId); if (!editing) return; options = [{ type: editing.type, label: CONSTRAINT_INFO[editing.type].label }]; }
    else { options = this.dimPlan(); if (!options) { this.toast('Select one line, a circle, one or two points, or a point and a line.', 'info'); return; } }
    const pop = this.popover; let chosen = 0;
    const box = this.selectionScreenBox(editing);
    pop.innerHTML = `<div class="pop-title">${editing ? 'Edit dimension' : 'Dimension'}</div>
      ${options.length > 1 ? `<div class="seg">${options.map((o, i) => `<button type="button" data-i="${i}" class="${i === 0 ? 'on' : ''}">${esc(o.label)}</button>`).join('')}</div>` : `<div class="pop-sub">${esc(options[0].label)}</div>`}
      <form><input name="v" autocomplete="off" spellcheck="false" inputmode="decimal" value="${esc(editing ? editing.value : fmt(options[0].cur))}"><span class="unit">mm</span><button class="btn primary" type="submit">OK</button></form>
      <div class="pop-hint">A number, or a parameter name like <b>width</b> or <b>width/2</b></div><div class="pop-err" role="alert"></div>`;
    const [w, h] = this.size();
    pop.style.left = Math.min(w - 250, Math.max(8, box[0] + 14)) + 'px'; pop.style.top = Math.min(h - 170, Math.max(8, box[1] + 14)) + 'px';
    pop.hidden = false;
    const input = pop.querySelector('input'); input.focus(); input.select();
    pop.querySelectorAll('.seg button').forEach((b) => b.onclick = () => { chosen = +b.dataset.i; pop.querySelectorAll('.seg button').forEach((x) => x.classList.toggle('on', x === b)); input.value = fmt(options[chosen].cur); input.focus(); input.select(); });
    pop.querySelector('form').onsubmit = (ev) => {
      ev.preventDefault(); const val = input.value.trim(); const err = pop.querySelector('.pop-err');
      try { const n = evaluate(val, this.getScope()); if (n <= 0 && !['hdist', 'vdist', 'pointLine'].includes(options[chosen].type)) throw new Error('Must be more than 0'); } catch (e2) { err.textContent = e2.message; return; }
      const snap = JSON.stringify(this.sk);
      if (editing) {
        const old = editing.value; editing.value = val;
        const st = solveSketch(this.sk, this.getScope());
        if (!st.ok) { editing.value = old; solveSketch(this.sk, this.getScope()); err.textContent = 'The sketch can’t take that size (other constraints get in the way).'; return; }
      } else {
        const o = options[chosen]; const c = { id: this.newId('k'), type: o.type, refs: o.refs, value: val }; if (o.sign) c.sign = o.sign;
        const r = tryAddConstraint(this.sk, c, this.getScope());
        if (!r.ok) { err.textContent = r.msg; return; }
      }
      this.history(snap); pop.hidden = true; this.sel.clear(); this.emitSel(); this.solve(); this.onChange('dimension'); this.render();
    };
    input.onkeydown = (ev) => { if (ev.key === 'Escape') { pop.hidden = true; ev.stopPropagation(); } };
  }
  selectionScreenBox(editing) {
    if (editing) { const g = (this.glyphBoxes || []).find((x) => x.id === editing.id); if (g) return [g.x, g.y]; }
    const pts = [];
    for (const k of this.sel) { const [t, id] = k.split(':'); if (t === 'p') pts.push(this.pt(id)); if (t === 'l') { const l = this.sk.lines.find((x) => x.id === id); pts.push(this.pt(l.p1), this.pt(l.p2)); } if (t === 'c') { const c = this.sk.circles.find((x) => x.id === id); pts.push(this.pt(c.c)); } }
    if (!pts.length) { const [w, h] = this.size(); return [w / 2, h / 2]; }
    const sc = pts.map((p) => this.toScreen(p.x, p.y)); return [sc.reduce((a, p) => a + p[0], 0) / sc.length, sc.reduce((a, p) => a + p[1], 0) / sc.length];
  }
  dbl(e) {
    const [u, v] = this.toPlane(e); const h = this.hit(u, v);
    if (h && h.startsWith('k:')) { const c = this.sk.constraints.find((x) => x.id === h.slice(2)); if (c && CONSTRAINT_INFO[c.type].dim) this.dimension(c.id); }
  }
  deleteSelection() {
    if (!this.sel.size) return false;
    const snap = JSON.stringify(this.sk); const sk = this.sk; const s = this.selection();
    const delPts = new Set(s.points.filter((p) => p !== ORIGIN && !this.isRef(p))); const delLines = new Set(s.lines); const delCircles = new Set(s.circles);
    for (const l of sk.lines) if (delPts.has(l.p1) || delPts.has(l.p2)) delLines.add(l.id);
    for (const c of sk.circles) if (delPts.has(c.c)) delCircles.add(c.id);
    sk.lines = sk.lines.filter((l) => !delLines.has(l.id)); sk.circles = sk.circles.filter((c) => !delCircles.has(c.id));
    const used = new Set([ORIGIN]); sk.lines.forEach((l) => { used.add(l.p1); used.add(l.p2); }); sk.circles.forEach((c) => used.add(c.c));
    sk.points = sk.points.filter((p) => (used.has(p.id) || p.ref) && !delPts.has(p.id));
    const alive = new Set([...sk.points.map((p) => p.id), ...sk.lines.map((l) => l.id), ...sk.circles.map((c) => c.id)]);
    const delK = new Set(s.constraints); const delG = new Set(sk.constraints.filter((c) => delK.has(c.id) && c.grp).map((c) => c.grp));
    sk.constraints.forEach((c) => { if (c.grp && delG.has(c.grp)) delK.add(c.id); });
    sk.constraints = sk.constraints.filter((c) => !delK.has(c.id) && c.refs.every((r) => alive.has(r)));
    this.sel.clear(); this.history(snap); this.emitSel(); this.solve(); this.onChange('delete'); this.render();
    return true;
  }
  toggleConstruction() {
    const s = this.selection(); if (!s.lines.length && !s.circles.length) { this.toast('Select lines or circles first.', 'info'); return; }
    const snap = JSON.stringify(this.sk);
    const all = [...this.sk.lines.filter((l) => s.lines.includes(l.id)), ...this.sk.circles.filter((c) => s.circles.includes(c.id))];
    const to = !all.every((x) => x.construction); all.forEach((x) => { x.construction = to; });
    this.history(snap); this.onChange('geometry'); this.render();
  }
  // --- rendering -----------------------------------------------------------------
  render() {
    if (!this.feature) return;
    const [w, h] = this.size(); const sk = this.sk; const st = this.status || { defined: new Set() };
    const S = (p) => this.toScreen(p.x, p.y);
    const out = [];
    // grid
    const step = this.step(); const major = step * 5;
    const u0 = this.view.cx - w / 2 / this.view.scale, u1 = this.view.cx + w / 2 / this.view.scale, v0 = this.view.cy - h / 2 / this.view.scale, v1 = this.view.cy + h / 2 / this.view.scale;
    // engineer's paper: a dot at every grid crossing, thin rules every 5th line
    let minor = '', maj = ''; const stepPx = step * this.view.scale;
    for (let u = Math.ceil(u0 / step) * step; u <= u1; u += step) { const x = this.toScreen(u, 0)[0].toFixed(1); minor += `M${x} 0V${h}`; if (Math.abs(u / major - Math.round(u / major)) < 1e-6) maj += `M${x} 0V${h}`; }
    for (let v = Math.ceil(v0 / step) * step; v <= v1; v += step) { const y = this.toScreen(0, v)[1].toFixed(1); if (Math.abs(v / major - Math.round(v / major)) < 1e-6) maj += `M0 ${y}H${w}`; }
    const yTop = this.toScreen(0, Math.floor(v1 / step) * step)[1];
    out.push(`<path class="g-maj" d="${maj}"/><path class="g-min" d="${minor}" stroke-dasharray="0.01 ${stepPx.toFixed(3)}" stroke-dashoffset="${(stepPx - yTop).toFixed(3)}"/>`);
    const [ox, oy] = this.toScreen(0, 0);
    out.push(`<path class="axis-u" d="M0 ${oy}H${w}"/><path class="axis-v" d="M${ox} 0V${h}"/>`);
    if (this.outline?.length) { let d = ''; for (let i = 0; i < this.outline.length; i += 4) { const [a, b] = this.toScreen(this.outline[i], this.outline[i + 1]); const [c, e] = this.toScreen(this.outline[i + 2], this.outline[i + 3]); d += `M${a.toFixed(1)} ${b.toFixed(1)}L${c.toFixed(1)} ${e.toFixed(1)}`; } out.push(`<path class="face-outline" d="${d}"/>`); }
    const fc = this.focus || new Set();
    const cls = (key, id, extra = '') => `${extra}${st.defined?.has(id) ? ' def' : ' free'}${this.sel.has(key) || fc.has(id) ? ' sel' : ''}${this.hover === key ? ' hov' : ''}`;
    for (const c of sk.circles) { const [x, y] = S(this.pt(c.c)); out.push(`<circle class="ent${c.construction ? ' cons' : ''}${cls('c:' + c.id, c.id)}" cx="${x}" cy="${y}" r="${c.r * this.view.scale}"/>`); }
    for (const l of sk.lines) { const [x1, y1] = S(this.pt(l.p1)), [x2, y2] = S(this.pt(l.p2)); out.push(`<line class="ent${l.construction ? ' cons' : ''}${cls('l:' + l.id, l.id)}" x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}"/>`); }
    // constraints & dimensions
    this.glyphBoxes = [];
    const ctr = sk.points.reduce((a, p) => [a[0] + p.x / sk.points.length, a[1] + p.y / sk.points.length], [0, 0]);
    const perLine = new Map(); const perPoint = new Map();
    const groups = new Set();
    for (const c of sk.constraints) {
      if (c.grp) { // a regular polygon shows one tag instead of a dozen
        if (groups.has(c.grp)) continue; groups.add(c.grp);
        const ci = sk.circles.find((x) => x.id === c.grp); if (!ci) continue; const [px, py] = S(this.pt(ci.c)); const n = sk.constraints.filter((x) => x.grp === c.grp && x.type === 'onCircle').length;
        const key = 'k:' + c.id; const extra = (this.sel.has(key) ? ' sel' : '') + (this.hover === key ? ' hov' : '');
        this.glyphBoxes.push({ id: c.id, x: px + 16, y: py + 16, w: 26, h: 16 });
        out.push(`<g class="glyph${extra}"><title>Regular polygon: ${n} equal sides, corners on the dashed circle</title><rect x="${px + 3}" y="${py + 8}" width="26" height="16" rx="4"/><text x="${px + 16}" y="${py + 20}">⬡${n}</text></g>`);
        continue;
      }
      const info = CONSTRAINT_INFO[c.type]; const key = 'k:' + c.id; const selC = this.sel.has(key) ? ' sel' : ''; const hovC = this.hover === key ? ' hov' : '';
      if (info.dim) { out.push(this.renderDim(c, ctr, selC + hovC)); continue; }
      // glyph anchor
      let ax, ay;
      const lineRef = c.refs.find((r) => sk.lines.some((l) => l.id === r));
      if (['horizontal', 'vertical', 'parallel', 'perpendicular', 'equal'].includes(c.type) && lineRef) {
        for (const r of c.refs.filter((r) => sk.lines.some((l) => l.id === r))) {
          const l = sk.lines.find((x) => x.id === r); const [x1, y1] = S(this.pt(l.p1)), [x2, y2] = S(this.pt(l.p2));
          const k = perLine.get(r) || 0; perLine.set(r, k + 1);
          const len = Math.hypot(x2 - x1, y2 - y1) || 1; const nx = -(y2 - y1) / len, ny = (x2 - x1) / len; const tx = (x2 - x1) / len, ty = (y2 - y1) / len;
          ax = (x1 + x2) / 2 + nx * 13 + tx * (k * 18 - 0); ay = (y1 + y2) / 2 + ny * 13 + ty * (k * 18);
          out.push(this.glyph(c, ax, ay, selC + hovC));
        }
        continue;
      }
      const circ = sk.circles.find((x) => x.id === c.refs[0] || x.id === c.refs[1]);
      const pid = c.refs.find((r) => sk.points.some((p) => p.id === r)) || (circ && circ.c);
      if (!pid) continue;
      const [px, py] = S(this.pt(pid)); const k = perPoint.get(pid) || 0; perPoint.set(pid, k + 1);
      out.push(this.glyph(c, px + 12 + k * 17, py - 12, selC + hovC));
    }
    for (const p of sk.points) {
      const [x, y] = S(p); const key = 'p:' + p.id;
      if (p.ref) { const sz = this.sel.has(key) || this.hover === key ? 5 : 3.5; out.push(`<rect class="ref${this.sel.has(key) ? ' sel' : ''}${this.hover === key ? ' hov' : ''}" x="${x - sz}" y="${y - sz}" width="${2 * sz}" height="${2 * sz}"/>`); continue; }
      if (p.origin) { out.push(`<circle class="origin${this.sel.has(key) ? ' sel' : ''}${this.hover === key ? ' hov' : ''}" cx="${x}" cy="${y}" r="5"/>`); continue; }
      out.push(`<circle class="pt${cls(key, p.id)}" cx="${x}" cy="${y}" r="${this.sel.has(key) || this.hover === key ? 5 : 3.5}"/>`);
    }
    // draft preview
    if (this.draft) {
      const d = this.draft; const [x1, y1] = this.toScreen(...d.start), [x2, y2] = this.toScreen(...d.cur);
      if (d.tool === 'line') out.push(`<line class="draft" x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}"/>`);
      if (d.tool === 'rect') out.push(`<rect class="draft" x="${Math.min(x1, x2)}" y="${Math.min(y1, y2)}" width="${Math.abs(x2 - x1)}" height="${Math.abs(y2 - y1)}"/>`);
      if (d.tool === 'circle') out.push(`<circle class="draft" cx="${x1}" cy="${y1}" r="${Math.hypot(x2 - x1, y2 - y1)}"/>`);
      if (d.tool === 'polygon') {
        const n = Math.max(3, Math.min(12, Math.round(this.polySides || 6))); const R = Math.hypot(x2 - x1, y2 - y1); const a0 = Math.atan2(y2 - y1, x2 - x1);
        const pts = Array.from({ length: n }, (_, i) => `${x1 + R * Math.cos(a0 + (i * 2 * Math.PI) / n)},${y1 + R * Math.sin(a0 + (i * 2 * Math.PI) / n)}`).join(' ');
        out.push(`<circle class="draft" cx="${x1}" cy="${y1}" r="${R}" opacity=".4"/><polygon class="draft" points="${pts}"/>`);
      }
      const len = d.tool === 'polygon' ? `${Math.max(3, Math.min(12, Math.round(this.polySides || 6)))} sides · corner ⌀ ${fmt(2 * Math.hypot(d.cur[0] - d.start[0], d.cur[1] - d.start[1]))}` : d.tool === 'circle' ? `⌀ ${fmt(2 * Math.hypot(d.cur[0] - d.start[0], d.cur[1] - d.start[1]))}` : d.tool === 'rect' ? `${fmt(Math.abs(d.cur[0] - d.start[0]))} × ${fmt(Math.abs(d.cur[1] - d.start[1]))}` : fmt(Math.hypot(d.cur[0] - d.start[0], d.cur[1] - d.start[1]));
      out.push(`<text class="draft-t" x="${x2 + 12}" y="${y2 - 10}">${len}</text>`);
    }
    this.svg.setAttribute('viewBox', `0 0 ${w} ${h}`);
    this.svg.innerHTML = out.join('');
  }
  glyph(c, x, y, extra) {
    const g = CONSTRAINT_INFO[c.type].glyph; this.glyphBoxes.push({ id: c.id, x, y, w: 16, h: 16 });
    return `<g class="glyph${extra}"><title>${esc(CONSTRAINT_INFO[c.type].label)}</title><rect x="${x - 8}" y="${y - 8}" width="16" height="16" rx="4"/><text x="${x}" y="${y + 4}">${g}</text></g>`;
  }
  renderDim(c, ctr, extra) {
    const sk = this.sk; const S = (p) => this.toScreen(p.x, p.y);
    let val; try { val = evaluate(c.value, this.getScope()); } catch { val = NaN; }
    const label = isNum(c.value) ? fmt(val) : `${c.value} = ${isFinite(val) ? fmt(val) : '?'}`;
    let path = '', tx, ty;
    const dimLine = (A, B, side) => { // A,B screen points; offset perpendicular
      const len = Math.hypot(B[0] - A[0], B[1] - A[1]) || 1; let nx = -(B[1] - A[1]) / len, ny = (B[0] - A[0]) / len;
      const [cx, cy] = this.toScreen(ctr[0], ctr[1]); const mx = (A[0] + B[0]) / 2, my = (A[1] + B[1]) / 2;
      if (side == null) { if ((mx - cx) * nx + (my - cy) * ny < 0) { nx = -nx; ny = -ny; } } else if (side < 0) { nx = -nx; ny = -ny; }
      const o = 26; const a = [A[0] + nx * o, A[1] + ny * o], b = [B[0] + nx * o, B[1] + ny * o];
      path = `M${A[0] + nx * 4} ${A[1] + ny * 4}L${a[0] + nx * 4} ${a[1] + ny * 4}M${B[0] + nx * 4} ${B[1] + ny * 4}L${b[0] + nx * 4} ${b[1] + ny * 4}M${a[0]} ${a[1]}L${b[0]} ${b[1]}`;
      tx = (a[0] + b[0]) / 2 + nx * 10; ty = (a[1] + b[1]) / 2 + ny * 10 + 4;
    };
    if (c.type === 'length') { const l = sk.lines.find((x) => x.id === c.refs[0]); dimLine(S(this.pt(l.p1)), S(this.pt(l.p2))); }
    else if (c.type === 'distance') dimLine(S(this.pt(c.refs[0])), S(this.pt(c.refs[1])));
    else if (c.type === 'hdist' || c.type === 'vdist') {
      const A = S(this.pt(c.refs[0])), B = S(this.pt(c.refs[1]));
      if (c.type === 'hdist') { const y = Math.max(A[1], B[1]) + 28; path = `M${A[0]} ${A[1] + 4}V${y + 4}M${B[0]} ${B[1] + 4}V${y + 4}M${A[0]} ${y}H${B[0]}`; tx = (A[0] + B[0]) / 2; ty = y + 16; }
      else { const x = Math.min(A[0], B[0]) - 28; path = `M${A[0] - 4} ${A[1]}H${x - 4}M${B[0] - 4} ${B[1]}H${x - 4}M${x} ${A[1]}V${B[1]}`; tx = x - 8; ty = (A[1] + B[1]) / 2 + 4; }
    } else if (c.type === 'pointLine') {
      const p = this.pt(c.refs[0]); const l = sk.lines.find((x) => x.id === c.refs[1]); const a = this.pt(l.p1), b = this.pt(l.p2);
      const dx = b.x - a.x, dy = b.y - a.y; const t = ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy || 1);
      const A = S(p), B = this.toScreen(a.x + t * dx, a.y + t * dy); path = `M${A[0]} ${A[1]}L${B[0]} ${B[1]}`; tx = (A[0] + B[0]) / 2 + 10; ty = (A[1] + B[1]) / 2 - 6;
    } else if (c.type === 'diameter') {
      const ci = sk.circles.find((x) => x.id === c.refs[0]); const [x, y] = S(this.pt(ci.c)); const r = ci.r * this.view.scale; const k = Math.SQRT1_2;
      path = `M${x - r * k} ${y + r * k}L${x + r * k + 14} ${y - r * k - 14}`; tx = x + r * k + 18; ty = y - r * k - 18;
    }
    const text = (c.type === 'diameter' ? '⌀ ' : '') + label; const tw = text.length * 7.2 + 10;
    const anchor = c.type === 'vdist' ? 'end' : c.type === 'diameter' ? 'start' : 'middle';
    const bx = anchor === 'middle' ? tx - tw / 2 : anchor === 'end' ? tx - tw + 4 : tx - 4;
    this.glyphBoxes.push({ id: c.id, x: bx + tw / 2, y: ty - 4, w: tw, h: 18 });
    return `<g class="dim${extra}"><path d="${path}"/><rect x="${bx}" y="${ty - 13}" width="${tw}" height="18" rx="4"/><text x="${anchor === 'middle' ? tx : anchor === 'end' ? tx : tx + 1}" y="${ty}" text-anchor="${anchor}">${esc(text)}</text></g>`;
  }
}
