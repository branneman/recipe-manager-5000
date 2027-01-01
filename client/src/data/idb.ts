import { COLLECTION_NAMES } from './store.ts'
import type { CollectionName } from './store.ts'

// The IndexedDB cache (spec §8.3, brief step 2): one database, one object
// store per collection, each holding a single JSON-serializable snapshot
// under one key. Deliberately thin — no unit test in Node (there is no
// IndexedDB there); verified in the browser end-to-end run and by the
// on-device spike gate.
//
// The cache is best-effort: when IndexedDB is unavailable or blocked
// (private browsing), reads answer null and writes no-op — the same
// trade-off app.tsx makes for a blocked localStorage. The network remains
// the source of truth; client/src forbids console, so the catch is silent
// by construction and the app keeps working without the cache.

const DB_NAME = 'rm5k'
const DB_VERSION = 1
/** Every object store holds exactly one record under this key. */
const SNAPSHOT_KEY = 'snapshot'

const openDatabase = (): Promise<IDBDatabase> =>
  new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION)
    request.onupgradeneeded = () => {
      const db = request.result
      for (const name of COLLECTION_NAMES) {
        if (!db.objectStoreNames.contains(name)) {
          db.createObjectStore(name)
        }
      }
    }
    request.onsuccess = () => {
      resolve(request.result)
    }
    request.onerror = () => {
      reject(request.error ?? new Error('IndexedDB open failed'))
    }
  })

/** The cached snapshot for a collection, or null when there is none. */
export const getCached = async <T>(name: CollectionName): Promise<T | null> => {
  try {
    const db = await openDatabase()
    try {
      return await new Promise<T | null>((resolve, reject) => {
        const request = db
          .transaction(name, 'readonly')
          .objectStore(name)
          .get(SNAPSHOT_KEY)
        request.onsuccess = () => {
          resolve((request.result as T | undefined) ?? null)
        }
        request.onerror = () => {
          reject(request.error ?? new Error('IndexedDB read failed'))
        }
      })
    } finally {
      db.close()
    }
  } catch {
    return null
  }
}

/** Persists a snapshot back to the cache after a successful fetch. */
export const putCached = async (
  name: CollectionName,
  data: unknown,
): Promise<void> => {
  try {
    const db = await openDatabase()
    try {
      await new Promise<void>((resolve, reject) => {
        const transaction = db.transaction(name, 'readwrite')
        transaction.objectStore(name).put(data, SNAPSHOT_KEY)
        transaction.oncomplete = () => {
          resolve()
        }
        transaction.onerror = () => {
          reject(transaction.error ?? new Error('IndexedDB write failed'))
        }
      })
    } finally {
      db.close()
    }
  } catch {
    // Best-effort cache: a failed write costs nothing but the next boot's
    // instant render.
  }
}

/** Drops the whole cache (401 / logout): delete the database. */
export const clearCached = async (): Promise<void> => {
  try {
    await new Promise<void>((resolve, reject) => {
      const request = indexedDB.deleteDatabase(DB_NAME)
      request.onsuccess = () => {
        resolve()
      }
      request.onerror = () => {
        reject(request.error ?? new Error('IndexedDB delete failed'))
      }
      request.onblocked = () => {
        reject(new Error('IndexedDB delete blocked by an open connection'))
      }
    })
  } catch {
    // Nothing is left open on our side (every operation closes its db), so
    // a blocked delete would mean another tab holds the database open; the
    // stores are cleared regardless, which is what the 401 path needs.
  }
}
