import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto'
import { promisify } from 'node:util'

// Password hashing per spec §7.4 and the plan's Global Constraints: scrypt
// at N=2^17, r=8, p=1 (one check holds 128 MiB, which drives the host-side
// memory sizing), per-user random salt, parameters stored in the hash
// string, compared with timingSafeEqual. Money's server/src/auth/password.ts
// is the model; the hash format follows the Task 1.4 ruling —
// scrypt$N$r$p$salt$hash — where money's is scrypt$N=..,r=..,p=..$salt$key.

export const SCRYPT = {
  N: 131072,
  r: 8,
  p: 1,
  saltBytes: 16,
  keyBytes: 32,
} as const

// scrypt at N = 2^17, r = 8 needs 128 MiB; Node's default limit is 32 MiB.
const MAX_MEMORY = 256 * 1024 * 1024

export type PasswordHash = {
  N: number
  r: number
  p: number
  salt: Buffer
  key: Buffer
}

const derive = promisify(scrypt) as (
  password: string,
  salt: Buffer,
  keyLength: number,
  options: { N: number; r: number; p: number; maxmem: number },
) => Promise<Buffer>

// Standard base64 alphabet, padding removed.
const encode = (bytes: Buffer): string =>
  bytes.toString('base64').replace(/=+$/, '')

const BASE64 = /^[A-Za-z0-9+/]+$/

// scrypt$N$r$p$salt$hash — six $-separated parts, numeric parameters.
export const parseHash = (text: string): PasswordHash | null => {
  const parts = text.split('$')
  if (parts.length !== 6) return null
  const [algorithm, n, r, p, salt, key] = parts
  if (algorithm !== 'scrypt') return null
  if (!/^\d+$/.test(n) || !/^\d+$/.test(r) || !/^\d+$/.test(p)) return null
  if (!BASE64.test(salt) || !BASE64.test(key)) return null
  return {
    N: Number(n),
    r: Number(r),
    p: Number(p),
    salt: Buffer.from(salt, 'base64'),
    key: Buffer.from(key, 'base64'),
  }
}

export const formatHash = (hash: PasswordHash): string =>
  `scrypt$${hash.N}$${hash.r}$${hash.p}$${encode(hash.salt)}$${encode(hash.key)}`

const MAX_P = 16

const isPowerOfTwo = (n: number): boolean =>
  Number.isInteger(n) && n > 0 && Number.isInteger(Math.log2(n))

// The memory scrypt needs, as Node bounds it. A hash that needs more than
// MAX_MEMORY is refused, since at verify derive would throw.
const memoryNeeded = (hash: PasswordHash): number =>
  128 * hash.r * (hash.N + 2) + 128 * hash.r * hash.p

// Only hashes at least as strong as this server's own parameters verify:
// anything weaker or over the memory limit means the stored text was
// tampered with, and is refused (fail closed) rather than derived.
export const isStrongEnough = (hash: PasswordHash): boolean =>
  isPowerOfTwo(hash.N) &&
  hash.N >= SCRYPT.N &&
  hash.r >= SCRYPT.r &&
  hash.p >= SCRYPT.p &&
  hash.p <= MAX_P &&
  hash.salt.length === SCRYPT.saltBytes &&
  hash.key.length === SCRYPT.keyBytes &&
  memoryNeeded(hash) <= MAX_MEMORY

export const hashPassword = async (password: string): Promise<string> => {
  const salt = randomBytes(SCRYPT.saltBytes)
  const key = await derive(password, salt, SCRYPT.keyBytes, {
    N: SCRYPT.N,
    r: SCRYPT.r,
    p: SCRYPT.p,
    maxmem: MAX_MEMORY,
  })
  return formatHash({ N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p, salt, key })
}

// Takes the stored hash TEXT, not a parsed hash: the text is what the
// database holds and what an attacker would tamper with. Malformed or
// too-weak text is refused with false — verifyPassword never throws on
// stored text (ruling: fail loudly as a refused login, not a 500).
export const verifyPassword = async (
  password: string,
  hashText: string,
): Promise<boolean> => {
  const hash = parseHash(hashText)
  if (hash === null || !isStrongEnough(hash)) return false
  const key = await derive(password, hash.salt, hash.key.length, {
    N: hash.N,
    r: hash.r,
    p: hash.p,
    maxmem: MAX_MEMORY,
  })
  return timingSafeEqual(key, hash.key)
}

// A fixed literal, never computed at load: that would cost a quarter second
// at every start. verifyLogin checks against it when the email is unknown,
// so that path takes as long as a wrong password (money's pattern; spec
// §7.4's generic failure must not leak which part was wrong through timing).
const DUMMY_HASH_TEXT =
  'scrypt$131072$8$1$BwcHBwcHBwcHBwcHBwcHBw$CQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQk'

const parsedDummy = parseHash(DUMMY_HASH_TEXT)
if (parsedDummy === null || !isStrongEnough(parsedDummy)) {
  throw new Error('DUMMY_HASH is not a hash this server accepts')
}

export const DUMMY_HASH: string = DUMMY_HASH_TEXT
