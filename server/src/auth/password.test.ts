import {
  DUMMY_HASH,
  SCRYPT,
  formatHash,
  hashPassword,
  isStrongEnough,
  parseHash,
  verifyPassword,
} from './password.ts'
import type { PasswordHash } from './password.ts'
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

// scrypt at N=2^17, r=8, p=1 (spec §7.4, plan Global Constraints). Hash
// format per the Task 1.4 ruling: scrypt$N$r$p$salt$hash, standard base64
// without padding, parameters stored in the string. Money's
// server/src/auth/password.test.ts is the model; the format differs
// (money's is scrypt$N=..,r=..,p=..$salt$key).

const sample: PasswordHash = {
  N: SCRYPT.N,
  r: SCRYPT.r,
  p: SCRYPT.p,
  salt: Buffer.alloc(SCRYPT.saltBytes, 1),
  key: Buffer.alloc(SCRYPT.keyBytes, 2),
}

const withParts = (replace: (parts: string[]) => string[]): string =>
  replace(formatHash(sample).split('$')).join('$')

describe('formatHash/parseHash', () => {
  it('round-trips through the scrypt$N$r$p$salt$hash text', () => {
    const text = formatHash(sample)
    assert.match(text, /^scrypt\$131072\$8\$1\$[A-Za-z0-9+/]+\$[A-Za-z0-9+/]+$/)
    assert.deepEqual(parseHash(text), sample)
  })

  it('refuses malformed text', async (t) => {
    const good = formatHash(sample)
    const cases: Record<string, string> = {
      'another algorithm name': good.replace('scrypt', 'argon2'),
      'a missing part': withParts((p) => p.slice(0, 5)),
      'an extra $ part': `${good}$more`,
      'padding =': `${good}=`,
      'a non-number parameter': good.replace('$131072$', '$lots$'),
      'an empty salt': withParts((p) => [p[0], p[1], p[2], p[3], '', p[5]]),
      'a non-base64 salt': withParts((p) => [
        p[0],
        p[1],
        p[2],
        p[3],
        '***',
        p[5],
      ]),
    }
    for (const [name, text] of Object.entries(cases)) {
      await t.test(name, () => assert.equal(parseHash(text), null))
    }
  })
})

describe('isStrongEnough', () => {
  it('refuses N=65536, r=4, a 15-byte salt and a 31-byte key', () => {
    assert.equal(isStrongEnough(sample), true)
    assert.equal(isStrongEnough({ ...sample, N: 65536 }), false)
    assert.equal(isStrongEnough({ ...sample, r: 4 }), false)
    assert.equal(isStrongEnough({ ...sample, salt: Buffer.alloc(15) }), false)
    assert.equal(isStrongEnough({ ...sample, key: Buffer.alloc(31) }), false)
  })

  it('refuses what scrypt could not derive within its memory limit', () => {
    assert.equal(isStrongEnough({ ...sample, N: 2 ** 18 }), false)
    assert.equal(isStrongEnough({ ...sample, r: 16 }), false)
    assert.equal(isStrongEnough({ ...sample, p: 17 }), false)
    assert.equal(isStrongEnough({ ...sample, N: 131073 }), false)
    assert.equal(
      isStrongEnough({ ...sample, N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p }),
      true,
    )
  })
})

describe('hashPassword', () => {
  it('uses a fresh random salt per call and the full parameters', async () => {
    const first = await hashPassword('correct horse battery')
    const second = await hashPassword('correct horse battery')
    assert.notEqual(first, second)
    for (const text of [first, second]) {
      const parsed = parseHash(text)
      assert.ok(parsed)
      assert.equal(parsed.N, SCRYPT.N)
      assert.equal(parsed.r, SCRYPT.r)
      assert.equal(parsed.p, SCRYPT.p)
      assert.equal(parsed.salt.length, SCRYPT.saltBytes)
      assert.equal(parsed.key.length, SCRYPT.keyBytes)
      assert.equal(isStrongEnough(parsed), true)
    }
  })
})

describe('verifyPassword', () => {
  it('accepts the password and refuses one character changed or a tampered hash', async () => {
    const text = await hashPassword('correct horse battery')
    assert.equal(await verifyPassword('correct horse battery', text), true)
    assert.equal(await verifyPassword('correct horse batterz', text), false)
    // One character flipped in the stored key: tampering, not a wrong password.
    // Flip the FIRST character: all 6 of its bits are significant, so the
    // decoded key always changes. (The LAST base64 char of a 32-byte key
    // carries only 4 significant bits — flipping it can leave the decoded
    // key identical, which made this test flake ~1/16 of runs on CI.)
    const parts = text.split('$')
    const key = parts[5]
    parts[5] = `${key[0] === 'A' ? 'B' : 'A'}${key.slice(1)}`
    assert.equal(
      await verifyPassword('correct horse battery', parts.join('$')),
      false,
    )
  })

  it('refuses malformed hash text, returning false and never throwing', async (t) => {
    const good = formatHash(sample)
    const cases: Record<string, string> = {
      'another algorithm name': good.replace('scrypt', 'argon2'),
      'a missing part': withParts((p) => p.slice(0, 5)),
      'an extra $ part': `${good}$more`,
      'padding =': `${good}=`,
      'a non-number parameter': good.replace('$131072$', '$lots$'),
      'an empty salt': withParts((p) => [p[0], p[1], p[2], p[3], '', p[5]]),
      'empty text': '',
    }
    for (const [name, text] of Object.entries(cases)) {
      await t.test(name, async () => {
        assert.equal(await verifyPassword('correct horse battery', text), false)
      })
    }
  })

  it('refuses well-formed but tampered parameter sets without deriving', async (t) => {
    // A hash whose parameters would make scrypt throw (over the memory
    // limit) or that are weaker than this server accepts is refused before
    // any derive — verifyPassword never throws on stored text.
    const cases: Record<string, PasswordHash> = {
      'N below the minimum': { ...sample, N: 65536 },
      'N not a power of two': { ...sample, N: 131073 },
      'N over the memory limit': { ...sample, N: 2 ** 18 },
      'r below the minimum': { ...sample, r: 4 },
      'p above the maximum': { ...sample, p: 17 },
      'a 15-byte salt': { ...sample, salt: Buffer.alloc(15) },
      'a 31-byte key': { ...sample, key: Buffer.alloc(31) },
    }
    for (const [name, hash] of Object.entries(cases)) {
      await t.test(name, async () => {
        assert.equal(
          await verifyPassword('correct horse battery', formatHash(hash)),
          false,
        )
      })
    }
  })

  it('refuses any password against the dummy hash (the unknown-email path)', async () => {
    const parsed = parseHash(DUMMY_HASH)
    assert.ok(parsed)
    assert.equal(isStrongEnough(parsed), true)
    assert.equal(parsed.N, SCRYPT.N)
    assert.equal(parsed.r, SCRYPT.r)
    assert.equal(parsed.p, SCRYPT.p)
    assert.equal(await verifyPassword('anything at all', DUMMY_HASH), false)
  })
})
