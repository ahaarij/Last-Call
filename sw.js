// Last Call service worker: app shell, map library + UAE dataset available offline.
// (Map tiles and fonts live in the data-tiles* caches, managed by app.js; they survive app updates.)
// VERSION is stamped by ./deploy.sh from a fingerprint of the files — no need to edit it.
const VERSION = 'lastcall-3352a9fc58';
const SHELL = [
  './', 'index.html', 'styles.css', 'app.js', 'vendor/magvar.js', 'data/uae.json',
  'manifest.webmanifest', 'icons/icon-192.png', 'icons/icon-512.png', 'icons/maskable-512.png',
  'icons/apple-touch-icon.png', 'icons/favicon.png', 'vendor/maplibre/maplibre-gl.js', 'vendor/maplibre/maplibre-gl.css',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith('lastcall-') && k !== VERSION).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

// Same-origin GETs: serve from cache instantly, refresh the cache in the background.
// Everything else (map lookups) goes straight to the network.
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== self.location.origin) return;
  e.respondWith(
    caches.open(VERSION).then(async (cache) => {
      const key = e.request.mode === 'navigate' ? 'index.html' : e.request;
      const cached = await cache.match(key, { ignoreSearch: true });
      const network = fetch(e.request)
        .then((res) => { if (res.ok && res.type === 'basic') cache.put(key, res.clone()); return res; })
        .catch(() => cached);
      return cached || network;
    })
  );
});
