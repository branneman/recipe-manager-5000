// The one API helper every client call goes through (spec §8.3): it adds
// X-RM5K-API-Client: 1 to every request, Content-Type: application/json plus
// the stringified body on mutations, and If-Match when given; it parses the
// phase-1 error envelope { error: { code, message, fields? } } into a typed
// ApiError and throws on any non-2xx. Cookies are same-origin by default and
// the browser sends Origin automatically on same-origin non-GET fetches, so
// neither is set here.
//
// `path` may be root-relative ('/api/me') in the browser or absolute
// (http://127.0.0.1:PORT/api/me) — the loopback tests use the absolute form.

export type FieldError = {
  readonly field: string
  readonly message: string
}

export class ApiError extends Error {
  readonly status: number
  readonly code: string
  readonly fields: readonly FieldError[] | undefined

  constructor(
    status: number,
    code: string,
    message: string,
    fields?: readonly FieldError[],
  ) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.code = code
    this.fields = fields
  }
}

export type ApiOptions = {
  readonly method?: string
  readonly body?: unknown
  /** The recipe row's own rev from GET — sent verbatim as If-Match. */
  readonly ifMatch?: string
}

type ErrorEnvelope = {
  error?: {
    code?: unknown
    message?: unknown
    fields?: unknown
  }
}

const isFieldErrors = (value: unknown): value is FieldError[] =>
  Array.isArray(value) &&
  value.every(
    (entry) =>
      typeof entry === 'object' &&
      entry !== null &&
      typeof (entry as FieldError).field === 'string' &&
      typeof (entry as FieldError).message === 'string',
  )

// Any non-2xx throws. The envelope is the contract; a non-envelope error
// body still throws — loudly, with the status as the code — never silently.
const toApiError = (status: number, payload: unknown): ApiError => {
  const envelope = (
    typeof payload === 'object' && payload !== null ? payload : {}
  ) as ErrorEnvelope
  const error = envelope.error
  const code = typeof error?.code === 'string' ? error.code : `http_${status}`
  const message =
    typeof error?.message === 'string' ? error.message : `HTTP ${status}`
  const fields = isFieldErrors(error?.fields) ? error.fields : undefined
  return new ApiError(status, code, message, fields)
}

/**
 * Calls the API. Returns the parsed JSON body, or null for a 204. Throws
 * ApiError on any non-2xx.
 */
export const api = async <T>(
  path: string,
  options: ApiOptions = {},
): Promise<T | null> => {
  const method = options.method ?? 'GET'
  const headers: Record<string, string> = { 'X-RM5K-API-Client': '1' }
  // Global constraint: EVERY mutation carries Content-Type: application/json —
  // conditioned on the method, not on body presence (review fix round 1: a
  // bodyless POST like logout must not work only by luck of which server
  // routes call readBody). GET/HEAD carry none; a body always implies it.
  const upperMethod = method.toUpperCase()
  const isMutation = upperMethod !== 'GET' && upperMethod !== 'HEAD'
  let body: string | undefined
  if (options.body !== undefined) {
    body = JSON.stringify(options.body)
  }
  if (isMutation || body !== undefined) {
    headers['Content-Type'] = 'application/json'
  }
  if (options.ifMatch !== undefined) {
    headers['If-Match'] = options.ifMatch
  }
  const response = await fetch(path, { method, headers, body })
  if (response.status === 204) return null
  const text = await response.text()
  // Parse defensively: a non-JSON error body (a proxy 502 page, crash
  // output) must still throw a typed ApiError carrying the status, never a
  // bare SyntaxError (review fix). A non-JSON 2xx body is a contract
  // violation and throws loudly.
  let payload: unknown = null
  if (text !== '') {
    try {
      payload = JSON.parse(text) as unknown
    } catch {
      if (response.ok) {
        throw new Error(
          `Expected a JSON body from ${method} ${path} (HTTP ${response.status}) but the response was not valid JSON`,
        )
      }
      payload = null
    }
  }
  if (!response.ok) throw toApiError(response.status, payload)
  return payload as T | null
}
