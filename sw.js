/**
 * sw.js (V6.0): lets QuantLens open offline, with the last snapshot this device loaded.
 *
 * Network first, always: online, every file comes from the server exactly as before, so the
 * snapshot is never older than the site's. Each successful same-origin GET is also kept in one
 * cache; when the network fails, the cached copy is served instead, and the page's own age
 * labels say how old that snapshot is.
 *
 * Only this site's own public files are kept (the page, its scripts and styles, and data/*.json).
 * Requests to other origins (the live Binance prices, the hourly news file, the alert log on
 * raw.githubusercontent.com) are never cached or touched. Nothing the visitor types is stored:
 * the site has no such thing to store.
 *
 * After the first load the page posts the list of files it used, so they are cached at once and
 * the very next visit works offline. A new version of this file replaces the cache.
 */

const CACHE = 'quantlens-v6.0';
const CORE = ['./', './index.html', './manifest.webmanifest', './data/market_snapshot.json', './data/bot_context.json', './data/alerts.json'];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(CORE)).catch(() => undefined).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys.filter((key) => key.startsWith('quantlens-') && key !== CACHE).map((key) => caches.delete(key))))
    .then(() => self.clients.claim()));
});

function cacheable(request, response) {
  return request.method === 'GET' && new URL(request.url).origin === self.location.origin
    && response && response.ok && response.type === 'basic';
}

/** The cache key: the URL without its query, so ?view=news and ?t=AMD share the cached page. */
function keyOf(request) {
  const url = new URL(request.url);
  url.search = '';
  url.hash = '';
  return url.href;
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET' || new URL(request.url).origin !== self.location.origin) return;
  event.respondWith((async () => {
    try {
      const response = await fetch(request);
      if (cacheable(request, response)) {
        const copy = response.clone();
        event.waitUntil(caches.open(CACHE).then((cache) => cache.put(keyOf(request), copy)).catch(() => undefined));
      }
      return response;
    } catch (error) {
      const cached = await caches.match(keyOf(request));
      if (cached) return cached;
      if (request.mode === 'navigate') {
        const page = await caches.match(new URL('./index.html', self.location.href).href);
        if (page) return page;
      }
      throw error;
    }
  })());
});

// The page sends the same-origin files it loaded, so the next visit can open offline.
self.addEventListener('message', (event) => {
  const data = event.data;
  if (!data || data.type !== 'cache-urls' || !Array.isArray(data.urls)) return;
  const urls = data.urls.filter((url) => {
    try {
      return typeof url === 'string' && new URL(url).origin === self.location.origin;
    } catch {
      return false;
    }
  }).slice(0, 400);
  event.waitUntil(caches.open(CACHE).then(async (cache) => {
    for (const url of urls) {
      try {
        const response = await fetch(url, { cache: 'no-cache' });
        if (response.ok && response.type === 'basic') await cache.put(keyOf(new Request(url)), response);
      } catch {
        // offline or gone: the next online visit fills it in
      }
    }
  }));
});
