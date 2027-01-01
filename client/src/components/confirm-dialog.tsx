import { useEffect, useRef } from 'react'
import type { ReactNode } from 'react'

// The shared confirm dialog (brief: components/confirm-dialog, shared with
// the other screens) — a native <dialog> (showModal), so no focus-trap or
// backdrop code of our own. The legacy MUI Dialog is the behaviour spec:
// title, body, Cancel + a confirm button; Esc cancels.

export const ConfirmDialog = (props: {
  readonly open: boolean
  readonly title: string
  readonly children: ReactNode
  readonly confirmText: string
  readonly onConfirm: () => void
  readonly onCancel: () => void
}) => {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const dialog = ref.current
    if (dialog === null) return
    if (props.open && !dialog.open) dialog.showModal()
    if (!props.open && dialog.open) dialog.close()
  }, [props.open])
  return (
    <dialog
      ref={ref}
      className="dialog"
      onCancel={(event) => {
        // Esc: keep the open state owned by the parent, as with Cancel.
        event.preventDefault()
        props.onCancel()
      }}
    >
      <h2>{props.title}</h2>
      <div className="dialog-body">{props.children}</div>
      <div className="dialog-actions">
        <button type="button" onClick={props.onCancel}>
          Cancel
        </button>
        <button type="button" onClick={props.onConfirm} autoFocus>
          {props.confirmText}
        </button>
      </div>
    </dialog>
  )
}
