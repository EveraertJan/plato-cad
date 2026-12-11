# Browser CAD for students — plan

Working name: **Plato** (a nod to the platonic solids: simple, exact shapes).

## Goal

A parametric CAD tool that runs entirely in the browser, with no account and no install. It teaches the Onshape way of thinking: sketch, constrain, extrude, history. It stays as approachable as Tinkercad. The output is a printable solid exported as **STL**, plus the project file (`.json`), which records every step and size the student chose, so it doubles as the student's reasoning for grading.

## Scope

**In:** prismatic parts such as boxes, enclosures, lids, brackets, spacers, mounts, holders and name tags. All units are millimetres.

**Out:** organic/freeform surfaces, simulation, assemblies with mates, standard-part libraries, drawings, accounts and the cloud.

## The student workflow

1. **Parameters**: a list such as `width = 60`, `wall = 2`, `depth = width / 2`. Any field anywhere can use them.
2. **Sketch** on a plane (Top / Front / Right, with an optional offset) or **directly on a flat face** of the part (double-click it). The face's corners and hole centres appear as snap points you can dimension to. Draw lines, rectangles and circles, then constrain them.
   - Constraints: coincident, horizontal, vertical, parallel, perpendicular, equal, point-on-line, fix, plus dimensions (length, distance, horizontal/vertical distance, diameter).
   - Live **degrees-of-freedom** feedback: blue geometry is still free, black/white geometry is fully defined. A constraint that conflicts or repeats another is rejected with an explanation. This feedback is the core teaching moment.
3. **Features** build up the history tree:
   - Extrude: new body / add / cut; blind, symmetric, reversed or through-all; optional **round corners** (rounds the vertical corners of the profile) and **taper** (far end at a % of the size: funnels, feet, pyramids, cones)
   - Revolve: spin a closed sketch around the sketch's vertical or horizontal axis or one of its lines, all the way or part way (knobs, wheels, rings, caps)
   - Box and Cylinder: quick primitives with position, Tinkercad-style (Box also has round corners)
   - Shell: hollow out a body with a wall thickness and an open face
   - Chamfer: on edges picked one by one in 3D, or on a whole group (vertical, top, bottom, all). Works on straight edges, hole and post rims (countersinks) and rounded outlines
4. **History tree**: click any step to edit it, and everything after it rebuilds. Steps can be suppressed, reordered or deleted. A failing step turns red with a readable message, and the model shows up to the last good step.
5. **Export**: STL for the slicer, and the project as `.json` to hand in or reopen. Work also autosaves in the browser.

## Levels and the coach

The interface grows with the student instead of showing everything at once:

| Level | Tools shown | Guided lesson |
|---|---|---|
| 1 · First steps | Sketch, Rectangle, Dimension, Extrude | *Your first block*: draw, see blue = not defined, dimension until fully defined, extrude, change a size, export |
| 2 · Making things | + Line, Circle, Coincident, Horizontal, Vertical, Equal, Midpoint, Box, Cylinder, Fillet, Shell, Cut, Parameters, sketch on a face, pick single edges | *A hollow enclosure*: parameters, fillet then shell, cable hole cut through all. *Sketch on a face, round one edge*: pocket in a top face, fillet one picked edge, resize and watch both follow |
| 3 · Everything | + Parallel, Perpendicular, Fix, Construction, New body, plane offsets, reorder/suppress, bodies panel | *A box you can screw shut*: bottom with screw posts, pilot holes and cable hole; a separate lid body with clearance holes and countersinks; all driven by parameters |

On first use a welcome screen asks how much the student knows and starts the matching lesson. The coach card checks the student's actual work, not button clicks, and moves on automatically. Finishing a lesson unlocks the next level. A teacher can switch levels at any time.

## Touch

Tablets work alongside mouse and keyboard:
- **3D view:** one finger orbits; pinch zooms; two fingers pan.
- **Sketch view:** pinch zooms and pans.
- **Drawing:** drag from start to end, with the shape visible while dragging (tapping start and end also works).
- **Targets:** about 3× larger for fingers.
- **Shortcuts:** double-tap stands in for double-click, and press-and-hold edits a dimension.
- **Buttons:** taller on touch screens.

## Look

An ink technical drawing: thin black rules (1 px at most), stippled shading (the 3D model is drawn with a stipple shader), undecided sketch lines dotted and decided ones solid. Buttons are black; magenta appears only on selected lines.

## Architecture

| Part | Choice | Why |
|---|---|---|
| Geometry kernel | **Manifold** (`manifold-3d`, WASM, 0.6 MB / ~0.2 MB compressed) | Near-instant loading, very robust add/cut, typical rebuilds in 5–50 ms |
| Faces & edges | Own topology layer (`topo.js`) that groups the triangle mesh into faces and edges | Enables picking, sketch-on-face and chamfers on a mesh kernel |
| Shell | 2D slice-and-offset for parts with vertical walls (milliseconds); Manifold's 3D shrink as a slower fallback | Live editing stays fast |
| Kernel thread | Web Worker | The UI stays responsive during rebuilds |
| Sketch solver | Own small Levenberg–Marquardt solver + rank analysis (JS) | No dependency, gives DOF and over-constraint detection |
| 3D view | three.js | Shaded mesh + B-rep edges, orbit/pan/zoom |
| Sketch editor | SVG overlaid on an orthographic 3D view | Existing geometry shows as reference while sketching |
| Model format | Plain JSON: params + feature list | Readable, diffable, easy to grade |
| Storage | localStorage autosave + JSON file open/save | No account |

Picked edges and faces are remembered by their type, direction and *relative position on the body*, not by an internal ID. So when a student makes the part wider, the fillet and the face sketch follow it. If a picked edge really disappears, the step turns red and asks the student to pick it again. This sidesteps most of the "topological naming" breakage that confuses beginners in other CAD tools.

## Hosting

It is one static folder: `index.html`, `app.js`, `worker.js` and the `.wasm` file (under 1.5 MB in total). It runs from GitHub Pages (live at everaertjan.github.io/plato-cad once Pages is switched on), claude.ai, a school web server or any static server. Inside claude.ai the STL arrives in a `.zip`, because the viewer only allows certain file types; hosted elsewhere it downloads directly.

## Engine decision (v0.2)

The first prototype used OpenCascade (exact B-rep, about 7 MB compressed). It was replaced by Manifold for near-instant loading. What changed:

- **3D fillets were dropped.** Rounded vertical corners (the most common case) are now done in 2D on the Extrude/Box. Chamfers stay.
- **STEP export was dropped for now.** The `.json` project carries the design intent instead. If STEP is wanted later, OpenCascade can be loaded only at export time.

## Roadmap

- **v0.1 (this prototype):** everything above.
- **v0.2:** arcs and tangent constraints, mirror and linear/circular patterns, project edges into a sketch.
- **v0.3:** guided lessons (a box with a lid, a phone stand, a cable clip), with a check that the sketch is fully defined before moving on.
- **v0.4:** text emboss/engrave, a print-check (thin walls, overhang preview).
- **Teacher extras:** assignment starter files (a .json with parameters and a half-done sketch) and a read-only view of the history for grading.
