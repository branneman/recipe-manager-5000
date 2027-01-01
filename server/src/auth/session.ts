import {
  clearedCookie,
  parseCookies,
  serializeCookie,
} from '../http/cookies.ts'
import type { CookieOptions } from '../http/cookies.ts'
import { userFromRow } from './users.ts'
import type { User, UserRow } from './users.ts'
import { createHash, randomBytes } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'

// Server-side sessions per spec §7.4, on the §7.2 sessions table. Money's
// session.ts is the model but is stateless (HMAC-signed cookies); rm5k
// deliberately stores sessions in SQLite — only the token's SHA-256 is
// stored, and the token itself reaches the client exactly once, in the
// __Host-rm5k_session cookie. Adapted, not ported; the differences are
// flagged in the Task 1.4 report.

export const SESSION_COOKIE = '__Host-rm5k_session'

// The cookie Max-Age is one year (spec §7.4: Max-Age=31536000). The session
// lifetime is the same one year (interpretation call, flagged in the Task
// 1.4 report: spec §7.4 leaves the lifetime as a [call] and says a phone
// app should basically never log in again; the cookie Max-Age is the one
// number the spec pins). Expiry slides — see REFRESH_AFTER_MS.
export const SESSION_MS = 31_536_000_000

// Sliding refresh (spec §7.4): last_seen_at and expires_at are rewritten
// when the session was last seen MORE than 7 days ago, so a phone app
// basically never logs in again while a request within the week costs no
// write. The boundary is strict: exactly 7 days does not refresh.
export const REFRESH_AFTER_MS = 7 * 24 * 60 * 60 * 1000

const COOKIE_OPTIONS: CookieOptions = {
  path: '/',
  maxAge: 31_536_000,
  httpOnly: true,
  secure: true,
  sameSite: 'Lax',
}

// Built on the generic helpers of Task 1.3's http/cookies.ts; the __Host-
// prefix rules (Secure, Path=/, no Domain) are satisfied by these options.
export const sessionCookie = (token: string): string =>
  serializeCookie(SESSION_COOKIE, token, COOKIE_OPTIONS)

export const clearedSessionCookie = (): string =>
  clearedCookie(SESSION_COOKIE, COOKIE_OPTIONS)

// Reads the session cookie from a Cookie header. Task 1.4 ruling 4: a
// repeated __Host-rm5k_session name is REFUSED (null — treated as no valid
// session, fail closed), matching money's duplicate refusal for its session
// cookie. The generic parseCookies keeps its first-occurrence-wins for
// every other cookie; the refusal lives only in this reading path, as a
// pre-check that counts exact-name occurrences with the same pair-splitting
// rule parseCookies uses, then delegates the value extraction to it.
export const sessionCookieValue = (
  header: string | undefined,
): string | null => {
  if (header === undefined) return null
  let occurrences = 0
  for (const pair of header.split(';')) {
    const trimmed = pair.trim()
    const equals = trimmed.indexOf('=')
    if (equals === -1) continue
    if (trimmed.slice(0, equals).trim() === SESSION_COOKIE) occurrences += 1
  }
  if (occurrences !== 1) return null
  return parseCookies(header)[SESSION_COOKIE] ?? null
}

// Only the SHA-256 of the token is stored (spec §7.4); the token itself is
// never written to the database.
const tokenHash = (token: string): string =>
  createHash('sha256').update(token).digest('hex')

// Creates a session for userId and returns the token (32 random bytes,
// base64url). `now` is injected (house rule: the clock is injected, fakes
// not mocks) — callers pass new Date(), tests pass fixed instants.
export const createSession = (
  db: DatabaseSync,
  userId: string,
  now: Date,
): string => {
  const token = randomBytes(32).toString('base64url')
  const createdAt = now.toISOString()
  db.prepare(
    'INSERT INTO sessions (token_hash, user_id, created_at, last_seen_at, expires_at) VALUES (?, ?, ?, ?, ?)',
  ).run(
    tokenHash(token),
    userId,
    createdAt,
    createdAt,
    new Date(now.getTime() + SESSION_MS).toISOString(),
  )
  return token
}

// Deletes the session row for a token (logout, Task 1.5). Unknown tokens are
// a no-op: logging out twice is not an error.
export const deleteSession = (db: DatabaseSync, token: string): void => {
  db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(tokenHash(token))
}

type SessionUserRow = UserRow & {
  last_seen_at: string
  expires_at: string
}

// Resolves a token to its user, or null when the token is unknown, the
// session is expired (now >= expires_at), or the user is gone (the join
// finds nothing — ON DELETE CASCADE removes the session row anyway).
// Sliding refresh: when the session was last seen more than
// REFRESH_AFTER_MS ago, last_seen_at and expires_at are rewritten.
// Expired rows are left in place for a future cleanup pass (flagged in the
// Task 1.4 report) — this function's only write is the refresh.
export const sessionUser = (
  db: DatabaseSync,
  token: string,
  now: Date,
): User | null => {
  const row = db
    .prepare(
      `SELECT u.*, s.last_seen_at, s.expires_at
         FROM sessions s JOIN users u ON u.id = s.user_id
        WHERE s.token_hash = ?`,
    )
    .get(tokenHash(token)) as SessionUserRow | undefined
  if (row === undefined) return null
  const nowMs = now.getTime()
  // Both dates are parsed ONCE, up front, and a NaN on either THROWS
  // (final-review finding C1). The old inline Date.parse calls failed OPEN:
  // nowMs >= NaN and nowMs - NaN > x are both false, so a corrupt expires_at
  // made the session valid forever and a corrupt last_seen_at disabled the
  // refresh silently. A corrupt row is out-of-band tampering, not attacker
  // input — fail loudly like users.ts userFromRow; the router turns the
  // throw into a logged generic 500, which is fail closed.
  const expiresMs = Date.parse(row.expires_at)
  if (Number.isNaN(expiresMs)) {
    throw new Error(
      `session of user ${row.id}: expires_at ${JSON.stringify(row.expires_at)} is not a parseable date`,
    )
  }
  const lastSeenMs = Date.parse(row.last_seen_at)
  if (Number.isNaN(lastSeenMs)) {
    throw new Error(
      `session of user ${row.id}: last_seen_at ${JSON.stringify(row.last_seen_at)} is not a parseable date`,
    )
  }
  if (nowMs >= expiresMs) return null
  if (nowMs - lastSeenMs > REFRESH_AFTER_MS) {
    db.prepare(
      'UPDATE sessions SET last_seen_at = ?, expires_at = ? WHERE token_hash = ?',
    ).run(
      now.toISOString(),
      new Date(nowMs + SESSION_MS).toISOString(),
      tokenHash(token),
    )
  }
  return userFromRow(row)
}
