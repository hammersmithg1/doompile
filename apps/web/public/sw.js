const CACHE = 'doompile-v2.2-notebook-shell';
const shell = ['/doompile', '/', '/icon.svg', '/manifest.webmanifest', '/brand/app-192.png', '/brand/app-512.png'];
const asset = pathname => pathname.startsWith('/_next/static/') || pathname.startsWith('/brand/') || pathname === '/icon.svg' || pathname === '/manifest.webmanifest';
self.addEventListener('install', event => {
  event.waitUntil(caches.open(CACHE).then(cache => cache.addAll(shell)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', event => {
  event.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(key => key.startsWith('doompile-') && key !== CACHE).map(key => caches.delete(key)))).then(() => self.clients.claim()));
});
// Registration happens after the shared application has loaded. Seed assets
// already fetched by that tab, so its first offline reload has all JS chunks.
self.addEventListener('message', event => {
  if (event.data?.type !== 'CACHE_SHELL_ASSETS' || !Array.isArray(event.data.urls)) return;
  event.waitUntil(caches.open(CACHE).then(cache => Promise.all(event.data.urls.filter(value => {
    try { const url = new URL(value); return url.origin === self.location.origin && asset(url.pathname); } catch { return false; }
  }).map(url => cache.add(url).catch(() => {})))));
});
self.addEventListener('fetch', event => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET' || url.origin !== self.location.origin) return;
  // Account state, OAuth, approval pages and API bodies are never cached.
  if (url.pathname.startsWith('/api/') || url.pathname === '/connect' || url.pathname === '/admin') return;
  if (event.request.mode === 'navigate' && (url.pathname === '/' || url.pathname === '/doompile' || /^\/notes\/[0-9a-f-]{36}$/i.test(url.pathname))) {
    event.respondWith(fetch(event.request).then(async response => {
      if (response.ok && response.headers.get('content-type')?.includes('text/html') && (url.pathname === '/' || url.pathname === '/doompile')) {
        const cache = await caches.open(CACHE);
        await cache.put('/doompile', response.clone());
      }
      return response;
    }).catch(async () => (await caches.match('/doompile')) || Response.error()));
    return;
  }
  if (asset(url.pathname)) {
    // Dev chunk paths can keep their URL while their contents change. Prefer
    // current bytes online; cached assets remain the fallback for offline use.
    event.respondWith(fetch(event.request).then(async response => {
      if (response.ok) { const cache = await caches.open(CACHE); await cache.put(event.request, response.clone()); }
      return response;
    }).catch(async () => {
      const cache = await caches.open(CACHE);
      // Next dev appends a render timestamp; production build hashes remain in
      // the pathname and still have to match exactly for an offline fallback.
      return (await cache.match(event.request, { ignoreSearch: url.pathname.startsWith('/_next/static/') })) || Response.error();
    }));
  }
});
