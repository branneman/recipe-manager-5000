import { applyMigrations } from '../db/migrate.ts'
import { openDatabase } from '../db/open.ts'
import { DUMMY_HASH, isStrongEnough, parseHash } from './password.ts'
import { createSession, sessionUser } from './session.ts'
import {
  createUser,
  deleteUser,
  findByEmail,
  listUsers,
  setThemeMode,
  updatePasswordHash,
  verifyLogin,
} from './users.ts'
import assert from 'node:assert/strict'
import type { DatabaseSync } from 'node:sqlite'
import { describe, it } from 'node:test'

// User queries per spec §7.2 (users DDL) and §7.4 (generic failure),
// built on the Task 1.1 db modules. The User type is server-local (Task 1.4
// ruling 2), aligned with GET /api/me → {id, email, themeMode} (spec §7.3).
// theme_mode is nullable in the DDL, so themeMode is 'light' | 'dark' | null.

const freshDb = (): DatabaseSync => {
  const db = openDatabase(':memory:')
  applyMigrations(db)
  return db
}

const NOW = new Date('2026-12-31T10:00:00.000Z')

// Direct row inserts use the exported dummy hash: well-formed and strong,
// but no password verifies against it — no scrypt needed for the pure
// query tests.
const insertUserRow = (
  db: DatabaseSync,
  {
    id,
    email,
    themeMode = null,
    createdAt = NOW.toISOString(),
  }: {
    id: string
    email: string
    themeMode?: string | null
    createdAt?: string
  },
): void => {
  db.prepare(
    'INSERT INTO users (id, email, password_hash, theme_mode, created_at) VALUES (?, ?, ?, ?, ?)',
  ).run(id, email, DUMMY_HASH, themeMode, createdAt)
}

describe('createUser', () => {
  it('creates a user findable by email, with a uuid id and no theme yet', async () => {
    const db = freshDb()
    const user = await createUser(db, 'anna@example.com', 'correct horse', NOW)
    assert.match(
      user.id,
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
    )
    assert.equal(user.email, 'anna@example.com')
    assert.equal(user.themeMode, null)
    assert.deepEqual(findByEmail(db, 'anna@example.com'), user)
    const row = db
      .prepare('SELECT password_hash, created_at FROM users WHERE id = ?')
      .get(user.id) as { password_hash: string; created_at: string }
    assert.equal(row.created_at, NOW.toISOString())
    assert.notEqual(row.password_hash, 'correct horse')
    const parsed = parseHash(row.password_hash)
    assert.ok(parsed)
    assert.equal(isStrongEnough(parsed), true)
    db.close()
  })

  it('refuses a duplicate email loudly (UNIQUE constraint)', async () => {
    const db = freshDb()
    await createUser(db, 'anna@example.com', 'correct horse', NOW)
    await assert.rejects(
      createUser(db, 'anna@example.com', 'another password', NOW),
      /UNIQUE constraint failed/,
    )
    db.close()
  })
})

describe('findByEmail', () => {
  it('returns null for an unknown email', () => {
    const db = freshDb()
    assert.equal(findByEmail(db, 'nobody@example.com'), null)
    db.close()
  })

  it('returns the user, themeMode included', () => {
    const db = freshDb()
    insertUserRow(db, {
      id: 'u1',
      email: 'anna@example.com',
      themeMode: 'dark',
    })
    assert.deepEqual(findByEmail(db, 'anna@example.com'), {
      id: 'u1',
      email: 'anna@example.com',
      themeMode: 'dark',
    })
    db.close()
  })

  it('matches a differently-cased query (owner decision 2027-01-01)', () => {
    const db = freshDb()
    insertUserRow(db, { id: 'u1', email: 'anna@example.com' })
    assert.deepEqual(findByEmail(db, 'Anna@Example.COM'), {
      id: 'u1',
      email: 'anna@example.com',
      themeMode: null,
    })
    db.close()
  })

  it('still matches exactly on whitespace — no trimming server-side', () => {
    const db = freshDb()
    insertUserRow(db, { id: 'u1', email: 'anna@example.com' })
    assert.equal(findByEmail(db, ' anna@example.com'), null)
    assert.equal(findByEmail(db, 'anna@example.com '), null)
    db.close()
  })

  it('resolves accounts stored mixed-case before the case-insensitive decision', () => {
    const db = freshDb()
    insertUserRow(db, { id: 'u1', email: 'Anna@Example.com' })
    assert.notEqual(findByEmail(db, 'anna@example.com'), null)
    assert.notEqual(findByEmail(db, 'ANNA@EXAMPLE.COM'), null)
    db.close()
  })
})

describe('verifyLogin', () => {
  it('returns the user for the right email and password', async () => {
    const db = freshDb()
    const created = await createUser(
      db,
      'anna@example.com',
      'correct horse',
      NOW,
    )
    const user = await verifyLogin(db, 'anna@example.com', 'correct horse')
    assert.deepEqual(user, created)
    db.close()
  })

  it('returns the same generic null for a wrong password and an unknown email', async () => {
    const db = freshDb()
    await createUser(db, 'anna@example.com', 'correct horse', NOW)
    const wrongPassword = await verifyLogin(db, 'anna@example.com', 'wrong')
    const unknownEmail = await verifyLogin(
      db,
      'nobody@example.com',
      'correct horse',
    )
    assert.equal(wrongPassword, null)
    assert.equal(unknownEmail, null)
    db.close()
  })

  it('logs in with a differently-cased email (owner decision 2027-01-01)', async () => {
    const db = freshDb()
    const created = await createUser(
      db,
      'anna@example.com',
      'correct horse',
      NOW,
    )
    assert.deepEqual(
      await verifyLogin(db, 'Anna@Example.COM', 'correct horse'),
      created,
    )
    db.close()
  })

  it('takes comparable time for an unknown email (dummy-hash derive) and a wrong password', async () => {
    // Spec §7.4's generic failure must not leak which part was wrong through
    // timing. The floor is far below one scrypt at N=2^17 (~0.3 s here) but
    // far above a path that returned without deriving (<1 ms), so it pins
    // the derive without being flaky on faster hardware.
    const db = freshDb()
    await createUser(db, 'anna@example.com', 'correct horse', NOW)
    const time = async (email: string, password: string): Promise<number> => {
      const started = performance.now()
      await verifyLogin(db, email, password)
      return performance.now() - started
    }
    const unknownEmail = await time('nobody@example.com', 'correct horse')
    const wrongPassword = await time('anna@example.com', 'wrong')
    assert.ok(unknownEmail >= 20, `unknown email took ${unknownEmail} ms`)
    assert.ok(wrongPassword >= 20, `wrong password took ${wrongPassword} ms`)
    db.close()
  })
})

describe('setThemeMode', () => {
  it("accepts 'light' and 'dark' and reads them back", () => {
    const db = freshDb()
    insertUserRow(db, { id: 'u1', email: 'anna@example.com' })
    assert.deepEqual(setThemeMode(db, 'u1', 'dark'), {
      id: 'u1',
      email: 'anna@example.com',
      themeMode: 'dark',
    })
    assert.equal(findByEmail(db, 'anna@example.com')?.themeMode, 'dark')
    assert.equal(setThemeMode(db, 'u1', 'light').themeMode, 'light')
    assert.equal(findByEmail(db, 'anna@example.com')?.themeMode, 'light')
    db.close()
  })

  it('rejects values outside the enum loudly', () => {
    const db = freshDb()
    insertUserRow(db, { id: 'u1', email: 'anna@example.com' })
    for (const value of ['blue', '', 'LIGHT', ' light', 'dark ']) {
      assert.throws(() => setThemeMode(db, 'u1', value), TypeError)
    }
    // A rejected value leaves the stored theme untouched.
    assert.equal(findByEmail(db, 'anna@example.com')?.themeMode, null)
    db.close()
  })

  it('refuses an unknown user id loudly', () => {
    const db = freshDb()
    assert.throws(() => setThemeMode(db, 'missing', 'dark'), /no user with id/)
    db.close()
  })
})

// The three queries the rm5k users CLI needs (Task 1.6, controller ruling
// 3): listUsers for `users list`, updatePasswordHash for `users passwd`,
// deleteUser for `users remove`. Additions beyond the Task 1.4 file list,
// flagged in the Task 1.6 report.

describe('listUsers', () => {
  it('returns id + email for every user, ordered by email', () => {
    const db = freshDb()
    insertUserRow(db, { id: 'u2', email: 'bob@example.com' })
    insertUserRow(db, { id: 'u1', email: 'anna@example.com' })
    assert.deepEqual(listUsers(db), [
      { id: 'u1', email: 'anna@example.com' },
      { id: 'u2', email: 'bob@example.com' },
    ])
    db.close()
  })

  it('returns an empty list when there are no users', () => {
    const db = freshDb()
    assert.deepEqual(listUsers(db), [])
    db.close()
  })
})

describe('updatePasswordHash', () => {
  it('re-hashes: the new password verifies, the old one no longer does', async () => {
    const db = freshDb()
    const user = await createUser(db, 'anna@example.com', 'old password', NOW)
    await updatePasswordHash(db, user.id, 'new password')
    assert.deepEqual(
      await verifyLogin(db, 'anna@example.com', 'new password'),
      user,
    )
    assert.equal(
      await verifyLogin(db, 'anna@example.com', 'old password'),
      null,
    )
    db.close()
  })

  it('stores a strong scrypt hash, never the plaintext', async () => {
    const db = freshDb()
    const user = await createUser(db, 'anna@example.com', 'old password', NOW)
    await updatePasswordHash(db, user.id, 'new password')
    const row = db
      .prepare('SELECT password_hash FROM users WHERE id = ?')
      .get(user.id) as { password_hash: string }
    assert.notEqual(row.password_hash, 'new password')
    const parsed = parseHash(row.password_hash)
    assert.ok(parsed)
    assert.equal(isStrongEnough(parsed), true)
    db.close()
  })

  it('refuses an unknown user id loudly', async () => {
    const db = freshDb()
    await assert.rejects(
      updatePasswordHash(db, 'missing', 'new password'),
      /no user with id/,
    )
    db.close()
  })
})

describe('deleteUser', () => {
  it('removes the user and cascades the sessions (ON DELETE CASCADE)', async () => {
    const db = freshDb()
    const user = await createUser(db, 'anna@example.com', 'correct horse', NOW)
    const token = createSession(db, user.id, NOW)
    assert.notEqual(sessionUser(db, token, NOW), null)
    deleteUser(db, user.id)
    assert.equal(findByEmail(db, 'anna@example.com'), null)
    // Behavioral check of the cascade, not just the DDL: the session row is
    // gone, so the token no longer resolves to anyone.
    assert.equal(sessionUser(db, token, NOW), null)
    const row = db.prepare('SELECT COUNT(*) AS n FROM sessions').get() as {
      n: number
    }
    assert.equal(row.n, 0)
    db.close()
  })

  it('leaves other users and their sessions untouched', async () => {
    const db = freshDb()
    const anna = await createUser(db, 'anna@example.com', 'correct horse', NOW)
    const bob = await createUser(db, 'bob@example.com', 'correct horse', NOW)
    const bobToken = createSession(db, bob.id, NOW)
    deleteUser(db, anna.id)
    assert.notEqual(findByEmail(db, 'bob@example.com'), null)
    assert.notEqual(sessionUser(db, bobToken, NOW), null)
    db.close()
  })

  it('refuses an unknown user id loudly', () => {
    const db = freshDb()
    assert.throws(() => deleteUser(db, 'missing'), /no user with id/)
    db.close()
  })
})
