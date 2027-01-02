import { useCollection } from '../../data/hooks.ts'
import { optimisticMutation, request } from '../../data/index.ts'
import { removeDocs } from '../../data/optimistic.ts'
import { useOnline } from '../../online.ts'
import { showToast } from '../../toast.ts'
import {
  autoScrollStep,
  decideSave,
  dragTargetPosition,
  idsInOrder,
  movePreview,
  reorderPreview,
  reorderToMatch,
  sortByPosition,
  withText,
} from './helpers.ts'
import type { RowBox } from './helpers.ts'
import type { ShoppingItem } from '@rm5k/shared/types'
import { useEffect, useRef, useState } from 'react'

// The shopping-list screen (spec §5.3, brief steps 1-2; the legacy
// src/pages/shopping-list/index.jsx + src/components/shopping-list/item.jsx
// are the spec of record): items sorted by position; an add input that POSTs
// the trimmed text and opens inline editing on the new item with focus;
// inline text edit (Enter or blur saves, Escape cancels) through PATCH with
// an optimistic apply + rollback; delete through DELETE with an optimistic
// removal; drag to reorder by a per-row handle (pointer events, touch +
// mouse, auto-scroll near the viewport edges) with the move up/down buttons
// in edit mode as the accessible fallback. Every order write sends the FULL
// id list to PUT /api/shopping-list/order; the server merges (never deletes)
// and the SSE refetch reconciles — the client never trusts its local order
// (Review Focus 4). All mutations run through the data layer's
// optimisticMutation (the global 401 path included); failures roll back and
// toast. The pure logic lives in helpers.ts.
//
// One deliberate deviation from the legacy add flow: the legacy app created
// an EMPTY item and edited it inline, but the phase-1 API rejects text empty
// after trimming (boundary trim policy), so the add input carries the text
// and the inline editing opens on the created item for immediate refinement.

const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error)

/** One drag session: the dragged id, its original and current position, and the live preview array. */
type DragState = {
  readonly id: string
  readonly fromPosition: number
  readonly position: number
  readonly items: ShoppingItem[]
}

export const ShoppingList = () => {
  const state = useCollection('shopping-list')
  if (state.status === 'error') return <p role="alert">{state.error}</p>
  const items = state.data
  if (items === null) return <p className="loading">Loading…</p>
  return <ShoppingListView items={items} />
}

const ShoppingListView = (props: {
  readonly items: readonly ShoppingItem[]
}) => {
  const items = props.items
  const [addText, setAddText] = useState('')
  const [editingId, setEditingId] = useState<string | null>(null)
  const [editText, setEditText] = useState('')
  const [busy, setBusy] = useState(false)
  const [dragState, setDragState] = useState<DragState | null>(null)
  const listRef = useRef<HTMLUListElement>(null)
  const editInputRef = useRef<HTMLInputElement>(null)
  const pointerYRef = useRef(0)
  // Offline read mode (Task 3.3): every mutating control — add, inline
  // edit, delete, the move buttons and the drag handle — disables while
  // offline. A drag that STARTED online and drops offline no-ops with a
  // toast: the order PUT throws the data layer's OfflineError before fetch
  // and the optimistic reorder rolls back (Review Focus 3).
  const online = useOnline()
  // The drop/cancel callbacks the window listeners call — synced every
  // render so they always see the latest drag state and items.
  const dropRef = useRef<() => void>(() => {})
  const cancelRef = useRef<() => void>(() => {})

  const dragging = dragState !== null
  const sorted = sortByPosition(items)
  const displayed = dragState !== null ? dragState.items : sorted

  // Focus the inline input when a row enters edit mode (the add flow lands
  // here too — spec §5.3: add opens inline editing with focus).
  useEffect(() => {
    if (editingId !== null) editInputRef.current?.focus()
  }, [editingId])

  // A row deleted from under the edit (another tab, an SSE refetch) closes
  // the editor instead of dangling.
  useEffect(() => {
    if (editingId !== null && !items.some((each) => each.id === editingId)) {
      setEditingId(null)
    }
  }, [items, editingId])

  useEffect(() => {
    dropRef.current = () => {
      const current = dragState
      setDragState(null)
      // Dropped where the drag started: no write.
      if (current === null || current.position === current.fromPosition) return
      void commitOrder(current.items)
    }
    cancelRef.current = () => setDragState(null)
  })

  // The drag session's window-level listeners + the auto-scroll loop. The
  // loop re-hit-tests every frame, so auto-scrolling under a stationary
  // pointer still updates the preview; pointermove updates it immediately.
  useEffect(() => {
    if (!dragging) return
    const updateTarget = (y: number): void => {
      const list = listRef.current
      if (list === null) return
      const rows: RowBox[] = Array.from(
        list.querySelectorAll<HTMLElement>('[data-position]'),
      ).map((el) => {
        const rect = el.getBoundingClientRect()
        return {
          position: Number(el.dataset.position),
          top: rect.top,
          bottom: rect.bottom,
        }
      })
      const target = dragTargetPosition(rows, y)
      if (target === null) return
      setDragState((prev) => {
        if (prev === null || target === prev.position) return prev
        return {
          ...prev,
          position: target,
          items: reorderPreview(prev.items, prev.position, target),
        }
      })
    }
    let frame = 0
    const tick = (): void => {
      const y = pointerYRef.current
      const step = autoScrollStep(y, window.innerHeight)
      if (step !== 0) window.scrollBy(0, step)
      updateTarget(y)
      frame = requestAnimationFrame(tick)
    }
    const onPointerMove = (event: PointerEvent): void => {
      pointerYRef.current = event.clientY
      updateTarget(event.clientY)
    }
    const onPointerUp = (): void => dropRef.current()
    const onPointerCancel = (): void => cancelRef.current()
    window.addEventListener('pointermove', onPointerMove)
    window.addEventListener('pointerup', onPointerUp)
    window.addEventListener('pointercancel', onPointerCancel)
    frame = requestAnimationFrame(tick)
    return () => {
      cancelAnimationFrame(frame)
      window.removeEventListener('pointermove', onPointerMove)
      window.removeEventListener('pointerup', onPointerUp)
      window.removeEventListener('pointercancel', onPointerCancel)
    }
  }, [dragging])

  // The order write: the full id list in the preview's order. The optimistic
  // transform re-orders whatever the store holds at commit time like the
  // preview (concurrent additions survive locally too); the PUT response is
  // deliberately not applied — the server is authoritative and the SSE
  // refetch reconciles (Review Focus 4).
  const commitOrder = async (
    preview: readonly ShoppingItem[],
  ): Promise<void> => {
    setBusy(true)
    try {
      await optimisticMutation(
        'shopping-list',
        (data) => reorderToMatch(data, preview),
        async () => {
          await request<ShoppingItem[]>('/api/shopping-list/order', {
            method: 'PUT',
            body: { ids: idsInOrder(preview) },
          })
          return null
        },
      )
    } catch (error) {
      showToast(`Couldn’t reorder the list: ${messageOf(error)}`)
    } finally {
      setBusy(false)
    }
  }

  const add = async (): Promise<void> => {
    const text = addText.trim()
    if (text === '') return
    setBusy(true)
    try {
      const created = await optimisticMutation('shopping-list', null, () =>
        request<ShoppingItem>('/api/shopping-list', {
          method: 'POST',
          body: { text },
        }),
      )
      setAddText('')
      if (created !== null) {
        setEditText(created.text)
        setEditingId(created.id)
      }
    } catch (error) {
      showToast(`Couldn’t add the item: ${messageOf(error)}`)
    } finally {
      setBusy(false)
    }
  }

  const startEdit = (item: ShoppingItem): void => {
    setEditText(item.text)
    setEditingId(item.id)
  }

  const cancelEdit = (): void => setEditingId(null)

  // Blur or Enter saves. The decision is pure (decideSave): an empty-after-
  // trim text keeps the editor OPEN with the visible validation hint below
  // and sends nothing — never a silent no-op that swallows the user's edit
  // (fix round 1, review finding; plan constraint: fail loudly). The server's
  // 400-on-empty stays as backstop. An unchanged text closes without a
  // request; a gone item closes (the prune effect covers it too).
  const saveEdit = async (): Promise<void> => {
    const id = editingId
    if (id === null) return
    const item = items.find((each) => each.id === id)
    if (item === undefined) {
      setEditingId(null)
      return
    }
    const decision = decideSave(editText, item.text)
    if (decision.kind === 'empty') return
    setEditingId(null)
    if (decision.kind === 'unchanged') return
    setBusy(true)
    try {
      await optimisticMutation(
        'shopping-list',
        (data) => withText(data, id, decision.text),
        () =>
          request<ShoppingItem>(`/api/shopping-list/${id}`, {
            method: 'PATCH',
            body: { text: decision.text },
          }),
      )
    } catch (error) {
      showToast(`Couldn’t save the item: ${messageOf(error)}`)
    } finally {
      setBusy(false)
    }
  }

  const remove = async (id: string): Promise<void> => {
    setBusy(true)
    try {
      await optimisticMutation(
        'shopping-list',
        (data) => removeDocs(data, [id]),
        () => request<null>(`/api/shopping-list/${id}`, { method: 'DELETE' }),
      )
    } catch (error) {
      showToast(`Couldn’t delete the item: ${messageOf(error)}`)
    } finally {
      setBusy(false)
    }
  }

  const move = (id: string, direction: 'up' | 'down'): void => {
    const preview = movePreview(items, id, direction)
    if (preview === null) return
    void commitOrder(preview)
  }

  return (
    <section>
      <h1>Shopping list</h1>
      <ul className="shopping-list" ref={listRef}>
        {displayed.map((item, index) => {
          const editing = editingId === item.id
          return (
            <li
              key={item.id}
              data-position={item.position}
              className={
                dragState?.id === item.id ? 'item-row dragging' : 'item-row'
              }
              onBlur={(event) => {
                if (!editing) return
                const next = event.relatedTarget
                // Focus moving to another control inside the same row (the
                // move or delete buttons) is not a save.
                if (
                  next instanceof Node &&
                  event.currentTarget.contains(next)
                ) {
                  return
                }
                void saveEdit()
              }}
            >
              <button
                type="button"
                className="drag-handle"
                aria-label={`Drag to reorder ${item.text}`}
                disabled={busy || dragging || !online}
                onPointerDown={(event) => {
                  if (dragging) return
                  if (event.pointerType === 'mouse' && event.button !== 0) {
                    return
                  }
                  event.preventDefault()
                  pointerYRef.current = event.clientY
                  setDragState({
                    id: item.id,
                    fromPosition: item.position,
                    position: item.position,
                    items: sorted,
                  })
                }}
              >
                ↕
              </button>
              {editing ? (
                <>
                  <input
                    ref={editInputRef}
                    className="item-edit-input"
                    value={editText}
                    aria-label={`Edit ${item.text}`}
                    aria-invalid={editText.trim() === ''}
                    disabled={busy || !online}
                    onChange={(event) => setEditText(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') {
                        event.preventDefault()
                        void saveEdit()
                      } else if (event.key === 'Escape') {
                        event.preventDefault()
                        cancelEdit()
                      }
                    }}
                  />
                  {editText.trim() === '' && (
                    <p className="item-hint" role="alert">
                      Item text cannot be empty.
                    </p>
                  )}
                </>
              ) : (
                <button
                  type="button"
                  className="item-text"
                  disabled={busy || dragging || !online}
                  onClick={() => startEdit(item)}
                >
                  {item.text}
                </button>
              )}
              {editing && (
                <>
                  <button
                    type="button"
                    className="move-button"
                    aria-label={`Move ${item.text} up`}
                    disabled={busy || dragging || !online || index === 0}
                    onClick={() => move(item.id, 'up')}
                  >
                    ↑
                  </button>
                  <button
                    type="button"
                    className="move-button"
                    aria-label={`Move ${item.text} down`}
                    disabled={
                      busy ||
                      dragging ||
                      !online ||
                      index === displayed.length - 1
                    }
                    onClick={() => move(item.id, 'down')}
                  >
                    ↓
                  </button>
                </>
              )}
              <button
                type="button"
                className="item-delete"
                aria-label={`Delete ${item.text}`}
                disabled={busy || dragging || !online}
                onClick={() => void remove(item.id)}
              >
                Delete
              </button>
            </li>
          )
        })}
      </ul>
      {displayed.length === 0 && (
        <p className="hint">No items yet — add the first one below.</p>
      )}
      <form
        className="shopping-add"
        onSubmit={(event) => {
          event.preventDefault()
          void add()
        }}
      >
        <div className="field">
          <label htmlFor="shopping-add-input">Add item</label>
          <input
            id="shopping-add-input"
            value={addText}
            disabled={busy || !online}
            onChange={(event) => setAddText(event.target.value)}
          />
        </div>
        <button
          type="submit"
          disabled={busy || !online || addText.trim() === ''}
        >
          Add
        </button>
      </form>
    </section>
  )
}
