// The scroll-restoration port (Task 2.8 step 1). The legacy
// src/components/scroll-restoration/index.jsx is the spec of record; this
// module ports its behavior to the hand-rolled router:
//
// - Positions are remembered per PATHNAME (the legacy getKey), not per
//   history entry, so in-app links (e.g. 'Back to Recipes') restore too,
//   not just the browser's back button.
// - On arrival at a path with a saved position, the restore is RETRIED
//   while the page grows (a ResizeObserver on <body>) until the position is
//   reached — screens render before their data has loaded and are too short
//   to scroll at first — or until the user takes over (USER_INPUT_EVENTS).
// - On arrival at a path with no saved position the screen starts at top
//   (the react-router push default the legacy app exhibits).
// - The browser's own scroll restoration is switched to 'manual' while the
//   app is mounted so it never fights this port.
//
// The pure parts (the position memory, the within-1px check, the arrival
// decision) are tested directly in Node in scroll-restoration.test.ts. The
// browser edges — the retry loop, the user-takeover listeners, the
// popstate save-on-away — live in use-scroll-restoration.ts and app.tsx and
// are verified end to end in tmp/verify-task-2.8.mjs.
//
// Interpretation call, flagged for owner review in the phase summary: the
// legacy app inherits react-router's sessionStorage persistence of scroll
// positions (a reload restores the position); this port keeps the memory
// in-memory only, so a reload starts at top like a cold launch.

export type ScrollPositions = Map<string, number>

export const createScrollPositions = (): ScrollPositions => new Map()

/** Remembers the scroll position under a pathname (overwrites on revisit). */
export const rememberScrollPosition = (
  positions: ScrollPositions,
  key: string,
  y: number,
): void => {
  positions.set(key, y)
}

/** The position saved for a pathname, or null when none was saved. */
export const savedScrollPosition = (
  positions: ScrollPositions,
  key: string,
): number | null => positions.get(key) ?? null

/**
 * Whether the current scroll position counts as the restored one — within
 * 1 px, because sub-pixel scrolling can leave scrollY a fraction off.
 */
export const isScrollRestored = (scrollY: number, position: number): boolean =>
  Math.abs(scrollY - position) <= 1

export type ArrivalDecision =
  | { readonly kind: 'keep' }
  | { readonly kind: 'top' }
  | { readonly kind: 'restore'; readonly position: number }

/**
 * What to do with the scroll on arriving at a path: keep it when there is
 * nothing to restore and the page is already at top; scroll to top when
 * there is no saved position and the page is scrolled (a new screen starts
 * at top); restore the saved position when one exists and is not reached.
 */
export const decideArrival = (
  position: number | null,
  scrollY: number,
): ArrivalDecision => {
  if (position === null)
    return scrollY === 0 ? { kind: 'keep' } : { kind: 'top' }
  return isScrollRestored(scrollY, position)
    ? { kind: 'keep' }
    : { kind: 'restore', position }
}

/**
 * The legacy user-takeover list: any of these events means the user is
 * scrolling (or about to), and the restore loop stops rather than fighting
 * them — the port never overrides a user's own scroll.
 */
export const USER_INPUT_EVENTS = [
  'wheel',
  'touchstart',
  'pointerdown',
  'keydown',
] as const
