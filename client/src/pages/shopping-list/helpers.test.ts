import {
  autoScrollStep,
  decideSave,
  dragTargetPosition,
  idsInOrder,
  movePreview,
  reorderPreview,
  reorderToMatch,
  sortByPosition,
  withText,
} from './helpers.ts'
import type { ShoppingItem } from '@rm5k/shared/types'
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

// The shopping-list screen's pure helpers (brief steps 1-2: order computation
// and the optimistic reorder preview) — tested directly in Node, no DOM.
// updateOrder in @rm5k/shared/shopping-order is the legacy port the preview
// is built on; these tests pin the screen-level behaviour around it.

const item = (id: string, position: number, text = id): ShoppingItem => ({
  id,
  text,
  position,
  createdAt: '2027-01-01T00:00:00.000Z',
  updatedAt: '2027-01-01T00:00:00.000Z',
})

const ids = (items: readonly ShoppingItem[]): string[] =>
  items.map((each) => each.id)

const positions = (items: readonly ShoppingItem[]): number[] =>
  items.map((each) => each.position)

describe('sortByPosition()', () => {
  it('orders by position ascending without mutating the input', () => {
    const items = [item('c', 3), item('a', 1), item('b', 2)]
    assert.deepEqual(ids(sortByPosition(items)), ['a', 'b', 'c'])
    assert.deepEqual(ids(items), ['c', 'a', 'b'])
  })
})

describe('reorderPreview()', () => {
  it('moves an item down and renumbers positions 1..n', () => {
    const preview = reorderPreview(
      [item('a', 1), item('b', 2), item('c', 3)],
      1,
      3,
    )
    assert.deepEqual(ids(preview), ['b', 'c', 'a'])
    assert.deepEqual(positions(preview), [1, 2, 3])
  })

  it('moves an item up', () => {
    const preview = reorderPreview(
      [item('a', 1), item('b', 2), item('c', 3)],
      3,
      1,
    )
    assert.deepEqual(ids(preview), ['c', 'a', 'b'])
    assert.deepEqual(positions(preview), [1, 2, 3])
  })

  it('no-ops when from and to are the same position', () => {
    const preview = reorderPreview([item('a', 1), item('b', 2)], 1, 1)
    assert.deepEqual(ids(preview), ['a', 'b'])
    assert.deepEqual(positions(preview), [1, 2])
  })

  it('sorts the input by position first — the store array order is not trusted', () => {
    const preview = reorderPreview(
      [item('b', 2), item('a', 1), item('c', 3)],
      1,
      2,
    )
    assert.deepEqual(ids(preview), ['b', 'a', 'c'])
  })

  it('preserves every field but position on the moved item', () => {
    const preview = reorderPreview(
      [item('a', 1, 'milk'), item('b', 2, 'eggs')],
      1,
      2,
    )
    const moved = preview.find((each) => each.id === 'a')
    assert.equal(moved?.text, 'milk')
    assert.equal(moved?.createdAt, '2027-01-01T00:00:00.000Z')
    assert.equal(moved?.position, 2)
  })

  it('throws when no item has the from position (fail loudly, like the shared port)', () => {
    assert.throws(
      () => reorderPreview([item('a', 1)], 5, 1),
      /no item with order 5/,
    )
  })
})

describe('movePreview()', () => {
  const items = [item('a', 1), item('b', 2), item('c', 3)]

  it('moves an item one position up', () => {
    const preview = movePreview(items, 'c', 'up')
    assert.deepEqual(ids(preview ?? []), ['a', 'c', 'b'])
    assert.deepEqual(positions(preview ?? []), [1, 2, 3])
  })

  it('moves an item one position down', () => {
    const preview = movePreview(items, 'a', 'down')
    assert.deepEqual(ids(preview ?? []), ['b', 'a', 'c'])
  })

  it('returns null at the top boundary', () => {
    assert.equal(movePreview(items, 'a', 'up'), null)
  })

  it('returns null at the bottom boundary', () => {
    assert.equal(movePreview(items, 'c', 'down'), null)
  })

  it('returns null for an unknown id', () => {
    assert.equal(movePreview(items, 'nope', 'up'), null)
  })
})

describe('reorderToMatch()', () => {
  it('orders the store data like the reference and renumbers 1..n', () => {
    const data = [item('a', 1), item('b', 2), item('c', 3)]
    const reference = [item('c', 1), item('a', 2), item('b', 3)]
    const matched = reorderToMatch(data, reference)
    assert.deepEqual(ids(matched), ['c', 'a', 'b'])
    assert.deepEqual(positions(matched), [1, 2, 3])
  })

  it('keeps docs the reference omits, appended in their relative order (the server merge semantics)', () => {
    const data = [item('a', 1), item('b', 2), item('c', 3)]
    const reference = [item('c', 1), item('a', 2)]
    const matched = reorderToMatch(data, reference)
    assert.deepEqual(ids(matched), ['c', 'a', 'b'])
    assert.deepEqual(positions(matched), [1, 2, 3])
  })

  it('skips reference ids the store no longer holds (deleted meanwhile)', () => {
    const data = [item('a', 1), item('b', 2)]
    const reference = [item('b', 1), item('gone', 2), item('a', 3)]
    const matched = reorderToMatch(data, reference)
    assert.deepEqual(ids(matched), ['b', 'a'])
    assert.deepEqual(positions(matched), [1, 2])
  })

  it('takes the doc fields from the store data, not the reference', () => {
    const data = [item('a', 1, 'fresh text')]
    const reference = [item('a', 1, 'stale text')]
    assert.equal(reorderToMatch(data, reference)[0]?.text, 'fresh text')
  })
})

describe('idsInOrder()', () => {
  it('lists every id in position order — the full-list PUT payload', () => {
    assert.deepEqual(idsInOrder([item('b', 2), item('a', 1), item('c', 3)]), [
      'a',
      'b',
      'c',
    ])
  })
})

describe('withText()', () => {
  it('replaces the text of the matching item, preserving its other fields', () => {
    const items = [item('a', 1, 'milk'), item('b', 2, 'eggs')]
    const next = withText(items, 'a', 'oat milk')
    assert.equal(next[0]?.text, 'oat milk')
    assert.equal(next[0]?.position, 1)
    assert.equal(next[1], items[1])
  })

  it('returns a copy of the data when the id is absent', () => {
    const items = [item('a', 1)]
    const next = withText(items, 'nope', 'x')
    assert.notEqual(next, items)
    assert.deepEqual(next, items)
  })
})

describe('decideSave()', () => {
  it('sends the trimmed text when it differs from the original', () => {
    assert.deepEqual(decideSave('  oat milk  ', 'milk'), {
      kind: 'send',
      text: 'oat milk',
    })
  })

  it('is unchanged when the trimmed text equals the original (no request)', () => {
    assert.deepEqual(decideSave('milk', 'milk'), { kind: 'unchanged' })
    assert.deepEqual(decideSave('  milk  ', 'milk'), { kind: 'unchanged' })
  })

  it('is empty when the text is empty or whitespace after trimming (keep the editor open, show the hint)', () => {
    assert.deepEqual(decideSave('', 'milk'), { kind: 'empty' })
    assert.deepEqual(decideSave('   ', 'milk'), { kind: 'empty' })
    assert.deepEqual(decideSave('\t\n ', 'milk'), { kind: 'empty' })
  })
})

describe('dragTargetPosition()', () => {
  const rows = [
    { position: 1, top: 0, bottom: 50 },
    { position: 2, top: 50, bottom: 100 },
    { position: 3, top: 100, bottom: 150 },
  ]

  it('returns the position of the row whose span contains y', () => {
    assert.equal(dragTargetPosition(rows, 25), 1)
    assert.equal(dragTargetPosition(rows, 75), 2)
    assert.equal(dragTargetPosition(rows, 125), 3)
  })

  it('treats a shared edge as the lower row (top inclusive, bottom exclusive)', () => {
    assert.equal(dragTargetPosition(rows, 50), 2)
  })

  it('returns null outside every row', () => {
    assert.equal(dragTargetPosition(rows, -5), null)
    assert.equal(dragTargetPosition(rows, 150), null)
    assert.equal(dragTargetPosition(rows, 500), null)
  })
})

describe('autoScrollStep()', () => {
  it('returns 0 in the middle of the viewport', () => {
    assert.equal(autoScrollStep(400, 800), 0)
  })

  it('returns 0 exactly at the edge-zone boundary', () => {
    assert.equal(autoScrollStep(64, 800), 0)
    assert.equal(autoScrollStep(736, 800), 0)
  })

  it('scrolls up near the top edge, stronger the closer to the edge', () => {
    const atEdge = autoScrollStep(4, 800)
    const further = autoScrollStep(60, 800)
    assert.ok(atEdge < 0, `expected a negative step, got ${atEdge}`)
    assert.ok(further < 0, `expected a negative step, got ${further}`)
    assert.ok(atEdge < further, 'closer to the edge scrolls faster')
  })

  it('scrolls down near the bottom edge', () => {
    assert.ok(autoScrollStep(796, 800) > 0)
    assert.ok(autoScrollStep(740, 800) > 0)
  })
})
