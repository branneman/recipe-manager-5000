import { applyMigrations } from './migrate.ts'
import { openDatabase } from './open.ts'
import assert from 'node:assert/strict'
import type { DatabaseSync } from 'node:sqlite'
import { describe, it } from 'node:test'

// Spec §7.2: forward-only migrations, numbered SQL files in
// server/src/db/migrations/, applied at startup in filename order inside a
// transaction, with the applied version recorded in meta.schema_version.

const ALL_TABLES = [
  'meal_plans',
  'meta',
  'recipes',
  'sessions',
  'shopping_items',
  'users',
]

const freshDb = (): DatabaseSync => {
  const db = openDatabase(':memory:')
  applyMigrations(db)
  return db
}

const tableNames = (db: DatabaseSync): unknown[] =>
  db
    .prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name",
    )
    .all()
    .map((row) => row.name)

// node:sqlite returns rows as null-prototype objects, so tests compare
// field values (or spread rows into plain objects), never the row object
// itself with deepEqual.
const schemaVersion = (db: DatabaseSync): unknown =>
  db.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get()?.value

describe('applyMigrations()', () => {
  it('brings a fresh database to schema_version 1 with all spec §7.2 tables', () => {
    const db = freshDb()
    assert.equal(schemaVersion(db), '1')
    assert.deepEqual(tableNames(db), ALL_TABLES)
    db.close()
  })

  it('running it a second time is a no-op', () => {
    const db = freshDb()
    db.prepare(
      'INSERT INTO recipes (id, name, rev, updated_at) VALUES (?, ?, ?, ?)',
    ).run('r1', 'Pancakes', 1, '2026-12-31T10:00:00.000Z')

    applyMigrations(db)

    assert.equal(schemaVersion(db), '1')
    assert.deepEqual(tableNames(db), ALL_TABLES)
    assert.deepEqual(
      db
        .prepare('SELECT id, name FROM recipes')
        .all()
        .map((row) => ({ ...row })),
      [{ id: 'r1', name: 'Pancakes' }],
    )
    db.close()
  })

  it('a STRICT table rejects a wrong-typed insert', () => {
    const db = freshDb()
    assert.throws(
      () =>
        db
          .prepare(
            'INSERT INTO shopping_items (id, text, position, created_at, updated_at) VALUES (?, ?, ?, ?, ?)',
          )
          .run(
            'i1',
            'Milk',
            'two',
            '2026-12-31T10:00:00.000Z',
            '2026-12-31T10:00:00.000Z',
          ),
      /cannot store TEXT value in INTEGER column/,
    )
    db.close()
  })

  it("the users table's theme_mode CHECK rejects any value but 'light'/'dark'", () => {
    const db = freshDb()
    assert.throws(
      () =>
        db
          .prepare(
            'INSERT INTO users (id, email, password_hash, theme_mode, created_at) VALUES (?, ?, ?, ?, ?)',
          )
          .run(
            'u1',
            'a@example.com',
            'hash',
            'blue',
            '2026-12-31T10:00:00.000Z',
          ),
      /CHECK constraint failed/,
    )
    db.close()
  })
})
