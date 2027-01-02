import {
  createPwa,
  getPwaState,
  shouldAutoReload,
  subscribePwa,
} from './pwa.ts'
import { SKIP_WAITING } from './sw-core.ts'
import assert from 'node:assert/strict'
import { afterEach, describe, it } from 'node:test'

// The PWA layer's tests (spec §7.3 + §8.5, Task 3.3): the 426 loop guard,
// the update-available state transition over a faked navigator.serviceWorker,
// the force-update handoff, and the controllerchange reload that fires at
// most once per tab session. Node has no serviceWorker, sessionStorage or
// location, so all three are stubbed per test and restored afterwards —
// no browser framework. createPwa() gives each test fresh module state (the
// repo's factory + singleton pattern, as in toast.ts / store.ts); the
// module-level singleton the app consumes is covered at the end.

type Listener = () => void

class FakeWorker {
  state = 'installing'
  readonly posted: unknown[] = []
  readonly listeners = new Map<string, Listener[]>()

  addEventListener(type: string, listener: Listener): void {
    const list = this.listeners.get(type) ?? []
    list.push(listener)
    this.listeners.set(type, list)
  }

  dispatch(type: string): void {
    for (const listener of this.listeners.get(type) ?? []) listener()
  }

  postMessage(message: unknown): void {
    this.posted.push(message)
  }
}

class FakeRegistration {
  installing: FakeWorker | null = null
  waiting: FakeWorker | null = null
  readonly listeners = new Map<string, Listener[]>()

  addEventListener(type: string, listener: Listener): void {
    const list = this.listeners.get(type) ?? []
    list.push(listener)
    this.listeners.set(type, list)
  }

  dispatch(type: string): void {
    for (const listener of this.listeners.get(type) ?? []) listener()
  }
}

class FakeContainer {
  controller: object | null = null
  readonly registration = new FakeRegistration()
  readonly registered: string[] = []
  readonly listeners = new Map<string, Listener[]>()

  addEventListener(type: string, listener: Listener): void {
    const list = this.listeners.get(type) ?? []
    list.push(listener)
    this.listeners.set(type, list)
  }

  dispatch(type: string): void {
    for (const listener of this.listeners.get(type) ?? []) listener()
  }

  register(scriptURL: string): Promise<FakeRegistration> {
    this.registered.push(scriptURL)
    return Promise.resolve(this.registration)
  }
}

const fakeStorage = () => {
  const map = new Map<string, string>()
  return {
    getItem: (key: string): string | null => map.get(key) ?? null,
    setItem: (key: string, value: string): void => {
      map.set(key, value)
    },
    removeItem: (key: string): void => {
      map.delete(key)
    },
  }
}

const realNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator')

const stubBrowser = () => {
  const container = new FakeContainer()
  const storage = fakeStorage()
  let reloadCount = 0
  Object.defineProperty(globalThis, 'navigator', {
    value: { serviceWorker: container },
    configurable: true,
    writable: true,
  })
  Object.defineProperty(globalThis, 'sessionStorage', {
    value: storage,
    configurable: true,
    writable: true,
  })
  Object.defineProperty(globalThis, 'location', {
    value: {
      reload: (): void => {
        reloadCount += 1
      },
    },
    configurable: true,
    writable: true,
  })
  return { container, storage, reloads: () => reloadCount }
}

afterEach(() => {
  if (realNavigator !== undefined) {
    Object.defineProperty(globalThis, 'navigator', realNavigator)
  }
  Reflect.deleteProperty(globalThis, 'sessionStorage')
  Reflect.deleteProperty(globalThis, 'location')
})

describe('shouldAutoReload() — the 426 loop guard', () => {
  it('allows the first automatic reload of a tab session, never a second', () => {
    assert.equal(shouldAutoReload(false), true)
    assert.equal(shouldAutoReload(true), false)
  })
})

describe('registerServiceWorker()', () => {
  it('registers /sw.js and sets updateAvailable when an update installs over an existing controller', async () => {
    const { container } = stubBrowser()
    const pwa = createPwa()
    await pwa.registerServiceWorker()
    assert.deepEqual(container.registered, ['/sw.js'])

    container.controller = {} // an existing controller: this is an UPDATE
    const installing = new FakeWorker()
    container.registration.installing = installing
    container.registration.dispatch('updatefound')
    installing.state = 'installed'
    installing.dispatch('statechange')
    assert.deepEqual(pwa.getState(), {
      updateAvailable: true,
      updateRequired: false,
    })
  })

  it('does not flag an update when the first install completes (no existing controller)', async () => {
    const { container } = stubBrowser()
    const pwa = createPwa()
    await pwa.registerServiceWorker()
    const installing = new FakeWorker()
    container.registration.installing = installing
    container.registration.dispatch('updatefound')
    installing.state = 'installed'
    installing.dispatch('statechange')
    assert.equal(pwa.getState().updateAvailable, false)
  })
})

describe('requestUpdate() — the update banner', () => {
  it('posts SKIP_WAITING to the waiting worker and reloads on controllerchange', async () => {
    const { container, storage, reloads } = stubBrowser()
    const pwa = createPwa()
    const waiting = new FakeWorker()
    container.registration.waiting = waiting
    await pwa.registerServiceWorker()

    pwa.requestUpdate()
    assert.deepEqual(waiting.posted, [{ type: SKIP_WAITING }])
    container.dispatch('controllerchange')
    assert.equal(reloads(), 1)
    // The banner path is not the 426 auto path: no session key is set.
    assert.equal(storage.getItem('rm5k:426-reloaded'), null)
  })

  it('does nothing when no worker is waiting', async () => {
    const { container, reloads } = stubBrowser()
    const pwa = createPwa()
    await pwa.registerServiceWorker()
    pwa.requestUpdate()
    container.dispatch('controllerchange')
    assert.equal(reloads(), 0)
  })
})

describe('handleForceUpdate() — the 426 path', () => {
  it('sets updateRequired and posts SKIP_WAITING to the waiting worker', async () => {
    const { container } = stubBrowser()
    const pwa = createPwa()
    const waiting = new FakeWorker()
    container.registration.waiting = waiting
    await pwa.registerServiceWorker()

    pwa.handleForceUpdate()
    assert.equal(pwa.getState().updateRequired, true)
    assert.deepEqual(waiting.posted, [{ type: SKIP_WAITING }])
  })

  it('holds the blocking state when no worker is waiting', async () => {
    const { container, reloads } = stubBrowser()
    const pwa = createPwa()
    await pwa.registerServiceWorker()
    pwa.handleForceUpdate()
    assert.equal(pwa.getState().updateRequired, true)
    container.dispatch('controllerchange')
    assert.equal(reloads(), 0)
  })
})

describe('the controllerchange reload', () => {
  it('a natural controllerchange (no reload requested) never reloads — mid-edit is never interrupted', async () => {
    const { container, reloads } = stubBrowser()
    const pwa = createPwa()
    await pwa.registerServiceWorker()
    container.dispatch('controllerchange')
    assert.equal(reloads(), 0)
  })

  it('the 426 auto reload fires at most once per tab session', async () => {
    const { container, storage, reloads } = stubBrowser()
    const pwa = createPwa()
    const waiting = new FakeWorker()
    container.registration.waiting = waiting
    await pwa.registerServiceWorker()

    pwa.handleForceUpdate()
    container.dispatch('controllerchange')
    assert.equal(reloads(), 1)
    assert.notEqual(storage.getItem('rm5k:426-reloaded'), null)

    // A second 426 in the same tab session: the guard holds — the blocking
    // state stays with its manual Reload button, no second automatic reload.
    pwa.handleForceUpdate()
    container.dispatch('controllerchange')
    assert.equal(reloads(), 1)
  })
})

describe('subscribePwa()', () => {
  it('notifies subscribers on a state change and unsubscribes cleanly', () => {
    const pwa = createPwa()
    let calls = 0
    const unsubscribe = pwa.subscribe(() => {
      calls += 1
    })
    pwa.handleForceUpdate()
    assert.equal(calls, 1)
    unsubscribe()
    pwa.handleForceUpdate()
    assert.equal(calls, 1)
  })
})

describe('the module singleton the app consumes', () => {
  it('starts clean and subscribes without side effects', () => {
    assert.deepEqual(getPwaState(), {
      updateAvailable: false,
      updateRequired: false,
    })
    let calls = 0
    const unsubscribe = subscribePwa(() => {
      calls += 1
    })
    unsubscribe()
    assert.equal(calls, 0)
  })
})
