/* PaySphere production Service Worker (customer & staff builds)
 * Strategy:
 *   - /api/*, Authorization requests, non-GET, cross-origin: ALWAYS network-only (never cache financial data)
 *   - HTML navigations & /manifest*.json: network-first -> cached /index.html -> /offline.html
 *   - Immutable hashed Vite bundles (/assets/*): cache-first (with bounded cache size)
 *   - Other same-origin static files (icons, svg, png, css, js): stale-while-revalidate
 */

const CACHE_VERSION = 'v3';
const CACHE_PREFIX = 'paysphere-';
const SHELL_CACHE = `${CACHE_PREFIX}shell-${CACHE_VERSION}`;
const ASSET_CACHE = `${CACHE_PREFIX}assets-${CACHE_VERSION}`;
const ACTIVE_CACHES = new Set([SHELL_CACHE, ASSET_CACHE]);
const MAX_ASSET_ENTRIES = 80;

const PRECACHE_URLS = ['/', '/index.html', '/offline.html', '/manifest.json'];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(SHELL_CACHE).then(async (cache) => {
      // Cache each shell file individually so one missing optional path never aborts install
      await Promise.all(
        PRECACHE_URLS.map((url) =>
          cache.add(new Request(url, { cache: 'reload' })).catch(() => undefined),
        ),
      );
    }),
  );
  // Wait for explicit SKIP_WAITING message so active payments/PIN entry are not interrupted
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(
        keys
          .filter((key) => key.startsWith(CACHE_PREFIX) && !ACTIVE_CACHES.has(key))
          .map((key) => caches.delete(key)),
      );
      await self.clients.claim();
    })(),
  );
});

self.addEventListener('message', (event) => {
  if (event.data?.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

async function trimCache(cacheName, maxEntries) {
  const cache = await caches.open(cacheName);
  const keys = await cache.keys();
  if (keys.length <= maxEntries) return;
  const excess = keys.slice(0, keys.length - maxEntries);
  await Promise.all(excess.map((req) => cache.delete(req)));
}

function isCacheableResponse(response) {
  return Boolean(response && response.ok && response.type === 'basic');
}

async function networkFirstNavigation(request) {
  try {
    const response = await fetch(request);
    if (isCacheableResponse(response)) {
      const cache = await caches.open(SHELL_CACHE);
      // Keep the latest SPA entry fresh for offline launches
      cache.put('/index.html', response.clone()).catch(() => undefined);
    }
    return response;
  } catch {
    const shell = await caches.open(SHELL_CACHE);
    const cachedIndex = await shell.match('/index.html');
    if (cachedIndex) return cachedIndex;
    const offline = await shell.match('/offline.html');
    if (offline) return offline;
    return new Response('Offline — reconnect to use PaySphere.', {
      status: 503,
      headers: { 'Content-Type': 'text/plain; charset=utf-8' },
    });
  }
}

async function networkFirstManifest(request) {
  try {
    const response = await fetch(request);
    if (isCacheableResponse(response)) {
      const cache = await caches.open(SHELL_CACHE);
      cache.put(request, response.clone()).catch(() => undefined);
    }
    return response;
  } catch {
    const cached = await caches.match(request);
    return cached || new Response('{}', { status: 503, headers: { 'Content-Type': 'application/json' } });
  }
}

async function cacheFirstAsset(request) {
  const cached = await caches.match(request);
  if (cached) return cached;
  const response = await fetch(request);
  if (isCacheableResponse(response)) {
    const cache = await caches.open(ASSET_CACHE);
    await cache.put(request, response.clone());
    trimCache(ASSET_CACHE, MAX_ASSET_ENTRIES).catch(() => undefined);
  }
  return response;
}

async function staleWhileRevalidate(request) {
  const cache = await caches.open(ASSET_CACHE);
  const cached = await cache.match(request);
  const networkPromise = fetch(request)
    .then((response) => {
      if (isCacheableResponse(response)) {
        cache.put(request, response.clone()).then(() => trimCache(ASSET_CACHE, MAX_ASSET_ENTRIES)).catch(() => undefined);
      }
      return response;
    })
    .catch(() => cached);
  return cached || networkPromise;
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  // Strictly skip cross-origin requests, APIs, live version checks, SSE streams, and authenticated fetches
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/')) return;
  if (url.pathname === '/version.json') return;
  if (request.headers.has('Authorization')) return;
  if (request.headers.get('Accept')?.includes('text/event-stream')) return;

  if (request.mode === 'navigate') {
    event.respondWith(networkFirstNavigation(request));
    return;
  }

  if (/^\/manifest.*\.json$|^\/manifest.*\.webmanifest$/.test(url.pathname)) {
    event.respondWith(networkFirstManifest(request));
    return;
  }

  if (url.pathname.startsWith('/assets/')) {
    event.respondWith(cacheFirstAsset(request));
    return;
  }

  event.respondWith(staleWhileRevalidate(request));
});
