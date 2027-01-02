import {
  createUser,
  deleteUser,
  findByEmail,
  listUsers,
  updatePasswordHash,
} from './auth/users.ts'
import { applyMigrations } from './db/migrate.ts'
import { openDatabase } from './db/open.ts'
import type { DatabaseSync } from 'node:sqlite'

// The rm5k command line (spec §7.6), modeled on money's server/src/cli.ts:
// this module is the only place the commands touch the real world — the
// environment, the clock, the terminal, the database file. Everything else
// is injected, so the dispatch is testable without a TTY (cli.test.ts).
//
// Commands:
//   serve                        runs main.ts (the web container's command)
//   users add|passwd|list|remove <email>   account management (spec §7.4:
//                                no registration endpoint exists)
//   import-firebase, backup      usage lines only — implemented in phase 5;
//                                running them now exits non-zero.
//
// Exit codes are the alerting interface (fail loudly): 0 success,
// 1 operational failure, 2 usage error.
//
// Passwords are read from the terminal with echo disabled (raw mode) —
// never from a stdin pipe, so a password never lands in a script, a pipe
// log or the wrong hands. The password is never written to out or err.

export const USAGE = `usage: rm5k <command> [args]

commands:
  serve                          start the web server (env: PORT, DB_PATH, STATIC_DIR, REVISION)
  users add <email>              create an account; prompts for the password, no echo
  users passwd <email>           set a new password; prompts, no echo
  users list                     list accounts (id + email)
  users remove <email>           delete an account; its sessions go with it
  import-firebase --export <path> [--dry-run] [--replace] [--map-uid <uid>=<email> ...]
                                 not yet implemented (phase 5)
  backup                         not yet implemented (phase 5)

exit codes: 0 success, 1 operational failure, 2 usage error`

export type CliDeps = {
  readonly env: Record<string, string | undefined>
  readonly out: (text: string) => void
  readonly err: (text: string) => void
  readonly now: () => Date
  /** Reads one line with echo disabled; rejects when there is no terminal. */
  readonly readHidden: (prompt: string) => Promise<string>
  /** Runs the web server (the real one imports main.ts). */
  readonly serve: () => Promise<unknown>
  /** Opens the database at the given path, migrations applied. */
  readonly openDb: (path: string) => DatabaseSync
}

// The hidden password read, built on an injectable input stream so the
// non-TTY refusal is testable (cli.test.ts). Raw mode turns echo off at the
// terminal driver, so typed characters never appear on screen; the prompt
// and the trailing newline go to stderr, keeping stdout clean. Ctrl-C
// aborts; backspace edits. A paste that carries more than one line keeps
// only the first — a password prompt asks one question.
export const makeReadHidden = (
  input: NodeJS.ReadStream,
): ((prompt: string) => Promise<string>) => {
  return (prompt: string) =>
    new Promise<string>((resolve, reject) => {
      if (input.isTTY !== true) {
        reject(
          new Error(
            'rm5k: the password prompt requires a terminal; refusing to read a password from a pipe',
          ),
        )
        return
      }
      let line = ''
      const finish = (): void => {
        input.off('data', onData)
        input.off('end', onGone)
        input.off('close', onGone)
        input.off('error', onGone)
        input.setRawMode(false)
        input.pause()
        process.stderr.write('\n')
      }
      const abandon = (error: Error): void => {
        finish()
        reject(error)
      }
      const onData = (chunk: string): void => {
        for (const char of chunk) {
          if (char === '\u0003') {
            // Ctrl-C: raw mode delivers it as data, not a signal.
            abandon(new Error('rm5k: interrupted'))
            return
          }
          if (char === '\r' || char === '\n') {
            finish()
            resolve(line)
            return
          }
          if (char === '\u007f' || char === '\b') {
            line = line.slice(0, -1)
            continue
          }
          line += char
        }
      }
      const onGone = (): void => {
        abandon(new Error('rm5k: the terminal went away mid-prompt'))
      }
      input.setEncoding('utf8')
      // Raw mode BEFORE the prompt is written: echo is off from the first
      // character a fast typist (or a paste) can land, not only from the
      // moment the prompt appears.
      input.setRawMode(true)
      input.resume()
      input.on('data', onData)
      input.on('end', onGone)
      input.on('close', onGone)
      input.on('error', onGone)
      process.stderr.write(prompt)
    })
}

// Runs one command. Returns the exit code; expected failures are reported
// on err with a message, unexpected throws propagate to main().
export const run = async (argv: string[], deps: CliDeps): Promise<number> => {
  const [command, ...rest] = argv

  if (command === 'serve') {
    if (rest.length > 0) {
      deps.err(USAGE)
      return 2
    }
    await deps.serve()
    return 0
  }

  if (command === 'import-firebase' || command === 'backup') {
    deps.err(`rm5k: ${command} is not yet implemented (phase 5)`)
    return 1
  }

  if (command === 'users') {
    return runUsers(rest, deps)
  }

  deps.err(USAGE)
  return 2
}

const runUsers = async (argv: string[], deps: CliDeps): Promise<number> => {
  const [subcommand, ...rest] = argv
  const rawEmail = rest[0]

  if (subcommand === 'list' && rest.length === 0) {
    return withDb(deps, (db) => {
      for (const user of listUsers(db)) {
        deps.out(`${user.id} ${user.email}`)
      }
      return 0
    })
  }

  // Final review, Important 2: the email is trimmed and shape-checked
  // BEFORE any lookup or store. The lookup (findByEmail) is
  // whitespace-exact, so a padded email was stored verbatim and the
  // account could never log in; a malformed email fails loudly here,
  // before the duplicate/unknown check and before any password prompt.
  const email = typeof rawEmail === 'string' ? normalizeEmail(rawEmail) : null
  if (
    email === null &&
    typeof rawEmail === 'string' &&
    rest.length === 1 &&
    (subcommand === 'add' || subcommand === 'passwd' || subcommand === 'remove')
  ) {
    deps.err(
      `rm5k: invalid email ${JSON.stringify(rawEmail)} — expected one address like anna@example.com (surrounding whitespace is trimmed; no inner whitespace; must contain @)`,
    )
    return 1
  }

  if (
    subcommand === 'remove' &&
    typeof email === 'string' &&
    rest.length === 1
  ) {
    return withDb(deps, (db) => {
      const user = findByEmail(db, email)
      if (user === null) {
        deps.err(`rm5k: no user with email ${email}`)
        return 1
      }
      deleteUser(db, user.id)
      deps.out(`removed ${email}`)
      return 0
    })
  }

  if (
    (subcommand === 'add' || subcommand === 'passwd') &&
    typeof email === 'string' &&
    rest.length === 1
  ) {
    return withDb(deps, async (db) => {
      // Check the account BEFORE prompting: nobody types an invisible
      // password only to learn the email was a duplicate or unknown.
      const existing = findByEmail(db, email)
      if (subcommand === 'add' && existing !== null) {
        deps.err(`rm5k: user ${email} already exists`)
        return 1
      }
      if (subcommand === 'passwd' && existing === null) {
        deps.err(`rm5k: no user with email ${email}`)
        return 1
      }
      const password = await promptPassword(
        deps,
        subcommand === 'add' ? 'Password: ' : 'New password: ',
      )
      if (password === null) return 1
      if (subcommand === 'add') {
        // Owner decision 2027-01-01: accounts are stored lowercased; the
        // lookup (findByEmail) is case-insensitive, so the stored form is
        // the canonical one.
        const user = await createUser(
          db,
          email.toLowerCase(),
          password,
          deps.now(),
        )
        deps.out(`created ${user.email} (${user.id})`)
        return 0
      }
      // passwd: the check above guarantees a user; the throw is defensive.
      if (existing === null) {
        throw new Error('runUsers: passwd found no user after the check')
      }
      await updatePasswordHash(db, existing.id, password)
      deps.out(`updated the password of ${email}`)
      return 0
    })
  }

  deps.err(USAGE)
  return 2
}

// Trims the email and checks the basic shape: non-empty after trimming,
// contains @, no whitespace anywhere inside. Returns the trimmed email, or
// null when the shape is wrong (final review, Important 2 — the lookup is
// whitespace-exact, so only the canonical trimmed form may reach it).
const normalizeEmail = (raw: string): string | null => {
  const trimmed = raw.trim()
  if (trimmed === '' || !trimmed.includes('@') || /\s/.test(trimmed)) {
    return null
  }
  return trimmed
}

// Prompts for a password with no echo. Returns the password, or null after
// reporting the failure on err (the caller maps null to exit 1). The
// password itself is never written anywhere.
const promptPassword = async (
  deps: CliDeps,
  prompt: string,
): Promise<string | null> => {
  let password: string
  try {
    password = await deps.readHidden(prompt)
  } catch (error) {
    deps.err(
      error instanceof Error
        ? error.message
        : 'rm5k: could not read the password',
    )
    return null
  }
  if (password === '') {
    deps.err('rm5k: refusing an empty password')
    return null
  }
  return password
}

// Opens the database for one users command and closes it again. DB_PATH is
// required (spec §7.6: configuration from env); a missing one is an error
// on every run, never a silently created empty database.
const withDb = async (
  deps: CliDeps,
  fn: (db: DatabaseSync) => number | Promise<number>,
): Promise<number> => {
  const path = deps.env['DB_PATH']
  if (path === undefined || path === '') {
    deps.err('rm5k: DB_PATH is not set')
    return 1
  }
  const db = deps.openDb(path)
  try {
    return await fn(db)
  } finally {
    db.close()
  }
}

// The real entry point, called by bin/rm5k. Unexpected errors fail loudly
// with the class only — never a message that might quote a path or what
// was typed (money's rule; job output leaves the host).
export const main = async (argv: string[]): Promise<number> => {
  try {
    return await run(argv, {
      env: process.env,
      out: (text) => process.stdout.write(`${text}\n`),
      err: (text) => process.stderr.write(`${text}\n`),
      now: () => new Date(),
      readHidden: makeReadHidden(process.stdin),
      // main.ts is a top-level script: importing it starts the server, and
      // the listening socket keeps the process alive.
      serve: () => import('./main.ts'),
      openDb: (path) => {
        const db = openDatabase(path)
        applyMigrations(db)
        return db
      },
    })
  } catch (error) {
    process.stderr.write(
      `rm5k: failed ${error instanceof Error ? error.constructor.name : typeof error}\n`,
    )
    return 1
  }
}
