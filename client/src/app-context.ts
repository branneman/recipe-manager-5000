import type { Me } from './data/store.ts'
import type { ThemeMode } from './theme.ts'
import { createContext, useContext } from 'react'

// The user/theme context (controller-carried item: introduced now that
// screens consume them — Task 2.3 held both in App state per YAGNI, and
// the context lands when the screens first need them). App.tsx provides
// both; the shell and the screens consume through the hooks below, so no
// prop drilling as more screens arrive (Tasks 2.6–2.7).

export const UserContext = createContext<Me | null>(null)

export type ThemeContextValue = {
  readonly theme: ThemeMode
  readonly toggleTheme: () => void
}

export const ThemeContext = createContext<ThemeContextValue | null>(null)

/** The signed-in user, or null outside the authenticated shell. */
export const useUser = (): Me | null => useContext(UserContext)

/** The current theme and its toggle — only inside the authenticated shell. */
export const useTheme = (): ThemeContextValue => {
  const value = useContext(ThemeContext)
  if (value === null) {
    throw new Error('useTheme must be used inside the authenticated shell')
  }
  return value
}
