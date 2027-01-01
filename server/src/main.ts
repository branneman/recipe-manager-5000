import { API_MAJOR, createServer } from './server.ts'
import { accessSync, constants, statSync } from 'node:fs'
import type { Stats } from 'node:fs'
import { dirname, resolve } from 'node:path'

// The web container's entry point (spec §7.6: `rm5k serve`): configuration
// from env (PORT, DB_PATH, STATIC_DIR, REVISION), migrations at start
// (createServer applies them), listening on PORT.
//
// The server REFUSES to start when a required directory is missing or
// unwritable, and says which (spec §7.6): a missing mount must be an error
// on every run, never a silently created empty database. Exit codes are the
// alerting interface on the host, so every refusal exits non-zero.

const fail: (message: string) => never = (message: string): never => {
  process.stderr.write(`rm5k: refusing to start: ${message}\n`)
  process.exit(1)
}

const env = (name: string): string => {
  const value = process.env[name]
  if (value === undefined || value === '') {
    fail(`environment variable ${name} is not set`)
  }
  return value
}

const statOrFail = (path: string, name: string): Stats => {
  try {
    return statSync(path)
  } catch {
    fail(`${name} directory ${path} does not exist`)
  }
}

const requireDirectory = (
  path: string,
  name: string,
  mode: number,
  what: string,
): void => {
  const stats = statOrFail(path, name)
  if (!stats.isDirectory()) fail(`${name} path ${path} is not a directory`)
  try {
    accessSync(path, mode)
  } catch {
    fail(`${name} directory ${path} is not ${what}`)
  }
}

const portText = env('PORT')
const port = Number(portText)
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  fail(
    `PORT must be an integer between 1 and 65535, got ${JSON.stringify(portText)}`,
  )
}
const dbPath = env('DB_PATH')
const staticDir = env('STATIC_DIR')
const revision = env('REVISION')

// The database's directory must be writable (the db, its WAL and the
// backup snapshot are created there); the static directory must be readable.
requireDirectory(
  dirname(resolve(dbPath)),
  'DB_PATH',
  constants.W_OK,
  'writable',
)
requireDirectory(resolve(staticDir), 'STATIC_DIR', constants.R_OK, 'readable')

const server = createServer({
  dbPath,
  staticDir,
  revision,
  apiMajor: API_MAJOR,
})
server.listen(port, () => {
  process.stdout.write(
    `rm5k: listening on port ${port} (revision ${revision})\n`,
  )
})
