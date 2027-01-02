import { useCollection } from '../../data/hooks.ts'
import { optimisticMutation, request } from '../../data/index.ts'
import { removeDocs } from '../../data/optimistic.ts'
import { useOnline } from '../../online.ts'
import { navigate } from '../../router.ts'
import { showToast } from '../../toast.ts'
import {
  filterRecipes,
  loadRecipesListUiState,
  pruneSelected,
  saveRecipesListUiState,
} from './helpers.ts'
import type { RecipesListUiState } from './helpers.ts'
import { sortRecipes } from '@rm5k/shared/sorting'
import { allTags } from '@rm5k/shared/tags'
import type { Recipe } from '@rm5k/shared/types'
import { useEffect, useState } from 'react'

import { AddDialog } from '../../components/add-dialog.tsx'
import { ConfirmDialog } from '../../components/confirm-dialog.tsx'
import { Link } from '../../components/link.tsx'

// The recipes list screen (spec §5.3, brief step 1; the legacy
// src/pages/recipes/index.jsx + RecipeTable/RecipeToolbar are the spec of
// record): sorted by name, tag filter from allTags, search through the
// shared search (its >2-char gate included), multi-select with select-all,
// bulk delete behind a confirm dialog, and the add dialog (name only) →
// POST → the new recipe's edit screen (the legacy add flow lands on EDIT,
// where the ingredients are added). The UI state (selection, filters,
// search open, query) persists in sessionStorage through the pure
// load/save helpers. Mutations run through the data layer's
// optimisticMutation (optimistic apply + rollback + the global 401 path).

const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error)

export const RecipeList = () => {
  const state = useCollection('recipes')
  const [ui, setUi] = useState<RecipesListUiState>(() =>
    loadRecipesListUiState(sessionStorage),
  )
  const [addOpen, setAddOpen] = useState(false)
  const [confirmOpen, setConfirmOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  // Offline read mode (Task 3.3): the mutating controls disable while
  // offline; the data layer's pre-fetch refusal backstops any race.
  const online = useOnline()

  useEffect(() => {
    saveRecipesListUiState(sessionStorage, ui)
  }, [ui])

  const patch = (part: Partial<RecipesListUiState>): void =>
    setUi((current) => ({ ...current, ...part }))

  if (state.status === 'error') return <p role="alert">{state.error}</p>
  const recipes = state.data
  if (recipes === null) return <p className="loading">Loading…</p>

  const sorted = sortRecipes(recipes)
  const selected = pruneSelected(ui.selected, recipes)
  const visible = filterRecipes(sorted, ui.filters, ui.query)
  const tags = allTags(sorted)

  const toggleSelected = (id: string): void =>
    patch({
      selected: selected.includes(id)
        ? selected.filter((each) => each !== id)
        : [...selected, id],
    })

  const toggleFilter = (tag: string): void =>
    patch({
      filters: ui.filters.includes(tag)
        ? ui.filters.filter((each) => each !== tag)
        : [...ui.filters, tag],
    })

  const add = async (name: string): Promise<void> => {
    setAddOpen(false)
    setBusy(true)
    try {
      const created = await optimisticMutation('recipes', null, () =>
        request<Recipe>('/api/recipes', { method: 'POST', body: { name } }),
      )
      if (created !== null) navigate(`/recipe/edit/${created.id}`)
    } catch (error) {
      showToast(`Couldn’t add the recipe: ${messageOf(error)}`)
    } finally {
      setBusy(false)
    }
  }

  const remove = async (): Promise<void> => {
    setConfirmOpen(false)
    const ids = selected
    setBusy(true)
    try {
      await optimisticMutation(
        'recipes',
        (data) => removeDocs(data, ids),
        () =>
          request<null>('/api/recipes/delete', {
            method: 'POST',
            body: { ids },
          }),
      )
      patch({ selected: [] })
    } catch (error) {
      showToast(`Couldn’t delete: ${messageOf(error)}`)
    } finally {
      setBusy(false)
    }
  }

  return (
    <section>
      <div className="toolbar">
        {selected.length === 0 ? (
          <>
            <h1>Recipes</h1>
            <button
              type="button"
              onClick={() => setAddOpen(true)}
              disabled={busy || !online}
            >
              Add recipe
            </button>
            <button
              type="button"
              aria-pressed={ui.filtersOpen}
              onClick={() => patch({ filtersOpen: !ui.filtersOpen })}
            >
              Filter
            </button>
            <button
              type="button"
              aria-pressed={ui.searchOpen}
              onClick={() => patch({ searchOpen: !ui.searchOpen })}
            >
              Search
            </button>
          </>
        ) : (
          <>
            <h1>{selected.length} selected</h1>
            <button
              type="button"
              onClick={() => setConfirmOpen(true)}
              disabled={busy || !online}
            >
              Delete
            </button>
          </>
        )}
      </div>

      <AddDialog
        open={addOpen}
        title="Add recipe"
        onSubmit={(name) => {
          void add(name)
        }}
        onCancel={() => setAddOpen(false)}
      />

      <ConfirmDialog
        open={confirmOpen}
        title="Delete recipes?"
        confirmText="Delete"
        onConfirm={() => {
          void remove()
        }}
        onCancel={() => setConfirmOpen(false)}
      >
        <p>The following recipes will be deleted:</p>
        <ul>
          {selected.map((id) => (
            <li key={id}>{recipes.find((r) => r.id === id)?.name ?? id}</li>
          ))}
        </ul>
      </ConfirmDialog>

      {ui.filtersOpen && (
        <div className="chips" aria-label="Tag filters">
          {tags.map((tag) => (
            <button
              key={tag}
              type="button"
              className="chip"
              aria-pressed={ui.filters.includes(tag)}
              onClick={() => toggleFilter(tag)}
            >
              {tag}
            </button>
          ))}
        </div>
      )}

      {ui.searchOpen && (
        <div className="field">
          <label htmlFor="recipe-search">Search</label>
          <input
            id="recipe-search"
            value={ui.query}
            placeholder="Search…"
            autoFocus
            onChange={(event) => patch({ query: event.target.value })}
          />
          {ui.query.length >= 1 && ui.query.length <= 2 && (
            <p className="hint">Keep typing — search starts at 3 characters.</p>
          )}
        </div>
      )}

      <table className="recipes">
        <thead>
          <tr>
            <th className="select">
              <label className="checkbox">
                <input
                  type="checkbox"
                  aria-label="Select all"
                  checked={
                    visible.length > 0 &&
                    visible.every((recipe) => selected.includes(recipe.id))
                  }
                  onChange={(event) =>
                    patch({
                      selected: event.target.checked
                        ? visible.map((recipe) => recipe.id)
                        : [],
                    })
                  }
                />
              </label>
            </th>
            <th>Name</th>
            <th>Time</th>
          </tr>
        </thead>
        <tbody>
          {visible.map((recipe) => (
            <tr key={recipe.id}>
              <td className="select">
                <label className="checkbox">
                  <input
                    type="checkbox"
                    aria-label={`Select ${recipe.name}`}
                    checked={selected.includes(recipe.id)}
                    onChange={() => toggleSelected(recipe.id)}
                  />
                </label>
              </td>
              <td>
                <Link to={`/recipe/${recipe.id}`}>
                  {recipe.name}
                  {recipe.persons !== null && ` (${recipe.persons}p)`}
                </Link>
              </td>
              <td>{recipe.timeMinutes}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {visible.length === 0 && <p className="hint">No recipes match.</p>}
    </section>
  )
}
