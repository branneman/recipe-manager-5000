// The minimal toast (controller-carried item: a minimal toast arrives
// with the screens). One message at a time, latest wins; the React host
// (components/toast.tsx) renders it and auto-dismisses after a timeout.
// The store logic is pure and tested directly in Node; the singleton
// below is the app-wide edge the screens call.

export type Toast = {
  readonly id: number
  readonly message: string
}

export type ToastStore = {
  getCurrent(): Toast | null
  show(message: string): void
  dismiss(): void
  subscribe(listener: () => void): () => void
}

export const createToastStore = (): ToastStore => {
  let current: Toast | null = null
  let nextId = 0
  const listeners = new Set<() => void>()
  const notify = (): void => {
    for (const listener of listeners) listener()
  }
  return {
    getCurrent: () => current,
    show(message) {
      nextId += 1
      current = { id: nextId, message }
      notify()
    },
    dismiss() {
      if (current === null) return
      current = null
      notify()
    },
    subscribe(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
  }
}

/** The app-wide toast store; screens call showToast(). */
export const toasts = createToastStore()

export const showToast = (message: string): void => toasts.show(message)
