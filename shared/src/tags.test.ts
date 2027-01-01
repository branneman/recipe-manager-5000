import { allTags } from './tags.ts'
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

// Behaviour spec of record: the allTags() cases of src/pages/recipes/index.test.js
// (vitest) — same cases, same expected values, ported to node:test.

describe('allTags()', () => {
  it('filters undefined tags', () => {
    const recipes = [
      { tags: ['aa bb'] },
      { tags: undefined },
      { tags: ['bb'] },
      { tags: ['aa'] },
      { tags: [undefined] },
    ]
    const ys = allTags(recipes)
    assert.deepStrictEqual(ys, ['aa', 'aa bb', 'bb'])
  })

  it('filters empty string tags', () => {
    const recipes = [
      { tags: ['aa bb'] },
      { tags: ['bb', ''] },
      { tags: ['aa'] },
    ]
    const ys = allTags(recipes)
    assert.deepStrictEqual(ys, ['aa', 'aa bb', 'bb'])
  })

  it('trims tags', () => {
    const recipes = [{ tags: ['aa bb'] }, { tags: [' bb', 'aa '] }]
    const ys = allTags(recipes)
    assert.deepStrictEqual(ys, ['aa', 'aa bb', 'bb'])
  })

  it('deletes duplicate tags', () => {
    const recipes = [{ tags: ['a', 'b', 'c'] }, { tags: ['b', 'c', 'd'] }]
    const ys = allTags(recipes)
    assert.deepStrictEqual(ys, ['a', 'b', 'c', 'd'])
  })

  it('sorts tags', () => {
    const recipes = [{ tags: ['d', 'b', 'c'] }, { tags: ['b', 'c', 'a'] }]
    const ys = allTags(recipes)
    assert.deepStrictEqual(ys, ['a', 'b', 'c', 'd'])
  })
})
