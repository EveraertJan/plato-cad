// Offline cache: the geometry engine (23 MB) is downloaded once, then Plato opens instantly, even without internet.
const VERSION = 'plato-occ-1';
const ENGINE = 'plato-engine-occ-7.7'; // the engine changes rarely: its own cache survives app updates
self.addEventListener('install', (e) => { self.skipWaiting(); e.waitUntil(caches.open(VERSION).then((c) => c.addAll(['./', 'app.js', 'worker.js']).catch(() => {}))); });
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== VERSION && k !== ENGINE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  if (url.pathname.endsWith('/kernel.wasm')) { // cache first
    e.respondWith(caches.open(ENGINE).then(async (c) => { const hit = await c.match(e.request); if (hit) return hit; const res = await fetch(e.request); if (res.ok) c.put(e.request, res.clone()); return res; }));
    return;
  }
  // app files: newest from the network when online, cached copy when offline
  e.respondWith(caches.open(VERSION).then(async (c) => {
    try { const res = await fetch(e.request, { cache: 'no-cache' }); if (res.ok) c.put(e.request, res.clone()); return res; }
    catch { const hit = await c.match(e.request, { ignoreSearch: true }); if (hit) return hit; throw new Error('offline'); }
  }));
});
