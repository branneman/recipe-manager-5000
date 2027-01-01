// Port of allTags from src/pages/recipes/index.jsx — the legacy code is the
// behaviour spec of record.

/** Minimal recipe shape allTags needs; the domain Recipe satisfies it. */
export interface RecipeWithTags {
  tags?: readonly (string | undefined)[] | undefined
}

/**
 * Port of the legacy ramda pipe:
 * map(prop('tags')) → flatten (one level) → filter ≠ undefined → map(trim) →
 * uniq → filter ≠ '' → sort((a, b) => a.localeCompare(b)).
 *
 * Note the sort is localeCompare — unlike sortRecipes in sorting.ts, which
 * uses plain JS string ordering. The difference is legacy behaviour and is
 * preserved, not "fixed".
 */
export const allTags = (recipes: readonly RecipeWithTags[]): string[] => {
  const flattened: (string | undefined)[] = []
  for (const recipe of recipes) {
    if (recipe.tags === undefined) flattened.push(undefined)
    else flattened.push(...recipe.tags)
  }

  const trimmed = flattened
    .filter((s): s is string => s !== undefined)
    .map((s) => s.trim())
  const unique = [...new Set(trimmed)]

  return unique.filter((s) => s !== '').sort((a, b) => a.localeCompare(b))
}
