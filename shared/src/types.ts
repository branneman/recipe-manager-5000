// Domain types, exactly per spec §7.2 (schema) and §5.2 (RTDB tree). The
// server's row mappers (Task 1.1) and the client's data layer both import
// these; they are the shared vocabulary of the API (spec §7.3).

/**
 * A meal slot: empty, free text (may contain URLs — linkified in the client),
 * or a reference to a recipe. Spec §7.2: "Meal values become explicit:
 * null | { text } | { recipeId }".
 */
export type MealValue = null | { text: string } | { recipeId: string }

/**
 * An ingredient or step line. Spec §5.2/§7.2: ingredients and steps are
 * [{id, text, enabled}]; `enabled` is persisted and shared between users.
 * The plan names one line type (IngredientLine); steps use the same shape.
 */
export interface IngredientLine {
  id: string
  text: string
  enabled: boolean
}

/**
 * Spec §7.2 recipes table. persons/timeMinutes stay text (spec §7.2: "persons
 * and time stay text when they aren't clean integers; no data loss").
 */
export interface Recipe {
  id: string
  name: string
  persons: string | null
  timeMinutes: string | null
  tags: string[]
  notes: string | null
  source: string | null
  ingredients: IngredientLine[]
  steps: IngredientLine[]
  rev: number
  updatedAt: string
}

/**
 * One day of a meal plan. Spec §7.2: days are an ordered array
 * [{id, breakfast, lunch, dinner}] — the separate RTDB `day` index goes away;
 * an unused meal slot is null (MealValue).
 */
export interface Day {
  id: string
  breakfast: MealValue
  lunch: MealValue
  dinner: MealValue
}

/**
 * Spec §7.2 meal_plans table. startDate is a YYYY-MM-DD calendar date, or
 * null when the plan has no start yet: a plan added via the name dialog is
 * written with {id, name} only and gets its start in the edit screen — the
 * legacy add flow (src/pages/meal-plans/index.jsx handleAddDialogSubmit)
 * and spec §5.3 ("add (name dialog)"; the start date lives in meal plan
 * EDIT), §7.3 (POST {name}, PATCH {name?, startDate?}) and §7.2 (start_date
 * TEXT, no NOT NULL) all agree (ruling R-1.1-1).
 * Carries rev/updatedAt like every collection (spec §7.2: rev INTEGER NOT
 * NULL, updated_at TEXT NOT NULL) — needed by the Task 1.1 row mappers, the
 * If-Match precondition and the client store's stale flag / SSE rev.
 */
export interface MealPlan {
  id: string
  name: string
  startDate: string | null
  days: Day[]
  rev: number
  updatedAt: string
}

/** Spec §7.2 shopping_items table; position is 1..n with no gaps. */
export interface ShoppingItem {
  id: string
  text: string
  position: number
  createdAt: string
  updatedAt: string
}
