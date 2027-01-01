import { ApiError } from '../api.ts'
import { clearAllData, registry, request, revalidate } from './index.ts'
import { initialCollectionState } from './store.ts'
import type { Me } from './store.ts'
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

const realFetch = globalThis.fetch

before(async () => {
  server = http.createServer((req, res) => {
    if (req.url === '/api/me') {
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
