import {
  deleteMealPlan,
  getMealPlan,
  insertMealPlan,
  listMealPlans,
  updateMealPlan,
} from '../db/queries.ts'
import { emptyReply, jsonReply } from '../http/reply.ts'
import type { Router } from '../http/router.ts'
import {
  isRecord,
  mutate,
  notFound,
  readBody,
  validationReply,
} from './common.ts'
import type { ApiDeps } from './common.ts'
import type { Day, MealPlan, MealValue } from '@rm5k/shared/types'
import { validateMealPlan, validateMealValue } from '@rm5k/shared/validate'
import { randomUUID } from 'node:crypto'

// The meal-plan routes of spec §7.3. POST {name} writes start_date NULL and
// days '[]' (ruling G / R-1.1-1: a plan added via the name dialog has no
// start until edited). PATCH uses validateMealPlan's partial mode
// ({partial: true}); POST uses full mode (ruling F). Meal puts validate
// {value} with validateMealValue; a recipeId is NOT checked against the
// recipes table — dangling references exist in the legacy data (spec §5.2)
// and the client renders them as a muted non-link "(recipe deleted)"
// placeholder (plan-author call, flagged for owner review), never as free
// text. A POST/PATCH body carrying a
// `days` field is rejected by validateMealPlan (phase-2 call) with a
// pointer at the day endpoints below — days are only ever written through
// them.

const MEALS = ['breakfast', 'lunch', 'dinner'] as const

type Meal = (typeof MEALS)[number]

const isMeal = (value: string | undefined): value is Meal =>
  value !== undefined && (MEALS as readonly string[]).includes(value)

export const addMealPlanRoutes = (router: Router, deps: ApiDeps): void => {
  router.add('GET', '/api/meal-plans', () => {
    return jsonReply(200, listMealPlans(deps.db))
  })

  router.add('GET', '/api/meal-plans/:id', (_request, params) => {
    const plan = getMealPlan(deps.db, params.id ?? '') ?? notFound()
    return jsonReply(200, plan)
  })

  router.add('POST', '/api/meal-plans', async (request) => {
    const body = await readBody(request)
    if (!body.ok) return body.reply
    const problems = validateMealPlan(body.value)
    if (problems.length > 0) return validationReply(problems)
    const id = randomUUID()
    const created = mutate(deps, 'meal-plans', id, (rev, now) => {
      const plan: MealPlan = {
        id,
        name: (body.value as { name: string }).name,
        startDate: null,
        days: [],
        rev,
        updatedAt: now.toISOString(),
      }
      insertMealPlan(deps.db, plan)
      return plan
    })
    return jsonReply(201, created)
  })

  router.add('PATCH', '/api/meal-plans/:id', async (request, params) => {
    const id = params.id ?? ''
    const existing = getMealPlan(deps.db, id) ?? notFound()
    const body = await readBody(request)
    if (!body.ok) return body.reply
    const problems = validateMealPlan(body.value, { partial: true })
    if (problems.length > 0) return validationReply(problems)
    const input = body.value as { name?: string; startDate?: string | null }
    const updated = mutate(deps, 'meal-plans', id, (rev, now) => {
      const next: MealPlan = {
        ...existing,
        name: input.name ?? existing.name,
        startDate:
          input.startDate === undefined ? existing.startDate : input.startDate,
        rev,
        updatedAt: now.toISOString(),
      }
      updateMealPlan(deps.db, next)
      return next
    })
    return jsonReply(200, updated)
  })

  router.add('POST', '/api/meal-plans/:id/days', (request, params) => {
    const id = params.id ?? ''
    const existing = getMealPlan(deps.db, id) ?? notFound()
    const updated = mutate(deps, 'meal-plans', id, (rev, now) => {
      const day: Day = {
        id: randomUUID(),
        breakfast: null,
        lunch: null,
        dinner: null,
      }
      const next: MealPlan = {
        ...existing,
        days: [...existing.days, day],
        rev,
        updatedAt: now.toISOString(),
      }
      updateMealPlan(deps.db, next)
      return next
    })
    return jsonReply(200, updated)
  })

  router.add('DELETE', '/api/meal-plans/:id/days/:dayId', (request, params) => {
    const id = params.id ?? ''
    const existing = getMealPlan(deps.db, id) ?? notFound()
    const dayId = params.dayId ?? ''
    if (!existing.days.some((day) => day.id === dayId)) notFound()
    const updated = mutate(deps, 'meal-plans', id, (rev, now) => {
      const next: MealPlan = {
        ...existing,
        days: existing.days.filter((day) => day.id !== dayId),
        rev,
        updatedAt: now.toISOString(),
      }
      updateMealPlan(deps.db, next)
      return next
    })
    return jsonReply(200, updated)
  })

  router.add(
    'PUT',
    '/api/meal-plans/:id/days/:dayId/:meal',
    async (request, params) => {
      const id = params.id ?? ''
      const existing = getMealPlan(deps.db, id) ?? notFound()
      const dayId = params.dayId ?? ''
      const meal = params.meal
      if (!isMeal(meal)) notFound()
      const dayIndex = existing.days.findIndex((day) => day.id === dayId)
      if (dayIndex === -1) notFound()
      const body = await readBody(request)
      if (!body.ok) return body.reply
      if (!isRecord(body.value)) {
        return validationReply([{ field: '$', message: 'must be an object' }])
      }
      const value = body.value.value
      const problems = validateMealValue(value)
      if (problems.length > 0) return validationReply(problems)
      const updated = mutate(deps, 'meal-plans', id, (rev, now) => {
        const days = existing.days.map((day, index) =>
          index === dayIndex ? { ...day, [meal]: value as MealValue } : day,
        )
        const next: MealPlan = {
          ...existing,
          days,
          rev,
          updatedAt: now.toISOString(),
        }
        updateMealPlan(deps.db, next)
        return next
      })
      return jsonReply(200, updated)
    },
  )

  router.add('DELETE', '/api/meal-plans/:id', (request, params) => {
    const id = params.id ?? ''
    const existing = getMealPlan(deps.db, id) ?? notFound()
    mutate(deps, 'meal-plans', id, () => {
      deleteMealPlan(deps.db, existing.id)
    })
    return emptyReply(204)
  })
}
