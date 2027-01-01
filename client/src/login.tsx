import { ApiError } from './api.ts'
import { request } from './data/index.ts'
import { useState } from 'react'
import type { FormEvent } from 'react'

// The login screen (spec §8.6): real <label>s and autocomplete="username" /
// "current-password" so Proton Pass fills it in browsers and in the WebView.
// Submit → POST /api/auth/login through the data layer's request wrapper
// (a 401 lands in the same global path as every other call — the store is
// already clear on this screen, so clearAll is a no-op here); a 401 shows
// "Invalid credentials", a 204 enters the app via onLoggedIn. The email is
// trimmed + lowercased before sending (owner decision 2027-01-01:
// case-insensitive login); the password is sent exactly as typed — its
// spaces are significant.

export const Login = ({ onLoggedIn }: { readonly onLoggedIn: () => void }) => {
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const submit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault()
    setBusy(true)
    setError(null)
    try {
      await request('/api/auth/login', {
        method: 'POST',
        body: { email: email.trim().toLowerCase(), password },
      })
      onLoggedIn()
    } catch (caught) {
      setError(
        caught instanceof ApiError && caught.status === 401
          ? 'Invalid credentials'
          : caught instanceof Error
            ? caught.message
            : String(caught),
      )
    } finally {
      setBusy(false)
    }
  }

  return (
    <main className="login">
      <h1>RM5K</h1>
      <form
        onSubmit={(event) => {
          void submit(event)
        }}
      >
        <div className="field">
          <label htmlFor="login-email">Email</label>
          <input
            id="login-email"
            name="email"
            type="email"
            autoComplete="username"
            required
            value={email}
            onChange={(event) => setEmail(event.target.value)}
          />
        </div>
        <div className="field">
          <label htmlFor="login-password">Password</label>
          <input
            id="login-password"
            name="password"
            type="password"
            autoComplete="current-password"
            required
            value={password}
            onChange={(event) => setPassword(event.target.value)}
          />
        </div>
        {error !== null && <p role="alert">{error}</p>}
        <button type="submit" disabled={busy}>
          {busy ? 'Signing in…' : 'Sign in'}
        </button>
      </form>
    </main>
  )
}
