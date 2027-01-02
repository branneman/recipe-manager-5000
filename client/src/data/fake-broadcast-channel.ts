// TEST-ONLY fake for the BroadcastChannel global. No app module imports this
// file (client/build.ts bundles only from the app entries), so the fake never
// reaches a production bundle.
//
// Importing this module INSTALLS the fake as globalThis.BroadcastChannel.
// The install must be evaluated before any module that creates its channel at
// load time: data/index.ts subscribes to remote clears at module load, so ANY
// test file that imports data/index.ts (directly or transitively) must import
// this module first — prettier's import sort keeps './fake-broadcast-channel.ts'
// above './index.ts' and './data/index.ts' ('f' < 'i'). Without the fake, the
// subscription creates Node's REAL BroadcastChannel, which holds the event
// loop open and hangs the test process. cross-tab.ts itself creates its
// channel lazily, so its own test file only needs the fake installed before
// the first call.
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

  constructor(name: string) {
    this.name = name
    fakeBroadcastChannelInstances.push(this)
  }

  postMessage(data: unknown): void {
    this.posted.push(data)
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
