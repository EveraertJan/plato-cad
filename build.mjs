import * as esbuild from 'esbuild';
import { copyFileSync } from 'node:fs';
// The app is served from the repository root: index.html, app.js, worker.js and kernel.wasm.
const common = { bundle: true, format: 'esm', platform: 'browser', target: 'es2020', minify: true, legalComments: 'none', logLevel: 'warning', external: ['fs', 'path', 'module', 'url', 'worker_threads', 'crypto', 'node:*'] };
await esbuild.build({ ...common, entryPoints: ['src/main.js'], outfile: 'app.js' });
await esbuild.build({ ...common, entryPoints: ['src/worker.js'], outfile: 'worker.js' });
copyFileSync('node_modules/replicad-opencascadejs/dist/replicad_single.wasm', 'kernel.wasm');
copyFileSync('src/sw.js', 'sw.js');
