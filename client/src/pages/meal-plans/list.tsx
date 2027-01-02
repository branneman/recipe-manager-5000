import { useCollection } from '../../data/hooks.ts'
import { optimisticMutation, request } from '../../data/index.ts'
import { removeDocs } from '../../data/optimistic.ts'
import { useOnline } from '../../online.ts'
import { navigate } from '../../router.ts'
import { showToast } from '../../toast.ts'
import {
  currentDay,
  planDayHeading,
  planMetaLine,
  recipesGate,
  splitMealPlans,
} from './helpers.ts'
import { MealsTable, RecipesErrorAlert } from './meal-value.tsx'
import { todayLocal } from '@rm5k/shared/dates'
import type { MealPlan } from '@rm5k/shared/types'
import { useState } from 'react'

import { AddDialog } from '../../components/add-dialog.tsx'
import { ConfirmDialog } from '../../components/confirm-dialog.tsx'
import { Link } from '../../components/link.tsx'

// The meal-plan list screen (spec §5.3, brief step 2; the legacy
// src/pages/meal-plans/index.jsx + src/components/meal-plan/index.jsx are
// the spec of record): current plans first — today within start ..
// start + days − 1 — each showing today's meals (the day at
// dayIndex(startDate, today)); then the rest sorted by name. Plans with
// startDate: null render without current logic and without dates (never a
// crash — carried item). Add via the name dialog → POST { name } → the new
// plan's EDIT screen (the legacy add flow lands on edit, where the start
// date and days are added); delete behind a confirm dialog. Mutations run
// through the data layer's optimisticMutation (optimistic apply + rollback
// + the global 401 path).

const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error)

export const MealPlanList = () => {
  const state = useCollection('meal-plans')
  const recipesState = useCollection('recipes')
  const [addOpen, setAddOpen] = useState(false)
  const [deleteId, setDeleteId] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  // Offline read mode (Task 3.3): add and delete disable while offline.
  const online = useOnline()

  if (state.status === 'error') return <p role="alert">{state.error}</p>
  const plans = state.data
  if (plans === null) return <p className="loading">Loading…</p>
  // The recipes-collection gate (review fix round 1 — fail loudly): a
  // failed load with no cached data is surfaced as a role=alert error with
  // a Retry, never an eternal "Loading…". While the load is still in
  // flight, recipe references render a muted loading hint (MealValueView)
  // rather than falsely claiming they were deleted.
  const gate = recipesGate(recipesState)
  if (gate.kind === 'error') return <RecipesErrorAlert message={gate.message} />
  const recipes = gate.kind === 'ready' ? gate.recipes : null

  // The clock enters here, at the screen edge: "today" is the user's LOCAL
  // calendar date (todayLocal) — the one place local time enters the date
  // maths; everything downstream stays UTC-midnight (Review Focus 2).
  const today = todayLocal(new Date())
  const locale = navigator.language
  const { current, rest } = splitMealPlans(plans, today)

  const add = async (name: string): Promise<void> => {
    setAddOpen(false)
    setBusy(true)
    try {
      const created = await optimisticMutation('meal-plans', null, () =>
        request<MealPlan>('/api/meal-plans', {
          method: 'POST',
          body: { name },
        }),
      )
      // The legacy add flow lands on the new plan's EDIT screen
      // (src/pages/meal-plans/index.jsx handleAddDialogSubmit), where the
      // start date and the days are added.
      if (created !== null) navigate(`/meal-plans/edit/${created.id}`)
    } catch (error) {
      showToast(`Couldn’t add the meal plan: ${messageOf(error)}`)
    } finally {
      setBusy(false)
    }
  }

  const remove = async (): Promise<void> => {
    const id = deleteId
    setDeleteId(null)
    if (id === null) return
    setBusy(true)
    try {
      await optimisticMutation(
        'meal-plans',
        (data) => removeDocs(data, [id]),
        () => request<null>(`/api/meal-plans/${id}`, { method: 'DELETE' }),
      )
    } catch (error) {
      showToast(`Couldn’t delete the meal plan: ${messageOf(error)}`)
    } finally {
      setBusy(false)
    }
  }

  const planCard = (plan: MealPlan, showToday: boolean) => {
    const todayEntry = showToday ? currentDay(plan, today) : null
    return (
      <article key={plan.id} className="plan">
        <div className="toolbar">
          <h2>
            <Link to={`/meal-plans/${plan.id}`}>{plan.name}</Link>
          </h2>
          <button
            type="button"
            aria-label={`Delete ${plan.name}`}
            onClick={() => setDeleteId(plan.id)}
            disabled={busy || !online}
          >
            Delete
          </button>
        </div>
        <p className="plan-meta">{planMetaLine(plan, locale)}</p>
        {todayEntry !== null && (
          <div className="day-block">
            <h3>{planDayHeading(plan, todayEntry.index, locale)}</h3>
            <MealsTable day={todayEntry.day} recipes={recipes} />
          </div>
        )}
      </article>
    )
  }

  return (
    <section>
      <div className="toolbar">
        <h1>Meal plans</h1>
        <button
          type="button"
          onClick={() => setAddOpen(true)}
          disabled={busy || !online}
        >
          Add meal plan
        </button>
      </div>

      <AddDialog
        open={addOpen}
        title="Add meal plan"
        onSubmit={(name) => {
          void add(name)
        }}
        onCancel={() => setAddOpen(false)}
      />

      <ConfirmDialog
        open={deleteId !== null}
        title="Delete meal plan?"
        confirmText="Delete"
        onConfirm={() => {
          void remove()
        }}
        onCancel={() => setDeleteId(null)}
      >
        <p>
          The following meal plan will be deleted:{' '}
          {plans.find((plan) => plan.id === deleteId)?.name ?? ''}
        </p>
      </ConfirmDialog>

      {current.length > 0 && (
        <>
          <h2>Current meal plans</h2>
          {current.map((plan) => planCard(plan, true))}
        </>
      )}

      {rest.length > 0 && (
        <>
          <h2>Other meal plans</h2>
          {rest.map((plan) => planCard(plan, false))}
        </>
      )}

      {plans.length === 0 && (
        <p className="hint">No meal plans yet, create one now!</p>
      )}
    </section>
  )
}
