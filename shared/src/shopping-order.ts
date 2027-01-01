// Port of updateOrder from src/pages/shopping-list/index.jsx — the legacy code
// is the behaviour spec of record.

/** Minimal ordered-item shape updateOrder needs. */
export interface OrderedItem {
  id?: string
  order?: number
}

/**
 * Port of the legacy ramda implementation:
 * start = slice(0, fromOrder - 1); item = find(propEq(fromOrder, 'order'));
 * end = slice(fromOrder, Infinity); ys = insert(toOrder - 1, item, start + end);
 * then renumber orders 1..n.
 *
 * ramda's insert clamps out-of-range indices (negative or >= length) to the
 * end of the list — preserved. One deliberate deviation: when no item has the
 * from order, the legacy ramda code silently corrupted the list (assoc on
 * undefined yields {order}); per the house rule "fail loudly" this port throws.
 */
export const updateOrder = <T extends OrderedItem>(
  fromOrder: number,
  toOrder: number,
  xs: readonly T[],
): T[] => {
  const start = xs.slice(0, fromOrder - 1)
  const item = xs.find((x) => x.order === fromOrder)
  if (item === undefined) {
    throw new Error(`updateOrder: no item with order ${fromOrder}`)
  }
  const end = xs.slice(fromOrder)
  const combined = [...start, ...end]

  const idx = toOrder - 1
  const at = idx < combined.length && idx >= 0 ? idx : combined.length
  const ys = [...combined.slice(0, at), item, ...combined.slice(at)]

  return ys.map((x, i) => ({ ...x, order: i + 1 }))
}
