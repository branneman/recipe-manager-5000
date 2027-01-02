import { updateOrder } from '@rm5k/shared/shopping-order'
import type { ShoppingItem } from '@rm5k/shared/types'

// The shopping-list screen's pure logic (brief steps 1-2): the display order,
// the order computation behind drag-and-drop and the move up/down fallback, the
// optimistic reorder preview (built on updateOrder, the legacy port in
// @rm5k/shared/shopping-order — the legacy code is the behaviour spec of
// record), the full-list order PUT payload, the optimistic text edit, and the
// drag hit-testing / auto-scroll maths. Everything here is pure and tested
// directly in Node — the screen is the thin I/O edge over these functions.

/** The display order: position ascending, without mutating the input. */
export const sortByPosition = (
  items: readonly ShoppingItem[],
): ShoppingItem[] => items.slice().sort((a, b) => a.position - b.position)

/**
 * The optimistic reorder preview: the list with the item at `fromPosition`
 * moved to `toPosition`, positions renumbered 1..n. Built on the shared
 * updateOrder port, which works on the legacy `order` field — the adapter
 * maps position → order and back. The input is sorted by position first: the
 * store's array order is never trusted. Throws (via the port) when no item
 * has the from position — fail loudly, never a silent corruption.
 */
export const reorderPreview = (
  items: readonly ShoppingItem[],
  fromPosition: number,
  toPosition: number,
): ShoppingItem[] => {
  const ported = sortByPosition(items).map((each) => ({
    ...each,
    order: each.position,
  }))
  return updateOrder(fromPosition, toPosition, ported).map((each) => {
    const { order, ...rest } = each
    return { ...rest, position: order }
  })
}

/**
 * The move up/down fallback (brief step 2): the preview with the item moved
 * one position towards the given direction, or null at the list boundary or
 * for an unknown id — the screen disables the button there and never sends.
 * The target is the neighbour's own position, so non-contiguous positions
 * still move exactly one slot.
 */
export const movePreview = (
  items: readonly ShoppingItem[],
  id: string,
  direction: 'up' | 'down',
): ShoppingItem[] | null => {
  const sorted = sortByPosition(items)
  const index = sorted.findIndex((each) => each.id === id)
  if (index === -1) return null
  const current = sorted[index]
  const neighbour = direction === 'up' ? sorted[index - 1] : sorted[index + 1]
  if (current === undefined || neighbour === undefined) return null
  return reorderPreview(sorted, current.position, neighbour.position)
}

/**
 * The optimistic transform at order-commit time: the store's current data
 * ordered like the reference preview, positions renumbered 1..n. Doc fields
 * come from the store data (fresher than the render-time preview); docs the
 * reference omits keep their relative order appended at the end — the same
 * merge semantics the server applies (spec §7.3), so a concurrently added
 * item is never dropped locally either; reference ids the store no longer
 * holds are skipped.
 */
export const reorderToMatch = (
  data: readonly ShoppingItem[],
  reference: readonly ShoppingItem[],
): ShoppingItem[] => {
  const byId = new Map(data.map((each) => [each.id, each]))
  const matched: ShoppingItem[] = []
  const seen = new Set<string>()
  for (const each of reference) {
    const doc = byId.get(each.id)
    if (doc === undefined || seen.has(doc.id)) continue
    seen.add(doc.id)
    matched.push(doc)
  }
  for (const doc of data) {
    if (!seen.has(doc.id)) matched.push(doc)
  }
  return matched.map((doc, index) => ({ ...doc, position: index + 1 }))
}

/** The full-list order PUT payload: every id in position order. */
export const idsInOrder = (items: readonly ShoppingItem[]): string[] =>
  sortByPosition(items).map((each) => each.id)

/**
 * The optimistic transform behind the inline text edit (PATCH): the matching
 * item with its text replaced, every other field — and every other item —
 * untouched. An absent id returns a copy of the data.
 */
export const withText = (
  items: readonly ShoppingItem[],
  id: string,
  text: string,
): ShoppingItem[] =>
  items.map((each) => (each.id === id ? { ...each, text } : each))

/** The inline-save decision (fix round 1, review finding): what saveEdit does with the editor's text. */
export type SaveDecision =
  | { readonly kind: 'send'; readonly text: string }
  | { readonly kind: 'unchanged' }
  | { readonly kind: 'empty' }

/**
 * Decides what an inline save does with the editor's raw text, given the
 * item's current text. `send` carries the trimmed text to PATCH; `unchanged`
 * closes the editor without a request (nothing to write); `empty` — empty or
 * whitespace after trimming — keeps the editor OPEN with the visible
 * validation hint and sends nothing: the phase-1 API rejects empty text
 * (400), and a silent no-op would swallow the user's edit (plan constraint:
 * no silent error handling — fail loudly). The server 400 stays as backstop.
 */
export const decideSave = (
  rawText: string,
  originalText: string,
): SaveDecision => {
  const text = rawText.trim()
  if (text === '') return { kind: 'empty' }
  if (text === originalText) return { kind: 'unchanged' }
  return { kind: 'send', text }
}

/** One rendered row's vertical span, for drag hit-testing. */
export type RowBox = {
  readonly position: number
  readonly top: number
  readonly bottom: number
}

/**
 * The position of the row whose vertical span contains y (top inclusive,
 * bottom exclusive), or null when the pointer is outside every row — the
 * drag preview then keeps its current order.
 */
export const dragTargetPosition = (
  rows: readonly RowBox[],
  y: number,
): number | null => {
  for (const row of rows) {
    if (y >= row.top && y < row.bottom) return row.position
  }
  return null
}

/**
 * The auto-scroll step while dragging near a viewport edge: 0 in the middle,
 * a signed pixel step inside the edge zone, stronger the closer to the edge
 * (bounded by edge/4). The drag loop applies it with window.scrollBy.
 */
export const autoScrollStep = (
  y: number,
  viewportHeight: number,
  edge = 64,
): number => {
  if (y < edge) return -Math.max(1, Math.round((edge - y) / 4))
  if (y > viewportHeight - edge) {
    return Math.max(1, Math.round((y - (viewportHeight - edge)) / 4))
  }
  return 0
}
