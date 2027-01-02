import { build } from 'esbuild'
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, beforeEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

// The wiring test for client/src/sw.js (spec §8.5): the REAL bundle, built by
// esbuild with the same define mechanism the production build uses (Task 3.2
// wires the real injection; here the constants are test values), driven
// through stubbed service-worker globals — no browser framework. The bundle
// is a classic worker (iife), so importing it executes it: the stubs must be
// in place before the import, and the listeners it registers are captured and
// driven by hand below.

const SRC = import.meta.dirname
const CLIENT = join(SRC, '..')

const ORIGIN = 'https://x'
const PRECACHE = ['/index.html', '/assets/main-TEST1234.js']
const BUILD_HASH = 'testhash'
const CACHE = `rm5k-${BUILD_HASH}`

type Listener = (event: unknown) => void

const listeners = new Map<string, Listener[]>()

const on = (type: string, listener: Listener): void => {
  const list = listeners.get(type) ?? []
  list.push(listener)
  listeners.set(type, list)
}

const dispatch = (type: string, event: unknown): void => {
  for (const listener of listeners.get(type) ?? []) listener(event)
}

// --- the stubbed SW globals -------------------------------------------------

class FakeCache {
  readonly entries = new Map<string, Response>()

  addAll(urls: string[]): Promise<void> {
    for (const url of urls) {
      this.entries.set(url, new Response(`precached:${url}`))
    }
    return Promise.resolve()
  }

  match(url: string): Promise<Response | undefined> {
    return Promise.resolve(this.entries.get(url))
  }

  put(url: string, response: Response): Promise<void> {
    this.entries.set(url, response)
    return Promise.resolve()
  }
}

const cacheStorage = new Map<string, FakeCache>()
const cacheOps: string[] = []

const fakeCaches = {
  open: (name: string): Promise<FakeCache> => {
    cacheOps.push(`open:${name}`)
    const existing = cacheStorage.get(name)
    if (existing !== undefined) return Promise.resolve(existing)
    const created = new FakeCache()
    cacheStorage.set(name, created)
    return Promise.resolve(created)
  },
  keys: (): Promise<string[]> => Promise.resolve([...cacheStorage.keys()]),
  delete: (name: string): Promise<boolean> => {
    cacheOps.push(`delete:${name}`)
    return Promise.resolve(cacheStorage.delete(name))
  },
}

let claimCalls = 0

const fakeClients = {
  claim: (): Promise<void> => {
    claimCalls += 1
    return Promise.resolve()
  },
}

let skipWaitingCalls = 0

const fakeSelf = {
  addEventListener: on,
  skipWaiting: (): void => {
    skipWaitingCalls += 1
  },
  location: { origin: ORIGIN },
}

const fetchCalls: unknown[] = []
let fetchHandler: (input: unknown) => Promise<Response> = () =>
  Promise.reject(new Error('unexpected fetch'))

const realFetch = globalThis.fetch

// --- driving the captured listeners ------------------------------------------

const driveLifecycle = async (type: 'install' | 'activate'): Promise<void> => {
  const pending: Promise<unknown>[] = []
  dispatch(type, {
    waitUntil: (promise: Promise<unknown>) => {
      pending.push(promise)
    },
  })
  await Promise.all(pending)
}

type FetchRequest = { url: string; method: string; mode: string }

type DrivenFetch = {
  request: FetchRequest
  response: Promise<Response> | null
  waitUntil: Promise<unknown>[]
}

const driveFetch = (request: FetchRequest): DrivenFetch => {
  const driven: DrivenFetch = { request, response: null, waitUntil: [] }
  dispatch('fetch', {
    request,
    respondWith: (response: Promise<Response> | Response) => {
      driven.response = Promise.resolve(response)
    },
    waitUntil: (promise: Promise<unknown>) => {
      driven.waitUntil.push(promise)
    },
  })
  return driven
}

const responseOf = async (driven: DrivenFetch): Promise<Response> => {
  assert.ok(driven.response !== null, 'the fetch event was not answered')
  return driven.response
}

// --- the real bundle ----------------------------------------------------------

let tmp: string

before(async () => {
  Reflect.set(globalThis, 'self', fakeSelf)
  Reflect.set(globalThis, 'caches', fakeCaches)
  Reflect.set(globalThis, 'clients', fakeClients)
  globalThis.fetch = (input: RequestInfo | URL) => {
    fetchCalls.push(input)
    return fetchHandler(input)
  }

  tmp = await mkdtemp(join(tmpdir(), 'rm5k-sw-test-'))
  const result = await build({
    absWorkingDir: CLIENT,
    entryPoints: ['src/sw.js'],
    bundle: true,
    format: 'iife',
    write: false,
    logLevel: 'silent',
    define: {
      __RM5K_PRECACHE__: JSON.stringify(PRECACHE),
      __RM5K_BUILD_HASH__: JSON.stringify(BUILD_HASH),
    },
  })
  assert.deepEqual(result.warnings, [], 'the SW bundle must build clean')
  const output = result.outputFiles?.[0]
  assert.ok(output !== undefined, 'esbuild produced no output')
  const bundle = join(tmp, 'sw.mjs')
  await writeFile(bundle, output.contents)
  await import(pathToFileURL(bundle).href)
})

after(async () => {
  globalThis.fetch = realFetch
  Reflect.deleteProperty(globalThis, 'self')
  Reflect.deleteProperty(globalThis, 'caches')
  Reflect.deleteProperty(globalThis, 'clients')
  await rm(tmp, { recursive: true, force: true })
})

beforeEach(() => {
  cacheStorage.clear()
  cacheOps.length = 0
  fetchCalls.length = 0
  skipWaitingCalls = 0
  claimCalls = 0
  fetchHandler = () => Promise.reject(new Error('unexpected fetch'))
})

// --- install -------------------------------------------------------------------

describe('install', () => {
  it('precaches exactly the injected list into the build-hash cache, without skipWaiting', async () => {
    await driveLifecycle('install')

    const cache = cacheStorage.get(CACHE)
    assert.ok(cache !== undefined, `no cache named ${CACHE} was opened`)
    assert.deepEqual([...cache.entries.keys()], PRECACHE)
    assert.equal(skipWaitingCalls, 0)
  })
})

// --- activate ------------------------------------------------------------------

describe('activate', () => {
  it('deletes stale rm5k- caches, keeps foreign caches, and claims clients', async () => {
    cacheStorage.set('rm5k-old', new FakeCache())
    cacheStorage.set('other-app', new FakeCache())
    cacheStorage.set(CACHE, new FakeCache())

    await driveLifecycle('activate')

    assert.equal(cacheStorage.has('rm5k-old'), false)
    assert.equal(cacheStorage.has('other-app'), true)
    assert.equal(cacheStorage.has(CACHE), true)
    assert.equal(claimCalls, 1)
  })
})

// --- fetch: navigations ---------------------------------------------------------

describe('fetch: navigations', () => {
  it(
    'answers from the cached shell immediately, then revalidates it in the background',
    { timeout: 5000 },
    async () => {
      await driveLifecycle('install')

      // The network copy arrives only when the test says so.
      const revalidate = Promise.withResolvers<Response>()
      fetchHandler = () => revalidate.promise

      const driven = driveFetch({
        url: `${ORIGIN}/recipes`,
        method: 'GET',
        mode: 'navigate',
      })
      // Responds from cache while the network is still pending.
      const response = await responseOf(driven)
      assert.equal(await response.text(), 'precached:/index.html')

      // The background revalidate fetched the shell…
      assert.deepEqual(fetchCalls, ['/index.html'])
      // …and updates the cache when the network copy arrives.
      revalidate.resolve(new Response('fresh shell'))
      await Promise.all(driven.waitUntil)
      const updated = await cacheStorage.get(CACHE)?.match('/index.html')
      assert.ok(updated !== undefined)
      assert.equal(await updated.text(), 'fresh shell')
    },
  )

  it('falls back to the network when the shell is not cached', async () => {
    fetchHandler = () => Promise.resolve(new Response('network shell'))
    const driven = driveFetch({
      url: `${ORIGIN}/recipes`,
      method: 'GET',
      mode: 'navigate',
    })
    const response = await responseOf(driven)
    assert.equal(await response.text(), 'network shell')
  })
})

// --- fetch: hashed assets and precached root files --------------------------------

describe('fetch: hashed assets and precached root files', () => {
  it('serves a precached hashed asset cache-first, without touching the network', async () => {
    await driveLifecycle('install')
    const driven = driveFetch({
      url: `${ORIGIN}/assets/main-TEST1234.js`,
      method: 'GET',
      mode: 'same-origin',
    })
    const response = await responseOf(driven)
    assert.equal(await response.text(), 'precached:/assets/main-TEST1234.js')
    assert.deepEqual(fetchCalls, [])
  })

  it('falls back to the network on a cache miss', async () => {
    await driveLifecycle('install')
    fetchHandler = () => Promise.resolve(new Response('from network'))
    const driven = driveFetch({
      url: `${ORIGIN}/assets/other-WXYZ6789.js`,
      method: 'GET',
      mode: 'same-origin',
    })
    const response = await responseOf(driven)
    assert.equal(await response.text(), 'from network')
    assert.equal(fetchCalls.length, 1)
  })
})

// --- fetch: network-only -----------------------------------------------------------

describe('fetch: network-only', () => {
  it('passes /api/recipes straight to fetch, reading and writing no cache', async () => {
    fetchHandler = () => Promise.resolve(new Response('api data'))
    const driven = driveFetch({
      url: `${ORIGIN}/api/recipes`,
      method: 'GET',
      mode: 'same-origin',
    })
    const response = await responseOf(driven)
    assert.equal(await response.text(), 'api data')
    assert.deepEqual(fetchCalls, [driven.request])
    assert.deepEqual(cacheOps, [])
    assert.equal(cacheStorage.size, 0)
  })

  it('does not intercept cross-origin requests', () => {
    const driven = driveFetch({
      url: 'https://elsewhere/assets/main-TEST1234.js',
      method: 'GET',
      mode: 'same-origin',
    })
    assert.equal(driven.response, null)
    assert.deepEqual(fetchCalls, [])
  })

  it('does not intercept non-GET requests', () => {
    const driven = driveFetch({
      url: `${ORIGIN}/api/recipes`,
      method: 'POST',
      mode: 'same-origin',
    })
    assert.equal(driven.response, null)
    assert.deepEqual(fetchCalls, [])
    assert.deepEqual(cacheOps, [])
  })
})

// --- message ------------------------------------------------------------------------

describe('message', () => {
  it('skipWaiting only on the SKIP_WAITING message', () => {
    dispatch('message', { data: { type: 'SKIP_WAITING' } })
    assert.equal(skipWaitingCalls, 1)

    dispatch('message', { data: { type: 'SOMETHING_ELSE' } })
    dispatch('message', { data: null })
    assert.equal(skipWaitingCalls, 1)
  })
})
