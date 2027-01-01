// The pre-paint theme boot, spec §8.6: a classic blocking script (bundled as an
// IIFE, no imports) that sets data-theme on <html> before first paint, so the
// first frame is already the right theme. The stored choice wins; with no stored
// value the OS preference decides (plan header, owner call 2027-01-01:
// prefers-color-scheme). The React app syncs the server value afterwards
// (Task 2.3+); this script only owns the first paint.
//
// localStorage key: 'theme-mode', values 'light' | 'dark'.

let stored: string | null
try {
  stored = localStorage.getItem('theme-mode')
} catch {
  // Storage blocked (private browsing): the system setting wins, as with no
  // stored value.
  stored = null
}

const theme =
  stored === 'light' || stored === 'dark'
    ? stored
    : matchMedia('(prefers-color-scheme: dark)').matches
      ? 'dark'
      : 'light'

document.documentElement.dataset.theme = theme
