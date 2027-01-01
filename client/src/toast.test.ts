import { createToastStore } from './toast.ts'
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

// The minimal toast store (controller-carried item: a minimal toast
// arrives with the screens). One message at a time, latest wins; the
// React host auto-dismisses. Pure store logic, tested in Node.

describe('createToastStore()', () => {
  it('starts empty', () => {
    const store = createToastStore()
    assert.equal(store.getCurrent(), null)
  })

  it('show sets the message and notifies subscribers', () => {
    const store = createToastStore()
    let notifications = 0
    store.subscribe(() => {
      notifications += 1
    })
    store.show('Added 3 ingredients')
    assert.equal(store.getCurrent()?.message, 'Added 3 ingredients')
    assert.equal(notifications, 1)
  })

  it('a second show replaces the message with a fresh id', () => {
    const store = createToastStore()
    store.show('first')
    const first = store.getCurrent()
    store.show('second')
    const second = store.getCurrent()
    assert.equal(second?.message, 'second')
    assert.notEqual(second?.id, first?.id)
  })

  it('dismiss clears the message and notifies', () => {
    const store = createToastStore()
    let notifications = 0
    store.subscribe(() => {
      notifications += 1
    })
    store.show('hi')
    store.dismiss()
    assert.equal(store.getCurrent(), null)
    assert.equal(notifications, 2)
  })

  it('dismiss on an empty store does not notify', () => {
    const store = createToastStore()
    let notifications = 0
    store.subscribe(() => {
      notifications += 1
    })
    store.dismiss()
    assert.equal(notifications, 0)
  })

  it('unsubscribe stops the notifications', () => {
    const store = createToastStore()
    let notifications = 0
    const unsubscribe = store.subscribe(() => {
      notifications += 1
    })
    unsubscribe()
    store.show('hi')
    assert.equal(notifications, 0)
  })
})
