import { SKIP_WAITING } from './sw-core.ts'

// The PWA layer (spec §7.3 + §8.5, Task 3.3): service-worker registration,
// the update-available / update-required state the shell renders, the update
// banner's Reload action, and the 426 force-update path with its loop guard.
// Browser-pure — no node:* imports; the mode gate (production-only
// registration) lives in main.tsx, which owns the __RM5K_MODE__ define.
//
// The state and wiring are a factory (createPwa) plus the app-wide singleton
// the screens and the data layer consume — the repo's pattern (toast.ts,
// store.ts). Install never skipWaits (sw.js): an optional update must never
// interrupt a mid-edit session, so a controllerchange reloads ONLY when a
// reload was explicitly requested — the banner click or the 426 auto path.

export type PwaState = {
  readonly updateAvailable: boolean
  readonly updateRequired: boolean
}

export type Pwa = {
  getState(): PwaState
  subscribe(listener: () => void): () => void
  registerServiceWorker(): Promise<void>
  requestUpdate(): void
  handleForceUpdate(): void
}

/** The sessionStorage key of the 426 loop guard: one auto reload per tab. */
export const RELOAD_STORAGE_KEY = 'rm5k:426-reloaded'

// The loop guard (Review Focus 2): an old shell against a new server must
// not reload forever. `alreadyReloaded` is whether this tab session has
// already taken its one automatic reload.
export const shouldAutoReload = (alreadyReloaded: boolean): boolean =>
  !alreadyReloaded

export const createPwa = (): Pwa => {
  let state: PwaState = { updateAvailable: false, updateRequired: false }
  const listeners = new Set<() => void>()
  let registration: ServiceWorkerRegistration | null = null
  // Why the next controllerchange should reload: the banner click or the
  // 426 auto path. Null — the natural activation on a cold start — never
  // reloads (an optional update must not interrupt a mid-edit session).
  let reloadRequest: 'banner' | 'force-update' | null = null

  const notify = (): void => {
    for (const listener of listeners) listener()
  }

  const setState = (next: PwaState): void => {
    state = next
    notify()
  }

  const onControllerChange = (): void => {
    const request = reloadRequest
    reloadRequest = null
    if (request === null) return
    if (request === 'force-update') {
      // The 426 auto path takes the tab session's ONE automatic reload;
      // after that the blocking update-required state holds with its manual
      // Reload button (spec §7.3, Review Focus 2). The key is set before
      // reloading, so a reload that lands on the same old shell cannot
      // loop.
      const alreadyReloaded =
        sessionStorage.getItem(RELOAD_STORAGE_KEY) !== null
      if (!shouldAutoReload(alreadyReloaded)) return
      sessionStorage.setItem(RELOAD_STORAGE_KEY, '1')
    }
    location.reload()
  }

  const registerServiceWorker = async (): Promise<void> => {
    if (registration !== null) return
    const container = navigator.serviceWorker
    container.addEventListener('controllerchange', onControllerChange)
    const reg = await container.register('/sw.js')
    registration = reg
    reg.addEventListener('updatefound', () => {
      const installing = reg.installing
      if (installing === null) return
      installing.addEventListener('statechange', () => {
        // 'installed' with an existing controller means an UPDATE is
        // waiting (the first install has no controller and flags nothing).
        if (
          installing.state === 'installed' &&
          navigator.serviceWorker.controller !== null
        ) {
          setState({ ...state, updateAvailable: true })
        }
      })
    })
  }

  const requestUpdate = (): void => {
    const waiting = registration?.waiting ?? null
    if (waiting === null) return
    waiting.postMessage({ type: SKIP_WAITING })
    reloadRequest = 'banner'
  }

  const handleForceUpdate = (): void => {
    setState({ ...state, updateRequired: true })
    const waiting = registration?.waiting ?? null
    // No waiting worker: nothing can activate, so the blocking state simply
    // holds with its manual Reload button.
    if (waiting === null) return
    waiting.postMessage({ type: SKIP_WAITING })
    reloadRequest = 'force-update'
  }

  return {
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    registerServiceWorker,
    requestUpdate,
    handleForceUpdate,
  }
}

// The app-wide singleton (main.tsx registers through it, app.tsx renders
// off it, data/index.ts's request() wrapper calls handleForceUpdate on a
// 426 — pwa.ts imports nothing from data/, so there is no cycle).
const defaultPwa = createPwa()

export const getPwaState = (): PwaState => defaultPwa.getState()

export const subscribePwa = (listener: () => void): (() => void) =>
  defaultPwa.subscribe(listener)

export const registerServiceWorker = (): Promise<void> =>
  defaultPwa.registerServiceWorker()

export const requestUpdate = (): void => defaultPwa.requestUpdate()

export const handleForceUpdate = (): void => defaultPwa.handleForceUpdate()
