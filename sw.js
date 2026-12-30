// Last Call service worker: app shell, map library + UAE dataset available offline.
// (Map tiles and fonts live in the data-tiles* caches, managed by app.js; they survive app updates.)
// VERSION is stamped by ./deploy.sh from a fingerprint of the files — no need to edit it.
const VERSION = 'lastcall-3352a9fc58';
// The page is stored under './' only: hosts like Cloudflare Pages redirect /index.html → /, and Safari refuses to
// show a page that a service worker answers with a redirected response.
const SHELL = [
  './', 'styles.css', 'app.js', 'vendor/magvar.js', 'data/uae.json',
  'manifest.webmanifest', 'icons/icon-192.png', 'icons/icon-512.png', 'icons/maskable-512.png',
  'icons/apple-touch-icon.png', 'icons/favicon.png', 'vendor/maplibre/maplibre-gl.js', 'vendor/maplibre/maplibre-gl.css',
];
const PAGE = new URL('./', self.registration.scope).href;

// A response that came through a redirect can't be used to answer a navigation in Safari: copy it into a clean one.
async function clean(res) {
  if (!res || !res.redirected) return res;
  return new Response(await res.blob(), { status: res.status, statusText: res.statusText, headers: res.headers });
}

self.addEventListener('install', (e) => {
  e.waitUntil((async () => {
    const cache = await caches.open(VERSION);
    await Promise.all(SHELL.map(async (path) => {
      const res = await fetch(path, { cache: 'reload' });
      if (!res.ok) throw new Error(path + ' ' + res.status);
      await cache.put(new URL(path, self.registration.scope).href, await clean(res));
    }));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith('lastcall-') && k !== VERSION).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

// Same-origin GETs: serve from cache instantly, refresh the cache in the background.
// Every page navigation gets the app page. Everything else (map lookups) goes straight to the network.
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/')) return;   // live data (traffic routes): always the network
  const nav = e.request.mode === 'navigate';
  e.respondWith((async () => {
    const cache = await caches.open(VERSION);
    const key = nav ? PAGE : e.request;
    const cached = await cache.match(key, { ignoreSearch: true });
    const network = fetch(nav ? PAGE : e.request)
      .then(clean)
      .then((res) => { if (res.ok && res.type === 'basic') cache.put(key, res.clone()); return res; })
      .catch(() => cached);
    return cached || network;
  })());
});
