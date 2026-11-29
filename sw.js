const CACHE_NAME = 'physfac-pwa-v3';
const MEDIA_CACHE = 'physfac-media-v1';
const MAX_MEDIA_CACHE_ITEMS = 50;
const APP_SHELL = ['./', './index.html', './manifest.json'];
const CDN_ASSETS = [
  'https://cdn.tailwindcss.com',
  'https://unpkg.com/lucide@0.469.0/dist/umd/lucide.min.js'
];

self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(CACHE_NAME).then(async cache => {
      await Promise.allSettled(APP_SHELL.map(url => cache.add(url)));
      await Promise.allSettled(CDN_ASSETS.map(async url => {
        try {
          const res = await fetch(url, { mode: 'no-cors', redirect: 'follow' });
          if (res) await cache.put(url, res);
        } catch (e) {}
      }));
    }).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys().then(keys => Promise.all(
      keys.filter(k => k !== CACHE_NAME && k !== MEDIA_CACHE).map(k => caches.delete(k))
    )).then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', event => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);

  // Cache-First (FIFO max 50) ONLY for /api/media?id=... so opened HW photos/files work offline
  if (url.pathname === '/api/media' && url.searchParams.has('id') && url.searchParams.has('sig')) {
    event.respondWith((async () => {
      const mCache = await caches.open(MEDIA_CACHE);
      const cached = await mCache.match(req);
      if (cached) return cached;
      try {
        const res = await fetch(req);
        if (res && res.status === 200) {
          const keys = await mCache.keys();
          if (keys.length >= MAX_MEDIA_CACHE_ITEMS) {
            await mCache.delete(keys[0]);
          }
          await mCache.put(req, res.clone());
        }
        return res;
      } catch (e) {
        return new Response('Offline', { status: 503 });
      }
    })());
    return;
  }

  // Never cache Supabase REST API, other Cloudflare Worker /api/* calls, or authenticated requests
  if (
    url.hostname.includes('supabase.co') ||
    url.hostname.includes('workers.dev') ||
    url.pathname.startsWith('/api/') ||
    req.headers.has('Authorization') ||
    req.headers.has('X-Telegram-Init-Data')
  ) {
    return;
  }

  // Navigation / index.html: Network-First (2.5s timeout) with instant offline cache fallback
  if (req.mode === 'navigate' || url.pathname.endsWith('/') || url.pathname.endsWith('/index.html')) {
    event.respondWith((async () => {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 2500);
      try {
        const res = await fetch(req, { signal: ctrl.signal });
        clearTimeout(timer);
        if (res && res.ok) {
          const copy = res.clone();
          caches.open(CACHE_NAME).then(c => c.put('./index.html', copy));
        }
        return res;
      } catch (e) {
        clearTimeout(timer);
        return (await caches.match(req, { ignoreSearch: true })) ||
          (await caches.match('./index.html', { ignoreSearch: true })) ||
          (await caches.match('./', { ignoreSearch: true }));
      }
    })());
    return;
  }

  // Static assets / CDN scripts: Cache-First with background update
  event.respondWith(
    caches.match(req, { ignoreSearch: true }).then(cached => {
      const networkFetch = fetch(req).then(res => {
        if (res && (res.ok || res.type === 'opaque')) {
          const copy = res.clone();
          caches.open(CACHE_NAME).then(c => c.put(req, copy));
        }
        return res;
      }).catch(() => cached);
      return cached || networkFetch;
    })
  );
});
