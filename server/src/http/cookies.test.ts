import { clearedCookie, parseCookies, serializeCookie } from './cookies.ts'
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

describe('parseCookies()', () => {
  it('returns an empty record for a missing header', () => {
    assert.deepEqual(parseCookies(undefined), {})
  })

  it('parses every pair, trimming the spaces around them', () => {
    assert.deepEqual(parseCookies('a=1; b=2;c=3'), { a: '1', b: '2', c: '3' })
  })

  it('splits a pair on its first = only, so values may contain =', () => {
    assert.deepEqual(parseCookies('token=abc=='), { token: 'abc==' })
  })

  it('skips pairs without an = and empty segments', () => {
    assert.deepEqual(parseCookies('a=1;;nope;  ;b=2'), { a: '1', b: '2' })
  })

  it('keeps the first occurrence of a repeated name (interpretation call)', () => {
    assert.deepEqual(parseCookies('a=1; a=2'), { a: '1' })
  })

  it('does not decode the value: cookie octets are taken as sent', () => {
    assert.deepEqual(parseCookies('t=%41%42'), { t: '%41%42' })
  })
})

describe('serializeCookie()', () => {
  it('serializes a bare pair', () => {
    assert.equal(serializeCookie('name', 'value'), 'name=value')
  })

  it('serializes every attribute in a fixed order', () => {
    assert.equal(
      serializeCookie('__Host-rm5k_session', 'tok', {
        path: '/',
        maxAge: 31536000,
        httpOnly: true,
        secure: true,
        sameSite: 'Lax',
      }),
      '__Host-rm5k_session=tok; Path=/; Max-Age=31536000; HttpOnly; Secure; SameSite=Lax',
    )
  })

  it('serializes Domain and SameSite=None', () => {
    assert.equal(
      serializeCookie('a', 'b', {
        domain: 'example.test',
        sameSite: 'None',
        secure: true,
      }),
      'a=b; Domain=example.test; Secure; SameSite=None',
    )
  })

  it('refuses a name outside the RFC 6265 token alphabet', () => {
    for (const name of ['', 'a b', 'a;b', 'a,b', '"a"', 'a\\b', 'á']) {
      assert.throws(() => serializeCookie(name, 'v'), TypeError, name)
    }
  })

  it('refuses a value with octets a header cannot carry', () => {
    for (const value of ['a;b', 'a,b', 'a"b', 'a\\b', 'a\nb']) {
      assert.throws(
        () => serializeCookie('n', value),
        TypeError,
        JSON.stringify(value),
      )
    }
  })

  it('allows an empty value: that is how a cookie is cleared', () => {
    assert.equal(serializeCookie('n', ''), 'n=')
  })

  it('refuses a maxAge that is not a non-negative integer of seconds', () => {
    for (const maxAge of [-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      assert.throws(
        () => serializeCookie('n', 'v', { maxAge }),
        TypeError,
        String(maxAge),
      )
    }
  })
})

describe('clearedCookie()', () => {
  it('empties the value and sets Max-Age=0, keeping the other attributes', () => {
    assert.equal(
      clearedCookie('__Host-rm5k_session', {
        path: '/',
        httpOnly: true,
        secure: true,
        sameSite: 'Lax',
      }),
      '__Host-rm5k_session=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax',
    )
  })
})
