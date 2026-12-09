# Plato: parametric CAD for students

Plato is a browser-only CAD tool. Students sketch, constrain, extrude, shell and chamfer parts, then export STL files. It needs no account and no server code.

## Run or host it

The `web/` folder is the complete app: `index.html`, `app.js`, `worker.js` and `kernel.wasm`. Put it on any static host, such as GitHub Pages, Netlify or a school web server. To try it locally:

    cd web && python3 -m http.server 8000   # then open http://localhost:8000

It has to be served over http(s). Opening `index.html` straight from disk does not work, because the browser blocks the worker and the WASM file there.

## Develop

    npm install
    node build.mjs        # bundles src/ into web/app.js and web/worker.js, copies the Manifold WASM to web/kernel.wasm

| File | What it does |
|---|---|
| `src/main.js` | App shell: history, parameters, properties, levels, files |
| `src/sketch.js` | 2D sketch editor (SVG) |
| `src/solver.js` | Constraint solver, degrees-of-freedom analysis, profile/region finding |
| `src/worker.js` | Rebuilds the feature history with Manifold in a Web Worker: extrude, booleans, shell, chamfer, STL export |
| `src/topo.js` | Turns the triangle mesh back into faces and edges, for picking, sketch-on-face and chamfers |
| `src/match.js` | Finds picked edges and faces again after the model changes |
| `src/viewer.js` | three.js 3D view |
| `src/lessons.js` | Guided lessons; each step has an automatic check |
| `src/expr.js` | Safe expression evaluator for parameters (`width/2 + wall`) |

Projects are plain JSON (`params` + `features`), so they work well as assignment starter files.
