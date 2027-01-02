import { useCollection, useDoc } from '../../data/hooks.ts'
import { optimisticMutation, request } from '../../data/index.ts'
import { useOnline } from '../../online.ts'
import { navigate } from '../../router.ts'
import { showToast } from '../../toast.ts'
import {
  isMeal,
  parseDayParam,
  planDayHeading,
  recipesGate,
  selectRecipes,
  withMealValue,
} from './helpers.ts'
import { RecipesErrorAlert } from './meal-value.tsx'
import type { MealPlan, MealValue } from '@rm5k/shared/types'
import { useState } from 'react'

import { Link } from '../../components/link.tsx'

// The select-recipe page (spec §5.3, brief step 5; the legacy
// src/pages/recipes/select.jsx is the spec of record) at
// /meal-plans/select-recipe/:planId/:day/:meal, where :day is the 0-based
// index into the plan's days array (the legacy URL carried the day number;
// interpretation call, flagged in the task report). Search recipes through
// the shared search (its >2-char gate included — an empty or short query
// matches nothing, legacy behaviour preserved, with the "keep typing"
// hint); pick one → PUT { value: { recipeId } }; the free-text option →
// PUT { value: { text } } (trimmed before sending); clear → PUT {
// value: null }. Each success navigates back to the plan's EDIT screen,
// where the flow started (legacy select.jsx navigates to
// /meal-plans/edit/:id). The PUT runs through the data layer's
// optimisticMutation with helpers.ts's withMealValue transform.

const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error)

export const MealPlanSelectRecipe = (props: {
  readonly planId: string
  readonly day: string
  readonly meal: string
}) => {
  const state = useCollection('meal-plans')
  const plan = useDoc('meal-plans', props.planId)
  const recipesState = useCollection('recipes')
  const [query, setQuery] = useState('')
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  // Offline read mode (Task 3.3): every control that PUTs the meal value
  // (pick, free text, clear) disables while offline; searching stays.
  const online = useOnline()

  if (state.status === 'error') return <p role="alert">{state.error}</p>
  if (state.data === null) return <p className="loading">Loading…</p>
  if (plan === null) {
    return <p role="alert">No meal plan with id {props.planId}.</p>
  }
  // The recipes-collection gate (review fix round 1): the search needs the
  // recipes collection; a failed load with no cached data is surfaced as a
  // role=alert error with a Retry, never silently rendered as an empty
  // result list or an eternal Loading….
  const gate = recipesGate(recipesState)
  if (gate.kind === 'error') return <RecipesErrorAlert message={gate.message} />
  // The route params are untrusted input: validate before using them.
  const dayIndex = parseDayParam(props.day)
  const meal = isMeal(props.meal) ? props.meal : null
  if (dayIndex === null || meal === null) {
    return (
      <p role="alert">
        Invalid select-recipe link: “{props.day}” is not a day number or “
        {props.meal}” is not a meal.
      </p>
    )
  }
  const day = plan.days[dayIndex]
  if (day === undefined) {
    return <p role="alert">This meal plan has no day {dayIndex + 1}.</p>
  }
  const recipes = gate.kind === 'ready' ? gate.recipes : []
  const locale = navigator.language
  const results = selectRecipes(recipes, query)

  const put = async (value: MealValue): Promise<void> => {
    setBusy(true)
    try {
      await optimisticMutation(
        'meal-plans',
        (data) =>
          data.map((each) =>
            each.id === plan.id
              ? withMealValue(each, day.id, meal, value)
              : each,
          ),
        () =>
          request<MealPlan>(
            `/api/meal-plans/${plan.id}/days/${day.id}/${meal}`,
            { method: 'PUT', body: { value } },
          ),
      )
      // Back to the plan's edit screen, where the flow started (the legacy
      // select.jsx navigates to /meal-plans/edit/:id).
      navigate(`/meal-plans/edit/${plan.id}`)
    } catch (error) {
      showToast(`Couldn’t save the meal: ${messageOf(error)}`)
    } finally {
      setBusy(false)
    }
  }

  const setFreeText = (): void => {
    // The client trims before sending; an empty-after-trim text is not
    // sent at all (the server would reject it — the button stays disabled).
    const trimmed = text.trim()
    if (trimmed === '') return
    void put({ text: trimmed })
  }

  return (
    <section>
      <div className="toolbar">
        <Link to={`/meal-plans/edit/${plan.id}`}>← Cancel</Link>
        <h1>Select recipe</h1>
      </div>

      <p>
        For {plan.name}, {planDayHeading(plan, dayIndex, locale)}, {meal}
      </p>

      <div className="field">
        <label htmlFor="select-recipe-search">Search</label>
        <input
          id="select-recipe-search"
          value={query}
          placeholder="Search…"
          autoFocus
          onChange={(event) => setQuery(event.target.value)}
        />
        {query.length >= 1 && query.length <= 2 && (
          <p className="hint">Keep typing — search starts at 3 characters.</p>
        )}
      </div>

      {query.length > 2 && results.length === 0 && (
        <p className="hint">No recipes match.</p>
      )}

      <ul className="select-recipe-results">
        {results.map((recipe) => (
          <li key={recipe.id}>
            <Link to={`/recipe/${recipe.id}`}>{recipe.name}</Link>
            <button
              type="button"
              aria-label={`Select ${recipe.name}`}
              onClick={() => {
                void put({ recipeId: recipe.id })
              }}
              disabled={busy || !online}
            >
              Select
            </button>
          </li>
        ))}
      </ul>

      <div className="field">
        <label htmlFor="select-recipe-text">Free text</label>
        <input
          id="select-recipe-text"
          value={text}
          onChange={(event) => setText(event.target.value)}
        />
      </div>
      <div className="toolbar">
        <button
          type="button"
          onClick={setFreeText}
          disabled={busy || !online || text.trim() === ''}
        >
          Set free text
        </button>
        {day[meal] !== null && (
          <button
            type="button"
            onClick={() => {
              void put(null)
            }}
            disabled={busy || !online}
          >
            Clear
          </button>
        )}
      </div>
    </section>
  )
}
