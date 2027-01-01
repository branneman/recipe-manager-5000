import { ApiError, api } from './api.ts'
import assert from 'node:assert/strict'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { after, before, describe, it } from 'node:test'

// The api() helper against a REAL loopback stub (node:http on 127.0.0.1:0,
// Node 24's global fetch) — no mocks: the assertions pin the headers actually
// sent over the wire and the typed errors actually thrown. The stub speaks
// the phase-1 error envelope { error: { code, message, fields? } }.

type Recorded = {
  readonly method: string
  readonly url: string
  readonly headers: http.IncomingHttpHeaders
  readonly body: string
}

const requests: Recorded[] = []

const envelope = (
  status: number,
  error: { code: string; message: string; fields?: unknown },
): { status: number; body: string } => ({
  status,
  body: JSON.stringify({ error }),
})

const ROUTES: Record<string, { status: number; body: string }> = {
  '/ok': { status: 200, body: JSON.stringify({ hello: 'world' }) },
  '/no-content': { status: 204, body: '' },
  '/unauthorized': envelope(401, {
    code: 'unauthorized',
    message: 'Authentication required',
  }),
  '/invalid': envelope(400, {
    code: 'validation',
    message: 'Validation failed',
    fields: [{ field: 'name', message: 'must not be empty' }],
  }),
  '/stale': envelope(412, {
    code: 'precondition_failed',
    message: 'If-Match does not match the current rev',
  }),
  '/upgrade': envelope(426, {
    code: 'upgrade_required',
    message: 'Client API major 0 is below the server major 1',
  }),
  // A proxy 502 page / crash output: NOT the JSON envelope.
  '/bad-gateway': {
    status: 502,
    body: '<html><body>Bad Gateway</body></html>',
  },
  '/ok-html': { status: 200, body: 'this is not json' },
}

let server: http.Server
let base: string

before(async () => {
  server = http.createServer((req, res) => {
    let body = ''
    req.on('data', (chunk: Buffer) => {
      body += chunk.toString('utf8')
    })
    req.on('end', () => {
      requests.push({
        method: req.method ?? '',
        url: req.url ?? '',
        headers: req.headers,
        body,
      })
      const route = ROUTES[req.url ?? '']
      if (route === undefined) {
        res.writeHead(500).end('no stub route')
        return
      }
      res.writeHead(route.status, { 'Content-Type': 'application/json' })
      res.end(route.body)
    })
  })
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve)
  })
  const address = server.address() as AddressInfo
  base = `http://127.0.0.1:${address.port}`
})

after(async () => {
  await new Promise<void>((resolve) => {
    server.closeAllConnections()
    server.close(() => resolve())
  })
})

const lastRequest = (): Recorded => {
  const recorded = requests.at(-1)
  assert.ok(recorded !== undefined, 'no request reached the stub')
  return recorded
}

describe('api()', () => {
  it('sends X-RM5K-API-Client: 1 on every request and parses the JSON body', async () => {
    const result = await api<{ hello: string }>(`${base}/ok`)
    assert.deepEqual(result, { hello: 'world' })
    const sent = lastRequest()
    assert.equal(sent.method, 'GET')
    assert.equal(sent.headers['x-rm5k-api-client'], '1')
    // A GET carries no Content-Type and no body.
    assert.equal(sent.headers['content-type'], undefined)
    assert.equal(sent.body, '')
  })

  it('sends Content-Type: application/json and the stringified body on mutations', async () => {
    await api(`${base}/ok`, { method: 'POST', body: { name: 'Pancakes' } })
    const sent = lastRequest()
    assert.equal(sent.method, 'POST')
    assert.equal(sent.headers['content-type'], 'application/json')
    assert.equal(sent.headers['x-rm5k-api-client'], '1')
    assert.equal(sent.body, JSON.stringify({ name: 'Pancakes' }))
  })

  it('sends If-Match when given (the recipe row’s own rev)', async () => {
    await api(`${base}/ok`, {
      method: 'PUT',
      body: { name: 'Pancakes' },
      ifMatch: '42',
    })
    const sent = lastRequest()
    assert.equal(sent.headers['if-match'], '42')
    assert.equal(sent.headers['content-type'], 'application/json')
  })

  it('returns null for a 204', async () => {
    assert.equal(await api(`${base}/no-content`, { method: 'POST' }), null)
  })

  it('sends Content-Type: application/json on a bodyless mutation (review fix)', () => {
    // Global constraint: every mutation carries Content-Type: application/json
    // — conditioned on the METHOD, not on body presence (a bodyless POST like
    // logout must not depend on which server routes happen to read a body).
    return api(`${base}/no-content`, { method: 'POST' }).then(() => {
      const sent = lastRequest()
      assert.equal(sent.method, 'POST')
      assert.equal(sent.headers['content-type'], 'application/json')
      assert.equal(sent.body, '')
      assert.equal(sent.headers['x-rm5k-api-client'], '1')
    })
  })

  it('throws a typed ApiError on a 401', async () => {
    const error = await api(`${base}/unauthorized`).then(
      () => null,
      (caught: unknown) => caught,
    )
    assert.ok(error instanceof ApiError)
    assert.ok(error instanceof Error)
    assert.equal(error.status, 401)
    assert.equal(error.code, 'unauthorized')
    assert.equal(error.message, 'Authentication required')
    assert.equal(error.fields, undefined)
  })

  it('throws a typed ApiError with fields on a 400 validation error', async () => {
    const error = await api(`${base}/invalid`, {
      method: 'POST',
      body: {},
    }).then(
      () => null,
      (caught: unknown) => caught,
    )
    assert.ok(error instanceof ApiError)
    assert.equal(error.status, 400)
    assert.equal(error.code, 'validation')
    assert.deepEqual(error.fields, [
      { field: 'name', message: 'must not be empty' },
    ])
  })

  it('throws a typed ApiError on a 412 (stale If-Match)', async () => {
    const error = await api(`${base}/stale`, {
      method: 'PUT',
      body: {},
      ifMatch: '1',
    }).then(
      () => null,
      (caught: unknown) => caught,
    )
    assert.ok(error instanceof ApiError)
    assert.equal(error.status, 412)
    assert.equal(error.code, 'precondition_failed')
  })

  it('throws a typed ApiError on a 426 (upgrade required)', async () => {
    const error = await api(`${base}/upgrade`).then(
      () => null,
      (caught: unknown) => caught,
    )
    assert.ok(error instanceof ApiError)
    assert.equal(error.status, 426)
    assert.equal(error.code, 'upgrade_required')
  })

  it('throws a typed ApiError carrying the status when a non-2xx body is not JSON', async () => {
    // A proxy 502 page or crash output must not surface as a bare
    // SyntaxError from JSON.parse — the caller needs the status (review fix).
    const error = await api(`${base}/bad-gateway`).then(
      () => null,
      (caught: unknown) => caught,
    )
    assert.ok(
      error instanceof ApiError,
      `expected ApiError, got ${String(error)}`,
    )
    assert.equal(error.status, 502)
    assert.equal(error.code, 'http_502')
    assert.equal(error.message, 'HTTP 502')
  })

  it('throws loudly when a 2xx body is not JSON', async () => {
    // A 2xx with a non-JSON body is a contract violation — fail loudly, but
    // with a readable Error, not a bare SyntaxError.
    const error = await api(`${base}/ok-html`).then(
      () => null,
      (caught: unknown) => caught,
    )
    assert.ok(error instanceof Error)
    assert.ok(!(error instanceof ApiError))
    assert.match(error.message, /JSON/)
  })
})
