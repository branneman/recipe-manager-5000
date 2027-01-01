import { clientIp } from '../auth/limiter.ts'
import type { LoginLimiter } from '../auth/limiter.ts'
import {
  clearedSessionCookie,
  createSession,
  deleteSession,
  sessionCookie,
  sessionCookieValue,
} from '../auth/session.ts'
import { verifyLogin } from '../auth/users.ts'
import { ApiError } from '../http/errors.ts'
import { emptyReply, jsonReply } from '../http/reply.ts'
import type { Router } from '../http/router.ts'
import {
  isRecord,
  readBody,
  setRequestUser,
  validationReply,
} from './common.ts'
import type { ApiDeps } from './common.ts'
import type { FieldError } from '@rm5k/shared/validate'

// The auth routes of spec §7.3, wired per ruling E:
// login = limiter.retryAfter(clientIp(x-forwarded-for), email) → 429 with
// Retry-After when limited (BEFORE verifying, so a limited client cannot burn
// scrypt); then verifyLogin → null maps to ONE generic 401 "invalid
// credentials"; on success limiter.succeeded(...), createSession(db, user.id,
// now()), Set-Cookie: sessionCookie(token), 204. Logout deletes the session
// row and clears the cookie. Neither bumps rev nor emits SSE (ruling H).

const EMAIL_MAX = 200
const PASSWORD_MAX = 1000

// Interpretation call, flagged for review: the spec names no limits for the
// login body; these only catch abuse, far above any real credential.
const loginProblems = (input: unknown): FieldError[] => {
  if (!isRecord(input)) return [{ field: '$', message: 'must be an object' }]
  const errors: FieldError[] = []
  for (const [field, max] of [
    ['email', EMAIL_MAX],
    ['password', PASSWORD_MAX],
  ] as const) {
    const value = input[field]
    // Phase-2 trim policy: presence means non-empty AFTER trimming — a
    // whitespace-only email or password is a 400, not a 401.
    if (typeof value !== 'string' || value.trim() === '') {
      errors.push({ field, message: 'must be a non-empty string' })
    } else if (value.length > max) {
      errors.push({ field, message: `must be at most ${max} characters` })
    }
  }
  return errors
}

export const addAuthRoutes = (
  router: Router,
  deps: ApiDeps & { readonly limiter: LoginLimiter },
): void => {
  router.add('POST', '/api/auth/login', async (request) => {
    const body = await readBody(request)
    if (!body.ok) return body.reply
    const problems = loginProblems(body.value)
    if (problems.length > 0) return validationReply(problems)
    const { email, password } = body.value as {
      email: string
      password: string
    }
    const forwarded = request.headers['x-forwarded-for']
    const ip = clientIp(
      Array.isArray(forwarded) ? forwarded.join(',') : forwarded,
    )
    const retryAfter = deps.limiter.retryAfter(ip, email)
    if (retryAfter !== null) {
      return jsonReply(
        429,
        {
          error: {
            code: 'rate_limited',
            message: 'Too many login attempts, try again later',
          },
        },
        { 'Retry-After': String(retryAfter) },
      )
    }
    const user = await verifyLogin(deps.db, email, password)
    if (user === null) {
      deps.limiter.failed(ip, email)
      // One generic failure for unknown email and wrong password (spec §7.4).
      throw new ApiError(401, 'invalid_credentials', 'Invalid credentials')
    }
    deps.limiter.succeeded(ip, email)
    const token = createSession(deps.db, user.id, deps.now())
    setRequestUser(request, user)
    return emptyReply(204, { 'Set-Cookie': sessionCookie(token) })
  })

  router.add('POST', '/api/auth/logout', (request) => {
    const token = sessionCookieValue(request.headers.cookie)
    if (token !== null) deleteSession(deps.db, token)
    return emptyReply(204, { 'Set-Cookie': clearedSessionCookie() })
  })
}
