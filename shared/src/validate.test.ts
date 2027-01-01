import {
  validateMealPlan,
  validateMealValue,
  validateRecipe,
  validateShoppingItem,
} from './validate.ts'
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

// Boundary validation for the API input shapes of spec §7.3. The validators
// check types, required fields and limits only — cleaning (trim/dedupe of
// tags, etc.) is normalise.ts's job (Task 0.3), so untrimmed or empty tag
// strings are NOT validation errors here. Limits are the conservative ones
// documented in validate.ts's module header.
//
// Error shape under test: { field, message } with dotted/indexed field paths
// ('tags[2]', 'ingredients[0].text'); '$' means the whole input.

const fields = (errors: { field: string }[]): string[] =>
  errors.map((e) => e.field)

const longString = (n: number): string => 'x'.repeat(n)

describe('validateRecipe()', () => {
  it('accepts a full valid recipe (PUT edit-form shape)', () => {
    const errors = validateRecipe({
      name: 'Pancakes',
      persons: '4',
      timeMinutes: '30',
      tags: ['breakfast', ' sweet '],
      notes: 'Serve with syrup',
      source: 'https://example.com/pancakes',
      ingredients: [
        { id: 'a1', text: '200 g flour', enabled: true },
        { id: 'a2', text: '2 eggs', enabled: false },
      ],
      steps: [{ id: 'b1', text: 'Mix everything', enabled: true }],
    })
    assert.deepStrictEqual(errors, [])
  })

  it('accepts the POST shape {name} with all other fields absent', () => {
    assert.deepStrictEqual(validateRecipe({ name: 'Pancakes' }), [])
  })

  it('accepts null for the nullable text fields', () => {
    const errors = validateRecipe({
      name: 'Pancakes',
      persons: null,
      timeMinutes: null,
      notes: null,
      source: null,
    })
    assert.deepStrictEqual(errors, [])
  })

  it('rejects a missing name', () => {
    assert.deepStrictEqual(fields(validateRecipe({})), ['name'])
  })

  it('rejects an empty name', () => {
    assert.deepStrictEqual(fields(validateRecipe({ name: '' })), ['name'])
  })

  it('rejects a name that is empty after trimming (phase-2 trim policy)', () => {
    assert.deepStrictEqual(fields(validateRecipe({ name: '   ' })), ['name'])
    assert.deepStrictEqual(fields(validateRecipe({ name: ' \t\n ' })), ['name'])
  })

  it('accepts an untrimmed but non-empty name (cleaning is normalise.ts’s job)', () => {
    assert.deepStrictEqual(validateRecipe({ name: '  Pancakes  ' }), [])
  })

  it('rejects a line text that is empty after trimming (phase-2 trim policy)', () => {
    assert.deepStrictEqual(
      fields(
        validateRecipe({
          name: 'Pancakes',
          ingredients: [{ id: 'a1', text: '  ', enabled: true }],
        }),
      ),
      ['ingredients[0].text'],
    )
  })

  it('rejects an over-long name (> 200 chars)', () => {
    const errors = validateRecipe({ name: longString(201) })
    assert.deepStrictEqual(fields(errors), ['name'])
    assert.match(errors[0].message, /200/)
  })

  it('accepts a name of exactly 200 chars', () => {
    assert.deepStrictEqual(validateRecipe({ name: longString(200) }), [])
  })

  it('rejects a wrong-typed name', () => {
    assert.deepStrictEqual(fields(validateRecipe({ name: 42 })), ['name'])
  })

  it('rejects a wrong-typed persons (legacy stores them as text)', () => {
    assert.deepStrictEqual(
      fields(validateRecipe({ name: 'Pancakes', persons: 4 })),
      ['persons'],
    )
  })

  it('rejects over-long persons and timeMinutes (> 50 chars)', () => {
    const errors = validateRecipe({
      name: 'Pancakes',
      persons: longString(51),
      timeMinutes: longString(51),
    })
    assert.deepStrictEqual(fields(errors), ['persons', 'timeMinutes'])
  })

  it('rejects wrong-typed tags (not an array)', () => {
    assert.deepStrictEqual(
      fields(validateRecipe({ name: 'Pancakes', tags: 'breakfast' })),
      ['tags'],
    )
  })

  it('rejects tags containing non-strings', () => {
    const errors = validateRecipe({
      name: 'Pancakes',
      tags: ['ok', 5, 'also-ok'],
    })
    assert.deepStrictEqual(fields(errors), ['tags[1]'])
  })

  it('rejects more than 20 tags', () => {
    const errors = validateRecipe({
      name: 'Pancakes',
      tags: Array.from({ length: 21 }, (_, i) => `tag${i}`),
    })
    assert.deepStrictEqual(fields(errors), ['tags'])
  })

  it('rejects a tag longer than 50 chars', () => {
    const errors = validateRecipe({
      name: 'Pancakes',
      tags: ['ok', longString(51)],
    })
    assert.deepStrictEqual(fields(errors), ['tags[1]'])
  })

  it('does NOT reject untrimmed or empty tag strings (normalise.ts cleans those)', () => {
    const errors = validateRecipe({
      name: 'Pancakes',
      tags: ['  spaced  ', '', 'dup', 'dup'],
    })
    assert.deepStrictEqual(errors, [])
  })

  it('rejects over-long notes and source (> 2000 chars)', () => {
    const errors = validateRecipe({
      name: 'Pancakes',
      notes: longString(2001),
      source: longString(2001),
    })
    assert.deepStrictEqual(fields(errors), ['notes', 'source'])
  })

  it('rejects wrong-typed ingredients (not an array)', () => {
    assert.deepStrictEqual(
      fields(validateRecipe({ name: 'Pancakes', ingredients: {} })),
      ['ingredients'],
    )
  })

  it('rejects more than 200 ingredient lines', () => {
    const errors = validateRecipe({
      name: 'Pancakes',
      ingredients: Array.from({ length: 201 }, (_, i) => ({
        id: `id${i}`,
        text: 'x',
        enabled: true,
      })),
    })
    assert.deepStrictEqual(fields(errors), ['ingredients'])
  })

  it('rejects a line with over-long text (> 500 chars)', () => {
    const errors = validateRecipe({
      name: 'Pancakes',
      steps: [{ id: 'b1', text: longString(501), enabled: true }],
    })
    assert.deepStrictEqual(fields(errors), ['steps[0].text'])
  })

  it('rejects a line with a wrong-typed enabled flag', () => {
    const errors = validateRecipe({
      name: 'Pancakes',
      ingredients: [{ id: 'a1', text: 'flour', enabled: 'yes' }],
    })
    assert.deepStrictEqual(fields(errors), ['ingredients[0].enabled'])
  })

  it('rejects a line with a missing enabled flag', () => {
    const errors = validateRecipe({
      name: 'Pancakes',
      ingredients: [{ id: 'a1', text: 'flour' }],
    })
    assert.deepStrictEqual(fields(errors), ['ingredients[0].enabled'])
  })

  it('rejects a line that is not an object', () => {
    const errors = validateRecipe({
      name: 'Pancakes',
      ingredients: ['flour'],
    })
    assert.deepStrictEqual(fields(errors), ['ingredients[0]'])
  })

  it('ignores unknown extra fields', () => {
    const errors = validateRecipe({ name: 'Pancakes', bogus: 'field' })
    assert.deepStrictEqual(errors, [])
  })

  it('rejects a non-object input', () => {
    for (const input of [null, 42, 'recipe', ['name']]) {
      assert.deepStrictEqual(fields(validateRecipe(input)), ['$'])
    }
  })
})

describe('validateMealPlan()', () => {
  it('accepts the POST shape {name} with no startDate', () => {
    assert.deepStrictEqual(validateMealPlan({ name: 'Week 1' }), [])
  })

  it('accepts a null startDate (ruling R-1.1-1: a plan may have no start)', () => {
    assert.deepStrictEqual(
      validateMealPlan({ name: 'Week 1', startDate: null }),
      [],
    )
  })

  it('accepts a YYYY-MM-DD startDate', () => {
    assert.deepStrictEqual(
      validateMealPlan({ name: 'Week 1', startDate: '2026-03-29' }),
      [],
    )
  })

  it('rejects a startDate that is not YYYY-MM-DD shaped', () => {
    for (const startDate of [
      '29-03-2026',
      '2026-3-9',
      '2026-03-29T00:00:00.000Z',
      'next monday',
    ]) {
      assert.deepStrictEqual(
        fields(validateMealPlan({ name: 'Week 1', startDate })),
        ['startDate'],
        `startDate ${JSON.stringify(startDate)}`,
      )
    }
  })

  it('rejects a wrong-typed startDate', () => {
    assert.deepStrictEqual(
      fields(validateMealPlan({ name: 'Week 1', startDate: 20260329 })),
      ['startDate'],
    )
  })

  it('rejects an impossible calendar startDate with a field error (final-rev C2)', () => {
    // 2026-02-30 matches the YYYY-MM-DD shape but does not exist; bare
    // Date.UTC would roll it over to 2026-03-02. The boundary must reject
    // it with a 400 field error instead of storing a corrupt date.
    const errors = validateMealPlan({ name: 'Week 1', startDate: '2026-02-30' })
    assert.deepStrictEqual(fields(errors), ['startDate'])
    assert.match(errors[0].message, /not a real calendar date/)
  })

  it('rejects other impossible startDates (month 13, non-leap Feb 29, April 31)', () => {
    for (const startDate of ['2026-13-01', '2026-02-29', '2026-04-31']) {
      assert.deepStrictEqual(
        fields(validateMealPlan({ name: 'Week 1', startDate })),
        ['startDate'],
        `startDate ${JSON.stringify(startDate)}`,
      )
    }
  })

  it('still accepts a real leap-day startDate (2028-02-29)', () => {
    assert.deepStrictEqual(
      validateMealPlan({ name: 'Week 1', startDate: '2028-02-29' }),
      [],
    )
  })

  it('rejects an over-long name', () => {
    assert.deepStrictEqual(
      fields(validateMealPlan({ name: longString(201) })),
      ['name'],
    )
  })

  it('rejects a name that is empty after trimming (phase-2 trim policy)', () => {
    assert.deepStrictEqual(fields(validateMealPlan({ name: ' ' })), ['name'])
  })

  it('rejects a days field in the POST body, pointing at the day endpoints (phase-2 call)', () => {
    const errors = validateMealPlan({
      name: 'Week 1',
      days: [
        {
          id: 'd1',
          breakfast: { text: 'Bread' },
          lunch: { recipeId: 'r1' },
          dinner: null,
        },
      ],
    })
    assert.deepStrictEqual(fields(errors), ['days'])
    assert.match(errors[0].message, /\/api\/meal-plans\/:id\/days/)
  })

  it('rejects a days field whatever its shape (phase-2 call)', () => {
    assert.deepStrictEqual(
      fields(validateMealPlan({ name: 'Week 1', days: {} })),
      ['days'],
    )
    assert.deepStrictEqual(
      fields(validateMealPlan({ name: 'Week 1', days: 'nope' })),
      ['days'],
    )
  })

  it('rejects a non-object input', () => {
    assert.deepStrictEqual(fields(validateMealPlan(null)), ['$'])
  })
})

// Ruling R-1.2-1 (rev-t12 Critical): PATCH /api/meal-plans/:id takes
// {name?, startDate?} — both optional, at least one present. Partial mode
// serves that shape; full mode (default) is unchanged and still serves
// POST /api/meal-plans {name}.
describe('validateMealPlan() partial mode (PATCH {name?, startDate?})', () => {
  it('accepts { startDate } with no name (the PATCH start-date change)', () => {
    assert.deepStrictEqual(
      validateMealPlan({ startDate: '2026-03-29' }, { partial: true }),
      [],
    )
  })

  it('accepts { name } with no startDate', () => {
    assert.deepStrictEqual(
      validateMealPlan({ name: 'Week' }, { partial: true }),
      [],
    )
  })

  it('accepts both name and startDate', () => {
    assert.deepStrictEqual(
      validateMealPlan(
        { name: 'Week', startDate: '2026-03-29' },
        { partial: true },
      ),
      [],
    )
  })

  it('accepts startDate: null (clearing the start) as the one present field', () => {
    assert.deepStrictEqual(
      validateMealPlan({ startDate: null }, { partial: true }),
      [],
    )
  })

  it('rejects {} with a single $-level at-least-one error', () => {
    const errors = validateMealPlan({}, { partial: true })
    assert.deepStrictEqual(fields(errors), ['$'])
    assert.match(errors[0].message, /at least one of name, startDate/)
  })

  it('rejects a wrong-typed name', () => {
    assert.deepStrictEqual(
      fields(validateMealPlan({ name: 123 }, { partial: true })),
      ['name'],
    )
  })

  it('rejects an empty name (present fields validate as in full mode)', () => {
    assert.deepStrictEqual(
      fields(validateMealPlan({ name: '' }, { partial: true })),
      ['name'],
    )
  })

  it('rejects a name that is empty after trimming (phase-2 trim policy)', () => {
    assert.deepStrictEqual(
      fields(validateMealPlan({ name: '  ' }, { partial: true })),
      ['name'],
    )
  })

  it('rejects a bad-shaped startDate', () => {
    assert.deepStrictEqual(
      fields(validateMealPlan({ startDate: '29-03-2026' }, { partial: true })),
      ['startDate'],
    )
  })

  it('rejects a wrong-typed startDate', () => {
    assert.deepStrictEqual(
      fields(validateMealPlan({ startDate: 20260329 }, { partial: true })),
      ['startDate'],
    )
  })

  it('rejects an impossible calendar startDate in partial mode too', () => {
    const errors = validateMealPlan(
      { startDate: '2026-02-30' },
      { partial: true },
    )
    assert.deepStrictEqual(fields(errors), ['startDate'])
    assert.match(errors[0].message, /not a real calendar date/)
  })

  it('rejects a days field in the PATCH body too, pointing at the day endpoints (phase-2 call)', () => {
    const errors = validateMealPlan(
      {
        startDate: '2026-03-29',
        days: [{ id: 'd1', breakfast: null, lunch: null, dinner: null }],
      },
      { partial: true },
    )
    assert.deepStrictEqual(fields(errors), ['days'])
    assert.match(errors[0].message, /\/api\/meal-plans\/:id\/days/)
  })

  it('rejects a days-only PATCH body with the days pointer, not the at-least-one error', () => {
    const errors = validateMealPlan(
      { days: [{ id: 'd1', breakfast: null, lunch: null, dinner: null }] },
      { partial: true },
    )
    assert.deepStrictEqual(fields(errors), ['days'])
    assert.match(errors[0].message, /\/api\/meal-plans\/:id\/days/)
  })

  it('full mode still rejects name-less input', () => {
    assert.deepStrictEqual(
      fields(validateMealPlan({ startDate: '2026-03-29' })),
      ['name'],
    )
  })

  it('full mode still accepts { name }', () => {
    assert.deepStrictEqual(validateMealPlan({ name: 'Week' }), [])
  })

  it('partial: false behaves exactly like full mode', () => {
    assert.deepStrictEqual(
      fields(validateMealPlan({ startDate: '2026-03-29' }, { partial: false })),
      ['name'],
    )
  })
})

describe('validateShoppingItem()', () => {
  it('accepts a valid item', () => {
    assert.deepStrictEqual(validateShoppingItem({ text: 'Milk' }), [])
  })

  it('rejects empty text', () => {
    assert.deepStrictEqual(fields(validateShoppingItem({ text: '' })), ['text'])
  })

  it('rejects text that is empty after trimming (phase-2 trim policy)', () => {
    assert.deepStrictEqual(fields(validateShoppingItem({ text: '   ' })), [
      'text',
    ])
  })

  it('rejects missing text', () => {
    assert.deepStrictEqual(fields(validateShoppingItem({})), ['text'])
  })

  it('rejects over-long text (> 500 chars)', () => {
    const errors = validateShoppingItem({ text: longString(501) })
    assert.deepStrictEqual(fields(errors), ['text'])
    assert.match(errors[0].message, /500/)
  })

  it('accepts text of exactly 500 chars', () => {
    assert.deepStrictEqual(validateShoppingItem({ text: longString(500) }), [])
  })

  it('rejects wrong-typed text', () => {
    assert.deepStrictEqual(fields(validateShoppingItem({ text: 5 })), ['text'])
  })

  it('rejects a non-object input', () => {
    assert.deepStrictEqual(fields(validateShoppingItem('Milk')), ['$'])
  })
})

describe('validateMealValue()', () => {
  it('accepts null (empty slot)', () => {
    assert.deepStrictEqual(validateMealValue(null), [])
  })

  it('accepts { text } with a non-empty string', () => {
    assert.deepStrictEqual(validateMealValue({ text: 'Leftovers' }), [])
  })

  it('accepts { recipeId } with a non-empty string', () => {
    assert.deepStrictEqual(
      validateMealValue({ recipeId: '3fa85f64-5717-4562-b3fc-2c963f66afa6' }),
      [],
    )
  })

  it('rejects an empty object (neither text nor recipeId)', () => {
    assert.deepStrictEqual(fields(validateMealValue({})), ['value'])
  })

  it('rejects both text and recipeId present', () => {
    assert.deepStrictEqual(
      fields(validateMealValue({ text: 'Soup', recipeId: 'r1' })),
      ['value'],
    )
  })

  it('rejects an empty text', () => {
    assert.deepStrictEqual(fields(validateMealValue({ text: '' })), [
      'value.text',
    ])
  })

  it('rejects a text that is empty after trimming (phase-2 trim policy)', () => {
    assert.deepStrictEqual(fields(validateMealValue({ text: ' ' })), [
      'value.text',
    ])
  })

  it('rejects a wrong-typed text', () => {
    assert.deepStrictEqual(fields(validateMealValue({ text: 5 })), [
      'value.text',
    ])
  })

  it('rejects over-long text (> 500 chars)', () => {
    assert.deepStrictEqual(
      fields(validateMealValue({ text: longString(501) })),
      ['value.text'],
    )
  })

  it('rejects an empty recipeId', () => {
    assert.deepStrictEqual(fields(validateMealValue({ recipeId: '' })), [
      'value.recipeId',
    ])
  })

  it('rejects a wrong-typed recipeId', () => {
    assert.deepStrictEqual(fields(validateMealValue({ recipeId: 5 })), [
      'value.recipeId',
    ])
  })

  it('rejects a non-object, non-null value', () => {
    for (const input of ['Soup', 42, true, ['text']]) {
      assert.deepStrictEqual(fields(validateMealValue(input)), ['value'])
    }
  })

  it('rejects undefined (a missing value is not null)', () => {
    assert.deepStrictEqual(fields(validateMealValue(undefined)), ['value'])
  })
})
