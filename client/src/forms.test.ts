import { parseTagsInput, trimmedOrNull } from './forms.ts'
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

// The shared client form helpers (controller-carried item: client forms
// trim before sending — the server's trim policy rejects required strings
// that are empty after trimming but stores untrimmed non-empty values, so
// the invariant rests on clients).

describe('trimmedOrNull()', () => {
  it('trims surrounding whitespace', () => {
    assert.equal(trimmedOrNull('  hello  '), 'hello')
    assert.equal(trimmedOrNull('\thi\n'), 'hi')
  })

  it('maps an empty-after-trim optional value to null', () => {
    assert.equal(trimmedOrNull(''), null)
    assert.equal(trimmedOrNull('   '), null)
    assert.equal(trimmedOrNull(' \t\n '), null)
  })

  it('keeps inner whitespace intact', () => {
    assert.equal(trimmedOrNull('a b  c'), 'a b  c')
  })
})

describe('parseTagsInput()', () => {
  it('splits the space-separated input into tags', () => {
    assert.deepEqual(parseTagsInput('vegan quick easy'), [
      'vegan',
      'quick',
      'easy',
    ])
  })

  it('collapses runs of spaces and trims each tag', () => {
    assert.deepEqual(parseTagsInput('  vegan   quick '), ['vegan', 'quick'])
  })

  it('dedupes, first occurrence wins', () => {
    assert.deepEqual(parseTagsInput('a b a c b'), ['a', 'b', 'c'])
  })

  it('drops empty input to an empty list', () => {
    assert.deepEqual(parseTagsInput(''), [])
    assert.deepEqual(parseTagsInput('   '), [])
  })
})
