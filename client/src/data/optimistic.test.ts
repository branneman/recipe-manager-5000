import {
  removeDocs,
  replaceDoc,
  shouldRollback,
  upsertDoc,
} from './optimistic.ts'
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

// The pure collection transforms behind the optimistic-mutation wrapper
// (controller-carried item: optimistic apply/rollback arrives with the
// screens). Tested directly in Node.

type Doc = { readonly id: string; readonly name: string }

const a: Doc = { id: 'a', name: 'A' }
const b: Doc = { id: 'b', name: 'B' }
const c: Doc = { id: 'c', name: 'C' }

describe('replaceDoc()', () => {
  it('replaces the doc with the same id in place, keeping the order', () => {
    const updated: Doc = { id: 'b', name: 'B2' }
    assert.deepEqual(replaceDoc([a, b, c], updated), [a, updated, c])
  })

  it('leaves the data unchanged when the id is absent', () => {
    const data = [a, b]
    assert.deepEqual(replaceDoc(data, c), data)
  })
})

describe('upsertDoc()', () => {
  it('replaces the doc with the same id in place', () => {
    const updated: Doc = { id: 'a', name: 'A2' }
    assert.deepEqual(upsertDoc([a, b], updated), [updated, b])
  })

  it('appends a doc whose id is absent', () => {
    assert.deepEqual(upsertDoc([a, b], c), [a, b, c])
  })
})

describe('removeDocs()', () => {
  it('removes every doc whose id is listed', () => {
    assert.deepEqual(removeDocs([a, b, c], ['a', 'c']), [b])
  })

  it('ignores ids that are not present', () => {
    const data = [a, b]
    assert.deepEqual(removeDocs(data, ['zzz']), data)
  })
})

describe('shouldRollback()', () => {
  it('rolls back only while the optimistic data is still what the store holds', () => {
    const applied = [a, b]
    assert.equal(shouldRollback(applied, applied), true)
    assert.equal(shouldRollback([a, b], applied), false)
    assert.equal(shouldRollback(null, applied), false)
  })
})
