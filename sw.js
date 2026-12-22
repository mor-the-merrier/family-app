// Opens the app offline. Network first, so a new version arrives on the next load.
const CACHE = 'family-v7';
const FILES = ['./', 'index.html', 'css/style.css', 'js/app.js', 'js/store.js', 'js/types.js', 'js/cloud.js', 'js/voice.js', 'manifest.webmanifest', 'icons/icon-koalas-192.png'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  // Other apps on the same github.io address have caches too: delete only our own.
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith('family-') && k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET') return;
  // Firebase talks to its servers by itself; only its code and the font are cached.
  if (/\.googleapis\.com$/.test(new URL(e.request.url).hostname) && !e.request.url.includes('//fonts.')) return;
  const own = new URL(e.request.url).origin === location.origin;
  e.respondWith(
    fetch(e.request, own ? { cache: 'no-cache' } : undefined)
      .then((res) => {
        if (res.ok || res.type === 'opaque') {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put(e.request, copy));
        }
        return res;
      })
      .catch(async () => {
        const cache = await caches.open(CACHE);
        const hit = await cache.match(e.request);
        return hit || (e.request.mode === 'navigate' ? cache.match('./') : Response.error());
      })
  );
});
