import { useCollection } from './data/hooks.ts'
import {
  ensureLoaded,
  logout as logoutRequest,
  patchMe,
  refreshMe,
  setEventsActive,
} from './data/index.ts'
import { Login } from './login.tsx'
import { matchRoute, navigate } from './router.ts'
import type { Route, RouteName } from './router.ts'
import { THEME_STORAGE_KEY, nextTheme, resolveTheme } from './theme.ts'
import type { ThemeMode } from './theme.ts'
import { useEffect, useState } from 'react'

// The app shell (spec §8.6): header with nav links, theme toggle and
// logout; the auth gate; the router outlet below the header. Screens
// themselves arrive in Tasks 2.5–2.7; the outlet renders a titled
// placeholder per route and a NotFound screen for unknown paths.
//
// The auth gate is rewired through the data layer (Task 2.4, controller
// ruling): 'me' is a registry collection and the shell renders login vs app
// off the store state — the single source of truth. Boot runs the
// collection's boot sequence (IDB cache → render immediately → revalidate);
// a 401 from ANY call clears the store (the data layer's request wrapper)
// and this gate then renders the login screen. A non-401 boot failure with
// nothing cached shows the error with a Retry button; with cached data the
// shell keeps rendering last-known data (offline v1, spec §8.6).
//
// Theme (spec §8.6): the boot script set data-theme pre-paint; when the
// server value arrives it wins and is persisted locally; the toggle applies
// optimistically and PATCHes /api/me through the data layer, rolling back
// on failure.

const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error)

// The theme the boot script left on <html> (prefers-color-scheme when
// localStorage had no value) — the fallback when neither the server nor
// localStorage has a valid value.
const bootTheme = (): ThemeMode =>
  document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light'

const readStoredTheme = (): unknown => {
  try {
    return localStorage.getItem(THEME_STORAGE_KEY)
  } catch {
    // Storage blocked (private browsing): as with no stored value.
    return null
  }
}

const SCREEN_TITLES: Record<RouteName, string> = {
  recipes: 'Recipes',
  recipe: 'Recipe',
  'recipe-edit': 'Edit recipe',
  'meal-plans': 'Meal plans',
  'meal-plan': 'Meal plan',
  'meal-plan-edit': 'Edit meal plan',
  'meal-plan-select-recipe': 'Select recipe',
  'shopping-list': 'Shopping list',
}

const RouteScreen = ({ route }: { readonly route: Route }) => (
  <section>
    <h1>{SCREEN_TITLES[route.name]}</h1>
    <p className="placeholder">This screen arrives in a later phase-2 task.</p>
    {Object.keys(route.params).length > 0 && (
      <pre className="placeholder">{JSON.stringify(route.params, null, 2)}</pre>
    )}
  </section>
)

const NotFound = ({ path }: { readonly path: string }) => (
  <section>
    <h1>Not found</h1>
    <p role="alert">No screen matches {path}.</p>
    <p>
      <a
        href="/meal-plans"
        onClick={(event) => {
          event.preventDefault()
          navigate('/meal-plans')
        }}
      >
        Go to meal plans
      </a>
    </p>
  </section>
)

export const App = () => {
  const me = useCollection('me')
  // Distinguishes the first boot's loading moment from a cleared
  // (logged-out) store — the store itself holds all user data.
  const [bootSettled, setBootSettled] = useState(false)
  const [shellError, setShellError] = useState<string | null>(null)
  const [path, setPath] = useState(() => window.location.pathname)
  const [theme, setTheme] = useState<ThemeMode>(bootTheme)

  const applyTheme = (mode: ThemeMode): void => {
    document.documentElement.dataset.theme = mode
    try {
      localStorage.setItem(THEME_STORAGE_KEY, mode)
    } catch {
      // Storage blocked: the theme still applies for this session; the boot
      // script makes the same trade-off.
    }
    setTheme(mode)
  }

  // The auth gate boot: the 'me' collection's boot sequence (IDB cache →
  // render → revalidate). ensureLoaded is idempotent — the useCollection
  // subscription may already have started it.
  useEffect(() => {
    let cancelled = false
    void ensureLoaded('me').finally(() => {
      if (!cancelled) setBootSettled(true)
    })
    return () => {
      cancelled = true
    }
  }, [])

  // The SSE subscription follows the auth state: the stream needs a
  // session, so it runs only while 'me' is ready.
  useEffect(() => {
    setEventsActive(me.status === 'ready')
    return () => setEventsActive(false)
  }, [me.status])

  // Theme sync: when a server value arrives (fresh or cached 'me'), it wins
  // and is persisted locally (spec §8.6); when neither side has a valid
  // value the boot default stands.
  useEffect(() => {
    if (me.data === null) return
    const resolved = resolveTheme(readStoredTheme(), me.data.themeMode)
    if (resolved !== null) applyTheme(resolved)
  }, [me.data])

  // The router outlet re-reads location.pathname on every popstate —
  // including the synthetic one navigate() dispatches after pushState.
  useEffect(() => {
    const onPopState = (): void => {
      setPath(window.location.pathname)
    }
    window.addEventListener('popstate', onPopState)
    return () => {
      window.removeEventListener('popstate', onPopState)
    }
  }, [])

  const toggleTheme = (): void => {
    const previous = theme
    const next = nextTheme(previous)
    applyTheme(next) // optimistic
    setShellError(null)
    void patchMe({ themeMode: next }).catch((error: unknown) => {
      applyTheme(previous) // roll back on failure — never silently
      setShellError(`Theme not saved: ${messageOf(error)}`)
    })
  }

  const logout = async (): Promise<void> => {
    setShellError(null)
    try {
      await logoutRequest()
    } catch (error) {
      setShellError(`Logout failed: ${messageOf(error)}`)
    }
  }

  const user = me.data
  if (user !== null) {
    const route = matchRoute(path)
    const navLink = (to: string, label: string) => (
      <a
        href={to}
        aria-current={path === to ? 'page' : undefined}
        onClick={(event) => {
          event.preventDefault()
          navigate(to)
        }}
      >
        {label}
      </a>
    )

    return (
      <div className="shell">
        <header className="shell-header">
          <nav aria-label="Main" className="shell-nav">
            {navLink('/recipes', 'Recipes')}
            {navLink('/meal-plans', 'Meal plans')}
            {navLink('/shopping-list', 'Shopping list')}
          </nav>
          <div className="shell-actions">
            <button
              type="button"
              onClick={toggleTheme}
              aria-label={`Switch to the ${nextTheme(theme)} theme`}
            >
              {theme === 'light' ? 'Dark' : 'Light'} theme
            </button>
            <button
              type="button"
              onClick={() => {
                void logout()
              }}
            >
              Log out
            </button>
          </div>
        </header>
        {shellError !== null && <p role="alert">{shellError}</p>}
        {me.error !== null && (
          <p role="status">Couldn’t refresh — showing last-known data.</p>
        )}
        <main>
          {route === null ? (
            <NotFound path={path} />
          ) : (
            <RouteScreen route={route} />
          )}
        </main>
        <footer className="shell-footer">
          <p>Signed in as {user.email}</p>
        </footer>
      </div>
    )
  }
  if (me.status === 'error') {
    // A non-401 boot failure with nothing cached: the message plus a Retry
    // that re-runs the boot revalidate.
    return (
      <main className="login">
        <h1>RM5K</h1>
        <p role="alert">{me.error}</p>
        <button
          type="button"
          onClick={() => {
            void refreshMe()
          }}
        >
          Retry
        </button>
      </main>
    )
  }
  if (!bootSettled) return <p className="loading">Loading…</p>
  return (
    <Login
      onLoggedIn={() => {
        void refreshMe()
      }}
    />
  )
}
