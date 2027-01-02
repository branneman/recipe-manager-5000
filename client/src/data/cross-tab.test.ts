import {
  broadcastDataClear,
  createCrossTab,
  onRemoteDataClear,
} from './cross-tab.ts'
import {
  FakeBroadcastChannel,
  fakeBroadcastChannelInstances,
  installFakeBroadcastChannel,
  restoreBroadcastChannel,
} from './fake-broadcast-channel.ts'
import assert from 'node:assert/strict'
import { after, describe, it } from 'node:test'

// Tests for the cross-tab clear channel (Task 3.5, owner decision 2): a 401
// or logout in one tab must drop the other tabs' stores + IndexedDB cache too
// (user-data exposure on a shared device). The BroadcastChannel global is
// faked (installed on import of ./fake-broadcast-channel.ts, which this file
// imports first); each test drives a fresh createCrossTab() instance so no
// state leaks between tests, plus one describe for the module-level singleton
// functions data/index.ts consumes.

const lastChannel = (): FakeBroadcastChannel => {
  const channel =
    fakeBroadcastChannelInstances[fakeBroadcastChannelInstances.length - 1]
  assert.ok(channel !== undefined, 'a channel must have been created')
  return channel
}

after(() => {
  restoreBroadcastChannel()
})

describe('broadcastDataClear()', () => {
  it('posts {type: "clear"} on channel rm5k', () => {
    const crossTab = createCrossTab()
    crossTab.broadcastDataClear()
    const channel = lastChannel()
    assert.equal(channel.name, 'rm5k')
    assert.deepEqual(channel.posted, [{ type: 'clear' }])
  })

  it('calls unref?.() exactly once, at channel creation (Node releases the loop)', () => {
    const crossTab = createCrossTab()
    crossTab.broadcastDataClear()
    crossTab.broadcastDataClear()
    assert.equal(
      lastChannel().unrefCalls,
      1,
      'unref?.() must be called once at creation, not per broadcast',
    )
  })

  it('creates and broadcasts when the channel provides no unref (browsers)', () => {
    const posted: unknown[] = []
    class BareChannel {
      postMessage(data: unknown): void {
        posted.push(data)
      }
      addEventListener(): void {
        // no-op fake — subscription behavior is tested via FakeBroadcastChannel
      }
      removeEventListener(): void {
        // no-op fake
      }
    }
    Object.defineProperty(globalThis, 'BroadcastChannel', {
      value: BareChannel,
      configurable: true,
      writable: true,
    })
    try {
      const crossTab = createCrossTab()
      crossTab.broadcastDataClear() // must not throw without unref
      assert.deepEqual(posted, [{ type: 'clear' }])
      const unsubscribe = crossTab.onRemoteDataClear(() => {
        // handler not exercised here
      })
      unsubscribe() // must not throw either
    } finally {
      installFakeBroadcastChannel()
    }
  })

  it('posts nothing when BroadcastChannel is unavailable (feature detection)', () => {
    Reflect.deleteProperty(globalThis, 'BroadcastChannel')
    try {
      const instancesBefore = fakeBroadcastChannelInstances.length
      const crossTab = createCrossTab()
      crossTab.broadcastDataClear() // must not throw
      assert.equal(
        fakeBroadcastChannelInstances.length,
        instancesBefore,
        'no channel is created without the global',
      )
    } finally {
      installFakeBroadcastChannel()
    }
  })
})

describe('onRemoteDataClear(fn)', () => {
  it('invokes fn on a matching clear message and not on foreign messages', () => {
    const crossTab = createCrossTab()
    let calls = 0
    const unsubscribe = crossTab.onRemoteDataClear(() => {
      calls += 1
    })
    const channel = lastChannel()
    channel.dispatch({ type: 'clear' })
    assert.equal(calls, 1)
    channel.dispatch({ type: 'something-else' })
    channel.dispatch({ nope: 'clear' })
    channel.dispatch(null)
    channel.dispatch('clear')
    assert.equal(calls, 1, 'foreign messages must not invoke the handler')
    unsubscribe()
  })

  it('stops invoking fn after unsubscribe', () => {
    const crossTab = createCrossTab()
    let calls = 0
    const unsubscribe = crossTab.onRemoteDataClear(() => {
      calls += 1
    })
    const channel = lastChannel()
    channel.dispatch({ type: 'clear' })
    unsubscribe()
    channel.dispatch({ type: 'clear' })
    assert.equal(calls, 1)
  })

  it('a received clear does not re-broadcast (no ping-pong)', () => {
    const crossTab = createCrossTab()
    // The receiving tab runs its LOCAL clear only — the handler must not post
    // anything back onto the channel.
    crossTab.onRemoteDataClear(() => {
      // the local clear (data/index.ts's clearLocalData) — no broadcast here
    })
    const channel = lastChannel()
    channel.dispatch({ type: 'clear' })
    assert.deepEqual(
      channel.posted,
      [],
      'a received clear must never be re-broadcast',
    )
  })

  it('returns a no-op unsubscribe when BroadcastChannel is unavailable', () => {
    Reflect.deleteProperty(globalThis, 'BroadcastChannel')
    try {
      const crossTab = createCrossTab()
      let calls = 0
      const unsubscribe = crossTab.onRemoteDataClear(() => {
        calls += 1
      })
      assert.equal(typeof unsubscribe, 'function')
      unsubscribe() // must not throw
      assert.equal(calls, 0)
    } finally {
      installFakeBroadcastChannel()
    }
  })
})

describe('the module-level singleton (consumed by data/index.ts)', () => {
  it('broadcastDataClear() and onRemoteDataClear() share one channel', () => {
    const instancesBefore = fakeBroadcastChannelInstances.length
    let calls = 0
    onRemoteDataClear(() => {
      calls += 1
    })
    broadcastDataClear()
    assert.equal(
      fakeBroadcastChannelInstances.length - instancesBefore,
      1,
      'the singleton creates exactly one channel',
    )
    const channel = lastChannel()
    assert.equal(channel.name, 'rm5k')
    assert.deepEqual(channel.posted, [{ type: 'clear' }])
    channel.dispatch({ type: 'clear' })
    assert.equal(calls, 1, 'the subscription lives on the same channel')
  })
})
