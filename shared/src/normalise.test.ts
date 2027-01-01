import { normaliseTags, rtdbArrayToArray } from './normalise.ts'
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

// Spec §12 normalisation rules and §5.2 RTDB quirks: tags trimmed, deduped,
// empties removed; RTDB arrays-as-objects (numeric keys, holes) become real
// arrays.

describe('normaliseTags()', () => {
  it('trims tags', () => {
    assert.deepStrictEqual(normaliseTags([' aa ', 'bb']), ['aa', 'bb'])
  })

  it('removes empty and whitespace-only tags', () => {
    assert.deepStrictEqual(normaliseTags(['', '  ', 'aa']), ['aa'])
  })

  it('deduplicates after trimming', () => {
    assert.deepStrictEqual(normaliseTags(['aa', ' aa ', 'aa']), ['aa'])
  })

  it('drops undefined entries (RTDB quirk)', () => {
    assert.deepStrictEqual(normaliseTags(['aa', undefined, 'bb']), ['aa', 'bb'])
  })

  it('handles undefined input', () => {
    assert.deepStrictEqual(normaliseTags(undefined), [])
  })

  it('keeps first-occurrence order and does not sort', () => {
    assert.deepStrictEqual(normaliseTags(['b', 'a', 'b']), ['b', 'a'])
  })
})

describe('rtdbArrayToArray()', () => {
  it('passes real arrays through', () => {
    assert.deepStrictEqual(rtdbArrayToArray(['a', 'b']), ['a', 'b'])
  })

  it('converts numeric-keyed objects into arrays', () => {
    assert.deepStrictEqual(rtdbArrayToArray({ 0: 'a', 1: 'b' }), ['a', 'b'])
  })

  it('drops holes', () => {
    assert.deepStrictEqual(rtdbArrayToArray({ 0: 'a', 2: 'c' }), ['a', 'c'])
  })

  it('orders by numeric key, not by string order or insertion order', () => {
    assert.deepStrictEqual(rtdbArrayToArray({ 2: 'c', 10: 'k', 0: 'a' }), [
      'a',
      'c',
      'k',
    ])
  })

  it('returns an empty array for an empty object', () => {
    assert.deepStrictEqual(rtdbArrayToArray({}), [])
  })

  it('returns an empty array for undefined and null', () => {
    assert.deepStrictEqual(rtdbArrayToArray(undefined), [])
    assert.deepStrictEqual(rtdbArrayToArray(null), [])
  })

  it('fails loudly on non-numeric keys (not an RTDB array-as-object)', () => {
    assert.throws(
      () => rtdbArrayToArray({ 0: 'a', uuid: 'x' }),
      /non-numeric key/,
    )
  })
})
