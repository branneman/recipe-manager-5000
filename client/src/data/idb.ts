import { COLLECTION_NAMES } from './store.ts'
import type { CollectionName } from './store.ts'

// The IndexedDB cache (spec §8.3, brief step 2): one database, one object
// store per collection, each holding a single JSON-serializable snapshot
// under one key. Deliberately thin — no unit test in Node (there is no
// IndexedDB there); verified in the browser end-to-end run and by the
// on-device spike gate.
//
// Review fix (round 1, Critical): every operation runs through a
// module-level queue, in enqueue order, so a clear can never INTERLEAVE
// with a read or write — a clear queued behind a write runs after it, and a
// write queued behind a clear runs after it (that writer re-checks the
// epoch after its write and clears again — see index.ts). clearCached also
// WAITS through onblocked instead of rejecting: a blocked delete now
// completes when the blocking connections close, instead of being rejected
// and swallowed while the in-flight write lands post-clear.
//
// The cache remains best-effort (ratified): when IndexedDB is unavailable
// or blocked (private browsing), reads answer null and writes no-op — the
// same trade-off app.tsx makes for a blocked localStorage. The network
// remains the source of truth; client/src forbids console, so the catches
// are silent by construction.

const DB_NAME = 'rm5k'
const DB_VERSION = 1
/** Every object store holds exactly one record under this key. */
const SNAPSHOT_KEY = 'snapshot'

// The serialization queue. Operations run in enqueue order; a rejected
// operation does not break the chain for the next one, and the caller still
// sees its own operation's outcome.
let queue: Promise<void> = Promise.resolve()

const enqueue = <T>(operation: () => Promise<T>): Promise<T> => {
  const run = queue.then(operation, operation)
  queue = run.then(
    () => undefined,
    () => undefined,
  )
  return run
}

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

const readSnapshot = async <T>(name: CollectionName): Promise<T | null> => {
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
}

const writeSnapshot = async (
  name: CollectionName,
  data: unknown,
): Promise<void> => {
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
}

const deleteDatabase = (): Promise<void> =>
  new Promise((resolve, reject) => {
    const request = indexedDB.deleteDatabase(DB_NAME)
    request.onsuccess = () => {
      resolve()
    }
    request.onerror = () => {
      reject(request.error ?? new Error('IndexedDB delete failed'))
    }
    // Deliberately no onblocked rejection: the request stays pending and
    // the delete completes when the blocking connections close. Our own
    // connections always close promptly (every operation closes its db in a
    // finally); another tab's are short-lived too.
  })

/** The cached snapshot for a collection, or null when there is none. */
export const getCached = async <T>(name: CollectionName): Promise<T | null> => {
  try {
    return await enqueue(() => readSnapshot<T>(name))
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
    await enqueue(() => writeSnapshot(name, data))
  } catch {
    // Best-effort cache (ratified): a failed write costs nothing but the
    // next boot's instant render.
  }
}

/** Drops the whole cache (401 / logout): delete the database. */
export const clearCached = async (): Promise<void> => {
  try {
    await enqueue(deleteDatabase)
  } catch {
    // Best-effort (ratified). The queue plus the writers' post-write epoch
    // re-check in index.ts is what guarantees the clear; this catch only
    // covers a genuinely failing delete (e.g. IndexedDB unavailable).
  }
}
