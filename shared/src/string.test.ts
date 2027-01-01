import { capitalise, splitUrls } from './string.ts'
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

// Behaviour spec of record: src/util/string.test.js (vitest) — same cases,
// same expected values, ported to node:test.

describe('splitUrls', () => {
  it('should handle text with no URLs', () => {
    const text = 'This is a plain text without any URLs'
    const result = splitUrls(text)
    assert.deepStrictEqual(result, [{ text, isUrl: false }])
  })

  it('should handle text with a single URL at the end', () => {
    const text = 'Check out this link: https://example.com'
    const result = splitUrls(text)
    assert.deepStrictEqual(result, [
      { text: 'Check out this link: ', isUrl: false },
      { text: 'https://example.com', isUrl: true },
    ])
  })

  it('should handle text with a single URL at the start', () => {
    const text = 'https://example.com is a great website'
    const result = splitUrls(text)
    assert.deepStrictEqual(result, [
      { text: 'https://example.com', isUrl: true },
      { text: ' is a great website', isUrl: false },
    ])
  })

  it('should handle text with multiple URLs', () => {
    const text = 'Visit https://example.com and https://test.com for more info'
    const result = splitUrls(text)
    assert.deepStrictEqual(result, [
      { text: 'Visit ', isUrl: false },
      { text: 'https://example.com', isUrl: true },
      { text: ' and ', isUrl: false },
      { text: 'https://test.com', isUrl: true },
      { text: ' for more info', isUrl: false },
    ])
  })

  it('should handle URLs with query parameters', () => {
    const text = 'Check https://example.com?param=value&other=123'
    const result = splitUrls(text)
    assert.deepStrictEqual(result, [
      { text: 'Check ', isUrl: false },
      { text: 'https://example.com?param=value&other=123', isUrl: true },
    ])
  })

  it('should handle URLs with different protocols', () => {
    const text = 'Both http://example.com and https://secure.com work'
    const result = splitUrls(text)
    assert.deepStrictEqual(result, [
      { text: 'Both ', isUrl: false },
      { text: 'http://example.com', isUrl: true },
      { text: ' and ', isUrl: false },
      { text: 'https://secure.com', isUrl: true },
      { text: ' work', isUrl: false },
    ])
  })

  it('should handle empty text', () => {
    const text = ''
    const result = splitUrls(text)
    assert.deepStrictEqual(result, [{ text: '', isUrl: false }])
  })
})

describe('capitalise', () => {
  // No legacy cases exist for capitalise; these pin the ported behaviour
  // (src/util/string.jsx: first character uppercased, rest untouched).

  it('uppercases the first character', () => {
    assert.strictEqual(capitalise('foo'), 'Foo')
    assert.strictEqual(capitalise('foo bar'), 'Foo bar')
  })

  it('leaves an already-capitalised string unchanged', () => {
    assert.strictEqual(capitalise('Foo'), 'Foo')
  })

  it('handles empty and single-character strings', () => {
    assert.strictEqual(capitalise(''), '')
    assert.strictEqual(capitalise('f'), 'F')
  })
})
