import {
  addDays,
  dayIndex,
  formatDate,
  isCurrentPlan,
} from '@rm5k/shared/dates'
import { search, sortRecipes } from '@rm5k/shared/sorting'
import type { Day, MealPlan, MealValue, Recipe } from '@rm5k/shared/types'

// The meal-plan screens' pure logic (brief steps 2-5): the list screen's
// current-first split and today's day, the meal-value resolution behind the
// view screen's rendering (including the dangling-recipeId placeholder), the
// optimistic transforms behind the edit screen's mutations, the select-recipe
// route-param guards and search composition, and the day heading shared by
// the view, edit and confirm-dialog renderings. Everything here is pure and
// tested directly in Node — the screens are the thin I/O edges over these
// functions.

/** The three meal slots of spec §7.2, in display order. */
export const MEALS = ['breakfast', 'lunch', 'dinner'] as const

export type Meal = (typeof MEALS)[number]

/** Guard for the :meal route param (untrusted input). */
export const isMeal = (value: string | undefined): value is Meal =>
  value !== undefined && (MEALS as readonly string[]).includes(value)

/**
 * The list screen's split (brief step 2; the legacy
 * getCurrentMealPlans + activeSortedMealPlans of src/util/sorting.js are
 * the spec of record): current plans first — today within start ..
 * start + days − 1 through isCurrentPlan — then the rest. Both groups are
 * sorted by name: the phase-1 API returns the plans unordered (the client
 * sorts, per server/src/db/queries.ts), so a deterministic name order
 * replaces the legacy RTDB list order. A null-startDate plan is never
 * current (isCurrentPlan) and lands in the rest, where the screen renders
 * it without dates — never a crash (carried item).
 */
export const splitMealPlans = (
  plans: readonly MealPlan[],
  today: string,
): { current: MealPlan[]; rest: MealPlan[] } => {
  const current: MealPlan[] = []
  const rest: MealPlan[] = []
  for (const p of plans) {
    ;(isCurrentPlan(p, today) ? current : rest).push(p)
  }
  // sortRecipes is generic over {id, name}: same code-unit name order the
  // recipes list uses, and it dedupes by id like the legacy uniqBy.
  return { current: sortRecipes(current), rest: sortRecipes(rest) }
}

/**
 * Today's day of a current plan — the day at dayIndex(startDate, today)
 * (brief step 2), with its index for the "Day N: <date>" heading — or null
 * when the plan is not current (including null-startDate and dayless plans,
 * which isCurrentPlan already excludes).
 */
export const currentDay = (
  plan: MealPlan,
  today: string,
): { readonly index: number; readonly day: Day } | null => {
  if (plan.startDate === null || !isCurrentPlan(plan, today)) return null
  const index = dayIndex(plan.startDate, today)
  const day = plan.days[index]
  return day === undefined ? null : { index, day }
}

/**
 * What a meal slot renders as (brief step 3). A dangling recipeId — the
 * recipe is not in the store; the API does not check recipeIds against the
 * recipes table and legacy data carries them — resolves to 'deleted', which
 * the screens render as a muted non-link "(recipe deleted)" placeholder
 * (plan-author call, flagged for owner review).
 */
export type ResolvedMeal =
  | { readonly kind: 'empty' }
  | { readonly kind: 'text'; readonly text: string }
  | { readonly kind: 'recipe'; readonly recipe: Recipe }
  | { readonly kind: 'deleted' }

export const resolveMealValue = (
  value: MealValue,
  recipes: readonly Recipe[],
): ResolvedMeal => {
  if (value === null) return { kind: 'empty' }
  if ('text' in value) return { kind: 'text', text: value.text }
  const recipe = recipes.find((each) => each.id === value.recipeId)
  return recipe === undefined ? { kind: 'deleted' } : { kind: 'recipe', recipe }
}

/**
 * The optimistic transform behind the meal PUT (brief steps 4-5): a new
 * plan with one meal of one day set to `value`. An unknown day id leaves
 * the plan unchanged — the same defensive-copy precedent as the data
 * layer's replaceDoc; the screen only ever sends ids it rendered.
 */
export const withMealValue = (
  plan: MealPlan,
  dayId: string,
  meal: Meal,
  value: MealValue,
): MealPlan => {
  if (!plan.days.some((day) => day.id === dayId)) return plan
  return {
    ...plan,
    days: plan.days.map((day) =>
      day.id === dayId ? { ...day, [meal]: value } : day,
    ),
  }
}

/** The optimistic transform behind the day DELETE (brief step 4). */
export const withoutDay = (plan: MealPlan, dayId: string): MealPlan =>
  plan.days.some((day) => day.id === dayId)
    ? { ...plan, days: plan.days.filter((day) => day.id !== dayId) }
    : plan

/**
 * The optimistic transform behind the plan PATCH (brief step 4): applies
 * the present fields only — an explicit startDate: null clears the start
 * (the API's "absent"), an undefined field keeps the current value.
 */
export const withPlanFields = (
  plan: MealPlan,
  fields: { readonly name?: string; readonly startDate?: string | null },
): MealPlan => ({
  ...plan,
  name: fields.name ?? plan.name,
  startDate: fields.startDate === undefined ? plan.startDate : fields.startDate,
})

/**
 * The :day route param of /meal-plans/select-recipe/:planId/:day/:meal as
 * a 0-based day index into the plan's days array (the legacy select.jsx
 * addressed days by their day number in the URL; the ordered days array
 * replaces the legacy day index field). Anything that is not a plain
 * non-negative integer is rejected — untrusted input, fail loud.
 */
export const parseDayParam = (param: string | undefined): number | null => {
  if (param === undefined || !/^\d+$/.test(param)) return null
  const index = Number(param)
  return Number.isSafeInteger(index) ? index : null
}

/**
 * The select-recipe page's results (brief step 5; the legacy
 * src/pages/recipes/select.jsx is the spec of record): the recipes sorted
 * by name, then the shared search — its >2-char gate included, so an empty
 * or 1-2 char query matches nothing (legacy behaviour, preserved; the
 * screen shows the "keep typing" hint for it).
 */
export const selectRecipes = (
  recipes: readonly Recipe[],
  query: string,
): Recipe[] => search(sortRecipes(recipes), query)

/**
 * The list card's meta line (brief step 2). The legacy meal-plan card's
 * "N days, starts at …" / "No start date or days added yet" lines
 * (src/components/meal-plan/index.jsx) are the spec of record, made
 * accurate for the two edge cases where the legacy wording was wrong: a
 * plan can have days without a start date (added before the start was
 * set), and a start date without days. A null-startDate plan never shows
 * a date (carried item).
 */
export const planMetaLine = (plan: MealPlan, locale: string): string => {
  const days = plan.days.length
  const dayWord = `${days} day${days === 1 ? '' : 's'}`
  if (plan.startDate === null) {
    return days === 0
      ? 'No start date or days added yet'
      : `${dayWord}, no start date set`
  }
  const start = formatDate(plan.startDate, locale)
  return days === 0
    ? `Starts ${start}, no days yet`
    : `${dayWord}, starts ${start}`
}

/**
 * The recipes-collection gate shared by the meal-plan screens (review fix
 * round 1 — fail loudly, no silent error handling). The screens render
 * recipe references from the recipes collection, which has three states
 * that must be distinguished honestly:
 * - data present (fresh OR last-known after a failed revalidate — the data
 *   layer keeps last-known data renderable): render, resolving recipeIds
 *   against it; a recipeId absent from the data is genuinely dangling and
 *   renders the "(recipe deleted)" placeholder;
 * - no data yet and no error (the boot load is in flight): recipe
 *   references render a muted "Loading…" hint;
 * - error with NO cached data: a LOUD error the screen surfaces with a
 *   Retry through the data layer's revalidate path — never an eternal
 *   "Loading…".
 * The parameter is structural so the pure decision is testable in Node
 * without the data layer; a CollectionState<Recipe[]> satisfies it.
 */
export type RecipesGate =
  | { readonly kind: 'ready'; readonly recipes: readonly Recipe[] }
  | { readonly kind: 'loading' }
  | { readonly kind: 'error'; readonly message: string }

export const recipesGate = (state: {
  readonly status: 'idle' | 'ready' | 'error'
  readonly data: readonly Recipe[] | null
  readonly error: string | null
}): RecipesGate => {
  if (state.data !== null) return { kind: 'ready', recipes: state.data }
  if (state.status === 'error') {
    return { kind: 'error', message: state.error ?? 'unknown error' }
  }
  return { kind: 'loading' }
}

/**
 * The "Day N: <date>" heading shared by the view screen, the edit screen
 * and the delete-day confirm dialog (brief steps 3-4): the date is
 * addDays(startDate, index) formatted through formatDate — UTC-midnight
 * maths only, so DST cannot shift it (Review Focus 2). A null-startDate
 * plan has no dates to show: the heading is just "Day N" (the plan renders
 * without dates, never a crash — carried item).
 */
export const planDayHeading = (
  plan: MealPlan,
  index: number,
  locale: string,
): string => {
  const label = `Day ${index + 1}`
  if (plan.startDate === null) return label
  return `${label}: ${formatDate(addDays(plan.startDate, index), locale)}`
}
