import {
  deleteShoppingItem,
  getRecipe,
  getShoppingItem,
  insertShoppingItem,
  listShoppingItems,
  updateShoppingItem,
} from '../db/queries.ts'
import { emptyReply, jsonReply } from '../http/reply.ts'
import type { Router } from '../http/router.ts'
import {
  idsProblems,
  mutate,
  notFound,
  readBody,
  validationReply,
} from './common.ts'
import type { ApiDeps } from './common.ts'
import type { ShoppingItem } from '@rm5k/shared/types'
import { validateShoppingItem } from '@rm5k/shared/validate'
import type { FieldError } from '@rm5k/shared/validate'
import { randomUUID } from 'node:crypto'

// The shopping-list routes of spec §7.3, with the order-write semantics of
// ruling I (spec §7.3, builder check): PUT /api/shopping-list/order NEVER
// deletes. Every submitted id must exist (else 400); submitted ids take
// positions 1..k in submitted order; items not in the submission keep their
// previous relative order and are appended at positions k+1..n. No rev
// precondition (a drag is a gesture), but the write bumps rev and emits SSE.
// The server owns all ordering and renumbering (spec §7.2).

// The next position at the end of the list.
const nextPosition = (items: readonly ShoppingItem[]): number =>
  items.reduce((max, item) => Math.max(max, item.position), 0) + 1

export const addShoppingListRoutes = (router: Router, deps: ApiDeps): void => {
  router.add('GET', '/api/shopping-list', () => {
    return jsonReply(200, listShoppingItems(deps.db))
  })

  router.add('POST', '/api/shopping-list', async (request) => {
    const body = await readBody(request)
    if (!body.ok) return body.reply
    const problems = validateShoppingItem(body.value)
    if (problems.length > 0) return validationReply(problems)
    const created = mutate(deps, 'shopping-list', undefined, (rev, now) => {
      void rev
      const item: ShoppingItem = {
        id: randomUUID(),
        text: (body.value as { text: string }).text,
        position: nextPosition(listShoppingItems(deps.db)),
        createdAt: now.toISOString(),
        updatedAt: now.toISOString(),
      }
      insertShoppingItem(deps.db, item)
      return item
    })
    return jsonReply(201, created)
  })

  router.add('PATCH', '/api/shopping-list/:id', async (request, params) => {
    const id = params.id ?? ''
    const existing = getShoppingItem(deps.db, id) ?? notFound()
    const body = await readBody(request)
    if (!body.ok) return body.reply
    const problems = validateShoppingItem(body.value)
    if (problems.length > 0) return validationReply(problems)
    const updated = mutate(deps, 'shopping-list', id, (rev, now) => {
      void rev
      const next: ShoppingItem = {
        ...existing,
        text: (body.value as { text: string }).text,
        updatedAt: now.toISOString(),
      }
      updateShoppingItem(deps.db, next)
      return next
    })
    return jsonReply(200, updated)
  })

  router.add('PUT', '/api/shopping-list/order', async (request) => {
    const body = await readBody(request)
    if (!body.ok) return body.reply
    const problems = idsProblems(body.value)
    if (problems.length > 0) return validationReply(problems)
    const ids = (body.value as { ids: string[] }).ids
    const items = listShoppingItems(deps.db)
    const byId = new Map(items.map((item) => [item.id, item]))
    const submitted: ShoppingItem[] = []
    const unknown: FieldError[] = []
    ids.forEach((id, index) => {
      const item = byId.get(id)
      if (item === undefined) {
        unknown.push({
          field: `ids[${index}]`,
          message: `unknown shopping item ${JSON.stringify(id)}`,
        })
      } else {
        submitted.push(item)
      }
    })
    if (unknown.length > 0) return validationReply(unknown)
    const submittedIds = new Set(ids)
    // Omitted items keep their previous relative order (items is
    // position-ordered) and are appended after the submitted ids.
    const merged = [
      ...submitted,
      ...items.filter((item) => !submittedIds.has(item.id)),
    ]
    const ordered = mutate(deps, 'shopping-list', undefined, (rev, now) => {
      void rev
      return merged.map((item, index) => {
        const next: ShoppingItem = {
          ...item,
          position: index + 1,
          updatedAt: now.toISOString(),
        }
        updateShoppingItem(deps.db, next)
        return next
      })
    })
    return jsonReply(200, ordered)
  })

  router.add('DELETE', '/api/shopping-list/:id', (request, params) => {
    const id = params.id ?? ''
    const existing = getShoppingItem(deps.db, id) ?? notFound()
    mutate(deps, 'shopping-list', id, (rev, now) => {
      void rev
      deleteShoppingItem(deps.db, existing.id)
      // Renormalise: the survivors keep their relative order at 1..n.
      listShoppingItems(deps.db).forEach((item, index) => {
        updateShoppingItem(deps.db, {
          ...item,
          position: index + 1,
          updatedAt: now.toISOString(),
        })
      })
    })
    return emptyReply(204)
  })

  router.add(
    'POST',
    '/api/shopping-list/from-recipe/:recipeId',
    (request, params) => {
      const recipe = getRecipe(deps.db, params.recipeId ?? '') ?? notFound()
      const enabled = recipe.ingredients.filter((line) => line.enabled)
      if (enabled.length === 0) {
        // Nothing to append: no write, so no rev bump and no event.
        return jsonReply(201, [])
      }
      const created = mutate(deps, 'shopping-list', undefined, (rev, now) => {
        void rev
        let position = nextPosition(listShoppingItems(deps.db))
        return enabled.map((line) => {
          const item: ShoppingItem = {
            id: randomUUID(),
            text: line.text,
            position: position++,
            createdAt: now.toISOString(),
            updatedAt: now.toISOString(),
          }
          insertShoppingItem(deps.db, item)
          return item
        })
      })
      return jsonReply(201, created)
    },
  )
}
