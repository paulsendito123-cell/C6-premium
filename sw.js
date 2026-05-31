/* ═══════════════════════════════════════════════════════════════
   C6 PREMIUM SIMULATOR — Service Worker
   Version: 2.0.0
   Strategy: Cache-First for app shell, Network-First for updates
   ═══════════════════════════════════════════════════════════════ */

const CACHE_NAME      = 'c6-premium-v2.0.0';
const FALLBACK_PAGE   = './index.html';

/* All assets to pre-cache on install */
const PRECACHE_ASSETS = [
  './index.html',
  './manifest.json',
  './icons/icon-72.png',
  './icons/icon-96.png',
  './icons/icon-128.png',
  './icons/icon-144.png',
  './icons/icon-152.png',
  './icons/icon-192.png',
  './icons/icon-384.png',
  './icons/icon-512.png'
];

/* Google Fonts to cache when first fetched */
const FONT_CACHE_NAME = 'c6-fonts-v1';
const FONT_ORIGINS    = ['https://fonts.googleapis.com', 'https://fonts.gstatic.com'];

/* ── INSTALL ───────────────────────────────────────────────────── */
self.addEventListener('install', event => {
  console.log('[SW] Installing', CACHE_NAME);
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then(cache => {
        console.log('[SW] Pre-caching app shell');
        /* Use individual adds so one failure doesn't break everything */
        return Promise.allSettled(
          PRECACHE_ASSETS.map(url =>
            cache.add(url).catch(err =>
              console.warn('[SW] Failed to pre-cache:', url, err)
            )
          )
        );
      })
      .then(() => {
        console.log('[SW] Install complete — skipping waiting');
        return self.skipWaiting(); /* Activate immediately */
      })
  );
});

/* ── ACTIVATE ──────────────────────────────────────────────────── */
self.addEventListener('activate', event => {
  console.log('[SW] Activating', CACHE_NAME);
  event.waitUntil(
    caches.keys()
      .then(cacheNames => {
        return Promise.all(
          cacheNames
            .filter(name =>
              name !== CACHE_NAME &&
              name !== FONT_CACHE_NAME &&
              (name.startsWith('c6-premium-') || name.startsWith('c6-fonts-'))
            )
            .map(name => {
              console.log('[SW] Deleting old cache:', name);
              return caches.delete(name);
            })
        );
      })
      .then(() => {
        console.log('[SW] Claiming all clients');
        return self.clients.claim();
      })
  );
});

/* ── FETCH ─────────────────────────────────────────────────────── */
self.addEventListener('fetch', event => {
  const { request } = event;
  const url = new URL(request.url);

  /* Skip non-GET and browser-extension requests */
  if (request.method !== 'GET') return;
  if (!['http:', 'https:'].includes(url.protocol)) return;

  /* ── Google Fonts: Cache-First with font-specific cache ── */
  if (FONT_ORIGINS.some(origin => request.url.startsWith(origin))) {
    event.respondWith(fontStrategy(request));
    return;
  }

  /* ── Main app HTML: Network-First (enables update detection) ── */
  if (
    url.pathname.endsWith('.html') ||
    url.pathname === '/' ||
    url.pathname.endsWith('/')
  ) {
    event.respondWith(networkFirstStrategy(request));
    return;
  }

  /* ── Everything else: Cache-First (JS, CSS, icons, images) ── */
  event.respondWith(cacheFirstStrategy(request));
});

/* ── STRATEGIES ────────────────────────────────────────────────── */

/* Cache-First: serve from cache, fallback to network then cache result */
async function cacheFirstStrategy(request) {
  const cached = await caches.match(request);
  if (cached) return cached;

  try {
    const response = await fetch(request);
    if (response && response.status === 200 && response.type !== 'opaque') {
      const cache = await caches.open(CACHE_NAME);
      cache.put(request, response.clone());
    }
    return response;
  } catch (err) {
    console.warn('[SW] Cache-first fetch failed:', request.url, err);
    /* Return offline fallback for navigations */
    if (request.mode === 'navigate') {
      const fallback = await caches.match(FALLBACK_PAGE);
      if (fallback) return fallback;
    }
    return new Response('Offline — resource not cached', { status: 503 });
  }
}

/* Network-First: try network, cache on success, fallback to cache */
async function networkFirstStrategy(request) {
  const cache = await caches.open(CACHE_NAME);

  try {
    const response = await fetch(request);
    if (response && response.status === 200) {
      /* Check if the new response differs from cached (update detection) */
      const cached = await cache.match(request);
      if (cached) {
        /* Compare ETag or Last-Modified headers */
        const newEtag    = response.headers.get('ETag');
        const cachedEtag = cached.headers.get('ETag');
        const newMod     = response.headers.get('Last-Modified');
        const cachedMod  = cached.headers.get('Last-Modified');

        const hasUpdate =
          (newEtag && cachedEtag && newEtag !== cachedEtag) ||
          (newMod  && cachedMod  && newMod  !== cachedMod);

        if (hasUpdate) {
          console.log('[SW] New version detected — notifying clients');
          cache.put(request, response.clone());
          notifyClients({ type: 'UPDATE_AVAILABLE' });
        } else {
          cache.put(request, response.clone());
        }
      } else {
        cache.put(request, response.clone());
      }
    }
    return response;
  } catch (err) {
    console.log('[SW] Network failed — serving from cache:', request.url);
    const cached = await cache.match(request);
    if (cached) return cached;
    /* Final fallback */
    const fallback = await cache.match(FALLBACK_PAGE);
    return fallback || new Response('Offline', { status: 503 });
  }
}

/* Font strategy: long-lived cache for Google Fonts */
async function fontStrategy(request) {
  const cache  = await caches.open(FONT_CACHE_NAME);
  const cached = await cache.match(request);
  if (cached) return cached;

  try {
    const response = await fetch(request);
    if (response && response.status === 200) {
      cache.put(request, response.clone());
    }
    return response;
  } catch (err) {
    console.warn('[SW] Font fetch failed (offline mode):', err);
    return new Response('', { status: 503 });
  }
}

/* ── NOTIFY CLIENTS ────────────────────────────────────────────── */
function notifyClients(message) {
  self.clients.matchAll({ includeUncontrolled: true, type: 'window' })
    .then(clients => {
      clients.forEach(client => client.postMessage(message));
    });
}

/* ── MESSAGE HANDLER ───────────────────────────────────────────── */
self.addEventListener('message', event => {
  if (!event.data) return;

  switch (event.data.type) {
    /* Client requests immediate SW update */
    case 'SKIP_WAITING':
      console.log('[SW] Client requested SKIP_WAITING');
      self.skipWaiting();
      break;

    /* Client wants to know current cache version */
    case 'GET_VERSION':
      event.source.postMessage({
        type: 'VERSION',
        version: CACHE_NAME
      });
      break;

    /* Client requests cache to be cleared (factory reset) */
    case 'CLEAR_CACHE':
      caches.keys()
        .then(keys => Promise.all(keys.map(k => caches.delete(k))))
        .then(() => {
          console.log('[SW] All caches cleared');
          event.source.postMessage({ type: 'CACHE_CLEARED' });
        });
      break;

    default:
      console.log('[SW] Unknown message:', event.data.type);
  }
});

console.log('[SW] C6 Premium Service Worker loaded —', CACHE_NAME);
