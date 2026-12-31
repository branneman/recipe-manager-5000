import React from 'react'
import { isMobile } from 'react-device-detect'
import { DndProvider } from 'react-dnd'
import { HTML5Backend } from 'react-dnd-html5-backend'
import { TouchBackend } from 'react-dnd-touch-backend'
import ReactDOM from 'react-dom/client'
import { RouterProvider } from 'react-router'

import { router } from './router'

const root = ReactDOM.createRoot(document.getElementById('root'))

const DnDBackend = isMobile ? TouchBackend : HTML5Backend

root.render(
  <React.StrictMode>
    <DndProvider backend={DnDBackend}>
      <RouterProvider router={router} />
    </DndProvider>
  </React.StrictMode>,
)
