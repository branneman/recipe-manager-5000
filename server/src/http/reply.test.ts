import { emptyReply, jsonReply } from './reply.ts'
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

describe('jsonReply()', () => {
  it('carries the status, a JSON content type and the stringified body', () => {
    const reply = jsonReply(201, { recipe: { id: 'r1' } })
    assert.equal(reply.status, 201)
    assert.equal(
      reply.headers['Content-Type'],
      'application/json; charset=utf-8',
    )
    assert.equal(reply.body, '{"recipe":{"id":"r1"}}')
  })

  it('merges extra headers over the content type', () => {
    const reply = jsonReply(200, { ok: true }, { 'X-RM5K-API': '1' })
    assert.equal(reply.headers['X-RM5K-API'], '1')
    assert.equal(
      reply.headers['Content-Type'],
      'application/json; charset=utf-8',
    )
  })

  it('lets an extra header replace the content type', () => {
    const reply = jsonReply(200, 'text', {
      'Content-Type': 'text/plain; charset=utf-8',
    })
    assert.equal(reply.headers['Content-Type'], 'text/plain; charset=utf-8')
  })
})

describe('emptyReply()', () => {
  it('is a 204 with an empty body by default', () => {
    const reply = emptyReply()
    assert.equal(reply.status, 204)
    assert.equal(reply.body, '')
    assert.deepEqual(reply.headers, {})
  })

  it('takes a status and headers, for example a cleared cookie', () => {
    const reply = emptyReply(200, { 'Set-Cookie': 'a=b; Max-Age=0' })
    assert.equal(reply.status, 200)
    assert.equal(reply.headers['Set-Cookie'], 'a=b; Max-Age=0')
    assert.equal(reply.body, '')
  })
})
