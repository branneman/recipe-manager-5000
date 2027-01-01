import {
  ApiError,
  errorReply,
  methodNotAllowedReply,
  notFoundReply,
} from './errors.ts'
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

describe('ApiError', () => {
  it('is an Error carrying an HTTP status and a stable code', () => {
    const error = new ApiError(
      412,
      'stale_rev',
      'the recipe changed since you read it',
    )
    assert.ok(error instanceof Error)
    assert.ok(error instanceof ApiError)
    assert.equal(error.status, 412)
    assert.equal(error.code, 'stale_rev')
    assert.equal(error.message, 'the recipe changed since you read it')
  })
})

describe('errorReply()', () => {
  it('answers the spec shape: { error: { code, message } } with the error status', () => {
    const reply = errorReply(
      new ApiError(400, 'invalid_name', 'name is required'),
    )
    assert.equal(reply.status, 400)
    assert.equal(
      reply.headers['Content-Type'],
      'application/json; charset=utf-8',
    )
    assert.deepEqual(JSON.parse(String(reply.body)), {
      error: { code: 'invalid_name', message: 'name is required' },
    })
  })
})

describe('notFoundReply()', () => {
  it('is a 404 in the error shape', () => {
    const reply = notFoundReply()
    assert.equal(reply.status, 404)
    assert.deepEqual(JSON.parse(String(reply.body)), {
      error: { code: 'not_found', message: 'Not found' },
    })
  })
})

describe('methodNotAllowedReply()', () => {
  it('is a 405 naming the allowed methods in the Allow header', () => {
    const reply = methodNotAllowedReply(['GET', 'PUT'])
    assert.equal(reply.status, 405)
    assert.equal(reply.headers['Allow'], 'GET, PUT')
    assert.deepEqual(JSON.parse(String(reply.body)), {
      error: { code: 'method_not_allowed', message: 'Method not allowed' },
    })
  })
})
