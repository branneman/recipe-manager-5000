import { openDatabase } from './open.ts'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'

// Spec §7.2: WAL and foreign_keys on; ':memory:' supported for tests (it has
// no journal file to switch, so WAL is skipped there).

describe('openDatabase()', () => {
  it('switches a file database to WAL journal mode', () => {
    const dir = mkdtempSync(join(tmpdir(), 'rm5k-open-'))
    try {
      const db = openDatabase(join(dir, 'test.db'))
      const row = db.prepare('PRAGMA journal_mode').get()
      assert.equal(row?.journal_mode, 'wal')
      db.close()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('leaves an in-memory database on the memory journal mode (WAL skipped)', () => {
    const db = openDatabase(':memory:')
    const row = db.prepare('PRAGMA journal_mode').get()
    assert.equal(row?.journal_mode, 'memory')
    db.close()
  })

  it('enforces foreign keys', () => {
    const db = openDatabase(':memory:')
    db.exec('CREATE TABLE parent (id TEXT PRIMARY KEY) STRICT')
    db.exec(
      'CREATE TABLE child (id TEXT PRIMARY KEY, parent_id TEXT NOT NULL REFERENCES parent(id)) STRICT',
    )
    assert.throws(
      () =>
        db
          .prepare('INSERT INTO child (id, parent_id) VALUES (?, ?)')
          .run('c1', 'missing-parent'),
      /FOREIGN KEY constraint failed/,
    )
    db.close()
  })
})
