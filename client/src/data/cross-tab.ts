// The cross-tab data clear (Task 3.5, owner decision 2): a 401 or logout in
// one tab must drop the OTHER tabs' stores and IndexedDB cache too — without
// this, a 401 in tab A leaves tab B's user data intact on a shared device.
// BroadcastChannel('rm5k') carries a single {type:'clear'} message; a tab that
// receives it runs its LOCAL clear only and never re-broadcasts (no
// ping-pong). The local clear path itself is unchanged for all existing
// callers — data/index.ts splits clearAllData() into the local clear plus
// this broadcast.
//
// Browser-pure — no node:* imports. The channel is created lazily on first
// use, so importing this module has no side effects.

/** The channel name every tab posts and listens on. */
export const CROSS_TAB_CHANNEL = 'rm5k'

/** The one message this channel carries: "this tab cleared all user data". */
export type DataClearMessage = { readonly type: 'clear' }

export const DATA_CLEAR_MESSAGE: DataClearMessage = { type: 'clear' }

export type CrossTab = {
  /** Posts the clear message to the other tabs. */
  broadcastDataClear(): void
  /**
   * Subscribes to remote clears; returns the unsubscribe function. The
   * handler runs on a matching message only — foreign messages are ignored
   * (the channel is untrusted input, like the SSE stream).
   */
  onRemoteDataClear(fn: () => void): () => void
}

export const createCrossTab = (): CrossTab => {
  let channel: BroadcastChannel | null = null

  // Feature detection, not error swallowing (named in docs/architecture.md
  // next to the ratified silent-catch list, controller ruling Task 3.5): older
  // browsers without BroadcastChannel simply get no cross-tab clear — the
  // local clear is unaffected. This is the only fail-soft path in the module.
  // The global is checked on every call (before the cache), so the guard also
  // holds if the global disappears after a channel was created.
  const getChannel = (): BroadcastChannel | null => {
    if (typeof BroadcastChannel === 'undefined') return null
    if (channel === null) {
      channel = new BroadcastChannel(CROSS_TAB_CHANNEL)
      // Node's BroadcastChannel holds the event loop open until unref'd;
      // browser channels have no unref, hence the optional call (controller
      // ruling, Task 3.5 review). Without it, any Node process importing
      // data/index.ts — whose module-load subscription creates this channel —
      // would never exit. (Named local, not a leading paren: no-semicolon
      // style would parse a leading '(' as a call of the previous line.)
      const unrefable = channel as BroadcastChannel & { unref?: () => void }
      unrefable.unref?.()
    }
    return channel
  }

  return {
    broadcastDataClear(): void {
      getChannel()?.postMessage(DATA_CLEAR_MESSAGE)
    },
    onRemoteDataClear(fn: () => void): () => void {
      const existing = getChannel()
      if (existing === null) return () => {}
      const listener = (event: MessageEvent<unknown>): void => {
        const data: unknown = event.data
        if (typeof data !== 'object' || data === null) return
        if ((data as { readonly type?: unknown }).type !== 'clear') return
        // No echo: the handler runs the receiver's local clear only — it
        // never posts back (data/index.ts wires it to the local clear).
        fn()
      }
      existing.addEventListener('message', listener)
      return () => existing.removeEventListener('message', listener)
    },
  }
}

// The app-wide singleton — data/index.ts consumes the module-level functions
// (the repo's factory + singleton pattern, as in pwa.ts).
const defaultCrossTab = createCrossTab()

export const broadcastDataClear = (): void =>
  defaultCrossTab.broadcastDataClear()

export const onRemoteDataClear = (fn: () => void): (() => void) =>
  defaultCrossTab.onRemoteDataClear(fn)
