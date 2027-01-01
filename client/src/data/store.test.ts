import {
  COLLECTION_NAMES,
  COLLECTION_PATHS,
  applyError,
  applySnapshot,
  createRegistry,
  initialCollectionState,
  isCollectionName,
  markStale,
} from './store.ts'
import type { CollectionState, Me } from './store.ts'
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

// The pure store logic (brief step 1): every transition of the per-collection
// { status, data, error, stale } shape, plus the registry that holds one
// state per collection and notifies subscribers. No DOM, no React — these
// run directly in Node.

const me: Me = { id: 'u1', email: 'anna@example.com', themeMode: 'dark' }

const readyMe: CollectionState<Me> = {
  status: 'ready',
  data: me,
  error: null,
  stale: false,
}

describe('initialCollectionState', () => {
  it('is idle with no data, no error and not stale', () => {
    assert.deepEqual(initialCollectionState<Me>(), {
      status: 'idle',
      data: null,
      error: null,
      stale: false,
    })
  })
})

describe('applySnapshot', () => {
  it('marks an idle collection ready with the data, not stale', () => {
    const next = applySnapshot(initialCollectionState<Me>(), me)
    assert.deepEqual(next, readyMe)
  })

  it('replaces existing data and clears a previous error', () => {
    const failed: CollectionState<Me> = {
      status: 'error',
      data: null,
      error: 'HTTP 500',
      stale: false,
    }
    assert.deepEqual(applySnapshot(failed, me), readyMe)
  })

  it('clears the stale flag — a fresh snapshot is not stale', () => {
    const stale = markStale(readyMe)
    assert.equal(stale.stale, true)
    assert.deepEqual(applySnapshot(stale, me), readyMe)
  })
})

describe('markStale', () => {
  it('sets stale and keeps the data and status', () => {
    const next = markStale(readyMe)
    assert.equal(next.stale, true)
    assert.equal(next.status, 'ready')
    assert.deepEqual(next.data, me)
    assert.equal(next.error, null)
  })
})

describe('applyError', () => {
  it('marks a collection with no data as errored', () => {
    const next = applyError(initialCollectionState<Me>(), 'HTTP 500')
    assert.deepEqual(next, {
      status: 'error',
      data: null,
      error: 'HTTP 500',
      stale: false,
    })
  })

  it('keeps last-known data renderable when a revalidate fails', () => {
    // Offline v1 (spec §8.6): a failed refresh must not blank the screen —
    // the data stays, flagged stale, with the error attached.
    const next = applyError(readyMe, 'network down')
    assert.equal(next.status, 'ready')
    assert.deepEqual(next.data, me)
    assert.equal(next.error, 'network down')
    assert.equal(next.stale, true)
  })
})

describe('collection registry', () => {
  it('maps every collection name to its API path', () => {
    assert.deepEqual(COLLECTION_NAMES, [
      'recipes',
      'meal-plans',
      'shopping-list',
      'me',
    ])
    assert.deepEqual(COLLECTION_PATHS, {
      recipes: '/api/recipes',
      'meal-plans': '/api/meal-plans',
      'shopping-list': '/api/shopping-list',
      me: '/api/me',
    })
  })

  it('guards collection names from untrusted input (SSE event data)', () => {
    for (const name of COLLECTION_NAMES) {
      assert.equal(isCollectionName(name), true)
    }
    assert.equal(isCollectionName('nope'), false)
    assert.equal(isCollectionName(undefined), false)
    assert.equal(isCollectionName(7), false)
  })

  it('returns the initial state for a collection never set', () => {
    const registry = createRegistry()
    assert.deepEqual(registry.get('me'), initialCollectionState<Me>())
  })

  it('returns a referentially stable snapshot (useSyncExternalStore)', () => {
    // useSyncExternalStore re-renders forever when getSnapshot returns a
    // fresh object each call — the registry must hand out the same object
    // until the state actually changes (e2e finding: React error #185).
    const registry = createRegistry()
    assert.equal(registry.get('me'), registry.get('me'))
    assert.equal(registry.get('recipes'), registry.get('recipes'))
    registry.applySnapshot('me', me)
    assert.equal(registry.get('me'), registry.get('me'))
    registry.markStale('me')
    assert.equal(registry.get('me'), registry.get('me'))
  })

  it('applies a snapshot, updates get() and notifies subscribers', () => {
    const registry = createRegistry()
    let notified = 0
    registry.subscribe(() => {
      notified += 1
    })
    registry.applySnapshot('me', me)
    assert.deepEqual(registry.get('me'), readyMe)
    assert.equal(notified, 1)
  })

  it('keeps collections independent', () => {
    const registry = createRegistry()
    registry.applySnapshot('me', me)
    registry.applySnapshot('recipes', [])
    assert.deepEqual(registry.get('me'), readyMe)
    assert.deepEqual(registry.get('recipes'), {
      status: 'ready',
      data: [],
      error: null,
      stale: false,
    })
    assert.deepEqual(registry.get('shopping-list'), initialCollectionState())
  })

  it('marks stale and applies errors per collection', () => {
    const registry = createRegistry()
    registry.applySnapshot('me', me)
    registry.markStale('me')
    assert.equal(registry.get('me').stale, true)
    registry.applyError('me', 'network down')
    const state = registry.get('me')
    assert.equal(state.status, 'ready')
    assert.equal(state.error, 'network down')
    assert.equal(state.stale, true)
  })

  it('clearAll drops every collection — ready or errored — and notifies once', () => {
    const registry = createRegistry()
    registry.applySnapshot('me', me)
    registry.applySnapshot('recipes', [])
    registry.applyError('shopping-list', 'boom')
    let notified = 0
    registry.subscribe(() => {
      notified += 1
    })
    registry.clearAll()
    for (const name of COLLECTION_NAMES) {
      assert.deepEqual(registry.get(name), initialCollectionState())
    }
    assert.equal(notified, 1)
  })

  it('stops notifying after unsubscribe', () => {
    const registry = createRegistry()
    let notified = 0
    const unsubscribe = registry.subscribe(() => {
      notified += 1
    })
    unsubscribe()
    registry.applySnapshot('me', me)
    assert.equal(notified, 0)
  })
})
