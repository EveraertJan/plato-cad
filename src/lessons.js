// Guided lessons. Each step has text and an automatic check against the app state.
// ctx: { doc, mode, sketchFeature, status (sketch solve status), results, scope, flags }
const feats = (ctx, type) => ctx.doc.features.filter((f) => f.type === type);
const okFeat = (ctx, type, pred = () => true) => feats(ctx, type).some((f) => pred(f) && ctx.results[f.id]?.state === 'ok');
const dims = (sk) => sk.constraints.filter((c) => ['length', 'distance', 'hdist', 'vdist', 'diameter', 'pointLine'].includes(c.type));
const allSketches = (ctx) => feats(ctx, 'sketch').map((f) => f.sketch);

export const LESSONS = [
  {
    id: 'first-block', level: 1, unlocks: 2, title: 'Your first block',
    intro: 'In CAD you don’t sculpt. You draw a flat shape, pin down its exact sizes, then give it thickness. Let’s make a 40 × 30 × 20 mm block.',
    steps: [
      { text: 'Every part starts as a flat drawing called a <b>sketch</b>. Click <b>＋ Sketch</b> on the left. It goes on the ground plane (“Top”).', check: (c) => c.mode === 'sketch' },
      { text: 'Pick <b>Rectangle</b> in the sketch toolbar. Click on the <b>origin</b> (the dot where the axes cross), then click again somewhere up and to the right.', check: (c) => c.mode === 'sketch' && c.sketchFeature?.sketch.lines.length >= 4 },
      { text: 'The lines are <b class="unsure">dotted</b>. Dotted means <i>not fully defined</i>: CAD doesn’t know the real size yet. Switch to <b>Select</b> and drag a corner to see it stretch.', check: (c) => c.flags.dragged || (c.sketchFeature && dims(c.sketchFeature.sketch).length >= 1), skip: true },
      { text: 'Now let’s give it a real size. Click the <b>bottom line</b> to select it, click <b>Dimension</b>, type <b>40</b> and press Enter.', check: (c) => c.sketchFeature && dims(c.sketchFeature.sketch).length >= 1 },
      { text: 'Same for the height: select a <b>side line</b>, <b>Dimension</b>, type <b>30</b>.', check: (c) => c.sketchFeature && dims(c.sketchFeature.sketch).length >= 2 },
      { text: 'Look at the status bar at the bottom. When every line turns <b>solid</b>, the sketch is <b>fully defined</b>: nothing is left to chance. Still dotted? Drag the corner onto the origin dot so it’s anchored.', check: (c) => c.mode === 'sketch' && c.status?.dof === 0 },
      { text: 'Great, that’s the core idea of parametric CAD! Click <b>Done</b> (top right) to leave the sketch.', check: (c) => c.mode === '3d' },
      { text: 'Now make it 3D: click <b>Extrude</b> on the left and set the distance to <b>20</b>.', check: (c) => okFeat(c, 'extrude', (f) => String(f.distance).trim() === '20') },
      { text: 'Here’s the magic: click your <b>Sketch</b> in the History, click <b>Edit sketch</b>, double-click the <b>40</b> (on a tablet: press and hold it) and change it to <b>60</b>. Click Done. The block follows.', check: (c) => c.mode === '3d' && allSketches(c).some((s) => dims(s).some((d) => String(d.value).trim() === '60')) },
      { text: 'Finally, export it for the slicer: click <b>Export</b> (top) → <b>STL</b>.', check: (c) => c.flags.exported },
    ],
    done: 'You made a fully-defined parametric part and exported it. <b>Level 2 unlocked</b>: circles, holes, hollow enclosures, rounded corners, chamfers and parameters.',
  },
  {
    id: 'enclosure', level: 2, unlocks: 3, title: 'A hollow enclosure',
    intro: 'Let’s build a small box for electronics, driven by named parameters, so the whole box can be resized by changing one number.',
    steps: [
      { text: 'In <b>Parameters</b> (left panel), click <b>＋ Add</b> and make <b>width</b> = 60, <b>depth</b> = 40 and <b>wall</b> = 2. (Something else on screen? <b>File → New part</b> first.)', check: (c) => ['width', 'depth', 'wall'].every((n) => n in c.scope) },
      { text: 'Make a <b>Sketch</b> with a rectangle on the origin. Dimension the sides, but type <b>width</b> and <b>depth</b> instead of numbers.', check: (c) => allSketches(c).some((s) => dims(s).some((d) => /\bwidth\b/.test(d.value)) && dims(s).some((d) => /\bdepth\b/.test(d.value))) },
      { text: 'Click <b>Done</b>, then <b>Extrude</b> it <b>25</b> mm.', check: (c) => okFeat(c, 'extrude') },
      { text: 'Round the corners: in the Extrude settings, set <b>Round corners</b> to <b>4</b>. The sketch stays a sharp rectangle; the rounding is applied when it becomes 3D.', check: (c) => okFeat(c, 'extrude', (f) => parseFloat(f.corner) > 0) },
      { text: 'Hollow it out: <b>Shell</b>, wall <b>wall</b>, open face <b>Top</b>. The inside corners follow the rounding.', check: (c) => okFeat(c, 'shell') },
      { text: 'Now change <b>width</b> to <b>80</b> in Parameters and watch everything update.', check: (c) => c.scope.width === 80 },
      { text: 'Add a cable hole: <b>＋ Sketch</b>, set the plane to <b>Front</b>, click <b>Edit sketch</b>, draw a <b>Circle</b> and dimension it <b>8</b>. Done.', check: (c) => feats(c, 'sketch').some((f) => f.plane === 'XZ' && f.sketch.circles.length >= 1) && c.mode === '3d' },
      { text: '<b>Extrude</b> that circle with type <b>Cut</b> and <b>Through all</b>.', check: (c) => okFeat(c, 'extrude', (f) => f.mode === 'cut') },
    ],
    done: 'That’s a real, printable enclosure that resizes from three numbers. <b>Level 3 unlocked</b>: everything, including extra bodies (for a lid), offset planes and all constraints.',
  },
  {
    id: 'details', level: 2, unlocks: 3, title: 'Sketch on a face, bevel one edge',
    intro: 'Real parts get details exactly where you need them. You’ll draw directly on top of a block and bevel only the edge you choose.',
    steps: [
      { text: 'Start from a block: <b>File → New part</b>, then <b>Box</b> on the left. Make it 50 × 30 × 15.', check: (c) => okFeat(c, 'box') },
      { text: '<b>Double-click the top face</b> of the box in 3D (double-tap on a tablet). A new sketch opens right on that face. The face’s corners show as little squares you can snap to.', check: (c) => c.mode === 'sketch' && c.sketchFeature?.plane === 'face' },
      { text: 'Draw a <b>Circle</b> and give it a diameter of <b>10</b>. Tip: select its center and one corner square, then <b>Dimension</b> to place it exactly.', check: (c) => c.mode === 'sketch' && c.sketchFeature?.sketch.circles.some(() => true) && dims(c.sketchFeature.sketch).some((d) => d.type === 'diameter') },
      { text: 'Click <b>Done</b>, then <b>Extrude</b> with type <b>Cut</b> and distance <b>5</b>. It cuts into the face: a pocket.', check: (c) => okFeat(c, 'extrude', (f) => f.mode === 'cut') },
      { text: 'Now bevel just the front top edge: <b>Chamfer</b>, set Edges to <b>Pick in 3D</b>, then <b>click that edge</b> in 3D (it turns magenta). Click <b>Done</b>.', check: (c) => okFeat(c, 'chamfer', (f) => f.edges === 'pick' && (f.picks || []).length >= 1) && !c.picking },
      { text: 'Change the Box width to <b>70</b>. The pocket and the bevelled edge follow, because they remember <i>where</i> on the part they are.', check: (c) => feats(c, 'box').some((f) => String(f.sx).trim() === '70') && c.doc.features.every((f) => c.results[f.id]?.state !== 'error') },
    ],
    done: 'Sketching on faces and picking single edges is how most real parts get their details. <b>Level 3 unlocked.</b>',
  },
  {
    id: 'screw-box', level: 3, unlocks: 3, title: 'A box you can screw shut',
    intro: 'The final project: an enclosure made of <b>two parts</b>, a bottom with screw posts and a cable hole, and a separate lid with matching screw holes. Each part is its own <b>body</b>: printed separately, but designed together so they always fit.',
    steps: [
      { text: 'Start clean: <b>File → New part</b>. In <b>Parameters</b> add <b>width</b> = 60, <b>depth</b> = 40, <b>height</b> = 25, <b>wall</b> = 2, <b>post</b> = 7 (screw post diameter) and <b>screw</b> = 2.5 (the pilot hole an M3 self-tapping screw bites into).', check: (c) => ['width', 'depth', 'height', 'wall', 'post', 'screw'].every((n) => n in c.scope) },
      { text: '<b>The bottom part.</b> Add a <b>Box</b>: width <b>width</b>, depth <b>depth</b>, height <b>height</b>, round corners <b>4</b>. Then a <b>Shell</b> with wall <b>wall</b>, open face <b>Top</b>.', check: (c) => okFeat(c, 'box') && okFeat(c, 'shell') },
      { text: '<b>Screw posts.</b> Add a <b>Cylinder</b>: diameter <b>post</b>, height <b>height - wall</b>, Z <b>wall</b>, X <b>wall + post/2</b>, Y <b>wall + post/2</b>. Then three more for the other corners, e.g. X <b>width - wall - post/2</b>. Typing names instead of numbers keeps the posts in the corners whatever size the box gets.', check: (c) => feats(c, 'cylinder').filter((f) => (f.mode || 'add') === 'add' && c.results[f.id]?.state === 'ok').length >= 4 },
      { text: '<b>Pilot holes.</b> Four more Cylinders with type <b>Cut</b>: diameter <b>screw</b>, height <b>11</b>, Z <b>height - 10</b>, at the same X and Y as the posts. The screws will cut their own thread into these.', check: (c) => feats(c, 'cylinder').filter((f) => f.mode === 'cut' && c.results[f.id]?.state === 'ok').length >= 4 },
      { text: '<b>Cable hole.</b> Double-click (or double-tap) the front face, draw a <b>Circle</b> and dimension it <b>6</b>. Done, then <b>Extrude</b> it as a <b>Cut</b>, distance <b>wall + 1</b>.', check: (c) => okFeat(c, 'extrude', (f) => f.mode === 'cut') },
      { text: '<b>The lid is a second part.</b> Click <b>＋ New part</b> at the bottom of the History and choose <b>Box</b>, so it doesn’t merge with the bottom. Size <b>width</b> × <b>depth</b> × <b>wall</b>, round corners <b>4</b>, and put it next to the bottom: Y = <b>depth + 10</b>. It prints flat, exactly like this.', check: (c) => okFeat(c, 'box', (f) => f.mode === 'new') },
      { text: '<b>Screw holes in the lid.</b> Four Cylinders with type <b>Cut</b>, diameter <b>3.4</b> (slightly bigger than the M3 screw, so it slides through), height <b>10</b>, Z <b>-1</b>. Same X as the posts; for Y add the lid’s offset, e.g. <b>depth + 10 + wall + post/2</b>.', check: (c) => feats(c, 'cylinder').filter((f) => f.mode === 'cut' && /depth/.test(String(f.y)) && /\+\s*10|10\s*\+/.test(String(f.y)) && c.results[f.id]?.state === 'ok').length >= 4 },
      { text: '<b>Countersinks</b> (optional), so the screw heads sit flush: <b>Chamfer</b>, distance <b>1.5</b>, Edges <b>Pick in 3D</b>, and click the top edge of each lid hole.', check: (c) => okFeat(c, 'chamfer', (f) => f.edges === 'pick' && (f.picks || []).length >= 1) && !c.picking, skip: true },
      { text: '<b>Test the fit.</b> Change <b>width</b> to <b>80</b>. Posts, pilot holes, lid and lid holes should all move together. If one stays behind, it still has a plain number where a parameter belongs.', check: (c) => c.scope.width === 80 && c.doc.features.every((f) => c.results[f.id]?.state !== 'error') },
      { text: '<b>Export → STL, each part separately.</b> You get a file for the bottom and one for the lid, named after their steps. (“STL, all parts” puts both in one file.) Print the lid upside down so the countersinks face up.', check: (c) => c.flags.exported },
    ],
    done: 'You designed two parts that fit together, driven by the same parameters: that’s real product design. Hand in the project file (<b>File → Save project</b>): it shows every step and size you chose.',
  },
];
