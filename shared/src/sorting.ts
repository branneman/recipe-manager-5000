// Port of src/util/sorting.js — the legacy code is the behaviour spec of
// record. Only the non-date functions live here; current-meal-plan detection
// moved to dates.ts (isCurrentPlan, spec §8.3 calendar-date maths).

/** Legacy shopping-list entry shape (RTDB: id/order/created may be missing). */
export interface ShoppingListEntry {
  id?: string
  order?: number
  created?: number
}

/**
 * Port of ramda's ascend: `aa < bb ? -1 : aa > bb ? 1 : 0`. In JS any
 * relational comparison against undefined is false both ways, so a pair
 * involving undefined compares equal (0) — preserved exactly.
 */
const compareAscending = (
  a: number | undefined,
  b: number | undefined,
): number => {
  if (a === undefined || b === undefined) return 0
  return a < b ? -1 : a > b ? 1 : 0
}

/**
 * Port of activeSortedShoppingList: drop entries without an id, uniq by id
 * (first occurrence wins), fill a missing order with the ORIGINAL list length
 * (legacy quirk, preserved), sort by (order, created) with a stable sort, then
 * renumber orders 1..n.
 */
export const activeSortedShoppingList = <T extends ShoppingListEntry>(
  xs: readonly T[],
): T[] => {
  const total = xs.length
  const seen = new Set<string>()
  const unique: T[] = []
  for (const x of xs) {
    if (x.id === undefined || seen.has(x.id)) continue
    seen.add(x.id)
    unique.push(Number.isInteger(x.order) ? x : { ...x, order: total })
  }

  const sorted = unique.slice().sort((a, b) => {
    const byOrder = compareAscending(a.order, b.order)
    return byOrder !== 0 ? byOrder : compareAscending(a.created, b.created)
  })

  return sorted.map((x, i) => ({ ...x, order: i + 1 }))
}

/**
 * Port of activeSortedRecipes: uniq by id (first occurrence wins), then sort
 * by name. Legacy sortBy(prop('name')) compares with plain JS string
 * ordering (code units), NOT localeCompare — unlike allTags in tags.ts, which
 * does use localeCompare. The difference is preserved, not "fixed".
 */
export const sortRecipes = <T extends { id: string; name: string }>(
  recipes: readonly T[],
): T[] => {
  const seen = new Set<string>()
  const unique: T[] = []
  for (const recipe of recipes) {
    if (seen.has(recipe.id)) continue
    seen.add(recipe.id)
    unique.push(recipe)
  }
  return unique
    .slice()
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
}

/** Port of the private normalise helper in src/util/sorting.js. */
const normalise = (s: string): string =>
  s
    .toLowerCase()
    .normalize('NFKD')
    .replace(/\p{Diacritic}/gu, '')

/**
 * Port of search. Legacy quirks preserved exactly: queries of two characters
 * or fewer match nothing; the name is normalised on both sides but the tags
 * are NOT normalised (only the query is); a string `tags` matches as a
 * substring while an array `tags` matches an exact element.
 */
export const search = <T extends { name?: string; tags?: string | string[] }>(
  recipes: readonly T[],
  q: string,
): T[] => {
  if (q.length <= 2) return []

  const nq = normalise(q)
  return recipes.filter((recipe) => {
    if (recipe.name && normalise(recipe.name).includes(nq)) return true
    const tags = recipe.tags
    if (tags) {
      if (typeof tags === 'string') {
        if (tags.includes(nq)) return true
      } else if (tags.includes(nq)) return true
    }
    return false
  })
}
