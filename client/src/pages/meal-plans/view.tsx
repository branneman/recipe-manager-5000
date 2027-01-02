import { useCollection, useDoc } from '../../data/hooks.ts'
import { planDayHeading, recipesGate } from './helpers.ts'
import { MealsTable, RecipesErrorAlert } from './meal-value.tsx'

import { Link } from '../../components/link.tsx'

// The meal-plan view screen (spec §5.3, brief step 3; the legacy
// src/pages/meal-plans/view.jsx is the spec of record): the days listed
// with their date — addDays(startDate, index) through formatDate, UTC-
// midnight maths only so DST cannot shift a date (Review Focus 2) — with
// breakfast/lunch/dinner; free text linkified; a recipe reference renders
// the recipe's name + (Np) + its ingredient texts + a link to /recipe/:id;
// a dangling recipeId renders the muted non-link "(recipe deleted)"
// placeholder. A plan with startDate: null lists its days without dates
// (planDayHeading) — never a crash (carried item).

export const MealPlanView = (props: { readonly id: string }) => {
  const state = useCollection('meal-plans')
  const plan = useDoc('meal-plans', props.id)
  const recipesState = useCollection('recipes')

  if (state.status === 'error') return <p role="alert">{state.error}</p>
  if (state.data === null) return <p className="loading">Loading…</p>
  if (plan === null) {
    return <p role="alert">No meal plan with id {props.id}.</p>
  }
  // The recipes-collection gate (review fix round 1 — fail loudly): a
  // failed load with no cached data is a role=alert error with a Retry,
  // never an eternal "Loading…"; while loading, recipe references render a
  // muted loading hint (see meal-value.tsx).
  const gate = recipesGate(recipesState)
  if (gate.kind === 'error') return <RecipesErrorAlert message={gate.message} />
  const recipes = gate.kind === 'ready' ? gate.recipes : null
  const locale = navigator.language

  return (
    <section>
      <div className="toolbar">
        <Link to="/meal-plans">← Meal plans</Link>
        <h1>{plan.name}</h1>
        <Link to={`/meal-plans/edit/${plan.id}`}>Edit</Link>
      </div>

      {plan.days.length === 0 && (
        <p className="hint">
          This meal plan has no days yet — add some in the edit screen.
        </p>
      )}

      {plan.days.map((day, index) => (
        <div key={day.id} className="day-block">
          <h2>{planDayHeading(plan, index, locale)}</h2>
          <MealsTable day={day} recipes={recipes} ingredients />
        </div>
      ))}
    </section>
  )
}
