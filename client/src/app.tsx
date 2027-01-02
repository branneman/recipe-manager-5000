import { ThemeContext, UserContext, useTheme, useUser } from './app-context.ts'
import { useCollection } from './data/hooks.ts'
import {
  ensureLoaded,
  logout as logoutRequest,
  patchMe,
  refreshMe,
  setEventsActive,
} from './data/index.ts'
import { Login } from './login.tsx'
import { useOnline } from './online.ts'
import { getPwaState, requestUpdate, subscribePwa } from './pwa.ts'
import { matchRoute, navigate } from './router.ts'
import type { Route } from './router.ts'
import {
  createScrollPositions,
  rememberScrollPosition,
} from './scroll-restoration.ts'
import type { ScrollPositions } from './scroll-restoration.ts'
import { THEME_STORAGE_KEY, nextTheme, resolveTheme } from './theme.ts'
import type { ThemeMode } from './theme.ts'
import { useScrollRestoration } from './use-scroll-restoration.ts'
import { useEffect, useRef, useState, useSyncExternalStore } from 'react'

import { MealPlanEdit } from './pages/meal-plans/edit.tsx'
import { MealPlanList } from './pages/meal-plans/list.tsx'
import { MealPlanSelectRecipe } from './pages/meal-plans/select-recipe.tsx'
import { MealPlanView } from './pages/meal-plans/view.tsx'
import { RecipeEdit } from './pages/recipes/edit.tsx'
import { RecipeList } from './pages/recipes/list.tsx'
import { RecipeView } from './pages/recipes/view.tsx'
import { ShoppingList } from './pages/shopping-list/index.tsx'

import { ToastHost } from './components/toast.tsx'

// The app shell (spec §8.6): header with nav links, theme toggle and
// logout; the auth gate; the router outlet below the header. All screens are
// real now: recipes (Task 2.5), meal plans (Task 2.6) and the shopping list
// (Task 2.7).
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
//
// The user/theme context (controller-carried item, Task 2.5): App owns the
// state and provides both contexts; the shell and the screens consume them
// through useUser()/useTheme() — no prop drilling as screens multiply.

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

// The router outlet: every route renders its real screen — recipes
// (Task 2.5), meal plans (Task 2.6), the shopping list (Task 2.7).
//
// Every param-carrying screen gets a key derived from the route params
// (controller-carried item, Task 2.5 review): without it React reuses the
// mounted screen across navigations that change only the id — navigating
// edit → edit would show recipe A's form under recipe B's id. The key
// forces a remount, resetting the screen's form state on an id change.
const Outlet = ({ route }: { readonly route: Route }) => {
  switch (route.name) {
    case 'recipes':
      return <RecipeList />
    case 'recipe':
      return <RecipeView key={route.params.id} id={route.params.id ?? ''} />
    case 'recipe-edit':
      return <RecipeEdit key={route.params.id} id={route.params.id ?? ''} />
    case 'meal-plans':
      return <MealPlanList />
    case 'meal-plan':
      return <MealPlanView key={route.params.id} id={route.params.id ?? ''} />
    case 'meal-plan-edit':
      return <MealPlanEdit key={route.params.id} id={route.params.id ?? ''} />
    case 'meal-plan-select-recipe':
      return (
        <MealPlanSelectRecipe
          key={`${route.params.planId ?? ''}/${route.params.day ?? ''}/${route.params.meal ?? ''}`}
          planId={route.params.planId ?? ''}
          day={route.params.day ?? ''}
          meal={route.params.meal ?? ''}
        />
      )
    case 'shopping-list':
      return <ShoppingList />
    default:
      // Unreachable: every RouteName is a real screen above.
      return null
  }
}

const NotFound = ({ path }: { readonly path: string }) => (
  <section>
    <h1>Not found</h1>
    <p role="alert">No screen matches {path}.</p>
    <div className="toolbar">
      <a
        href="/meal-plans"
        onClick={(event) => {
          event.preventDefault()
          navigate('/meal-plans')
        }}
      >
        Go to meal plans
      </a>
    </div>
  </section>
)

// The 426 force-update blocking state (spec §7.3, Task 3.3): the server
// requires a newer client major. Rendered INSTEAD of the shell — the 426
// path owns forcing the new shell. After the tab session's one guarded
// automatic reload this state holds, with a manual Reload button.
const UpdateRequired = () => (
  <main className="login">
    <h1>Update required</h1>
    <p role="alert">A new version of RM5K is required. Reload to continue.</p>
    <button type="button" onClick={() => location.reload()}>
      Reload
    </button>
  </main>
)

// The authenticated shell. Consumes the user/theme contexts (the first
// consumers — the recipes screens follow the same hooks) and renders the
// toast host once for the whole app. Offline read mode (spec §8.6, Task
// 3.3): a visible Offline indicator while offline, the mutating shell
// controls (theme toggle, logout) disabled, and — below the header — the
// non-blocking update banner when a new version is waiting.
const Shell = (props: {
  readonly path: string
  readonly route: Route | null
  readonly shellError: string | null
  readonly meError: string | null
  readonly updateAvailable: boolean
  readonly onLogout: () => void
}) => {
  const user = useUser()
  const { theme, toggleTheme } = useTheme()
  const online = useOnline()
  const navLink = (to: string, label: string) => (
    <a
      href={to}
      aria-current={props.path === to ? 'page' : undefined}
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
          {!online && (
            <span className="offline-indicator" role="status">
              Offline
            </span>
          )}
          <button
            type="button"
            onClick={toggleTheme}
            disabled={!online}
            aria-label={`Switch to the ${nextTheme(theme)} theme`}
          >
            {theme === 'light' ? 'Dark' : 'Light'} theme
          </button>
          <button type="button" onClick={props.onLogout} disabled={!online}>
            Log out
          </button>
        </div>
      </header>
      {props.updateAvailable && (
        <div className="update-banner" role="status">
          <p>New version available</p>
          <button type="button" onClick={() => requestUpdate()}>
            Reload
          </button>
        </div>
      )}
      {props.shellError !== null && <p role="alert">{props.shellError}</p>}
      {props.meError !== null && (
        <p role="status">Couldn’t refresh — showing last-known data.</p>
      )}
      <main>
        {props.route === null ? (
          <NotFound path={props.path} />
        ) : (
          <Outlet route={props.route} />
        )}
      </main>
      <footer className="shell-footer">
        <p>Signed in as {user?.email}</p>
      </footer>
      <ToastHost />
    </div>
  )
}

export const App = () => {
  const me = useCollection('me')
  // The PWA state (Task 3.3): the update banner and the 426 blocking state
  // render off this single subscribe-able snapshot.
  const pwa = useSyncExternalStore(subscribePwa, getPwaState)
  // Distinguishes the first boot's loading moment from a cleared
  // (logged-out) store — the store itself holds all user data.
  const [bootSettled, setBootSettled] = useState(false)
  const [shellError, setShellError] = useState<string | null>(null)
  const [path, setPath] = useState(() => window.location.pathname)
  const [theme, setTheme] = useState<ThemeMode>(bootTheme)

  // The scroll-restoration port (Task 2.8 step 1; the legacy
  // src/components/scroll-restoration/index.jsx is the spec of record):
  // positions are remembered per pathname for the app's lifetime. The
  // popstate handler below saves the position being LEFT before React
  // re-renders the new screen (the DOM swap can clamp scrollY on a shorter
  // page); useScrollRestoration restores on arrival — retrying while the
  // page grows, never overriding a user's own scroll. [call — the owner
  // confirms the behavior in the phase summary]
  const scrollPositions = useRef<ScrollPositions>(createScrollPositions())
  // The path the app is currently on, tracked by the popstate handler
  // itself: every navigation (push via navigate()'s synthetic popstate and
  // back/forward) flows through it, so the save-on-away always records
  // under the path being left, even across rapid back-to-back navigations.
  const currentPathRef = useRef(window.location.pathname)
  useScrollRestoration(path, scrollPositions.current)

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
  // including the synthetic one navigate() dispatches after pushState. The
  // handler also owns the scroll save-on-away (Task 2.8): the current
  // scrollY is recorded under the path being left, before setPath re-renders
  // the new screen.
  useEffect(() => {
    const onPopState = (): void => {
      rememberScrollPosition(
        scrollPositions.current,
        currentPathRef.current,
        window.scrollY,
      )
      const next = window.location.pathname
      currentPathRef.current = next
      setPath(next)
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
  // The 426 force-update path owns the screen (spec §7.3): the blocking
  // state renders instead of the shell — and instead of the login screen,
  // since a 426 can arrive from any call, login included.
  if (pwa.updateRequired) return <UpdateRequired />
  if (user !== null) {
    return (
      <UserContext.Provider value={user}>
        <ThemeContext.Provider value={{ theme, toggleTheme }}>
          <Shell
            path={path}
            route={matchRoute(path)}
            shellError={shellError}
            meError={me.error}
            updateAvailable={pwa.updateAvailable}
            onLogout={() => {
              void logout()
            }}
          />
        </ThemeContext.Provider>
      </UserContext.Provider>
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
        // A failed-logout banner must not resurrect after re-login
        // (ledgered review minor, fixed here while app.tsx is touched).
        setShellError(null)
        void refreshMe()
      }}
    />
  )
}
