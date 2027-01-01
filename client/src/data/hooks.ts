import { ensureLoaded, registry } from './index.ts'
import type {
  CollectionDataMap,
  CollectionName,
  CollectionState,
} from './store.ts'
import { useEffect, useSyncExternalStore } from 'react'

// The React face of the data layer (spec §8.3, brief step 3): useCollection
// (name) / useDoc(name, id) over the per-collection registry states.
// useSyncExternalStore keeps every consumer on the single source of truth;
// a collection's first subscription kicks off its boot sequence (IDB cache
// → render immediately → revalidate → persist back).

const subscribe = (onStoreChange: () => void): (() => void) =>
  registry.subscribe(onStoreChange)

export const useCollection = <N extends CollectionName>(
  name: N,
): CollectionState<CollectionDataMap[N]> => {
  const state = useSyncExternalStore(subscribe, () => registry.get(name))
  useEffect(() => {
    void ensureLoaded(name)
  }, [name])
  return state
}

/** The collections that hold an array of documents with an id. */
export type ArrayCollectionName = 'recipes' | 'meal-plans' | 'shopping-list'

/** One document out of a collection, or null while it is not loaded. */
export const useDoc = <N extends ArrayCollectionName>(
  name: N,
  id: string,
): CollectionDataMap[N][number] | null => {
  const state = useCollection(name)
  const data: readonly { readonly id: string }[] | null = state.data
  if (data === null) return null
  return (
    (data.find((doc) => doc.id === id) as
      | CollectionDataMap[N][number]
      | undefined) ?? null
  )
}
