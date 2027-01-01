import { VARY, acceptsGzip, gzipReply } from './compress.ts'
import { jsonReply } from './reply.ts'
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { gunzipSync } from 'node:zlib'

describe('acceptsGzip()', () => {
  it('reads the header’s q-values, case and lists', () => {
    assert.equal(acceptsGzip(undefined), false)
    assert.equal(acceptsGzip('gzip'), true)
    assert.equal(acceptsGzip('deflate, GZip ; q=0.5'), true)
    assert.equal(acceptsGzip('gzip;q=0'), false)
    assert.equal(acceptsGzip('gzip;q=0.0, *'), false)
    assert.equal(acceptsGzip('*'), true)
    // An explicit gzip;q=0 refuses gzip even when * allows it: the most
    // specific coding wins (RFC 7231 §5.3.1).
    assert.equal(acceptsGzip('gzip;q=0, *;q=1'), false)
    assert.equal(acceptsGzip('identity'), false)
    assert.equal(acceptsGzip('gzip;q=abc'), false)
  })

  it('reads a header that arrived twice as a list', () => {
    assert.equal(acceptsGzip(['deflate', 'gzip']), true)
    assert.equal(acceptsGzip(['gzip;q=0', 'identity']), false)
  })
})

describe('VARY', () => {
  it('is the Vary header spec §7.5 requires with gzipped responses', () => {
    assert.deepEqual(VARY, { Vary: 'Accept-Encoding' })
  })
})

describe('gzipReply()', () => {
  it('gzips the body and marks it, keeping the status and other headers', async () => {
    const reply = jsonReply(200, { hello: 'world' }, { 'X-RM5K-API': '1' })
    const gzipped = await gzipReply(reply)
    assert.equal(gzipped.status, 200)
    assert.equal(gzipped.headers['Content-Encoding'], 'gzip')
    assert.equal(gzipped.headers['Vary'], 'Accept-Encoding')
    assert.equal(gzipped.headers['X-RM5K-API'], '1')
    assert.equal(
      gzipped.headers['Content-Type'],
      'application/json; charset=utf-8',
    )
    assert.ok(Buffer.isBuffer(gzipped.body))
    assert.equal(
      gunzipSync(gzipped.body).toString('utf-8'),
      '{"hello":"world"}',
    )
  })

  it('does not mutate the reply it was given', async () => {
    const reply = jsonReply(200, { a: 1 })
    await gzipReply(reply)
    assert.equal(reply.headers['Content-Encoding'], undefined)
    assert.equal(typeof reply.body, 'string')
  })
})
