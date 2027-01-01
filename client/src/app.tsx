import { ApiError, api } from './api.ts'
import { Login } from './login.tsx'
import { matchRoute, navigate } from './router.ts'
import type { Route, RouteName } from './router.ts'
import { THEME_STORAGE_KEY, nextTheme, resolveTheme } from './theme.ts'
import type { ThemeMode } from './theme.ts'
import { useEffect, useState } from 'react'

// The app shell (spec §8.6): header with nav links, theme toggle and
// logout; the auth gate — boot calls GET /api/me, a 401 shows the login
// screen, a 200 enters the app with the user + themeMode in hand; the
// router outlet below the header. Screens themselves arrive in Tasks
// 2.5–2.7; the outlet renders a titled placeholder per route and a
// NotFound screen for unknown paths.
//
// Theme (spec §8.6): the boot script set data-theme pre-paint; after
// GET /api/me the server value wins and is persisted locally; the toggle
// applies optimistically and PATCHes /api/me, rolling back on failure.

type Me = {
  readonly id: string
  readonly email: string
  readonly themeMode: ThemeMode | null
}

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
  const [booted, setBooted] = useState(false)
  const [me, setMe] = useState<Me | null>(null)
  const [bootError, setBootError] = useState<string | null>(null)
  const [shellError, setShellError] = useState<string | null>(null)
  const [path, setPath] = useState(() => window.location.pathname)
  const [theme, setTheme] = useState<ThemeMode>(bootTheme)
  // Bumped to re-run the boot fetch (after login).
  const [session, setSession] = useState(0)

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

  // The auth gate + theme sync. Re-runs when `session` changes (login).
  useEffect(() => {
    let cancelled = false
    const load = async (): Promise<void> => {
      try {
        const fetched = await api<Me>('/api/me')
        if (cancelled) return
        if (fetched === null) {
          throw new Error('GET /api/me answered 204 with no body')
        }
        setMe(fetched)
        setBootError(null)
        // Server value wins and is persisted locally (spec §8.6); when
        // neither side has a valid value the boot default stands.
        const resolved = resolveTheme(readStoredTheme(), fetched.themeMode)
        if (resolved !== null) applyTheme(resolved)
      } catch (error) {
        if (cancelled) return
        if (error instanceof ApiError && error.status === 401) {
          setMe(null)
        } else {
          setBootError(messageOf(error))
        }
      } finally {
        if (!cancelled) setBooted(true)
      }
    }
    void load()
    return () => {
      cancelled = true
    }
  }, [session])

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
    void api<Me>('/api/me', {
      method: 'PATCH',
      body: { themeMode: next },
    }).catch((error: unknown) => {
      applyTheme(previous) // roll back on failure — never silently
      setShellError(`Theme not saved: ${messageOf(error)}`)
    })
  }

  const logout = async (): Promise<void> => {
    setShellError(null)
    try {
      await api('/api/auth/logout', { method: 'POST' })
    } catch (error) {
      setShellError(`Logout failed: ${messageOf(error)}`)
      return
    }
    setMe(null)
  }

  if (!booted) return <p className="loading">Loading…</p>
  if (bootError !== null) return <p role="alert">{bootError}</p>
  if (me === null) {
    return <Login onLoggedIn={() => setSession((value) => value + 1)} />
  }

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
      <main>
        {route === null ? (
          <NotFound path={path} />
        ) : (
          <RouteScreen route={route} />
        )}
      </main>
      <footer className="shell-footer">
        <p>Signed in as {me.email}</p>
      </footer>
    </div>
  )
}
