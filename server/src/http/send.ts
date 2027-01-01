import { acceptsGzip, gzipReply } from './compress.ts'
import { NO_STORE, SECURITY_HEADERS } from './headers.ts'
import type { Reply } from './reply.ts'
import type { IncomingMessage, ServerResponse } from 'node:http'

// The shared write path (Task 1.5, ruling R-1.3-1/A): every response — router
// replies, static files, the early rejections of the server wiring — goes
// through sendReply, which merges the frozen SECURITY_HEADERS last so no route
// can loosen them (spec §7.4). The router delegates its writing here; the
// server wiring uses it directly for replies that never reach the router.

export const isApiPath = (path: string): boolean =>
  path === '/api' || path.startsWith('/api/')

// The headers every response carries: the reply's own, Cache-Control: no-store
// on /api/* (spec §7.3), the server's extra headers (X-RM5K-API), and the
// frozen SECURITY_HEADERS merged LAST. /version is not under /api/* and sets
// its own Cache-Control in its route (ruling B).
export const mergedHeaders = (
  path: string,
  headers: Readonly<Record<string, string>>,
  extra: Readonly<Record<string, string>> = {},
): Record<string, string> => ({
  ...headers,
  ...(isApiPath(path) ? NO_STORE : {}),
  ...extra,
  ...SECURITY_HEADERS,
})

// gzip per spec §7.5, gated (ruling C): only when the client accepts it, the
// reply has a real body (never a 204 or an empty body) and it is not already
// encoded. gzipReply adds Vary: Accept-Encoding.
const shouldGzip = (request: IncomingMessage, reply: Reply): boolean =>
  reply.status !== 204 &&
  reply.body.length > 0 &&
  reply.headers['Content-Encoding'] === undefined &&
  acceptsGzip(request.headers['accept-encoding'])

// Writes one reply and returns its status. On reply.closeConnection the
// connection is closed after the answer: readJson pauses without draining on
// 413/415, and the wiring must finish the job so a slow client cannot hold
// the socket open (ruling D). shouldKeepAlive = false makes Node send
// Connection: close and close the socket once the response is flushed.
export const sendReply = async (
  request: IncomingMessage,
  response: ServerResponse,
  path: string,
  reply: Reply,
  extra: Readonly<Record<string, string>> = {},
): Promise<number> => {
  const out = shouldGzip(request, reply) ? await gzipReply(reply) : reply
  const headers = mergedHeaders(path, out.headers, extra)
  if (out.closeConnection === true) {
    response.shouldKeepAlive = false
    headers['Connection'] = 'close'
  }
  if (out.status === 204) {
    response.writeHead(out.status, headers).end()
    return out.status
  }
  headers['Content-Length'] = String(Buffer.byteLength(out.body))
  response.writeHead(out.status, headers).end(out.body)
  return out.status
}
