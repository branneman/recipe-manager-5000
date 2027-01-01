import { createUser } from './auth/users.ts'
import { applyMigrations } from './db/migrate.ts'
import { openDatabase } from './db/open.ts'
import { createServer } from './server.ts'
import type { MealPlan, Recipe, ShoppingItem } from '@rm5k/shared/types'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import type { IncomingHttpHeaders, IncomingMessage } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, describe, it } from 'node:test'
import { gunzipSync } from 'node:zlib'

// Tier 2 (spec §13): the REAL server over HTTP — createServer() listening on
// 127.0.0.1 on an ephemeral port against a temporary database and static
// directory. These tests pin the spec §7.3 API, the §7.4 wiring (origin
// check, auth, security headers, logging) and the controller rulings carried
// into Task 1.5 (A–M in the task message): security headers on every response
// including static (A), explicit no-store on /version (B), gzip gating (C),
// socket close on 413/415 (D), the login/limiter wiring (E), every §7.3 body
// validator (F), the rev counter seeded on first use and bumped in the same
// transaction with SSE after commit (G), no rev/SSE for auth-adjacent writes
// (H), the order-write merge invariant (I), If-Match → 412 and X-RM5K-API /
// 426 (J), the log leak test (K), /health + /version (L) and the SSE hub (M).
//
// Interpretation calls pinned here (each flagged in the task report):
// - Response bodies are the domain objects/arrays directly (GET /api/me →
//   {id,email,themeMode} per spec §7.3; POST /api/recipes → 201 with the
//   recipe object). Creations answer 201, modifications 200 with the updated
//   resource, deletions 204, the order write 200 with the merged list.
// - Error codes: 'unauthorized' (401), 'invalid_credentials' (login 401),
//   'validation' (400, with fields), 'not_found' (404), 'precondition_failed'
//   (412), 'upgrade_required' (426), 'rate_limited' (429), 'forbidden' (403
//   cross-site), 'invalid_json'/'payload_too_large'/'unsupported_media_type'
//   (400/413/415 from readJson).
// - The origin check (403) runs before auth (401), and the 426 check before
//   both, on /api/* and /version.
// - All /api/* except POST /api/auth/login and GET /api/health require a
//   session; /version and static are public.
// - SSE collection names match the URL collections: 'recipes', 'meal-plans',
//   'shopping-list'.
// - Recipe PUT requires If-Match: <rev> (the recipe row's rev, stamped with
//   the global rev at each write); missing, malformed or stale → 412.

const EMAIL = 'anna@example.com'
const PASSWORD = 'correct horse battery staple'
const REVISION = 'test-revision-sha'

type TestServer = {
  readonly port: number
  readonly origin: string
  readonly logs: string[]
  readonly dbPath: string
  close(): Promise<void>
}

type ServerOptions = {
  readonly now?: () => Date
  readonly seed?: { readonly email: string; readonly password: string }
}

const INDEX_HTML = '<!doctype html><title>RM5K test shell</title>'

const startServer = async (
  options: ServerOptions = {},
): Promise<TestServer> => {
  const dir = mkdtempSync(join(tmpdir(), 'rm5k-tier2-'))
  const dbPath = join(dir, 'rm5k.db')
  const staticDir = join(dir, 'static')
  mkdirSync(join(staticDir, 'assets'), { recursive: true })
  writeFileSync(join(staticDir, 'index.html'), INDEX_HTML)
  writeFileSync(join(staticDir, 'sw.js'), '// test sw\n')
  writeFileSync(join(staticDir, 'manifest.webmanifest'), '{"name":"RM5K"}')
  writeFileSync(
    join(staticDir, 'assets', 'app-ABC12345.js'),
    'console.log("asset")\n',
  )
  if (options.seed !== undefined) {
    const db = openDatabase(dbPath)
    applyMigrations(db)
    await createUser(db, options.seed.email, options.seed.password, new Date())
    db.close()
  }
  const logs: string[] = []
  const server = createServer({
    dbPath,
    staticDir,
    revision: REVISION,
    apiMajor: 1,
    now: options.now,
    log: (line) => logs.push(line),
  })
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve)
  })
  const address = server.address()
  assert.ok(address !== null && typeof address === 'object')
  const port = address.port
  return {
    port,
    origin: `http://127.0.0.1:${port}`,
    logs,
    dbPath,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections()
        server.close(() => {
          rmSync(dir, { recursive: true, force: true })
          resolve()
        })
      }),
  }
}

type TestResponse = {
  readonly status: number
  readonly headers: IncomingHttpHeaders
  readonly text: string
  readonly body: Buffer
}

const request = (
  port: number,
  options: {
    readonly method: string
    readonly path: string
    readonly headers?: Record<string, string>
    readonly payload?: string | Buffer
  },
): Promise<TestResponse> =>
  new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        path: options.path,
        method: options.method,
        headers: options.headers,
      },
      (res) => {
        const chunks: Buffer[] = []
        res.on('data', (chunk: Buffer) => chunks.push(chunk))
        res.on('end', () => {
          const body = Buffer.concat(chunks)
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            text: body.toString('utf8'),
            body,
          })
        })
      },
    )
    req.on('error', reject)
    if (options.payload !== undefined) req.write(options.payload)
    req.end()
  })

type ApiOptions = {
  readonly body?: unknown
  readonly rawBody?: string
  readonly headers?: Record<string, string>
  readonly cookie?: string
  readonly origin?: string | null
}

// Adds the headers every browser mutation carries: Origin naming the Host
// (spec §7.4) and Content-Type: application/json when there is a body.
const api = (
  server: TestServer,
  method: string,
  path: string,
  options: ApiOptions = {},
): Promise<TestResponse> => {
  const headers: Record<string, string> = { ...options.headers }
  if (options.cookie !== undefined) headers['Cookie'] = options.cookie
  if (method !== 'GET' && options.origin !== null) {
    headers['Origin'] = options.origin ?? server.origin
  }
  let payload: string | undefined
  if (options.rawBody !== undefined) {
    payload = options.rawBody
  } else if (options.body !== undefined) {
    payload = JSON.stringify(options.body)
  }
  if (payload !== undefined && headers['Content-Type'] === undefined) {
    headers['Content-Type'] = 'application/json'
  }
  return request(server.port, { method, path, headers, payload })
}

const json = <T>(response: TestResponse): T => JSON.parse(response.text) as T

type ErrorBody = {
  error: {
    code: string
    message: string
    fields?: { field: string; message: string }[]
  }
}

const login = async (
  server: TestServer,
  email: string,
  password: string,
): Promise<{ response: TestResponse; cookie: string }> => {
  const response = await api(server, 'POST', '/api/auth/login', {
    body: { email, password },
  })
  const setCookie = response.headers['set-cookie']?.[0] ?? ''
  return { response, cookie: setCookie.split(';', 1)[0] ?? '' }
}

const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms))

const waitFor = async (
  condition: () => boolean,
  what: string,
  timeoutMs = 5000,
): Promise<void> => {
  const started = Date.now()
  while (!condition()) {
    if (Date.now() - started > timeoutMs) {
      throw new Error(`timed out waiting for ${what}`)
    }
    await sleep(20)
  }
}

const SECURITY_HEADER_NAMES = [
  'content-security-policy',
  'x-content-type-options',
  'referrer-policy',
  'cross-origin-opener-policy',
  'cross-origin-resource-policy',
  'permissions-policy',
  'x-frame-options',
] as const

const assertSecurityHeaders = (headers: IncomingHttpHeaders): void => {
  for (const name of SECURITY_HEADER_NAMES) {
    assert.ok(headers[name] !== undefined, `missing security header ${name}`)
  }
  assert.equal(headers['x-content-type-options'], 'nosniff')
  assert.equal(headers['x-frame-options'], 'DENY')
}

// An SSE client: raw http.request, collecting the stream text.
const openEvents = (
  server: TestServer,
  cookie: string,
): {
  response: Promise<IncomingMessage>
  text: () => string
  close: () => void
} => {
  const chunks: string[] = []
  let resolveResponse: (res: IncomingMessage) => void = () => {}
  const response = new Promise<IncomingMessage>((resolve) => {
    resolveResponse = resolve
  })
  const req = http.request(
    {
      host: '127.0.0.1',
      port: server.port,
      path: '/api/events',
      method: 'GET',
      headers: { Cookie: cookie },
    },
    (res) => {
      res.on('data', (chunk: Buffer) => chunks.push(chunk.toString('utf8')))
      resolveResponse(res)
    },
  )
  req.end()
  return {
    response,
    text: () => chunks.join(''),
    close: () => req.destroy(),
  }
}

describe('tier-2 server: auth, sessions and /api/me', () => {
  let server: TestServer
  before(async () => {
    server = await startServer({ seed: { email: EMAIL, password: PASSWORD } })
  })
  after(() => server.close())

  it('refuses /api/me without a session, in the error shape', async () => {
    const res = await api(server, 'GET', '/api/me')
    assert.equal(res.status, 401)
    assert.deepEqual(json<ErrorBody>(res), {
      error: { code: 'unauthorized', message: 'Authentication required' },
    })
    assert.equal(res.headers['cache-control'], 'no-store')
    assertSecurityHeaders(res.headers)
  })

  it('refuses a garbage session cookie', async () => {
    const res = await api(server, 'GET', '/api/me', {
      cookie: '__Host-rm5k_session=not-a-real-token',
    })
    assert.equal(res.status, 401)
  })

  it('logs in, sets the hardened session cookie and answers /api/me', async () => {
    const { response, cookie } = await login(server, EMAIL, PASSWORD)
    assert.equal(response.status, 204)
    assert.equal(response.text, '')
    const setCookie = response.headers['set-cookie']?.[0] ?? ''
    assert.match(
      setCookie,
      /^__Host-rm5k_session=[A-Za-z0-9_-]{43}; Path=\/; Max-Age=31536000; HttpOnly; Secure; SameSite=Lax$/,
    )
    assert.match(cookie, /^__Host-rm5k_session=[A-Za-z0-9_-]{43}$/)

    const me = await api(server, 'GET', '/api/me', { cookie })
    assert.equal(me.status, 200)
    const body = json<{ id: string; email: string; themeMode: string | null }>(
      me,
    )
    assert.equal(body.email, EMAIL)
    assert.equal(body.themeMode, null)
    assert.match(body.id, /^[0-9a-f-]{36}$/)
  })

  it('answers ONE generic 401 for a wrong password and an unknown email', async () => {
    const wrongPassword = await login(server, EMAIL, 'wrong password')
    assert.equal(wrongPassword.response.status, 401)
    const unknownEmail = await login(server, 'nobody@example.com', PASSWORD)
    assert.equal(unknownEmail.response.status, 401)
    assert.deepEqual(
      json<ErrorBody>(wrongPassword.response),
      json<ErrorBody>(unknownEmail.response),
    )
    assert.deepEqual(json<ErrorBody>(wrongPassword.response), {
      error: { code: 'invalid_credentials', message: 'Invalid credentials' },
    })
  })

  it('rejects a login body that is not {email, password}', async () => {
    const res = await api(server, 'POST', '/api/auth/login', {
      body: { email: EMAIL },
    })
    assert.equal(res.status, 400)
    assert.equal(json<ErrorBody>(res).error.code, 'validation')
  })

  it('logs in with a differently-cased email (owner decision 2027-01-01)', async () => {
    const { response, cookie } = await login(
      server,
      'Anna@Example.COM',
      PASSWORD,
    )
    assert.equal(response.status, 204)
    const me = await api(server, 'GET', '/api/me', { cookie })
    assert.equal(me.status, 200)
    assert.equal(json<{ email: string }>(me).email, EMAIL)
  })

  it('rejects a login email or password that is empty after trimming (phase-2 trim policy)', async () => {
    for (const body of [
      { email: '   ', password: PASSWORD },
      { email: EMAIL, password: '  ' },
    ]) {
      const res = await api(server, 'POST', '/api/auth/login', { body })
      assert.equal(res.status, 400, JSON.stringify(body))
      assert.equal(json<ErrorBody>(res).error.code, 'validation')
    }
  })

  it('persists themeMode through PATCH /api/me and validates it', async () => {
    const { cookie } = await login(server, EMAIL, PASSWORD)
    const patched = await api(server, 'PATCH', '/api/me', {
      cookie,
      body: { themeMode: 'dark' },
    })
    assert.equal(patched.status, 200)
    assert.equal(json<{ themeMode: string }>(patched).themeMode, 'dark')
    const me = await api(server, 'GET', '/api/me', { cookie })
    assert.equal(json<{ themeMode: string }>(me).themeMode, 'dark')

    for (const body of [{ themeMode: 'blue' }, {}, { themeMode: 42 }]) {
      const bad = await api(server, 'PATCH', '/api/me', { cookie, body })
      assert.equal(bad.status, 400, JSON.stringify(body))
      assert.equal(json<ErrorBody>(bad).error.code, 'validation')
    }
  })

  it('logs out: clears the cookie and kills the session server-side', async () => {
    const { cookie } = await login(server, EMAIL, PASSWORD)
    const res = await api(server, 'POST', '/api/auth/logout', { cookie })
    assert.equal(res.status, 204)
    const setCookie = res.headers['set-cookie']?.[0] ?? ''
    assert.match(setCookie, /^__Host-rm5k_session=; Path=\/; Max-Age=0;/)
    const me = await api(server, 'GET', '/api/me', { cookie })
    assert.equal(me.status, 401)
  })

  it('expires a session when the clock passes its expiry', async () => {
    let current = new Date('2026-12-31T10:00:00.000Z')
    const expiring = await startServer({
      now: () => current,
      seed: { email: EMAIL, password: PASSWORD },
    })
    try {
      const { cookie } = await login(expiring, EMAIL, PASSWORD)
      const me = await api(expiring, 'GET', '/api/me', { cookie })
      assert.equal(me.status, 200)
      // One year and a bit later (SESSION_MS is 365 days): expired.
      current = new Date('2028-02-15T10:00:00.000Z')
      const after = await api(expiring, 'GET', '/api/me', { cookie })
      assert.equal(after.status, 401)
    } finally {
      await expiring.close()
    }
  })
})

describe('tier-2 server: origin check, CSRF and content type (spec §7.4)', () => {
  let server: TestServer
  before(async () => {
    server = await startServer({ seed: { email: EMAIL, password: PASSWORD } })
  })
  after(() => server.close())

  it('refuses a mutation with no Origin header', async () => {
    const res = await api(server, 'POST', '/api/recipes', {
      body: { name: 'x' },
      origin: null,
    })
    assert.equal(res.status, 403)
    assert.equal(json<ErrorBody>(res).error.code, 'forbidden')
    assertSecurityHeaders(res.headers)
  })

  it('refuses an Origin that does not name the Host header', async () => {
    const res = await api(server, 'POST', '/api/recipes', {
      body: { name: 'x' },
      origin: 'https://evil.example',
    })
    assert.equal(res.status, 403)
  })

  it('refuses a non-canonical Origin', async () => {
    const res = await api(server, 'POST', '/api/recipes', {
      body: { name: 'x' },
      origin: 'null',
    })
    assert.equal(res.status, 403)
  })

  it('refuses a cross-site Sec-Fetch-Site', async () => {
    const res = await api(server, 'POST', '/api/recipes', {
      body: { name: 'x' },
      headers: { 'Sec-Fetch-Site': 'cross-site' },
    })
    assert.equal(res.status, 403)
  })

  it('passes the origin check and then fails auth without a session', async () => {
    const res = await api(server, 'POST', '/api/recipes', {
      body: { name: 'x' },
    })
    assert.equal(res.status, 401)
  })

  it('refuses a non-JSON content type on a mutation with 415', async () => {
    const { cookie } = await login(server, EMAIL, PASSWORD)
    const res = await api(server, 'POST', '/api/recipes', {
      cookie,
      rawBody: 'name=x',
      headers: { 'Content-Type': 'text/plain' },
    })
    assert.equal(res.status, 415)
    assert.equal(json<ErrorBody>(res).error.code, 'unsupported_media_type')
  })

  it('refuses an invalid JSON body with 400', async () => {
    const { cookie } = await login(server, EMAIL, PASSWORD)
    const res = await api(server, 'POST', '/api/recipes', {
      cookie,
      rawBody: '{not json',
    })
    assert.equal(res.status, 400)
    assert.equal(json<ErrorBody>(res).error.code, 'invalid_json')
  })
})

describe('tier-2 server: API version headers and 426 (ruling J)', () => {
  let server: TestServer
  before(async () => {
    server = await startServer({ seed: { email: EMAIL, password: PASSWORD } })
  })
  after(() => server.close())

  it('carries X-RM5K-API on /api/* and /version responses', async () => {
    const { cookie } = await login(server, EMAIL, PASSWORD)
    const recipes = await api(server, 'GET', '/api/recipes', { cookie })
    assert.equal(recipes.headers['x-rm5k-api'], '1')
    const version = await api(server, 'GET', '/version')
    assert.equal(version.headers['x-rm5k-api'], '1')
  })

  it('answers 426 to a client major below the server major, before auth', async () => {
    const res = await api(server, 'GET', '/api/recipes', {
      headers: { 'X-RM5K-API-Client': '0' },
    })
    assert.equal(res.status, 426)
    assert.equal(json<ErrorBody>(res).error.code, 'upgrade_required')
    assert.equal(res.headers['x-rm5k-api'], '1')
    assertSecurityHeaders(res.headers)
  })

  it('accepts an equal or higher client major', async () => {
    const { cookie } = await login(server, EMAIL, PASSWORD)
    for (const major of ['1', '2']) {
      const res = await api(server, 'GET', '/api/recipes', {
        cookie,
        headers: { 'X-RM5K-API-Client': major },
      })
      assert.equal(res.status, 200, major)
    }
  })
})

describe('tier-2 server: recipes (spec §7.3)', () => {
  let server: TestServer
  let cookie: string
  before(async () => {
    server = await startServer({ seed: { email: EMAIL, password: PASSWORD } })
    cookie = (await login(server, EMAIL, PASSWORD)).cookie
  })
  after(() => server.close())

  it('creates a recipe from {name} and reads it back', async () => {
    const created = await api(server, 'POST', '/api/recipes', {
      cookie,
      body: { name: 'Pancakes' },
    })
    assert.equal(created.status, 201)
    const recipe = json<Recipe>(created)
    assert.equal(recipe.name, 'Pancakes')
    assert.equal(recipe.persons, null)
    assert.equal(recipe.timeMinutes, null)
    assert.deepEqual(recipe.tags, [])
    assert.deepEqual(recipe.ingredients, [])
    assert.deepEqual(recipe.steps, [])
    assert.equal(typeof recipe.rev, 'number')
    assert.equal(typeof recipe.updatedAt, 'string')

    const fetched = await api(server, 'GET', `/api/recipes/${recipe.id}`, {
      cookie,
    })
    assert.equal(fetched.status, 200)
    assert.deepEqual(json<Recipe>(fetched), recipe)

    const list = await api(server, 'GET', '/api/recipes', { cookie })
    assert.equal(list.status, 200)
    assert.ok(
      json<Recipe[]>(list).some((item) => item.id === recipe.id),
      'the list contains the created recipe',
    )
  })

  it('validates the POST body and answers 400 with fields', async () => {
    for (const body of [{}, { name: '' }, { name: 42 }]) {
      const res = await api(server, 'POST', '/api/recipes', { cookie, body })
      assert.equal(res.status, 400, JSON.stringify(body))
      const error = json<ErrorBody>(res).error
      assert.equal(error.code, 'validation')
      assert.ok((error.fields?.length ?? 0) > 0)
    }
  })

  it('answers 404 for an unknown recipe', async () => {
    const res = await api(server, 'GET', '/api/recipes/no-such-id', { cookie })
    assert.equal(res.status, 404)
    assert.equal(json<ErrorBody>(res).error.code, 'not_found')
  })

  it('full-replaces via PUT with If-Match and refuses a stale rev with 412', async () => {
    const created = json<Recipe>(
      await api(server, 'POST', '/api/recipes', {
        cookie,
        body: { name: 'Soup' },
      }),
    )
    const replacement = {
      name: 'Soup v2',
      persons: '4',
      timeMinutes: '30 min',
      tags: ['dinner', 'warm'],
      notes: 'Better',
      source: 'https://example.com/soup',
      ingredients: [
        { id: 'i1', text: 'Stock', enabled: true },
        { id: 'i2', text: 'Creme fraiche', enabled: false },
      ],
      steps: [{ id: 's1', text: 'Simmer', enabled: true }],
    }
    const put = await api(server, 'PUT', `/api/recipes/${created.id}`, {
      cookie,
      headers: { 'If-Match': String(created.rev) },
      body: replacement,
    })
    assert.equal(put.status, 200)
    const updated = json<Recipe>(put)
    assert.equal(updated.name, 'Soup v2')
    assert.equal(updated.persons, '4')
    assert.deepEqual(updated.tags, ['dinner', 'warm'])
    assert.equal(updated.ingredients.length, 2)
    assert.notEqual(updated.rev, created.rev)

    // The same If-Match is now stale.
    const stale = await api(server, 'PUT', `/api/recipes/${created.id}`, {
      cookie,
      headers: { 'If-Match': String(created.rev) },
      body: replacement,
    })
    assert.equal(stale.status, 412)
    assert.equal(json<ErrorBody>(stale).error.code, 'precondition_failed')

    // No If-Match at all is also a 412.
    const missing = await api(server, 'PUT', `/api/recipes/${created.id}`, {
      cookie,
      body: replacement,
    })
    assert.equal(missing.status, 412)

    // An unknown recipe is 404 whatever the precondition.
    const unknown = await api(server, 'PUT', '/api/recipes/no-such-id', {
      cookie,
      headers: { 'If-Match': '1' },
      body: replacement,
    })
    assert.equal(unknown.status, 404)
  })

  it('patches ingredient and step lines through {enabled}', async () => {
    const created = json<Recipe>(
      await api(server, 'POST', '/api/recipes', {
        cookie,
        body: { name: 'Salad' },
      }),
    )
    const withLines = json<Recipe>(
      await api(server, 'PUT', `/api/recipes/${created.id}`, {
        cookie,
        headers: { 'If-Match': String(created.rev) },
        body: {
          name: 'Salad',
          ingredients: [{ id: 'i1', text: 'Lettuce', enabled: true }],
          steps: [{ id: 's1', text: 'Wash', enabled: true }],
        },
      }),
    )
    const patched = await api(
      server,
      'PATCH',
      `/api/recipes/${created.id}/ingredients/i1`,
      { cookie, body: { enabled: false } },
    )
    assert.equal(patched.status, 200)
    assert.equal(json<Recipe>(patched).ingredients[0]?.enabled, false)

    const stepPatched = await api(
      server,
      'PATCH',
      `/api/recipes/${created.id}/steps/s1`,
      { cookie, body: { enabled: false } },
    )
    assert.equal(stepPatched.status, 200)
    assert.equal(json<Recipe>(stepPatched).steps[0]?.enabled, false)
    assert.equal(json<Recipe>(stepPatched).rev === withLines.rev, false)

    const badValue = await api(
      server,
      'PATCH',
      `/api/recipes/${created.id}/ingredients/i1`,
      { cookie, body: { enabled: 'no' } },
    )
    assert.equal(badValue.status, 400)

    const unknownLine = await api(
      server,
      'PATCH',
      `/api/recipes/${created.id}/ingredients/nope`,
      { cookie, body: { enabled: true } },
    )
    assert.equal(unknownLine.status, 404)

    const unknownRecipe = await api(
      server,
      'PATCH',
      '/api/recipes/nope/ingredients/i1',
      { cookie, body: { enabled: true } },
    )
    assert.equal(unknownRecipe.status, 404)
  })

  it('bulk-deletes through POST /api/recipes/delete in one transaction', async () => {
    const first = json<Recipe>(
      await api(server, 'POST', '/api/recipes', {
        cookie,
        body: { name: 'Bulk one' },
      }),
    )
    const second = json<Recipe>(
      await api(server, 'POST', '/api/recipes', {
        cookie,
        body: { name: 'Bulk two' },
      }),
    )
    const res = await api(server, 'POST', '/api/recipes/delete', {
      cookie,
      body: { ids: [first.id, second.id] },
    })
    assert.equal(res.status, 204)
    for (const id of [first.id, second.id]) {
      const gone = await api(server, 'GET', `/api/recipes/${id}`, { cookie })
      assert.equal(gone.status, 404)
    }

    const unknown = await api(server, 'POST', '/api/recipes/delete', {
      cookie,
      body: { ids: ['no-such-id'] },
    })
    assert.equal(unknown.status, 404)

    const badShape = await api(server, 'POST', '/api/recipes/delete', {
      cookie,
      body: { ids: 'not-an-array' },
    })
    assert.equal(badShape.status, 400)
  })
})

describe('tier-2 server: meal plans (spec §7.3)', () => {
  let server: TestServer
  let cookie: string
  before(async () => {
    server = await startServer({ seed: { email: EMAIL, password: PASSWORD } })
    cookie = (await login(server, EMAIL, PASSWORD)).cookie
  })
  after(() => server.close())

  it('runs the whole plan lifecycle', async () => {
    const created = await api(server, 'POST', '/api/meal-plans', {
      cookie,
      body: { name: 'Week 1' },
    })
    assert.equal(created.status, 201)
    const plan = json<MealPlan>(created)
    assert.equal(plan.name, 'Week 1')
    assert.equal(plan.startDate, null) // ruling G / R-1.1-1
    assert.deepEqual(plan.days, [])

    const fetched = await api(server, 'GET', `/api/meal-plans/${plan.id}`, {
      cookie,
    })
    assert.equal(fetched.status, 200)
    assert.deepEqual(json<MealPlan>(fetched), plan)

    const renamed = await api(server, 'PATCH', `/api/meal-plans/${plan.id}`, {
      cookie,
      body: { name: 'Week one' },
    })
    assert.equal(renamed.status, 200)
    assert.equal(json<MealPlan>(renamed).name, 'Week one')

    const dated = await api(server, 'PATCH', `/api/meal-plans/${plan.id}`, {
      cookie,
      body: { startDate: '2026-01-05' },
    })
    assert.equal(dated.status, 200)
    assert.equal(json<MealPlan>(dated).startDate, '2026-01-05')

    const dayAdded = await api(
      server,
      'POST',
      `/api/meal-plans/${plan.id}/days`,
      { cookie },
    )
    assert.equal(dayAdded.status, 200)
    const withDay = json<MealPlan>(dayAdded)
    assert.equal(withDay.days.length, 1)
    const day = withDay.days[0]
    assert.ok(day !== undefined)
    assert.equal(day.breakfast, null)
    assert.equal(day.lunch, null)
    assert.equal(day.dinner, null)

    const dinnerSet = await api(
      server,
      'PUT',
      `/api/meal-plans/${plan.id}/days/${day.id}/dinner`,
      { cookie, body: { value: { text: 'Soup' } } },
    )
    assert.equal(dinnerSet.status, 200)
    assert.deepEqual(json<MealPlan>(dinnerSet).days[0]?.dinner, {
      text: 'Soup',
    })

    const recipeSet = await api(
      server,
      'PUT',
      `/api/meal-plans/${plan.id}/days/${day.id}/lunch`,
      { cookie, body: { value: { recipeId: 'some-recipe-id' } } },
    )
    assert.equal(recipeSet.status, 200)
    assert.deepEqual(json<MealPlan>(recipeSet).days[0]?.lunch, {
      recipeId: 'some-recipe-id',
    })

    const cleared = await api(
      server,
      'PUT',
      `/api/meal-plans/${plan.id}/days/${day.id}/dinner`,
      { cookie, body: { value: null } },
    )
    assert.equal(cleared.status, 200)
    assert.equal(json<MealPlan>(cleared).days[0]?.dinner, null)

    const dayDeleted = await api(
      server,
      'DELETE',
      `/api/meal-plans/${plan.id}/days/${day.id}`,
      { cookie },
    )
    assert.equal(dayDeleted.status, 200)
    assert.deepEqual(json<MealPlan>(dayDeleted).days, [])

    const deleted = await api(server, 'DELETE', `/api/meal-plans/${plan.id}`, {
      cookie,
    })
    assert.equal(deleted.status, 204)
    const gone = await api(server, 'GET', `/api/meal-plans/${plan.id}`, {
      cookie,
    })
    assert.equal(gone.status, 404)
  })

  it('validates plan writes in full and partial mode', async () => {
    const badPost = await api(server, 'POST', '/api/meal-plans', {
      cookie,
      body: {},
    })
    assert.equal(badPost.status, 400)

    const plan = json<MealPlan>(
      await api(server, 'POST', '/api/meal-plans', {
        cookie,
        body: { name: 'Week 2' },
      }),
    )
    // Partial mode: at least one of name, startDate.
    const empty = await api(server, 'PATCH', `/api/meal-plans/${plan.id}`, {
      cookie,
      body: {},
    })
    assert.equal(empty.status, 400)
    const badDate = await api(server, 'PATCH', `/api/meal-plans/${plan.id}`, {
      cookie,
      body: { startDate: '01-05-2026' },
    })
    assert.equal(badDate.status, 400)
    const unknown = await api(server, 'PATCH', '/api/meal-plans/nope', {
      cookie,
      body: { name: 'x' },
    })
    assert.equal(unknown.status, 404)
  })

  it('rejects a days field in POST and PATCH bodies, pointing at the day endpoints (phase-2 call)', async () => {
    const days = [
      { id: 'd1', breakfast: null, lunch: null, dinner: { text: 'Soup' } },
    ]
    const post = await api(server, 'POST', '/api/meal-plans', {
      cookie,
      body: { name: 'Week 4', days },
    })
    assert.equal(post.status, 400)
    const postError = json<ErrorBody>(post)
    assert.equal(postError.error.code, 'validation')
    assert.deepEqual(
      postError.error.fields?.map((f) => f.field),
      ['days'],
    )
    assert.match(
      postError.error.fields?.[0]?.message ?? '',
      /\/api\/meal-plans\/:id\/days/,
    )

    const plan = json<MealPlan>(
      await api(server, 'POST', '/api/meal-plans', {
        cookie,
        body: { name: 'Week 5' },
      }),
    )
    const patch = await api(server, 'PATCH', `/api/meal-plans/${plan.id}`, {
      cookie,
      body: { name: 'Week 5b', days },
    })
    assert.equal(patch.status, 400)
    assert.equal(json<ErrorBody>(patch).error.code, 'validation')
    // The plan is untouched by the refused write.
    const fetched = await api(server, 'GET', `/api/meal-plans/${plan.id}`, {
      cookie,
    })
    assert.equal(json<MealPlan>(fetched).name, 'Week 5')
  })

  it('validates meal values and refuses unknown days, slots and plans', async () => {
    const plan = json<MealPlan>(
      await api(server, 'POST', '/api/meal-plans', {
        cookie,
        body: { name: 'Week 3' },
      }),
    )
    const withDay = json<MealPlan>(
      await api(server, 'POST', `/api/meal-plans/${plan.id}/days`, { cookie }),
    )
    const day = withDay.days[0]
    assert.ok(day !== undefined)

    const both = await api(
      server,
      'PUT',
      `/api/meal-plans/${plan.id}/days/${day.id}/breakfast`,
      { cookie, body: { value: { text: 'a', recipeId: 'b' } } },
    )
    assert.equal(both.status, 400)
    assert.equal(json<ErrorBody>(both).error.code, 'validation')

    const badSlot = await api(
      server,
      'PUT',
      `/api/meal-plans/${plan.id}/days/${day.id}/brunch`,
      { cookie, body: { value: null } },
    )
    assert.equal(badSlot.status, 404)

    const badDay = await api(
      server,
      'PUT',
      `/api/meal-plans/${plan.id}/days/nope/dinner`,
      { cookie, body: { value: null } },
    )
    assert.equal(badDay.status, 404)

    const badPlan = await api(server, 'POST', '/api/meal-plans/nope/days', {
      cookie,
    })
    assert.equal(badPlan.status, 404)
  })
})

describe('tier-2 server: shopping list and the order-write invariant (ruling I)', () => {
  let server: TestServer
  let cookie: string
  before(async () => {
    server = await startServer({ seed: { email: EMAIL, password: PASSWORD } })
    cookie = (await login(server, EMAIL, PASSWORD)).cookie
  })
  after(() => server.close())

  const addItem = async (text: string): Promise<ShoppingItem> => {
    const res = await api(server, 'POST', '/api/shopping-list', {
      cookie,
      body: { text },
    })
    assert.equal(res.status, 201)
    return json<ShoppingItem>(res)
  }

  const list = async (): Promise<ShoppingItem[]> => {
    const res = await api(server, 'GET', '/api/shopping-list', { cookie })
    assert.equal(res.status, 200)
    return json<ShoppingItem[]>(res)
  }

  const reorder = async (ids: string[]): Promise<TestResponse> =>
    api(server, 'PUT', '/api/shopping-list/order', { cookie, body: { ids } })

  // The describe shares one server; each test starts from an empty list.
  const clearList = async (): Promise<void> => {
    for (const item of await list()) {
      await api(server, 'DELETE', `/api/shopping-list/${item.id}`, { cookie })
    }
  }

  // The spec §7.3 invariant: positions always 1..n, no gaps, no item lost.
  const assertInvariant = (
    items: ShoppingItem[],
    expectedOrder: string[],
  ): void => {
    assert.deepEqual(
      items.map((item) => item.id),
      expectedOrder,
    )
    assert.deepEqual(
      items.map((item) => item.position),
      expectedOrder.map((_, index) => index + 1),
    )
  }

  it('adds, patches and deletes items with positions 1..n', async () => {
    await clearList()
    assert.deepEqual(await list(), [])
    const milk = await addItem('Milk')
    assert.equal(milk.position, 1)
    const eggs = await addItem('Eggs')
    assert.equal(eggs.position, 2)

    const patched = await api(
      server,
      'PATCH',
      `/api/shopping-list/${milk.id}`,
      {
        cookie,
        body: { text: 'Oat milk' },
      },
    )
    assert.equal(patched.status, 200)
    assert.equal(json<ShoppingItem>(patched).text, 'Oat milk')
    assert.equal(json<ShoppingItem>(patched).position, 1)

    const badPatch = await api(
      server,
      'PATCH',
      `/api/shopping-list/${milk.id}`,
      {
        cookie,
        body: { text: '' },
      },
    )
    assert.equal(badPatch.status, 400)
    const missingPatch = await api(server, 'PATCH', '/api/shopping-list/nope', {
      cookie,
      body: { text: 'x' },
    })
    assert.equal(missingPatch.status, 404)

    const deleted = await api(
      server,
      'DELETE',
      `/api/shopping-list/${milk.id}`,
      {
        cookie,
      },
    )
    assert.equal(deleted.status, 204)
    // Renormalised: no gap at position 1.
    assertInvariant(await list(), [eggs.id])

    const missingDelete = await api(
      server,
      'DELETE',
      '/api/shopping-list/nope',
      { cookie },
    )
    assert.equal(missingDelete.status, 404)

    const badPost = await api(server, 'POST', '/api/shopping-list', {
      cookie,
      body: { text: 42 },
    })
    assert.equal(badPost.status, 400)
  })

  it('merges a reorder that omits an item: never deletes, appends in previous relative order', async () => {
    await clearList()
    const a = await addItem('A')
    const b = await addItem('B')
    const c = await addItem('C')
    assertInvariant(await list(), [a.id, b.id, c.id])

    // Reorder submitting only [C, A]: B is omitted and must survive, appended
    // after the submitted ids in its previous relative order.
    const merged = await reorder([c.id, a.id])
    assert.equal(merged.status, 200)
    assertInvariant(json<ShoppingItem[]>(merged), [c.id, a.id, b.id])
    assertInvariant(await list(), [c.id, a.id, b.id])

    // Add during another device's drag: the new item appends at the end.
    const d = await addItem('D')
    assertInvariant(await list(), [c.id, a.id, b.id, d.id])

    // A full reorder takes the submitted order exactly.
    const full = await reorder([d.id, b.id, c.id, a.id])
    assert.equal(full.status, 200)
    assertInvariant(json<ShoppingItem[]>(full), [d.id, b.id, c.id, a.id])

    // Delete renormalises with no gaps.
    const deleted = await api(server, 'DELETE', `/api/shopping-list/${b.id}`, {
      cookie,
    })
    assert.equal(deleted.status, 204)
    assertInvariant(await list(), [d.id, c.id, a.id])

    // Omitting several items keeps their previous relative order.
    const partial = await reorder([a.id])
    assert.equal(partial.status, 200)
    assertInvariant(json<ShoppingItem[]>(partial), [a.id, d.id, c.id])
    assertInvariant(await list(), [a.id, d.id, c.id])
  })

  it('refuses unknown and duplicate ids in the order write with 400', async () => {
    await clearList()
    const item = await addItem('Solo')
    const unknown = await reorder([item.id, 'no-such-id'])
    assert.equal(unknown.status, 400)
    assert.equal(json<ErrorBody>(unknown).error.code, 'validation')
    const duplicate = await reorder([item.id, item.id])
    assert.equal(duplicate.status, 400)
    const badShape = await api(server, 'PUT', '/api/shopping-list/order', {
      cookie,
      body: { ids: 'not-an-array' },
    })
    assert.equal(badShape.status, 400)
    // The refusals changed nothing.
    assertInvariant(await list(), [item.id])
  })

  it('appends a recipe’s enabled ingredients in one transaction', async () => {
    const recipe = json<Recipe>(
      await api(server, 'POST', '/api/recipes', {
        cookie,
        body: { name: 'From-recipe soup' },
      }),
    )
    const withLines = json<Recipe>(
      await api(server, 'PUT', `/api/recipes/${recipe.id}`, {
        cookie,
        headers: { 'If-Match': String(recipe.rev) },
        body: {
          name: 'From-recipe soup',
          ingredients: [
            { id: 'i1', text: 'Stock', enabled: true },
            { id: 'i2', text: 'Salt', enabled: false },
            { id: 'i3', text: 'Leek', enabled: true },
          ],
        },
      }),
    )
    assert.equal(withLines.ingredients.length, 3)

    const before = await list()
    const res = await api(
      server,
      'POST',
      `/api/shopping-list/from-recipe/${recipe.id}`,
      { cookie },
    )
    assert.equal(res.status, 201)
    const created = json<ShoppingItem[]>(res)
    assert.deepEqual(
      created.map((item) => item.text),
      ['Stock', 'Leek'],
    )
    const after = await list()
    assert.equal(after.length, before.length + 2)
    assert.deepEqual(
      after.slice(before.length).map((item) => item.text),
      ['Stock', 'Leek'],
    )
    assertInvariant(
      after,
      after.map((item) => item.id),
    )

    const missing = await api(
      server,
      'POST',
      '/api/shopping-list/from-recipe/nope',
      { cookie },
    )
    assert.equal(missing.status, 404)
  })
})

describe('tier-2 server: SSE events (rulings G, H, M)', () => {
  let server: TestServer
  let cookie: string
  before(async () => {
    server = await startServer({ seed: { email: EMAIL, password: PASSWORD } })
    cookie = (await login(server, EMAIL, PASSWORD)).cookie
  })
  after(() => server.close())

  it('refuses /api/events without a session', async () => {
    const res = await api(server, 'GET', '/api/events')
    assert.equal(res.status, 401)
  })

  it('streams text/event-stream with the retry hint and security headers', async () => {
    const events = openEvents(server, cookie)
    try {
      const res = await events.response
      assert.equal(res.statusCode, 200)
      assert.match(res.headers['content-type'] ?? '', /^text\/event-stream/)
      assert.equal(res.headers['cache-control'], 'no-store')
      assertSecurityHeaders(res.headers)
      await waitFor(() => events.text().includes('retry:'), 'the retry hint')
    } finally {
      events.close()
    }
  })

  it('delivers an event after a domain mutation, with the bumped rev', async () => {
    const events = openEvents(server, cookie)
    try {
      await events.response
      await waitFor(() => events.text().includes('retry:'), 'the retry hint')
      const created = await api(server, 'POST', '/api/recipes', {
        cookie,
        body: { name: 'SSE soup' },
      })
      assert.equal(created.status, 201)
      const recipe = json<Recipe>(created)
      await waitFor(
        () => events.text().includes('"collection":"recipes"'),
        'the recipes event',
      )
      const dataLine = events
        .text()
        .split('\n')
        .find((line) => line.startsWith('data: '))
      assert.ok(dataLine !== undefined)
      const event = JSON.parse(dataLine.slice('data: '.length)) as {
        collection: string
        id?: string
        rev: number
      }
      assert.equal(event.collection, 'recipes')
      assert.equal(event.id, recipe.id)
      assert.equal(typeof event.rev, 'number')
      assert.ok(events.text().includes(`id: ${event.rev}`))
    } finally {
      events.close()
    }
  })

  it('emits no event for auth-adjacent writes (ruling H)', async () => {
    const events = openEvents(server, cookie)
    try {
      await events.response
      await waitFor(() => events.text().includes('retry:'), 'the retry hint')
      const patched = await api(server, 'PATCH', '/api/me', {
        cookie,
        body: { themeMode: 'light' },
      })
      assert.equal(patched.status, 200)
      await sleep(250)
      assert.ok(
        !events.text().includes('data: '),
        `no event expected, got: ${events.text()}`,
      )
      // A domain write still emits.
      await api(server, 'POST', '/api/shopping-list', {
        cookie,
        body: { text: 'SSE item' },
      })
      await waitFor(
        () => events.text().includes('"collection":"shopping-list"'),
        'the shopping-list event',
      )
    } finally {
      events.close()
    }
  })
})

describe('tier-2 server: headers, caching, gzip, static and SPA fallback', () => {
  let server: TestServer
  let cookie: string
  before(async () => {
    server = await startServer({ seed: { email: EMAIL, password: PASSWORD } })
    cookie = (await login(server, EMAIL, PASSWORD)).cookie
  })
  after(() => server.close())

  it('puts the frozen security headers on every response, static included (ruling A)', async () => {
    const targets: { path: string; cookie?: string }[] = [
      { path: '/api/recipes', cookie },
      { path: '/api/recipes' }, // 401
      { path: '/api/nope' }, // router 404
      { path: '/version' },
      { path: '/api/health' },
      { path: '/' }, // static index.html
      { path: '/recipes' }, // SPA fallback
      { path: '/missing.js' }, // static 404
      { path: '/assets/app-ABC12345.js' },
    ]
    for (const target of targets) {
      const res = await api(server, 'GET', target.path, {
        cookie: target.cookie,
      })
      assertSecurityHeaders(res.headers)
    }
    // And on the early rejections.
    const forbidden = await api(server, 'POST', '/api/recipes', {
      body: { name: 'x' },
      origin: null,
    })
    assertSecurityHeaders(forbidden.headers)
    const upgrade = await api(server, 'GET', '/api/recipes', {
      headers: { 'X-RM5K-API-Client': '0' },
    })
    assertSecurityHeaders(upgrade.headers)
  })

  it('sets Cache-Control per spec §7.3/§7.5 and ruling B', async () => {
    const cases: [string, string | undefined, string][] = [
      ['/api/recipes', cookie, 'no-store'],
      ['/api/health', undefined, 'no-store'],
      ['/version', undefined, 'no-store'], // ruling B: explicit, not the router's
      ['/', undefined, 'no-cache'],
      ['/sw.js', undefined, 'no-cache'],
      ['/manifest.webmanifest', undefined, 'no-cache'],
      ['/recipes', undefined, 'no-cache'], // SPA fallback serves index.html
      [
        '/assets/app-ABC12345.js',
        undefined,
        'public, max-age=31536000, immutable',
      ],
    ]
    for (const [path, sendCookie, expected] of cases) {
      const res = await api(server, 'GET', path, { cookie: sendCookie })
      assert.equal(res.headers['cache-control'], expected, path)
    }
  })

  it('serves static files, the SPA fallback and never falls back for /api/*', async () => {
    const index = await api(server, 'GET', '/')
    assert.equal(index.status, 200)
    assert.equal(index.text, INDEX_HTML)
    assert.match(index.headers['content-type'] ?? '', /^text\/html/)

    const spa = await api(server, 'GET', '/recipes')
    assert.equal(spa.status, 200)
    assert.equal(spa.text, INDEX_HTML)

    const deep = await api(server, 'GET', '/meal-plans/abc')
    assert.equal(deep.status, 200)
    assert.equal(deep.text, INDEX_HTML)

    const asset = await api(server, 'GET', '/assets/app-ABC12345.js')
    assert.equal(asset.status, 200)
    assert.match(asset.headers['content-type'] ?? '', /javascript/)

    const missingFile = await api(server, 'GET', '/missing.js')
    assert.equal(missingFile.status, 404)

    const missingApi = await api(server, 'GET', '/api/nope', { cookie })
    assert.equal(missingApi.status, 404)
    assert.equal(json<ErrorBody>(missingApi).error.code, 'not_found')

    // Unknown /api paths never fall back to the shell; without a session the
    // auth check answers first (401), which reveals nothing about routes.
    const missingApiAnon = await api(server, 'GET', '/api/nope')
    assert.equal(missingApiAnon.status, 401)

    const traversal = await api(server, 'GET', '/../etc/passwd')
    assert.equal(traversal.status, 404)
  })

  it('refuses non-GET requests against static paths with 405', async () => {
    const res = await api(server, 'POST', '/index.html', { body: {} })
    assert.equal(res.status, 405)
  })

  it('gzips when accepted, with Vary, and never gzips a 204 (ruling C)', async () => {
    const plain = await api(server, 'GET', '/')
    assert.equal(plain.headers['content-encoding'], undefined)
    assert.equal(plain.text, INDEX_HTML)

    const zipped = await api(server, 'GET', '/', {
      headers: { 'Accept-Encoding': 'gzip' },
    })
    assert.equal(zipped.headers['content-encoding'], 'gzip')
    assert.match(zipped.headers['vary'] ?? '', /Accept-Encoding/)
    assert.equal(gunzipSync(zipped.body).toString('utf8'), INDEX_HTML)

    const zippedApi = await api(server, 'GET', '/api/recipes', {
      cookie,
      headers: { 'Accept-Encoding': 'gzip' },
    })
    assert.equal(zippedApi.headers['content-encoding'], 'gzip')
    assert.match(zippedApi.headers['vary'] ?? '', /Accept-Encoding/)
    assert.deepEqual(gunzipSync(zippedApi.body).toString('utf8'), '[]')

    // A 204 has no body: never gzipped, no Vary.
    const loginRes = await api(server, 'POST', '/api/auth/login', {
      body: { email: EMAIL, password: PASSWORD },
      headers: { 'Accept-Encoding': 'gzip' },
    })
    assert.equal(loginRes.status, 204)
    assert.equal(loginRes.headers['content-encoding'], undefined)
    assert.equal(loginRes.headers['vary'], undefined)
  })

  it('answers /api/health and /version (ruling L)', async () => {
    const health = await api(server, 'GET', '/api/health')
    assert.equal(health.status, 200)
    assert.deepEqual(json(health), {
      ok: true,
      version: REVISION,
      schemaVersion: 1,
    })
    // Health is public: no session needed.
    const version = await api(server, 'GET', '/version')
    assert.equal(version.status, 200)
    assert.deepEqual(json(version), { commit: REVISION })
  })
})

describe('tier-2 server: /health alias and fail-closed health (ruling R-1.5-1)', () => {
  let server: TestServer
  before(async () => {
    server = await startServer({ seed: { email: EMAIL, password: PASSWORD } })
  })
  after(() => server.close())

  it('serves GET /health as a public alias of /api/health, same body', async () => {
    // No session: the host gates container health on this path.
    const alias = await api(server, 'GET', '/health')
    assert.equal(alias.status, 200)
    const apiHealth = await api(server, 'GET', '/api/health')
    assert.equal(apiHealth.status, 200)
    assert.deepEqual(json(alias), json(apiHealth))
    assert.deepEqual(json(alias), {
      ok: true,
      version: REVISION,
      schemaVersion: 1,
    })
    // Both paths go through the shared send path (ruling A).
    assertSecurityHeaders(alias.headers)
    // /health is not under /api/*: like /version it sets no-store
    // explicitly — a health answer must never be cached.
    assert.equal(alias.headers['cache-control'], 'no-store')
  })

  it('fails closed with 503 on BOTH paths when the health read is broken', async () => {
    // Break the meta read behind the running server: drop the meta table
    // through a second connection to the same database file (WAL allows it).
    const db = openDatabase(server.dbPath)
    db.exec('DROP TABLE meta')
    db.close()
    for (const path of ['/health', '/api/health']) {
      const res = await api(server, 'GET', path)
      assert.equal(res.status, 503, path)
      assert.deepEqual(json(res), {
        ok: false,
        version: REVISION,
        schemaVersion: null,
      })
      assertSecurityHeaders(res.headers)
    }
  })
})

describe('tier-2 server: request-body limits close the socket (ruling D)', () => {
  let server: TestServer
  let cookie: string
  before(async () => {
    server = await startServer({ seed: { email: EMAIL, password: PASSWORD } })
    cookie = (await login(server, EMAIL, PASSWORD)).cookie
  })
  after(() => server.close())

  it('answers 415 and closes the connection on a slow non-JSON client', async () => {
    const outcome = await new Promise<{
      status: number | null
      closed: boolean
    }>((resolve) => {
      let status: number | null = null
      let closed = false
      const req = http.request(
        {
          host: '127.0.0.1',
          port: server.port,
          path: '/api/recipes',
          method: 'POST',
          headers: {
            Origin: server.origin,
            Cookie: cookie,
            'Content-Type': 'text/plain',
            'Content-Length': '1000000',
          },
        },
        (res) => {
          status = res.statusCode ?? null
          res.on('data', () => {})
          res.on('end', () => {
            closed = true
            resolve({ status, closed })
          })
          res.on('close', () => {
            closed = true
            resolve({ status, closed })
          })
        },
      )
      req.on('error', () => {
        closed = true
        resolve({ status, closed })
      })
      // Headers only: the body never arrives. The server must not wait.
      req.flushHeaders()
    })
    assert.equal(outcome.status, 415)
    assert.equal(outcome.closed, true)
  })

  it('answers 413 and closes the connection when the body passes the limit', async () => {
    const outcome = await new Promise<{
      status: number | null
      closed: boolean
    }>((resolve) => {
      let status: number | null = null
      let settled = false
      const settle = (): void => {
        if (!settled) {
          settled = true
          resolve({ status, closed: true })
        }
      }
      const req = http.request(
        {
          host: '127.0.0.1',
          port: server.port,
          path: '/api/recipes',
          method: 'POST',
          headers: {
            Origin: server.origin,
            Cookie: cookie,
            'Content-Type': 'application/json',
            'Content-Length': '2000000',
          },
        },
        (res) => {
          status = res.statusCode ?? null
          res.on('data', () => {})
          res.on('end', settle)
          res.on('close', settle)
        },
      )
      req.on('error', settle)
      // One chunk over the 1 MiB limit, then silence: never req.end().
      req.write(Buffer.alloc(1024 * 1024 + 1, 0x78))
    })
    assert.equal(outcome.status, 413)
    assert.equal(outcome.closed, true)
  })
})

describe('tier-2 server: login rate limiting (ruling E)', () => {
  it('limits per IP+email with 429 + Retry-After, before verifying credentials', async () => {
    const server = await startServer({
      seed: { email: 'limit@example.com', password: 'right password' },
    })
    try {
      for (let attempt = 1; attempt <= 5; attempt++) {
        const res = await login(server, 'limit@example.com', 'wrong')
        assert.equal(res.response.status, 401, `attempt ${attempt}`)
      }
      // The 6th attempt is limited even with the CORRECT password: the
      // limiter runs before verifyLogin (ruling E).
      const limited = await login(server, 'limit@example.com', 'right password')
      assert.equal(limited.response.status, 429)
      assert.equal(json<ErrorBody>(limited.response).error.code, 'rate_limited')
      const retryAfter = limited.response.headers['retry-after']
      assert.ok(retryAfter !== undefined)
      assert.match(String(retryAfter), /^\d+$/)
      assert.ok(Number(retryAfter) >= 1)
    } finally {
      await server.close()
    }
  })

  it('shares one limiter window across email case variants (canonical key, review fix)', async () => {
    // Account resolution is case-insensitive (owner decision 2027-01-01), so
    // the limiter key must be canonicalized the same way — otherwise each
    // letter-case variant of the victim email is a fresh 5-attempt window
    // against the same account, multiplying the guess budget. Whitespace
    // stays exact: resolution is whitespace-exact too, so whitespace variants
    // never reach the account.
    const server = await startServer({
      seed: { email: 'case@example.com', password: 'right password' },
    })
    try {
      const variants = [
        'Case@Example.com',
        'case@EXAMPLE.com',
        'CASE@example.COM',
        'case@Example.COM',
        'Case@example.com',
      ]
      for (const [index, email] of variants.entries()) {
        const res = await login(server, email, 'wrong')
        assert.equal(res.response.status, 401, `variant ${index}: ${email}`)
      }
      // The 6th attempt — any casing, even with the CORRECT password — is
      // limited: every variant shares the canonical lowercase key.
      const limited = await login(server, 'cAsE@eXample.COM', 'right password')
      assert.equal(limited.response.status, 429)
      assert.equal(json<ErrorBody>(limited.response).error.code, 'rate_limited')
    } finally {
      await server.close()
    }
  })
})

describe('tier-2 server: request logging (ruling K)', () => {
  let server: TestServer
  before(async () => {
    server = await startServer({ seed: { email: EMAIL, password: PASSWORD } })
  })
  after(() => server.close())

  it('writes one JSON line per request and never logs user data', async () => {
    const { cookie } = await login(server, EMAIL, PASSWORD)
    const token = cookie.split('=', 2)[1] ?? ''
    assert.ok(token.length > 0)
    await api(server, 'GET', '/api/me', { cookie })
    await api(server, 'POST', '/api/recipes', {
      cookie,
      body: { name: 'LeakCheck Recipe 9000' },
    })
    await api(server, 'GET', '/api/me') // 401 line
    await api(server, 'POST', '/api/recipes', {
      body: { name: 'x' },
      origin: null, // 403 line
    })

    assert.ok(server.logs.length >= 5)
    for (const line of server.logs) {
      // One JSON line per request, with the spec §7.4 fields.
      const parsed = JSON.parse(line) as Record<string, unknown>
      assert.equal(typeof parsed['method'], 'string')
      assert.equal(typeof parsed['path'], 'string')
      assert.equal(typeof parsed['status'], 'number')
      assert.equal(typeof parsed['ms'], 'number')
      assert.ok('user' in parsed)
      // Never bodies, cookies or header values (spec §7.4 leak rule).
      assert.ok(!line.includes(EMAIL), line)
      assert.ok(!line.includes(PASSWORD), line)
      assert.ok(!line.includes(token), line)
      assert.ok(!line.includes('LeakCheck Recipe 9000'), line)
      assert.ok(!line.includes('__Host-rm5k_session'), line)
    }
  })
})
