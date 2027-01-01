import { linkifySplit } from './linkify.ts'
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

// Domain-facing URL splitting (spec §8.3 "linkify splitting"; spec §5.3
// "notes and source with URLs linkified", "free text linkified"). The
// behaviour is ported from legacy splitUrls (src/util/string.jsx) — see
// string.test.ts for the ported legacy cases; these cases pin the domain
// contract, including the legacy quirks.

describe('linkifySplit()', () => {
  it('splits a URL out of surrounding text, preserving the text', () => {
    assert.deepStrictEqual(
      linkifySplit('See https://example.com for details'),
      [
        { text: 'See ', isUrl: false },
        { text: 'https://example.com', isUrl: true },
        { text: ' for details', isUrl: false },
      ],
    )
  })

  it('splits multiple URLs out of free text', () => {
    assert.deepStrictEqual(
      linkifySplit('Visit https://a.example and http://b.example now'),
      [
        { text: 'Visit ', isUrl: false },
        { text: 'https://a.example', isUrl: true },
        { text: ' and ', isUrl: false },
        { text: 'http://b.example', isUrl: true },
        { text: ' now', isUrl: false },
      ],
    )
  })

  it('handles text that is only a URL', () => {
    assert.deepStrictEqual(linkifySplit('https://example.com'), [
      { text: 'https://example.com', isUrl: true },
    ])
  })

  it('handles empty text', () => {
    assert.deepStrictEqual(linkifySplit(''), [{ text: '', isUrl: false }])
  })

  it('leaves non-http(s) schemes as plain text (legacy regex matches http/https only)', () => {
    assert.deepStrictEqual(linkifySplit('Mirror at ftp://example.com'), [
      { text: 'Mirror at ftp://example.com', isUrl: false },
    ])
  })

  it('keeps trailing punctuation inside the URL (legacy [^\\s]+ quirk, preserved)', () => {
    assert.deepStrictEqual(linkifySplit('Go to https://example.com.'), [
      { text: 'Go to ', isUrl: false },
      { text: 'https://example.com.', isUrl: true },
    ])
  })
})
