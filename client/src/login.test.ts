import { ApiError } from './api.ts'
// Installs the fake BroadcastChannel before ./data/index.ts is evaluated:
// the data module subscribes to remote clears at module load, and Node's
// real BroadcastChannel would hold the test process's event loop open.
import './data/fake-broadcast-channel.ts'
import { registry } from './data/index.ts'
import type { Me } from './data/store.ts'
import { login } from './login.ts'
import assert from 'node:assert/strict'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { after, before, describe, it } from 'node:test'

// Module-level test of the login request (final review, Minor 3): a
// wrong-password 401 must NOT run the global 401 interceptor — it is not
// a session invalidation, and clearAllData would needlessly re-wipe the
// stores and the IDB cache (and can delay the Invalid credentials message
// behind clearCached's onblocked wait). The login screen holds no user
// data to protect, so login.ts calls api() directly. Loopback stub + fetch
// shim, the data/index.test.ts pattern (IndexedDB does not exist in Node;
// idb.ts no-ops, which is exactly its best-effort contract).

const me: Me = { id: 'u1', email: 'anna@example.com', themeMode: null }

let server: http.Server
let base: string
let lastBody: unknown = null

const realFetch = globalThis.fetch

before(async () => {
  server = http.createServer((req, res) => {
    if (req.url === '/api/auth/login' && req.method === 'POST') {
      let raw = ''
      req.on('data', (chunk: Buffer) => {
        raw += chunk.toString()
      })
      req.on('end', () => {
        lastBody = raw === '' ? null : JSON.parse(raw)
        res.writeHead(401, { 'Content-Type': 'application/json' }).end(
          JSON.stringify({
            error: { code: 'unauthorized', message: 'Invalid credentials' },
          }),
        )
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

describe('the login request', () => {
  it('a failed login (401) does not clear the stores (final review, Minor 3)', async () => {
    registry.applySnapshot('me', me)
    registry.applySnapshot('recipes', [])
    const error = await login('anna@example.com', 'wrong password').then(
      () => null,
      (caught: unknown) => caught,
    )
    assert.ok(error instanceof ApiError)
    assert.equal(error.status, 401)
    // The stores survive: the global 401 interceptor (clearAllData) did
    // not run — a wrong password is not a session invalidation.
    assert.equal(registry.get('me').status, 'ready')
    assert.deepEqual(registry.get('me').data, me)
    assert.deepEqual(registry.get('recipes').data, [])
  })

  it('trims and lowercases the email, sends the password exactly as typed', async () => {
    await login('  Anna@Example.COM ', '  spaced password  ').then(
      () => null,
      () => null,
    )
    assert.deepEqual(lastBody, {
      email: 'anna@example.com',
      password: '  spaced password  ',
    })
  })
})
