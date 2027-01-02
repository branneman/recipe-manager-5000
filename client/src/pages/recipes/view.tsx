import { useCollection, useDoc } from '../../data/hooks.ts'
import { optimisticMutation, request } from '../../data/index.ts'
import { replaceDoc } from '../../data/optimistic.ts'
import { useOnline } from '../../online.ts'
import { showToast } from '../../toast.ts'
import type { IngredientLine, Recipe, ShoppingItem } from '@rm5k/shared/types'
import { useState } from 'react'

import { Link } from '../../components/link.tsx'
import { Linkified } from '../../components/linkified.tsx'

// The recipe view screen (spec §5.3, brief step 2; the legacy
// src/pages/recipes/view.jsx is the spec of record): persons/time/tag
// chips, ingredients and steps whose enabled toggle persists through
// PATCH /api/recipes/:id/ingredients|steps/:lineId (optimistic + rollback
// through the data layer), "add enabled ingredients to shopping list"
// through POST /api/shopping-list/from-recipe/:id with a toast, and notes
// / source linkified through the shared linkifySplit.

const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error)

export const RecipeView = (props: { readonly id: string }) => {
  const state = useCollection('recipes')
  const recipe = useDoc('recipes', props.id)
  const [busy, setBusy] = useState(false)
  // Offline read mode (Task 3.3): the enabled toggles and the
  // add-to-shopping-list button disable while offline.
  const online = useOnline()

  if (state.status === 'error') return <p role="alert">{state.error}</p>
  if (state.data === null) return <p className="loading">Loading…</p>
  if (recipe === null) {
    return <p role="alert">No recipe with id {props.id}.</p>
  }

  const toggleLine = async (
    field: 'ingredients' | 'steps',
    line: IngredientLine,
  ): Promise<void> => {
    const enabled = !line.enabled
    const optimistic: Recipe = {
      ...recipe,
      [field]: recipe[field].map((each) =>
        each.id === line.id ? { ...each, enabled } : each,
      ),
    }
    try {
      await optimisticMutation(
        'recipes',
        (data) => replaceDoc(data, optimistic),
        () =>
          request<Recipe>(`/api/recipes/${recipe.id}/${field}/${line.id}`, {
            method: 'PATCH',
            body: { enabled },
          }),
      )
    } catch (error) {
      showToast(`Couldn’t save the change: ${messageOf(error)}`)
    }
  }

  const addToShoppingList = async (): Promise<void> => {
    setBusy(true)
    try {
      const added = await request<ShoppingItem[]>(
        `/api/shopping-list/from-recipe/${recipe.id}`,
        { method: 'POST' },
      )
      showToast(
        added !== null && added.length > 0
          ? `Added ${added.length} ingredient${added.length === 1 ? '' : 's'} to the shopping list`
          : 'No enabled ingredients to add',
      )
    } catch (error) {
      showToast(`Couldn’t add to the shopping list: ${messageOf(error)}`)
    } finally {
      setBusy(false)
    }
  }

  return (
    <section>
      <div className="toolbar">
        <Link to="/recipes">← Recipes</Link>
        <h1>{recipe.name}</h1>
        <Link to={`/recipe/edit/${recipe.id}`}>Edit</Link>
      </div>

      {(recipe.persons !== null ||
        recipe.timeMinutes !== null ||
        recipe.tags.length > 0) && (
        <div className="chips">
          {recipe.persons !== null && (
            <span className="chip">{recipe.persons}p</span>
          )}
          {recipe.timeMinutes !== null && (
            <span className="chip">{recipe.timeMinutes} min</span>
          )}
          {recipe.tags.map((tag) => (
            <span key={tag} className="chip">
              {tag}
            </span>
          ))}
        </div>
      )}

      {recipe.ingredients.length > 0 && (
        <>
          <div className="toolbar">
            <h2>Ingredients</h2>
            <button
              type="button"
              onClick={() => {
                void addToShoppingList()
              }}
              disabled={busy || !online}
            >
              Add enabled to shopping list
            </button>
          </div>
          <ul className="lines">
            {recipe.ingredients.map((line) => (
              <li key={line.id}>
                <button
                  type="button"
                  className="line"
                  aria-pressed={line.enabled}
                  disabled={!online}
                  onClick={() => {
                    void toggleLine('ingredients', line)
                  }}
                >
                  {line.text}
                </button>
              </li>
            ))}
          </ul>
        </>
      )}

      {recipe.steps.length > 0 && (
        <>
          <h2>Steps</h2>
          <ol className="lines">
            {recipe.steps.map((line) => (
              <li key={line.id}>
                <button
                  type="button"
                  className="line"
                  aria-pressed={line.enabled}
                  disabled={!online}
                  onClick={() => {
                    void toggleLine('steps', line)
                  }}
                >
                  {line.text}
                </button>
              </li>
            ))}
          </ol>
        </>
      )}

      {recipe.notes !== null && (
        <>
          <h2>Notes</h2>
          <p className="prewrap">
            <Linkified text={recipe.notes} />
          </p>
        </>
      )}

      {recipe.source !== null && (
        <>
          <h2>Source</h2>
          <p className="prewrap">
            <Linkified text={recipe.source} />
          </p>
        </>
      )}
    </section>
  )
}
