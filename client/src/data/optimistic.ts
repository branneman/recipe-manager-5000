// The pure collection transforms behind the data layer's optimistic
// mutations (controller-carried item: the optimistic apply/rollback
// arrives with the screens, on top of the request() mutation path). The
// wrapper itself lives in index.ts — it owns the registry, the epoch
// guard and the IDB cache; these functions are the pure decision logic,
// tested directly in Node.

/** Replaces the doc with the same id in place; an absent id returns a copy of the data. */
export const replaceDoc = <T extends { readonly id: string }>(
  data: readonly T[],
  doc: T,
): T[] => {
  const index = data.findIndex((existing) => existing.id === doc.id)
  if (index === -1) return [...data]
  const next = data.slice()
  next[index] = doc
  return next
}

/** Replaces the doc with the same id in place, or appends it when absent. */
export const upsertDoc = <T extends { readonly id: string }>(
  data: readonly T[],
  doc: T,
): T[] => {
  const index = data.findIndex((existing) => existing.id === doc.id)
  if (index === -1) return [...data, doc]
  const next = data.slice()
  next[index] = doc
  return next
}

/** Removes every doc whose id is listed. */
export const removeDocs = <T extends { readonly id: string }>(
  data: readonly T[],
  ids: readonly string[],
): T[] => {
  const dropped = new Set(ids)
  return data.filter((doc) => !dropped.has(doc.id))
}

/**
 * The rollback guard: roll back only while the optimistically applied
 * data is still exactly what the store holds — a fresher snapshot that
 * landed meanwhile (an SSE revalidate) wins over the rollback, and a
 * cleared store (401) has nothing to roll back to.
 */
export const shouldRollback = (current: unknown, applied: unknown): boolean =>
  current === applied
