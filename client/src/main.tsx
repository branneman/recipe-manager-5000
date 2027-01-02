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
// nothing: an explicit feature gate in code, not silent error handling —
// SW cache-first shells during dev are harmful, and watch mode emits no
// sw.js at all. No dev-mode logging: the house no-console rule for
// client/src outranks the earlier explicit-line ruling (controller ruling,
// amending ruling 1); docs/manual-test.md documents the dev-mode gate.
if (__RM5K_MODE__ === 'production') {
  void registerServiceWorker()
}
