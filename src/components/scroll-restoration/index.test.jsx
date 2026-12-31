import ScrollRestoration from './index'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { Outlet, RouterProvider, createMemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// jsdom has no layout, so simulate a page which clamps scrolling to its height
let maxScroll
let resizeCallbacks
let root

const resizePage = (height) => {
  maxScroll = height
  resizeCallbacks.forEach((callback) => callback())
}

const renderApp = async () => {
  const router = createMemoryRouter(
    [
      {
        path: '/',
        element: (
          <>
            <ScrollRestoration />
            <Outlet />
          </>
        ),
        children: [
          { path: 'recipes', element: <p>Recipes</p> },
          { path: 'recipe/:id', element: <p>Recipe</p> },
        ],
      },
    ],
    { initialEntries: ['/recipes'] },
  )
  root = createRoot(document.createElement('div'))
  await act(async () => root.render(<RouterProvider router={router} />))
  return (to) => act(async () => router.navigate(to))
}

describe('ScrollRestoration', () => {
  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    sessionStorage.clear()
    maxScroll = 2000
    resizeCallbacks = new Set()
    window.scrollY = 0
    vi.stubGlobal('scrollTo', (_x, y) => {
      window.scrollY = Math.min(y, maxScroll)
    })
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(callback) {
          this.callback = callback
        }
        observe() {
          resizeCallbacks.add(this.callback)
        }
        disconnect() {
          resizeCallbacks.delete(this.callback)
        }
      },
    )
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    vi.unstubAllGlobals()
  })

  it.each([
    ['going back in history', -1],
    ['following a link', '/recipes'],
  ])('restores once the content has loaded, when %s', async (_name, to) => {
    const navigate = await renderApp()
    window.scrollTo(0, 1500)
    await navigate('/recipe/1')
    expect(window.scrollY).toBe(0)

    maxScroll = 0
    await navigate(to)
    expect(window.scrollY).toBe(0)

    resizePage(2000)
    expect(window.scrollY).toBe(1500)
    expect(resizeCallbacks.size).toBe(0)
  })

  it('does not override the user scrolling while content loads', async () => {
    const navigate = await renderApp()
    window.scrollTo(0, 1500)
    await navigate('/recipe/1')

    maxScroll = 0
    await navigate(-1)
    window.dispatchEvent(new Event('wheel'))

    resizePage(2000)
    expect(window.scrollY).toBe(0)
  })
})
