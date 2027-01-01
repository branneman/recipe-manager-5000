import { NO_STORE, SECURITY_HEADERS } from './headers.ts'
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

describe('SECURITY_HEADERS', () => {
  it('is exactly the spec §7.4 table', () => {
    assert.deepEqual(SECURITY_HEADERS, {
      'Content-Security-Policy':
        "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; font-src 'self'; connect-src 'self'; manifest-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Resource-Policy': 'same-origin',
      'Permissions-Policy':
        'accelerometer=(), camera=(), display-capture=(), geolocation=(), gyroscope=(), hid=(), magnetometer=(), microphone=(), midi=(), payment=(), publickey-credentials-get=(), screen-wake-lock=(), serial=(), usb=()',
      'X-Frame-Options': 'DENY',
    })
  })

  it('allows no inline script: the CSP has no unsafe-inline and no unsafe-eval', () => {
    const csp = SECURITY_HEADERS['Content-Security-Policy'] ?? ''
    assert.ok(csp.includes("default-src 'none'"))
    assert.ok(csp.includes("script-src 'self'"))
    assert.ok(!csp.includes('unsafe-inline'))
    assert.ok(!csp.includes('unsafe-eval'))
  })

  it('carries no HSTS: transport security is the front door’s job (spec §7.4)', () => {
    assert.ok(!('Strict-Transport-Security' in SECURITY_HEADERS))
  })

  it('cannot be changed at run time, so no route can loosen it', () => {
    assert.ok(Object.isFrozen(SECURITY_HEADERS))
  })
})

describe('NO_STORE', () => {
  it('is the spec §7.3 no-store for /api/* responses', () => {
    assert.deepEqual(NO_STORE, { 'Cache-Control': 'no-store' })
  })

  it('is frozen too', () => {
    assert.ok(Object.isFrozen(NO_STORE))
  })
})
