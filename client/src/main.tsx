// The client entry point: the boot-time legacy-hash redirect, then the real
// app (router + shell + login, Task 2.3) in place of the Task 2.2 placeholder.
import { App } from './app.tsx'
import { registerServiceWorker } from './pwa.ts'
import { redirectLegacyHash } from './router.ts'
import './style.css'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'

// Spec §8.2: a legacy #/… URL becomes the path form before the first
// render, so the router only ever sees path URLs.
redirectLegacyHash()

const container = document.getElementById('root')
if (container === null) throw new Error('index.html has no #root element')

createRoot(container).render(
  <StrictMode>
    <App />
  </StrictMode>,
)

// The service worker (spec §8.5, Task 3.3, controller ruling 1): registered
// in PRODUCTION builds only. __RM5K_MODE__ is injected by client/build.ts
// pass 1 (a dedicated define — eslint bars `process` in client/src, so
// process.env.NODE_ENV cannot be read here). Development mode registers
// nothing and says so explicitly — an explicit mode gate, not a silent
// catch; SW cache-first shells during dev are harmful, and watch mode emits
// no sw.js at all.
if (__RM5K_MODE__ === 'production') {
  void registerServiceWorker()
} else {
  // eslint-disable-next-line no-console -- controller ruling 1 requires this one explicit dev-mode line
  console.info(
    'RM5K dev mode: the service worker is not registered (production builds only).',
  )
}
