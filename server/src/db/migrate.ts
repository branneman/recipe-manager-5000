import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'

// Spec §7.2 + host contract item 4: forward-only migrations, numbered SQL
// files in migrations/, applied at startup in filename order, each inside
// its own transaction, with the applied version recorded in
// meta.schema_version. The directory resolves relative to this module (via
// import.meta.dirname, which is import.meta.url made a path), not the cwd,
// so tests and the future container both work from any working directory.
const MIGRATIONS_DIR = join(import.meta.dirname, 'migrations')

// Filenames are <version>_<name>.sql with zero-padded versions, so plain
// lexicographic filename order is version order.
const versionOf = (filename: string): number => {
  const match = /^(\d+)_.+\.sql$/.exec(filename)
  if (match === null) {
    throw new Error(
      `migration filename must be <version>_<name>.sql: ${filename}`,
    )
  }
  return Number(match[1])
}

// A fresh database has no meta table yet (migration 001 creates it), which
// reads as version 0 — everything is pending.
const currentVersion = (db: DatabaseSync): number => {
  const metaTable = db
    .prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'meta'",
    )
    .get()
  if (metaTable === undefined) return 0
  const row = db
    .prepare("SELECT value FROM meta WHERE key = 'schema_version'")
    .get()
  return row === undefined ? 0 : Number(row.value)
}

const recordVersion = (db: DatabaseSync, version: number): void => {
  db.prepare(
    "INSERT INTO meta (key, value) VALUES ('schema_version', ?) " +
      'ON CONFLICT(key) DO UPDATE SET value = excluded.value',
  ).run(String(version))
}

export function applyMigrations(db: DatabaseSync): void {
  const current = currentVersion(db)
  const pending = readdirSync(MIGRATIONS_DIR)
    .filter((name) => name.endsWith('.sql'))
    .sort()
    .map((name) => ({ name, version: versionOf(name) }))
    .filter(({ version }) => version > current)

  for (const { name, version } of pending) {
    const sql = readFileSync(join(MIGRATIONS_DIR, name), 'utf8')
    db.exec('BEGIN')
    try {
      db.exec(sql)
      recordVersion(db, version)
      db.exec('COMMIT')
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  }
}
