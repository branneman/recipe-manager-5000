// The client entry point: the boot-time legacy-hash redirect, then the real
// app (router + shell + login, Task 2.3) in place of the Task 2.2 placeholder.
import { App } from './app.tsx'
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
