import { OfflineError, isOnline, subscribeOnline } from './online.ts'
import assert from 'node:assert/strict'
import { afterEach, describe, it } from 'node:test'

// The online-state module's tests (spec §8.6, Task 3.3): the typed
// OfflineError, isOnline() over a stubbed navigator.onLine, and
// subscribeOnline() over stubbed window online/offline events. Node has no
// window and its navigator carries no onLine, so both globals are stubbed
// per test and restored afterwards. useOnline() is this same
// subscribe/snapshot pair through useSyncExternalStore — a React hook,
// verified in the browser (docs/manual-test.md), not here (no DOM
// framework).

type Handler = () => void

const realNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator')

const stubNavigator = (onLine: boolean | undefined): void => {
  Object.defineProperty(globalThis, 'navigator', {
    value: onLine === undefined ? {} : { onLine },
    configurable: true,
    writable: true,
  })
}

// A minimal window stub: the event registry subscribeOnline() writes to.
const stubWindow = () => {
  const handlers = new Map<string, Set<Handler>>()
  Object.defineProperty(globalThis, 'window', {
    value: {
      addEventListener(type: string, handler: Handler): void {
        const list = handlers.get(type) ?? new Set<Handler>()
        list.add(handler)
        handlers.set(type, list)
      },
      removeEventListener(type: string, handler: Handler): void {
        handlers.get(type)?.delete(handler)
      },
    },
    configurable: true,
    writable: true,
  })
  return {
    dispatch(type: string): void {
      for (const handler of handlers.get(type) ?? []) handler()
    },
    count(type: string): number {
      return handlers.get(type)?.size ?? 0
    },
  }
}

afterEach(() => {
  if (realNavigator !== undefined) {
    Object.defineProperty(globalThis, 'navigator', realNavigator)
  }
  Reflect.deleteProperty(globalThis, 'window')
})

describe('OfflineError', () => {
  it('is an Error with a stable name and message', () => {
    const error = new OfflineError(
      'You are offline — this change was not saved.',
    )
    assert.ok(error instanceof Error)
    assert.ok(error instanceof OfflineError)
    assert.equal(error.name, 'OfflineError')
    assert.equal(error.message, 'You are offline — this change was not saved.')
    assert.equal(
      new OfflineError('You are offline — this change was not saved.').message,
      error.message,
    )
  })
})

describe('isOnline()', () => {
  it('reflects a stubbed navigator.onLine', () => {
    stubNavigator(true)
    assert.equal(isOnline(), true)
    stubNavigator(false)
    assert.equal(isOnline(), false)
  })

  it('treats an absent onLine as online (navigator.onLine !== false)', () => {
    stubNavigator(undefined)
    assert.equal(isOnline(), true)
  })
})

describe('subscribeOnline()', () => {
  it('fires on the window online and offline events', () => {
    const win = stubWindow()
    let calls = 0
    const unsubscribe = subscribeOnline(() => {
      calls += 1
    })
    win.dispatch('online')
    win.dispatch('offline')
    assert.equal(calls, 2)
    unsubscribe()
  })

  it('unsubscribes cleanly', () => {
    const win = stubWindow()
    let calls = 0
    const unsubscribe = subscribeOnline(() => {
      calls += 1
    })
    unsubscribe()
    win.dispatch('online')
    win.dispatch('offline')
    assert.equal(calls, 0)
    assert.equal(win.count('online'), 0)
    assert.equal(win.count('offline'), 0)
  })
})
