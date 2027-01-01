import { applyMigrations } from './migrate.ts'
import { openDatabase } from './open.ts'
import {
  getMealPlan,
  getRecipe,
  getShoppingItem,
  insertMealPlan,
  insertRecipe,
  insertShoppingItem,
  listMealPlans,
  listRecipes,
  listShoppingItems,
  mealPlanFromRow,
  mealPlanToRow,
  recipeFromRow,
  recipeToRow,
  shoppingItemFromRow,
  shoppingItemToRow,
} from './queries.ts'
import type { MealPlan, Recipe, ShoppingItem } from '@rm5k/shared/types'
import assert from 'node:assert/strict'
import type { DatabaseSync } from 'node:sqlite'
import { describe, it } from 'node:test'

// Row↔domain mappers for the domain collections (spec §7.2). JSON columns
// (tags, ingredients, steps, days) are parsed here so the rest of the server
// only ever sees domain types. Users/sessions queries live in Task 1.4.

const freshDb = (): DatabaseSync => {
  const db = openDatabase(':memory:')
  applyMigrations(db)
  return db
}

const recipe: Recipe = {
  id: 'r1',
  name: 'Pancakes',
  persons: '4',
  timeMinutes: '30',
  tags: ['breakfast', 'vegetarian'],
  notes: 'Flip them https://example.com/flip',
  source: null,
  ingredients: [
    { id: 'i1', text: 'Flour', enabled: true },
    { id: 'i2', text: 'Milk', enabled: false },
  ],
  steps: [{ id: 's1', text: 'Mix', enabled: true }],
  rev: 3,
  updatedAt: '2026-12-31T10:00:00.000Z',
}

const mealPlan: MealPlan = {
  id: 'mp1',
  name: 'Week 1',
  startDate: '2026-01-05',
  days: [
    {
      id: 'd1',
      breakfast: { text: 'Bread' },
      lunch: null,
      dinner: { recipeId: 'r1' },
    },
    {
      id: 'd2',
      breakfast: null,
      lunch: { recipeId: 'r1' },
      dinner: { text: 'Soup https://example.com/soup' },
    },
  ],
  rev: 2,
  updatedAt: '2026-12-31T10:00:00.000Z',
}

const shoppingItem: ShoppingItem = {
  id: 'si1',
  text: 'Milk',
  position: 1,
  createdAt: '2026-12-31T09:00:00.000Z',
  updatedAt: '2026-12-31T10:00:00.000Z',
}

describe('recipe mappers', () => {
  it('round-trip domain → row → domain', () => {
    assert.deepEqual(recipeFromRow(recipeToRow(recipe)), recipe)
  })

  it('round-trip through the database, JSON columns parsed back', () => {
    const db = freshDb()
    insertRecipe(db, recipe)
    assert.deepEqual(getRecipe(db, recipe.id), recipe)
    assert.deepEqual(
      listRecipes(db).map((r) => ({ ...r })),
      [recipe],
    )
    // The columns really hold JSON text, not a driver-specific encoding.
    const raw = db
      .prepare('SELECT tags FROM recipes WHERE id = ?')
      .get(recipe.id)
    assert.equal(raw?.tags, '["breakfast","vegetarian"]')
    db.close()
  })

  it('returns null for an unknown id', () => {
    const db = freshDb()
    assert.equal(getRecipe(db, 'nope'), null)
    db.close()
  })

  it('fails loudly on a NULL in a column the domain type makes non-nullable', () => {
    const db = freshDb()
    db.prepare(
      'INSERT INTO recipes (id, name, tags, rev, updated_at) VALUES (?, ?, ?, ?, ?)',
    ).run('r2', 'Broken', null, 1, '2026-12-31T10:00:00.000Z')
    assert.throws(() => getRecipe(db, 'r2'), /tags is NULL/)
    db.close()
  })
})

describe('meal plan mappers', () => {
  it('round-trip domain → row → domain, meal values intact', () => {
    assert.deepEqual(mealPlanFromRow(mealPlanToRow(mealPlan)), mealPlan)
  })

  it('round-trip through the database', () => {
    const db = freshDb()
    insertMealPlan(db, mealPlan)
    assert.deepEqual(getMealPlan(db, mealPlan.id), mealPlan)
    assert.deepEqual(
      listMealPlans(db).map((p) => ({ ...p })),
      [mealPlan],
    )
    db.close()
  })

  it('round-trips a null startDate (a plan added via the name dialog has no start until edited)', () => {
    // Ruling R-1.1-1: start_date is nullable end-to-end — the legacy add
    // flow writes {id, name} only (spec §5.3/§7.3, §7.2 start_date TEXT
    // with no NOT NULL), so a spec-legal NULL row must read back as null,
    // not throw.
    const db = freshDb()
    const plan: MealPlan = { ...mealPlan, id: 'mp2', startDate: null }
    insertMealPlan(db, plan)
    const raw = db
      .prepare('SELECT start_date FROM meal_plans WHERE id = ?')
      .get('mp2')
    assert.equal(raw?.start_date, null)
    assert.deepEqual(getMealPlan(db, 'mp2'), plan)
    db.close()
  })

  it('fails loudly on a NULL days column (JSON columns stay fail-loudly)', () => {
    const db = freshDb()
    db.prepare(
      'INSERT INTO meal_plans (id, name, start_date, days, rev, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
    ).run('mp3', 'Broken', '2026-01-05', null, 1, '2026-12-31T10:00:00.000Z')
    assert.throws(() => getMealPlan(db, 'mp3'), /days is NULL/)
    db.close()
  })
})

describe('shopping item mappers', () => {
  it('round-trip domain → row → domain', () => {
    assert.deepEqual(
      shoppingItemFromRow(shoppingItemToRow(shoppingItem)),
      shoppingItem,
    )
  })

  it('round-trip through the database', () => {
    const db = freshDb()
    insertShoppingItem(db, shoppingItem)
    assert.deepEqual(getShoppingItem(db, shoppingItem.id), shoppingItem)
    db.close()
  })

  it('listShoppingItems returns items sorted by position (spec §7.3)', () => {
    const db = freshDb()
    insertShoppingItem(db, { ...shoppingItem, id: 'si2', position: 2 })
    insertShoppingItem(db, { ...shoppingItem, id: 'si3', position: 3 })
    insertShoppingItem(db, shoppingItem)
    assert.deepEqual(
      listShoppingItems(db).map((item) => item.id),
      ['si1', 'si2', 'si3'],
    )
    db.close()
  })
})
