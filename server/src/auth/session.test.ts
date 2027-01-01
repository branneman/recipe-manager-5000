import { applyMigrations } from '../db/migrate.ts'
import { openDatabase } from '../db/open.ts'
import { DUMMY_HASH } from './password.ts'
import {
  REFRESH_AFTER_MS,
  SESSION_COOKIE,
  SESSION_MS,
  clearedSessionCookie,
  createSession,
  sessionCookie,
  sessionCookieValue,
  sessionUser,
} from './session.ts'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { describe, it } from 'node:test'

// Server-side sessions per spec §7.4, on the §7.2 sessions table. Money's
// session.ts is stateless (signed cookies); rm5k deliberately stores
// sessions server-side — only the token's SHA-256 is stored, the token
// itself goes to the client once, in the __Host-rm5k_session cookie.
// Adapted, not ported; differences flagged in the Task 1.4 report.

const freshDb = (): DatabaseSync => {
  const db = openDatabase(':memory:')
  applyMigrations(db)
  return db
}

const T0 = new Date('2026-12-31T10:00:00.000Z')
const DAY_MS = 24 * 60 * 60 * 1000

const plus = (base: Date, ms: number): Date => new Date(base.getTime() + ms)

const insertUserRow = (
  db: DatabaseSync,
  id: string,
  email: string,
  themeMode: string | null = null,
): void => {
  db.prepare(
    'INSERT INTO users (id, email, password_hash, theme_mode, created_at) VALUES (?, ?, ?, ?, ?)',
  ).run(id, email, DUMMY_HASH, themeMode, T0.toISOString())
}

const sessionRow = (db: DatabaseSync, tokenHash: string) =>
  db.prepare('SELECT * FROM sessions WHERE token_hash = ?').get(tokenHash) as {
    token_hash: string
    user_id: string
    created_at: string
    last_seen_at: string
    expires_at: string
  }

const sha256 = (text: string): string =>
  createHash('sha256').update(text).digest('hex')

describe('constants', () => {
  it('pins the cookie name, the one-year lifetime and the 7-day refresh', () => {
    assert.equal(SESSION_COOKIE, '__Host-rm5k_session')
    assert.equal(SESSION_MS, 31_536_000_000)
    assert.equal(REFRESH_AFTER_MS, 7 * DAY_MS)
  })
})

describe('createSession', () => {
  it('returns a 32-byte base64url token and stores only its SHA-256', () => {
    const db = freshDb()
    insertUserRow(db, 'u1', 'anna@example.com')
    const token = createSession(db, 'u1', T0)
    assert.match(token, /^[A-Za-z0-9_-]{43}$/)
    const row = sessionRow(db, sha256(token))
    assert.equal(row.token_hash, sha256(token))
    assert.notEqual(row.token_hash, token)
    assert.equal(row.user_id, 'u1')
    assert.equal(row.created_at, T0.toISOString())
    assert.equal(row.last_seen_at, T0.toISOString())
    assert.equal(row.expires_at, plus(T0, SESSION_MS).toISOString())
    db.close()
  })

  it('issues a different token each call', () => {
    const db = freshDb()
    insertUserRow(db, 'u1', 'anna@example.com')
    assert.notEqual(createSession(db, 'u1', T0), createSession(db, 'u1', T0))
    db.close()
  })
})

describe('sessionUser', () => {
  it('returns the user for a live session', () => {
    const db = freshDb()
    insertUserRow(db, 'u1', 'anna@example.com', 'dark')
    const token = createSession(db, 'u1', T0)
    assert.deepEqual(sessionUser(db, token, plus(T0, 1000)), {
      id: 'u1',
      email: 'anna@example.com',
      themeMode: 'dark',
    })
    db.close()
  })

  it('refuses an unknown or malformed token', () => {
    const db = freshDb()
    insertUserRow(db, 'u1', 'anna@example.com')
    createSession(db, 'u1', T0)
    for (const token of ['', 'abc', '!!!', 'A'.repeat(43)]) {
      assert.equal(sessionUser(db, token, plus(T0, 1000)), null)
    }
    db.close()
  })

  it('refuses an expired session, at exactly expires_at', () => {
    const db = freshDb()
    insertUserRow(db, 'u1', 'anna@example.com')
    const token = createSession(db, 'u1', T0)
    const expiresAt = plus(T0, SESSION_MS)
    // The first lookup happens exactly at expires_at, so no earlier lookup
    // has slid the expiry forward.
    assert.equal(sessionUser(db, token, expiresAt), null)
    // A fresh session looked up 1 ms before its expiry is still valid —
    // that lookup itself slides the expiry forward (last seen over 7 days
    // ago), which is the spec §7.4 sliding behaviour.
    const fresh = createSession(db, 'u1', T0)
    assert.notEqual(sessionUser(db, fresh, plus(expiresAt, -1)), null)
    db.close()
  })

  it('refreshes last_seen_at and expires_at when the session was last seen over 7 days ago', () => {
    const db = freshDb()
    insertUserRow(db, 'u1', 'anna@example.com')
    const token = createSession(db, 'u1', T0)
    const stale = plus(T0, REFRESH_AFTER_MS + 1)
    assert.notEqual(sessionUser(db, token, stale), null)
    const row = sessionRow(db, sha256(token))
    assert.equal(row.last_seen_at, stale.toISOString())
    assert.equal(row.expires_at, plus(stale, SESSION_MS).toISOString())
    db.close()
  })

  it('honours the refreshed expiry: dead at it, alive between the old and new expiry', () => {
    const db = freshDb()
    insertUserRow(db, 'u1', 'anna@example.com')
    const stale = plus(T0, REFRESH_AFTER_MS + 1)
    const originalExpiry = plus(T0, SESSION_MS)
    const refreshedExpiry = plus(stale, SESSION_MS)

    // Session A: refreshed at `stale`, then looked up exactly at the
    // refreshed expiry — refused (the expiry check runs before any refresh).
    const tokenA = createSession(db, 'u1', T0)
    sessionUser(db, tokenA, stale)
    assert.equal(sessionUser(db, tokenA, refreshedExpiry), null)

    // Session B: refreshed at `stale`, looked up after the ORIGINAL expiry
    // but before the refreshed one — alive (that lookup slides again).
    const tokenB = createSession(db, 'u1', T0)
    sessionUser(db, tokenB, stale)
    assert.notEqual(sessionUser(db, tokenB, plus(originalExpiry, DAY_MS)), null)
    db.close()
  })

  it('does not refresh at exactly 7 days since last seen', () => {
    const db = freshDb()
    insertUserRow(db, 'u1', 'anna@example.com')
    const token = createSession(db, 'u1', T0)
    const boundary = plus(T0, REFRESH_AFTER_MS)
    assert.notEqual(sessionUser(db, token, boundary), null)
    const row = sessionRow(db, sha256(token))
    assert.equal(row.last_seen_at, T0.toISOString())
    assert.equal(row.expires_at, plus(T0, SESSION_MS).toISOString())
    db.close()
  })

  it('measures the refresh from last_seen_at, not created_at', () => {
    const db = freshDb()
    insertUserRow(db, 'u1', 'anna@example.com')
    const token = createSession(db, 'u1', T0)
    // First lookup at 8 days refreshes; a lookup one day later must not
    // refresh again even though the session was created 9 days ago.
    const first = plus(T0, 8 * DAY_MS)
    sessionUser(db, token, first)
    const second = plus(first, DAY_MS)
    assert.notEqual(sessionUser(db, token, second), null)
    assert.equal(
      sessionRow(db, sha256(token)).last_seen_at,
      first.toISOString(),
    )
    db.close()
  })

  it('throws when expires_at is corrupt (fail loudly, never fail open)', () => {
    // Final-review finding C1: Date.parse yields NaN for an unparseable
    // expires_at, and nowMs >= NaN is false — the old code treated the
    // session as valid FOREVER. A corrupt row is out-of-band tampering, not
    // attacker input: throw (like users.ts userFromRow), and let the router
    // turn the throw into a logged generic 500 (fail closed).
    const db = freshDb()
    insertUserRow(db, 'u1', 'anna@example.com')
    const token = createSession(db, 'u1', T0)
    db.prepare('UPDATE sessions SET expires_at = ? WHERE token_hash = ?').run(
      'not-a-date',
      sha256(token),
    )
    assert.throws(() => sessionUser(db, token, plus(T0, 1000)), /expires_at/)
    db.close()
  })

  it('throws when last_seen_at is corrupt (the refresh check must not go NaN either)', () => {
    // Same class of corruption on the refresh path: nowMs - NaN > x is
    // false, so the old code never refreshed and never complained.
    const db = freshDb()
    insertUserRow(db, 'u1', 'anna@example.com')
    const token = createSession(db, 'u1', T0)
    db.prepare('UPDATE sessions SET last_seen_at = ? WHERE token_hash = ?').run(
      'garbage',
      sha256(token),
    )
    assert.throws(() => sessionUser(db, token, plus(T0, 1000)), /last_seen_at/)
    db.close()
  })

  it('returns null when the user is gone (ON DELETE CASCADE removes the session)', () => {
    const db = freshDb()
    insertUserRow(db, 'u1', 'anna@example.com')
    const token = createSession(db, 'u1', T0)
    db.prepare('DELETE FROM users WHERE id = ?').run('u1')
    assert.equal(sessionUser(db, token, plus(T0, 1000)), null)
    const count = db.prepare('SELECT COUNT(*) AS n FROM sessions').get() as {
      n: number
    }
    assert.equal(count.n, 0)
    db.close()
  })
})

describe('sessionCookie', () => {
  it('builds the __Host-rm5k_session Set-Cookie per spec §7.4', () => {
    assert.equal(
      sessionCookie('abc'),
      '__Host-rm5k_session=abc; Path=/; Max-Age=31536000; HttpOnly; Secure; SameSite=Lax',
    )
  })

  it('clears the cookie with the same attributes and Max-Age=0', () => {
    assert.equal(
      clearedSessionCookie(),
      '__Host-rm5k_session=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax',
    )
  })
})

describe('sessionCookieValue', () => {
  it('finds the session cookie', async (t) => {
    await t.test('alone', () =>
      assert.equal(sessionCookieValue('__Host-rm5k_session=abc'), 'abc'),
    )
    await t.test('among others', () =>
      assert.equal(
        sessionCookieValue('a=1; __Host-rm5k_session=abc; b=2'),
        'abc',
      ),
    )
    await t.test('with odd spacing', () =>
      assert.equal(
        sessionCookieValue('  a=1 ;__Host-rm5k_session=abc  ;b=2;'),
        'abc',
      ),
    )
    await t.test('not by prefix or suffix', () => {
      assert.equal(
        sessionCookieValue('x__Host-rm5k_session=abc; __Host-rm5k_sessions=d'),
        null,
      )
    })
    await t.test('absent', () => {
      assert.equal(sessionCookieValue(undefined), null)
      assert.equal(sessionCookieValue(''), null)
      assert.equal(sessionCookieValue('a=1'), null)
    })
  })

  it('REFUSES a repeated __Host-rm5k_session name (fail closed)', () => {
    // Task 1.4 ruling 4: a duplicate session cookie is treated as no valid
    // session, matching money's duplicate refusal; the generic parseCookies
    // keeps first-occurrence-wins for other cookies.
    assert.equal(
      sessionCookieValue('__Host-rm5k_session=a; __Host-rm5k_session=b'),
      null,
    )
    assert.equal(
      sessionCookieValue('__Host-rm5k_session=a; x=1; __Host-rm5k_session=a'),
      null,
    )
  })
})
