import type { ThemeMode } from '../theme.ts'
import type { MealPlan, Recipe, ShoppingItem } from '@rm5k/shared/types'

// The pure store logic of the data layer (spec §8.3, brief step 1): one
// state per collection, shaped { status, data, error, stale }, plus the
// registry that holds them and notifies subscribers (the React hooks in
// hooks.ts subscribe through useSyncExternalStore). Everything here is pure
// and tested directly in Node — no DOM, no React, no I/O.
//
// Status meanings:
// - 'idle'    — never loaded (no snapshot, no failed attempt)
// - 'ready'   — a snapshot is in hand (fresh, or last-known when stale)
// - 'error'   — an attempt failed and there is no data to show
//
// `stale` marks data that may be out of date: set by an SSE event or a
// failed revalidate, cleared by the next successful snapshot. Last-known
// data stays renderable through a failed revalidate (offline v1, spec §8.6)
// — applyError only moves to 'error' when there is no data at all.

/** The signed-in user, as GET /api/me returns it (spec §7.3). */
export type Me = {
  readonly id: string
  readonly email: string
  readonly themeMode: ThemeMode | null
}

/** The data each collection holds — the registry's type map. */
export type CollectionDataMap = {
  readonly recipes: Recipe[]
  readonly 'meal-plans': MealPlan[]
  readonly 'shopping-list': ShoppingItem[]
  readonly me: Me
}

export type CollectionName = keyof CollectionDataMap

/** The collections that hold an array of documents with an id. */
export type ArrayCollectionName = 'recipes' | 'meal-plans' | 'shopping-list'

export const COLLECTION_NAMES: readonly CollectionName[] = [
  'recipes',
  'meal-plans',
  'shopping-list',
  'me',
]

/** The collection each API path serves — the fetch edge of the data layer. */
export const COLLECTION_PATHS: Record<CollectionName, string> = {
  recipes: '/api/recipes',
  'meal-plans': '/api/meal-plans',
  'shopping-list': '/api/shopping-list',
  me: '/api/me',
}

/** Guard for untrusted input — SSE event data names a collection. */
export const isCollectionName = (value: unknown): value is CollectionName =>
  typeof value === 'string' &&
  (COLLECTION_NAMES as readonly string[]).includes(value)

export type CollectionStatus = 'idle' | 'ready' | 'error'

export type CollectionState<T> = {
  readonly status: CollectionStatus
  readonly data: T | null
  readonly error: string | null
  readonly stale: boolean
}

export const initialCollectionState = <T>(): CollectionState<T> => ({
  status: 'idle',
  data: null,
  error: null,
  stale: false,
})

/** A fresh snapshot: ready, not stale, no error. */
export const applySnapshot = <T>(
  state: CollectionState<T>,
  data: T,
): CollectionState<T> => ({
  status: 'ready',
  data,
  error: null,
  stale: false,
})

/** Mark the data as possibly out of date (SSE event, failed revalidate). */
export const markStale = <T>(
  state: CollectionState<T>,
): CollectionState<T> => ({
  ...state,
  stale: true,
})

/**
 * Record a failed fetch. With no data the collection becomes 'error';
 * with last-known data it stays 'ready' — renderable, flagged stale, with
 * the error attached (never silently dropped, never blanked).
 */
export const applyError = <T>(
  state: CollectionState<T>,
  error: string,
): CollectionState<T> =>
  state.data === null
    ? { ...state, status: 'error', error }
    : { ...state, error, stale: true }

export type Registry = {
  get<N extends CollectionName>(name: N): CollectionState<CollectionDataMap[N]>
  applySnapshot<N extends CollectionName>(
    name: N,
    data: CollectionDataMap[N],
  ): void
  markStale(name: CollectionName): void
  applyError(name: CollectionName, error: string): void
  clearAll(): void
  subscribe(listener: () => void): () => void
}

/**
 * The per-collection registry: one state per collection, immutable updates,
 * subscribers notified on every change. clearAll() drops every collection
 * (the 401 / logout path) and notifies once.
 */
export const createRegistry = (): Registry => {
  // Pre-initialized so get() always hands out a stored, referentially
  // stable object — useSyncExternalStore re-renders forever on a fresh
  // snapshot each call.
  const states = new Map<CollectionName, CollectionState<unknown>>()
  for (const name of COLLECTION_NAMES) {
    states.set(name, initialCollectionState())
  }
  const listeners = new Set<() => void>()

  const notify = (): void => {
    for (const listener of listeners) listener()
  }

  const current = (name: CollectionName): CollectionState<unknown> => {
    const state = states.get(name)
    if (state === undefined) throw new Error(`unknown collection ${name}`)
    return state
  }

  const set = (name: CollectionName, state: CollectionState<unknown>): void => {
    states.set(name, state)
    notify()
  }

  return {
    get(name) {
      return current(name) as CollectionState<CollectionDataMap[typeof name]>
    },
    applySnapshot(name, data) {
      set(name, applySnapshot(current(name), data))
    },
    markStale(name) {
      set(name, markStale(current(name)))
    },
    applyError(name, error) {
      set(name, applyError(current(name), error))
    },
    clearAll() {
      for (const name of COLLECTION_NAMES) {
        states.set(name, initialCollectionState())
      }
      notify()
    },
    subscribe(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
  }
}
