// The hand-rolled History-API router (spec §8.2, ~60 lines): the same paths
// as the legacy app, '/' = meal plans, unknown paths → null (the NotFound
// screen), and the boot-time redirect of legacy `#/…` URLs to the path form.
// The server's SPA fallback serves index.html for unknown non-/api paths, so
// every path reaches this matcher.
//
// matchRoute and legacyHashPath are pure (tested directly in Node);
// navigate and redirectLegacyHash are the thin window/history edges.
//
// Params are NOT URL-decoded: the ids this app routes on are uuids and
// calendar dates, and decoding would only matter for paths the app never
// generates.

export type RouteName =
  | 'recipes'
  | 'recipe'
  | 'recipe-edit'
  | 'meal-plans'
  | 'meal-plan'
  | 'meal-plan-edit'
  | 'meal-plan-select-recipe'
  | 'shopping-list'

export type Route = {
  readonly name: RouteName
  readonly params: Record<string, string>
}

// A pattern segment is a literal ('recipes') or a ':param' placeholder; the
// placeholder is recognised by its leading colon at match time.
type Pattern = readonly string[]

const ROUTES: readonly {
  readonly name: RouteName
  readonly pattern: Pattern
}[] = [
  { name: 'recipes', pattern: ['recipes'] },
  { name: 'recipe', pattern: ['recipe', ':id'] },
  { name: 'recipe-edit', pattern: ['recipe', 'edit', ':id'] },
  { name: 'meal-plans', pattern: ['meal-plans'] },
  { name: 'meal-plan', pattern: ['meal-plans', ':id'] },
  { name: 'meal-plan-edit', pattern: ['meal-plans', 'edit', ':id'] },
  {
    name: 'meal-plan-select-recipe',
    pattern: ['meal-plans', 'select-recipe', ':planId', ':day', ':meal'],
  },
  { name: 'shopping-list', pattern: ['shopping-list'] },
]

const matchPattern = (
  pattern: Pattern,
  segments: readonly string[],
): Record<string, string> | null => {
  if (pattern.length !== segments.length) return null
  const params: Record<string, string> = {}
  for (let index = 0; index < pattern.length; index++) {
    const part = pattern[index]
    const segment = segments[index]
    if (part === undefined || segment === undefined) return null
    if (part.startsWith(':')) {
      // An empty segment never satisfies a param ('/recipe/' is not a route).
      if (segment === '') return null
      params[part.slice(1)] = segment
    } else if (part !== segment) {
      return null
    }
  }
  return params
}

/**
 * Matches a pathname against the spec §8.2 routes. '/' is the meal-plans
 * screen; anything unknown returns null (the caller renders NotFound).
 */
export const matchRoute = (pathname: string): Route | null => {
  if (pathname === '/') return { name: 'meal-plans', params: {} }
  if (!pathname.startsWith('/')) return null
  const segments = pathname.slice(1).split('/')
  for (const route of ROUTES) {
    const params = matchPattern(route.pattern, segments)
    if (params !== null) return { name: route.name, params }
  }
  return null
}

/**
 * Navigates to a path: pushState plus a synthetic popstate, because
 * pushState itself fires no event — every popstate listener (the app
 * shell) re-reads location.pathname and re-renders.
 */
export const navigate = (path: string): void => {
  history.pushState(null, '', path)
  window.dispatchEvent(new PopStateEvent('popstate'))
}

/**
 * The pure part of the boot-time legacy redirect: a location.hash starting
 * with '#/' maps to the path form ('#/recipes' → '/recipes'); any other
 * hash (including '' and '#') is not a legacy route and returns null.
 */
export const legacyHashPath = (hash: string): string | null =>
  hash.startsWith('#/') ? hash.slice(1) : null

/**
 * The boot-time legacy redirect (spec §8.2): a legacy `#/…` URL is replaced
 * with the path form via replaceState, so no history entry is added. Called
 * once from main.tsx before the first render.
 */
export const redirectLegacyHash = (): void => {
  const path = legacyHashPath(window.location.hash)
  if (path !== null) history.replaceState(null, '', path)
}
