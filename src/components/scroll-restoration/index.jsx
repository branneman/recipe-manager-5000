import { useContext, useEffect } from 'react'
import {
  ScrollRestoration as RouterScrollRestoration,
  UNSAFE_DataRouterStateContext as DataRouterStateContext,
  useLocation,
} from 'react-router'

// Remember positions per page instead of per history entry, so that in-app
// links (e.g. 'Back to Recipes') also restore, not just the browser's back button
const getKey = (location) => location.pathname

const USER_INPUT_EVENTS = ['wheel', 'touchstart', 'pointerdown', 'keydown']

/**
 * React Router restores the scroll position only once, directly after
 * navigating. At that time our pages are still loading their data, and are too
 * short to scroll. So keep trying while the page grows, until the position is
 * reached or the user takes over.
 */
export default function ScrollRestoration() {
  const location = useLocation()
  const { restoreScrollPosition: position } = useContext(DataRouterStateContext)

  useEffect(() => {
    const isRestored = () => Math.abs(window.scrollY - position) <= 1
    if (typeof position !== 'number' || isRestored()) return

    const observer = new ResizeObserver(() => {
      window.scrollTo(0, position)
      if (isRestored()) stop()
    })
    const stop = () => {
      observer.disconnect()
      USER_INPUT_EVENTS.forEach((e) => window.removeEventListener(e, stop))
    }

    observer.observe(document.body)
    USER_INPUT_EVENTS.forEach((e) =>
      window.addEventListener(e, stop, { passive: true }),
    )
    return stop
  }, [location, position])

  return <RouterScrollRestoration getKey={getKey} />
}
