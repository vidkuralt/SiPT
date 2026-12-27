// App shell cache. Serves the saved copy at once and refreshes it in the background,
// so a new release shows up on the next visit. Live data is never cached here (see js/api.js).
const CACHE = 'sipt-shell-v2';
const SHELL = [
  './', 'css/app.css', 'js/app.js', 'js/api.js', 'js/map.js', 'js/combo.js', 'js/util.js', 'js/i18n.js', 'manifest.webmanifest',
  'vendor/leaflet/leaflet.js', 'vendor/leaflet/leaflet.css', 'icons/icon.svg', 'icons/icon-192.png',
  'fonts/barlow-latin-400-normal.woff2', 'fonts/barlow-latin-ext-400-normal.woff2',
  'fonts/barlow-latin-600-normal.woff2', 'fonts/barlow-latin-ext-600-normal.woff2',
  'fonts/barlow-semi-condensed-latin-600-normal.woff2', 'fonts/barlow-semi-condensed-latin-ext-600-normal.woff2',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  // Other apps on the same github.io origin share this cache storage, so only remove our own.
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k.startsWith('sipt-shell-') && k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const { request } = e;
  if (request.method !== 'GET' || !request.url.startsWith(self.registration.scope)) return;
  const key = request.mode === 'navigate' ? './' : request;
  e.respondWith(caches.open(CACHE).then(async (cache) => {
    const saved = await cache.match(key);
    const fresh = fetch(request, { cache: 'no-cache' }).then((res) => { if (res.ok) cache.put(key, res.clone()); return res; });
    if (!saved) return fresh;
    e.waitUntil(fresh.catch(() => {}));
    return saved;
  }));
});
