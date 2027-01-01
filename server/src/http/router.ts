import {
  ApiError,
  errorReply,
  methodNotAllowedReply,
  notFoundReply,
} from './errors.ts'
import { NO_STORE, SECURITY_HEADERS } from './headers.ts'
import { jsonReply } from './reply.ts'
import type { Reply } from './reply.ts'
import type { IncomingMessage, ServerResponse } from 'node:http'

export type RouteParams = Readonly<Record<string, string>>

export type RouteHandler = (
  request: IncomingMessage,
  params: RouteParams,
) => Reply | Promise<Reply>

type Route = {
  readonly method: string
  readonly pattern: string
  readonly segments: readonly string[]
  readonly handler: RouteHandler
}

const PARAM = /^:([A-Za-z_][A-Za-z0-9_]*)$/

// Splits an absolute path into segments. null when the path cannot match any
// route: not absolute, or carrying an empty segment (// and a trailing /).
// Interpretation call, flagged for review: those are 404, not normalized.
const splitPath = (path: string): string[] | null => {
  if (!path.startsWith('/')) return null
  const segments = path.slice(1).split('/')
  if (segments.length === 1 && segments[0] === '') return [] // the root
  if (segments.some((segment) => segment === '')) return null
  return segments
}

// The captured params when the pattern matches the path segments, else null.
// A param captures exactly one segment, percent-decoded once; a malformed
// escape matches nothing.
const matchRoute = (
  route: Route,
  segments: readonly string[],
): RouteParams | null => {
  if (route.segments.length !== segments.length) return null
  const params: Record<string, string> = {}
  for (let index = 0; index < route.segments.length; index++) {
    const expected = route.segments[index] ?? ''
    const actual = segments[index] ?? ''
    const param = PARAM.exec(expected)
    if (param === null) {
      if (expected !== actual) return null
      continue
    }
    let decoded: string
    try {
      decoded = decodeURIComponent(actual)
    } catch {
      return null
    }
    params[param[1] ?? ''] = decoded
  }
  return params
}

// The API router. Routes answer with a Reply; the router matches, answers
// 404/405 itself, turns an ApiError into the spec's error shape, and writes
// the reply with the frozen security headers merged last so no route can
// loosen them. Interpretation calls, flagged for review:
// - 404 when no pattern matches the path at all; 405 with an Allow header
//   when the path matches but the method does not.
// - Cache-Control: no-store is added on /api/* paths only (spec §7.3);
//   /version and /health set their own caching in Task 1.5 if they want it.
// - An unexpected throw is answered with a generic 500 and then re-thrown, so
//   the wiring in Task 1.5 logs it with its stack (fail loudly).
export class Router {
  private readonly routes: Route[] = []

  add(method: string, pattern: string, handler: RouteHandler): void {
    if (method === '') throw new TypeError('a route needs a method')
    const segments = splitPath(pattern)
    if (segments === null)
      throw new TypeError(`invalid route pattern: ${pattern}`)
    const names = new Set<string>()
    for (const segment of segments) {
      const param = PARAM.exec(segment)
      if (segment.startsWith(':') && param === null) {
        throw new TypeError(`invalid param in route pattern: ${pattern}`)
      }
      if (param !== null) {
        const name = param[1] ?? ''
        if (names.has(name)) {
          throw new TypeError(
            `repeated param :${name} in route pattern: ${pattern}`,
          )
        }
        names.add(name)
      }
    }
    this.routes.push({
      method: method.toUpperCase(),
      pattern,
      segments,
      handler,
    })
  }

  async handle(
    request: IncomingMessage,
    response: ServerResponse,
  ): Promise<void> {
    const method = (request.method ?? '').toUpperCase()
    const path = (request.url ?? '').split('?', 1)[0] ?? ''
    const segments = splitPath(path)

    let reply: Reply
    if (segments === null) {
      reply = notFoundReply()
    } else {
      const candidates: { route: Route; params: RouteParams }[] = []
      for (const route of this.routes) {
        const params = matchRoute(route, segments)
        if (params !== null) candidates.push({ route, params })
      }
      const chosen = candidates.find(
        (candidate) => candidate.route.method === method,
      )
      if (candidates.length === 0) {
        reply = notFoundReply()
      } else if (chosen === undefined) {
        const allowed = [
          ...new Set(candidates.map((candidate) => candidate.route.method)),
        ].sort()
        reply = methodNotAllowedReply(allowed)
      } else {
        try {
          reply = await chosen.route.handler(request, chosen.params)
        } catch (error) {
          if (error instanceof ApiError) {
            reply = errorReply(error)
          } else {
            this.send(
              response,
              path,
              jsonReply(500, {
                error: { code: 'internal', message: 'Internal server error' },
              }),
            )
            throw error
          }
        }
      }
    }
    this.send(response, path, reply)
  }

  private send(response: ServerResponse, path: string, reply: Reply): void {
    const isApi = path === '/api' || path.startsWith('/api/')
    const headers: Record<string, string> = {
      ...reply.headers,
      ...(isApi ? NO_STORE : {}),
      ...SECURITY_HEADERS,
    }
    if (reply.status === 204) {
      response.writeHead(reply.status, headers).end()
      return
    }
    headers['Content-Length'] = String(Buffer.byteLength(reply.body))
    response.writeHead(reply.status, headers).end(reply.body)
  }
}
