import { crossSiteProblem } from './origin.ts'
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

const host = 'app.example.test'

describe('crossSiteProblem()', () => {
  it('passes an Origin naming the Host', () => {
    assert.equal(crossSiteProblem({ host, origin: `https://${host}` }), null)
  })

  it('requires the port to match when the Host has one', () => {
    assert.equal(
      crossSiteProblem({
        host: '127.0.0.1:8080',
        origin: 'http://127.0.0.1:8080',
      }),
      null,
    )
    assert.notEqual(
      crossSiteProblem({
        host: '127.0.0.1:8080',
        origin: 'http://127.0.0.1:9090',
      }),
      null,
    )
  })

  it('refuses another host, including one that merely contains ours', () => {
    assert.notEqual(
      crossSiteProblem({ host, origin: 'https://other.example.test' }),
      null,
    )
    assert.notEqual(
      crossSiteProblem({ host, origin: `https://${host}.evil.test` }),
      null,
    )
    assert.notEqual(
      crossSiteProblem({ host, origin: `https://evil.test/${host}` }),
      null,
    )
  })

  it('refuses a missing Origin', () => {
    assert.notEqual(crossSiteProblem({ host }), null)
  })

  it('refuses a missing Host', () => {
    assert.notEqual(crossSiteProblem({ origin: `https://${host}` }), null)
  })

  it('refuses Origin: null and an unparseable Origin', () => {
    assert.notEqual(crossSiteProblem({ host, origin: 'null' }), null)
    assert.notEqual(crossSiteProblem({ host, origin: 'not a url' }), null)
  })

  it('refuses an Origin not in canonical form, even when its host matches', () => {
    const refused: Record<string, string> = {
      userinfo: `https://evil@${host}`,
      path: `https://${host}/path`,
      'scheme other than http and https': `ftp://${host}`,
      'uppercase scheme and host': `HTTPS://${host.toUpperCase()}`,
    }
    for (const [name, origin] of Object.entries(refused)) {
      assert.notEqual(crossSiteProblem({ host, origin }), null, name)
    }
    // file: URLs have an empty host, which an empty Host header would otherwise equal.
    assert.notEqual(
      crossSiteProblem({ host: '', origin: 'file:///x' }),
      null,
      'empty host',
    )
  })

  it('refuses a Sec-Fetch-Site other than same-origin', () => {
    for (const site of ['cross-site', 'same-site', 'none']) {
      assert.notEqual(
        crossSiteProblem({
          host,
          origin: `https://${host}`,
          'sec-fetch-site': site,
        }),
        null,
        site,
      )
    }
  })

  it('passes Sec-Fetch-Site same-origin, and an absent one with a good Origin', () => {
    assert.equal(
      crossSiteProblem({
        host,
        origin: `https://${host}`,
        'sec-fetch-site': 'same-origin',
      }),
      null,
    )
    assert.equal(crossSiteProblem({ host, origin: `https://${host}` }), null)
  })
})
