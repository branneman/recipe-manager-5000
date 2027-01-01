// Login rate limiting per spec §7.4: in memory, 5 attempts per 15 min per
// IP+email. The IP comes from X-Forwarded-For, which is trusted because the
// app's only network peer is the front door. Money's
// server/src/auth/limiter.ts is the model; money keys by username alone,
// rm5k keys by IP+email (Task 1.4 ruling 7).

export const LIMIT = { failures: 5, windowMs: 15 * 60 * 1000 } as const

type Window = { readonly startedAt: number; readonly failures: number }

export type LoginLimiter = {
  /** Whole seconds, rounded up, until the IP+email may try again; null if it may try now. */
  retryAfter(ip: string, email: string): number | null
  failed(ip: string, email: string): void
  succeeded(ip: string, email: string): void
}

// IPs and emails are typed by whoever reaches the login, so the state is a
// Map, never an object keyed by them. A window starts at an IP+email's first
// failure and is fixed: later failures do not extend it. Expired windows are
// dropped on every call, which keeps memory bounded by what one window of
// traffic lets through (interpretation call, flagged in the Task 1.4
// report: there is no count-based cap — a flood of distinct IP+email pairs
// within one window grows the map until those windows expire).
export const makeLoginLimiter = (clock: () => Date): LoginLimiter => {
  const windows = new Map<string, Window>()

  const keyOf = (ip: string, email: string): string => `${ip}\n${email}`

  const dropExpired = (now: number): void => {
    for (const [key, window] of windows) {
      if (now - window.startedAt >= LIMIT.windowMs) windows.delete(key)
    }
  }

  return {
    retryAfter(ip, email) {
      const now = clock().getTime()
      dropExpired(now)
      const window = windows.get(keyOf(ip, email))
      if (window === undefined || window.failures < LIMIT.failures) return null
      return Math.ceil((window.startedAt + LIMIT.windowMs - now) / 1000)
    },
    failed(ip, email) {
      const now = clock().getTime()
      dropExpired(now)
      const key = keyOf(ip, email)
      const window = windows.get(key)
      windows.set(
        key,
        window === undefined
          ? { startedAt: now, failures: 1 }
          : { startedAt: window.startedAt, failures: window.failures + 1 },
      )
    },
    succeeded(ip, email) {
      dropExpired(clock().getTime())
      windows.delete(keyOf(ip, email))
    },
  }
}

// The client IP from X-Forwarded-For. Interpretation call (flagged in the
// Task 1.4 report): the LAST entry is taken. The front door is the only
// peer; whether it appends to a client-sent header or overwrites it, the
// last entry is the one the front door itself supplied, while earlier
// entries are client-controlled in the append case. A missing header fails
// closed into one shared '' bucket rather than throwing in a request path.
export const clientIp = (xForwardedFor: string | undefined): string => {
  if (xForwardedFor === undefined) return ''
  const entries = xForwardedFor.split(',')
  return entries[entries.length - 1].trim()
}
