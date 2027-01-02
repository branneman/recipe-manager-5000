/* global self, caches, clients, fetch, URL, __RM5K_PRECACHE__, __RM5K_BUILD_HASH__ */
import {
  SKIP_WAITING,
  cacheName,
  classifyFetch,
  staleAppCaches,
} from './sw-core.ts'

// The service worker's wiring edge (spec §8.5): the thinnest possible layer
// over the pure decision logic in sw-core.ts. esbuild bundles this file in a
// second pass (client/build.ts, Task 3.2) as a classic worker (iife) at the
// dist root, with __RM5K_PRECACHE__ and __RM5K_BUILD_HASH__ injected via
// define; client/src/sw.test.ts bundles it the same way with test constants
// and drives it through stubbed SW globals. No dev fallbacks: the defines are
// always injected.
//
// Strategies (phase-3 plan): navigations get the cached /index.html
// immediately with a background revalidate; hashed /assets/ files and
// precached root files are cache-first with a network fallback; /api/*,
// /version and /health go straight to the network, never cached. Install
// never calls skipWaiting — an optional update must not interrupt a mid-edit
// session; only the SKIP_WAITING message (the update banner's Reload button
// and the 426 force-update path) activates a waiting worker.

const PRECACHE = __RM5K_PRECACHE__
const CACHE = cacheName(__RM5K_BUILD_HASH__)
const SHELL = '/index.html'

self.addEventListener('install', (event) => {
  // No skipWaiting here, by design (see the header).
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(PRECACHE)))
})

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      // Only rm5k--prefixed caches are ours to delete: the origin may host
      // other apps, whose caches must survive.
      const stale = staleAppCaches(await caches.keys(), CACHE)
      await Promise.all(stale.map((name) => caches.delete(name)))
      await clients.claim()
    })(),
  )
})

self.addEventListener('fetch', (event) => {
  const request = event.request
  if (request.method !== 'GET') return
  const url = new URL(request.url)
  if (url.origin !== self.location.origin) return

  switch (classifyFetch(url, request.mode)) {
    case 'navigation': {
      const cachePromise = caches.open(CACHE)
      // The cached shell immediately; the network is never waited on.
      event.respondWith(
        (async () => {
          const cache = await cachePromise
          const cached = await cache.match(SHELL)
          return cached ?? fetch(request)
        })(),
      )
      // Background revalidate: the shell updates underneath the reader, and
      // the next cold start picks the new copy up. Called synchronously, so
      // the event stays extendable.
      event.waitUntil(
        (async () => {
          const cache = await cachePromise
          const response = await fetch(SHELL)
          if (response.ok) await cache.put(SHELL, response)
        })(),
      )
      return
    }
    case 'hashed-asset':
    case 'precached-root': {
      event.respondWith(
        (async () => {
          const cache = await caches.open(CACHE)
          return (await cache.match(url.pathname)) ?? fetch(request)
        })(),
      )
      return
    }
    case 'network-only': {
      event.respondWith(fetch(request))
      return
    }
  }
})

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === SKIP_WAITING) self.skipWaiting()
})
