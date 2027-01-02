import { useSyncExternalStore } from 'react'

// The online-state module (spec §8.6, Task 3.3): the browser's online state
// as a subscribe-able snapshot, the typed OfflineError the data layer throws
// before fetch on an offline write, and the useOnline() hook the screens use
// to disable their mutating controls. Browser-pure — no node:* imports.
//
// navigator.onLine is a hint, not a guarantee (the browser can report online
// with no route to the server), so it drives UI only: the indicator, the
// disabled controls and the pre-fetch write refusal. The server remains the
// authority — a failed request still rolls back and toasts as before.

/** The typed refusal thrown BEFORE fetch when a write is attempted offline. */
export class OfflineError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'OfflineError'
  }
}

/** The one message every offline write refusal carries, so toasts read the same. */
export const OFFLINE_WRITE_MESSAGE =
  'You are offline — this change was not saved.'

/** The online snapshot: online unless the browser explicitly says otherwise. */
export const isOnline = (): boolean => navigator.onLine !== false

/**
 * Subscribes to the window's online/offline events; returns the unsubscribe.
 * The listener fires on both events — subscribers re-read isOnline().
 */
export const subscribeOnline = (onChange: () => void): (() => void) => {
  window.addEventListener('online', onChange)
  window.addEventListener('offline', onChange)
  return () => {
    window.removeEventListener('online', onChange)
    window.removeEventListener('offline', onChange)
  }
}

/** The React face: the online snapshot over the same subscribe pair. */
export const useOnline = (): boolean =>
  useSyncExternalStore(subscribeOnline, isOnline)
