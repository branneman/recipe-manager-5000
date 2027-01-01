import { legacyHashPath, matchRoute } from './router.ts'
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

// The hand-rolled History-API router (spec §8.2). matchRoute and
// legacyHashPath are pure — tested here directly in Node. navigate and
// redirectLegacyHash touch window/history and are verified end to end
// against the real server (Task 2.3 report), not in a DOM framework.

describe('matchRoute()', () => {
  it('maps / to the meal-plans screen (spec §8.2: / = meal plans)', () => {
    assert.deepEqual(matchRoute('/'), { name: 'meal-plans', params: {} })
  })

  it('matches the three collection paths', () => {
    assert.deepEqual(matchRoute('/recipes'), {
      name: 'recipes',
      params: {},
    })
    assert.deepEqual(matchRoute('/meal-plans'), {
      name: 'meal-plans',
      params: {},
    })
    assert.deepEqual(matchRoute('/shopping-list'), {
      name: 'shopping-list',
      params: {},
    })
  })

  it('matches the recipe detail and edit paths with the id param', () => {
    assert.deepEqual(matchRoute('/recipe/abc-123'), {
      name: 'recipe',
      params: { id: 'abc-123' },
    })
    assert.deepEqual(matchRoute('/recipe/edit/abc-123'), {
      name: 'recipe-edit',
      params: { id: 'abc-123' },
    })
  })

  it('matches the meal-plan detail and edit paths with the id param', () => {
    assert.deepEqual(matchRoute('/meal-plans/p1'), {
      name: 'meal-plan',
      params: { id: 'p1' },
    })
    assert.deepEqual(matchRoute('/meal-plans/edit/p1'), {
      name: 'meal-plan-edit',
      params: { id: 'p1' },
    })
  })

  it('matches the select-recipe path with planId, day and meal params', () => {
    assert.deepEqual(matchRoute('/meal-plans/select-recipe/p1/2/dinner'), {
      name: 'meal-plan-select-recipe',
      params: { planId: 'p1', day: '2', meal: 'dinner' },
    })
  })

  it('returns null for unknown paths (the NotFound screen)', () => {
    for (const path of [
      '/nope',
      '/recipes/1',
      '/recipe',
      '/recipe/edit/',
      '/meal-plans/select-recipe/p1/2',
      '/meal-plans/select-recipe/p1/2/dinner/extra',
      '/recipes/',
      '//',
      '',
      'recipes',
    ]) {
      assert.equal(matchRoute(path), null, JSON.stringify(path))
    }
  })

  it('reads /recipe/edit as the recipe detail of id "edit" (the path scheme is ambiguous there)', () => {
    // /recipe/:id and /recipe/edit/:id share a prefix; a two-segment
    // /recipe/edit can only be the detail route with id 'edit'. Pinned so
    // the ambiguity is a conscious choice, not an accident.
    assert.deepEqual(matchRoute('/recipe/edit'), {
      name: 'recipe',
      params: { id: 'edit' },
    })
  })

  it('does not match a path with an empty param segment', () => {
    assert.equal(matchRoute('/recipe/'), null)
    assert.equal(matchRoute('/meal-plans/'), null)
  })
})

describe('legacyHashPath()', () => {
  it('converts legacy #/… hashes to the path form', () => {
    assert.equal(legacyHashPath('#/recipes'), '/recipes')
    assert.equal(legacyHashPath('#/'), '/')
    assert.equal(legacyHashPath('#/meal-plans/abc'), '/meal-plans/abc')
    assert.equal(legacyHashPath('#/recipe/edit/abc'), '/recipe/edit/abc')
    assert.equal(legacyHashPath('#/shopping-list'), '/shopping-list')
  })

  it('returns null for hashes that are not legacy routes', () => {
    for (const hash of ['', '#', '#recipes', '#section']) {
      assert.equal(legacyHashPath(hash), null, JSON.stringify(hash))
    }
  })
})
