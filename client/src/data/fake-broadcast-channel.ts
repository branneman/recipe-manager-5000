// TEST-ONLY fake for the BroadcastChannel global. No app module imports this
// file (client/build.ts bundles only from the app entries), so the fake never
// reaches a production bundle.
//
// Importing this module INSTALLS the fake as globalThis.BroadcastChannel.
// cross-tab.ts unrefs the channel at creation (controller ruling, Task 3.5
// review), so Node test processes that import data/index.ts exit cleanly
// WITHOUT this fake — no import-order footgun remains for them. A test file
// needs this fake only when it asserts on channel behavior (posted messages,
// dispatched remote clears); such a file must still import this module before
// data/index.ts is evaluated, because the data module's load-time
// subscription creates its channel immediately and the assertions observe
// THAT channel. Prettier's import sort keeps './fake-broadcast-channel.ts'
// above './index.ts' and './data/index.ts' ('f' < 'i').
//
// The fake models the two directions separately: postMessage() records what
// this tab sent (the no-echo assertions read `posted`), dispatch() delivers a
// message as if another tab had posted it. Real BroadcastChannel delivery is
// asynchronous and never echoes to the sender; the fake's dispatch is
// synchronous and explicit, which keeps the tests deterministic.

type MessageListener = (event: { readonly data: unknown }) => void

export class FakeBroadcastChannel {
  readonly name: string
  /** Every message this channel posted, in order. */
  readonly posted: unknown[] = []
  readonly listeners = new Set<MessageListener>()
  /** How often unref?.() was called on this channel. */
  unrefCalls = 0
  /**
   * Test seam (final review, Important 1): when set, postMessage throws this
   * instead of recording — a test can make the cross-tab broadcast fail to
   * prove the local clear still runs.
   */
  postError: Error | null = null

  constructor(name: string) {
    this.name = name
    fakeBroadcastChannelInstances.push(this)
  }

  postMessage(data: unknown): void {
    if (this.postError !== null) throw this.postError
    this.posted.push(data)
  }

  unref(): void {
    this.unrefCalls += 1
  }

  addEventListener(type: string, listener: MessageListener): void {
    if (type === 'message') this.listeners.add(listener)
  }

  removeEventListener(type: string, listener: MessageListener): void {
    if (type === 'message') this.listeners.delete(listener)
  }

  /** Test side: deliver a message as if another tab had posted it. */
  dispatch(data: unknown): void {
    for (const listener of [...this.listeners]) listener({ data })
  }
}

/** Every fake channel created in this process, in creation order. */
export const fakeBroadcastChannelInstances: FakeBroadcastChannel[] = []

const realDescriptor = Object.getOwnPropertyDescriptor(
  globalThis,
  'BroadcastChannel',
)

export const installFakeBroadcastChannel = (): void => {
  Object.defineProperty(globalThis, 'BroadcastChannel', {
    value: FakeBroadcastChannel,
    configurable: true,
    writable: true,
  })
}

export const restoreBroadcastChannel = (): void => {
  if (realDescriptor === undefined) {
    Reflect.deleteProperty(globalThis, 'BroadcastChannel')
    return
  }
  Object.defineProperty(globalThis, 'BroadcastChannel', realDescriptor)
}

// Auto-install on import — see the header comment.
installFakeBroadcastChannel()
