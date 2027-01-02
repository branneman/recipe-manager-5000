import { ApiError } from '../api.ts'
import { OfflineError } from '../online.ts'
import { getPwaState } from '../pwa.ts'
import { fakeBroadcastChannelInstances } from './fake-broadcast-channel.ts'
import { putCached } from './idb.ts'
import {
  clearAllData,
  ensureLoaded,
  handleStreamError,
  optimisticMutation,
  registry,
  request,
  revalidate,
} from './index.ts'
import { removeDocs } from './optimistic.ts'
import { initialCollectionState } from './store.ts'
import type { Me } from './store.ts'
import type { Recipe } from '@rm5k/shared/types'
import assert from 'node:assert/strict'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { after, before, describe, it } from 'node:test'

// Module-level tests of the data layer's wiring edge (the global 401
// interceptor) against a REAL loopback stub — the repo convention for
// client tests (Node 24 has global fetch). IndexedDB does not exist in
// Node: idb.ts answers null / no-ops, which is exactly its best-effort
// contract, so these tests exercise the store wiring only.
//
// revalidate() fetches root-relative paths (browser same-origin); the shim
// below rewrites them onto the loopback stub, the same absolute-form
// convention api.test.ts uses.

const me: Me = { id: 'u1', email: 'anna@example.com', themeMode: null }

let server: http.Server
let base: string
let meHandler: (res: http.ServerResponse) => void
let meRequests = 0

const realFetch = globalThis.fetch

before(async () => {
  server = http.createServer((req, res) => {
    if (req.url === '/api/me') {
      meRequests += 1
      meHandler(res)
      return
    }
    if (req.url === '/api/always-401') {
      // A dedicated 401 route (Task 3.5 tests): keeps a test's 401 independent
      // of how many /api/me requests other tests leave in flight.
      jsonReply(res, 401, {
        error: { code: 'unauthorized', message: 'Authentication required' },
      })
      return
    }
    res.writeHead(404).end()
  })
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve)
  })
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  globalThis.fetch = (input: RequestInfo | URL, init?: RequestInit) => {
    const url =
      typeof input === 'string'
        ? input
        : input instanceof URL
          ? input.href
          : input.url
    return realFetch(new URL(url, base), init)
  }
})

after(async () => {
  globalThis.fetch = realFetch
  await new Promise<void>((resolve) => {
    server.closeAllConnections()
    server.close(() => resolve())
  })
})

const jsonReply = (
  res: http.ServerResponse,
  status: number,
  body: unknown,
): void => {
  res
    .writeHead(status, { 'Content-Type': 'application/json' })
    .end(JSON.stringify(body))
}

const poll = async (
  condition: () => boolean,
  timeoutMs: number,
): Promise<boolean> => {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    if (condition()) return true
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
  return false
}

const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms))

// navigator.onLine stubbing for the offline-refusal tests (Node's navigator
// carries no onLine; the real descriptor is restored after each use).
const realNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator')

const stubOnLine = (onLine: boolean): void => {
  Object.defineProperty(globalThis, 'navigator', {
    value: { onLine },
    configurable: true,
    writable: true,
  })
}

const restoreNavigator = (): void => {
  if (realNavigator !== undefined) {
    Object.defineProperty(globalThis, 'navigator', realNavigator)
  }
}

// --- a minimal in-memory IndexedDB fake (Task 3.5 tests) -------------------
// idb.ts reads the indexedDB global at call time, so each test installs its
// own fake and restores the real (absent) global afterwards. writeDelayMs
// holds a cache write in flight so a 401 can land mid-write; the write
// counters let a test wait until the write is actually under way instead of
// guessing with a fixed sleep. Writes commit at transaction completion, like
// real IndexedDB.

class FakeIdbRequest {
  onsuccess: (() => void) | null = null
  onerror: (() => void) | null = null
  onupgradeneeded: (() => void) | null = null
  onblocked: (() => void) | null = null
  result: unknown = undefined
  error: unknown = null
}

class FakeIdbObjectStore {
  readonly data: Map<string, unknown>
  readonly pending: Array<readonly [unknown, string]> = []

  constructor(data: Map<string, unknown>) {
    this.data = data
  }

  get(key: string): FakeIdbRequest {
    const request = new FakeIdbRequest()
    setTimeout(() => {
      request.result = this.data.get(key)
      request.onsuccess?.()
    }, 0)
    return request
  }

  put(value: unknown, key: string): void {
    this.pending.push([value, key])
  }

  commit(): void {
    for (const [value, key] of this.pending) this.data.set(key, value)
    this.pending.length = 0
  }
}

class FakeIdbTransaction {
  oncomplete: (() => void) | null = null
  onerror: (() => void) | null = null
  readonly store: FakeIdbObjectStore

  constructor(store: FakeIdbObjectStore, delayMs: number, onDone: () => void) {
    this.store = store
    setTimeout(() => {
      this.store.commit()
      onDone()
      this.oncomplete?.()
    }, delayMs)
  }

  objectStore(): FakeIdbObjectStore {
    return this.store
  }
}

class FakeIdbDatabase {
  readonly stores = new Map<string, Map<string, unknown>>()
  readonly owner: FakeIDB

  constructor(owner: FakeIDB) {
    this.owner = owner
  }

  readonly objectStoreNames = {
    contains: (name: string): boolean => this.stores.has(name),
  }

  createObjectStore(name: string): void {
    this.stores.set(name, new Map())
  }

  transaction(name: string, mode: string): FakeIdbTransaction {
    const data = this.stores.get(name) ?? new Map<string, unknown>()
    const store = new FakeIdbObjectStore(data)
    if (mode === 'readwrite') {
      this.owner.writesStarted += 1
      return new FakeIdbTransaction(store, this.owner.writeDelayMs, () => {
        this.owner.writesCompleted += 1
      })
    }
    return new FakeIdbTransaction(store, 0, () => {})
  }

  close(): void {}
}

class FakeIDB {
  writeDelayMs = 0
  deleteDelayMs = 0
  writesStarted = 0
  writesCompleted = 0
  db: FakeIdbDatabase | null = null

  open(): FakeIdbRequest {
    const request = new FakeIdbRequest()
    setTimeout(() => {
      if (this.db === null) {
        this.db = new FakeIdbDatabase(this)
        request.result = this.db
        request.onupgradeneeded?.()
      } else {
        request.result = this.db
      }
      request.onsuccess?.()
    }, 0)
    return request
  }

  deleteDatabase(): FakeIdbRequest {
    const request = new FakeIdbRequest()
    setTimeout(() => {
      this.db = null
      request.onsuccess?.()
    }, this.deleteDelayMs)
    return request
  }

  /** The cached snapshot for a collection, or null when there is none. */
  snapshot(name: string): unknown {
    return this.db?.stores.get(name)?.get('snapshot') ?? null
  }
}

const realIndexedDB = Object.getOwnPropertyDescriptor(globalThis, 'indexedDB')

/** Installs the fake; returns the restore function. */
const installFakeIndexedDB = (fake: FakeIDB): (() => void) => {
  Object.defineProperty(globalThis, 'indexedDB', {
    value: fake,
    configurable: true,
    writable: true,
  })
  return () => {
    if (realIndexedDB === undefined) {
      Reflect.deleteProperty(globalThis, 'indexedDB')
      return
    }
    Object.defineProperty(globalThis, 'indexedDB', realIndexedDB)
  }
}

describe('the global 401 interceptor', () => {
  it('a 401 from any call clears every store and rethrows the ApiError', async () => {
    meHandler = (res) => {
      jsonReply(res, 401, {
        error: { code: 'unauthorized', message: 'Authentication required' },
      })
    }
    registry.applySnapshot('me', me)
    registry.applySnapshot('recipes', [])
    const error = await request(`${base}/api/me`).then(
      () => null,
      (caught: unknown) => caught,
    )
    assert.ok(error instanceof ApiError)
    assert.equal(error.status, 401)
    assert.deepEqual(registry.get('me'), initialCollectionState())
    assert.deepEqual(registry.get('recipes'), initialCollectionState())
  })

  it('a response issued before the 401 does not resurrect cleared data', async () => {
    // A revalidate in flight when another call 401s: its already-
    // authenticated 200 must not land on top of the cleared stores and
    // flip the login screen back to the app (e2e finding).
    meHandler = (res) => {
      setTimeout(() => {
        jsonReply(res, 200, me)
      }, 100)
    }
    await clearAllData()
    const pending = revalidate('me')
    await new Promise((resolve) => setTimeout(resolve, 20)) // the fetch is out
    await clearAllData() // another call's 401 cleared everything meanwhile
    await pending
    assert.deepEqual(registry.get('me'), initialCollectionState())
  })
})

describe('ensureLoaded vs clearAllData', () => {
  it('a boot in flight during clearAllData does not strand the collection idle after re-login', async () => {
    // Final review, Important 1: clearAllData must drop the inFlight map
    // as well. Without that, a re-login ensureLoaded that arrives while
    // the pre-401 boot is still in flight shares that stale entry — the
    // run is epoch-guarded and loads nothing — and the collection stays
    // permanently idle (bare Loading, no Retry).
    meHandler = (res) => {
      setTimeout(() => {
        jsonReply(res, 200, me)
      }, 150)
    }
    await clearAllData()
    const staleBoot = ensureLoaded('me') // the pre-401 boot, in flight
    await new Promise((resolve) => setTimeout(resolve, 30)) // the fetch is out
    await clearAllData() // the 401: stores cleared, the epoch moved
    const reloginBoot = ensureLoaded('me') // the post-login boot
    await Promise.all([staleBoot, reloginBoot])
    assert.equal(registry.get('me').status, 'ready')
    assert.deepEqual(registry.get('me').data, me)
  })
})

describe('stream error handling', () => {
  it('a stream error revalidates me debounced and routes a 401 through the interceptor', async () => {
    // The EventSource never passes through request() — a stream-level 401
    // must still reach the global interceptor via the debounced revalidate.
    meHandler = (res) => {
      jsonReply(res, 401, {
        error: { code: 'unauthorized', message: 'Authentication required' },
      })
    }
    await clearAllData()
    registry.applySnapshot('me', me)
    meRequests = 0
    handleStreamError()
    const cleared = await poll(
      () =>
        registry.get('me').status === 'idle' &&
        registry.get('me').data === null,
      3000,
    )
    assert.equal(
      cleared,
      true,
      'the 401 from the revalidate must clear the stores',
    )
    assert.equal(
      meRequests >= 1,
      true,
      'the debounced revalidate must fetch /api/me',
    )
  })

  it('a stream error does nothing when me is not loaded (logged out)', async () => {
    await clearAllData()
    meHandler = (res) => {
      jsonReply(res, 200, me)
    }
    meRequests = 0
    handleStreamError()
    await new Promise((resolve) => setTimeout(resolve, 600))
    assert.equal(meRequests, 0)
    assert.deepEqual(registry.get('me'), initialCollectionState())
  })
})

describe('offline write refusal (Task 3.3, spec §8.6)', () => {
  it('an offline non-GET throws OfflineError before fetch — the network is never reached', async () => {
    stubOnLine(false)
    let fetches = 0
    const shimmed = globalThis.fetch
    globalThis.fetch = (input: RequestInfo | URL, init?: RequestInit) => {
      fetches += 1
      return shimmed(input, init)
    }
    try {
      const error = await request('/api/me', {
        method: 'PATCH',
        body: { themeMode: 'dark' },
      }).then(
        () => null,
        (caught: unknown) => caught,
      )
      assert.ok(error instanceof OfflineError)
      assert.equal(fetches, 0, 'an offline write must never reach fetch')
    } finally {
      globalThis.fetch = shimmed
      restoreNavigator()
    }
  })

  it('an offline GET still goes through — offline read mode keeps reading', async () => {
    stubOnLine(false)
    meHandler = (res) => {
      jsonReply(res, 200, me)
    }
    try {
      const fresh = await request<Me>(`${base}/api/me`)
      assert.deepEqual(fresh, me)
    } finally {
      restoreNavigator()
    }
  })
})

describe('the 426 force-update branch (Task 3.3, spec §7.3)', () => {
  it('a 426 response triggers the force-update handler and rethrows the ApiError', async () => {
    meHandler = (res) => {
      jsonReply(res, 426, {
        error: {
          code: 'upgrade_required',
          message: 'The server requires a newer client',
        },
      })
    }
    const error = await request(`${base}/api/me`).then(
      () => null,
      (caught: unknown) => caught,
    )
    assert.ok(error instanceof ApiError)
    assert.equal(error.status, 426)
    assert.equal(
      getPwaState().updateRequired,
      true,
      'the 426 must reach the PWA force-update handler',
    )
  })
})

describe('optimisticMutation rollback on an offline write (Task 3.3, Review Focus 3)', () => {
  it('restores the pre-mutation data when the mutation throws OfflineError', async () => {
    await clearAllData()
    const before: Recipe[] = [
      {
        id: 'r1',
        name: 'One',
        persons: null,
        timeMinutes: null,
        tags: [],
        notes: null,
        source: null,
        ingredients: [],
        steps: [],
        rev: 1,
        updatedAt: '2027-01-02T00:00:00.000Z',
      },
    ]
    registry.applySnapshot('recipes', before)
    stubOnLine(false)
    try {
      const error = await optimisticMutation(
        'recipes',
        (data) => removeDocs(data, ['r1']),
        () =>
          request<null>('/api/recipes/delete', {
            method: 'POST',
            body: { ids: ['r1'] },
          }),
      ).then(
        () => null,
        (caught: unknown) => caught,
      )
      assert.ok(error instanceof OfflineError)
      assert.deepEqual(
        registry.get('recipes').data,
        before,
        'the optimistic removal must be rolled back completely',
      )
    } finally {
      restoreNavigator()
    }
  })
})

describe('cross-tab clear on 401/logout (Task 3.5, owner decision 2)', () => {
  // The BroadcastChannel global is faked for this whole file: the fake is
  // installed on import of ./fake-broadcast-channel.ts, which the import
  // sort keeps above ./index.ts — so the data module's load-time
  // subscription creates its channel on the fake. Instance #0 is that
  // channel (no other code in this process creates one).
  const dataChannel = () => {
    const channel = fakeBroadcastChannelInstances[0]
    assert.ok(channel !== undefined, 'the data module must hold a channel')
    return channel
  }

  it('a local clearAllData() broadcasts exactly one clear on channel rm5k', async () => {
    const channel = dataChannel()
    assert.equal(channel.name, 'rm5k')
    const before = channel.posted.length
    await clearAllData()
    assert.equal(
      channel.posted.length - before,
      1,
      'exactly one broadcast per local clear',
    )
    assert.deepEqual(channel.posted[channel.posted.length - 1], {
      type: 'clear',
    })
  })

  it('a simulated remote clear clears the registry + cache without re-broadcasting', async () => {
    const fake = new FakeIDB()
    const restore = installFakeIndexedDB(fake)
    try {
      await clearAllData()
      await putCached('me', me)
      registry.applySnapshot('me', me)
      registry.applySnapshot('recipes', [])
      assert.notEqual(fake.snapshot('me'), null, 'the cache is seeded')
      const channel = dataChannel()
      const postedBefore = channel.posted.length
      channel.dispatch({ type: 'clear' }) // another tab's 401/logout
      // The handler runs the local clear: the registry drop is synchronous,
      // the cache delete is queued behind idb.ts's serialization queue.
      assert.deepEqual(registry.get('me'), initialCollectionState())
      assert.deepEqual(registry.get('recipes'), initialCollectionState())
      const cacheCleared = await poll(() => fake.snapshot('me') === null, 2000)
      assert.equal(
        cacheCleared,
        true,
        'the remote clear must empty the IndexedDB cache',
      )
      assert.equal(
        channel.posted.length - postedBefore,
        0,
        'a received clear must not re-broadcast (no ping-pong)',
      )
    } finally {
      restore()
    }
  })

  it('the local clear still happens when the broadcast throws (final review, Important 1)', async () => {
    // Final whole-branch review: clearAllData broadcasts FIRST, so a
    // throwing broadcast must not skip the local clear — on a shared device
    // that would leave this tab's user data intact. The try/finally in
    // clearAllData guarantees the local clear; the broadcast error stays
    // loud and propagates only after the local clear has run.
    const fake = new FakeIDB()
    const restore = installFakeIndexedDB(fake)
    const channel = dataChannel()
    try {
      await clearAllData()
      await putCached('me', me)
      registry.applySnapshot('me', me)
      registry.applySnapshot('recipes', [])
      assert.notEqual(fake.snapshot('me'), null, 'the cache is seeded')
      const boom = new Error('broadcast failed')
      channel.postError = boom
      const error = await clearAllData().then(
        () => null,
        (caught: unknown) => caught,
      )
      assert.equal(error, boom, 'the broadcast error propagates (loud)')
      assert.deepEqual(
        registry.get('me'),
        initialCollectionState(),
        'the stores are cleared despite the throwing broadcast',
      )
      assert.deepEqual(registry.get('recipes'), initialCollectionState())
      assert.equal(fake.snapshot('me'), null, 'the IndexedDB clear still ran')
    } finally {
      channel.postError = null
      restore()
    }
  })

  it('a 401 still clears locally when the broadcast throws (final review, Important 1)', async () => {
    // The harm scenario from the final review: the 401 branch in request()
    // awaits clearAllData, and a throwing broadcast must not skip the local
    // clear. Per the review ruling the broadcast error may propagate after
    // the local clear (kept loud — never swallowed); the must is that the
    // local clear runs. The ApiError identity is preserved where the
    // existing code preserves it — whenever clearAllData resolves — pinned
    // by the interceptor tests above.
    const fake = new FakeIDB()
    const restore = installFakeIndexedDB(fake)
    const channel = dataChannel()
    try {
      await clearAllData()
      await putCached('me', me)
      registry.applySnapshot('me', me)
      assert.notEqual(fake.snapshot('me'), null, 'the cache is seeded')
      const boom = new Error('broadcast failed')
      channel.postError = boom
      const error = await request(`${base}/api/always-401`).then(
        () => null,
        (caught: unknown) => caught,
      )
      assert.equal(error, boom, 'the failure stays loud')
      assert.deepEqual(
        registry.get('me'),
        initialCollectionState(),
        'the 401 local clear must not be skipped',
      )
      assert.equal(fake.snapshot('me'), null, 'the cache clear still ran')
    } finally {
      channel.postError = null
      restore()
    }
  })
})

describe('the inFlight finally-delete race guard (Task 3.5)', () => {
  it("a stale boot's finally does not delete a re-login run's fresh entry", async () => {
    // clearAllData drops the inFlight map; a re-login ensureLoaded then sets
    // a NEW run under the same name. When the pre-clear boot's finally
    // fires, it must not delete that fresh entry — otherwise a third
    // ensureLoaded would start a duplicate boot instead of sharing it.
    meHandler = (res) => {
      setTimeout(() => {
        jsonReply(res, 200, me)
      }, 150)
    }
    await clearAllData()
    meRequests = 0
    const staleBoot = ensureLoaded('me') // the pre-clear boot, in flight
    await sleep(30) // its fetch is out
    await clearAllData() // the 401: stores cleared, the inFlight map dropped
    const reloginBoot = ensureLoaded('me') // the post-login boot, fresh entry
    await staleBoot // the stale run's finally fires now
    const third = ensureLoaded('me')
    const shared = third === reloginBoot
    // Await every boot before asserting, so a red run leaves no stray
    // fetches that would land in the next test.
    await Promise.all([reloginBoot, third])
    assert.equal(
      shared,
      true,
      "the fresh inFlight entry must survive the stale run's finally",
    )
    assert.equal(meRequests, 2, 'no duplicate boot was started')
    assert.equal(registry.get('me').status, 'ready')
    assert.deepEqual(registry.get('me').data, me)
  })
})

describe('the 401-during-cache-write guard (Task 3.5)', () => {
  it('a 401 landing mid-write leaves the cache clear when revalidate resolves', async () => {
    const fake = new FakeIDB()
    fake.writeDelayMs = 200
    const restore = installFakeIndexedDB(fake)
    try {
      // revalidate's GET is always answered; the 401 comes from the dedicated
      // /api/always-401 route, so stray /api/me requests from other tests
      // cannot disturb the scenario.
      meHandler = (res) => {
        setTimeout(() => {
          jsonReply(res, 200, me)
        }, 10)
      }
      await clearAllData()
      const pending = revalidate('me')
      const writeUnderWay = await poll(
        () => fake.writesStarted === 1 && fake.writesCompleted === 0,
        2000,
      )
      assert.equal(
        writeUnderWay,
        true,
        'the slow cache write must be in flight',
      )
      const other = request(`${base}/api/always-401`).then(
        () => null,
        (caught: unknown) => caught,
      )
      await pending
      // At revalidate's resolution the pre-clear snapshot must already be
      // gone: the post-write epoch re-check re-clears the cache before the
      // run resolves. (Discriminating: without that re-check the 401's own
      // delete — serialized behind the write by idb.ts's queue — lands a
      // macrotask later, so the cache is still dirty at this point.)
      assert.equal(
        fake.snapshot('me'),
        null,
        'the cache must be clear when revalidate resolves',
      )
      const error = await other
      assert.ok(error instanceof ApiError)
      assert.equal(error.status, 401)
      assert.equal(fake.snapshot('me'), null, 'the cache stays clear')
      assert.deepEqual(registry.get('me'), initialCollectionState())
    } finally {
      restore()
    }
  })
})
