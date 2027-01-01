import type {
  Day,
  IngredientLine,
  MealPlan,
  Recipe,
  ShoppingItem,
} from '@rm5k/shared/types'
import type { DatabaseSync } from 'node:sqlite'

// Row↔domain mappers for the domain collections of spec §7.2 — recipes,
// meal_plans, shopping_items. (Users/sessions queries live in Task 1.4,
// auth/; meta's schema_version handling lives in migrate.ts.) JSON columns
// (tags, ingredients, steps, days) are parsed here so the rest of the
// server only ever sees domain types.
//
// Strictness, per the repo's fail-loudly rule: a NULL in a column whose
// domain type is non-nullable — tags, ingredients, steps, days — is a
// data-integrity error and throws, never a silent default (the server always
// writes JSON arrays there; NULL means corruption). start_date is the one
// exception: it passes NULL through as null because the domain type is
// nullable too — a plan added via the name dialog has no start until edited
// (legacy add flow writes {id, name}; spec §5.3/§7.3, §7.2 start_date TEXT
// with no NOT NULL; ruling R-1.1-1). Columns nullable on both sides
// (persons, time_minutes, notes, source) pass NULL through as null.
// listRecipes/listMealPlans are unordered — the client sorts
// (shared/sorting.ts); listShoppingItems is ORDER BY position per spec §7.3.

export type RecipeRow = {
  id: string
  name: string
  persons: string | null
  time_minutes: string | null
  tags: string | null
  notes: string | null
  source: string | null
  ingredients: string | null
  steps: string | null
  rev: number
  updated_at: string
}

export type MealPlanRow = {
  id: string
  name: string
  start_date: string | null
  days: string | null
  rev: number
  updated_at: string
}

export type ShoppingItemRow = {
  id: string
  text: string
  position: number
  created_at: string
  updated_at: string
}

const nonNull = (
  value: string | null,
  column: string,
  table: string,
  id: string,
): string => {
  if (value === null) {
    throw new Error(
      `${table} row ${id}: column ${column} is NULL but the domain type is non-nullable`,
    )
  }
  return value
}

const parseJson = <T>(
  value: string | null,
  column: string,
  table: string,
  id: string,
): T => JSON.parse(nonNull(value, column, table, id)) as T

export function recipeFromRow(row: RecipeRow): Recipe {
  return {
    id: row.id,
    name: row.name,
    persons: row.persons,
    timeMinutes: row.time_minutes,
    tags: parseJson<string[]>(row.tags, 'tags', 'recipes', row.id),
    notes: row.notes,
    source: row.source,
    ingredients: parseJson<IngredientLine[]>(
      row.ingredients,
      'ingredients',
      'recipes',
      row.id,
    ),
    steps: parseJson<IngredientLine[]>(row.steps, 'steps', 'recipes', row.id),
    rev: row.rev,
    updatedAt: row.updated_at,
  }
}

export function recipeToRow(recipe: Recipe): RecipeRow {
  return {
    id: recipe.id,
    name: recipe.name,
    persons: recipe.persons,
    time_minutes: recipe.timeMinutes,
    tags: JSON.stringify(recipe.tags),
    notes: recipe.notes,
    source: recipe.source,
    ingredients: JSON.stringify(recipe.ingredients),
    steps: JSON.stringify(recipe.steps),
    rev: recipe.rev,
    updated_at: recipe.updatedAt,
  }
}

export function mealPlanFromRow(row: MealPlanRow): MealPlan {
  return {
    id: row.id,
    name: row.name,
    startDate: row.start_date,
    days: parseJson<Day[]>(row.days, 'days', 'meal_plans', row.id),
    rev: row.rev,
    updatedAt: row.updated_at,
  }
}

export function mealPlanToRow(mealPlan: MealPlan): MealPlanRow {
  return {
    id: mealPlan.id,
    name: mealPlan.name,
    start_date: mealPlan.startDate,
    days: JSON.stringify(mealPlan.days),
    rev: mealPlan.rev,
    updated_at: mealPlan.updatedAt,
  }
}

export function shoppingItemFromRow(row: ShoppingItemRow): ShoppingItem {
  return {
    id: row.id,
    text: row.text,
    position: row.position,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

export function shoppingItemToRow(item: ShoppingItem): ShoppingItemRow {
  return {
    id: item.id,
    text: item.text,
    position: item.position,
    created_at: item.createdAt,
    updated_at: item.updatedAt,
  }
}

export function insertRecipe(db: DatabaseSync, recipe: Recipe): void {
  const row = recipeToRow(recipe)
  db.prepare(
    `INSERT INTO recipes
       (id, name, persons, time_minutes, tags, notes, source, ingredients, steps, rev, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    row.id,
    row.name,
    row.persons,
    row.time_minutes,
    row.tags,
    row.notes,
    row.source,
    row.ingredients,
    row.steps,
    row.rev,
    row.updated_at,
  )
}

export function getRecipe(db: DatabaseSync, id: string): Recipe | null {
  const row = db.prepare('SELECT * FROM recipes WHERE id = ?').get(id) as
    | RecipeRow
    | undefined
  return row === undefined ? null : recipeFromRow(row)
}

export function listRecipes(db: DatabaseSync): Recipe[] {
  const rows = db.prepare('SELECT * FROM recipes').all() as RecipeRow[]
  return rows.map(recipeFromRow)
}

export function insertMealPlan(db: DatabaseSync, mealPlan: MealPlan): void {
  const row = mealPlanToRow(mealPlan)
  db.prepare(
    `INSERT INTO meal_plans (id, name, start_date, days, rev, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
  ).run(row.id, row.name, row.start_date, row.days, row.rev, row.updated_at)
}

export function getMealPlan(db: DatabaseSync, id: string): MealPlan | null {
  const row = db.prepare('SELECT * FROM meal_plans WHERE id = ?').get(id) as
    | MealPlanRow
    | undefined
  return row === undefined ? null : mealPlanFromRow(row)
}

export function listMealPlans(db: DatabaseSync): MealPlan[] {
  const rows = db.prepare('SELECT * FROM meal_plans').all() as MealPlanRow[]
  return rows.map(mealPlanFromRow)
}

export function insertShoppingItem(db: DatabaseSync, item: ShoppingItem): void {
  const row = shoppingItemToRow(item)
  db.prepare(
    `INSERT INTO shopping_items (id, text, position, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?)`,
  ).run(row.id, row.text, row.position, row.created_at, row.updated_at)
}

export function getShoppingItem(
  db: DatabaseSync,
  id: string,
): ShoppingItem | null {
  const row = db
    .prepare('SELECT * FROM shopping_items WHERE id = ?')
    .get(id) as ShoppingItemRow | undefined
  return row === undefined ? null : shoppingItemFromRow(row)
}

export function listShoppingItems(db: DatabaseSync): ShoppingItem[] {
  const rows = db
    .prepare('SELECT * FROM shopping_items ORDER BY position')
    .all() as ShoppingItemRow[]
  return rows.map(shoppingItemFromRow)
}

// Updates and deletes (Task 1.5, the API writes). Callers check existence
// first (getX ?? 404), so a row that vanished mid-write is a no-op here, not
// a silent success: the mutation still commits and bumps rev, and the next
// read shows the truth.

export function updateRecipe(db: DatabaseSync, recipe: Recipe): void {
  const row = recipeToRow(recipe)
  db.prepare(
    `UPDATE recipes SET
       name = ?, persons = ?, time_minutes = ?, tags = ?, notes = ?, source = ?,
       ingredients = ?, steps = ?, rev = ?, updated_at = ?
     WHERE id = ?`,
  ).run(
    row.name,
    row.persons,
    row.time_minutes,
    row.tags,
    row.notes,
    row.source,
    row.ingredients,
    row.steps,
    row.rev,
    row.updated_at,
    row.id,
  )
}

export function deleteRecipe(db: DatabaseSync, id: string): void {
  db.prepare('DELETE FROM recipes WHERE id = ?').run(id)
}

export function updateMealPlan(db: DatabaseSync, mealPlan: MealPlan): void {
  const row = mealPlanToRow(mealPlan)
  db.prepare(
    `UPDATE meal_plans SET
       name = ?, start_date = ?, days = ?, rev = ?, updated_at = ?
     WHERE id = ?`,
  ).run(row.name, row.start_date, row.days, row.rev, row.updated_at, row.id)
}

export function deleteMealPlan(db: DatabaseSync, id: string): void {
  db.prepare('DELETE FROM meal_plans WHERE id = ?').run(id)
}

export function updateShoppingItem(db: DatabaseSync, item: ShoppingItem): void {
  const row = shoppingItemToRow(item)
  db.prepare(
    `UPDATE shopping_items SET
       text = ?, position = ?, updated_at = ?
     WHERE id = ?`,
  ).run(row.text, row.position, row.updated_at, row.id)
}

export function deleteShoppingItem(db: DatabaseSync, id: string): void {
  db.prepare('DELETE FROM shopping_items WHERE id = ?').run(id)
}
