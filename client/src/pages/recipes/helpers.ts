import { ApiError } from '../../api.ts'
import type { FieldError } from '../../api.ts'
import { search } from '@rm5k/shared/sorting'
import type { IngredientLine } from '@rm5k/shared/types'

// The recipes screens' pure logic (brief step 1-3): the edit form's
// mergeLines, the list screen's sessionStorage UI state (load/save with
// per-field validation), the tag-filter + search composition, and the
// save-error decision behind the 412 "changed elsewhere" flow (Review
// Focus 3). Everything here is pure and tested directly in Node — the
// screens are the thin I/O edges over these functions.

/** One line as the edit form holds it: id + text, no enabled yet. */
export type EditableLine = {
  readonly id: string
  readonly text: string
}

/**
 * Merges the edit form's lines back into full IngredientLines: a line
 * whose id survives the edit keeps its `enabled` state (spec §5.3 —
 * "keep each line's enabled state when its id survives the edit"); a new
 * id starts enabled. Text is trimmed (the client trims before sending)
 * and lines empty after trimming are dropped — the server rejects empty
 * line text, and a blank line adds nothing.
 */
export const mergeLines = (
  original: readonly IngredientLine[],
  edited: readonly EditableLine[],
): IngredientLine[] =>
  edited
    .map((line) => ({
      id: line.id,
      text: line.text.trim(),
      enabled:
        original.find((existing) => existing.id === line.id)?.enabled ?? true,
    }))
    .filter((line) => line.text !== '')

/** The list screen's persisted UI state (spec §5.3: persists in sessionStorage). */
export type RecipesListUiState = {
  readonly selected: readonly string[]
  readonly filters: readonly string[]
  readonly filtersOpen: boolean
  readonly searchOpen: boolean
  readonly query: string
}

export const RECIPES_LIST_UI_KEY = 'rm5k.recipes-list'

export const defaultRecipesListUiState = (): RecipesListUiState => ({
  selected: [],
  filters: [],
  filtersOpen: false,
  searchOpen: false,
  query: '',
})

const isStringArray = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((entry) => typeof entry === 'string')

/**
 * Loads the list UI state from sessionStorage, validating every field:
 * untrusted input (a stale, hand-edited or corrupt value) falls back to
 * the default per field and never throws — a blocked storage (private
 * browsing) reads as empty, the same trade-off the shell makes for
 * localStorage.
 */
export const loadRecipesListUiState = (
  storage: Pick<Storage, 'getItem'>,
): RecipesListUiState => {
  const defaults = defaultRecipesListUiState()
  let raw: string | null
  try {
    raw = storage.getItem(RECIPES_LIST_UI_KEY)
  } catch {
    return defaults
  }
  if (raw === null) return defaults
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return defaults
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return defaults
  }
  const record = parsed as Record<string, unknown>
  return {
    selected: isStringArray(record.selected)
      ? record.selected
      : defaults.selected,
    filters: isStringArray(record.filters) ? record.filters : defaults.filters,
    filtersOpen:
      typeof record.filtersOpen === 'boolean'
        ? record.filtersOpen
        : defaults.filtersOpen,
    searchOpen:
      typeof record.searchOpen === 'boolean'
        ? record.searchOpen
        : defaults.searchOpen,
    query: typeof record.query === 'string' ? record.query : defaults.query,
  }
}

/**
 * Persists the list UI state. A blocked storage (private browsing) must
 * not break the screen — the state simply does not persist, the same
 * trade-off app.tsx makes for the theme.
 */
export const saveRecipesListUiState = (
  storage: Pick<Storage, 'setItem'>,
  state: RecipesListUiState,
): void => {
  try {
    storage.setItem(RECIPES_LIST_UI_KEY, JSON.stringify(state))
  } catch {
    // Storage blocked: the state still applies for this session.
  }
}

/** Selection entries whose recipe no longer exists are dropped. */
export const pruneSelected = (
  selected: readonly string[],
  recipes: readonly { readonly id: string }[],
): string[] => {
  const ids = new Set(recipes.map((recipe) => recipe.id))
  return selected.filter((id) => ids.has(id))
}

/**
 * The list screen's filtering, ported from the legacy
 * filterSearchRecipesOnTags: the tag filter keeps recipes matching ANY
 * active tag, then the search runs over what survives. The >2-char gate
 * lives inside the shared search itself — a 1-2 char query matches
 * nothing (legacy behaviour, preserved).
 */
export const filterRecipes = <
  T extends { readonly name: string; readonly tags: string[] },
>(
  recipes: readonly T[],
  filters: readonly string[],
  query: string,
): T[] => {
  let results: readonly T[] = recipes
  if (filters.length > 0) {
    results = results.filter((recipe) =>
      recipe.tags.some((tag) => filters.includes(tag)),
    )
  }
  if (query !== '') return search(results, query)
  return [...results]
}

/** The edit screen's save-error decision (Review Focus 3). */
export type SaveErrorDecision =
  | { readonly kind: 'stale' }
  | { readonly kind: 'validation'; readonly fields: readonly FieldError[] }
  | { readonly kind: 'failed'; readonly message: string }

/**
 * Classifies a failed save. A 412 means the recipe changed elsewhere since
 * the form loaded — the screen surfaces a "changed elsewhere" state
 * offering refetch + re-apply, never a silent overwrite. A 400 carries
 * field errors to show. Anything else is a plain failure message.
 */
export const decideSaveError = (error: unknown): SaveErrorDecision => {
  if (error instanceof ApiError) {
    if (error.status === 412) return { kind: 'stale' }
    if (error.status === 400 && error.fields !== undefined) {
      return { kind: 'validation', fields: error.fields }
    }
    return { kind: 'failed', message: error.message }
  }
  return {
    kind: 'failed',
    message: error instanceof Error ? error.message : String(error),
  }
}
