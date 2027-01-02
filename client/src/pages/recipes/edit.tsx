import { useCollection, useDoc } from '../../data/hooks.ts'
import { applyDoc, optimisticMutation, request } from '../../data/index.ts'
import { parseTagsInput, trimmedOrNull } from '../../forms.ts'
import { useOnline } from '../../online.ts'
import { navigate } from '../../router.ts'
import { showToast } from '../../toast.ts'
import { decideSaveError, mergeLines } from './helpers.ts'
import type { EditableLine, SaveErrorDecision } from './helpers.ts'
import type { IngredientLine, Recipe } from '@rm5k/shared/types'
import { useEffect, useState } from 'react'

import { Link } from '../../components/link.tsx'

// The recipe edit screen (spec §5.3, brief step 3; the legacy
// src/pages/recipes/edit.jsx is the spec of record): name, persons, time,
// tags (space-separated → normaliseTags via the forms helper), add/remove
// ingredient and step lines, notes, source. Save → PUT /api/recipes/:id
// with If-Match: <the recipe row's rev from GET> and the full body —
// 400 shows the field errors, 412 shows the "changed elsewhere" state
// offering refetch + re-apply (never a silent overwrite, Review Focus 3),
// success navigates to the view. Each line's enabled state survives the
// edit by id through the pure mergeLines helper; the client trims before
// sending through the shared forms helpers.

type FormState = {
  name: string
  persons: string
  timeMinutes: string
  tags: string
  notes: string
  source: string
  ingredients: EditableLine[]
  steps: EditableLine[]
}

type RecipeBody = {
  name: string
  persons: string | null
  timeMinutes: string | null
  tags: string[]
  notes: string | null
  source: string | null
  ingredients: IngredientLine[]
  steps: IngredientLine[]
}

const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error)

const fromRecipe = (recipe: Recipe): FormState => ({
  name: recipe.name,
  persons: recipe.persons ?? '',
  timeMinutes: recipe.timeMinutes ?? '',
  tags: recipe.tags.join(' '),
  notes: recipe.notes ?? '',
  source: recipe.source ?? '',
  ingredients: recipe.ingredients.map((line) => ({
    id: line.id,
    text: line.text,
  })),
  steps: recipe.steps.map((line) => ({ id: line.id, text: line.text })),
})

// The full-replace PUT body: every field trimmed (null when empty after
// trimming), tags normalised, lines merged through mergeLines (enabled
// preserved by id against the base recipe, blanks dropped).
const buildBody = (form: FormState, base: Recipe): RecipeBody => ({
  name: form.name.trim(),
  persons: trimmedOrNull(form.persons),
  timeMinutes: trimmedOrNull(form.timeMinutes),
  tags: parseTagsInput(form.tags),
  notes: trimmedOrNull(form.notes),
  source: trimmedOrNull(form.source),
  ingredients: mergeLines(base.ingredients, form.ingredients),
  steps: mergeLines(base.steps, form.steps),
})

export const RecipeEdit = (props: { readonly id: string }) => {
  const state = useCollection('recipes')
  const recipe = useDoc('recipes', props.id)
  const [form, setForm] = useState<FormState | null>(null)
  // The recipe snapshot the form was built from. The save's If-Match carries
  // THIS rev, not the live store's: an SSE revalidate landing mid-edit must
  // not hand the save a fresh rev that would silently overwrite a change
  // made elsewhere (Review Focus 3 — the 412 exists to surface exactly that).
  const [base, setBase] = useState<Recipe | null>(null)
  const [saveError, setSaveError] = useState<SaveErrorDecision | null>(null)
  const [busy, setBusy] = useState(false)
  // Offline read mode (Task 3.3): Save and the 412 re-apply (a PUT) disable
  // while offline. "Discard my changes and reload" only GETs, and the line
  // add/remove buttons only edit local form state, so they stay enabled.
  const online = useOnline()

  // Initialize the form once the recipe loads — and never clobber a dirty
  // form afterwards: the 412 refetch updates the store underneath the
  // values the user is still editing.
  useEffect(() => {
    if (recipe !== null && form === null) {
      setForm(fromRecipe(recipe))
      setBase(recipe)
    }
  }, [recipe, form])

  if (state.status === 'error') return <p role="alert">{state.error}</p>
  if (state.data === null) return <p className="loading">Loading…</p>
  if (recipe === null) {
    return <p role="alert">No recipe with id {props.id}.</p>
  }
  if (form === null || base === null) return <p className="loading">Loading…</p>

  const put = (rev: number, body: RecipeBody): Promise<Recipe | null> =>
    optimisticMutation('recipes', null, () =>
      request<Recipe>(`/api/recipes/${props.id}`, {
        method: 'PUT',
        body,
        ifMatch: String(rev),
      }),
    )

  const save = async (): Promise<void> => {
    setBusy(true)
    setSaveError(null)
    try {
      await put(base.rev, buildBody(form, base))
      navigate(`/recipe/${props.id}`)
    } catch (error) {
      setSaveError(decideSaveError(error))
    } finally {
      setBusy(false)
    }
  }

  const refetch = async (): Promise<Recipe | null> => {
    const fresh = await request<Recipe>(`/api/recipes/${props.id}`)
    if (fresh !== null) await applyDoc('recipes', fresh)
    return fresh
  }

  // The 412 flow, refetch + re-apply: the user's edited values are PUT
  // again against the fresh rev — the user has explicitly chosen to
  // re-apply onto the fresh data, so the base moves to it (a second 412
  // shows the state again; a later plain save keeps the fresh rev).
  const refetchAndReapply = async (): Promise<void> => {
    setBusy(true)
    try {
      const fresh = await refetch()
      if (fresh === null) {
        throw new Error('The recipe could not be refetched')
      }
      setBase(fresh)
      await put(fresh.rev, buildBody(form, fresh))
      navigate(`/recipe/${props.id}`)
    } catch (error) {
      setSaveError(decideSaveError(error))
    } finally {
      setBusy(false)
    }
  }

  const discardAndReload = async (): Promise<void> => {
    setBusy(true)
    try {
      const fresh = await refetch()
      if (fresh !== null) {
        setForm(fromRecipe(fresh))
        setBase(fresh)
      }
      setSaveError(null)
    } catch (error) {
      showToast(`Couldn’t refetch: ${messageOf(error)}`)
    } finally {
      setBusy(false)
    }
  }

  const updateLines = (
    field: 'ingredients' | 'steps',
    lines: EditableLine[],
  ): void => setForm({ ...form, [field]: lines })

  const lineEditor = (field: 'ingredients' | 'steps', heading: string) => (
    <>
      <h2>{heading}</h2>
      {form[field].map((line, index) => (
        <div key={line.id} className="line-row">
          <input
            aria-label={`${heading} line ${index + 1}`}
            value={line.text}
            onChange={(event) =>
              updateLines(
                field,
                form[field].map((each, eachIndex) =>
                  eachIndex === index
                    ? { ...each, text: event.target.value }
                    : each,
                ),
              )
            }
          />
          <button
            type="button"
            aria-label={`Remove ${heading} line ${index + 1}`}
            onClick={() =>
              updateLines(
                field,
                form[field].filter((_, eachIndex) => eachIndex !== index),
              )
            }
          >
            Remove
          </button>
        </div>
      ))}
      <button
        type="button"
        onClick={() =>
          updateLines(field, [
            ...form[field],
            { id: crypto.randomUUID(), text: '' },
          ])
        }
      >
        Add {field === 'ingredients' ? 'ingredient' : 'step'}
      </button>
    </>
  )

  return (
    <section>
      <div className="toolbar">
        <Link to={`/recipe/${props.id}`}>← Cancel</Link>
        <h1>Edit recipe</h1>
      </div>

      {saveError !== null && saveError.kind === 'stale' && (
        <div role="alert" className="stale">
          <p>
            This recipe changed elsewhere since you loaded it. Your edits are
            still in the form.
          </p>
          <button
            type="button"
            disabled={busy || !online}
            onClick={() => {
              void refetchAndReapply()
            }}
          >
            Refetch and re-apply my changes
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              void discardAndReload()
            }}
          >
            Discard my changes and reload
          </button>
        </div>
      )}
      {saveError !== null && saveError.kind === 'validation' && (
        <div role="alert">
          <p>Couldn’t save — please fix:</p>
          <ul>
            {saveError.fields.map((field) => (
              <li key={field.field}>
                {field.field}: {field.message}
              </li>
            ))}
          </ul>
        </div>
      )}
      {saveError !== null && saveError.kind === 'failed' && (
        <p role="alert">Couldn’t save: {saveError.message}</p>
      )}

      <form
        onSubmit={(event) => {
          event.preventDefault()
          void save()
        }}
      >
        <div className="field">
          <label htmlFor="edit-name">Name</label>
          <input
            id="edit-name"
            value={form.name}
            onChange={(event) => setForm({ ...form, name: event.target.value })}
          />
        </div>
        <div className="field">
          <label htmlFor="edit-persons">Persons</label>
          <input
            id="edit-persons"
            value={form.persons}
            onChange={(event) =>
              setForm({ ...form, persons: event.target.value })
            }
          />
        </div>
        <div className="field">
          <label htmlFor="edit-time">Time (minutes)</label>
          <input
            id="edit-time"
            value={form.timeMinutes}
            onChange={(event) =>
              setForm({ ...form, timeMinutes: event.target.value })
            }
          />
        </div>
        <div className="field">
          <label htmlFor="edit-tags">Tags (separated by spaces)</label>
          <input
            id="edit-tags"
            value={form.tags}
            onChange={(event) => setForm({ ...form, tags: event.target.value })}
          />
        </div>

        {lineEditor('ingredients', 'Ingredients')}
        {lineEditor('steps', 'Steps')}

        <div className="field">
          <label htmlFor="edit-notes">Notes</label>
          <textarea
            id="edit-notes"
            value={form.notes}
            onChange={(event) =>
              setForm({ ...form, notes: event.target.value })
            }
          />
        </div>
        <div className="field">
          <label htmlFor="edit-source">Source URL</label>
          <input
            id="edit-source"
            value={form.source}
            onChange={(event) =>
              setForm({ ...form, source: event.target.value })
            }
          />
        </div>

        <button type="submit" disabled={busy || !online}>
          Save &amp; close
        </button>
      </form>
    </section>
  )
}
