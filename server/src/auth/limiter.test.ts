import { LIMIT, clientIp, makeLoginLimiter } from './limiter.ts'
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

// Login rate limiting per spec §7.4: in memory, 5 attempts per 15 min per
// IP+email, IP from X-Forwarded-For (trusted — the only peer is the front
// door). Money's server/src/auth/limiter.test.ts is the model; money keys by
// username alone, rm5k keys by IP+email (Task 1.4 ruling 7).

const start = Date.parse('2026-11-28T10:00:00Z')

const setup = () => {
  let now = start
  const limiter = makeLoginLimiter(() => new Date(now))
  const advance = (seconds: number) => {
    now += seconds * 1000
  }
  return { limiter, advance }
}

const fail = (
  limiter: ReturnType<typeof makeLoginLimiter>,
  ip: string,
  email: string,
  times: number,
) => {
  for (let i = 0; i < times; i++) limiter.failed(ip, email)
}

describe('makeLoginLimiter', () => {
  it('limits to five failures in fifteen minutes', () => {
    assert.deepEqual(LIMIT, { failures: 5, windowMs: 900_000 })
  })

  it('four failures leave the IP+email served', () => {
    const { limiter } = setup()
    fail(limiter, '10.0.0.1', 'anna@example.com', 4)
    assert.equal(limiter.retryAfter('10.0.0.1', 'anna@example.com'), null)
  })

  it('the fifth failure locks the IP+email for the whole window', () => {
    const { limiter } = setup()
    fail(limiter, '10.0.0.1', 'anna@example.com', 5)
    assert.equal(limiter.retryAfter('10.0.0.1', 'anna@example.com'), 900)
  })

  it('retryAfter counts down, rounded up, and ends at the window end', () => {
    const { limiter, advance } = setup()
    fail(limiter, '10.0.0.1', 'anna@example.com', 5)
    advance(899)
    assert.equal(limiter.retryAfter('10.0.0.1', 'anna@example.com'), 1)
    advance(1)
    assert.equal(limiter.retryAfter('10.0.0.1', 'anna@example.com'), null)
  })

  it('retryAfter rounds a part second up', () => {
    let now = start
    const limiter = makeLoginLimiter(() => new Date(now))
    fail(limiter, '10.0.0.1', 'anna@example.com', 5)
    now += 899_500
    assert.equal(limiter.retryAfter('10.0.0.1', 'anna@example.com'), 1)
  })

  it('after the window, counting starts again from zero', () => {
    const { limiter, advance } = setup()
    fail(limiter, '10.0.0.1', 'anna@example.com', 5)
    advance(900)
    fail(limiter, '10.0.0.1', 'anna@example.com', 4)
    assert.equal(limiter.retryAfter('10.0.0.1', 'anna@example.com'), null)
    limiter.failed('10.0.0.1', 'anna@example.com')
    assert.equal(limiter.retryAfter('10.0.0.1', 'anna@example.com'), 900)
  })

  it('the window starts at the first failure and is not extended by later ones', () => {
    const { limiter, advance } = setup()
    limiter.failed('10.0.0.1', 'anna@example.com')
    advance(600)
    fail(limiter, '10.0.0.1', 'anna@example.com', 4)
    assert.equal(limiter.retryAfter('10.0.0.1', 'anna@example.com'), 300)
  })

  it('a success clears the count', () => {
    const { limiter } = setup()
    fail(limiter, '10.0.0.1', 'anna@example.com', 4)
    limiter.succeeded('10.0.0.1', 'anna@example.com')
    fail(limiter, '10.0.0.1', 'anna@example.com', 4)
    assert.equal(limiter.retryAfter('10.0.0.1', 'anna@example.com'), null)
  })

  it('a success clears a lock', () => {
    const { limiter } = setup()
    fail(limiter, '10.0.0.1', 'anna@example.com', 5)
    limiter.succeeded('10.0.0.1', 'anna@example.com')
    assert.equal(limiter.retryAfter('10.0.0.1', 'anna@example.com'), null)
  })

  it('another IP or another email is unaffected', () => {
    const { limiter } = setup()
    fail(limiter, '10.0.0.1', 'anna@example.com', 5)
    assert.equal(limiter.retryAfter('10.0.0.2', 'anna@example.com'), null)
    assert.equal(limiter.retryAfter('10.0.0.1', 'ben@example.com'), null)
    fail(limiter, '10.0.0.2', 'anna@example.com', 4)
    assert.equal(limiter.retryAfter('10.0.0.2', 'anna@example.com'), null)
  })

  it('keys that look like object internals are ordinary keys', () => {
    const { limiter } = setup()
    fail(limiter, '__proto__', 'constructor', 5)
    assert.equal(limiter.retryAfter('__proto__', 'constructor'), 900)
    assert.equal(limiter.retryAfter('toString', 'constructor'), null)
  })

  it('expired windows are dropped, keeping memory bounded by one window of traffic', () => {
    const { limiter, advance } = setup()
    for (let i = 0; i < 10_000; i++) {
      limiter.failed(`10.0.${i}.1`, `user-${i}@example.com`)
    }
    advance(900)
    fail(limiter, '10.0.0.1', 'user-0@example.com', 4)
    assert.equal(limiter.retryAfter('10.0.0.1', 'user-0@example.com'), null)
    limiter.failed('10.0.0.1', 'user-0@example.com')
    assert.equal(limiter.retryAfter('10.0.0.1', 'user-0@example.com'), 900)
    assert.equal(
      limiter.retryAfter('10.0.9999.1', 'user-9999@example.com'),
      null,
    )
  })
})

describe('clientIp', () => {
  it('takes the last X-Forwarded-For entry — the one the front door added', () => {
    assert.equal(clientIp('203.0.113.7'), '203.0.113.7')
    assert.equal(clientIp('198.51.100.1, 203.0.113.7'), '203.0.113.7')
    assert.equal(clientIp('198.51.100.1 , 203.0.113.7 '), '203.0.113.7')
  })

  it('a missing header fails closed into one shared bucket', () => {
    assert.equal(clientIp(undefined), '')
    assert.equal(clientIp(''), '')
  })
})
