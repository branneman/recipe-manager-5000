import { ApiError } from '../../api.ts'
import {
  RECIPES_LIST_UI_KEY,
  decideSaveError,
  defaultRecipesListUiState,
  filterRecipes,
  loadRecipesListUiState,
  mergeLines,
  pruneSelected,
  saveRecipesListUiState,
} from './helpers.ts'
import type { RecipesListUiState } from './helpers.ts'
import type { IngredientLine, Recipe } from '@rm5k/shared/types'
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

// The recipes screens' pure helpers (brief: mergeLines, the sessionStorage
// UI state load/save/validate, the 412 decision helper) — tested directly
// in Node, no DOM.

const line = (id: string, text: string, enabled: boolean): IngredientLine => ({
  id,
  text,
  enabled,
})

const recipe = (id: string, name: string, tags: string[]): Recipe => ({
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

describe('mergeLines()', () => {
  it('preserves enabled by id for lines that survive the edit', () => {
    const original = [line('a', 'flour', false), line('b', 'sugar', true)]
    const edited = [
      { id: 'b', text: 'brown sugar' },
      { id: 'a', text: 'flour' },
    ]
    assert.deepEqual(mergeLines(original, edited), [
      line('b', 'brown sugar', true),
      line('a', 'flour', false),
    ])
  })

  it('starts a new line (unknown id) enabled', () => {
    const original = [line('a', 'flour', false)]
    assert.deepEqual(mergeLines(original, [{ id: 'new', text: 'eggs' }]), [
      line('new', 'eggs', true),
    ])
  })

  it('keeps the edited order and drops removed lines', () => {
    const original = [line('a', 'flour', true), line('b', 'sugar', true)]
    assert.deepEqual(mergeLines(original, [{ id: 'b', text: 'sugar' }]), [
      line('b', 'sugar', true),
    ])
  })

  it('trims line text and drops lines empty after trimming', () => {
    const original = [line('a', 'flour', true)]
    assert.deepEqual(
      mergeLines(original, [
        { id: 'a', text: '  flour  ' },
        { id: 'b', text: '   ' },
      ]),
      [line('a', 'flour', true)],
    )
  })
})

describe('the recipes list UI state', () => {
  const memoryStorage = (initial: Record<string, string>) => {
    const data = new Map(Object.entries(initial))
    return {
      getItem: (key: string) => data.get(key) ?? null,
      setItem: (key: string, value: string) => {
        data.set(key, value)
      },
      dump: () => Object.fromEntries(data),
    }
  }

  it('defaults every field when nothing is stored', () => {
    assert.deepEqual(
      loadRecipesListUiState(memoryStorage({})),
      defaultRecipesListUiState(),
    )
  })

  it('round-trips a saved state', () => {
    const storage = memoryStorage({})
    const state: RecipesListUiState = {
      selected: ['r1', 'r2'],
      filters: ['vegan'],
      filtersOpen: true,
      searchOpen: true,
      query: 'soup',
    }
    saveRecipesListUiState(storage, state)
    assert.deepEqual(loadRecipesListUiState(storage), state)
    assert.ok(storage.dump()[RECIPES_LIST_UI_KEY] !== undefined)
  })

  it('falls back per field when the stored value is corrupt', () => {
    const storage = memoryStorage({
      [RECIPES_LIST_UI_KEY]: JSON.stringify({
        selected: 'not-an-array',
        filters: ['ok', 42],
        filtersOpen: 'yes',
        searchOpen: true,
        query: 12,
      }),
    })
    assert.deepEqual(loadRecipesListUiState(storage), {
      selected: [],
      filters: [],
      filtersOpen: false,
      searchOpen: true,
      query: '',
    })
  })

  it('falls back to defaults when the stored JSON does not parse', () => {
    const storage = memoryStorage({ [RECIPES_LIST_UI_KEY]: '{oops' })
    assert.deepEqual(
      loadRecipesListUiState(storage),
      defaultRecipesListUiState(),
    )
  })

  it('falls back to defaults when the stored value is not an object', () => {
    const storage = memoryStorage({ [RECIPES_LIST_UI_KEY]: '"just a string"' })
    assert.deepEqual(
      loadRecipesListUiState(storage),
      defaultRecipesListUiState(),
    )
  })

  it('survives a storage that throws on read', () => {
    const broken = {
      getItem: () => {
        throw new Error('blocked')
      },
    }
    assert.deepEqual(
      loadRecipesListUiState(broken),
      defaultRecipesListUiState(),
    )
  })

  it('survives a storage that throws on write', () => {
    const broken = {
      setItem: () => {
        throw new Error('blocked')
      },
    }
    // Must not throw — the state simply does not persist.
    saveRecipesListUiState(broken, defaultRecipesListUiState())
  })
})

describe('pruneSelected()', () => {
  it('drops selected ids whose recipe no longer exists', () => {
    const recipes = [recipe('r1', 'One', []), recipe('r2', 'Two', [])]
    assert.deepEqual(pruneSelected(['r1', 'gone', 'r2'], recipes), ['r1', 'r2'])
  })
})

describe('filterRecipes()', () => {
  const recipes = [
    recipe('r1', 'Tomato soup', ['vegan']),
    recipe('r2', 'Beef stew', ['hearty']),
    recipe('r3', 'Vegan stew', ['vegan', 'hearty']),
  ]

  it('returns every recipe with no filters and no query', () => {
    assert.deepEqual(
      filterRecipes(recipes, [], '').map((r) => r.id),
      ['r1', 'r2', 'r3'],
    )
  })

  it('keeps recipes matching ANY active tag filter', () => {
    assert.deepEqual(
      filterRecipes(recipes, ['vegan'], '').map((r) => r.id),
      ['r1', 'r3'],
    )
    assert.deepEqual(
      filterRecipes(recipes, ['vegan', 'hearty'], '').map((r) => r.id),
      ['r1', 'r2', 'r3'],
    )
  })

  it('applies the search after the tag filter', () => {
    assert.deepEqual(
      filterRecipes(recipes, ['vegan'], 'stew').map((r) => r.id),
      ['r3'],
    )
  })

  it('leaves the >2-char gate inside search itself', () => {
    // A 1-2 char query matches nothing — search's own gate, preserved.
    assert.deepEqual(filterRecipes(recipes, [], 'st'), [])
    assert.deepEqual(
      filterRecipes(recipes, [], 'stew').map((r) => r.id),
      ['r2', 'r3'],
    )
  })
})

describe('decideSaveError()', () => {
  it('classifies a 412 as the stale-edit state', () => {
    assert.deepEqual(
      decideSaveError(new ApiError(412, 'precondition_failed', 'stale')),
      { kind: 'stale' },
    )
  })

  it('classifies a 400 with field errors as validation', () => {
    const fields = [{ field: 'name', message: 'must not be empty' }]
    assert.deepEqual(
      decideSaveError(new ApiError(400, 'validation', 'invalid', fields)),
      { kind: 'validation', fields },
    )
  })

  it('classifies any other ApiError as a plain failure with its message', () => {
    assert.deepEqual(decideSaveError(new ApiError(500, 'server', 'boom')), {
      kind: 'failed',
      message: 'boom',
    })
    assert.deepEqual(
      decideSaveError(new ApiError(400, 'validation', 'no fields')),
      { kind: 'failed', message: 'no fields' },
    )
  })

  it('classifies a non-API error as a plain failure', () => {
    assert.deepEqual(decideSaveError(new Error('network down')), {
      kind: 'failed',
      message: 'network down',
    })
    assert.deepEqual(decideSaveError('string error'), {
      kind: 'failed',
      message: 'string error',
    })
  })
})
