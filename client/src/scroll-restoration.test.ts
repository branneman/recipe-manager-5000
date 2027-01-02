import {
  USER_INPUT_EVENTS,
  createScrollPositions,
  decideArrival,
  isScrollRestored,
  rememberScrollPosition,
  savedScrollPosition,
} from './scroll-restoration.ts'
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

// The scroll-restoration port (Task 2.8 step 1; the legacy
// src/components/scroll-restoration/index.jsx is the spec of record).
// These are the pure parts — the position memory keyed by pathname, the
// restored-within-1px check and the arrival decision. The browser edges
// (the ResizeObserver retry loop, the user-takeover listeners, the
// popstate save-on-away) are verified end to end in tmp/verify-task-2.8.mjs,
// not in a DOM framework.

describe('scroll positions (per-pathname memory — legacy getKey = pathname)', () => {
  it('remembers a position under a pathname and reads it back', () => {
    const positions = createScrollPositions()
    rememberScrollPosition(positions, '/recipes', 500)
    assert.equal(savedScrollPosition(positions, '/recipes'), 500)
  })

  it('returns null for a pathname with no saved position', () => {
    const positions = createScrollPositions()
    assert.equal(savedScrollPosition(positions, '/recipes'), null)
  })

  it('keeps positions per pathname independent', () => {
    const positions = createScrollPositions()
    rememberScrollPosition(positions, '/recipes', 500)
    rememberScrollPosition(positions, '/meal-plans', 120)
    assert.equal(savedScrollPosition(positions, '/recipes'), 500)
    assert.equal(savedScrollPosition(positions, '/meal-plans'), 120)
  })

  it('a later visit to the same pathname overwrites the earlier position', () => {
    const positions = createScrollPositions()
    rememberScrollPosition(positions, '/recipes', 500)
    rememberScrollPosition(positions, '/recipes', 80)
    assert.equal(savedScrollPosition(positions, '/recipes'), 80)
  })

  it('remembers a position of 0 (top) as a real position, not as absent', () => {
    const positions = createScrollPositions()
    rememberScrollPosition(positions, '/recipes', 0)
    assert.equal(savedScrollPosition(positions, '/recipes'), 0)
  })
})

describe('isScrollRestored()', () => {
  it('is restored at the exact position', () => {
    assert.equal(isScrollRestored(500, 500), true)
  })

  it('is restored within 1 px (sub-pixel scrolling)', () => {
    assert.equal(isScrollRestored(499, 500), true)
    assert.equal(isScrollRestored(501, 500), true)
  })

  it('is not restored 2 px or more away', () => {
    assert.equal(isScrollRestored(498, 500), false)
    assert.equal(isScrollRestored(502, 500), false)
  })
})

describe('decideArrival()', () => {
  it('keeps the scroll when no position is saved and the page is at top', () => {
    assert.deepEqual(decideArrival(null, 0), { kind: 'keep' })
  })

  it('scrolls to top when no position is saved and the page is scrolled (a new screen starts at top)', () => {
    assert.deepEqual(decideArrival(null, 300), { kind: 'top' })
  })

  it('keeps the scroll when the saved position is already reached', () => {
    assert.deepEqual(decideArrival(500, 500), { kind: 'keep' })
    assert.deepEqual(decideArrival(500, 501), { kind: 'keep' })
  })

  it('restores the saved position when it is not reached yet', () => {
    assert.deepEqual(decideArrival(500, 0), { kind: 'restore', position: 500 })
  })

  it('restores a saved position of 0 (back to top) when the page is scrolled', () => {
    assert.deepEqual(decideArrival(0, 300), { kind: 'restore', position: 0 })
  })
})

describe('USER_INPUT_EVENTS', () => {
  it('is the legacy user-takeover list (any of these stops the restore)', () => {
    assert.deepEqual(
      [...USER_INPUT_EVENTS],
      ['wheel', 'touchstart', 'pointerdown', 'keydown'],
    )
  })
})
