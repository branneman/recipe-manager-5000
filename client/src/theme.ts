// The theme decisions (spec §8.6), pure and tested directly in Node. The
// pre-paint boot script (boot.ts, Task 2.2 — do not modify) sets data-theme
// on <html> from localStorage before first paint, defaulting to
// prefers-color-scheme; this module owns everything after that: resolving
// the server value against the local one, and the toggle's next value. The
// React wiring (applying data-theme, persisting, PATCH /api/me) lives in
// app.tsx.

export type ThemeMode = 'light' | 'dark'

/** The localStorage key the boot script reads — keep in sync with boot.ts. */
export const THEME_STORAGE_KEY = 'theme-mode'

export const isThemeMode = (value: unknown): value is ThemeMode =>
  value === 'light' || value === 'dark'

/**
 * Resolves which theme applies after the server value arrives: the server
 * wins when present and valid, else the local (localStorage) value when
 * valid, else null — meaning neither exists and the boot default
 * (prefers-color-scheme, already applied pre-paint) stands.
 */
export const resolveTheme = (
  local: unknown,
  server: unknown,
): ThemeMode | null => {
  if (isThemeMode(server)) return server
  if (isThemeMode(local)) return local
  return null
}

/** The toggle: flips the current theme. */
export const nextTheme = (current: ThemeMode): ThemeMode =>
  current === 'light' ? 'dark' : 'light'
