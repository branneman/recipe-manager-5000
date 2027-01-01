import { activeSortedShoppingList, search, sortRecipes } from './sorting.ts'
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

// Behaviour spec of record: src/util/sorting.test.js (vitest) — same cases,
// same expected values, ported to node:test. The isCurrentMealPlan cases of
// that file live in dates.test.ts as isCurrentPlan (spec §8.3 calendar dates).

describe('activeSortedShoppingList()', () => {
  it('returns a list of unique items, by id', () => {
    const xs = [
      { id: 'x', order: 1 },
      { id: 'y', order: 2 },
      { id: 'z', order: 3 },
      { id: 'z', order: 3 },
      { id: 'a', order: 4 },
    ]

    const ys = activeSortedShoppingList(xs)

    assert.deepStrictEqual(ys, [
      { id: 'x', order: 1 },
      { id: 'y', order: 2 },
      { id: 'z', order: 3 },
      { id: 'a', order: 4 },
    ])
  })

  it('orders by order', () => {
    const xs = [
      { id: 'y', order: 2 },
      { id: 'x', order: 1 },
      { id: 'a', order: 4 },
      { id: 'z', order: 3 },
    ]

    const ys = activeSortedShoppingList(xs)

    assert.deepStrictEqual(ys, [
      { id: 'x', order: 1 },
      { id: 'y', order: 2 },
      { id: 'z', order: 3 },
      { id: 'a', order: 4 },
    ])
  })

  it('adds an order if it doesnt exist yet', () => {
    const xs = [
      { id: 'x', order: 1, created: 0 },
      { id: 'y', created: 4 },
      { id: 'z', order: 3, created: 0 },
      { id: 'a', order: 4, created: 0 },
    ]

    const ys = activeSortedShoppingList(xs)

    assert.deepStrictEqual(ys, [
      { id: 'x', order: 1, created: 0 },
      { id: 'z', order: 2, created: 0 },
      { id: 'a', order: 3, created: 0 },
      { id: 'y', order: 4, created: 4 },
    ])
  })

  it('first sorts by created date, then adds missing order', () => {
    const xs = [
      { id: 'x', created: 4 },
      { id: 'y', order: 1, created: 2 },
      { id: 'z', order: 2, created: 3 },
      { id: 'a', created: 1 },
    ]

    const ys = activeSortedShoppingList(xs)

    assert.deepStrictEqual(ys, [
      { id: 'y', order: 1, created: 2 },
      { id: 'z', order: 2, created: 3 },
      { id: 'a', order: 3, created: 1 },
      { id: 'x', order: 4, created: 4 },
    ])
  })

  it('first sorts by created date, then adds orders', () => {
    const xs = [
      { id: 'x', created: 4 },
      { id: 'y', created: 2 },
      { id: 'z', created: 3 },
      { id: 'a', created: 1 },
    ]

    const ys = activeSortedShoppingList(xs)

    assert.deepStrictEqual(ys, [
      { id: 'a', order: 1, created: 1 },
      { id: 'y', order: 2, created: 2 },
      { id: 'z', order: 3, created: 3 },
      { id: 'x', order: 4, created: 4 },
    ])
  })

  it('ignores undefined identifiers', () => {
    const xs = [
      { id: undefined, order: 1 },
      { id: 'y', order: 2 },
      { id: 'z', order: 3 },
      { id: 'a', order: 4 },
    ]

    const ys = activeSortedShoppingList(xs)

    assert.deepStrictEqual(ys, [
      { id: 'y', order: 1 },
      { id: 'z', order: 2 },
      { id: 'a', order: 3 },
    ])
  })
})

describe('search', () => {
  it('filters a list on name', () => {
    const xs = [{ name: 'foo' }, { name: 'bar' }, { name: 'baz' }]
    const ys = search(xs, 'bar')
    assert.deepStrictEqual(ys, [{ name: 'bar' }])
  })

  it('does partial matching on `name`', () => {
    const xs = [
      { name: 'foo zab' },
      { name: 'foo bar baz' },
      { name: ' foo baz' },
    ]
    const ys = search(xs, 'bar')
    assert.deepStrictEqual(ys, [{ name: 'foo bar baz' }])
  })

  it('does partial matching on `tags`', () => {
    const xs = [
      { name: 'foo zab', tags: 'food' },
      { name: 'foo bar baz', tags: 'nice-food' },
      { name: ' foo baz', tags: 'dinner pasta' },
    ]
    const ys = search(xs, 'dinner')
    assert.deepStrictEqual(ys, [{ name: ' foo baz', tags: 'dinner pasta' }])
  })

  it('does case-insensitive matching on `name`', () => {
    const xs = [{ name: 'Foo' }, { name: 'bAR baz' }, { name: 'foo baz' }]
    const ys = search(xs, 'bar')
    assert.deepStrictEqual(ys, [{ name: 'bAR baz' }])
  })

  it('does diacritics-insensitive matching on `name`', () => {
    const xs = [{ name: 'Bánh mì' }, { name: 'Phở bò' }, { name: 'Bún chả' }]
    const ys = search(xs, 'pho')
    assert.deepStrictEqual(ys, [{ name: 'Phở bò' }])
  })

  it('returns no results when the query is two characters or shorter', () => {
    const xs = [{ name: 'foo' }, { name: 'bar' }]
    assert.deepStrictEqual(search(xs, 'ba'), [])
    assert.deepStrictEqual(search(xs, ''), [])
  })
})

describe('sortRecipes()', () => {
  // No legacy cases exist for activeSortedRecipes; these pin the ported
  // behaviour (ramda pipe(uniqBy(prop('id')), sortBy(prop('name')))).

  it('sorts recipes by name', () => {
    const xs = [
      { id: 'b', name: 'zucchini' },
      { id: 'a', name: 'apple' },
    ]

    const ys = sortRecipes(xs)

    assert.deepStrictEqual(ys, [
      { id: 'a', name: 'apple' },
      { id: 'b', name: 'zucchini' },
    ])
  })

  it('keeps the first recipe when ids are duplicated, then sorts by name', () => {
    const xs = [
      { id: 'a', name: 'zeta' },
      { id: 'a', name: 'alpha' },
      { id: 'b', name: 'beta' },
    ]

    const ys = sortRecipes(xs)

    assert.deepStrictEqual(ys, [
      { id: 'b', name: 'beta' },
      { id: 'a', name: 'zeta' },
    ])
  })
})
