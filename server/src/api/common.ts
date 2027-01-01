import type { User } from '../auth/users.ts'
import type { Hub } from '../events/hub.ts'
import { JSON_BODY_LIMIT, readJson } from '../http/body.ts'
import { ApiError, errorReply } from '../http/errors.ts'
import { jsonReply } from '../http/reply.ts'
import type { Reply } from '../http/reply.ts'
import type { FieldError } from '@rm5k/shared/validate'
import type { IncomingMessage } from 'node:http'
import type { DatabaseSync } from 'node:sqlite'

// Shared wiring for the /api route modules (Task 1.5): the dependencies every
// handler needs, the authenticated-user channel, body reading with the
// ruling-D socket close, the validation error shape (ruling R-1.2-3/F), and
// the one-transaction mutation with the global rev bump and the SSE event
// after commit (spec §7.2, rulings G/H).

export type ApiDeps = {
  readonly db: DatabaseSync
  readonly hub: Hub
  readonly now: () => Date
}

// The authenticated user of the request being handled, set by the server
// wiring before routing. A WeakMap keyed by the request keeps the router's
// handler signature (request, params) unchanged and leaves no property on
// the IncomingMessage itself.
const requestUsers = new WeakMap<IncomingMessage, User>()

export const setRequestUser = (request: IncomingMessage, user: User): void => {
  requestUsers.set(request, user)
}

// The user of an authenticated request; throws 401 when the wiring did not
// set one (every /api route except login and health is behind the auth
// check, so this is defensive).
export const requestUser = (request: IncomingMessage): User => {
  const user = requestUsers.get(request)
  if (user === undefined) {
    throw new ApiError(401, 'unauthorized', 'Authentication required')
  }
  return user
}

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

export const notFound = (): never => {
  throw new ApiError(404, 'not_found', 'Not found')
}

export type BodyResult =
  | { readonly ok: true; readonly value: unknown }
  | { readonly ok: false; readonly reply: Reply }

const BODY_PROBLEMS: Readonly<
  Record<400 | 413 | 415, readonly [string, string]>
> = {
  400: ['invalid_json', 'Request body is not valid JSON'],
  413: ['payload_too_large', 'Request body is too large'],
  415: ['unsupported_media_type', 'Content-Type must be application/json'],
}

// Reads a mutation body through Task 1.3's readJson. On 413/415 the reply
// carries closeConnection: readJson pauses without draining the request, and
// the write path closes the socket after answering so a slow client cannot
// hold the connection open (ruling D). A 400 (invalid JSON) had its body
// fully read, so the connection stays usable.
export const readBody = async (
  request: IncomingMessage,
): Promise<BodyResult> => {
  const result = await readJson(request, JSON_BODY_LIMIT)
  if (result.ok) return result
  const [code, message] = BODY_PROBLEMS[result.status]
  const reply = errorReply(new ApiError(result.status, code, message))
  return {
    ok: false,
    reply: result.status === 400 ? reply : { ...reply, closeConnection: true },
  }
}

// FieldError[] → the spec's 400 shape (ruling F): { error: { code:
// 'validation', fields } }. The message keeps the §2 anti-goal's consistent
// { error: { code, message } } shape.
export const validationReply = (fields: FieldError[]): Reply =>
  jsonReply(400, {
    error: { code: 'validation', message: 'Validation failed', fields },
  })

// Validates the {ids: […]} bodies of spec §7.3 (bulk delete, order rewrite):
// an array of unique, non-empty strings. Unknown extra fields are ignored
// (Task 1.2 ruling).
export const idsProblems = (input: unknown): FieldError[] => {
  if (!isRecord(input)) return [{ field: '$', message: 'must be an object' }]
  const ids = input.ids
  if (!Array.isArray(ids)) {
    return [{ field: 'ids', message: 'must be an array of ids' }]
  }
  const errors: FieldError[] = []
  const seen = new Set<string>()
  ids.forEach((id, index) => {
    if (typeof id !== 'string' || id === '') {
      errors.push({
        field: `ids[${index}]`,
        message: 'must be a non-empty string',
      })
    } else if (seen.has(id)) {
      errors.push({ field: `ids[${index}]`, message: 'must not repeat an id' })
    } else {
      seen.add(id)
    }
  })
  return errors
}

// Seeds the global rev counter on first use and bumps it, inside the caller's
// transaction (ruling G). Returns the new rev. meta.value is TEXT, so the
// counter is read and written as a decimal string.
export const bumpRev = (db: DatabaseSync): number => {
  db.prepare(
    "INSERT OR IGNORE INTO meta (key, value) VALUES ('rev', '0')",
  ).run()
  const row = db.prepare("SELECT value FROM meta WHERE key = 'rev'").get() as
    | { value: string }
    | undefined
  if (row === undefined) {
    throw new Error('bumpRev: meta rev row missing after INSERT OR IGNORE')
  }
  const next = Number(row.value) + 1
  db.prepare("UPDATE meta SET value = ? WHERE key = 'rev'").run(String(next))
  return next
}

// One transaction per domain mutation (spec §7.2): the write and the global
// rev bump commit or roll back together, and the SSE event is published only
// after COMMIT (ruling G). `write` receives the new rev — domain rows stamp
// it as their own rev — and the injected now. Auth-adjacent writes (login,
// logout, PATCH /api/me) do NOT go through here: no rev bump, no event
// (ruling H).
export const mutate = <T>(
  deps: ApiDeps,
  collection: string,
  id: string | undefined,
  write: (rev: number, now: Date) => T,
): T => {
  const { db, hub, now } = deps
  db.exec('BEGIN')
  let rev: number
  let result: T
  try {
    rev = bumpRev(db)
    result = write(rev, now())
    db.exec('COMMIT')
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
  hub.publish(id === undefined ? { collection, rev } : { collection, id, rev })
  return result
}
