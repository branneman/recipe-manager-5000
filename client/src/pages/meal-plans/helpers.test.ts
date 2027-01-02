import {
  MEALS,
  currentDay,
  isMeal,
  parseDayParam,
  planDayHeading,
  planMetaLine,
  recipesGate,
  resolveMealValue,
  selectRecipes,
  splitMealPlans,
  withMealValue,
  withPlanFields,
  withoutDay,
} from './helpers.ts'
import type { Day, MealPlan, Recipe } from '@rm5k/shared/types'
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

// The meal-plan screens' pure helpers (brief steps 2-5) — tested directly
// in Node, no DOM. The screens are the thin I/O edges over these functions.

const day = (id: string, meals: Partial<Day> = {}): Day => ({
  id,
  breakfast: null,
  lunch: null,
  dinner: null,
  ...meals,
})

const plan = (
  id: string,
  name: string,
  startDate: string | null,
  days: Day[],
): MealPlan => ({
  id,
  name,
  startDate,
  days,
  rev: 1,
  updatedAt: '2027-01-01T00:00:00.000Z',
})

const recipe = (id: string, name: string, tags: string[] = []): Recipe => ({
  id,
  name,
  persons: null,
  timeMinutes: null,
  tags,
  notes: null,
  source: null,
  ingredients: [],
  steps: [],
  rev: 1,
  updatedAt: '2027-01-01T00:00:00.000Z',
})

describe('splitMealPlans()', () => {
  it('puts current plans first, each group sorted by name', () => {
    const currentB = plan('b', 'banana', '2026-03-28', [
      day('b0'),
      day('b1'),
      day('b2'),
    ])
    const currentA = plan('a', 'Apple', '2026-03-29', [day('a0')])
    const restB = plan('c', 'cherry', '2026-03-01', [day('c0'), day('c1')])
    const restA = plan('d', 'Apricot', '2020-01-01', [day('d0')])
    const { current, rest } = splitMealPlans(
      [currentB, restB, currentA, restA],
      '2026-03-29',
    )
    // Code-unit name order, as sortRecipes uses (uppercase before lowercase).
    assert.deepEqual(
      current.map((p) => p.id),
      ['a', 'b'],
    )
    assert.deepEqual(
      rest.map((p) => p.id),
      ['d', 'c'],
    )
  })

  it('never treats a null-startDate plan as current and never crashes on it', () => {
    const noStart = plan('x', 'No start', null, [day('x0'), day('x1')])
    const { current, rest } = splitMealPlans([noStart], '2026-03-29')
    assert.deepEqual(current, [])
    assert.deepEqual(
      rest.map((p) => p.id),
      ['x'],
    )
  })

  it('treats a plan with no days as not current', () => {
    const empty = plan('e', 'Empty', '2026-03-29', [])
    const { current, rest } = splitMealPlans([empty], '2026-03-29')
    assert.deepEqual(current, [])
    assert.deepEqual(
      rest.map((p) => p.id),
      ['e'],
    )
  })

  it('handles an empty list', () => {
    assert.deepEqual(splitMealPlans([], '2026-03-29'), {
      current: [],
      rest: [],
    })
  })

  it('includes the last current day and excludes the day after', () => {
    const threeDay = plan('t', 'Three', '2026-03-28', [
      day('t0'),
      day('t1'),
      day('t2'),
    ])
    assert.deepEqual(
      splitMealPlans([threeDay], '2026-03-30').current.map((p) => p.id),
      ['t'],
    )
    assert.deepEqual(splitMealPlans([threeDay], '2026-03-31').current, [])
  })
})

describe('currentDay()', () => {
  const days = [day('d0'), day('d1'), day('d2')]
  const p = plan('p', 'Plan', '2026-03-28', days)

  it('returns the day at dayIndex(startDate, today) with its index when current', () => {
    assert.deepEqual(currentDay(p, '2026-03-28'), { index: 0, day: days[0] })
    assert.deepEqual(currentDay(p, '2026-03-29'), { index: 1, day: days[1] })
    assert.deepEqual(currentDay(p, '2026-03-30'), { index: 2, day: days[2] })
  })

  it('returns null when the plan is not current', () => {
    assert.strictEqual(currentDay(p, '2026-03-27'), null)
    assert.strictEqual(currentDay(p, '2026-03-31'), null)
  })

  it('returns null for a null-startDate plan', () => {
    assert.strictEqual(
      currentDay(plan('q', 'Q', null, days), '2026-03-29'),
      null,
    )
  })
})

describe('resolveMealValue()', () => {
  const recipes = [recipe('r1', 'Tomato soup')]

  it('resolves null to empty', () => {
    assert.deepEqual(resolveMealValue(null, recipes), { kind: 'empty' })
  })

  it('resolves free text to text', () => {
    assert.deepEqual(resolveMealValue({ text: 'Leftovers' }, recipes), {
      kind: 'text',
      text: 'Leftovers',
    })
  })

  it('resolves a recipeId present in the store to the recipe', () => {
    assert.deepEqual(resolveMealValue({ recipeId: 'r1' }, recipes), {
      kind: 'recipe',
      recipe: recipes[0],
    })
  })

  it('resolves a dangling recipeId to the deleted placeholder', () => {
    assert.deepEqual(resolveMealValue({ recipeId: 'gone' }, recipes), {
      kind: 'deleted',
    })
  })
})

describe('withMealValue()', () => {
  it('sets one meal of one day, leaving the rest untouched', () => {
    const original = plan('p', 'Plan', '2026-03-28', [
      day('d0', { lunch: { text: 'Soup' } }),
      day('d1'),
    ])
    const next = withMealValue(original, 'd1', 'dinner', { recipeId: 'r1' })
    assert.deepEqual(next.days[1]?.dinner, { recipeId: 'r1' })
    assert.deepEqual(next.days[0]?.lunch, { text: 'Soup' })
    assert.strictEqual(next.days[0]?.breakfast, null)
    // Immutability: the original plan is not mutated.
    assert.strictEqual(original.days[1]?.dinner, null)
  })

  it('clears a meal with null', () => {
    const original = plan('p', 'Plan', '2026-03-28', [
      day('d0', { breakfast: { text: 'Eggs' } }),
    ])
    const next = withMealValue(original, 'd0', 'breakfast', null)
    assert.strictEqual(next.days[0]?.breakfast, null)
  })

  it('leaves the plan unchanged when the day id is unknown', () => {
    const original = plan('p', 'Plan', '2026-03-28', [day('d0')])
    assert.deepEqual(
      withMealValue(original, 'nope', 'lunch', { text: 'x' }),
      original,
    )
  })
})

describe('withoutDay()', () => {
  it('removes the day with the given id', () => {
    const original = plan('p', 'Plan', '2026-03-28', [
      day('d0'),
      day('d1'),
      day('d2'),
    ])
    const next = withoutDay(original, 'd1')
    assert.deepEqual(
      next.days.map((d) => d.id),
      ['d0', 'd2'],
    )
    assert.strictEqual(original.days.length, 3)
  })

  it('leaves the plan unchanged when the day id is unknown', () => {
    const original = plan('p', 'Plan', '2026-03-28', [day('d0')])
    assert.deepEqual(withoutDay(original, 'nope'), original)
  })
})

describe('withPlanFields()', () => {
  const original = plan('p', 'Old name', '2026-03-28', [day('d0')])

  it('applies only the present fields', () => {
    const renamed = withPlanFields(original, { name: 'New name' })
    assert.strictEqual(renamed.name, 'New name')
    assert.strictEqual(renamed.startDate, '2026-03-28')
    const restarted = withPlanFields(original, { startDate: '2026-04-01' })
    assert.strictEqual(restarted.name, 'Old name')
    assert.strictEqual(restarted.startDate, '2026-04-01')
  })

  it('clears the start date with an explicit null', () => {
    const cleared = withPlanFields(original, { startDate: null })
    assert.strictEqual(cleared.startDate, null)
  })

  it('returns an equal plan when no field is present', () => {
    assert.deepEqual(withPlanFields(original, {}), original)
  })
})

describe('parseDayParam()', () => {
  it('parses a non-negative integer day index', () => {
    assert.strictEqual(parseDayParam('0'), 0)
    assert.strictEqual(parseDayParam('12'), 12)
  })

  it('rejects anything that is not a plain non-negative integer', () => {
    for (const param of [
      'abc',
      '',
      '-1',
      '1.5',
      ' 1',
      '1 ',
      '0x1',
      undefined,
    ]) {
      assert.strictEqual(parseDayParam(param), null, String(param))
    }
  })
})

describe('isMeal() / MEALS', () => {
  it('recognises exactly breakfast, lunch and dinner', () => {
    assert.deepEqual([...MEALS], ['breakfast', 'lunch', 'dinner'])
    assert.strictEqual(isMeal('breakfast'), true)
    assert.strictEqual(isMeal('lunch'), true)
    assert.strictEqual(isMeal('dinner'), true)
    assert.strictEqual(isMeal('brunch'), false)
    assert.strictEqual(isMeal(''), false)
    assert.strictEqual(isMeal(undefined), false)
  })
})

describe('selectRecipes()', () => {
  const recipes = [
    recipe('r1', 'Tomato soup', ['vegan']),
    recipe('r2', 'Plain bread'),
    recipe('r3', 'Tomatensoep'),
  ]

  it('sorts by name and applies the shared search gate', () => {
    // Empty and 2-char queries match nothing (the gate lives in search).
    assert.deepEqual(selectRecipes(recipes, ''), [])
    assert.deepEqual(selectRecipes(recipes, 'to'), [])
    // 3+ chars: case- and diacritics-insensitive on the name.
    assert.deepEqual(
      selectRecipes(recipes, 'tom').map((r) => r.id),
      ['r3', 'r1'],
    )
    assert.deepEqual(
      selectRecipes(recipes, 'TOM').map((r) => r.id),
      ['r3', 'r1'],
    )
    // Substring semantics: 'tomato' is not inside 'tomatensoep'.
    assert.deepEqual(
      selectRecipes(recipes, 'TOMATO').map((r) => r.id),
      ['r1'],
    )
  })

  it('matches tags exactly (not as a substring)', () => {
    assert.deepEqual(
      selectRecipes(recipes, 'vegan').map((r) => r.id),
      ['r1'],
    )
    assert.deepEqual(selectRecipes(recipes, 'vega'), [])
  })
})

describe('planMetaLine()', () => {
  it('uses the legacy wording when the plan has neither start nor days', () => {
    assert.strictEqual(
      planMetaLine(plan('p', 'P', null, []), 'en-GB'),
      'No start date or days added yet',
    )
  })

  it('states the day count without a date when the plan has days but no start', () => {
    assert.strictEqual(
      planMetaLine(plan('p', 'P', null, [day('d0'), day('d1')]), 'en-GB'),
      '2 days, no start date set',
    )
  })

  it('states the start without days when the plan has a start but no days', () => {
    assert.strictEqual(
      planMetaLine(plan('p', 'P', '2026-03-28', []), 'en-GB'),
      `Starts ${'Sat 28 Mar'}, no days yet`,
    )
  })

  it('states the day count and start date when the plan has both', () => {
    assert.strictEqual(
      planMetaLine(plan('p', 'P', '2026-03-28', [day('d0')]), 'en-GB'),
      '1 day, starts Sat 28 Mar',
    )
    assert.strictEqual(
      planMetaLine(
        plan('p', 'P', '2026-03-28', [day('d0'), day('d1'), day('d2')]),
        'en-GB',
      ),
      '3 days, starts Sat 28 Mar',
    )
  })
})

describe('recipesGate()', () => {
  // Review fix round 1: the three recipes-collection states must be
  // distinguished honestly — data present renders (a recipeId absent from
  // it is genuinely dangling), no data yet and no error is loading, and a
  // failed load with no cached data is a LOUD error, never an eternal
  // "Loading…" (fail loudly).
  const recipes = [recipe('r1', 'Tomato soup')]

  it('is ready when the collection holds data', () => {
    assert.deepEqual(
      recipesGate({ status: 'ready', data: recipes, error: null }),
      {
        kind: 'ready',
        recipes,
      },
    )
  })

  it('is ready with last-known data even when a revalidate failed', () => {
    // The data layer keeps last-known data renderable on a failed
    // revalidate (status stays ready, error attached, stale flagged) — the
    // gate must render it, not hide it behind an error.
    assert.deepEqual(
      recipesGate({ status: 'ready', data: recipes, error: 'boom' }),
      { kind: 'ready', recipes },
    )
  })

  it('is loading when there is no data yet and no error', () => {
    assert.deepEqual(recipesGate({ status: 'idle', data: null, error: null }), {
      kind: 'loading',
    })
  })

  it('is a loud error when the load failed with no cached data', () => {
    assert.deepEqual(
      recipesGate({ status: 'error', data: null, error: 'Failed to fetch' }),
      { kind: 'error', message: 'Failed to fetch' },
    )
  })

  it('falls back to a message when the error state carries none', () => {
    assert.deepEqual(
      recipesGate({ status: 'error', data: null, error: null }),
      {
        kind: 'error',
        message: 'unknown error',
      },
    )
  })
})

describe('planDayHeading()', () => {
  it('numbers the day and formats its date from the start date', () => {
    const p = plan('p', 'Plan', '2026-03-28', [day('d0'), day('d1')])
    assert.strictEqual(planDayHeading(p, 0, 'en-GB'), 'Day 1: Sat 28 Mar')
    assert.strictEqual(planDayHeading(p, 1, 'en-GB'), 'Day 2: Sun 29 Mar')
  })

  it('omits the date when the plan has no start date', () => {
    const p = plan('p', 'Plan', null, [day('d0'), day('d1')])
    assert.strictEqual(planDayHeading(p, 1, 'en-GB'), 'Day 2')
  })
})
