import { addAuthRoutes } from './api/auth.ts'
import { setRequestUser } from './api/common.ts'
import { addMeRoutes } from './api/me.ts'
import { addMealPlanRoutes } from './api/meal-plans.ts'
import { addRecipeRoutes } from './api/recipes.ts'
import { addShoppingListRoutes } from './api/shopping-list.ts'
import { makeLoginLimiter } from './auth/limiter.ts'
import { sessionCookieValue, sessionUser } from './auth/session.ts'
import type { User } from './auth/users.ts'
import { applyMigrations } from './db/migrate.ts'
import { openDatabase } from './db/open.ts'
import { makeHub } from './events/hub.ts'
import { ApiError, errorReply } from './http/errors.ts'
import { crossSiteProblem } from './http/origin.ts'
import { jsonReply } from './http/reply.ts'
import type { Reply } from './http/reply.ts'
import { Router } from './http/router.ts'
import { isApiPath, mergedHeaders, sendReply } from './http/send.ts'
import { serveStatic } from './http/static.ts'
import http from 'node:http'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { DatabaseSync } from 'node:sqlite'

// The assembled server (Task 1.5): createServer(config) wires everything
// from Tasks 0.3–1.4 into the spec §7.3 API — router, auth, origin check,
// API-version headers, SSE, static serving, gzip, logging — and returns the
// http.Server. main.ts supplies the env config; the tier-2 tests drive this
// directly on 127.0.0.1 with an ephemeral port.
//
// Request pipeline, in order (interpretation calls, flagged in the report):
// 1. 426 on /api/*, /version and /health when X-RM5K-API-Client is a lower
//    major.
// 2. The §7.4 origin check on every non-GET request (403).
// 3. Auth on /api/* except POST /api/auth/login and GET /api/health (401).
// 4. /api/events (SSE), the router (/api/* + /version + /health), or static
//    serving with the SPA fallback (GET only; other methods 405).

// The server's API major (spec §7.3: X-RM5K-API). Bumped deliberately when
// the API breaks; main.ts passes it to createServer.
export const API_MAJOR = 1

export type ServerConfig = {
  readonly dbPath: string
  readonly staticDir: string
  readonly revision: string
  readonly apiMajor: number
  /** Injected clock (house rule: fakes, not mocks). Defaults to new Date(). */
  readonly now?: () => Date
  /** Log line sink. Defaults to one JSON line per request on stdout. */
  readonly log?: (line: string) => void
}

// Every /api/* route except the login and the public health check requires a
// session. /version, /health (the alias, not under /api/*) and static are
// public (CI polls /version; the host gates container health on /health).
const requiresAuth = (method: string, path: string): boolean =>
  !(method === 'POST' && path === '/api/auth/login') &&
  !(method === 'GET' && path === '/api/health')

// A present, well-formed X-RM5K-API-Client major; anything else is ignored
// (interpretation call, flagged in the report: the spec only defines the
// lower-major → 426 case). A header sent twice arrives as a list.
const clientMajor = (header: string | string[] | undefined): number | null => {
  const text = Array.isArray(header) ? header.join(',') : header
  if (text === undefined || !/^\d+$/.test(text)) return null
  return Number(text)
}

// GET /api/health (spec §7.3): {ok, version, schemaVersion}, failing closed
// with 503 when the database cannot be read (host contract item 6).
const healthReply = (db: DatabaseSync, revision: string): Reply => {
  try {
    const row = db
      .prepare("SELECT value FROM meta WHERE key = 'schema_version'")
      .get() as { value: string } | undefined
    return jsonReply(200, {
      ok: true,
      version: revision,
      schemaVersion: row === undefined ? null : Number(row.value),
    })
  } catch {
    return jsonReply(503, { ok: false, version: revision, schemaVersion: null })
  }
}

// Stringifying an unknown throw for the log line without leaning on Object's
// default toString: Errors give name + message (the stack is logged
// separately), strings pass through, anything else goes through JSON.
const describeError = (error: unknown): string => {
  if (error instanceof Error) return `${error.name}: ${error.message}`
  if (typeof error === 'string') return error
  try {
    return JSON.stringify(error) ?? Object.prototype.toString.call(error)
  } catch {
    return Object.prototype.toString.call(error)
  }
}

export const createServer = (config: ServerConfig): http.Server => {
  const now = config.now ?? (() => new Date())
  const log =
    config.log ?? ((line: string) => process.stdout.write(`${line}\n`))
  const db = openDatabase(config.dbPath)
  applyMigrations(db)
  const hub = makeHub()
  const limiter = makeLoginLimiter(now)
  const deps = { db, hub, now }
  const apiHeaders = { 'X-RM5K-API': String(config.apiMajor) }

  const router = new Router(apiHeaders)
  addAuthRoutes(router, { ...deps, limiter })
  addMeRoutes(router, deps)
  addRecipeRoutes(router, deps)
  addMealPlanRoutes(router, deps)
  addShoppingListRoutes(router, deps)
  router.add('GET', '/api/health', () => healthReply(db, config.revision))
  // Ruling R-1.5-1: /health is an alias of /api/health serving the SAME
  // fail-closed handler — spec §3/§10.2/§11 name /health literally, §7.3
  // names /api/health; serving both satisfies every reader, and the phase-4
  // app declaration documents the path. Public like /api/health (not under
  // /api/*, so no auth). Not under /api/* either, so like /version it sets
  // Cache-Control: no-store explicitly — a health answer must never be
  // cached, and today /health would otherwise fall through to the SPA
  // fallback and answer 200 with index.html.
  router.add('GET', '/health', () => {
    const reply = healthReply(db, config.revision)
    return {
      ...reply,
      headers: { ...reply.headers, 'Cache-Control': 'no-store' },
    }
  })
  // Ruling B: /version is not under /api/*, so the router adds no
  // Cache-Control; the route sets no-store explicitly (CI polls it).
  router.add('GET', '/version', () =>
    jsonReply(
      200,
      { commit: config.revision },
      { 'Cache-Control': 'no-store' },
    ),
  )

  // One JSON line per request (spec §7.4): method, path (never the query),
  // status, ms, user id — never bodies, cookies or header values. Errors
  // carry their stack.
  const logRequest = (
    method: string,
    path: string,
    status: number,
    started: number,
    user: User | null,
    error?: unknown,
  ): void => {
    const line: Record<string, unknown> = {
      method,
      path,
      status,
      ms: now().getTime() - started,
      user: user?.id ?? null,
    }
    if (error !== undefined) {
      line.error = describeError(error)
      if (error instanceof Error && error.stack !== undefined) {
        line.stack = error.stack
      }
    }
    log(JSON.stringify(line))
  }

  const handleEvents = async (
    request: IncomingMessage,
    response: ServerResponse,
    method: string,
  ): Promise<{ status: number; user: User | null }> => {
    const path = '/api/events'
    if (method !== 'GET') {
      const status = await sendReply(
        request,
        response,
        path,
        jsonReply(
          405,
          {
            error: {
              code: 'method_not_allowed',
              message: 'Method not allowed',
            },
          },
          { Allow: 'GET' },
        ),
        apiHeaders,
      )
      return { status, user: null }
    }
    const token = sessionCookieValue(request.headers.cookie)
    const user = token === null ? null : sessionUser(db, token, now())
    if (user === null) {
      const status = await sendReply(
        request,
        response,
        path,
        errorReply(
          new ApiError(401, 'unauthorized', 'Authentication required'),
        ),
        apiHeaders,
      )
      return { status, user: null }
    }
    setRequestUser(request, user)
    // Streaming, never cached, straight to the network: no Content-Length,
    // no gzip, no router Reply. The frozen security headers still apply
    // (ruling A), merged last through the shared helper.
    response.writeHead(
      200,
      mergedHeaders(
        path,
        {
          'Content-Type': 'text/event-stream',
          'Cache-Control': 'no-store',
        },
        apiHeaders,
      ),
    )
    hub.subscribe(response)
    return { status: 200, user }
  }

  const handle = async (
    request: IncomingMessage,
    response: ServerResponse,
  ): Promise<void> => {
    const started = now().getTime()
    const method = (request.method ?? 'GET').toUpperCase()
    const path = (request.url ?? '/').split('?', 1)[0] ?? '/'
    const apiSurface =
      isApiPath(path) || path === '/version' || path === '/health'
    let user: User | null = null
    let status: number
    try {
      const major = clientMajor(request.headers['x-rm5k-api-client'])
      if (apiSurface && major !== null && major < config.apiMajor) {
        status = await sendReply(
          request,
          response,
          path,
          jsonReply(426, {
            error: {
              code: 'upgrade_required',
              message: `Client API major ${major} is below the server's ${config.apiMajor}`,
            },
          }),
          apiHeaders,
        )
        logRequest(method, path, status, started, user)
        return
      }
      if (method !== 'GET') {
        const problem = crossSiteProblem(request.headers)
        if (problem !== null) {
          status = await sendReply(
            request,
            response,
            path,
            jsonReply(403, {
              error: {
                code: 'forbidden',
                message: `Cross-site request refused: ${problem}`,
              },
            }),
            apiSurface ? apiHeaders : {},
          )
          logRequest(method, path, status, started, user)
          return
        }
      }
      if (path === '/api/events') {
        const events = await handleEvents(request, response, method)
        status = events.status
        user = events.user
        logRequest(method, path, status, started, user)
        return
      }
      if (apiSurface) {
        if (isApiPath(path) && requiresAuth(method, path)) {
          const token = sessionCookieValue(request.headers.cookie)
          const resolved = token === null ? null : sessionUser(db, token, now())
          if (resolved === null) {
            status = await sendReply(
              request,
              response,
              path,
              errorReply(
                new ApiError(401, 'unauthorized', 'Authentication required'),
              ),
              apiHeaders,
            )
            logRequest(method, path, status, started, user)
            return
          }
          user = resolved
          setRequestUser(request, resolved)
        }
        status = await router.handle(request, response)
        logRequest(method, path, status, started, user)
        return
      }
      if (method !== 'GET') {
        status = await sendReply(
          request,
          response,
          path,
          jsonReply(
            405,
            {
              error: {
                code: 'method_not_allowed',
                message: 'Method not allowed',
              },
            },
            { Allow: 'GET' },
          ),
        )
      } else {
        // Static replies go through the same shared write path as router
        // replies, so the frozen security headers are merged last on them
        // too (ruling A); serveStatic's Reply is never written raw.
        const reply = await serveStatic(config.staticDir, request.url ?? '/')
        status = await sendReply(request, response, path, reply)
      }
      logRequest(method, path, status, started, user)
    } catch (error) {
      // The router re-throws unexpected handler errors after writing its
      // generic 500; anything else (static read failure, a dead socket) is
      // answered here if no response has gone out yet. Either way the error
      // is logged with its stack (fail loudly).
      status = 500
      if (!response.headersSent) {
        try {
          await sendReply(
            request,
            response,
            path,
            jsonReply(500, {
              error: { code: 'internal', message: 'Internal server error' },
            }),
            apiSurface ? apiHeaders : {},
          )
        } catch {
          // The socket is gone; the log line below is the record.
        }
      }
      logRequest(method, path, status, started, user, error)
    }
  }

  const server = http.createServer((request, response) => {
    handle(request, response).catch((error: unknown) => {
      // Last resort: handle() already logs everything it can. If even the
      // log line failed, fail loudly and drop the response.
      log(
        JSON.stringify({
          method: request.method ?? '',
          path: (request.url ?? '').split('?', 1)[0] ?? '',
          status: 500,
          ms: 0,
          user: null,
          error: describeError(error),
        }),
      )
      response.destroy()
    })
  })
  server.on('close', () => {
    hub.close()
    db.close()
  })
  return server
}
