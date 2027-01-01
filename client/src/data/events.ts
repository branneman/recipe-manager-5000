import { isCollectionName } from './store.ts'
import type { CollectionName, CollectionState } from './store.ts'

// The SSE subscription of the data layer (spec §8.3, brief step 4). The
// pure decision logic — parsing the event data line, the refetch decision,
// the debounce — is unit-tested in Node (events.test.ts); the stream itself
// (EventSource, visibilitychange, online) is browser-only and verified in
// the two-tab end-to-end run.
//
// The server writes each event as an SSE id line (the global rev) plus one
// data line of JSON: {"collection":"shopping-list","rev":7} (docs/
// curl-scenarios.md scenario 6). EventSource sends cookies same-origin by
// default and reconnects on its own using the server's retry: hint.

export type ServerEvent = {
  readonly collection: CollectionName
  readonly rev: number
}

/**
 * Parses one SSE data line. Anything that is not a well-formed event for a
 * known collection is ignored (null) — the stream is untrusted input.
 */
export const parseEventData = (data: string): ServerEvent | null => {
  let parsed: unknown
  try {
    parsed = JSON.parse(data) as unknown
  } catch {
    return null
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return null
  }
  const { collection, rev } = parsed as {
    collection?: unknown
    rev?: unknown
  }
  if (!isCollectionName(collection)) return null
  if (typeof rev !== 'number' || !Number.isInteger(rev)) return null
  return { collection, rev }
}

/**
 * The refetch decision: an event only revalidates a collection that has
 * been loaded — a never-loaded collection fetches fresh on first use
 * anyway, and refetching it here would waste a request (and, logged out,
 * draw a 401).
 */
export const shouldRefetch = (state: CollectionState<unknown>): boolean =>
  state.status !== 'idle'

/**
 * The stream-error decision, pure (unit-tested): a failed EventSource —
 * a network drop, a server restart, or a stream-level 401 that never
 * passes through request() — revalidates 'me' (debounced) only when 'me'
 * is loaded and the browser is online. Offline, the 'online' event's full
 * revalidate covers recovery, and retrying every retry interval would just
 * spam failed fetches.
 */
export const shouldRevalidateOnStreamError = (
  me: CollectionState<unknown>,
  onLine: boolean,
): boolean => onLine && shouldRefetch(me)

/** Injectable timers, so the debounce is tested without real waiting. */
export type RefetchScheduler = {
  readonly setTimeout: (fn: () => void, ms: number) => unknown
  readonly clearTimeout: (handle: unknown) => void
}

const defaultScheduler: RefetchScheduler = {
  setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
  clearTimeout: (handle) => {
    globalThis.clearTimeout(
      handle as Parameters<typeof globalThis.clearTimeout>[0],
    )
  },
}

export type DebouncedRefetch = {
  readonly schedule: (name: CollectionName) => void
  readonly cancelAll: () => void
}

/**
 * Debounces refetches per collection (~300 ms): a burst of events for the
 * same collection collapses into one refetch; different collections
 * refetch independently.
 */
export const createDebouncedRefetch = (
  refetch: (name: CollectionName) => void,
  delayMs = 300,
  scheduler: RefetchScheduler = defaultScheduler,
): DebouncedRefetch => {
  const pending = new Map<CollectionName, unknown>()
  return {
    schedule(name) {
      const existing = pending.get(name)
      if (existing !== undefined) scheduler.clearTimeout(existing)
      const handle = scheduler.setTimeout(() => {
        pending.delete(name)
        refetch(name)
      }, delayMs)
      pending.set(name, handle)
    },
    cancelAll() {
      for (const handle of pending.values()) scheduler.clearTimeout(handle)
      pending.clear()
    },
  }
}

export type EventHandlers = {
  readonly onEvent: (event: ServerEvent) => void
  /** Visible again or back online: reopen the stream + full revalidate. */
  readonly onRevalidate: () => void
  /**
   * The stream failed (connection drop, server restart, or a stream-level
   * 401 — the one channel that can 401 without passing through request()).
   */
  readonly onStreamError: () => void
}

/**
 * The browser edge of the subscription: EventSource on /api/events while
 * the page is visible; hidden closes the stream; visible or back online
 * reopens it and triggers a full revalidate (events missed while the
 * stream was closed are healed by the revalidate, not by replay).
 * Returns the cleanup that closes the stream and removes the listeners.
 */
export const subscribeToEvents = (handlers: EventHandlers): (() => void) => {
  let source: EventSource | null = null

  const close = (): void => {
    source?.close()
    source = null
  }

  const open = (): void => {
    close()
    source = new EventSource('/api/events')
    source.onmessage = (message: MessageEvent<string>) => {
      const event = parseEventData(message.data)
      if (event !== null) handlers.onEvent(event)
    }
    // Review fix: stream errors — including stream-level 401s — must not
    // go unhandled; the handler revalidates 'me' debounced so a revoked
    // session reaches the global 401 interceptor within one retry interval.
    source.onerror = () => {
      handlers.onStreamError()
    }
  }

  const onVisibilityChange = (): void => {
    if (document.visibilityState === 'hidden') {
      close()
      return
    }
    open()
    handlers.onRevalidate()
  }

  const onOnline = (): void => {
    open()
    handlers.onRevalidate()
  }

  if (document.visibilityState !== 'hidden') open()
  document.addEventListener('visibilitychange', onVisibilityChange)
  window.addEventListener('online', onOnline)

  return () => {
    close()
    document.removeEventListener('visibilitychange', onVisibilityChange)
    window.removeEventListener('online', onOnline)
  }
}
