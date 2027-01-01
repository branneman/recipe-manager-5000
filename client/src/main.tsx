// The pipeline proof for Task 2.2: a minimal screen that proves the esbuild
// pipeline, the budget gate and the static-serving contract end to end. The real
// app (router, shell, login) arrives in Task 2.3.
import './style.css'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'

const container = document.getElementById('root')
if (container === null) throw new Error('index.html has no #root element')

createRoot(container).render(
  <StrictMode>
    <h1>RM5K</h1>
  </StrictMode>,
)
