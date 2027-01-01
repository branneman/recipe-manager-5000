import { jsonReply } from './reply.ts'
import type { Reply } from './reply.ts'

// A refusal a route can throw and the router answers: an HTTP status, a stable
// machine-readable code and a message safe to show the client. The code is the
// contract; the message is for humans and may change.
export class ApiError extends Error {
  readonly status: number
  readonly code: string

  constructor(status: number, code: string, message: string) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.code = code
  }
}

// The spec's error shape: { error: { code, message } }.
export const errorReply = (error: ApiError): Reply =>
  jsonReply(error.status, {
    error: { code: error.code, message: error.message },
  })

export const notFoundReply = (): Reply =>
  errorReply(new ApiError(404, 'not_found', 'Not found'))

export const methodNotAllowedReply = (allowed: readonly string[]): Reply =>
  jsonReply(
    405,
    { error: { code: 'method_not_allowed', message: 'Method not allowed' } },
    { Allow: allowed.join(', ') },
  )
