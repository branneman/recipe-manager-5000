import { updateOrder } from './shopping-order.ts'
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

// Behaviour spec of record: the updateOrder() cases of
// src/pages/shopping-list/index.test.js (vitest) — same cases, same expected
// values, ported to node:test.

describe('updateOrder()', () => {
  it('handles lists with a length of 2', () => {
    const xs = [
      { id: 'x', order: 1 },
      { id: 'y', order: 2 },
    ]

    const ys = updateOrder(1, 2, xs)

    assert.deepStrictEqual(ys, [
      { id: 'y', order: 1 },
      { id: 'x', order: 2 },
    ])
  })

  it('handles move-to-first', () => {
    const xs = [
      { id: 'x', order: 1 },
      { id: 'y', order: 2 },
      { id: 'z', order: 3 },
      { id: 'a', order: 4 },
    ]

    const ys = updateOrder(2, 1, xs)

    assert.deepStrictEqual(ys, [
      { id: 'y', order: 1 },
      { id: 'x', order: 2 },
      { id: 'z', order: 3 },
      { id: 'a', order: 4 },
    ])
  })

  it('handles move-to-last', () => {
    const xs = [
      { id: 'x', order: 1 },
      { id: 'y', order: 2 },
      { id: 'z', order: 3 },
      { id: 'a', order: 4 },
    ]

    const ys = updateOrder(3, 4, xs)

    assert.deepStrictEqual(ys, [
      { id: 'x', order: 1 },
      { id: 'y', order: 2 },
      { id: 'a', order: 3 },
      { id: 'z', order: 4 },
    ])
  })

  it('fails loudly when no item has the from order', () => {
    const xs = [
      { id: 'x', order: 1 },
      { id: 'y', order: 2 },
    ]

    assert.throws(() => updateOrder(3, 1, xs), /no item with order 3/)
  })
})
