import {
  THEME_STORAGE_KEY,
  isThemeMode,
  nextTheme,
  resolveTheme,
} from './theme.ts'
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

// The pure theme decisions (spec §8.6). The React wiring — applying
// data-theme on <html>, persisting to localStorage, the PATCH /api/me sync —
// lives in app.tsx and is verified end to end against the real server.

describe('isThemeMode()', () => {
  it('accepts exactly light and dark', () => {
    assert.equal(isThemeMode('light'), true)
    assert.equal(isThemeMode('dark'), true)
    for (const value of ['blue', '', null, undefined, 42, 'Light', ' light']) {
      assert.equal(isThemeMode(value), false, JSON.stringify(value))
    }
  })
})

describe('resolveTheme()', () => {
  it('the server value wins when present and valid', () => {
    assert.equal(resolveTheme('light', 'dark'), 'dark')
    assert.equal(resolveTheme('dark', 'light'), 'light')
    assert.equal(resolveTheme(null, 'dark'), 'dark')
  })

  it('falls back to the local value when the server value is absent or invalid', () => {
    assert.equal(resolveTheme('dark', null), 'dark')
    assert.equal(resolveTheme('light', undefined), 'light')
    assert.equal(resolveTheme('dark', 'blue'), 'dark')
    assert.equal(resolveTheme('dark', 42), 'dark')
  })

  it('returns null when neither value is a valid theme (the boot default stands)', () => {
    assert.equal(resolveTheme(null, null), null)
    assert.equal(resolveTheme('blue', 'green'), null)
    assert.equal(resolveTheme(undefined, undefined), null)
  })

  it('ignores an invalid local value when the server value is valid', () => {
    assert.equal(resolveTheme('blue', 'light'), 'light')
  })
})

describe('nextTheme()', () => {
  it('flips light to dark and dark to light', () => {
    assert.equal(nextTheme('light'), 'dark')
    assert.equal(nextTheme('dark'), 'light')
  })
})

describe('THEME_STORAGE_KEY', () => {
  it('is the key the pre-paint boot script reads (boot.ts)', () => {
    assert.equal(THEME_STORAGE_KEY, 'theme-mode')
  })
})
