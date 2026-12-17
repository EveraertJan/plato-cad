// three.js viewport: shaded bodies + edges, grid, orbit; orthographic sketch camera.
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { LineSegments2 } from 'three/examples/jsm/lines/LineSegments2.js';
import { LineSegmentsGeometry } from 'three/examples/jsm/lines/LineSegmentsGeometry.js';
import { LineMaterial } from 'three/examples/jsm/lines/LineMaterial.js';

export const PLANE_BASIS = {
  XY: { u: [1, 0, 0], v: [0, 1, 0], n: [0, 0, 1], label: 'Top' },
  XZ: { u: [1, 0, 0], v: [0, 0, 1], n: [0, -1, 0], label: 'Front' },
  YZ: { u: [0, 1, 0], v: [0, 0, 1], n: [1, 0, 0], label: 'Right' },
};
// Stippled ink rendering: lit areas stay paper-white, shade becomes dots (denser = darker).
const STIPPLE_VS = `#include <clipping_planes_pars_vertex>
varying vec3 vN;
void main(){ vN = normalize(normalMatrix * normal); vec4 mvPosition = modelViewMatrix * vec4(position, 1.0); gl_Position = projectionMatrix * mvPosition;
#include <clipping_planes_vertex>
}`;
const STIPPLE_FS = `
#include <clipping_planes_pars_fragment>
uniform vec3 ink; uniform vec3 paper; uniform float ghost; uniform float cell; uniform float seed;
varying vec3 vN;
float hash(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7)) + seed) * 43758.5453); }
void main(){
#include <clipping_planes_fragment>
  vec3 n = normalize(vN); if (!gl_FrontFacing) n = -n;
  vec3 L = normalize(vec3(-0.5, 0.6, 0.8));
  float light = 0.22 + 0.78 * max(dot(n, L), 0.0);
  // shadow-like: lit and half-lit faces stay clean, only faces turned away get tone
  float dark = smoothstep(0.3, 0.95, 1.0 - light) * 0.8;
  if (dark < 0.03) { if (ghost > 0.5) discard; gl_FragColor = vec4(paper, 1.0); return; }
  vec2 p = gl_FragCoord.xy / cell; vec2 c = floor(p);
  float best = 1e9;
  for (int i = -1; i <= 1; i++) for (int j = -1; j <= 1; j++) {
    vec2 cc = c + vec2(float(i), float(j));
    vec2 o = vec2(hash(cc), hash(cc + 17.3)) * 0.7 + 0.15;
    float r = sqrt(dark * (0.6 + 0.8 * hash(cc + 5.1))) * 0.3;
    best = min(best, length(p - (cc + o)) - r);
  }
  float aa = fwidth(p.x) * 0.75;
  float m = 1.0 - smoothstep(-aa, aa, best);
  if (ghost > 0.5) { if (m < 0.02) discard; gl_FragColor = vec4(ink, m * 0.25); return; }
  gl_FragColor = vec4(mix(paper, ink, m * 0.75), 1.0);
}`;
// Thin silhouette outline: back faces pushed outward by a fixed number of pixels (inverted hull)
const HULL_VS = `#include <clipping_planes_pars_vertex>
uniform float thickness; uniform vec2 resolution;
void main(){
  vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
#include <clipping_planes_vertex>
  vec4 clip = projectionMatrix * mvPosition;
  vec4 cn = projectionMatrix * vec4(normalMatrix * normal, 0.0);
  vec2 dir = cn.xy; float l = length(dir); dir = l > 1e-6 ? dir / l : vec2(0.0);
  clip.xy += dir * thickness * 2.0 / resolution * clip.w;
  gl_Position = clip;
}`;
const HULL_FS = `#include <clipping_planes_pars_fragment>
uniform vec3 ink; uniform float opacity; void main(){
#include <clipping_planes_fragment>
 gl_FragColor = vec4(ink, opacity); }`;
// Section caps: the cut face, hatched at 45° like an engineering drawing
const HATCH_VS = `void main(){ gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`;
const HATCH_FS = `uniform vec3 ink; uniform vec3 paper; uniform float spacing; void main(){ float d = mod(gl_FragCoord.x + gl_FragCoord.y, spacing); float a = 1.0 - smoothstep(0.5, 1.3, min(d, spacing - d)); gl_FragColor = vec4(mix(paper, ink, a * 0.75), 1.0); }`;
const cssColor = (expr) => { const el = document.createElement('i'); el.style.color = expr; el.style.display = 'none'; document.body.appendChild(el); const c = getComputedStyle(el).color; el.remove(); return new THREE.Color(c); };

export class Viewer {
  constructor(host) {
    this.host = host;
    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    this.renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    host.appendChild(this.renderer.domElement);
    this.scene = new THREE.Scene();
    this.persp = new THREE.PerspectiveCamera(35, 1, 0.5, 20000);
    this.persp.up.set(0, 0, 1);
    this.persp.position.set(160, -200, 140);
    this.ortho = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 20000);
    this.camera = this.persp;
    this.controls = new OrbitControls(this.persp, this.renderer.domElement);
    this.controls.enableDamping = false;
    this.controls.screenSpacePanning = true;
    this.controls.addEventListener('change', () => this.render());
    this.scene.add(new THREE.HemisphereLight(0xffffff, 0x8a8f99, 2.2));
    const sun = new THREE.DirectionalLight(0xffffff, 1.6); sun.position.set(0.6, -1, 1.4); this.persp.add(sun); this.scene.add(this.persp);
    this.models = new THREE.Group(); this.scene.add(this.models);
    this.overlay = new THREE.Group(); this.scene.add(this.overlay);
    this.grid = this.makeGrid(); this.scene.add(this.grid);
    this.theme(); this.initPicking();
    new ResizeObserver(() => this.resize()).observe(host);
    matchMedia('(prefers-color-scheme: dark)').addEventListener?.('change', () => { this.theme(); this.render(); });
    new MutationObserver(() => { this.theme(); this.render(); }).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    this.resize();
  }
  theme() {
    this.ink = cssColor('var(--ink)'); this.paper = cssColor('var(--bg)'); this.hlColor = cssColor('var(--hl)'); this.faint = cssColor('var(--faint)'); this.mutedC = cssColor('var(--muted)');
    this.edgeColor = this.ink.getHex();
    this.grid.children.forEach((l) => { if (!l.isLine) return; l.material.color.copy(l.userData.role === 'major' ? this.faint : l.userData.role === 'axis' ? this.ink : this.mutedC); });
    this.models.traverse((o) => { if (o.isLineSegments) o.material.color.copy(this.ink); if (o.material?.uniforms) { o.material.uniforms.ink?.value.copy(this.ink); o.material.uniforms.paper?.value.copy(this.paper); } });
    this.overlay.children.forEach((o) => o.material.color.copy(this.hlColor));
  }
  makeGrid() {
    const g = new THREE.Group();
    const mk = (step, ext) => { const pts = []; for (let i = -ext; i <= ext; i += step) { pts.push(i, -ext, 0, i, ext, 0, -ext, i, 0, ext, i, 0); } const geo = new THREE.BufferGeometry(); geo.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3)); return geo; };
    const maj = new THREE.LineSegments(mk(50, 250), new THREE.LineBasicMaterial({ color: 0xd4d4d4 })); maj.userData.role = 'major'; g.add(maj);
    const min = new THREE.LineSegments(mk(10, 250), new THREE.LineDashedMaterial({ color: 0x9a9a9a, dashSize: 0.3, gapSize: 2.2 })); min.computeLineDistances(); min.position.z = -0.01; g.add(min);
    const ax = (d, label) => {
      const geo = new THREE.BufferGeometry(); geo.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0, ...d], 3));
      const line = new THREE.Line(geo, new THREE.LineBasicMaterial({ color: 0x111111 })); line.userData.role = 'axis'; g.add(line);
      const cv = document.createElement('canvas'); cv.width = cv.height = 64; const cx = cv.getContext('2d'); cx.font = '600 40px Inter, system-ui, sans-serif'; cx.textAlign = 'center'; cx.textBaseline = 'middle'; cx.fillStyle = '#5a5a5a'; cx.fillText(label, 32, 34);
      const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: new THREE.CanvasTexture(cv), sizeAttenuation: false })); sp.position.set(...d.map((v) => v * 1.12)); sp.scale.set(0.035, 0.035, 1); g.add(sp);
    };
    ax([30, 0, 0], 'X'); ax([0, 30, 0], 'Y'); ax([0, 0, 30], 'Z');
    return g;
  }
  resize() {
    const w = this.host.clientWidth || 1, h = this.host.clientHeight || 1;
    this.renderer.setSize(w, h, false); this.renderer.domElement.style.width = w + 'px'; this.renderer.domElement.style.height = h + 'px';
    this.persp.aspect = w / h; this.persp.updateProjectionMatrix();
    const pr = this.renderer.getPixelRatio(); this.models?.traverse((o) => { if (o.userData.hull) o.material.uniforms.resolution.value.set(w * pr, h * pr); });
    this.onResize?.(w, h);
    this.render();
  }
  setMeshes(meshes, { ghost = false } = {}) {
    for (const c of [...this.models.children]) { c.traverse((o) => { o.geometry?.dispose(); o.material?.dispose?.(); }); this.models.remove(c); }
    meshes.forEach((m, i) => {
      const gh = ghost || !!m.ghost; // faded: a part you're not working on (or everything while sketching)
      const grp = new THREE.Group(); grp.userData.name = m.name;
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(m.vertices, 3));
      geo.setAttribute('normal', new THREE.BufferAttribute(m.normals, 3));
      geo.setIndex(new THREE.BufferAttribute(m.triangles, 1));
      const mat = new THREE.ShaderMaterial({ vertexShader: STIPPLE_VS, fragmentShader: STIPPLE_FS, side: THREE.DoubleSide, clipping: true, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1, transparent: gh, depthWrite: !gh,
        uniforms: { ink: { value: this.ink.clone() }, paper: { value: this.paper.clone() }, ghost: { value: gh ? 1 : 0 }, cell: { value: 3.2 * this.renderer.getPixelRatio() }, seed: { value: i * 3.7 } } });
      grp.userData.data = m; grp.add(new THREE.Mesh(geo, mat));
      const pr = this.renderer.getPixelRatio();
      const hull = new THREE.Mesh(geo, new THREE.ShaderMaterial({ vertexShader: HULL_VS, fragmentShader: HULL_FS, side: THREE.BackSide, transparent: gh, clipping: true,
        uniforms: { ink: { value: this.ink.clone() }, opacity: { value: gh ? 0.4 : 1 }, thickness: { value: 1.1 * pr }, resolution: { value: new THREE.Vector2(this.host.clientWidth * pr, this.host.clientHeight * pr) } } }));
      hull.userData.hull = true; hull.renderOrder = -1; grp.add(hull);
      if (gh) { const depth = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ colorWrite: false, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 })); depth.renderOrder = -2; grp.add(depth); }
      const eg = new THREE.BufferGeometry(); eg.setAttribute('position', new THREE.BufferAttribute(m.lines, 3));
      grp.add(new THREE.LineSegments(eg, new THREE.LineBasicMaterial({ color: this.edgeColor, transparent: gh, opacity: gh ? 0.4 : 1 })));
      grp.visible = !m.hidden;
      this.models.add(grp);
    });
    this.hover = null; this._hk = ''; this.applyClip(); this.drawHighlights(); this.render();
  }
  setOverlayLines(segs3d, color = this.hlColor?.getHex() ?? 0xe6007e) {
    for (const c of [...this.overlay.children]) { c.geometry.dispose(); c.material.dispose(); this.overlay.remove(c); }
    if (!segs3d.length) return this.render();
    const geo = new THREE.BufferGeometry(); geo.setAttribute('position', new THREE.Float32BufferAttribute(segs3d, 3));
    const l = new THREE.LineSegments(geo, new THREE.LineBasicMaterial({ color, depthTest: false })); l.renderOrder = 10;
    this.overlay.add(l); this.render();
  }
  bounds() {
    const b = new THREE.Box3(); this.models.children.forEach((g) => { if (g.visible) b.expandByObject(g); });
    return b.isEmpty() ? new THREE.Box3(new THREE.Vector3(-30, -30, 0), new THREE.Vector3(30, 30, 30)) : b;
  }
  view(dir = 'iso') {
    const b = this.bounds(); const c = b.getCenter(new THREE.Vector3()); const r = Math.max(20, b.getSize(new THREE.Vector3()).length() / 2);
    const dirs = { iso: [1, -1.25, 0.9], top: [0, -0.0001, 1], front: [0, -1, 0], right: [1, 0, 0] };
    const d = new THREE.Vector3(...dirs[dir]).normalize();
    const dist = r / Math.sin((this.persp.fov * Math.PI) / 360) * 1.45;
    this.persp.position.copy(c).addScaledVector(d, dist); this.controls.target.copy(c); this.persp.lookAt(c); this.controls.update(); this.render();
  }
  // Sketch mode: an orthographic camera looking straight at the plane. view = {cx, cy, scale}
  setSketchCamera(frame, view) {
    const w = this.host.clientWidth, h = this.host.clientHeight;
    const U = new THREE.Vector3(...frame.x), V = new THREE.Vector3(...frame.y), N = new THREE.Vector3(...frame.n);
    const center = new THREE.Vector3(...frame.o).addScaledVector(U, view.cx).addScaledVector(V, view.cy);
    const o = this.ortho; o.left = -w / 2 / view.scale; o.right = w / 2 / view.scale; o.top = h / 2 / view.scale; o.bottom = -h / 2 / view.scale;
    o.position.copy(center).addScaledVector(N, 4000); o.up.copy(V); o.lookAt(center); o.near = 1; o.far = 9000; o.updateProjectionMatrix();
    this.camera = o; this.controls.enabled = false; this.grid.visible = false; this.render();
  }
  exitSketchCamera() { this.camera = this.persp; this.controls.enabled = true; this.grid.visible = true; this.render(); }
  // ---- section view ---------------------------------------------------------
  // sec = {axis: 'x'|'y'|'z', pos, flip} or null. Keeps the far half, so you look into the part.
  setSection(sec) {
    this.section = sec;
    if (sec) {
      const n = { x: [-1, 0, 0], y: [0, 1, 0], z: [0, 0, -1] }[sec.axis].map((v) => (sec.flip ? -v : v));
      const k = { x: 0, y: 1, z: 2 }[sec.axis];
      this.clipPlane = this.clipPlane || new THREE.Plane();
      this.clipPlane.normal.set(...n); this.clipPlane.constant = -n[k] * sec.pos;
    }
    this.renderer.localClippingEnabled = !!sec; this.applyClip(); this.render();
  }
  applyClip() {
    const planes = this.section ? [this.clipPlane] : null;
    this.models.traverse((o) => { if (!o.material) return; const had = !!o.material.clippingPlanes?.length; o.material.clippingPlanes = planes; if (had !== !!planes) o.material.needsUpdate = true; });
  }
  setCaps(caps) {
    if (!this.caps) { this.caps = new THREE.Group(); this.scene.add(this.caps); }
    for (const c of [...this.caps.children]) { c.geometry.dispose(); c.material.dispose(); this.caps.remove(c); }
    const pr = this.renderer.getPixelRatio(); const w = this.host.clientWidth, h = this.host.clientHeight;
    for (const c of caps || []) {
      if (!c.triangles.length) continue;
      const geo = new THREE.BufferGeometry(); geo.setAttribute('position', new THREE.BufferAttribute(c.vertices, 3)); geo.setIndex(new THREE.BufferAttribute(c.triangles, 1));
      const m = new THREE.Mesh(geo, new THREE.ShaderMaterial({ vertexShader: HATCH_VS, fragmentShader: HATCH_FS, side: THREE.DoubleSide, uniforms: { ink: { value: this.ink.clone() }, paper: { value: this.paper.clone() }, spacing: { value: 6 * pr } } }));
      this.caps.add(m);
      if (c.lines.length) { const lg = new LineSegmentsGeometry(); lg.setPositions(Array.from(c.lines)); const lm = new LineMaterial({ color: this.ink.getHex(), linewidth: 1.5 }); lm.resolution.set(w, h); this.caps.add(new LineSegments2(lg, lm)); }
    }
    this.render();
  }
  // ---- picking -------------------------------------------------------------
  initPicking() {
    this.hl = new THREE.Group(); this.hl.renderOrder = 20; this.scene.add(this.hl);
    this.ray = new THREE.Raycaster();
    const el = this.renderer.domElement; let down = null;
    el.addEventListener('pointerdown', (e) => { down = { x: e.clientX, y: e.clientY }; });
    el.addEventListener('pointermove', (e) => { if (!this.pickMode || e.buttons) return; const h = this.pickAt(e); const k = h ? h.body + ':' + h.index : ''; if (k !== this._hk) { this._hk = k; this.hover = h; this.drawHighlights(); el.style.cursor = h ? 'pointer' : ''; } });
    let lastTap = null;
    // two-finger tap = undo (common tablet convention)
    const tps = new Map(); let two = null;
    el.addEventListener('pointerdown', (e) => { if (e.pointerType !== 'touch') return; tps.set(e.pointerId, { x: e.clientX, y: e.clientY }); if (tps.size === 2) two = { t: performance.now(), start: new Map([...tps].map(([k, v]) => [k, { ...v }])), moved: 0 }; else if (tps.size > 2) two = null; });
    el.addEventListener('pointermove', (e) => { if (!two || !tps.has(e.pointerId)) return; const s0 = two.start.get(e.pointerId); if (s0) two.moved = Math.max(two.moved, Math.hypot(e.clientX - s0.x, e.clientY - s0.y)); });
    const endTouch = (e) => { if (e.pointerType !== 'touch') return; tps.delete(e.pointerId); if (!tps.size && two) { if (performance.now() - two.t < 300 && two.moved < 12) this.onUndo?.(); two = null; } };
    el.addEventListener('pointerup', endTouch); el.addEventListener('pointercancel', endTouch);
    el.addEventListener('pointerup', (e) => {
      const slop = e.pointerType === 'touch' ? 10 : 4;
      if (!down || Math.hypot(e.clientX - down.x, e.clientY - down.y) > slop) return;
      if (this.pickMode) { const h = this.pickAt(e); if (h) this.onPick?.(h); return; }
      if (e.pointerType !== 'touch') return;
      // double-tap a face = double-click
      const now = performance.now();
      if (lastTap && now - lastTap.t < 350 && Math.hypot(e.clientX - lastTap.x, e.clientY - lastTap.y) < 30) { lastTap = null; const h = this.pickAt(e, 'face'); if (h && this.camera === this.persp) this.onFaceDbl?.(h); }
      else lastTap = { t: now, x: e.clientX, y: e.clientY };
    });
    el.addEventListener('dblclick', (e) => { if (this.pickMode || this.camera !== this.persp) return; const h = this.pickAt(e, 'face'); if (h) this.onFaceDbl?.(h); });
  }
  setPickMode(mode) { this.pickMode = mode; this.hover = null; this._hk = ''; this.renderer.domElement.style.cursor = ''; this.drawHighlights(); }
  setPicked(list) { this.picked = list; this.drawHighlights(); } // [{body, index}]
  pickAt(e, mode = this.pickMode) {
    const r = this.renderer.domElement.getBoundingClientRect(); const mx = e.clientX - r.left, my = e.clientY - r.top;
    if (mode === 'face') {
      this.ray.setFromCamera(new THREE.Vector2((mx / r.width) * 2 - 1, -(my / r.height) * 2 + 1), this.camera);
      const meshes = this.models.children.filter((g) => g.visible).map((g) => g.children[0]);
      const hit = this.ray.intersectObjects(meshes, false)[0]; if (!hit) return null;
      const g = hit.object.parent; const m = g.userData.data; const ti = hit.faceIndex * 3; const fg = m.faceGroups;
      for (let i = 0; i < fg.length; i += 3) if (ti >= fg[i] && ti < fg[i] + fg[i + 1]) { const idx = fg[i + 2]; if (!m.faceInfo[idx]?.normal) return null; return { kind: 'face', body: m.name, index: idx }; }
      return null;
    }
    // edges: nearest segment on screen
    const v = new THREE.Vector3(); const proj = (x, y, z) => { v.set(x, y, z).project(this.camera); return [(v.x + 1) / 2 * r.width, (1 - v.y) / 2 * r.height, v.z]; };
    let best = null, bd = e.pointerType === 'touch' ? 22 : 9;
    // depth test against the face under the cursor so hidden edges are not picked
    this.ray.setFromCamera(new THREE.Vector2((mx / r.width) * 2 - 1, -(my / r.height) * 2 + 1), this.camera);
    const meshes = this.models.children.filter((g) => g.visible).map((g) => g.children[0]);
    const front = this.ray.intersectObjects(meshes, false)[0]; const frontD = front ? front.distance : Infinity;
    for (const g of this.models.children) {
      if (!g.visible) continue; const m = g.userData.data; const L = m.lines; const eg = m.edgeGroups;
      for (let gi = 0; gi < eg.length; gi += 3) {
        for (let k = eg[gi]; k < eg[gi] + eg[gi + 1] - 1; k += 2) {
          const a = proj(L[k * 3], L[k * 3 + 1], L[k * 3 + 2]), b = proj(L[k * 3 + 3], L[k * 3 + 4], L[k * 3 + 5]);
          const dx = b[0] - a[0], dy = b[1] - a[1]; const l2 = dx * dx + dy * dy || 1e-9; const t = Math.max(0, Math.min(1, ((mx - a[0]) * dx + (my - a[1]) * dy) / l2));
          const d = Math.hypot(a[0] + t * dx - mx, a[1] + t * dy - my);
          if (d < bd) {
            const p = new THREE.Vector3(L[k * 3] + t * (L[k * 3 + 3] - L[k * 3]), L[k * 3 + 1] + t * (L[k * 3 + 4] - L[k * 3 + 1]), L[k * 3 + 2] + t * (L[k * 3 + 5] - L[k * 3 + 2]));
            const dist = p.distanceTo(this.camera.position);
            if (dist <= frontD + Math.max(1, frontD * 0.02)) { bd = d; best = { kind: 'edge', body: m.name, index: eg[gi + 2] }; }
          }
        }
      }
    }
    return best;
  }
  drawHighlights() {
    if (!this.hl) return;
    for (const c of [...this.hl.children]) { c.geometry.dispose(); c.material.dispose(); this.hl.remove(c); }
    const w = this.host.clientWidth, h = this.host.clientHeight;
    const add = (item, color, width) => {
      const g = this.models.children.find((x) => x.userData.name === item.body); if (!g) return; const m = g.userData.data;
      if (item.kind === 'edge') {
        const eg = m.edgeGroups; const pts = [];
        for (let i = 0; i < eg.length; i += 3) if (eg[i + 2] === item.index) for (let k = eg[i]; k < eg[i] + eg[i + 1]; k++) pts.push(m.lines[k * 3], m.lines[k * 3 + 1], m.lines[k * 3 + 2]);
        if (!pts.length) return;
        const geo = new LineSegmentsGeometry(); geo.setPositions(pts);
        const mat = new LineMaterial({ color, linewidth: width, depthTest: false, transparent: true }); mat.resolution.set(w, h);
        const l = new LineSegments2(geo, mat); l.renderOrder = 30; this.hl.add(l);
      } else if (m.edgeInfo?.[0]?.faces) {
        const eg = m.edgeGroups; const pts = [];
        m.edgeInfo.forEach((e, ei) => { if (!e.faces.includes(item.index)) return; for (let i = 0; i < eg.length; i += 3) if (eg[i + 2] === ei) for (let k = eg[i]; k < eg[i] + eg[i + 1]; k++) pts.push(m.lines[k * 3], m.lines[k * 3 + 1], m.lines[k * 3 + 2]); });
        if (!pts.length) return;
        const geo = new LineSegmentsGeometry(); geo.setPositions(pts);
        const mat = new LineMaterial({ color, linewidth: width, depthTest: false, transparent: true }); mat.resolution.set(w, h);
        const l = new LineSegments2(geo, mat); l.renderOrder = 30; this.hl.add(l);
      } else {
        const fg = m.faceGroups; const idx = [];
        for (let i = 0; i < fg.length; i += 3) if (fg[i + 2] === item.index) for (let k = fg[i]; k < fg[i] + fg[i + 1]; k++) idx.push(m.triangles[k]);
        if (!idx.length) return;
        const geo = new THREE.BufferGeometry(); geo.setAttribute('position', new THREE.BufferAttribute(m.vertices, 3)); geo.setIndex(idx);
        const mesh = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.3, depthTest: false, side: THREE.DoubleSide })); mesh.renderOrder = 25; this.hl.add(mesh);
      }
    };
    for (const p of this.picked || []) add(p, this.hlColor.getHex(), 4);
    if (this.hover && this.pickMode) add(this.hover, this.hlColor.getHex(), 2);
    this.render();
  }
  render() {
    if (this._raf) return;
    this._raf = requestAnimationFrame(() => { this._raf = 0; this.renderer.render(this.scene, this.camera); });
  }
}
