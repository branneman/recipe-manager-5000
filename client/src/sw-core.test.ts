import {
  CACHE_PREFIX,
  PRECACHE_PATH_PATTERN,
  SKIP_WAITING,
  cacheName,
  classifyFetch,
  isAppCache,
  isPrecachePath,
  staleAppCaches,
} from './sw-core.ts'
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

// The service worker's pure decision logic (spec §8.5, phase-3 plan). These
// are the rules the wiring edge client/src/sw.js executes: which caches are
// ours, which are stale, and what strategy a fetch gets. Browser-pure, so
// tested directly in Node like every other pure module.

describe('cacheName()', () => {
  it('prefixes the build hash with the rm5k- cache prefix', () => {
    assert.equal(CACHE_PREFIX, 'rm5k-')
    assert.equal(cacheName('abc123'), 'rm5k-abc123')
  })
})

describe('isAppCache()', () => {
  it('matches only rm5k-prefixed cache names', () => {
    assert.equal(isAppCache('rm5k-x'), true)
    assert.equal(isAppCache('other-app'), false)
  })
})

describe('staleAppCaches()', () => {
  it('returns app-prefixed caches except the current one; foreign caches are untouched', () => {
    assert.deepEqual(
      staleAppCaches(['rm5k-a', 'rm5k-b', 'foreign'], 'rm5k-b'),
      ['rm5k-a'],
    )
  })

  it('returns nothing when only the current cache is present', () => {
    assert.deepEqual(staleAppCaches(['rm5k-b'], 'rm5k-b'), [])
  })
})

describe('classifyFetch()', () => {
  it('classifies a navigation as the app shell strategy', () => {
    assert.equal(classifyFetch('https://x/recipes', 'navigate'), 'navigation')
  })

  it('classifies a navigate-mode request to a dot-file as its file class (final review, Minor)', () => {
    // The server's dot-rule (server/src/http/static.ts) treats a last
    // segment with a dot as a file; the worker must agree, so a top-level
    // navigation to a dot-file gets the file strategy, not the cached app
    // shell. Client routes have no dot in their last segment, so they
    // still classify as navigations.
    assert.equal(
      classifyFetch('https://x/icon-192.png', 'navigate'),
      'precached-root',
    )
    assert.equal(
      classifyFetch('https://x/manifest.webmanifest', 'navigate'),
      'precached-root',
    )
    assert.equal(
      classifyFetch('https://x/assets/main-ABCD2345.js', 'navigate'),
      'hashed-asset',
    )
    assert.equal(
      classifyFetch('https://x/recipes/123', 'navigate'),
      'navigation',
    )
  })

  it('classifies a hashed file under /assets/ as a hashed asset', () => {
    assert.equal(
      classifyFetch('https://x/assets/main-ABCD2345.js', 'same-origin'),
      'hashed-asset',
    )
  })

  it('never caches /api/*, /version or /health, whatever the mode', () => {
    for (const path of ['/api/recipes', '/api/events', '/version', '/health']) {
      assert.equal(
        classifyFetch(`https://x${path}`, 'same-origin'),
        'network-only',
        path,
      )
      // A browser navigation to an API path must reach the server too:
      // "straight to network, never cached" is unconditional.
      assert.equal(
        classifyFetch(`https://x${path}`, 'navigate'),
        'network-only',
        `${path} as a navigation`,
      )
    }
  })

  it('classifies a precached root file (manifest, icons, favicon)', () => {
    assert.equal(
      classifyFetch('https://x/manifest.webmanifest', 'same-origin'),
      'precached-root',
    )
    assert.equal(
      classifyFetch('https://x/favicon.ico', 'same-origin'),
      'precached-root',
    )
  })

  it('does not treat the shell or the worker itself as a precached root file', () => {
    // The shell is served through the navigation strategy (with revalidate);
    // sw.js must always come from the network so an update is never stale.
    assert.equal(
      classifyFetch('https://x/index.html', 'same-origin'),
      'network-only',
    )
    assert.equal(
      classifyFetch('https://x/sw.js', 'same-origin'),
      'network-only',
    )
  })

  it('sends an unknown root path to the network', () => {
    assert.equal(
      classifyFetch('https://x/recipes', 'same-origin'),
      'network-only',
    )
    assert.equal(
      classifyFetch('https://x/unknown/deep/path', 'same-origin'),
      'network-only',
    )
  })

  it('accepts a pathname without an origin', () => {
    assert.equal(classifyFetch('/recipes', 'navigate'), 'navigation')
    assert.equal(
      classifyFetch('/assets/main-ABCD2345.js', 'same-origin'),
      'hashed-asset',
    )
  })
})

describe('isPrecachePath()', () => {
  it('accepts the root-relative paths the build derives from dist', () => {
    assert.ok(PRECACHE_PATH_PATTERN instanceof RegExp)
    for (const path of [
      '/index.html',
      '/manifest.webmanifest',
      '/assets/main-ABCD2345.js',
    ]) {
      assert.equal(isPrecachePath(path), true, path)
    }
  })

  it('rejects relative paths, dot segments, empty segments and backslashes', () => {
    for (const path of [
      'index.html',
      'assets/main-ABCD2345.js',
      '/../secret',
      '/a/../b',
      '/a/./b',
      '/./a',
      '/a/.',
      '/a//b',
      '/a\\b',
      '/',
    ]) {
      assert.equal(isPrecachePath(path), false, path)
    }
  })
})

describe('SKIP_WAITING', () => {
  it('is the message type that activates a waiting worker', () => {
    assert.equal(SKIP_WAITING, 'SKIP_WAITING')
  })
})
