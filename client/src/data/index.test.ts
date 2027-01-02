import { ApiError } from '../api.ts'
import { OfflineError } from '../online.ts'
import { getPwaState } from '../pwa.ts'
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
