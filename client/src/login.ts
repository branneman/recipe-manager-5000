import { api } from './api.ts'

// The login request (spec §8.6), extracted from login.tsx into a plain
// module so the node:test suite can pin it (JSX modules are not importable
// under node --test; the repo convention is module-level tests of the I/O
// edges against a loopback stub — see data/index.test.ts).
//
// Final review, Minor 3: this calls api() DIRECTLY, not the data layer's
// request() wrapper. A wrong-password 401 is not a session invalidation,
// so it must not run the global 401 interceptor (clearAllData) — that
// would needlessly re-wipe the stores and the IDB cache and can delay the
// Invalid credentials message behind clearCached's onblocked wait. The
// login screen holds no user data to protect; a 401 still surfaces as
// "Invalid credentials" via the ApiError login.tsx catches.
//
// The email is trimmed + lowercased before sending (owner decision
// 2027-01-01: case-insensitive login); the password is sent exactly as
// typed — its spaces are significant.
export const login = async (email: string, password: string): Promise<void> => {
  await api('/api/auth/login', {
    method: 'POST',
    body: { email: email.trim().toLowerCase(), password },
  })
}
