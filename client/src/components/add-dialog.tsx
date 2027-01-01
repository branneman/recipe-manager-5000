import { trimmedOrNull } from '../forms.ts'
import { useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'

// The shared add dialog (brief: components/add-dialog, shared with the
// other screens) — a native <dialog> with a name-only form, the legacy
// MUI AddDialog as the behaviour spec: submit with a name, Cancel, and an
// empty-after-trim name cancels (legacy: `if (!name) return onCancel()`).
// The name is trimmed before it leaves the dialog (the client trims before
// sending — the shared forms helper).

export const AddDialog = (props: {
  readonly open: boolean
  readonly title: string
  readonly onSubmit: (name: string) => void
  readonly onCancel: () => void
}) => {
  const ref = useRef<HTMLDialogElement>(null)
  const [name, setName] = useState('')
  useEffect(() => {
    const dialog = ref.current
    if (dialog === null) return
    if (props.open && !dialog.open) {
      setName('')
      dialog.showModal()
    }
    if (!props.open && dialog.open) dialog.close()
  }, [props.open])
  const submit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault()
    const trimmed = trimmedOrNull(name)
    if (trimmed === null) {
      props.onCancel()
      return
    }
    props.onSubmit(trimmed)
  }
  return (
    <dialog
      ref={ref}
      className="dialog"
      onCancel={(event) => {
        event.preventDefault()
        props.onCancel()
      }}
    >
      <form
        onSubmit={(event) => {
          submit(event)
        }}
      >
        <h2>{props.title}</h2>
        <div className="field">
          <label htmlFor="add-dialog-name">Name</label>
          <input
            id="add-dialog-name"
            name="name"
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
        </div>
        <div className="dialog-actions">
          <button type="button" onClick={props.onCancel}>
            Cancel
          </button>
          <button type="submit">Add</button>
        </div>
      </form>
    </dialog>
  )
}
