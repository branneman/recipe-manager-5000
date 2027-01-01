import {
  createDebouncedRefetch,
  parseEventData,
  shouldRefetch,
  shouldRevalidateOnStreamError,
} from './events.ts'
import type { RefetchScheduler } from './events.ts'
import { initialCollectionState } from './store.ts'
import type { CollectionName, CollectionState } from './store.ts'
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

// The pure decision logic of the SSE subscription (brief step 4): parsing
// the event data line, the refetch decision, and the debounce. The stream
// itself (EventSource, visibilitychange) is browser-only and verified in
// the two-tab end-to-end run — none of that is exercised here.

describe('parseEventData', () => {
  it('parses a well-formed event data line', () => {
    assert.deepEqual(parseEventData('{"collection":"shopping-list","rev":7}'), {
      collection: 'shopping-list',
      rev: 7,
    })
  })

  it('accepts every registry collection', () => {
    for (const collection of [
      'recipes',
      'meal-plans',
      'shopping-list',
      'me',
    ] as const) {
      const event = parseEventData(JSON.stringify({ collection, rev: 1 }))
      assert.deepEqual(event, { collection, rev: 1 })
    }
  })

  it('returns null for malformed JSON', () => {
    assert.equal(parseEventData('not json'), null)
    assert.equal(parseEventData(''), null)
  })

  it('returns null for an unknown collection name', () => {
    assert.equal(parseEventData('{"collection":"nope","rev":7}'), null)
  })

  it('returns null when rev is missing or not an integer', () => {
    assert.equal(parseEventData('{"collection":"recipes"}'), null)
    assert.equal(parseEventData('{"collection":"recipes","rev":"7"}'), null)
    assert.equal(parseEventData('{"collection":"recipes","rev":1.5}'), null)
  })

  it('returns null for non-object payloads', () => {
    assert.equal(parseEventData('null'), null)
    assert.equal(parseEventData('[1,2]'), null)
    assert.equal(parseEventData('"recipes"'), null)
  })
})

describe('shouldRefetch', () => {
  const state = (
    status: CollectionState<unknown>['status'],
  ): CollectionState<unknown> => ({ ...initialCollectionState(), status })

  it('does not refetch a collection that was never loaded', () => {
    assert.equal(shouldRefetch(state('idle')), false)
  })

  it('refetches a loaded collection', () => {
    assert.equal(shouldRefetch(state('ready')), true)
  })

  it('refetches a collection whose load failed — a later event may heal it', () => {
    assert.equal(shouldRefetch(state('error')), true)
  })
})

// A manual scheduler: timers are collected, never run unless the test runs
// them — the debounce is verified deterministically, with no real waiting.
const makeFakeScheduler = () => {
  let nextHandle = 1
  const timers = new Map<number, { fn: () => void; ms: number }>()
  const scheduler: RefetchScheduler = {
    setTimeout: (fn, ms) => {
      const handle = nextHandle
      nextHandle += 1
      timers.set(handle, { fn, ms })
      return handle
    },
    clearTimeout: (handle) => {
      timers.delete(handle as number)
    },
  }
  return {
    scheduler,
    activeCount: () => timers.size,
    delays: () => [...timers.values()].map((timer) => timer.ms),
    runAll: () => {
      for (const [handle, timer] of [...timers]) {
        timers.delete(handle)
        timer.fn()
      }
    },
  }
}

describe('shouldRevalidateOnStreamError', () => {
  const state = (
    status: CollectionState<unknown>['status'],
  ): CollectionState<unknown> => ({ ...initialCollectionState(), status })

  it('revalidates when me is loaded and the browser is online', () => {
    assert.equal(shouldRevalidateOnStreamError(state('ready'), true), true)
    assert.equal(shouldRevalidateOnStreamError(state('error'), true), true)
  })

  it('does not revalidate when me was never loaded (logged out)', () => {
    assert.equal(shouldRevalidateOnStreamError(state('idle'), true), false)
  })

  it('does not revalidate offline — the online event covers recovery', () => {
    assert.equal(shouldRevalidateOnStreamError(state('ready'), false), false)
    assert.equal(shouldRevalidateOnStreamError(state('idle'), false), false)
  })
})

describe('createDebouncedRefetch', () => {
  it('debounces repeated events for one collection into a single refetch', () => {
    const fake = makeFakeScheduler()
    const refetched: CollectionName[] = []
    const debounced = createDebouncedRefetch(
      (name) => refetched.push(name),
      300,
      fake.scheduler,
    )
    debounced.schedule('recipes')
    debounced.schedule('recipes')
    debounced.schedule('recipes')
    // Only the latest timer is still pending.
    assert.equal(fake.activeCount(), 1)
    fake.runAll()
    assert.deepEqual(refetched, ['recipes'])
  })

  it('refetches different collections independently', () => {
    const fake = makeFakeScheduler()
    const refetched: CollectionName[] = []
    const debounced = createDebouncedRefetch(
      (name) => refetched.push(name),
      300,
      fake.scheduler,
    )
    debounced.schedule('recipes')
    debounced.schedule('shopping-list')
    assert.equal(fake.activeCount(), 2)
    fake.runAll()
    assert.deepEqual(refetched.sort(), ['recipes', 'shopping-list'])
  })

  it('uses the ~300 ms debounce delay by default', () => {
    const fake = makeFakeScheduler()
    const debounced = createDebouncedRefetch(
      () => {},
      undefined,
      fake.scheduler,
    )
    debounced.schedule('me')
    assert.deepEqual(fake.delays(), [300])
  })

  it('cancelAll drops every pending refetch', () => {
    const fake = makeFakeScheduler()
    const refetched: CollectionName[] = []
    const debounced = createDebouncedRefetch(
      (name) => refetched.push(name),
      300,
      fake.scheduler,
    )
    debounced.schedule('recipes')
    debounced.schedule('me')
    debounced.cancelAll()
    assert.equal(fake.activeCount(), 0)
    fake.runAll()
    assert.deepEqual(refetched, [])
  })

  it('can schedule again after a refetch fired', () => {
    const fake = makeFakeScheduler()
    const refetched: CollectionName[] = []
    const debounced = createDebouncedRefetch(
      (name) => refetched.push(name),
      300,
      fake.scheduler,
    )
    debounced.schedule('recipes')
    fake.runAll()
    debounced.schedule('recipes')
    fake.runAll()
    assert.deepEqual(refetched, ['recipes', 'recipes'])
  })
})
