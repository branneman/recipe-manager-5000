import {
  deleteRecipe,
  getRecipe,
  insertRecipe,
  listRecipes,
  updateRecipe,
} from '../db/queries.ts'
import { ApiError } from '../http/errors.ts'
import { emptyReply, jsonReply } from '../http/reply.ts'
import type { Router } from '../http/router.ts'
import type { RouteHandler } from '../http/router.ts'
import {
  idsProblems,
  isRecord,
  mutate,
  notFound,
  readBody,
  validationReply,
} from './common.ts'
import type { ApiDeps } from './common.ts'
import type { IngredientLine, Recipe } from '@rm5k/shared/types'
import { validateRecipe } from '@rm5k/shared/validate'
import type { FieldError } from '@rm5k/shared/validate'
import { randomUUID } from 'node:crypto'

// The recipe routes of spec §7.3. Every mutation is one transaction that
// bumps the global rev and emits its SSE event after commit (ruling G).
// Interpretation calls, flagged for review:
// - POST /api/recipes validates the whole body with validateRecipe (name
//   required) and builds the recipe from the known fields with defaults, so
//   the add dialog's {name} and a fuller payload both work; unknown extra
//   fields are ignored (Task 1.2 ruling).
// - PUT is a full replace: absent optional fields become null/[].
// - If-Match carries the recipe row's rev (stamped with the global rev at
//   each write); missing, malformed or stale → 412 (ruling J).
// - Tags are stored as sent: validation checks types and limits only,
//   cleaning is the client's/normalisation's job (Task 1.2 ruling).

type RecipeInput = Record<string, unknown>

const recipeFromInput = (
  input: RecipeInput,
  id: string,
  rev: number,
  now: Date,
): Recipe => ({
  id,
  name: input.name as string,
  persons: (input.persons as string | null | undefined) ?? null,
  timeMinutes: (input.timeMinutes as string | null | undefined) ?? null,
  tags: (input.tags as string[] | undefined) ?? [],
  notes: (input.notes as string | null | undefined) ?? null,
  source: (input.source as string | null | undefined) ?? null,
  ingredients: (input.ingredients as IngredientLine[] | undefined) ?? [],
  steps: (input.steps as IngredientLine[] | undefined) ?? [],
  rev,
  updatedAt: now.toISOString(),
})

// The {enabled} body of the line patches (ruling F). No shared validator
// covers this shape, so it is checked here.
const linePatchProblems = (input: unknown): FieldError[] => {
  if (!isRecord(input)) return [{ field: '$', message: 'must be an object' }]
  if (typeof input.enabled !== 'boolean') {
    return [{ field: 'enabled', message: 'must be a boolean' }]
  }
  return []
}

const patchLine =
  (deps: ApiDeps, field: 'ingredients' | 'steps'): RouteHandler =>
  async (request, params) => {
    const recipe = getRecipe(deps.db, params.id ?? '') ?? notFound()
    const body = await readBody(request)
    if (!body.ok) return body.reply
    const problems = linePatchProblems(body.value)
    if (problems.length > 0) return validationReply(problems)
    const lines = recipe[field]
    const index = lines.findIndex((line) => line.id === params.lineId)
    if (index === -1) notFound()
    const enabled = (body.value as { enabled: boolean }).enabled
    const updated = mutate(deps, 'recipes', recipe.id, (rev, now) => {
      const next: Recipe = {
        ...recipe,
        [field]: lines.map((line, lineIndex) =>
          lineIndex === index ? { ...line, enabled } : line,
        ),
        rev,
        updatedAt: now.toISOString(),
      }
      updateRecipe(deps.db, next)
      return next
    })
    return jsonReply(200, updated)
  }

export const addRecipeRoutes = (router: Router, deps: ApiDeps): void => {
  router.add('GET', '/api/recipes', () => {
    return jsonReply(200, listRecipes(deps.db))
  })

  router.add('GET', '/api/recipes/:id', (_request, params) => {
    const recipe = getRecipe(deps.db, params.id ?? '') ?? notFound()
    return jsonReply(200, recipe)
  })

  router.add('POST', '/api/recipes', async (request) => {
    const body = await readBody(request)
    if (!body.ok) return body.reply
    const problems = validateRecipe(body.value)
    if (problems.length > 0) return validationReply(problems)
    const id = randomUUID()
    const created = mutate(deps, 'recipes', id, (rev, now) => {
      const recipe = recipeFromInput(body.value as RecipeInput, id, rev, now)
      insertRecipe(deps.db, recipe)
      return recipe
    })
    return jsonReply(201, created)
  })

  router.add('PUT', '/api/recipes/:id', async (request, params) => {
    const id = params.id ?? ''
    const existing = getRecipe(deps.db, id) ?? notFound()
    const ifMatch = request.headers['if-match']
    const expected = typeof ifMatch === 'string' ? Number(ifMatch) : NaN
    if (!Number.isInteger(expected) || expected !== existing.rev) {
      throw new ApiError(
        412,
        'precondition_failed',
        'If-Match does not match the current rev',
      )
    }
    const body = await readBody(request)
    if (!body.ok) return body.reply
    const problems = validateRecipe(body.value)
    if (problems.length > 0) return validationReply(problems)
    const updated = mutate(deps, 'recipes', id, (rev, now) => {
      const next = recipeFromInput(body.value as RecipeInput, id, rev, now)
      updateRecipe(deps.db, next)
      return next
    })
    return jsonReply(200, updated)
  })

  router.add(
    'PATCH',
    '/api/recipes/:id/ingredients/:lineId',
    patchLine(deps, 'ingredients'),
  )
  router.add(
    'PATCH',
    '/api/recipes/:id/steps/:lineId',
    patchLine(deps, 'steps'),
  )

  router.add('POST', '/api/recipes/delete', async (request) => {
    const body = await readBody(request)
    if (!body.ok) return body.reply
    const problems = idsProblems(body.value)
    if (problems.length > 0) return validationReply(problems)
    const ids = (body.value as { ids: string[] }).ids
    for (const id of ids) {
      if (getRecipe(deps.db, id) === null) notFound()
    }
    mutate(deps, 'recipes', undefined, () => {
      for (const id of ids) deleteRecipe(deps.db, id)
    })
    return emptyReply(204)
  })
}
