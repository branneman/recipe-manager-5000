import { ApiError, api } from '../api.ts'
import type { ApiOptions } from '../api.ts'
import { OFFLINE_WRITE_MESSAGE, OfflineError, isOnline } from '../online.ts'
import { handleForceUpdate } from '../pwa.ts'
import { broadcastDataClear, onRemoteDataClear } from './cross-tab.ts'
import {
  createDebouncedRefetch,
  shouldRefetch,
  shouldRevalidateOnStreamError,
  subscribeToEvents,
} from './events.ts'
import { clearCached, getCached, putCached } from './idb.ts'
import { shouldRollback, upsertDoc } from './optimistic.ts'
import { COLLECTION_NAMES, COLLECTION_PATHS, createRegistry } from './store.ts'
import type {
  ArrayCollectionName,
  CollectionDataMap,
  CollectionName,
  Me,
} from './store.ts'

/** The array collections' doc union — the registry boundary's working type. */
type ArrayDoc = CollectionDataMap[ArrayCollectionName][number]

// The data layer's wiring edge (spec §8.3): the registry singleton, the
// boot sequence (IDB cache → render immediately → revalidate → persist
// back), the SSE revalidation wiring, and the one request wrapper every
// client call goes through. The wrapper owns the global 401 interceptor
// (spec §8.3, controller ruling): a 401 from ANY call — boot, theme PATCH,
// any future screen mutation — drops all cached user data (stores +
// IndexedDB) and rethrows; the shell, consuming the store, renders the
// login screen. Pure decision logic lives in store.ts / events.ts and is
// unit-tested; this module is the I/O edge, verified end to end in the
// browser.

export const registry = createRegistry()

const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error)

// A 401 invalidates everything in flight as well: a response issued before
// the clear must not resurrect dropped data when it lands (e2e finding — an
// in-flight boot revalidate landed on top of a cleared store and flipped
// the login screen back to the app). Every async edge captures the epoch
// when it starts and discards its result if the epoch moved.
let epoch = 0

/** 401 / logout, LOCAL part: drop every store, the IndexedDB cache and the
 *  in-flight boots. The inFlight clear matters (final review, Important 1): a
 *  boot in flight during the clear is epoch-guarded and loads nothing, so a
 *  re-login ensureLoaded that shared its stale entry would leave the
 *  collection permanently idle. The old runs are harmless — their finally
 *  delete is a no-op on the absent keys (and guarded, see ensureLoaded). */
const clearLocalData = async (): Promise<void> => {
  epoch += 1
  registry.clearAll()
  inFlight.clear()
  debouncedRefetch.cancelAll()
  streamErrorRefetch.cancelAll()
  await clearCached()
}

/**
 * 401 / logout: the local clear plus the cross-tab broadcast (Task 3.5,
 * owner decision 2) — a 401 in one tab must not leave another tab's stores
 * and IndexedDB cache intact on a shared device. The broadcast goes out
 * FIRST: a blocked local delete must not delay the other tabs' clear. The
 * local clear is guaranteed by the finally (final review, Important 1): even
 * if the broadcast throws, the local clear still runs and the broadcast
 * error propagates only after it — a shared device never keeps user data
 * because a broadcast failed. The signature is unchanged for all existing
 * callers.
 */
export const clearAllData = async (): Promise<void> => {
  try {
    broadcastDataClear()
  } finally {
    await clearLocalData()
  }
}

// The module subscribes once: a remote clear (another tab's 401/logout) runs
// the LOCAL clear only — the epoch bump inside it invalidates this tab's
// in-flight boots too. It never re-broadcasts (no ping-pong).
onRemoteDataClear(() => {
  void clearLocalData()
})

/**
 * The one wrapper every client call goes through. A 401 from any call runs
 * clearAllData() (stores + IndexedDB cache) and rethrows — the shell
 * renders the login screen off the cleared store. A 426 hands off to the
 * PWA force-update path (spec §7.3) and rethrows. Everything else rethrows
 * untouched.
 *
 * Offline write refusal (spec §8.6): a non-GET/HEAD call made while offline
 * throws the typed OfflineError BEFORE fetch — nothing is queued, nothing
 * half-applies (Review Focus 3); the caller's optimistic rollback + toast
 * machinery handles it unchanged. Reads (GET/HEAD) still go through:
 * offline read mode keeps reading last-known data.
 */
export const request = async <T>(
  path: string,
  options: ApiOptions = {},
): Promise<T | null> => {
  const method = (options.method ?? 'GET').toUpperCase()
  if (method !== 'GET' && method !== 'HEAD' && !isOnline()) {
    throw new OfflineError(OFFLINE_WRITE_MESSAGE)
  }
  try {
    return await api<T>(path, options)
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) {
      await clearAllData()
    }
    if (error instanceof ApiError && error.status === 426) {
      handleForceUpdate()
    }
    throw error
  }
}

/**
 * Fetch fresh data for a collection, swap it into the store and persist it
 * to the IDB cache. A 401 was already handled by the request wrapper (the
 * store is cleared — nothing more to apply); any other failure goes through
 * applyError: last-known data stays renderable and flagged stale, a
 * dataless collection becomes 'error'.
 */
export const revalidate = async <N extends CollectionName>(
  name: N,
): Promise<void> => {
  const startedEpoch = epoch
  try {
    const fresh = await request<CollectionDataMap[N]>(COLLECTION_PATHS[name])
    // A 401 meanwhile cleared the stores (epoch moved) — drop the response.
    if (startedEpoch !== epoch) return
    if (fresh === null) {
      throw new Error(`GET ${COLLECTION_PATHS[name]} answered 204 with no body`)
    }
    registry.applySnapshot(name, fresh)
    await putCached(name, fresh)
    // Phase-2-ratified defense in depth (kept per controller ruling, Task 3.5
    // review): a 401 may have landed while this write was in flight — the
    // registry was already cleared by it (the epoch moved after our snapshot
    // was applied). Given idb.ts's serialization queue, that 401's own delete
    // is already ordered behind this write, so the final cache state is clear
    // with or without this re-clear. What the re-clear guarantees on top of
    // the queue: the clear LANDS regardless of queue-ordering assumptions —
    // this run does not resolve until a delete queued behind the 401's own
    // has run — and a failed delete is retried. Cost: one extra queued delete.
    if (startedEpoch !== epoch) await clearCached()
  } catch (error) {
    // Covers the 401 case too: the request wrapper already cleared (epoch
    // moved), so there is nothing left to apply an error to.
    if (startedEpoch !== epoch) return
    registry.applyError(name, messageOf(error))
  }
}

/** Revalidates every collection that has been loaded. */
export const revalidateAll = async (): Promise<void> => {
  await Promise.all(
    COLLECTION_NAMES.filter((name) => shouldRefetch(registry.get(name))).map(
      (name) => revalidate(name),
    ),
  )
}

const inFlight = new Map<CollectionName, Promise<void>>()

const boot = async <N extends CollectionName>(name: N): Promise<void> => {
  const startedEpoch = epoch
  // Render the cached snapshot immediately, flagged stale — it is
  // last-known until the revalidate below lands (spec §8.3 boot sequence).
  const cached = await getCached<CollectionDataMap[N]>(name)
  if (startedEpoch !== epoch) return
  if (cached !== null) {
    registry.applySnapshot(name, cached)
    registry.markStale(name)
  }
  await revalidate(name)
}

/**
 * The boot sequence for one collection: IDB cache → render → fetch fresh →
 * swap in → persist back. Idempotent — concurrent calls share one
 * in-flight run, and a collection that already has data or an error is left
 * alone (use revalidate() to force a refresh, e.g. the Retry button).
 */
export const ensureLoaded = <N extends CollectionName>(
  name: N,
): Promise<void> => {
  const existing = inFlight.get(name)
  if (existing !== undefined) return existing
  if (registry.get(name).status !== 'idle') return Promise.resolve()
  const run = boot(name).finally(() => {
    // The parked race guard (Task 3.5): a clearAllData meanwhile dropped the
    // map and a re-login ensureLoaded may have set a NEW run under this
    // name — the stale run's finally must not delete that fresh entry,
    // or a third ensureLoaded would start a duplicate boot.
    if (inFlight.get(name) === run) inFlight.delete(name)
  })
  inFlight.set(name, run)
  return run
}

const debouncedRefetch = createDebouncedRefetch((name) => {
  void revalidate(name)
})

const streamErrorRefetch = createDebouncedRefetch((name) => {
  void revalidate(name)
})

/**
 * An EventSource error — a network drop, a server restart, or a
 * stream-level 401, the one channel that can 401 without passing through
 * request() — revalidates 'me' debounced, so a revoked session reaches the
 * global 401 interceptor and drops to login within one retry interval
 * instead of lingering on cached data. Wired as the subscription's
 * onStreamError; exported for the module-level tests.
 */
export const handleStreamError = (): void => {
  if (
    !shouldRevalidateOnStreamError(
      registry.get('me'),
      navigator.onLine !== false,
    )
  ) {
    return
  }
  streamErrorRefetch.schedule('me')
}

let stopEvents: (() => void) | null = null

/**
 * Turns the SSE subscription on and off with the auth state — the stream
 * needs a session, so it runs only while 'me' is ready. On an event the
 * collection is marked stale and refetched debounced (~300 ms); on
 * visible/online the stream reopens and a full revalidate heals anything
 * missed while it was closed.
 */
export const setEventsActive = (active: boolean): void => {
  if (active) {
    if (stopEvents !== null) return
    stopEvents = subscribeToEvents({
      onEvent: (event) => {
        if (!shouldRefetch(registry.get(event.collection))) return
        registry.markStale(event.collection)
        debouncedRefetch.schedule(event.collection)
      },
      onRevalidate: () => {
        void revalidateAll()
      },
      onStreamError: handleStreamError,
    })
    return
  }
  stopEvents?.()
  stopEvents = null
  debouncedRefetch.cancelAll()
}

/** Refreshes 'me' — the onLoggedIn path and the boot Retry button. */
export const refreshMe = (): Promise<void> => revalidate('me')

/**
 * PATCH /api/me (the theme toggle): applies the response to the store and
 * the cache. Failures — including a 401, which the request wrapper has
 * already turned into a cleared store — rethrow for the caller to roll back.
 */
export const patchMe = async (body: {
  readonly themeMode: string
}): Promise<Me | null> => {
  const startedEpoch = epoch
  const updated = await request<Me>('/api/me', { method: 'PATCH', body })
  // A 401 meanwhile cleared the stores — do not resurrect them.
  if (startedEpoch !== epoch) return updated
  if (updated !== null) {
    registry.applySnapshot('me', updated)
    await putCached('me', updated)
    // Same defense in depth as revalidate: a 401 during the write must not
    // leave a pre-clear snapshot in the cache.
    if (startedEpoch !== epoch) await clearCached()
  }
  return updated
}

/** POST /api/auth/logout, then drop all cached user data (stores + IDB). */
export const logout = async (): Promise<void> => {
  await request('/api/auth/logout', { method: 'POST' })
  await clearAllData()
}

/**
 * Applies a server-returned doc (a POST/PUT/PATCH response) to a
 * collection's store and IDB cache — the post-mutation success path.
 * No-ops when the collection holds no data: fabricating a one-doc
 * snapshot would pass off a partial list as complete; the SSE
 * revalidation heals an unloaded collection instead. Epoch-guarded like
 * every other edge.
 *
 * NoInfer keeps the collection type pinned to the `name` argument — the
 * doc type alone must not widen it (Recipe vs MealPlan vs ShoppingItem).
 */
export const applyDoc = async <N extends ArrayCollectionName>(
  name: N,
  doc: NoInfer<CollectionDataMap[N][number]>,
): Promise<void> => {
  const startedEpoch = epoch
  const data = registry.get<N>(name).data as readonly ArrayDoc[] | null
  if (data === null) return
  // The element-wise transform is typed per doc; the collection type is
  // restored at the registry boundary (store.ts's own get() casts in the
  // other direction — same precedent).
  const next = upsertDoc(data, doc) as CollectionDataMap[N]
  registry.applySnapshot(name, next)
  await putCached(name, next)
  // Defense in depth, as in revalidate/patchMe: a 401 during the cache
  // write must not leave a pre-clear snapshot behind.
  if (startedEpoch !== epoch) await clearCached()
}

/**
 * A mutation with an optimistic transform of one collection
 * (controller-carried item: the optimistic apply/rollback arrives with
 * the screens, on top of the request() mutation path — the 401
 * interception and epoch guard come from there).
 *
 * - `optimistic` (or null when there is nothing to show before the
 *   response, e.g. a create): applied to the store immediately.
 * - `mutation` runs through the caller's request() call and returns the
 *   server's authoritative doc, or null when the endpoint answers 204.
 * - On success the authoritative doc is applied through applyDoc; a null
 *   (204) leaves the optimistic state standing until the SSE revalidation
 *   confirms it.
 * - On failure the pre-mutation data is restored — but only while the
 *   optimistic data is still exactly what the store holds: a fresher
 *   snapshot that landed meanwhile (an SSE revalidate) wins over the
 *   rollback, and a 401 has already cleared the stores (the epoch moved),
 *   leaving nothing to roll back to. The error rethrows for the caller.
 */
export const optimisticMutation = async <N extends ArrayCollectionName>(
  name: N,
  optimistic:
    | ((data: NoInfer<CollectionDataMap[N]>) => NoInfer<CollectionDataMap[N]>)
    | null,
  mutation: () => Promise<NoInfer<CollectionDataMap[N][number]> | null>,
): Promise<NoInfer<CollectionDataMap[N][number]> | null> => {
  const startedEpoch = epoch
  const before = registry.get<N>(name).data
  const applied =
    optimistic !== null && before !== null ? optimistic(before) : null
  if (applied !== null) registry.applySnapshot(name, applied)
  try {
    const doc = await mutation()
    if (startedEpoch !== epoch) return doc
    if (doc !== null) await applyDoc(name, doc)
    return doc
  } catch (error) {
    if (
      startedEpoch === epoch &&
      applied !== null &&
      before !== null &&
      shouldRollback(registry.get<N>(name).data, applied)
    ) {
      registry.applySnapshot(name, before)
    }
    throw error
  }
}
