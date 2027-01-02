// The service worker's pure decision logic (spec §8.5, phase-3 plan): cache
// naming, which caches are ours to delete, and what strategy a fetch gets.
// Browser-pure — no node:* imports; the wiring edge client/src/sw.js imports
// this module and eslint enforces the boundary for client/src/**. The
// build-side hash and precache computation lives in client/build.ts (Node
// side), not here.
//
// Fetch strategies (phase-3 plan): navigations get the cached shell
// immediately with a background revalidate; hashed /assets/ files and
// precached root files are cache-first with a network fallback; /api/*,
// /version and /health go straight to the network, never cached; anything
// else is network-only.

export const CACHE_PREFIX = 'rm5k-'

export const cacheName = (buildHash: string): string => CACHE_PREFIX + buildHash

export const isAppCache = (name: string): boolean =>
  name.startsWith(CACHE_PREFIX)

// Activate deletes only our own stale caches: the origin may host other apps,
// whose caches must survive (spike carry-forward).
export const staleAppCaches = (
  names: readonly string[],
  current: string,
): string[] => names.filter((name) => isAppCache(name) && name !== current)

// The one message type the worker acts on. Install never calls skipWaiting
// (an optional update must not interrupt a mid-edit session); only the update
// banner's Reload button and the 426 force-update path send this.
export const SKIP_WAITING = 'SKIP_WAITING'

// A precache entry as the build injects it (Task 3.2): root-relative, forward
// slashes, segments of safe characters. Every path the build derives from the
// dist listing is validated against this before it is injected.
export const PRECACHE_PATH_PATTERN =
  /^\/[A-Za-z0-9._~-]+(?:\/[A-Za-z0-9._~-]+)*$/

export const isPrecachePath = (path: string): boolean => {
  if (!PRECACHE_PATH_PATTERN.test(path)) return false
  // No dot segments: neither '..' nor '.' — a '.' segment is not a distinct
  // name, and a precache entry must name one exact file.
  const segments = path.split('/')
  return !segments.includes('..') && !segments.includes('.')
}

export type FetchClass =
  | 'navigation'
  | 'hashed-asset'
  | 'network-only'
  | 'precached-root'

// esbuild's "[name]-[hash]", mirroring server/src/http/static.ts's
// HASHED_NAME: the name changes whenever the content does, so a year of
// immutability is safe. Exported because the build side (client/build.ts) asks
// the same question when deciding which precache entries already encode their
// content in their name.
const HASHED_NAME = /-[A-Z0-9]{8}\.[a-z0-9.]+$/

export const isHashedAsset = (pathname: string): boolean =>
  pathname.startsWith('/assets/') &&
  HASHED_NAME.test(pathname.slice(pathname.lastIndexOf('/') + 1))

// Never cached, whatever the request mode: API data (SSE included) and the
// server's version and health endpoints must come straight from the network.
const isNeverCached = (pathname: string): boolean =>
  pathname === '/api' ||
  pathname.startsWith('/api/') ||
  pathname === '/version' ||
  pathname === '/health'

// A precached root file: one segment with an extension — the manifest, the
// icons, the favicon. The shell and the worker itself are excluded: the shell
// is served through the navigation strategy (with its background revalidate),
// and sw.js must always come from the network so an update is never served
// stale.
const ROOT_FILE = /^\/[A-Za-z0-9_-]+(?:\.[A-Za-z0-9]+)+$/
const NOT_PRECACHED_ROOT: ReadonlySet<string> = new Set([
  '/index.html',
  '/sw.js',
])

// A full URL, a URL instance, or a bare root-relative pathname.
const pathnameOf = (url: string | URL): string => {
  if (url instanceof URL) return url.pathname
  if (url.startsWith('/')) return url.split(/[?#]/, 1)[0] ?? '/'
  return new URL(url).pathname
}

export const classifyFetch = (url: string | URL, mode: string): FetchClass => {
  const pathname = pathnameOf(url)
  if (isNeverCached(pathname)) return 'network-only'
  // The file classes before the navigate branch (final review, Minor): the
  // server's dot-rule (server/src/http/static.ts) treats a last segment with
  // a dot as a file, so a top-level navigation to a dot-file — an icon, the
  // manifest, a hashed asset — must get the file strategy, not the cached
  // app shell. Client routes have no dot in their last segment, so they
  // still classify as navigations.
  if (isHashedAsset(pathname)) return 'hashed-asset'
  if (ROOT_FILE.test(pathname) && !NOT_PRECACHED_ROOT.has(pathname)) {
    return 'precached-root'
  }
  if (mode === 'navigate') return 'navigation'
  return 'network-only'
}
