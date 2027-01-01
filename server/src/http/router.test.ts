import { ApiError } from './errors.ts'
import { emptyReply, jsonReply } from './reply.ts'
import { Router } from './router.ts'
import type { RouteParams } from './router.ts'
import assert from 'node:assert/strict'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { describe, it } from 'node:test'

type Written = {
  status: number
  headers: Record<string, string>
  body: string | Buffer | undefined
}

// handle() reads only method and url from the request and writes through
// writeHead/end, so a stub pair drives it without a socket.
const run = async (
  router: Router,
  method: string,
  url: string,
): Promise<Written> => {
  const request = { method, url, headers: {} } as IncomingMessage
  const written: Written = { status: 0, headers: {}, body: undefined }
  const response = {
    writeHead(status: number, headers: Record<string, string>) {
      written.status = status
      written.headers = headers
      return response
    },
    end(body?: string | Buffer) {
      written.body = body
      return response
    },
  } as unknown as ServerResponse
  await router.handle(request, response)
  return written
}

describe('Router.add()', () => {
  it('refuses a pattern that is not an absolute path with clean segments', () => {
    const router = new Router()
    const handler = () => emptyReply()
    for (const pattern of [
      'api/recipes',
      '/api//recipes',
      '/api/recipes/',
      '/api/:',
      '/api/:1id',
    ]) {
      assert.throws(
        () => router.add('GET', pattern, handler),
        TypeError,
        pattern,
      )
    }
  })

  it('refuses a repeated param name in one pattern', () => {
    const router = new Router()
    assert.throws(
      () => router.add('GET', '/api/:id/:id', () => emptyReply()),
      TypeError,
    )
  })
})

describe('Router.handle()', () => {
  it('dispatches to the added route and writes its reply', async () => {
    const router = new Router()
    router.add('GET', '/api/health', () => jsonReply(200, { ok: true }))
    const written = await run(router, 'GET', '/api/health')
    assert.equal(written.status, 200)
    assert.equal(
      written.headers['Content-Type'],
      'application/json; charset=utf-8',
    )
    assert.equal(written.body, '{"ok":true}')
  })

  it('captures pattern params, decoded, and ignores the query string', async () => {
    const router = new Router()
    let seen: RouteParams = {}
    router.add('GET', '/api/recipes/:id', (_req, params) => {
      seen = params
      return emptyReply()
    })
    const written = await run(router, 'GET', '/api/recipes/a%20b?x=1')
    assert.equal(written.status, 204)
    assert.deepEqual(seen, { id: 'a b' })
  })

  it('matches several params and literal segments exactly', async () => {
    const router = new Router()
    let seen: RouteParams = {}
    router.add('PUT', '/api/meal-plans/:id/days/:dayId', (_req, params) => {
      seen = params
      return emptyReply()
    })
    assert.equal(
      (await run(router, 'PUT', '/api/meal-plans/m1/days/d2')).status,
      204,
    )
    assert.deepEqual(seen, { id: 'm1', dayId: 'd2' })
    // A param never spans segments, and a literal never matches a longer word.
    assert.equal(
      (await run(router, 'PUT', '/api/meal-plans/m1/days/d2/extra')).status,
      404,
    )
    assert.equal(
      (await run(router, 'PUT', '/api/meal-plan/m1/days/d2')).status,
      404,
    )
  })

  it('answers 404 for an unknown path, in the error shape', async () => {
    const router = new Router()
    router.add('GET', '/api/recipes', () => jsonReply(200, []))
    const written = await run(router, 'GET', '/api/nope')
    assert.equal(written.status, 404)
    assert.deepEqual(JSON.parse(String(written.body)), {
      error: { code: 'not_found', message: 'Not found' },
    })
  })

  it('answers 404 for a trailing slash, a double slash and a malformed escape', async () => {
    const router = new Router()
    router.add('GET', '/api/recipes/:id', () => emptyReply())
    for (const url of [
      '/api/recipes/r1/',
      '/api//recipes',
      '/api/recipes/%zz',
    ]) {
      assert.equal((await run(router, 'GET', url)).status, 404, url)
    }
  })

  it('answers 405 with an Allow header for a known path and a wrong method', async () => {
    const router = new Router()
    router.add('PUT', '/api/recipes/:id', () => emptyReply())
    router.add('GET', '/api/recipes/:id', () => emptyReply())
    router.add('DELETE', '/api/recipes/:id', () => emptyReply())
    const written = await run(router, 'POST', '/api/recipes/r1')
    assert.equal(written.status, 405)
    assert.equal(written.headers['Allow'], 'DELETE, GET, PUT')
    assert.deepEqual(JSON.parse(String(written.body)), {
      error: { code: 'method_not_allowed', message: 'Method not allowed' },
    })
  })

  it('puts the frozen security headers on every response, over the route’s own', async () => {
    const router = new Router()
    router.add('GET', '/api/recipes', () =>
      jsonReply(200, [], { 'X-Frame-Options': 'ALLOW', 'X-Custom': 'kept' }),
    )
    const written = await run(router, 'GET', '/api/recipes')
    assert.equal(written.headers['X-Frame-Options'], 'DENY')
    assert.equal(written.headers['X-Content-Type-Options'], 'nosniff')
    assert.equal(
      written.headers['Content-Security-Policy']?.includes(
        "default-src 'none'",
      ),
      true,
    )
    assert.equal(written.headers['X-Custom'], 'kept')
  })

  it('adds Cache-Control: no-store on /api/* paths only (spec §7.3)', async () => {
    const router = new Router()
    router.add('GET', '/api/recipes', () => jsonReply(200, []))
    router.add('GET', '/version', () => jsonReply(200, { commit: 'abc' }))
    const api = await run(router, 'GET', '/api/recipes')
    assert.equal(api.headers['Cache-Control'], 'no-store')
    const version = await run(router, 'GET', '/version')
    assert.equal(version.headers['Cache-Control'], undefined)
  })

  it('answers an ApiError with the error shape and its status', async () => {
    const router = new Router()
    router.add('GET', '/api/recipes/:id', () => {
      throw new ApiError(412, 'stale_rev', 'changed since read')
    })
    const written = await run(router, 'GET', '/api/recipes/r1')
    assert.equal(written.status, 412)
    assert.deepEqual(JSON.parse(String(written.body)), {
      error: { code: 'stale_rev', message: 'changed since read' },
    })
  })

  it('answers an unexpected throw with a generic 500 and rejects, so the caller logs it', async () => {
    const router = new Router()
    router.add('GET', '/api/boom', () => {
      throw new Error('secret internals')
    })
    const request = {
      method: 'GET',
      url: '/api/boom',
      headers: {},
    } as IncomingMessage
    const written: Written = { status: 0, headers: {}, body: undefined }
    const response = {
      writeHead(status: number, headers: Record<string, string>) {
        written.status = status
        written.headers = headers
        return response
      },
      end(body?: string | Buffer) {
        written.body = body
        return response
      },
    } as unknown as ServerResponse
    await assert.rejects(router.handle(request, response), /secret internals/)
    assert.equal(written.status, 500)
    assert.deepEqual(JSON.parse(String(written.body)), {
      error: { code: 'internal', message: 'Internal server error' },
    })
    assert.ok(!String(written.body).includes('secret internals'))
  })

  it('writes a 204 with no Content-Length and no body', async () => {
    const router = new Router()
    router.add('POST', '/api/auth/logout', () => emptyReply())
    const written = await run(router, 'POST', '/api/auth/logout')
    assert.equal(written.status, 204)
    assert.equal(written.headers['Content-Length'], undefined)
    assert.equal(written.body, undefined)
  })

  it('sets Content-Length on a reply with a body', async () => {
    const router = new Router()
    router.add('GET', '/api/me', () => jsonReply(200, { id: 'u1' }))
    const written = await run(router, 'GET', '/api/me')
    assert.equal(
      written.headers['Content-Length'],
      String(Buffer.byteLength('{"id":"u1"}')),
    )
  })
})
