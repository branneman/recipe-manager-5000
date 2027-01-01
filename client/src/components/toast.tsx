import { toasts } from '../toast.ts'
import { useEffect, useSyncExternalStore } from 'react'

// The toast host (controller-carried item: a minimal toast arrives with
// the screens). Renders the store's current message and auto-dismisses
// after a few seconds; the store logic itself is pure and unit-tested
// (toast.ts). One host, rendered once by the app shell.

const TOAST_MS = 5000

const subscribe = (onStoreChange: () => void): (() => void) =>
  toasts.subscribe(onStoreChange)

export const ToastHost = () => {
  const toast = useSyncExternalStore(subscribe, () => toasts.getCurrent())
  useEffect(() => {
    if (toast === null) return
    const timer = setTimeout(() => {
      toasts.dismiss()
    }, TOAST_MS)
    return () => clearTimeout(timer)
  }, [toast])
  if (toast === null) return null
  return (
    <p role="status" className="toast">
      {toast.message}
    </p>
  )
}
