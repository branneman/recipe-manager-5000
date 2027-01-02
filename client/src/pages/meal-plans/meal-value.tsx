import { revalidate } from '../../data/index.ts'
import { MEALS, resolveMealValue } from './helpers.ts'
import { capitalise } from '@rm5k/shared/string'
import type { Day, MealValue, Recipe } from '@rm5k/shared/types'

import { Link } from '../../components/link.tsx'
import { Linkified } from '../../components/linkified.tsx'

// The meal-slot rendering shared by the meal-plan list (today's meals) and
// view (every day) screens (brief steps 2-3; the legacy RecipeMeal +
// RecipeMention of src/components/recipes/ are the spec of record), plus
// the recipes-collection error state shared by all four meal-plan screens
// (review fix round 1). Kept in its own module because several screens
// render it; the pure decisions live in helpers.ts (resolveMealValue,
// recipesGate).

/**
 * The recipes-collection error state (review fix round 1 — fail loudly): a
 * failed recipes load with NO cached data is surfaced as a role=alert error
 * with a Retry through the data layer's revalidate path, never an eternal
 * "Loading…". Rendered by the list, view, edit and select-recipe screens
 * when helpers.ts's recipesGate returns kind 'error'.
 */
export const RecipesErrorAlert = (props: { readonly message: string }) => (
  <section>
    <p role="alert">Couldn’t load recipes: {props.message}</p>
    <button
      type="button"
      onClick={() => {
        void revalidate('recipes')
      }}
    >
      Retry
    </button>
  </section>
)

/**
 * One meal slot: free text linkified; a recipe reference as the recipe's
 * name + (Np) + optional ingredient texts, linked to /recipe/:id; a
 * dangling recipeId (the recipe is not in the store — the API does not
 * check recipeIds and legacy data carries them) as a muted non-link
 * "(recipe deleted)" placeholder (plan-author call, flagged for owner
 * review); null renders nothing.
 *
 * `recipes` is null only while the recipes collection is still loading
 * (helpers.ts's recipesGate returns 'loading'): a recipeId cannot be
 * resolved then, and rendering the dangling placeholder would falsely
 * claim the recipe was deleted (the legacy RecipeMention showed a
 * skeleton while loading) — a muted loading hint shows instead. A failed
 * load with no cached data never reaches this component: the screens
 * render RecipesErrorAlert first (review fix round 1).
 */
export const MealValueView = (props: {
  readonly value: MealValue
  readonly recipes: readonly Recipe[] | null
  readonly ingredients?: boolean
}) => {
  if (
    props.recipes === null &&
    props.value !== null &&
    'recipeId' in props.value
  ) {
    return <span className="muted">Loading…</span>
  }
  const resolved = resolveMealValue(props.value, props.recipes ?? [])
  switch (resolved.kind) {
    case 'empty':
      return null
    case 'text':
      return (
        <span className="prewrap">
          <Linkified text={resolved.text} />
        </span>
      )
    case 'deleted':
      return <span className="muted">(recipe deleted)</span>
    case 'recipe': {
      const recipe = resolved.recipe
      return (
        <span className="meal-value">
          <Link to={`/recipe/${recipe.id}`}>
            {recipe.name}
            {recipe.persons ? ` (${recipe.persons}p)` : null}
          </Link>
          {props.ingredients === true && recipe.ingredients.length > 0 && (
            <span className="muted meal-ingredients">
              {recipe.ingredients
                .map((line) => line.text)
                .filter(Boolean)
                .join(', ')}
            </span>
          )}
        </span>
      )
    }
  }
}

/**
 * A day's breakfast/lunch/dinner as a small table — only the slots with a
 * value get a row (legacy view.jsx renders `day[meal] && …`).
 */
export const MealsTable = (props: {
  readonly day: Day
  readonly recipes: readonly Recipe[] | null
  readonly ingredients?: boolean
}) => (
  <table className="meal-table">
    <tbody>
      {MEALS.map((meal) => {
        const value = props.day[meal]
        if (value === null) return null
        return (
          <tr key={meal}>
            <td className="meal-label">{capitalise(meal)}:</td>
            <td>
              <MealValueView
                value={value}
                recipes={props.recipes}
                ingredients={props.ingredients}
              />
            </td>
          </tr>
        )
      })}
    </tbody>
  </table>
)
