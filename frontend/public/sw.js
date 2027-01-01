/* AmarDokan360 offline app shell.
   Network-first for same-origin GET pages/assets, cache fallback so
   refresh / browser reopen / PC restart with no internet still opens
   POS + Settings > Sync Failed. /api/ is NEVER cached: money data
   only syncs through the IndexedDB queue + server client_uuid check. */
const CACHE = 'amardokan360-shell-v1';
const SHELL = ['/', '/index.html', '/config.js', '/api-client.js'];
self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL))
    .catch(() => {}).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(
    keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== self.location.origin ||
      url.pathname.startsWith('/api/')) return;
  e.respondWith(fetch(e.request).then((res) => {
    if (res && res.ok) {
      const copy = res.clone();
      caches.open(CACHE).then((c) => c.put(e.request, copy)).catch(() => {});
      if (e.request.mode === 'navigate')
        caches.open(CACHE).then((c) => c.put('/index.html', res.clone()))
          .catch(() => {});
    }
    return res;
  }).catch(async () => {
    const hit = await caches.match(e.request, { ignoreSearch: true });
    if (hit) return hit;
    if (e.request.mode === 'navigate') {
      const shell = await caches.match('/index.html');
      if (shell) return shell;
    }
    throw new Error('offline');
  }));
});
