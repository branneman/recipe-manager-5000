import { DatabaseSync } from 'node:sqlite'

// Spec §7.2: WAL and foreign_keys on. ':memory:' (used by tests) has no
// journal file to switch into WAL, so the pragma is skipped there — issuing
// it would be a silent no-op.
export function openDatabase(path: string): DatabaseSync {
  const db = new DatabaseSync(path)
  db.exec('PRAGMA foreign_keys = ON')
  if (path !== ':memory:') {
    db.exec('PRAGMA journal_mode = WAL')
  }
  return db
}
