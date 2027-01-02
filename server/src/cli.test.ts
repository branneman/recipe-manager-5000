import { findByEmail, listUsers, verifyLogin } from './auth/users.ts'
import { makeReadHidden, run } from './cli.ts'
import type { CliDeps } from './cli.ts'
import { applyMigrations } from './db/migrate.ts'
import { openDatabase } from './db/open.ts'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { describe, it } from 'node:test'

// Dispatch tests for the rm5k CLI (Task 1.6, controller ruling 7) — an
// addition beyond the plan's file list, which names no test file for
// cli.ts. Everything testable without a TTY is pinned here: the usage
// text, the non-zero exits on unknown commands and on the not-yet-
// implemented phase-5 commands, and the users subcommands against a real
// (temporary file) database with an injected password reader. The
// interactive echo-disabled read itself needs a real terminal; its non-TTY
// refusal is pinned below, and the TTY path is exercised manually (see the
// Task 1.6 report).
//
// Exit codes (the alerting interface): 0 success, 1 operational failure,
// 2 usage error.

const NOW = new Date('2026-12-31T10:00:00.000Z')

type Harness = {
  readonly deps: CliDeps
  readonly stdout: string[]
  readonly stderr: string[]
  readonly prompts: string[]
  readonly state: { served: boolean }
  readonly dbPath: string
  readonly cleanup: () => void
}

const makeHarness = (options: {
  readonly env?: Record<string, string | undefined>
  readonly passwords?: string[]
}): Harness => {
  const dir = mkdtempSync(join(tmpdir(), 'rm5k-cli-test-'))
  const dbPath = join(dir, 'test.db')
  const stdout: string[] = []
  const stderr: string[] = []
  const prompts: string[] = []
  const state = { served: false }
  const passwords = [...(options.passwords ?? [])]
  const deps: CliDeps = {
    env: options.env ?? { DB_PATH: dbPath },
    out: (text) => {
      stdout.push(text)
    },
    err: (text) => {
      stderr.push(text)
    },
    now: () => NOW,
    readHidden: (prompt) => {
      prompts.push(prompt)
      const next = passwords.shift()
      if (next === undefined) {
        return Promise.reject(new Error('no password queued in the test'))
      }
      return Promise.resolve(next)
    },
    serve: () => {
      state.served = true
      return Promise.resolve()
    },
    openDb: (path) => {
      const db = openDatabase(path)
      applyMigrations(db)
      return db
    },
  }
  return {
    deps,
    stdout,
    stderr,
    prompts,
    state,
    dbPath,
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  }
}

// Opens the harness's database on a separate connection, for assertions
// about what a command actually stored.
const withDb = <T>(harness: Harness, fn: (db: DatabaseSync) => T): T => {
  const db = openDatabase(harness.dbPath)
  applyMigrations(db)
  try {
    return fn(db)
  } finally {
    db.close()
  }
}

describe('usage and unknown commands', () => {
  it('prints the usage text and exits non-zero with no arguments', async () => {
    const h = makeHarness({})
    try {
      const code = await run([], h.deps)
      assert.equal(code, 2)
      const text = h.stderr.join('\n')
      assert.match(text, /usage: rm5k/)
      // The usage lists ALL commands, including the phase-5 ones.
      for (const command of [
        'serve',
        'users add',
        'users passwd',
        'users list',
        'users remove',
        'import-firebase',
        'backup',
      ]) {
        assert.ok(text.includes(command), `usage misses ${command}`)
      }
      assert.deepEqual(h.stdout, [])
    } finally {
      h.cleanup()
    }
  })

  it('exits non-zero on an unknown command, usage on stderr', async () => {
    const h = makeHarness({})
    try {
      const code = await run(['frobnicate'], h.deps)
      assert.equal(code, 2)
      assert.match(h.stderr.join('\n'), /usage: rm5k/)
    } finally {
      h.cleanup()
    }
  })

  it('exits non-zero on an unknown users subcommand', async () => {
    const h = makeHarness({})
    try {
      assert.equal(await run(['users', 'frob'], h.deps), 2)
      assert.equal(await run(['users'], h.deps), 2)
    } finally {
      h.cleanup()
    }
  })

  it('exits non-zero when users add/passwd/remove lack the email', async () => {
    const h = makeHarness({})
    try {
      assert.equal(await run(['users', 'add'], h.deps), 2)
      assert.equal(await run(['users', 'passwd'], h.deps), 2)
      assert.equal(await run(['users', 'remove'], h.deps), 2)
      assert.equal(await run(['users', 'list', 'extra'], h.deps), 2)
      assert.equal(await run(['serve', 'extra'], h.deps), 2)
    } finally {
      h.cleanup()
    }
  })
})

describe('phase-5 commands', () => {
  it('import-firebase exits non-zero with a not-yet-implemented message', async () => {
    const h = makeHarness({})
    try {
      const code = await run(
        ['import-firebase', '--export', 'export.json'],
        h.deps,
      )
      assert.equal(code, 1)
      assert.match(h.stderr.join('\n'), /not yet implemented/)
    } finally {
      h.cleanup()
    }
  })

  it('backup exits non-zero with a not-yet-implemented message', async () => {
    const h = makeHarness({})
    try {
      const code = await run(['backup'], h.deps)
      assert.equal(code, 1)
      assert.match(h.stderr.join('\n'), /not yet implemented/)
    } finally {
      h.cleanup()
    }
  })
})

describe('serve', () => {
  it('dispatches to the injected serve and exits 0', async () => {
    const h = makeHarness({})
    try {
      const code = await run(['serve'], h.deps)
      assert.equal(code, 0)
      assert.equal(h.state.served, true)
    } finally {
      h.cleanup()
    }
  })
})

describe('users add', () => {
  it('creates the account and never writes the password to out or err', async () => {
    const h = makeHarness({ passwords: ['correct horse'] })
    try {
      const code = await run(['users', 'add', 'anna@example.com'], h.deps)
      assert.equal(code, 0)
      assert.equal(h.prompts.length, 1)
      const user = withDb(h, (db) => findByEmail(db, 'anna@example.com'))
      assert.notEqual(user, null)
      // The password must appear nowhere in the command's output.
      const all = [...h.stdout, ...h.stderr, ...h.prompts].join('\n')
      assert.ok(!all.includes('correct horse'), 'password leaked into output')
      // And it actually verifies as the account's password.
      const verified = await withDb(h, (db) =>
        verifyLogin(db, 'anna@example.com', 'correct horse'),
      )
      assert.deepEqual(verified, user)
    } finally {
      h.cleanup()
    }
  })

  it('refuses a duplicate email, non-zero, without prompting again', async () => {
    const h = makeHarness({ passwords: ['one', 'two'] })
    try {
      assert.equal(await run(['users', 'add', 'anna@example.com'], h.deps), 0)
      const code = await run(['users', 'add', 'anna@example.com'], h.deps)
      assert.equal(code, 1)
      assert.match(h.stderr.join('\n'), /already exists/)
      // The account is checked BEFORE the prompt: no second password read.
      assert.equal(h.prompts.length, 1)
    } finally {
      h.cleanup()
    }
  })

  it('refuses an empty password, non-zero', async () => {
    const h = makeHarness({ passwords: [''] })
    try {
      const code = await run(['users', 'add', 'anna@example.com'], h.deps)
      assert.equal(code, 1)
      assert.match(h.stderr.join('\n'), /empty password/)
      assert.equal(
        withDb(h, (db) => findByEmail(db, 'anna@example.com')),
        null,
      )
    } finally {
      h.cleanup()
    }
  })

  it('fails loudly when DB_PATH is not set', async () => {
    const h = makeHarness({ env: {}, passwords: ['correct horse'] })
    try {
      const code = await run(['users', 'add', 'anna@example.com'], h.deps)
      assert.equal(code, 1)
      assert.match(h.stderr.join('\n'), /DB_PATH/)
    } finally {
      h.cleanup()
    }
  })

  it('stores the email lowercased and refuses a differently-cased duplicate (owner decision 2027-01-01)', async () => {
    const h = makeHarness({ passwords: ['correct horse', 'another'] })
    try {
      const code = await run(['users', 'add', 'Anna@Example.COM'], h.deps)
      assert.equal(code, 0)
      assert.match(h.stdout.join('\n'), /created anna@example\.com/)
      const user = withDb(h, (db) => findByEmail(db, 'anna@example.com'))
      assert.notEqual(user, null)
      assert.equal(user?.email, 'anna@example.com')
      // The lookup is case-insensitive, so the differently-cased duplicate
      // is refused before any second password prompt.
      const duplicate = await run(['users', 'add', 'ANNA@example.com'], h.deps)
      assert.equal(duplicate, 1)
      assert.match(h.stderr.join('\n'), /already exists/)
      assert.equal(h.prompts.length, 1)
    } finally {
      h.cleanup()
    }
  })
  it('trims a padded email and creates the account under the trimmed address (final review, Important 2)', async () => {
    const h = makeHarness({ passwords: ['correct horse'] })
    try {
      const code = await run(['users', 'add', '  Anna@Example.com  '], h.deps)
      assert.equal(code, 0)
      assert.match(h.stdout.join('\n'), /created anna@example\.com \(/)
      const user = withDb(h, (db) => findByEmail(db, 'anna@example.com'))
      assert.notEqual(user, null)
      assert.equal(user?.email, 'anna@example.com')
      // The account can actually log in with the trimmed address.
      const verified = await withDb(h, (db) =>
        verifyLogin(db, 'anna@example.com', 'correct horse'),
      )
      assert.deepEqual(verified, user)
    } finally {
      h.cleanup()
    }
  })

  it('refuses a whitespace-only email, non-zero, without prompting (final review, Important 2)', async () => {
    const h = makeHarness({ passwords: ['correct horse'] })
    try {
      const code = await run(['users', 'add', '   '], h.deps)
      assert.equal(code, 1)
      assert.match(h.stderr.join('\n'), /invalid email/)
      assert.deepEqual(h.prompts, [])
      assert.equal(
        withDb(h, (db) => listUsers(db).length),
        0,
      )
    } finally {
      h.cleanup()
    }
  })

  it('refuses an email without @, non-zero, without prompting (final review, Important 2)', async () => {
    const h = makeHarness({ passwords: ['correct horse'] })
    try {
      const code = await run(['users', 'add', 'anna.example.com'], h.deps)
      assert.equal(code, 1)
      assert.match(h.stderr.join('\n'), /invalid email/)
      assert.deepEqual(h.prompts, [])
      assert.equal(
        withDb(h, (db) => listUsers(db).length),
        0,
      )
    } finally {
      h.cleanup()
    }
  })

  it('refuses an email with inner whitespace, non-zero, without prompting (final review, Important 2)', async () => {
    const h = makeHarness({ passwords: ['correct horse'] })
    try {
      const code = await run(['users', 'add', 'anna @example.com'], h.deps)
      assert.equal(code, 1)
      assert.match(h.stderr.join('\n'), /invalid email/)
      assert.deepEqual(h.prompts, [])
      assert.equal(
        withDb(h, (db) => listUsers(db).length),
        0,
      )
    } finally {
      h.cleanup()
    }
  })
})

describe('users list', () => {
  it('prints id + email for every account', async () => {
    const h = makeHarness({ passwords: ['one', 'two'] })
    try {
      await run(['users', 'add', 'bob@example.com'], h.deps)
      await run(['users', 'add', 'anna@example.com'], h.deps)
      h.stdout.length = 0
      const code = await run(['users', 'list'], h.deps)
      assert.equal(code, 0)
      const lines = h.stdout
      assert.equal(lines.length, 2)
      // Ordered by email; each line is "<uuid> <email>".
      assert.match(lines[0] ?? '', /^[0-9a-f-]{36} anna@example\.com$/)
      assert.match(lines[1] ?? '', /^[0-9a-f-]{36} bob@example\.com$/)
    } finally {
      h.cleanup()
    }
  })
})

describe('users passwd', () => {
  it('re-hashes the password: new verifies, old does not', async () => {
    const h = makeHarness({ passwords: ['old password', 'new password'] })
    try {
      await run(['users', 'add', 'anna@example.com'], h.deps)
      const code = await run(['users', 'passwd', 'anna@example.com'], h.deps)
      assert.equal(code, 0)
      const oldLogin = await withDb(h, (db) =>
        verifyLogin(db, 'anna@example.com', 'old password'),
      )
      assert.equal(oldLogin, null)
      const newLogin = await withDb(h, (db) =>
        verifyLogin(db, 'anna@example.com', 'new password'),
      )
      assert.notEqual(newLogin, null)
      const all = [...h.stdout, ...h.stderr, ...h.prompts].join('\n')
      assert.ok(!all.includes('new password'), 'password leaked into output')
    } finally {
      h.cleanup()
    }
  })

  it('exits non-zero for an unknown email, without prompting', async () => {
    const h = makeHarness({ passwords: ['new password'] })
    try {
      const code = await run(['users', 'passwd', 'nobody@example.com'], h.deps)
      assert.equal(code, 1)
      assert.match(h.stderr.join('\n'), /no user/)
      assert.deepEqual(h.prompts, [])
    } finally {
      h.cleanup()
    }
  })
})

describe('users remove', () => {
  it('deletes the account, exit 0', async () => {
    const h = makeHarness({ passwords: ['correct horse'] })
    try {
      await run(['users', 'add', 'anna@example.com'], h.deps)
      const code = await run(['users', 'remove', 'anna@example.com'], h.deps)
      assert.equal(code, 0)
      assert.equal(
        withDb(h, (db) => findByEmail(db, 'anna@example.com')),
        null,
      )
    } finally {
      h.cleanup()
    }
  })

  it('exits non-zero for an unknown email', async () => {
    const h = makeHarness({})
    try {
      const code = await run(['users', 'remove', 'nobody@example.com'], h.deps)
      assert.equal(code, 1)
      assert.match(h.stderr.join('\n'), /no user/)
    } finally {
      h.cleanup()
    }
  })
})

describe('the password prompt', () => {
  it('refuses to read from a stdin that is not a terminal', async () => {
    // node:test runs with piped stdin, so the guard is exercised for real:
    // a password must never be read from a pipe.
    const fakeInput = { isTTY: false } as unknown as NodeJS.ReadStream
    const readHidden = makeReadHidden(fakeInput)
    await assert.rejects(readHidden('Password: '), /requires a terminal/)
  })
})
