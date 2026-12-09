import * as esbuild from 'esbuild';
import { copyFileSync } from 'node:fs';
const common = { bundle: true, format: 'esm', platform: 'browser', target: 'es2020', minify: true, legalComments: 'none', logLevel: 'warning', external: ['fs', 'path', 'module', 'url', 'worker_threads', 'crypto', 'node:*'] };
await esbuild.build({ ...common, entryPoints: ['src/main.js'], outfile: 'web/app.js' });
await esbuild.build({ ...common, entryPoints: ['src/worker.js'], outfile: 'web/worker.js' });
copyFileSync('node_modules/manifold-3d/manifold.wasm', 'web/kernel.wasm');
