import { useCollection, useDoc } from '../../data/hooks.ts'
import { optimisticMutation, request } from '../../data/index.ts'
import { useOnline } from '../../online.ts'
import { navigate } from '../../router.ts'
import { showToast } from '../../toast.ts'
import {
  MEALS,
  planDayHeading,
  recipesGate,
  withPlanFields,
  withoutDay,
} from './helpers.ts'
import { MealValueView, RecipesErrorAlert } from './meal-value.tsx'
import { isCalendarDate } from '@rm5k/shared/dates'
import { capitalise } from '@rm5k/shared/string'
import type { MealPlan } from '@rm5k/shared/types'
import { useEffect, useState } from 'react'

import { ConfirmDialog } from '../../components/confirm-dialog.tsx'
import { Link } from '../../components/link.tsx'

// The meal-plan edit screen (spec §5.3, brief step 4; the legacy
// src/pages/meal-plans/edit.jsx is the spec of record): name + start date
// (a date input, isCalendarDate-checked before sending; PATCH { name?,
// startDate? } — an empty date input sends startDate: null, which clears
// it), add day (POST /:id/days), delete day behind a confirm dialog
// (DELETE /:id/days/:dayId — the server renumbers by array order), and
// each meal set to free text or a recipe through the select-recipe page
// (/meal-plans/select-recipe/:planId/:day/:meal — the free-text entry
// lives there, per brief step 5). Mutations run through the data layer's
// optimisticMutation with the pure transforms of helpers.ts (optimistic
// apply + rollback + toast on failure).
//
// Unlike the legacy screen (which disabled "Add a day" until a start date
// was set), the phase-1 API accepts days on a null-startDate plan and the
// list/view screens render such plans without dates — so add-day stays
// enabled (interpretation call, flagged in the task report).

type FormState = {
  name: string
  startDate: string
}

const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error)

export const MealPlanEdit = (props: { readonly id: string }) => {
  const state = useCollection('meal-plans')
  const plan = useDoc('meal-plans', props.id)
  const recipesState = useCollection('recipes')
  const [form, setForm] = useState<FormState | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [deleteDayId, setDeleteDayId] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  // Offline read mode (Task 3.3): Save, Add a day and Delete day disable
  // while offline. The meal Select/Change buttons only navigate to the
  // select-recipe screen (a read); the PUTs they lead to are disabled
  // there, so these stay enabled and offline read mode keeps working.
  const online = useOnline()

  // Initialize the form once the plan loads — and never clobber a dirty
  // form afterwards: an SSE revalidate landing mid-edit must not overwrite
  // the values the user is still editing (the same rule the recipe edit
  // screen follows).
  useEffect(() => {
    if (plan !== null && form === null) {
      setForm({ name: plan.name, startDate: plan.startDate ?? '' })
    }
  }, [plan, form])

  if (state.status === 'error') return <p role="alert">{state.error}</p>
  if (state.data === null) return <p className="loading">Loading…</p>
  if (plan === null) {
    return <p role="alert">No meal plan with id {props.id}.</p>
  }
  if (form === null) return <p className="loading">Loading…</p>
  // The recipes-collection gate (review fix round 1 — fail loudly): a
  // failed load with no cached data is a role=alert error with a Retry,
  // never an eternal "Loading…"; while loading, recipe references render a
  // muted loading hint (see meal-value.tsx).
  const gate = recipesGate(recipesState)
  if (gate.kind === 'error') return <RecipesErrorAlert message={gate.message} />
  const recipes = gate.kind === 'ready' ? gate.recipes : null
  const locale = navigator.language

  const save = async (): Promise<void> => {
    setBusy(true)
    setError(null)
    // The client trims before sending (the shared forms constraint); the
    // date input's value is already YYYY-MM-DD or '' — '' means "no start",
    // sent as startDate: null, which clears it.
    const name = form.name.trim()
    if (name === '') {
      setError('Name must not be empty.')
      setBusy(false)
      return
    }
    const startDate = form.startDate === '' ? null : form.startDate
    if (startDate !== null && !isCalendarDate(startDate)) {
      setError('Start date must be a real calendar date (YYYY-MM-DD).')
      setBusy(false)
      return
    }
    try {
      await optimisticMutation(
        'meal-plans',
        (data) =>
          data.map((each) =>
            each.id === plan.id
              ? withPlanFields(each, { name, startDate })
              : each,
          ),
        () =>
          request<MealPlan>(`/api/meal-plans/${plan.id}`, {
            method: 'PATCH',
            body: { name, startDate },
          }),
      )
      showToast('Saved')
    } catch (error) {
      setError(`Couldn’t save: ${messageOf(error)}`)
    } finally {
      setBusy(false)
    }
  }

  const addDay = async (): Promise<void> => {
    setBusy(true)
    setError(null)
    try {
      await optimisticMutation('meal-plans', null, () =>
        request<MealPlan>(`/api/meal-plans/${plan.id}/days`, {
          method: 'POST',
        }),
      )
    } catch (error) {
      setError(`Couldn’t add the day: ${messageOf(error)}`)
    } finally {
      setBusy(false)
    }
  }

  const removeDay = async (): Promise<void> => {
    const dayId = deleteDayId
    setDeleteDayId(null)
    if (dayId === null) return
    setBusy(true)
    setError(null)
    try {
      await optimisticMutation(
        'meal-plans',
        (data) =>
          data.map((each) =>
            each.id === plan.id ? withoutDay(each, dayId) : each,
          ),
        () =>
          request<MealPlan>(`/api/meal-plans/${plan.id}/days/${dayId}`, {
            method: 'DELETE',
          }),
      )
    } catch (error) {
      showToast(`Couldn’t delete the day: ${messageOf(error)}`)
    } finally {
      setBusy(false)
    }
  }

  const deleteDayIndex = plan.days.findIndex((day) => day.id === deleteDayId)

  return (
    <section>
      <div className="toolbar">
        <Link to={`/meal-plans/${plan.id}`}>← Cancel</Link>
        <h1>Edit meal plan</h1>
      </div>

      {error !== null && <p role="alert">{error}</p>}

      <ConfirmDialog
        open={deleteDayId !== null}
        title="Delete day?"
        confirmText="Delete"
        onConfirm={() => {
          void removeDay()
        }}
        onCancel={() => setDeleteDayId(null)}
      >
        <p>The following day will be deleted from the meal plan:</p>
        <p>
          –{' '}
          {deleteDayIndex === -1
            ? ''
            : planDayHeading(plan, deleteDayIndex, locale)}
        </p>
      </ConfirmDialog>

      <form
        onSubmit={(event) => {
          event.preventDefault()
          void save()
        }}
      >
        <div className="field">
          <label htmlFor="edit-plan-name">Name</label>
          <input
            id="edit-plan-name"
            value={form.name}
            onChange={(event) => setForm({ ...form, name: event.target.value })}
          />
        </div>
        <div className="field">
          <label htmlFor="edit-plan-start">First day</label>
          <input
            id="edit-plan-start"
            type="date"
            value={form.startDate}
            onChange={(event) =>
              setForm({ ...form, startDate: event.target.value })
            }
          />
        </div>
        <button type="submit" disabled={busy || !online}>
          Save
        </button>
      </form>

      {plan.days.map((day, index) => (
        <div key={day.id} className="day-block">
          <div className="toolbar">
            <h2>{planDayHeading(plan, index, locale)}</h2>
            <button
              type="button"
              aria-label={`Delete day ${index + 1}`}
              onClick={() => setDeleteDayId(day.id)}
              disabled={busy || !online}
            >
              Delete day
            </button>
          </div>
          {MEALS.map((meal) => (
            <div key={meal} className="meal-edit-row">
              <span className="meal-label">{capitalise(meal)}:</span>
              <span className="meal-value">
                <MealValueView value={day[meal]} recipes={recipes} />
              </span>
              <button
                type="button"
                aria-label={`${day[meal] === null ? 'Select recipe' : 'Change'} day ${index + 1} ${meal}`}
                onClick={() =>
                  navigate(
                    `/meal-plans/select-recipe/${plan.id}/${index}/${meal}`,
                  )
                }
                disabled={busy}
              >
                {day[meal] === null ? 'Select recipe' : 'Change'}
              </button>
            </div>
          ))}
        </div>
      ))}

      {plan.days.length === 0 && (
        <p className="hint">
          This is an empty meal plan — set the first day above, then add days.
        </p>
      )}

      <div className="toolbar">
        <button
          type="button"
          onClick={() => {
            void addDay()
          }}
          disabled={busy || !online}
        >
          Add a day
        </button>
        <Link to={`/meal-plans/${plan.id}`}>Close</Link>
      </div>
    </section>
  )
}
