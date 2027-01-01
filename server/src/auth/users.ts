import { DUMMY_HASH, hashPassword, verifyPassword } from './password.ts'
import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'

// User queries on the spec §7.2 users table, built on the Task 1.1 db
// modules (open.ts + migrate.ts). The User type is server-local (Task 1.4
// ruling 2: the plan's Task 0.3 type list named six domain types, no User;
// phase 2 can move it to shared/ if the client needs it), aligned with
// GET /api/me → {id, email, themeMode} (spec §7.3). theme_mode is nullable
// in the DDL (§7.2 has no NOT NULL on it), so themeMode is
// 'light' | 'dark' | null — a new account has no theme until the client
// sets one.

export type ThemeMode = 'light' | 'dark'

export type User = {
  id: string
  email: string
  themeMode: ThemeMode | null
}

export type UserRow = {
  id: string
  email: string
  password_hash: string
  theme_mode: string | null
  created_at: string
}

// Strictness per the repo's fail-loudly rule: the CHECK constraint makes a
// theme_mode outside 'light'/'dark'/NULL unreachable through the server, so
// any other value means corruption and throws, never a silent misread.
export const userFromRow = (row: UserRow): User => {
  if (
    row.theme_mode !== null &&
    row.theme_mode !== 'light' &&
    row.theme_mode !== 'dark'
  ) {
    throw new Error(
      `users row ${row.id}: theme_mode ${JSON.stringify(row.theme_mode)} is not 'light', 'dark' or NULL`,
    )
  }
  return { id: row.id, email: row.email, themeMode: row.theme_mode }
}

const findRowByEmail = (db: DatabaseSync, email: string): UserRow | null => {
  const row = db.prepare('SELECT * FROM users WHERE email = ?').get(email) as
    | UserRow
    | undefined
  return row ?? null
}

// Exact match, no case or whitespace normalisation (interpretation call,
// flagged in the Task 1.4 report: the spec makes no normalisation rule for
// emails, and accounts are created through the CLI, so the stored form is
// the canonical one).
export const findByEmail = (db: DatabaseSync, email: string): User | null => {
  const row = findRowByEmail(db, email)
  return row === null ? null : userFromRow(row)
}

// No registration endpoint exists (spec §7.4); accounts are created through
// the rm5k users CLI, which calls this. `now` is injected (house rule: the
// clock is injected, fakes not mocks). theme_mode starts NULL.
export const createUser = async (
  db: DatabaseSync,
  email: string,
  password: string,
  now: Date,
): Promise<User> => {
  const passwordHash = await hashPassword(password)
  const user: User = { id: randomUUID(), email, themeMode: null }
  db.prepare(
    'INSERT INTO users (id, email, password_hash, theme_mode, created_at) VALUES (?, ?, ?, ?, ?)',
  ).run(user.id, user.email, passwordHash, null, now.toISOString())
  return user
}

// Generic failure per spec §7.4: unknown email and wrong password both
// return null — the route maps that null to one "invalid credentials"
// response (Task 1.5). An unknown email verifies against a fixed dummy hash
// so the two paths take comparable time (money's pattern); the dummy derive
// is pinned by the timing-floor test in users.test.ts.
export const verifyLogin = async (
  db: DatabaseSync,
  email: string,
  password: string,
): Promise<User | null> => {
  const row = findRowByEmail(db, email)
  const hashText = row === null ? DUMMY_HASH : row.password_hash
  const matches = await verifyPassword(password, hashText)
  if (row === null || !matches) return null
  return userFromRow(row)
}

// Validates the enum of the §7.2 CHECK constraint (Task 1.2 deferred
// themeMode validation here, ruling 3): wrong values are rejected loudly —
// a TypeError the route maps to 400 (Task 1.5) — and an unknown user id
// throws rather than silently updating nothing.
export const setThemeMode = (
  db: DatabaseSync,
  userId: string,
  themeMode: string,
): User => {
  if (themeMode !== 'light' && themeMode !== 'dark') {
    throw new TypeError(
      `invalid themeMode ${JSON.stringify(themeMode)}: expected 'light' or 'dark'`,
    )
  }
  const result = db
    .prepare('UPDATE users SET theme_mode = ? WHERE id = ?')
    .run(themeMode, userId)
  if (result.changes === 0) {
    throw new Error(`setThemeMode: no user with id ${JSON.stringify(userId)}`)
  }
  const row = db.prepare('SELECT * FROM users WHERE id = ?').get(userId) as
    | UserRow
    | undefined
  if (row === undefined) {
    throw new Error(`setThemeMode: user ${JSON.stringify(userId)} vanished`)
  }
  return userFromRow(row)
}
