import { Viewer, PLANE_BASIS } from './viewer.js';
import { SketchEditor } from './sketch.js';
import { emptySketch, solveSketch, CONSTRAINT_INFO } from './solver.js';
import { evalParams, evaluate } from './expr.js';
import { LESSONS } from './lessons.js';
import { makeZip } from './zip.js';
import { matchEdges, makeEdgeRef, makeFaceRef, frameFromFace } from './match.js';

const $ = (s, r = document) => r.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmt = (v) => (Math.round(v * 100) / 100).toString();
const store = { get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch { return d; } }, set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* storage unavailable */ } } };

const TYPES = {
  sketch: { label: 'Sketch', icon: '✎', min: 1, help: 'A flat drawing on a plane. Everything starts here.' },
  extrude: { label: 'Extrude', icon: '⇡', min: 1, help: 'Gives a closed sketch thickness: add material or cut it away.' },
  revolve: { label: 'Revolve', icon: '↻', min: 2, help: 'Spins a closed sketch around an axis: knobs, wheels, rings, bottle caps, funnels.' },
  box: { label: 'Box', icon: '▣', min: 2, help: 'A quick block, no sketch needed.' },
  cylinder: { label: 'Cylinder', icon: '◉', min: 2, help: 'A quick round post or hole.' },
  fillet: { label: 'Fillet', icon: '◜', min: 3, help: 'Rounds edges. Nicer to hold, stronger corners. Do it before a shell when you can.' },
  shell: { label: 'Shell', icon: '◫', min: 2, help: 'Hollows out a body with an even wall. Great for enclosures.' },
  chamfer: { label: 'Chamfer', icon: '◸', min: 2, help: 'Bevels edges at 45°. A small one on the bottom edge stops the first layer from bulging; on a hole it makes a countersink.' },
};
const DEFAULTS = {
  sketch: () => ({ plane: 'XY', offset: '0', shiftX: '0', shiftY: '0', sketch: emptySketch() }),
  extrude: () => ({ distance: '10', direction: 'normal', mode: 'add', throughAll: false, corner: '0', taper: '100' }),
  revolve: () => ({ axis: 'y', angle: '360', mode: 'add' }),
  box: () => ({ sx: '20', sy: '20', sz: '20', x: '0', y: '0', z: '0', centered: false, mode: 'add', corner: '0' }),
  cylinder: () => ({ d: '10', h: '20', x: '0', y: '0', z: '0', mode: 'add' }),
  shell: () => ({ thickness: '2', open: 'top', body: 'last' }),
  fillet: () => ({ radius: '2', edges: 'vertical', body: 'last' }),
  chamfer: () => ({ radius: '1', edges: 'top', body: 'last' }),
};
const EDGE_OPTS = [['pick', 'Pick in 3D', 2], ['vertical', 'Vertical'], ['top', 'Top'], ['bottom', 'Bottom'], ['all', 'All']];
const MODE_OPTS = [['add', 'Add'], ['cut', 'Cut'], ['new', 'New part', 99]];
const FIELDS = {
  sketch: [{ k: 'plane', label: 'Plane', kind: 'seg', opts: [['XY', 'Top'], ['XZ', 'Front'], ['YZ', 'Right'], ['face', 'On a face', 2]] }, { k: 'offset', label: 'Offset from plane', kind: 'expr', min: 3 },
    { k: 'shiftX', label: 'Move sideways (sketch X)', kind: 'expr', min: 2 }, { k: 'shiftY', label: 'Move up/down (sketch Y)', kind: 'expr', min: 2, hint: 'Moves the whole sketch; its own constraints stay as they are.' },
    { k: 'rx', label: 'Tilt around sketch X', kind: 'expr', unit: '°', min: 2 }, { k: 'ry', label: 'Tilt around sketch Y', kind: 'expr', unit: '°', min: 2 }, { k: 'rz', label: 'Turn in its plane', kind: 'expr', unit: '°', min: 2, hint: 'Turns the whole sketch around its own origin (the 0,0 point after offset and moving): first the tilts, then the turn.' }],
  extrude: [{ k: 'sketchId', label: 'Sketch', kind: 'sketch' }, { k: 'mode', label: 'Type', kind: 'seg', opts: MODE_OPTS, min: 2 }, { k: 'body', label: 'Part', kind: 'body', min: 99 }, { k: 'distance', label: 'Distance', kind: 'expr', show: (f) => !f.throughAll },
    { k: 'direction', label: 'Direction', kind: 'seg', opts: [['normal', 'One way'], ['reverse', 'Other way'], ['symmetric', 'Both ways']], show: (f) => !f.throughAll }, { k: 'throughAll', label: 'Through all', kind: 'check', min: 2, show: (f) => f.mode === 'cut' },
    { k: 'corner', label: 'Round corners (radius)', kind: 'expr', min: 2 },
    { k: 'taper', label: 'Taper: size of the far end', kind: 'expr', unit: '%', min: 2, show: (f) => !f.throughAll, hint: '100 = straight walls · 50 = half size · 0 = a point (pyramid or cone)' }],
  revolve: [{ k: 'sketchId', label: 'Sketch', kind: 'sketch' }, { k: 'axis', label: 'Axis', kind: 'axis' }, { k: 'angle', label: 'Angle', kind: 'expr', unit: '°', hint: '360 = all the way round' }, { k: 'mode', label: 'Type', kind: 'seg', opts: MODE_OPTS }, { k: 'body', label: 'Part', kind: 'body', min: 99 }],
  box: [{ k: 'sx', label: 'Width (X)', kind: 'expr' }, { k: 'sy', label: 'Depth (Y)', kind: 'expr' }, { k: 'sz', label: 'Height (Z)', kind: 'expr' }, { k: 'x', label: 'Position X', kind: 'expr' }, { k: 'y', label: 'Position Y', kind: 'expr' }, { k: 'z', label: 'Position Z', kind: 'expr' }, { k: 'corner', label: 'Round corners (radius)', kind: 'expr' }, { k: 'centered', label: 'Centered on X/Y position', kind: 'check' }, { k: 'rx', label: 'Rotate around X', kind: 'expr', unit: '°', min: 2 }, { k: 'ry', label: 'Rotate around Y', kind: 'expr', unit: '°', min: 2 }, { k: 'rz', label: 'Rotate around Z', kind: 'expr', unit: '°', min: 2, hint: 'Turns the box around its position point (the corner, or the center when centered). First X, then Y, then Z.' }, { k: 'mode', label: 'Type', kind: 'seg', opts: MODE_OPTS }, { k: 'body', label: 'Part', kind: 'body', min: 99 }],
  cylinder: [{ k: 'd', label: 'Diameter', kind: 'expr' }, { k: 'h', label: 'Height', kind: 'expr' }, { k: 'x', label: 'Center X', kind: 'expr' }, { k: 'y', label: 'Center Y', kind: 'expr' }, { k: 'z', label: 'Bottom Z', kind: 'expr' }, { k: 'rx', label: 'Rotate around X', kind: 'expr', unit: '°', min: 2 }, { k: 'ry', label: 'Rotate around Y', kind: 'expr', unit: '°', min: 2 }, { k: 'rz', label: 'Rotate around Z', kind: 'expr', unit: '°', min: 2, hint: 'Turns the cylinder around the center of its bottom. Rotate X or Y by 90 to lay it on its side.' }, { k: 'mode', label: 'Type', kind: 'seg', opts: MODE_OPTS }, { k: 'body', label: 'Part', kind: 'body', min: 99 }],
  shell: [{ k: 'body', label: 'Part', kind: 'body', min: 99 }, { k: 'thickness', label: 'Wall thickness', kind: 'expr' }, { k: 'open', label: 'Open face', kind: 'select', opts: [['top', 'Top'], ['bottom', 'Bottom'], ['topbottom', 'Top and bottom (a tube)'], ['front', 'Front'], ['back', 'Back'], ['left', 'Left'], ['right', 'Right']] }],
  fillet: [{ k: 'body', label: 'Part', kind: 'body', min: 99 }, { k: 'radius', label: 'Radius', kind: 'expr' }, { k: 'edges', label: 'Edges', kind: 'seg', opts: EDGE_OPTS }],
  chamfer: [{ k: 'body', label: 'Part', kind: 'body', min: 99 }, { k: 'radius', label: 'Distance', kind: 'expr' }, { k: 'edges', label: 'Edges', kind: 'seg', opts: EDGE_OPTS }],
};
const SK_TOOLS = [
  { id: 'select', label: 'Select', key: 'S', min: 1, tip: 'Select things to constrain them. Drag points and lines to move them.', touch: 'Tap things to select them, then pick a constraint or Dimension. Drag to move; pinch with two fingers to zoom and pan. Tap with two fingers to undo.' },
  { id: 'line', label: 'Line', key: 'L', min: 2, tip: 'Click point by point. Click an existing point (or press Esc) to stop.', touch: 'Drag from point to point (or tap point by point). Tap an existing point, or tap Select, to stop.' },
  { id: 'rect', label: 'Rectangle', key: 'R', min: 1, tip: 'Click two opposite corners. Start on the origin to anchor it.', touch: 'Drag from one corner to the opposite corner. Start on the origin to anchor it.' },
  { id: 'circle', label: 'Circle', key: 'C', min: 2, tip: 'Click the center, then click on the edge.', touch: 'Drag from the center outward.' },
  { id: 'polygon', label: 'Polygon', key: 'P', min: 2, tip: 'Click the center, then a corner. Size it with Dimension: the dashed circle sets the corner-to-corner size; two opposite sides give the size across flats (an M3 nut is 5.5 mm across flats; add about 0.3 mm for a nut trap).', touch: 'Drag from the center to a corner. Then Dimension the dashed circle (corner to corner) or two opposite sides (across flats).' },
];
const SK_CONS = [
  { id: 'coincident', key: 'I', label: 'Coincident', min: 2, need: 'two points, a point + a line, or two circles', tip: 'Makes points touch (or a point lie on a line / circle).' },
  { id: 'horizontal', key: 'H', label: 'Horizontal', min: 2, need: 'one or more lines (or two points)', tip: 'Makes lines level.' },
  { id: 'vertical', key: 'V', label: 'Vertical', min: 2, need: 'one or more lines (or two points)', tip: 'Makes lines straight up.' },
  { id: 'equal', key: 'E', label: 'Equal', min: 2, need: 'two or more lines, or circles', tip: 'Same length (or same size circles).' },
  { id: 'midpoint', key: 'M', label: 'Midpoint', min: 2, need: 'a point and a line', tip: 'Puts a point in the middle of a line. Great for centering.' },
  { id: 'parallel', label: 'Parallel', min: 3, need: 'two lines', tip: 'Lines point the same way.' },
  { id: 'perpendicular', label: 'Perpendicular', min: 3, need: 'two lines', tip: 'Lines meet at 90°.' },
  { id: 'fix', label: 'Fix', min: 3, need: 'points', tip: 'Pins points where they are now.' },
];

// ------------------------------------------------------------------------------------------
const app = {
  doc: null, level: store.get('plato.level', 0), selectedId: null, mode: '3d', results: {}, meshes: [], scope: {}, paramErrors: {},
  undo: [], redo: [], flags: { dragged: false, exported: false }, lesson: store.get('plato.lesson', null), done: store.get('plato.done', []),
};
const blankDoc = () => ({ version: 1, name: 'My part', params: [], features: [], bodyIds: 2 });
// Older projects named parts "Body 1", "Body 2"… by counting; a part is now named after the step that creates it
function migrateBodies(doc) {
  if (!doc || doc.bodyIds === 2) return doc;
  const SOL = ['extrude', 'revolve', 'box', 'cylinder']; const made = [];
  for (const f of doc.features || []) if (!f.suppressed && SOL.includes(f.type) && ((f.mode || 'add') === 'new' || ((f.mode || 'add') === 'add' && !made.length))) made.push(f.id);
  const map = (n) => { const m = /^Body (\d+)$/.exec(n || ''); return m && made[+m[1] - 1] ? made[+m[1] - 1] : n; };
  for (const f of doc.features || []) {
    if (f.body && f.body !== 'last') f.body = map(f.body);
    if (f.face?.body) f.face.body = map(f.face.body);
    if (f.owner) f.owner = map(f.owner); // checked again on the next build
  }
  if (doc.bodyLabels) doc.bodyLabels = Object.fromEntries(Object.entries(doc.bodyLabels).map(([k, v]) => [map(k), v]));
  if (doc.hiddenBodies) doc.hiddenBodies = doc.hiddenBodies.map(map);
  doc.bodyIds = 2; return doc;
}
app.doc = migrateBodies(store.get('plato.doc', null)) || blankDoc();

let viewer;
try { viewer = new Viewer($('#view3d')); 
  viewer.onPick = (h) => onPick(h);
  viewer.onUndo = () => touchUndo();
  viewer.onFaceDbl = (h) => { if (app.level >= 2 && app.mode === '3d' && !app.pick) sketchOnFace(null, h); };
}
catch {
  const noop = () => {}; viewer = { controls: {}, models: { children: [] }, setMeshes: noop, setOverlayLines: noop, view: noop, setSketchCamera: noop, exitSketchCamera: noop, render: noop, setPickMode: noop, setPicked: noop };
  $('#view3d').innerHTML = '<div class="nogl">The 3D view needs WebGL, which this browser has turned off. Sketching, building and exporting still work.</div>';
}
const svg = $('#sketch');
const editor = new SketchEditor({
  svg, host: $('#viewport'), viewer, popover: $('#popover'),
  getScope: () => app.scope,
  getFrame: (f) => frameFor(f),
  beforeChange: (skJson) => { const d = JSON.parse(JSON.stringify(app.doc)); const f = d.features.find((x) => x.id === editor.feature.id); f.sketch = JSON.parse(skJson); pushUndo(JSON.stringify(d)); },
  onChange: () => { changed(); renderConsList(); },
  onStatus: (st) => { sketchStatus(st); },
  onSelection: () => { updateSketchToolbar(); renderConsList(); },
  onUndo: () => touchUndo(),
  toast,
});
viewer.onResize = () => { if (app.mode === 'sketch') { editor.camera(); editor.render(); } };

// ---------------------------------------------------------------- worker
// offline: keep the engine and app in the browser's cache (works on the website, not inside other frames)
if ('serviceWorker' in navigator && location.protocol === 'https:' && !window.claude) { try { navigator.serviceWorker.register('./sw.js').catch(() => {}); } catch { /* not allowed here */ } }
const worker = new Worker(new URL('./worker.js', location.href), { type: 'module' });
let buildId = 0, lastApplied = 0, engineReady = false; const pending = new Map();
worker.onmessage = (ev) => {
  const m = ev.data;
  if (m.type === 'progress') { const pct = Math.round((m.loaded / m.total) * 100); $('#load-bar').style.width = pct + '%'; $('#load-txt').textContent = `Loading the geometry engine… ${(m.loaded / 1e6).toFixed(1)} of ${(m.total / 1e6).toFixed(1)} MB`; }
  else if (m.type === 'ready') { engineReady = true; $('#loading').hidden = true; rebuild(true); }
  else if (m.type === 'built') { if (m.id < lastApplied) return; lastApplied = m.id; applyBuild(m); }
  else if (m.type === 'outline') { pending.get(m.id)?.resolve(m.loops); pending.delete(m.id); }
  else if (m.type === 'exported') { pending.get(m.id)?.resolve(m.buf); pending.delete(m.id); }
  else if (m.type === 'sectioned') { if (m.id === secReq && app.section && app.mode === '3d') { const hid = new Set(app.doc.hiddenBodies || []); viewer.setCaps(m.caps.filter((c) => !hid.has(c.name))); } }
  else if (m.type === 'fatal') { if (pending.has(m.id)) { pending.get(m.id).reject(new Error(m.error)); pending.delete(m.id); } else { $('#load-txt').textContent = 'The geometry engine failed to load: ' + m.error; } }
};
worker.onerror = (e) => { $('#load-txt').textContent = 'The geometry engine failed to start. ' + (e.message || ''); };
worker.postMessage({ type: 'init', wasmUrl: new URL('./kernel.wasm', location.href).href });

let rebuildTimer = 0, busyTimer = 0;
app.live = true; app.stale = false;
function showPaused() {
  $('#paused').hidden = app.live || !app.stale;
  const t = $('#live-toggle'); t.setAttribute('aria-pressed', String(app.live)); t.classList.toggle('off', !app.live);
  $('#live-state').textContent = app.live ? 'on' : 'paused';
}
$('#live-toggle').onclick = () => { app.live = !app.live; showPaused(); if (app.live && app.stale) rebuild(true); toast(app.live ? 'Live updates on' : 'Live updates paused: make your changes, then click “Update model”.', 'info'); };
$('#paused-go').onclick = () => rebuild(true);
// Live updates can be paused while making many changes; edits then wait until “Update model”.
// Explicit actions (entering a sketch, picking, opening a file) still rebuild right away.
function rebuild(now = false) {
  clearTimeout(rebuildTimer);
  if (!now && !app.live) { app.stale = true; showPaused(); return; }
  rebuildTimer = setTimeout(() => {
    if (!engineReady) return;
    app.stale = false; showPaused();
    const doc = JSON.parse(JSON.stringify(app.doc));
    if (app.mode === 'sketch') doc.rollback = doc.features.findIndex((f) => f.id === editor.feature.id) + 1;
    if (app.pick?.fid) doc.rollback = doc.features.findIndex((f) => f.id === app.pick.fid);
    clearTimeout(busyTimer); busyTimer = setTimeout(() => { $('#busy').hidden = false; }, 150);
    worker.postMessage({ type: 'build', id: ++buildId, doc });
  }, now ? 0 : 180);
}
function applyBuild(m) {
  if (m.id === buildId) { clearTimeout(busyTimer); $('#busy').hidden = true; }
  const prev = app.results; const firstBuild = !app.builtOnce; app.builtOnce = true;
  app.results = Object.fromEntries(m.results.map((r) => [r.id, r]));
  // tell the student when a change breaks a step, instead of the step silently dropping out of the model
  if (!firstBuild && !m.results.some((r) => r.state === 'rolled')) {
    const broke = app.doc.features.find((f) => app.results[f.id]?.state === 'error' && prev[f.id] && prev[f.id].state !== 'error' && prev[f.id].state !== 'rolled');
    if (broke) toast(`“${broke.name}” stopped working: ${app.results[broke.id].error}`, 'warn');
  }
  app.meshes = m.meshes; app.buildMs = m.ms;
  const hidden = new Set(app.doc.hiddenBodies || []); m.meshes.forEach((x) => { x.hidden = hidden.has(x.name); });
  app.meshes = m.meshes; showGhosts();
  if (!app.fitted && m.meshes.length) { app.fitted = true; viewer.view('iso'); }
  syncRefs(m.results); assignOwners();
  if (app.newPartPending) { const made = partIds().find((id) => app.doc.features.find((f) => f.id === id)?.sketchId && app.doc.features.find((f) => f.id === id).sketchId === app.newPartSketchDone); if (made) { app.activePart = made; app.newPartPending = false; store.set('plato.active', made); } }
  m.meshes.forEach((x) => { app.knownBodies.set(x.name, { label: x.label, bounds: x.bounds }); });
  if (app.pick?.kind === 'edge') viewer.setPicked(currentPicks());
  if (app.enterAfterBuild) { const id = app.enterAfterBuild; app.enterAfterBuild = null; if (app.results[id]?.state === 'ok') enterSketch(id); }
  if (app.mode === 'sketch' && editor.feature) { editor.outline = app.results[editor.feature.id]?.outline || null; editor.camera(); editor.render(); }
  renderHistory(); renderProps(); renderBodies(); statusBar(); checkLesson(); showSelectedSketch();
  if (app.section && app.mode === '3d') applySection();
}
const NAMED = { XY: { o: [0, 0, 0], x: [1, 0, 0], y: [0, 1, 0], n: [0, 0, 1] }, XZ: { o: [0, 0, 0], x: [1, 0, 0], y: [0, 0, 1], n: [0, -1, 0] }, YZ: { o: [0, 0, 0], x: [0, 1, 0], y: [0, 0, 1], n: [1, 0, 0] } };
function frameFor(f) {
  const r = app.results[f.id]; if (r?.frame) return r.frame;
  let base = f.plane === 'face' ? f.face?.frame : NAMED[f.plane || 'XY']; base = base || NAMED.XY;
  let off = 0; try { off = evaluate(f.offset || 0, app.scope); } catch { /* */ }
  let sx = 0, sy = 0; try { sx = evaluate(f.shiftX || 0, app.scope); sy = evaluate(f.shiftY || 0, app.scope); } catch { /* */ }
  return { ...base, o: base.o.map((v, k) => v + base.n[k] * off + base.x[k] * sx + base.y[k] * sy) };
}
// face reference points come back from the kernel; store them so the sketch can use them
function syncRefs(results) {
  for (const r of results) {
    // picked faces and edges follow the part: store where they are now
    const ff = app.doc.features.find((x) => x.id === r.id);
    if (ff && r.faceRef && ff.plane === 'face' && JSON.stringify(ff.face) !== JSON.stringify(r.faceRef)) { ff.face = r.faceRef; store.set('plato.doc', app.doc); }
    if (ff && r.picks && JSON.stringify(ff.picks) !== JSON.stringify(r.picks)) { ff.picks = r.picks; store.set('plato.doc', app.doc); }
    if (!r.refPts) continue; const f = app.doc.features.find((x) => x.id === r.id); if (!f) continue;
    const cur = f.sketch.points.filter((p) => p.ref);
    const same = cur.length === r.refPts.length && r.refPts.every((q) => cur.some((p) => p.id === q.id && Math.abs(p.x - q.x) < 1e-7 && Math.abs(p.y - q.y) < 1e-7));
    if (same) continue;
    if (app.mode === 'sketch' && editor.feature?.id === f.id) {
      // update in place so the editor keeps its object
      f.sketch.points = [...f.sketch.points.filter((p) => !p.ref), ...r.refPts.map((q) => ({ ...q }))]; editor.solve(); editor.render();
    } else f.sketch.points = [...f.sketch.points.filter((p) => !p.ref), ...r.refPts.map((q) => ({ ...q }))];
    store.set('plato.doc', app.doc);
  }
}
// ---------------------------------------------------------------- picking edges / faces in 3D
function bodyMesh(f) { const name = !f.body || f.body === 'last' ? app.meshes[app.meshes.length - 1]?.name : f.body; return app.meshes.find((m) => m.name === name); }
function currentPicks() {
  const f = app.doc.features.find((x) => x.id === app.pick?.fid); if (!f) return [];
  const m = bodyMesh(f); if (!m) return [];
  return matchEdges(f.picks || [], m.edgeInfo, m.bounds).filter((i) => i >= 0).map((index) => ({ kind: 'edge', body: m.name, index }));
}
function startPick(kind, fid) {
  if (app.mode === 'sketch') exitSketch();
  app.pick = { kind, fid }; app.selectedId = fid; viewer.setPickMode(kind); viewer.setPicked([]);
  document.body.classList.add('picking');
  $('#pick-txt').innerHTML = kind === 'edge' ? '<b>Click edges</b> to pick them. Click again to un-pick. Spin the view with drag.' : '<b>Click a flat face</b> of your part to sketch on it.';
  $('#pick-done').textContent = kind === 'edge' ? 'Done' : 'Cancel';
  rebuild(true); renderProps(); renderHistory();
}
function stopPick() {
  if (!app.pick) return; app.pick = null; viewer.setPickMode(null); viewer.setPicked([]); document.body.classList.remove('picking'); rebuild(true); renderProps(); renderHistory();
}
// Export → Face as SVG: pick a flat face, get its outline 1:1 in millimetres (for laser cutting, plotting, drawings)
function startSvgPick() {
  closeMenus();
  if (!engineReady || !app.meshes.length) { toast('Make a part first.', 'info'); return; }
  if (app.mode === 'sketch') exitSketch();
  app.pick = { kind: 'face', svg: true }; viewer.setPickMode('face'); viewer.setPicked([]); document.body.classList.add('picking');
  $('#pick-txt').innerHTML = '<b>Click a flat face</b> to export its outline as an SVG, 1:1 in millimetres.'; $('#pick-done').textContent = 'Cancel';
}
let svgSeq = 0;
async function exportFaceSVG(h) {
  const id = 3e6 + ++svgSeq;
  try {
    const loops = await new Promise((resolve, reject) => { pending.set(id, { resolve, reject }); worker.postMessage({ type: 'faceOutline', id, body: h.body, face: h.index }); });
    if (!loops.length) throw new Error('That face has no outline.');
    const xs = loops.flat().map((p) => p[0]), ys = loops.flat().map((p) => -p[1]);
    const x0 = Math.min(...xs), y0 = Math.min(...ys), w = Math.max(...xs) - x0, hgt = Math.max(...ys) - y0;
    const r = (v) => Math.round(v * 1000) / 1000;
    const d = loops.map((L) => 'M' + L.map((p) => `${r(p[0] - x0)} ${r(-p[1] - y0)}`).join(' L') + ' Z').join(' ');
    const m = app.meshes.find((x) => x.name === h.body);
    const svg = `<?xml version="1.0" encoding="UTF-8"?>\n<svg xmlns="http://www.w3.org/2000/svg" width="${r(w)}mm" height="${r(hgt)}mm" viewBox="0 0 ${r(w)} ${r(hgt)}">\n  <title>${esc(app.doc.name || 'part')}: face of ${esc(m?.label || h.body)} (${r(w)} × ${r(hgt)} mm)</title>\n  <path d="${d}" fill="none" stroke="#000" stroke-width="0.1" fill-rule="evenodd"/>\n</svg>\n`;
    await saveFile(`${safeName()}-face.svg`, new Blob([svg], { type: 'image/svg+xml' }));
  } catch (e) { toast('Couldn’t export that face: ' + e.message, 'warn'); }
}
function onPick(h) {
  if (app.pick?.svg) { stopPick(); exportFaceSVG(h); return; }
  if (!app.pick) return; const f = app.doc.features.find((x) => x.id === app.pick.fid); if (!f) return stopPick();
  const m = app.meshes.find((x) => x.name === h.body); if (!m) return;
  if (app.pick.kind === 'edge') {
    const info = m.edgeInfo[h.index]; if (!info) return;
    mutate(() => {
      if (bodyMesh(f)?.name !== m.name) { f.body = m.name; f.picks = []; }
      f.picks = f.picks || [];
      const idx = matchEdges(f.picks, m.edgeInfo, m.bounds); const at = idx.indexOf(h.index);
      if (at >= 0) f.picks.splice(at, 1); else f.picks.push(makeEdgeRef(info, m.bounds));
    });
    viewer.setPicked(currentPicks()); renderProps();
  } else sketchOnFace(f, h);
}
function detachRefs(sk) { // turn face reference points into normal points (used when the sketch moves to another plane)
  sk.points.forEach((p) => { if (p.ref) { delete p.ref; p.wasRef = true; } });
  sk.constraints = sk.constraints.filter((c) => !c.refs.some((r) => sk.points.find((p) => p.id === r)?.wasRef));
  sk.points = sk.points.filter((p) => !p.wasRef || sk.lines.some((l) => l.p1 === p.id || l.p2 === p.id) || sk.circles.some((c) => c.c === p.id));
  sk.points.forEach((p) => delete p.wasRef);
}
function sketchOnFace(f, h) {
  const m = app.meshes.find((x) => x.name === h.body); const info = m?.faceInfo[h.index]; if (!info?.normal) return;
  if (!f) { // double-clicked a face: new sketch at the end
    app.selectedId = app.doc.features[app.doc.features.length - 1]?.id || null;
    const nf = { id: newFid(), type: 'sketch', name: nextName('sketch'), ...DEFAULTS.sketch() };
    mutate(() => { app.doc.features.push(nf); app.selectedId = nf.id; }); f = nf;
  }
  mutate(() => { f.plane = 'face'; f.offset = '0'; f.face = { body: m.name, ...makeFaceRef(info, m.bounds), frame: frameFromFace(info.center, info.normal) }; detachRefs(f.sketch); });
  app.enterAfterBuild = f.id; stopPick(); toast('Sketching on the face. Its corners show as small squares you can snap and dimension to.', 'info');
}
$('#pick-done').onclick = () => stopPick();

// ---------------------------------------------------------------- state changes
function pushUndo(json) { app.undo.push(json); if (app.undo.length > 80) app.undo.shift(); app.redo = []; }
function mutate(fn) { pushUndo(JSON.stringify(app.doc)); fn(); changed(); }
let saveTimer = 0;
function changed({ rebuildNow = false } = {}) {
  const { scope, errors } = evalParams(app.doc.params); app.scope = scope; app.paramErrors = errors;
  clearTimeout(saveTimer); saveTimer = setTimeout(() => store.set('plato.doc', app.doc), 300);
  rebuild(rebuildNow); renderHistory(); renderParams(); checkLesson(); renderQuality();
  if (app.mode === 'sketch') updateSketchToolbar();
}
function restore(json) {
  app.doc = migrateBodies(JSON.parse(json));
  if (app.mode === 'sketch') { const f = app.doc.features.find((x) => x.id === editor.feature.id); if (f) { editor.feature = f; editor.sel.clear(); editor.focus = null; editor.solve(); editor.render(); renderConsList(); } else exitSketch(); }
  changed(); renderProps();
}
function doUndo() { if (!app.undo.length) return false; app.redo.push(JSON.stringify(app.doc)); restore(app.undo.pop()); return true; }
function touchUndo() { toast(doUndo() ? 'Undone' : 'Nothing to undo', 'info'); }
function doRedo() { if (!app.redo.length) return; app.undo.push(JSON.stringify(app.doc)); restore(app.redo.pop()); }

const newFid = () => 'f' + Math.random().toString(36).slice(2, 8);
function addFeature(type) {
  if (app.mode === 'sketch') exitSketch();
  const f = { id: newFid(), type, name: nextName(type), ...DEFAULTS[type]() };
  const act = activePart(); const A = app.doc.features; const sel = A.find((x) => x.id === app.selectedId);
  const lastOfPart = act ? [...A].reverse().find((x) => partOfStep(x) === act) : null;
  const idx = sel && (!act || inActive(sel, act)) ? A.indexOf(sel) + 1 : lastOfPart ? A.indexOf(lastOfPart) + 1 : A.length;
  if (act) { f.part = act; if (['extrude', 'revolve', 'box', 'cylinder', 'shell', 'fillet', 'chamfer'].includes(type)) f.body = act; }
  if (type === 'extrude' || type === 'revolve') { const sk = app.doc.features.slice(0, idx).filter((x) => x.type === 'sketch').pop(); f.sketchId = sk?.id || ''; if (!app.doc.features.some((x) => x.type === 'extrude' || x.type === 'box' || x.type === 'cylinder')) f.mode = 'add'; if (f.sketchId && f.sketchId === app.newPartSketch) { f.mode = 'new'; delete f.body; delete f.part; app.newPartSketchDone = f.sketchId; app.newPartSketch = null; } }
  mutate(() => { app.doc.features.splice(idx, 0, f); app.selectedId = f.id; });
  renderProps();
  if (type === 'sketch') enterSketch(f.id);
}
// Copy a sketch right after the original and place it beside it (moved along the sketch's own X)
function duplicateSketch(f) {
  if (app.mode === 'sketch') exitSketch();
  const pts = f.sketch.points.filter((p) => !p.ref); const rs = f.sketch.circles.map((c) => { const p = f.sketch.points.find((q) => q.id === c.c); return [p.x - c.r, p.x + c.r]; });
  const xs = [...pts.map((p) => p.x), ...rs.flat()]; const width = xs.length ? Math.max(...xs) - Math.min(...xs) : 20;
  let cur = 0; try { cur = evaluate(f.shiftX || 0, app.scope); } catch { /* */ }
  const copy = JSON.parse(JSON.stringify(f)); copy.id = newFid();
  let n = 2; while (app.doc.features.some((x) => x.name === `${f.name} (${n})`)) n++; copy.name = `${f.name} (${n})`;
  copy.shiftX = fmt(cur + Math.max(5, width) + 10); copy.shiftY = f.shiftY || '0';
  mutate(() => { app.doc.features.splice(app.doc.features.indexOf(f) + 1, 0, copy); app.selectedId = copy.id; });
  renderProps(); showSelectedSketch();
  toast(`Copied and moved ${copy.shiftX} mm to the side. Change “Move sideways” to place it; Extrude it to make it solid.`, 'info');
}
function nextName(type) { let n = 1; while (app.doc.features.some((f) => f.name === `${TYPES[type].label} ${n}`)) n++; return `${TYPES[type].label} ${n}`; }

// ---------------------------------------------------------------- sketch mode
function enterSketch(id) {
  const f = app.doc.features.find((x) => x.id === id); if (!f) return;
  if (app.pick) { app.pick = null; viewer.setPickMode(null); viewer.setPicked([]); document.body.classList.remove('picking'); }
  app.mode = 'sketch'; app.selectedId = id; document.body.classList.add('sketching'); viewer.setSection(null); viewer.setCaps([]);
  $('#sk-name').textContent = sketchTitle(f); editor.outline = app.results[f.id]?.outline || null;
  editor.open(f); renderConsList(); viewer.setOverlayLines([]); rebuild(true); updateSketchToolbar(); renderHistory(); renderProps(); checkLesson();
}
function sketchTitle(f) { return f.name + ' · ' + (f.plane === 'face' ? 'on a face' : PLANE_BASIS[f.plane || 'XY'].label + ' plane'); }
function exitSketch() {
  if (app.mode !== 'sketch') return;
  app.mode = '3d'; document.body.classList.remove('sketching'); editor.close(); viewer.exitSketchCamera(); if (app.section) applySection();
  rebuild(true); renderHistory(); renderProps(); statusBar(); checkLesson();
}
function sketchStatus(st) {
  const el = $('#status-main');
  if (!st) return;
  if (!st.ok) { el.innerHTML = '<span class="dot err"></span> The constraints disagree with each other. Undo the last change or delete a constraint.'; return; }
  if (editor.feature && !editor.feature.sketch.lines.length && !editor.feature.sketch.circles.length) { el.innerHTML = '<span class="dot free"></span> Empty sketch. Pick a drawing tool in the toolbar above.'; app.sketchState = st; return; }
  const errs = Object.values(st.dimErrors); if (errs.length) { el.innerHTML = `<span class="dot err"></span> A dimension has a problem: ${esc(errs[0])}`; return; }
  el.innerHTML = st.dof === 0
    ? '<span class="dot ok"></span> <b>Fully defined.</b> Every size and position is decided.'
    : `<span class="dot free"></span> <b>Not fully defined:</b> ${st.dof} ${st.dof === 1 ? 'way' : 'ways'} the <span class="unsure">dotted</span> lines can still move. Add dimensions or constraints until they’re solid.`;
  app.sketchState = st;
}
// ---------------------------------------------------------------- constraint list (sketch mode)
function renderConsList() {
  const box = $('#cons-list'); if (!box) return;
  if (app.mode !== 'sketch' || !editor.feature) { box.innerHTML = ''; return; }
  const sk = editor.feature.sketch; const st = editor.status;
  const lineNo = new Map(sk.lines.map((l, i) => [l.id, i + 1])), circNo = new Map(sk.circles.map((c, i) => [c.id, i + 1]));
  const free = sk.points.filter((p) => !p.origin && !p.ref); const letter = new Map(free.map((p, i) => [p.id, i < 26 ? String.fromCharCode(65 + i) : 'P' + (i + 1)]));
  const name = (id) => { if (id === 'O') return 'origin'; if (lineNo.has(id)) return 'line ' + lineNo.get(id); if (circNo.has(id)) return 'circle ' + circNo.get(id); const p = sk.points.find((x) => x.id === id); if (p?.ref) return 'face corner'; return 'point ' + (letter.get(id) || '?'); };
  const selK = new Set([...editor.sel].filter((k) => k.startsWith('k:')).map((k) => k.slice(2)));
  const rows = []; const seenGrp = new Set();
  const onOrigin = sk.lines.filter((l) => l.p1 === 'O' || l.p2 === 'O').length + sk.circles.filter((c) => c.c === 'O').length;
  if (onOrigin) rows.push(`<li data-origin="1"><span class="cn"><b>Starts on the origin</b><small>The corner or center <i>is</i> the origin point, so it can’t move.</small></span><button class="ib" data-detach title="Free it from the origin">✕</button></li>`);
  for (const c of sk.constraints) {
    if (c.grp) { if (seenGrp.has(c.grp)) continue; seenGrp.add(c.grp); const n = sk.constraints.filter((x) => x.grp === c.grp && x.type === 'onCircle').length; rows.push(`<li data-k="${c.id}" class="${selK.has(c.id) ? 'on' : ''}"><span class="cn"><b>Regular polygon</b><small>${n} equal sides on the dashed circle</small></span><button class="ib" data-del="${c.id}" title="Remove">✕</button></li>`); continue; }
    const info = CONSTRAINT_INFO[c.type]; let title = info.label, val = '';
    if (info.dim) { let n = NaN; try { n = evaluate(c.value, app.scope); } catch { /* */ } val = (c.type === 'diameter' ? '⌀ ' : '') + (/^\s*-?\d+(\.\d+)?\s*$/.test(String(c.value)) ? fmt(n) : `${c.value} = ${isFinite(n) ? fmt(n) : '?'}`) + ' mm'; }
    const err = st?.dimErrors?.[c.id];
    rows.push(`<li data-k="${c.id}" class="${selK.has(c.id) ? 'on' : ''}"><span class="cn"><b>${esc(title)}${val ? ` <span class="val">${esc(val)}</span>` : ''}</b><small>${esc(c.refs.map(name).join(' + '))}${err ? ' · ⚠ ' + esc(err) : ''}</small></span>${info.dim ? `<button class="ib" data-edit="${c.id}" title="Change value">✎</button>` : ''}<button class="ib" data-del="${c.id}" title="Remove">✕</button></li>`);
  }
  $('#cons-count').textContent = rows.length ? `${rows.length}` : '';
  box.innerHTML = rows.join('') || '<li class="empty">No constraints yet. Select geometry and pick a constraint or Dimension.</li>';
}
$('#cons-list').addEventListener('click', (e) => {
  if (app.mode !== 'sketch') return;
  if (e.target.closest('[data-detach]')) { editor.detachOrigin(); return; }
  const del = e.target.closest('[data-del]'); if (del) { editor.deleteConstraint(del.dataset.del); updateSketchToolbar(); return; }
  const ed = e.target.closest('[data-edit]'); if (ed) { editor.showConstraint(ed.dataset.edit); editor.dimension(ed.dataset.edit); return; }
  const li = e.target.closest('li[data-k]'); if (li) { editor.showConstraint(li.dataset.k); return; }
  if (e.target.closest('li[data-origin]')) { editor.focus = new Set(['O', ...editor.feature.sketch.lines.filter((l) => l.p1 === 'O' || l.p2 === 'O').map((l) => l.id), ...editor.feature.sketch.circles.filter((c) => c.c === 'O').map((c) => c.id)]); editor.render(); }
});
function updateSketchToolbar() {
  if (app.mode !== 'sketch') return;
  document.querySelectorAll('[data-tool]').forEach((b) => b.classList.toggle('on', b.dataset.tool === editor.tool));
  const sw = $('#sk-sides-wrap'); if (sw) sw.hidden = editor.tool !== 'polygon';
  document.querySelectorAll('[data-cons]').forEach((b) => { b.disabled = !editor.plan(b.dataset.cons); });
  $('#sk-dim').disabled = !editor.dimPlan() && !(editor.selection().constraints.length === 1);
  $('#sk-del').disabled = editor.sel.size === 0;
  const s = editor.selection(); const parts = [];
  if (s.points.length) parts.push(`${s.points.length} point${s.points.length > 1 ? 's' : ''}`);
  if (s.lines.length) parts.push(`${s.lines.length} line${s.lines.length > 1 ? 's' : ''}`);
  if (s.circles.length) parts.push(`${s.circles.length} circle${s.circles.length > 1 ? 's' : ''}`);
  if (s.constraints.length) parts.push(`${s.constraints.length} constraint${s.constraints.length > 1 ? 's' : ''}`);
  const tool = SK_TOOLS.find((t) => t.id === editor.tool);
  let hint = (app.touch && tool.touch) || tool.tip;
  if (editor.tool === 'select' && parts.length) {
    const can = [...(editor.dimPlan() ? ['Dimension'] : []), ...SK_CONS.filter((c) => c.min <= app.level && editor.plan(c.id)).map((c) => c.label)];
    hint = `Selected ${parts.join(', ')}. ` + (can.length ? `You can use: ${can.join(', ')}.` : 'Nothing fits this selection; click again to deselect.') + ' ' + (app.touch ? 'Tap Delete to remove.' : 'Press Delete to remove.');
  }
  $('#sk-hint').textContent = hint;
}

// ---------------------------------------------------------------- rendering: history, params, props
// Which part does each step belong to? A step that changes exactly one part belongs to it; a sketch belongs
// to the part its extrude or revolve made. Stored on the step (f.owner), so a turned-off part's steps stay grouped
// and the engine can skip them.
app.knownBodies = new Map();
app.collapsed = new Set(store.get('plato.collapsed') || []);
function assignOwners() {
  const parts = new Map();
  for (const f of app.doc.features) { const r = app.results[f.id]; if (r && (r.state === 'ok' || r.state === 'hidden') && f.type !== 'sketch') parts.set(f.id, new Set(r.bodies || [])); }
  for (const f of app.doc.features) {
    if (f.type !== 'sketch') continue; const r = app.results[f.id]; if (!r || (r.state !== 'ok' && r.state !== 'hidden')) continue;
    const users = app.doc.features.filter((x) => (x.type === 'extrude' || x.type === 'revolve') && x.sketchId === f.id && parts.has(x.id));
    const p = new Set(); users.forEach((u) => parts.get(u.id).forEach((b) => p.add(b)));
    if (!users.length) { if (f.part && partIds().includes(f.part)) p.add(f.part); else (r.bodies || []).forEach((b) => p.add(b)); }
    parts.set(f.id, p);
  }
  let changed = false; const someOff = (app.doc.hiddenBodies || []).length > 0;
  for (const f of app.doc.features) {
    if (!parts.has(f.id)) continue; const p = parts.get(f.id); const own = p.size === 1 ? [...p][0] : undefined;
    if (someOff && 'owner' in f && f.mode === 'cut' && (!f.body || f.body === 'last')) continue; // a cut only sees the parts that are on: keep its grouping
    const want = own ?? null; // null = shared by several parts (or none): stays in its own place
    if (f.owner !== want) { f.owner = want; changed = true; }
  }
  if (changed) store.set('plato.doc', app.doc);
}
function partNumber(name) {
  const made = []; for (const f of app.doc.features) if (!f.suppressed && SOLID_TYPES.includes(f.type) && ((f.mode || 'add') === 'new' || ((f.mode || 'add') === 'add' && !made.length))) made.push(f.id);
  const k = made.indexOf(name); return k >= 0 ? `Part ${k + 1}` : 'Part';
}
const SOLID_TYPES = ['extrude', 'revolve', 'box', 'cylinder'];
const bodyLabel = (name) => app.doc.bodyLabels?.[name] || app.knownBodies.get(name)?.label || partNumber(name);
// ---------------------------------------------------------------- parts: you always work in one part (the active part)
// The History shows the active part's steps; every other part is one ghost line. Click a ghost line to work on that part.
function partIds() { // in the order they are made
  const made = []; for (const f of app.doc.features) if (SOLID_TYPES.includes(f.type) && ((f.mode || 'add') === 'new' || ((f.mode || 'add') === 'add' && !made.length))) made.push(f.id);
  return made;
}
app.activePart = store.get('plato.active', null);
function activePart() { const ids = partIds(); if (app.activePart === null && app.newPartPending) return null; return ids.includes(app.activePart) ? app.activePart : ids.at(-1) ?? null; }
const partOfStep = (f) => f.owner || f.part || (f.type !== 'sketch' && f.body && f.body !== 'last' ? f.body : null);
function inActive(f, act) {
  const p = partOfStep(f); if (p) return p === act;
  const r = app.results[f.id]; if (r?.bodies?.includes(act)) return true; // a shared cut that touches this part
  return act === null || !(r?.bodies?.length); // loose steps (an unused sketch, …) show in the part you're working on
}
function activatePart(id) {
  if (app.mode === 'sketch') exitSketch();
  app.activePart = id; app.newPartPending = false; store.set('plato.active', id);
  const sel = app.doc.features.find((f) => f.id === app.selectedId); if (sel && !inActive(sel, id)) { app.selectedId = null; renderProps(); }
  showGhosts(); renderHistory(); showSelectedSketch();
}
function showGhosts() { if (!app.meshes) return; const act = activePart(); viewer.setMeshes(app.meshes.map((m) => ({ ...m, ghost: app.meshes.length > 1 && act && m.name !== act })), { ghost: app.mode === 'sketch' }); }
function renderHistory() {
  const list = $('#history');
  if (!app.doc.features.length) { list.innerHTML = '<li class="empty">Nothing yet. Start with <b>＋ Sketch</b>.</li>'; return; }
  { const sel = app.doc.features.find((f) => f.id === app.selectedId); const p = sel && partOfStep(sel); // selecting a step elsewhere opens its part
    if (p && p !== activePart() && partIds().includes(p) && !app.newPartPending) { app.activePart = p; store.set('plato.active', p); showGhosts(); } }
  const hidden = new Set(app.doc.hiddenBodies || []); const feats = app.doc.features; const act = activePart(); const ids = partIds();
  const stepLi = (f) => {
    const r = app.results[f.id]; const t = TYPES[f.type]; const off = partOfStep(f) && hidden.has(partOfStep(f));
    let note = '';
    if (r?.state === 'error') note = `<div class="note err">${esc(r.error)}</div>`;
    else if (f.type === 'sketch' && !off) { const st = solveSketch(JSON.parse(JSON.stringify(f.sketch)), app.scope); if (st.dof > 0) note = `<div class="note free" title="Not fully defined: it can still change by accident">${st.dof} free · not fully defined</div>`; }
    if (!note && act && r?.bodies?.length > 1) note = `<div class="note">also changes ${r.bodies.filter((b) => b !== act).map((b) => esc(bodyLabel(b))).join(', ')}</div>`;
    const cls = [f.id === app.selectedId ? 'sel' : '', f.suppressed ? 'off' : '', off ? 'hid' : '', r?.state === 'error' ? 'bad' : '', app.mode === 'sketch' && editor.feature?.id === f.id ? 'editing' : ''].join(' ');
    return `<li class="${cls}" data-id="${f.id}" tabindex="0"><span class="grip" data-min="2" title="Drag to move (or Alt + ↑/↓)" aria-hidden="true">⠿</span><span class="ico">${t.icon}</span><span class="nm">${esc(f.name)}${note}</span>
      <span class="acts"><button class="ib" data-act="copy" data-min="2" title="Copy (Ctrl+C), then paste in any part">⧉</button><button class="ib" data-act="sup" data-min="3" title="${f.suppressed ? 'Turn back on' : 'Turn off (suppress)'}">${f.suppressed ? '◌' : '●'}</button><button class="ib" data-act="del" title="Delete step">✕</button></span></li>`;
  };
  const sizeOf = (name) => { const b = app.knownBodies.get(name)?.bounds; return b && !hidden.has(name) ? `${fmt(b[1][0] - b[0][0])} × ${fmt(b[1][1] - b[0][1])} × ${fmt(b[1][2] - b[0][2])}` : hidden.has(name) ? 'off · not calculated' : ''; };
  const eye = (name) => { const off = hidden.has(name); return `<button class="ib geye" data-gact="eye" title="${off ? 'Turn this part on' : 'Turn this part off (hidden and not calculated)'}" aria-pressed="${!off}">${off ? '◌' : '◉'}</button>`; };
  const tail = () => {
    const clip = store.get('plato.clip', null);
    return `<li class="newpart" data-min="2">${clip?.features?.length ? `<button class="np paste" type="button" data-paste title="Paste into ${act ? esc(bodyLabel(act)) : 'this part'} (Ctrl+V)">⎘ Paste ${esc(clip.features.at(-1).name)}${clip.features.length > 1 ? ' + sketch' : ''}</button>` : ''}<button class="np" type="button" title="Start a new, separate part">＋ New part</button></li>`;
  };
  if (!ids.length) { list.innerHTML = feats.map(stepLi).join('') + tail(); return; }
  let html = '';
  const activeBlock = (name) => {
    const steps = feats.filter((f) => inActive(f, name)); const bad = steps.some((f) => app.results[f.id]?.state === 'error');
    const head = name ? `<div class="gh"><span class="gcar" aria-hidden="true">▾</span><span class="gn" title="Double-click to rename">${esc(bodyLabel(name))}${bad ? ' <span class="gbad" title="A step in this part has a problem">⚠</span>' : ''}<small>working on this part${sizeOf(name) ? ' · ' + sizeOf(name) : ''}</small></span><span class="gacts"><button class="ib" data-gact="ren" title="Rename part">✎</button>${eye(name)}</span></div>`
      : `<div class="gh"><span class="gcar" aria-hidden="true">▾</span><span class="gn">New part<small>sketch, then Extrude or Revolve</small></span></div>`;
    return `<li class="grp open active ${name && hidden.has(name) ? 'goff' : ''}" data-body="${esc(name || '')}">${head}<ol class="gl">${steps.map(stepLi).join('')}${tail()}</ol></li>`;
  };
  for (const name of ids) {
    if (name === act) { html += activeBlock(name); continue; }
    const n = feats.filter((f) => partOfStep(f) === name).length;
    html += `<li class="grp ghost ${hidden.has(name) ? 'goff' : ''}" data-body="${esc(name)}" title="Click to work on this part"><div class="gh"><span class="gcar" aria-hidden="true">▸</span><span class="gn">${esc(bodyLabel(name))}<small>${n} step${n === 1 ? '' : 's'}${sizeOf(name) ? ' · ' + sizeOf(name) : ''}</small></span><span class="gacts">${eye(name)}</span></div></li>`;
  }
  if (act === null) html += activeBlock(null);
  list.innerHTML = html;
}
function renameBody(name) {
  const gn = document.querySelector(`#history li.grp[data-body="${CSS.escape(name)}"] .gn`); if (!gn) return;
  gn.innerHTML = `<input class="gin" value="${esc(bodyLabel(name))}" aria-label="Part name" spellcheck="false">`;
  const inp = gn.querySelector('input'); inp.focus(); inp.select(); let done = false;
  const commit = (ok) => {
    if (done) return; done = true; const v = inp.value.trim();
    if (ok && v && v !== bodyLabel(name)) mutate(() => { app.doc.bodyLabels = { ...(app.doc.bodyLabels || {}), [name]: v }; });
    else renderHistory();
  };
  inp.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter') commit(true); if (e.key === 'Escape') commit(false); });
  inp.addEventListener('blur', () => commit(true)); inp.addEventListener('click', (e) => e.stopPropagation());
}
function toggleBody(name) {
  const h = new Set(app.doc.hiddenBodies || []); h.has(name) ? h.delete(name) : h.add(name);
  mutate(() => { app.doc.hiddenBodies = [...h]; });
}
$('#history').addEventListener('click', (e) => {
  const grp = e.target.closest('li.grp'); if (!grp || e.target.closest('li[data-id], li.newpart, input')) return;
  const name = grp.dataset.body; const act = e.target.closest('[data-gact]')?.dataset.gact;
  if (act === 'eye') { toggleBody(name); return; }
  if (grp.classList.contains('ghost')) { activatePart(name); return; }
  if (act === 'ren' || (e.detail >= 2 && e.target.closest('.gn') && name)) renameBody(name);
});

// ---------------------------------------------------------------- copy & paste steps (also into another part or project)
function copyStep(f) {
  const A = app.doc.features; const sk = (f.type === 'extrude' || f.type === 'revolve') && f.sketchId ? A.find((x) => x.id === f.sketchId) : null;
  const features = JSON.parse(JSON.stringify(sk ? [sk, f] : [f])).map((x) => { delete x.owner; delete x.part; return x; });
  store.set('plato.clip', { features }); renderHistory();
  toast(`Copied “${f.name}”${sk ? ' with its sketch' : ''}. Open any part and paste (Ctrl+V).`, 'ok');
}
function pasteSteps() {
  const clip = store.get('plato.clip', null); if (!clip?.features?.length) { toast('Nothing copied yet: use ⧉ on a step, or Ctrl+C.', 'info'); return; }
  if (app.mode === 'sketch') exitSketch();
  const act = activePart(); const A = app.doc.features; const idMap = {};
  const copies = JSON.parse(JSON.stringify(clip.features)).map((x) => { idMap[x.id] = newFid(); return x; }).map((x) => {
    x.id = idMap[x.id]; if (x.sketchId && idMap[x.sketchId]) x.sketchId = idMap[x.sketchId];
    let n = 2; const base = x.name.replace(/ \(copy( \d+)?\)$/, ''); x.name = `${base} (copy)`; while (A.some((y) => y.name === x.name)) x.name = `${base} (copy ${n++})`;
    if (act) { x.part = act; if (x.type !== 'sketch') { if ((x.mode || 'add') === 'new') x.mode = 'add'; x.body = act; } }
    return x;
  });
  const sel = A.find((x) => x.id === app.selectedId); const lastOfPart = [...A].reverse().find((x) => act && partOfStep(x) === act);
  const at = sel && inActive(sel, act) ? A.indexOf(sel) + 1 : lastOfPart ? A.indexOf(lastOfPart) + 1 : A.length;
  mutate(() => { app.doc.features.splice(at, 0, ...copies); app.selectedId = copies.at(-1).id; });
  renderProps(); showSelectedSketch();
  toast(`Pasted into ${act ? bodyLabel(act) : 'the new part'}.`, 'ok');
}
window.addEventListener('keydown', (e) => {
  if (!(e.ctrlKey || e.metaKey) || e.altKey || app.mode === 'sketch' || e.target.closest?.('input, textarea, select, [contenteditable]')) return;
  const k = e.key.toLowerCase();
  if (k === 'c' && app.selectedId && !getSelection()?.toString()) { const f = app.doc.features.find((x) => x.id === app.selectedId); if (f) { e.preventDefault(); copyStep(f); } }
  if (k === 'v' && store.get('plato.clip', null)) { e.preventDefault(); pasteSteps(); }
});

// ---------------------------------------------------------------- reordering steps inside the part (drag & drop, Alt+↑/↓) and new parts
const SOLID = new Set(['extrude', 'revolve', 'box', 'cylinder']);
// which part does a step change? "latest part" depends on the order, so pin it before moving
function pinBody(f) { if (f.type !== 'sketch' && (f.mode || 'add') !== 'new' && (!f.body || f.body === 'last') && f.owner) f.body = f.owner; }
// move a step (plus a sketch only it uses) to a new place; target = { before | after: id }
function moveStep(id, target) {
  const A = app.doc.features; const f = A.find((x) => x.id === id); if (!f) return;
  const sk = (f.type === 'extrude' || f.type === 'revolve') && f.sketchId ? A.find((x) => x.id === f.sketchId) : null;
  const carry = sk && !A.some((x) => x !== f && x.sketchId === sk.id) && A.indexOf(sk) < A.indexOf(f) ? [sk, f] : [f];
  if (target.before === id || target.after === id) return;
  const snap = JSON.stringify(app.doc);
  const next = A.filter((x) => !carry.includes(x)); const ref = target.before || target.after; const k = next.findIndex((x) => x.id === ref); if (k < 0) return;
  next.splice(target.before ? k : k + 1, 0, ...carry);
  const bad = next.find((x, j) => (x.type === 'extrude' || x.type === 'revolve') && x.sketchId && next.findIndex((y) => y.id === x.sketchId) > j);
  if (bad) { toast(`“${bad.name}” uses ${next.find((y) => y.id === bad.sketchId)?.name}, so that sketch must stay above it.`, 'warn'); return; }
  pinBody(f);
  const P = f.body && f.body !== 'last' ? f.body : f.owner; const makes = SOLID.has(f.type) && partIds().includes(f.id);
  if (P && !makes && f.type !== 'sketch') {
    const ci = next.findIndex((x) => x.id === P);
    if (ci < 0 || ci > next.indexOf(f)) { toast(`“${f.name}” works on ${bodyLabel(P)}, so it has to stay below the step that makes ${bodyLabel(P)}.`, 'warn'); app.doc = JSON.parse(snap); return; }
  }
  if (makes && next.some((x, j) => j < next.indexOf(f) && x.id !== f.id && partOfStep(x) === f.id && x.type !== 'sketch')) { toast(`“${f.name}” makes this part, so it has to stay above the part’s other steps.`, 'warn'); app.doc = JSON.parse(snap); return; }
  const after = JSON.parse(JSON.stringify({ ...app.doc, features: next }));
  app.doc = JSON.parse(snap); mutate(() => { app.doc.features = after.features; app.selectedId = id; });
}
$('#history').addEventListener('keydown', (e) => {
  if (!e.altKey || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return; const li = e.target.closest('li[data-id]'); if (!li) return;
  e.preventDefault(); const vis = [...document.querySelectorAll('#history li[data-id]')].map((x) => x.dataset.id); const i = vis.indexOf(li.dataset.id); const j = e.key === 'ArrowUp' ? i - 1 : i + 1; if (j < 0 || j >= vis.length) return;
  moveStep(li.dataset.id, e.key === 'ArrowUp' ? { before: vis[j] } : { after: vis[j] });
  requestAnimationFrame(() => document.querySelector(`#history li[data-id="${li.dataset.id}"]`)?.focus());
});
// drag with mouse, pen or finger on the ⠿ handle (within the part you're working on)
let drag = null;
$('#history').addEventListener('pointerdown', (e) => {
  const grip = e.target.closest('.grip'); if (!grip || e.button > 0) return; const li = grip.closest('li[data-id]');
  e.preventDefault(); grip.setPointerCapture(e.pointerId);
  const r = li.getBoundingClientRect(); const ghost = li.cloneNode(true); ghost.className = 'drag-ghost'; ghost.style.width = r.width + 'px';
  ghost.style.left = r.left + 'px'; ghost.style.top = r.top + 'px'; document.body.appendChild(ghost);
  const line = document.createElement('div'); line.className = 'drop-line'; line.hidden = true; document.body.appendChild(line);
  drag = { id: li.dataset.id, li, ghost, line, dy: e.clientY - r.top, target: null, moved: false, x0: e.clientX, y0: e.clientY };
  li.classList.add('dragging');
});
function dragTarget(x, y) {
  const el = document.elementFromPoint(x, y); if (!el) return null;
  const step = el.closest('#history li[data-id]');
  if (step && step.dataset.id !== drag.id) { const r = step.getBoundingClientRect(); const top = y < r.top + r.height / 2; return { t: top ? { before: step.dataset.id } : { after: step.dataset.id }, line: top ? r.top : r.bottom, r }; }
  return null;
}
window.addEventListener('pointermove', (e) => {
  if (!drag) return; if (!drag.moved && Math.hypot(e.clientX - drag.x0, e.clientY - drag.y0) < 4) return; drag.moved = true;
  drag.ghost.style.top = (e.clientY - drag.dy) + 'px';
  const sc = innerWidth > 900 ? $('#left') : document.scrollingElement; const sr = sc.getBoundingClientRect?.() || { top: 0, bottom: innerHeight };
  if (e.clientY < sr.top + 40) sc.scrollTop -= 8; else if (e.clientY > sr.bottom - 40) sc.scrollTop += 8;
  const hit = dragTarget(e.clientX, e.clientY); drag.target = hit?.t || null;
  if (hit) { Object.assign(drag.line.style, { left: hit.r.left + 'px', width: hit.r.width + 'px', top: hit.line - 1 + 'px' }); drag.line.hidden = false; } else drag.line.hidden = true;
});
function endDrag(apply) {
  if (!drag) return; const d = drag; drag = null;
  d.ghost.remove(); d.line.remove(); d.li.classList.remove('dragging');
  if (apply && d.moved && d.target) moveStep(d.id, d.target);
}
window.addEventListener('pointerup', () => endDrag(true)); window.addEventListener('pointercancel', () => endDrag(false));
window.addEventListener('keydown', (e) => { if (drag && e.key === 'Escape') endDrag(false); }, true);
// "＋ New part": start one from a box, a cylinder or a sketch, and work on it
function newPart(kind) {
  if (app.mode === 'sketch') exitSketch(); app.selectedId = app.doc.features.at(-1)?.id || null;
  if (kind === 'sketch') {
    app.activePart = null; app.newPartPending = true; addFeature('sketch'); app.newPartSketch = app.selectedId;
    toast('Draw the shape, then Extrude or Revolve it: it becomes the new part.', 'info'); return;
  }
  app.newPartPending = true; app.activePart = null; addFeature(kind);
  const f = app.doc.features.find((x) => x.id === app.selectedId); if (f) { f.mode = 'new'; delete f.body; delete f.part; app.activePart = f.id; app.newPartPending = false; store.set('plato.active', f.id); changed(); renderProps(); }
}
$('#history').addEventListener('click', (e) => {
  if (e.target.closest('[data-paste]')) { pasteSteps(); return; }
  const np = e.target.closest('button.np:not(.paste)'); if (!np) return;
  const li = np.closest('li.newpart'); if (li.querySelector('.npm')) { li.querySelector('.npm').remove(); return; }
  li.insertAdjacentHTML('beforeend', `<div class="npm"><button type="button" data-np="box">▣ Box</button><button type="button" data-np="cylinder">◉ Cylinder</button><button type="button" data-np="sketch">✎ Sketch</button></div>`);
});
$('#history').addEventListener('click', (e) => { const b = e.target.closest('[data-np]'); if (b) newPart(b.dataset.np); });
$('#history').addEventListener('click', (e) => {
  const li = e.target.closest('li[data-id]'); if (!li) return; const id = li.dataset.id; const act = e.target.closest('[data-act]')?.dataset.act;
  const i = app.doc.features.findIndex((f) => f.id === id);
  if (act === 'del') { if (app.mode === 'sketch' && editor.feature.id === id) exitSketch(); mutate(() => { app.doc.features.splice(i, 1); if (app.selectedId === id) app.selectedId = null; }); renderProps(); return; }
  if (act === 'copy') { copyStep(app.doc.features[i]); return; }
  if (act === 'sup') { mutate(() => { app.doc.features[i].suppressed = !app.doc.features[i].suppressed; }); return; }
  if (app.mode === 'sketch' && editor.feature.id !== id) exitSketch();
  if (app.pick && app.pick.fid !== id) stopPick();
  app.selectedId = id; renderHistory(); renderProps(); showSelectedSketch();
  if (e.detail === 2 && app.doc.features[i]?.type === 'sketch') enterSketch(id);
});

function showSelectedSketch() {
  const sel = app.doc.features.find((x) => x.id === app.selectedId);
  // a selected revolve shows its sketch and its axis
  const f = sel?.type === 'revolve' ? app.doc.features.find((x) => x.id === sel.sketchId) : sel;
  if (!f || f.type !== 'sketch' || app.mode === 'sketch' || app.pick) { viewer.setOverlayLines([]); return; }
  const F = frameFor(f);
  const P = (x, y) => [0, 1, 2].map((k) => F.o[k] + F.x[k] * x + F.y[k] * y);
  const segs = []; const pt = (id) => f.sketch.points.find((p) => p.id === id);
  for (const l of f.sketch.lines) { const a = pt(l.p1), b = pt(l.p2); segs.push(...P(a.x, a.y), ...P(b.x, b.y)); }
  for (const c of f.sketch.circles) { const ctr = pt(c.c); for (let i = 0; i < 48; i++) { const a1 = (i / 48) * Math.PI * 2, a2 = ((i + 1) / 48) * Math.PI * 2; segs.push(...P(ctr.x + c.r * Math.cos(a1), ctr.y + c.r * Math.sin(a1)), ...P(ctr.x + c.r * Math.cos(a2), ctr.y + c.r * Math.sin(a2))); } }
  if (sel.type === 'revolve') {
    let Pa = [0, 0], D = [0, 1]; if (sel.axis === 'x') D = [1, 0];
    else if (sel.axis && sel.axis !== 'y') { const l = f.sketch.lines.find((x) => x.id === sel.axis); if (l) { const a = pt(l.p1), b = pt(l.p2); const L = Math.hypot(b.x - a.x, b.y - a.y) || 1; Pa = [a.x, a.y]; D = [(b.x - a.x) / L, (b.y - a.y) / L]; } }
    const ext = Math.max(20, ...f.sketch.points.map((p) => Math.hypot(p.x - Pa[0], p.y - Pa[1]))) * 1.3;
    for (let t = -ext; t < ext; t += 6) segs.push(...P(Pa[0] + D[0] * t, Pa[1] + D[1] * t), ...P(Pa[0] + D[0] * Math.min(t + 3.5, ext), Pa[1] + D[1] * Math.min(t + 3.5, ext))); // dashed axis
  }
  viewer.setOverlayLines(segs);
}

function renderParams() {
  const box = $('#params');
  if (box.contains(document.activeElement) && document.activeElement.tagName === 'INPUT' && box.querySelectorAll('.prm').length === app.doc.params.length) return; // don't steal focus while typing
  box.innerHTML = app.doc.params.map((p, i) => {
    const err = app.paramErrors[p.name]; const val = app.scope[p.name];
    return `<div class="prm" data-i="${i}"><input class="pn" value="${esc(p.name)}" aria-label="Parameter name" spellcheck="false"><span class="eq">=</span><input class="pe" value="${esc(p.expr)}" aria-label="Value of ${esc(p.name)}" spellcheck="false"><span class="pv ${err ? 'err' : ''}" title="${esc(err || '')}">${err ? '!' : (String(p.expr).trim() === fmt(val) ? 'mm' : fmt(val))}</span><button class="ib" data-del="${i}" title="Remove">✕</button></div>`;
  }).join('') || '<div class="empty">Named numbers you can use in any size, like <b>width</b> or <b>wall</b>.</div>';
}
let paramSnap = null;
$('#params').addEventListener('input', (e) => {
  const row = e.target.closest('.prm'); if (!row) return; const p = app.doc.params[+row.dataset.i];
  if (!paramSnap) paramSnap = JSON.stringify(app.doc);
  if (e.target.classList.contains('pn')) p.name = e.target.value.trim(); else p.expr = e.target.value;
  const { scope, errors } = evalParams(app.doc.params); app.scope = scope; app.paramErrors = errors;
  row.querySelector('.pv').textContent = errors[p.name] ? '!' : (String(p.expr).trim() === fmt(scope[p.name]) ? 'mm' : fmt(scope[p.name] ?? NaN));
  row.querySelector('.pv').classList.toggle('err', !!errors[p.name]); row.querySelector('.pv').title = errors[p.name] || '';
  rebuild(); store.set('plato.doc', app.doc); checkLesson();
  if (app.mode === 'sketch') { editor.solve(); editor.render(); }
});
$('#params').addEventListener('change', () => { if (paramSnap) { pushUndo(paramSnap); paramSnap = null; } setTimeout(() => changed(), 0); });
$('#params').addEventListener('focusout', () => setTimeout(() => { if (!$('#params').contains(document.activeElement)) renderParams(); }, 0));
$('#params').addEventListener('click', (e) => { const d = e.target.closest('[data-del]'); if (d) mutate(() => app.doc.params.splice(+d.dataset.del, 1)); });
$('#add-param').addEventListener('click', () => {
  let n = 1; const names = ['width', 'depth', 'height', 'wall']; let name = names.find((x) => !app.doc.params.some((p) => p.name === x));
  while (!name) { name = 'p' + n; if (app.doc.params.some((p) => p.name === name)) { name = null; n++; } }
  mutate(() => app.doc.params.push({ name, expr: '10' }));
  const rows = document.querySelectorAll('#params .pn'); rows[rows.length - 1]?.select();
});

function renderProps() {
  const box = $('#props'); const f = app.doc.features.find((x) => x.id === app.selectedId);
  if (!f) { box.dataset.fid = ''; box.innerHTML = `<div class="empty-props"><p class="big">Pick a step in the History to change it, or add a new one.</p><p>Every step remembers its sizes. Change an early step and everything after it rebuilds.</p></div>`; return; }
  const t = TYPES[f.type]; const r = app.results[f.id];
  const status = `${r?.state === 'error' ? `<div class="errbox">${esc(r.error)}</div>` : ''}${r?.note ? `<p class="muted">${esc(r.note)}</p>` : ''}`;
  // While someone is typing in this panel, never replace the inputs (that drops focus and closes a tablet keyboard):
  // only refresh the status line.
  const ae = document.activeElement;
  if (box.dataset.fid === f.id && ae && box.contains(ae) && ae.tagName === 'INPUT' && ae.type !== 'checkbox') { const st = $('#prop-status'); if (st) st.innerHTML = status; return; }
  box.dataset.fid = f.id;
  const idx = app.doc.features.indexOf(f);
  const field = (fd) => {
    if (fd.min && app.level < fd.min) return '';
    if (fd.show && !fd.show(f)) return '';
    const v = f[fd.k]; const id = 'fld-' + fd.k;
    if (fd.kind === 'expr') {
      const optional = ['corner', 'taper', 'shiftX', 'shiftY', 'rx', 'ry', 'rz'].includes(fd.k);
      let hint = ''; if (!(optional && String(v ?? '').trim() === '')) { try { const n = evaluate(v, app.scope); hint = String(v).trim() === fmt(n) ? '' : `= ${fmt(n)}`; } catch (e) { hint = `<span class="err">${esc(e.message)}</span>`; } }
      return `<label class="fld" for="${id}"><span>${fd.label}</span><span class="inp"><input id="${id}" data-k="${fd.k}" value="${esc(v ?? '')}" placeholder="${fd.k === 'corner' ? '0 = sharp' : fd.k === 'taper' ? '100' : optional ? '0' : ''}" spellcheck="false" autocomplete="off"><em>${fd.unit || 'mm'}</em></span><small class="calc">${hint}</small>${fd.hint ? `<small class="muted">${fd.hint}</small>` : ''}</label>`;
    }
    if (fd.kind === 'seg') return `<div class="fld"><span>${fd.label}</span><div class="seg" role="group">${fd.opts.filter((o) => !o[2] || app.level >= o[2]).map(([val, lab]) => `<button type="button" data-k="${fd.k}" data-v="${val}" class="${v === val ? 'on' : ''}">${lab}</button>`).join('')}</div></div>`;
    if (fd.kind === 'select') return `<label class="fld" for="${id}"><span>${fd.label}</span><select id="${id}" data-k="${fd.k}">${fd.opts.map(([val, lab]) => `<option value="${val}" ${v === val ? 'selected' : ''}>${lab}</option>`).join('')}</select></label>`;
    if (fd.kind === 'check') return `<label class="chk"><input type="checkbox" data-k="${fd.k}" ${v ? 'checked' : ''}> ${fd.label}</label>`;
    if (fd.kind === 'sketch') { const sks = app.doc.features.slice(0, idx).filter((x) => x.type === 'sketch'); return `<label class="fld" for="${id}"><span>${fd.label}</span><select id="${id}" data-k="${fd.k}">${sks.length ? '' : '<option value="">(make a sketch first)</option>'}${sks.map((s) => `<option value="${s.id}" ${v === s.id ? 'selected' : ''}>${esc(s.name)}</option>`).join('')}</select></label>`; }
    if (fd.kind === 'axis') {
      const sk = app.doc.features.find((x) => x.id === f.sketchId)?.sketch; const lines = sk ? sk.lines : [];
      return `<label class="fld" for="${id}"><span>${fd.label}</span><select id="${id}" data-k="${fd.k}"><option value="y" ${v === 'y' ? 'selected' : ''}>Sketch’s vertical axis (through the origin)</option><option value="x" ${v === 'x' ? 'selected' : ''}>Sketch’s horizontal axis (through the origin)</option>${lines.map((l, k) => `<option value="${l.id}" ${v === l.id ? 'selected' : ''}>Line ${k + 1}${l.construction ? ' (construction)' : ''}</option>`).join('')}</select><small class="muted">The shape must stay on one side of the axis.</small></label>`;
    }
    if (fd.kind === 'body') {
      const names = [...new Set([...app.meshes.map((m) => m.name), ...app.knownBodies.keys(), ...(v && v !== 'last' ? [v] : [])])].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
      const first = f.mode === 'cut' ? 'Every part it touches' : 'Latest part';
      return `<label class="fld" for="${id}"><span>${fd.label}</span><select id="${id}" data-k="${fd.k}"><option value="last">${first}</option>${names.map((n) => `<option value="${esc(n)}" ${v === n ? 'selected' : ''}>${esc(bodyLabel(n))}</option>`).join('')}</select></label>`;
    }
    return '';
  };
  let extra = '';
  if ((f.type === 'fillet' || f.type === 'chamfer') && f.edges === 'pick') {
    const n = (f.picks || []).length; const picking = app.pick?.fid === f.id;
    extra = `<button class="btn ${picking ? '' : 'primary'} wide" id="pick-edges">${picking ? 'Done picking' : n ? 'Change picked edges' : 'Pick edges in 3D'}</button><p class="muted">${n ? `${n} edge${n > 1 ? 's' : ''} picked.` : 'No edges picked yet.'} ${picking ? 'Picked edges show in magenta.' : ''}</p>`;
  }
  if (f.type === 'sketch' && f.plane === 'face') extra += `<button class="btn wide" id="pick-face">${app.pick?.fid === f.id ? 'Cancel' : 'Pick another face'}</button>`;
  if (f.type === 'sketch') { const st = solveSketch(JSON.parse(JSON.stringify(f.sketch)), app.scope); extra += `<button class="btn primary wide" id="edit-sketch">${app.mode === 'sketch' ? 'Editing…' : 'Edit sketch'}</button><p class="muted">${f.sketch.lines.length} lines, ${f.sketch.circles.length} circles, ${f.sketch.constraints.length} constraints · ${!f.sketch.lines.length && !f.sketch.circles.length ? 'empty' : st.dof === 0 ? '<b class="ok">fully defined</b>' : `<b class="unsure">${st.dof} free</b>`}</p>`; }
  if (app.level >= 2) extra += `<button class="btn wide" id="dup-sketch">⧉ Copy${(f.type === 'extrude' || f.type === 'revolve') ? ' (with its sketch)' : ''}</button><div class="muted small">Then open any part and paste with Ctrl+V or ⎘ Paste.</div>`;
  box.innerHTML = `<div class="ph"><span class="ico">${t.icon}</span><input class="fname" value="${esc(f.name)}" aria-label="Step name"></div><p class="muted">${t.help}</p>
    <div id="prop-status">${status}</div>
    <div class="fields">${FIELDS[f.type].map(field).join('')}</div>${extra}`;
  $('#edit-sketch')?.addEventListener('click', () => enterSketch(f.id));
  $('#dup-sketch')?.addEventListener('click', () => copyStep(f));
  $('#pick-edges')?.addEventListener('click', () => (app.pick?.fid === f.id ? stopPick() : startPick('edge', f.id)));
  $('#pick-face')?.addEventListener('click', () => (app.pick?.fid === f.id ? stopPick() : startPick('face', f.id)));
}
let propSnap = null;
$('#props').addEventListener('input', (e) => {
  const f = app.doc.features.find((x) => x.id === app.selectedId); if (!f) return;
  if (!propSnap) propSnap = JSON.stringify(app.doc);
  if (e.target.classList.contains('fname')) { f.name = e.target.value; renderHistory(); store.set('plato.doc', app.doc); return; }
  const k = e.target.dataset.k; if (!k) return;
  f[k] = e.target.type === 'checkbox' ? e.target.checked : e.target.value;
  if (e.target.tagName === 'INPUT' && e.target.type !== 'checkbox') {
    const calc = e.target.closest('.fld').querySelector('.calc');
    try { const n = evaluate(e.target.value, app.scope); calc.innerHTML = String(e.target.value).trim() === fmt(n) ? '' : `= ${fmt(n)}`; } catch (err) { calc.innerHTML = `<span class="err">${esc(err.message)}</span>`; }
    rebuild(); store.set('plato.doc', app.doc); return;
  }
  pushUndo(propSnap); propSnap = null; changed(); renderProps();
  if (k === 'plane' || k === 'offset') showSelectedSketch();
});
// 'change' fires while focus is moving to the next field: let it land first, then refresh
$('#props').addEventListener('change', (e) => { if (propSnap && e.target.tagName === 'INPUT') { pushUndo(propSnap); propSnap = null; setTimeout(() => changed(), 0); } });
$('#props').addEventListener('focusout', () => setTimeout(() => { if (!$('#props').contains(document.activeElement)) renderProps(); }, 0));
$('#props').addEventListener('click', (e) => {
  const b = e.target.closest('.seg button[data-k]'); if (!b) return;
  const f = app.doc.features.find((x) => x.id === app.selectedId);
  if (f.type === 'sketch' && b.dataset.k === 'plane' && b.dataset.v === 'face') { if (!app.meshes.length) { toast('There’s no solid yet to sketch on. Make a part first.', 'info'); return; } startPick('face', f.id); return; }
  const wasFace = f.type === 'sketch' && f.plane === 'face';
  mutate(() => {
    f[b.dataset.k] = b.dataset.v; if (b.dataset.k === 'mode' && b.dataset.v !== 'cut') f.throughAll = false;
    if (wasFace && b.dataset.k === 'plane') { delete f.face; detachRefs(f.sketch); }
    if (f.type === 'extrude' && b.dataset.k === 'mode' && b.dataset.v === 'cut') { const sk = app.doc.features.find((x) => x.id === f.sketchId); if (sk?.plane === 'face' && f.direction === 'normal') f.direction = 'reverse'; }
  });
  if (b.dataset.k === 'edges' && b.dataset.v === 'pick') startPick('edge', f.id); else if (b.dataset.k === 'edges' && app.pick) stopPick();
  renderProps();
  if (f.type === 'sketch') { showSelectedSketch(); if (app.mode === 'sketch') { $('#sk-name').textContent = sketchTitle(f); editor.camera(); } }
});

// ---------------------------------------------------------------- section view
let secReq = 0, secTimer = 0;
const visibleBounds = () => { const vis = app.meshes.filter((m) => !m.hidden); if (!vis.length) return null; return vis.reduce((a, m) => [[0, 1, 2].map((k) => Math.min(a[0][k], m.bounds[0][k])), [0, 1, 2].map((k) => Math.max(a[1][k], m.bounds[1][k]))], [[Infinity, Infinity, Infinity], [-Infinity, -Infinity, -Infinity]]); };
function applySection() {
  const S = app.section; const b = visibleBounds();
  if (!S || !b || app.mode !== '3d') { viewer.setSection(null); viewer.setCaps([]); return; }
  const k = { x: 0, y: 1, z: 2 }[S.axis]; const lo = b[0][k], hi = b[1][k];
  const pos = lo + (hi - lo) * Math.min(0.999, Math.max(0.001, S.t));
  $('#sec-val').textContent = `${fmt(pos)} mm`;
  viewer.setSection({ axis: S.axis, pos, flip: S.flip });
  clearTimeout(secTimer);
  secTimer = setTimeout(() => { if (engineReady) worker.postMessage({ type: 'section', id: ++secReq, axis: S.axis, pos }); }, 30);
}
function setSectionUI() {
  document.body.classList.toggle('section', !!app.section); $('#v-section').classList.toggle('on', !!app.section); $('#v-section').setAttribute('aria-pressed', !!app.section);
  if (app.section) { document.querySelectorAll('#sec-axis button').forEach((b) => b.classList.toggle('on', b.dataset.v === app.section.axis)); $('#sec-pos').value = Math.round(app.section.t * 1000); }
}
$('#v-section').onclick = () => {
  app.section = app.section ? null : { axis: 'y', t: 0.5, flip: false };
  if (app.section && !app.meshes.length) { toast('Make a part first, then cut it open to look inside.', 'info'); app.section = null; }
  if (app.section) { // start through the middle of the biggest visible part
    const vis = app.meshes.filter((m) => !m.hidden); const big = vis.reduce((a, m) => (m.volume > a.volume ? m : a), vis[0]); const b = visibleBounds();
    if (big && b) { const c = (big.bounds[0][1] + big.bounds[1][1]) / 2; app.section.t = (c - b[0][1]) / ((b[1][1] - b[0][1]) || 1); }
  }
  setSectionUI(); applySection();
};
$('#sec-axis').addEventListener('click', (e) => {
  const b = e.target.closest('[data-v]'); if (!b || !app.section) return; app.section.axis = b.dataset.v;
  const vis = app.meshes.filter((m) => !m.hidden); const big = vis.reduce((a, m) => (m.volume > a.volume ? m : a), vis[0]); const bb = visibleBounds(); const k = { x: 0, y: 1, z: 2 }[app.section.axis];
  if (big && bb) app.section.t = ((big.bounds[0][k] + big.bounds[1][k]) / 2 - bb[0][k]) / ((bb[1][k] - bb[0][k]) || 1);
  setSectionUI(); applySection();
});
$('#sec-pos').addEventListener('input', (e) => { if (!app.section) return; app.section.t = +e.target.value / 1000; applySection(); });
$('#sec-flip').onclick = () => { if (!app.section) return; app.section.flip = !app.section.flip; applySection(); };

function renderBodies() {
  const box = $('#bodies'); const hidden = new Set(app.doc.hiddenBodies || []);
  box.innerHTML = app.meshes.length ? app.meshes.map((m) => { const s = m.bounds; return `<li><label title="${esc(m.name)}"><input type="checkbox" data-body="${esc(m.name)}" ${hidden.has(m.name) ? '' : 'checked'}> ${esc(m.label || m.name)}</label><span class="muted">${fmt(s[1][0] - s[0][0])} × ${fmt(s[1][1] - s[0][1])} × ${fmt(s[1][2] - s[0][2])}</span></li>`; }).join('') : '<li class="empty">No bodies yet.</li>';
}
$('#bodies').addEventListener('change', (e) => {
  const n = e.target.dataset.body; if (!n) return; const h = new Set(app.doc.hiddenBodies || []); e.target.checked ? h.delete(n) : h.add(n); app.doc.hiddenBodies = [...h];
  app.meshes.forEach((m) => { m.hidden = h.has(m.name); }); viewer.models.children.forEach((g) => { g.visible = !h.has(g.userData.name); }); viewer.render(); store.set('plato.doc', app.doc); renderHistory(); statusBar(); if (app.section) applySection();
});

function statusBar() {
  if (app.mode === 'sketch') { sketchStatus(editor.status); return; }
  const errs = app.doc.features.filter((f) => app.results[f.id]?.state === 'error');
  const el = $('#status-main');
  if (!engineReady) { el.textContent = 'Loading the geometry engine… you can already start sketching.'; return; }
  if (errs.length) { el.innerHTML = `<span class="dot err"></span> “${esc(errs[0].name)}” has a problem: ${esc(app.results[errs[0].id].error)}`; return; }
  if (!app.meshes.length) { el.textContent = 'No solid yet. Sketch a closed shape, then Extrude it.'; return; }
  const vis = app.meshes.filter((m) => !m.hidden); if (!vis.length) { el.textContent = 'All parts are turned off. Turn one back on with ◌ in the History list.'; return; }
  const b = vis.reduce((a, m) => [[Math.min(a[0][0], m.bounds[0][0]), Math.min(a[0][1], m.bounds[0][1]), Math.min(a[0][2], m.bounds[0][2])], [Math.max(a[1][0], m.bounds[1][0]), Math.max(a[1][1], m.bounds[1][1]), Math.max(a[1][2], m.bounds[1][2])]], [[Infinity, Infinity, Infinity], [-Infinity, -Infinity, -Infinity]]);
  el.innerHTML = `<span class="dot ok"></span> Size <b>${fmt(b[1][0] - b[0][0])} × ${fmt(b[1][1] - b[0][1])} × ${fmt(b[1][2] - b[0][2])} mm</b> <span class="muted">(X × Y × Z) · rebuilt in ${Math.round(app.buildMs)} ms</span>`;
}

// ---------------------------------------------------------------- files
const ALLOWED = new Set(['json', 'zip', 'txt']); // stl is not on the claude.ai viewer's list, so it gets zipped there
const dlNS = typeof window.claude?.use === 'function' ? window.claude.use('downloads').catch(() => null) : Promise.resolve(null);
async function saveFile(name, blob) {
  const ns = await Promise.race([dlNS, new Promise((r) => setTimeout(() => r(null), 5000))]);
  if (ns) {
    let fname = name, data = blob; const ext = name.split('.').pop().toLowerCase();
    if (!ALLOWED.has(ext)) { data = makeZip([{ name, data: new Uint8Array(await blob.arrayBuffer()) }]); fname = name.replace(/\.[^.]+$/, '') + '-' + ext + '.zip'; }
    try { await ns.save({ filename: fname, data }); toast(fname.endsWith('.zip') && ext !== 'zip' ? `Saved ${fname}. Unzip it to get the .${ext} file.` : `Saved ${fname}`, 'ok'); return true; }
    catch (e) { if (e?.code !== 'declined') toast('Couldn’t save the file here: ' + (e?.message || e?.code || 'unknown'), 'warn'); return false; }
  }
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  toast(`Downloaded ${name}`, 'ok'); return true;
}
const safeName = () => (app.doc.name || 'part').trim().replace(/[^\p{L}\p{N} ._-]+/gu, '').replace(/\s+/g, '-').toLowerCase() || 'part';
function exportCAD(format) {
  closeMenus();
  if (!engineReady) { toast('The geometry engine is still loading, one moment.', 'info'); return; }
  if (!app.meshes.length) { toast('There’s no solid to export yet.', 'info'); return; }
  exportOne('all', format).then((buf) => saveFile(`${safeName()}.${format}`, new Blob([buf]))).then((ok) => { if (ok && (format === 'stl' || format === '3mf')) { app.flags.exported = true; checkLesson(); } })
    .catch((e) => toast('Export failed: ' + e.message, 'warn'));
}
let exportSeq = 0;
function exportOne(which, format = 'stl') { const id = 2e6 + ++exportSeq; return new Promise((resolve, reject) => { pending.set(id, { resolve, reject }); worker.postMessage({ type: 'export', id, format, which }); }); }
// one STL per part, named after the step that created it, together in one .zip
async function exportParts() {
  closeMenus();
  if (!engineReady) { toast('The geometry engine is still loading, one moment.', 'info'); return; }
  if (!app.meshes.length) { toast('There’s no solid to export yet.', 'info'); return; }
  if (app.meshes.length === 1) { exportCAD('stl'); return; }
  try {
    const used = new Set(); const files = [];
    for (const m of app.meshes) {
      let base = (m.label || m.name).trim().replace(/[^\p{L}\p{N} ._-]+/gu, '').replace(/\s+/g, '-').toLowerCase() || 'part'; let n = base, k = 2; while (used.has(n)) n = `${base}-${k++}`; used.add(n);
      files.push({ name: `${safeName()}-${n}.stl`, data: new Uint8Array(await exportOne(m.name)) });
    }
    const ok = await saveFile(`${safeName()}-parts.zip`, makeZip(files));
    if (ok) { app.flags.exported = true; checkLesson(); }
  } catch (e) { toast('Export failed: ' + e.message, 'warn'); }
}
$('#exp-stl').onclick = () => exportCAD('stl');
$('#exp-3mf').onclick = () => exportCAD('3mf');
$('#exp-step').onclick = () => exportCAD('step');
// smoothness of round surfaces, on screen and in the STL (saved with the project)
function renderQuality() { const q = app.doc.quality || 'normal'; document.querySelectorAll('#quality button').forEach((b) => b.classList.toggle('on', b.dataset.q === q)); }
document.querySelectorAll('#quality button').forEach((b) => { b.onclick = (ev) => { ev.stopPropagation(); if ((app.doc.quality || 'normal') === b.dataset.q) return; mutate(() => { app.doc.quality = b.dataset.q; }); }; });
renderQuality();
$('#exp-parts').onclick = () => exportParts();
$('#exp-svg').onclick = () => startSvgPick();
$('#exp-json').onclick = () => { closeMenus(); saveFile(`${safeName()}.json`, new Blob([JSON.stringify({ app: 'plato', ...app.doc }, null, 1)], { type: 'application/json' })); };
$('#open-file').addEventListener('change', async (e) => {
  const file = e.target.files[0]; e.target.value = ''; if (!file) return;
  try { const d = JSON.parse(await file.text()); if (!Array.isArray(d.features) || !Array.isArray(d.params)) throw new Error('This is not a Plato project file.'); exitSketch(); mutate(() => { delete d.app; app.doc = migrateBodies(d); app.selectedId = null; }); app.fitted = false; renderProps(); toast(`Opened ${file.name}`, 'ok'); }
  catch (err) { toast('Couldn’t open that file: ' + err.message, 'warn'); }
});
$('#btn-open').onclick = () => { closeMenus(); $('#open-file').click(); };
$('#btn-new').onclick = async () => {
  closeMenus();
  const ok = !app.doc.features.length || await ask('Start a new part?', 'Your current part will be replaced. Undo can bring it back while this page stays open; use Save project to keep a copy.', [['cancel', 'Keep working'], ['ok', 'New part', 'primary']]) === 'ok';
  if (!ok) return; exitSketch(); mutate(() => { app.doc = blankDoc(); app.selectedId = null; }); app.fitted = false; renderProps(); viewer.view('iso');
};
$('#docname').value = app.doc.name; $('#docname').oninput = (e) => { app.doc.name = e.target.value; store.set('plato.doc', app.doc); };

// ---------------------------------------------------------------- UI helpers
function toast(msg, kind = 'info') {
  const t = document.createElement('div'); t.className = 'toast ' + kind; t.textContent = msg; $('#toasts').appendChild(t);
  setTimeout(() => t.classList.add('out'), kind === 'warn' ? 5200 : 3200); setTimeout(() => t.remove(), kind === 'warn' ? 5600 : 3600);
}
function ask(title, body, buttons) {
  return new Promise((resolve) => {
    const d = $('#modal'); d.innerHTML = `<div class="card" role="dialog" aria-modal="true" aria-labelledby="mt"><h2 id="mt">${title}</h2><div class="mb">${body}</div><div class="mbtn">${buttons.map(([v, l, c]) => `<button class="btn ${c || ''}" data-v="${v}">${l}</button>`).join('')}</div></div>`;
    d.hidden = false; (d.querySelector('.mbtn .btn:last-child') || d.querySelector('[data-v]'))?.focus();
    d.onclick = (e) => { const b = e.target.closest('[data-v]'); if (b) { d.hidden = true; resolve(b.dataset.v); } else if (e.target === d) { d.hidden = true; resolve('cancel'); } };
  });
}
function closeMenus() { document.querySelectorAll('.menu').forEach((m) => { m.hidden = true; }); }
document.querySelectorAll('[data-menu]').forEach((b) => b.addEventListener('click', (e) => { e.stopPropagation(); const m = $('#' + b.dataset.menu); const was = m.hidden; closeMenus(); m.hidden = !was; }));
document.addEventListener('click', (e) => { if (!e.target.closest('.menu')) closeMenus(); });

// ---------------------------------------------------------------- levels
function setLevel(n) {
  app.level = n; store.set('plato.level', n); document.body.dataset.level = n;
  document.querySelectorAll('#level button').forEach((b) => b.classList.toggle('on', +b.dataset.l === n));
  renderAddButtons(); renderSketchToolbar(); renderHistory(); renderProps();
}
function renderAddButtons() {
  $('#add').innerHTML = Object.entries(TYPES).filter(([, t]) => t.min <= app.level).map(([k, t]) => `<button class="addb${k === 'sketch' ? ' main' : ''}" data-add="${k}" title="${t.help}"><span class="ico">${k === 'sketch' ? '＋' : t.icon}</span>${t.label}</button>`).join('');
}
$('#add').addEventListener('click', (e) => { const b = e.target.closest('[data-add]'); if (b) addFeature(b.dataset.add); });
function renderSketchToolbar() {
  $('#sk-tools').innerHTML = SK_TOOLS.filter((t) => t.min <= app.level).map((t) => `<button class="tb" data-tool="${t.id}" title="${t.tip} (${t.key})">${t.label}</button>`).join('') + `<label class="sides" id="sk-sides-wrap" hidden>Sides <input id="sk-sides" type="number" min="3" max="12" step="1" value="${editor.polySides || 6}" aria-label="Number of sides"></label>`;
  $('#sk-sides').oninput = (e) => { const n = Math.round(+e.target.value); if (n >= 3 && n <= 12) { editor.polySides = n; editor.render(); } };
  $('#sk-cons').innerHTML = SK_CONS.filter((c) => c.min <= app.level).map((c) => `<button class="tb" data-cons="${c.id}" title="${c.tip} Select ${c.need}.${c.key ? ` (${c.key})` : ''}">${c.label}</button>`).join('');
  updateSketchToolbar();
}
$('#sk-tools').addEventListener('click', (e) => { const b = e.target.closest('[data-tool]'); if (b) { editor.setTool(b.dataset.tool); updateSketchToolbar(); } });
$('#sk-cons').addEventListener('click', (e) => { const b = e.target.closest('[data-cons]'); if (b) { editor.applyConstraint(b.dataset.cons); updateSketchToolbar(); } });
$('#sk-dim').onclick = () => { const s = editor.selection(); if (s.constraints.length === 1 && !editor.dimPlan()) editor.dimension(s.constraints[0]); else editor.dimension(); };
$('#sk-del').onclick = () => { editor.deleteSelection(); updateSketchToolbar(); };
$('#sk-cst').onclick = () => editor.toggleConstruction();
$('#sk-done').onclick = () => exitSketch();
$('#sk-fit').onclick = () => editor.fit();
document.querySelectorAll('[data-view]').forEach((b) => b.addEventListener('click', () => viewer.view(b.dataset.view)));
$('#level').addEventListener('click', (e) => { const b = e.target.closest('[data-l]'); if (b) setLevel(+b.dataset.l); });
$('#btn-undo').onclick = doUndo; $('#btn-redo').onclick = doRedo;
$('#sk-undo').onclick = touchUndo; $('#sk-redo').onclick = doRedo; $('#v-undo').onclick = touchUndo;

document.addEventListener('keydown', (e) => {
  const inField = /INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName);
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') { if (inField) return; e.preventDefault(); e.shiftKey ? doRedo() : doUndo(); return; }
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') { if (inField) return; e.preventDefault(); doRedo(); return; }
  if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && app.stale) { e.preventDefault(); rebuild(true); return; }
  if (inField) return;
  if (app.pick && e.key === 'Escape') { stopPick(); return; }
  if (e.key === '?' ) { toggleKeys(); return; }
  if (e.key === 'Escape' && !$('#keys').hidden) { toggleKeys(false); return; }
  if (app.mode !== 'sketch' && !e.ctrlKey && !e.metaKey && !e.altKey) {
    const v = { i: 'iso', t: 'top', f: 'front', r: 'right' }[e.key.toLowerCase()]; if (v) { viewer.view(v); return; }
    if (e.key.toLowerCase() === 'x') { $('#v-section').click(); return; }
  }
  if (app.mode === 'sketch') {
    if (e.key === 'Escape') { if (!$('#popover').hidden) { $('#popover').hidden = true; return; } if (!editor.cancel()) { editor.setTool('select'); } updateSketchToolbar(); return; }
    if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); editor.deleteSelection(); updateSketchToolbar(); return; }
    const t = SK_TOOLS.find((x) => x.key.toLowerCase() === e.key.toLowerCase() && x.min <= app.level); if (t) { editor.setTool(t.id); updateSketchToolbar(); return; }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a') { e.preventDefault(); editor.setTool('select'); editor.selectAll(); updateSketchToolbar(); return; }
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key.toLowerCase() === 'd') { e.preventDefault(); if ($('#sk-dim').disabled) toast('Dimension: first select a line, a circle, or two points.', 'info'); else $('#sk-dim').click(); return; }
    const c = SK_CONS.find((x) => x.key && x.key.toLowerCase() === e.key.toLowerCase() && x.min <= app.level);
    if (c) { e.preventDefault(); if (editor.plan(c.id)) { editor.applyConstraint(c.id); updateSketchToolbar(); } else toast(`${c.label}: first select ${c.need}.`, 'info'); return; }
    if (e.key === 'Enter') { const s = editor.selection(); if (s.constraints.length === 1) editor.dimension(s.constraints[0]); }
  }
});

// keyboard shortcut overview (press ?)
function toggleKeys(show) {
  const box = $('#keys'); show = show ?? box.hidden; box.hidden = !show; if (!show) return;
  const row = (k, t) => `<tr><td>${k.split(' ').map((x) => `<kbd>${x}</kbd>`).join(' ')}</td><td>${t}</td></tr>`;
  const mod = /Mac|iPad|iPhone/.test(navigator.platform) ? '⌘' : 'Ctrl';
  box.innerHTML = `<div class="keys-in shade"><button class="ib keys-x" title="Close (Esc)">✕</button><h3>Keyboard shortcuts</h3><div class="keys-cols"><div><h4>In a sketch</h4><table>
    ${SK_TOOLS.filter((t) => t.min <= app.level).map((t) => row(t.key, t.label)).join('')}
    ${row('D', 'Dimension')}${SK_CONS.filter((c) => c.key && c.min <= app.level).map((c) => row(c.key, c.label)).join('')}
    ${row(mod + ' A', 'Select all')}${row('Delete', 'Delete selection')}${row('Esc', 'Stop drawing / clear selection')}</table></div>
    <div><h4>3D view</h4><table>${row('I', '3D view')}${row('T', 'Top')}${row('F', 'Front')}${row('R', 'Right')}${row('X', 'Section on / off')}</table>
    <h4>Everywhere</h4><table>${row(mod + ' Z', 'Undo')}${row(mod + ' Shift Z', 'Redo')}${row(mod + ' Enter', 'Recalculate (when paused)')}${row('?', 'This list')}</table></div></div></div>`;
  box.querySelector('.keys-x').onclick = () => toggleKeys(false);
}
$('#btn-keys').onclick = () => { closeMenus(); toggleKeys(true); };
$('#keys').addEventListener('click', (e) => { if (e.target.id === 'keys') toggleKeys(false); });

// ---------------------------------------------------------------- lessons / coach
function lessonCtx() { return { doc: app.doc, mode: app.mode, sketchFeature: app.mode === 'sketch' ? editor.feature : null, status: app.mode === 'sketch' ? editor.status : null, results: app.results, scope: app.scope, flags: { ...app.flags, dragged: editor.dragged }, picking: !!app.pick }; }
function startLesson(id) { app.lesson = { id, step: 0, max: 0 }; store.set('plato.lesson', app.lesson); app.flags.exported = false; editor.dragged = false; $('#coach').hidden = false; $('#coach').classList.remove('min'); renderCoach(); checkLesson(); }
// While a student looks back at earlier steps (review), the coach doesn't jump ahead on its own;
// it resumes checking once they're back at the furthest step they reached.
function checkLesson() {
  const L = app.lesson && LESSONS.find((x) => x.id === app.lesson.id); if (!L || app.lesson.finished || app.lesson.review) return;
  let moved = false;
  while (app.lesson.step < L.steps.length) {
    let ok = false; try { ok = L.steps[app.lesson.step].check(lessonCtx()); } catch { ok = false; }
    if (!ok) break; app.lesson.step++; moved = true;
  }
  app.lesson.max = Math.max(app.lesson.max || 0, app.lesson.step);
  if (app.lesson.step >= L.steps.length) { app.lesson.finished = true; if (!app.done.includes(L.id)) app.done.push(L.id); store.set('plato.done', app.done); if (L.unlocks > app.level) setLevel(L.unlocks); }
  if (moved) { store.set('plato.lesson', app.lesson); renderCoach(true); }
}
function goToStep(k) {
  const L = LESSONS.find((x) => x.id === app.lesson.id); const n = L.steps.length;
  app.lesson.max = Math.max(app.lesson.max || 0, app.lesson.step);
  app.lesson.step = Math.max(0, Math.min(k, n)); app.lesson.finished = app.lesson.step >= n;
  app.lesson.review = !app.lesson.finished && app.lesson.step < app.lesson.max;
  if (app.lesson.finished && L.unlocks > app.level) setLevel(L.unlocks);
  store.set('plato.lesson', app.lesson); renderCoach(); checkLesson();
}
function renderCoach(pulse = false) {
  const c = $('#coach'); const L = app.lesson && LESSONS.find((x) => x.id === app.lesson.id);
  if (!L) { c.hidden = true; return; }
  c.hidden = false;
  const i = app.lesson.step; const n = L.steps.length; const step = L.steps[i]; const max = Math.max(app.lesson.max || 0, i);
  const dots = L.steps.map((_, k) => `<button type="button" class="${k < i ? 'd' : k === i ? 'c' : ''}" data-step="${k}" ${k > max ? 'disabled' : ''} title="Step ${k + 1}"></button>`).join('');
  const next = LESSONS[LESSONS.indexOf(L) + 1];
  const back = `<button class="lnk" id="coach-back" ${i === 0 && !app.lesson.finished ? 'hidden' : ''}>← Back</button>`;
  c.innerHTML = `<div class="ch"><b>${esc(L.title)}</b><span class="dots">${dots}</span><button class="ib" id="coach-min" title="Minimise">–</button><button class="ib" id="coach-x" title="Stop lesson">✕</button></div>
    ${app.lesson.finished ? `<p>${L.done}</p><div class="cbtn">${back}<span class="grow"></span>${next ? `<button class="btn primary" id="coach-next">Next lesson: ${esc(next.title)}</button>` : ''}<button class="btn" id="coach-close">Close</button></div>`
    : `${i === 0 ? `<p class="intro">${L.intro}</p>` : ''}<p class="step"><span class="num">${i + 1}/${n}</span> ${step.text}</p>${app.lesson.review ? '<p class="review">You’re looking back at an earlier step.</p>' : ''}<div class="cbtn">${back}<span class="grow"></span><button class="lnk" id="coach-skip">${app.lesson.review ? 'Next →' : step.skip ? 'Next' : 'Skip this step'}</button></div>`}`;
  if (pulse) { c.classList.remove('pulse'); void c.offsetWidth; c.classList.add('pulse'); }
  $('#coach-x').onclick = () => { app.lesson = null; store.set('plato.lesson', null); c.hidden = true; };
  $('#coach-min').onclick = () => c.classList.toggle('min');
  $('#coach-back').onclick = () => goToStep(app.lesson.step - 1);
  c.querySelectorAll('[data-step]').forEach((b) => { b.onclick = () => goToStep(+b.dataset.step); });
  $('#coach-skip') && ($('#coach-skip').onclick = () => goToStep(app.lesson.step + 1));
  $('#coach-next') && ($('#coach-next').onclick = () => startLesson(next.id));
  $('#coach-close') && ($('#coach-close').onclick = () => { app.lesson = null; store.set('plato.lesson', null); c.hidden = true; });
}
function lessonsMenu() {
  $('#lessons-list').innerHTML = LESSONS.map((L) => `<button class="mi" data-lesson="${L.id}"><b>${esc(L.title)}</b>${app.done.includes(L.id) ? ' ✓' : ''}<small>Level ${L.level} · ${L.steps.length} steps</small></button>`).join('');
}
$('#lessons-list').addEventListener('click', (e) => { const b = e.target.closest('[data-lesson]'); if (!b) return; closeMenus(); const L = LESSONS.find((x) => x.id === b.dataset.lesson); if (app.level < L.level) setLevel(L.level); startLesson(L.id); });

async function welcome() {
  const v = await ask('Welcome to Plato', `<p>Design exact, printable parts the way engineers do: <b>sketch</b> a shape, <b>pin down its sizes</b>, then turn it into <b>3D</b>. Everything stays editable.</p><p>How much do you already know?</p>
    <div class="levels"><button class="lv" data-v="1"><b>I’m new to this</b><span>Guided first lesson, only the basic tools.</span></button><button class="lv" data-v="2"><b>I know a little</b><span>Holes, hollow boxes, rounded edges, parameters.</span></button><button class="lv" data-v="3"><b>Show me everything</b><span>All tools and constraints.</span></button></div>`, []);
  const n = +v || 1; setLevel(n); if (n === 1) startLesson('first-block'); if (n === 2) startLesson('enclosure');
}

// ---------------------------------------------------------------- boot
if (matchMedia('(pointer: coarse)').matches) { app.touch = true; document.body.classList.add('touch'); }
document.addEventListener('pointerdown', (e) => { const t = e.pointerType === 'touch'; if (t !== !!app.touch) { app.touch = t; document.body.classList.toggle('touch', t); updateSketchToolbar(); } }, true);
const firstRun = !app.level;
setLevel(app.level || 1); lessonsMenu();
$('#btn-lessons').addEventListener('click', lessonsMenu, true);
changed({ rebuildNow: true }); renderProps(); renderCoach(); statusBar();
if (firstRun) welcome();
