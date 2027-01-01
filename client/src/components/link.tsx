import { navigate } from '../router.ts'
import type { ReactNode } from 'react'

// A client-side link over the hand-rolled router: a real <a href> (so
// middle-click, copy-link and the WebView's long-press all work) whose
// click is intercepted into navigate() — the same pattern the shell's
// nav links use.

export const Link = (props: {
  readonly to: string
  readonly children: ReactNode
}) => (
  <a
    href={props.to}
    onClick={(event) => {
      event.preventDefault()
      navigate(props.to)
    }}
  >
    {props.children}
  </a>
)
