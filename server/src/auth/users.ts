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

// Owner decision 2027-01-01 (phase-2 kickoff): login email matching is
// CASE-INSENSITIVE — the lookup email is lowercased here, and the CLI stores
// new accounts lowercased, so the stored form is canonical. The column side
// is lowered too (lower(email)), so accounts created before the decision
// with a mixed-case stored email keep resolving; the users table is
// household-sized, so the lost index use is irrelevant. Whitespace is NOT
// normalised server-side — the client trims before sending.
const findRowByEmail = (db: DatabaseSync, email: string): UserRow | null => {
  const row = db
    .prepare('SELECT * FROM users WHERE lower(email) = ?')
    .get(email.toLowerCase()) as UserRow | undefined
  return row ?? null
}

// Case-insensitive on the email (owner decision 2027-01-01), exact on
// everything else.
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

// The three queries the rm5k users CLI needs (Task 1.6, controller ruling
// 3) — additions beyond the Task 1.4 export list, flagged in the Task 1.6
// report. Same module style as the existing queries: fail loudly on an
// unknown id, and the clock injected where a timestamp is written (none of
// these three writes a timestamp — the users table has no updated_at).

// `rm5k users list`: id + email for every account, ordered by email so the
// output is deterministic. The password hash never leaves the database.
export const listUsers = (
  db: DatabaseSync,
): Array<{ id: string; email: string }> =>
  (
    db.prepare('SELECT id, email FROM users ORDER BY email').all() as Array<{
      id: string
      email: string
    }>
  ).map((row) => ({ id: row.id, email: row.email }))

// `rm5k users passwd <email>`: re-hash with hashPassword and store. The
// hash is derived here, never passed in, so a caller cannot store a
// plaintext or a weak hash. An unknown id throws rather than silently
// updating nothing (same rule as setThemeMode). Interpretation call,
// flagged in the Task 1.6 report: existing sessions are NOT invalidated —
// spec §7.6 names no such requirement; a later task may add it.
export const updatePasswordHash = async (
  db: DatabaseSync,
  userId: string,
  password: string,
): Promise<void> => {
  const passwordHash = await hashPassword(password)
  const result = db
    .prepare('UPDATE users SET password_hash = ? WHERE id = ?')
    .run(passwordHash, userId)
  if (result.changes === 0) {
    throw new Error(
      `updatePasswordHash: no user with id ${JSON.stringify(userId)}`,
    )
  }
}

// `rm5k users remove <email>`: deletes the user row; the sessions cascade
// via ON DELETE CASCADE (spec §7.2) with foreign_keys on (open.ts) — pinned
// behaviorally in users.test.ts. An unknown id throws, same rule as above.
export const deleteUser = (db: DatabaseSync, userId: string): void => {
  const result = db.prepare('DELETE FROM users WHERE id = ?').run(userId)
  if (result.changes === 0) {
    throw new Error(`deleteUser: no user with id ${JSON.stringify(userId)}`)
  }
}
