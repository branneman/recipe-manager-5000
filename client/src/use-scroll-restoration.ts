import {
  USER_INPUT_EVENTS,
  decideArrival,
  isScrollRestored,
  savedScrollPosition,
} from './scroll-restoration.ts'
import type { ScrollPositions } from './scroll-restoration.ts'
import { useEffect, useLayoutEffect } from 'react'

// The browser edge of the scroll-restoration port (Task 2.8 step 1; the
// pure decisions live in scroll-restoration.ts and are unit-tested). Two
// effects:
//
// 1. history.scrollRestoration = 'manual' while the app is mounted, so the
//    browser's own per-entry restoration never fights the port (the same
//    switch react-router's ScrollRestoration makes; restored to 'auto' on
//    unmount).
//
// 2. On every path change, the arrival decision: 'keep' does nothing;
//    'top' scrolls to the top once (a new screen starts at top); 'restore'
//    starts the legacy retry loop — a ResizeObserver on <body> re-applies
//    window.scrollTo(0, position) while the page grows (screens render
//    before their data loads and are too short to scroll at first), until
//    the position is reached or the user takes over (USER_INPUT_EVENTS:
//    wheel, touchstart, pointerdown, keydown). The loop never overrides a
//    user's own scroll.
//
// useLayoutEffect (not useEffect) for the arrival decision so the first
// scrollTo lands before the browser paints the new screen — no visible
// jump. Verified end to end in tmp/verify-task-2.8.mjs.

export const useScrollRestoration = (
  path: string,
  positions: ScrollPositions,
): void => {
  useEffect(() => {
    window.history.scrollRestoration = 'manual'
    return () => {
      window.history.scrollRestoration = 'auto'
    }
  }, [])

  useLayoutEffect(() => {
    const decision = decideArrival(
      savedScrollPosition(positions, path),
      window.scrollY,
    )
    if (decision.kind === 'keep') return
    if (decision.kind === 'top') {
      window.scrollTo(0, 0)
      return
    }
    const position = decision.position
    const stop = (): void => {
      observer.disconnect()
      for (const event of USER_INPUT_EVENTS) {
        window.removeEventListener(event, stop)
      }
    }
    const observer = new ResizeObserver(() => {
      window.scrollTo(0, position)
      if (isScrollRestored(window.scrollY, position)) stop()
    })
    observer.observe(document.body)
    for (const event of USER_INPUT_EVENTS) {
      window.addEventListener(event, stop, { passive: true })
    }
    return stop
  }, [path, positions])
}
