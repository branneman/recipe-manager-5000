// Installs the fake BroadcastChannel before ./index.ts is evaluated: the
// data module subscribes to remote clears at module load, and Node's real
// BroadcastChannel would hold the test process's event loop open.
import './fake-broadcast-channel.ts'
import { applyDoc, optimisticMutation, registry } from './index.ts'
import { removeDocs, replaceDoc } from './optimistic.ts'
import type { Recipe } from '@rm5k/shared/types'
import assert from 'node:assert/strict'
import { beforeEach, describe, it } from 'node:test'

// Module-level tests of the optimistic-mutation wrapper (controller-
// carried item: optimistic apply/rollback + the post-mutation apply,
// on top of the request() path). IndexedDB does not exist in Node —
// idb.ts no-ops, its best-effort contract — so these tests exercise the
// store wiring only; the mutation callbacks are plain functions (the
// fetch edge is request()'s own, tested in index.test.ts).

const recipe = (id: string, name: string, rev = 1): Recipe => ({
  id,
  name,
  persons: null,
  timeMinutes: null,
  tags: [],
  notes: null,
  source: null,
  ingredients: [],
  steps: [],
  rev,
  updatedAt: '2027-01-01T00:00:00.000Z',
})

beforeEach(() => {
  registry.clearAll()
})

describe('optimisticMutation()', () => {
  it('applies the optimistic transform immediately, then the authoritative doc on success', async () => {
    registry.applySnapshot('recipes', [recipe('a', 'A'), recipe('b', 'B')])
    const updated = recipe('a', 'A2', 2)
    // An object property, not a closure-captured let: TS narrows the
    // latter to its initializer at the use site.
    const seen: { data: readonly Recipe[] | null } = { data: null }
    const result = await optimisticMutation(
      'recipes',
      (data) => replaceDoc(data, recipe('a', 'A-opt', 2)),
      () => {
        seen.data = registry.get('recipes').data
        return Promise.resolve(updated)
      },
    )
    assert.equal(result, updated)
    assert.deepEqual(
      seen.data?.map((r) => r.name),
      ['A-opt', 'B'],
    )
    assert.deepEqual(
      registry.get('recipes').data?.map((r) => r.name),
      ['A2', 'B'],
    )
  })

  it('rolls back to the pre-mutation data when the mutation fails', async () => {
    registry.applySnapshot('recipes', [recipe('a', 'A')])
    const before = registry.get('recipes').data
    await assert.rejects(
      optimisticMutation(
        'recipes',
        (data) => removeDocs(data, ['a']),
        () => Promise.reject(new Error('nope')),
      ),
      /nope/,
    )
    assert.equal(registry.get('recipes').data, before)
  })

  it('does not roll back over a fresher snapshot that landed meanwhile', async () => {
    registry.applySnapshot('recipes', [recipe('a', 'A')])
    const fresher = [recipe('a', 'A-fresher'), recipe('b', 'B')]
    await assert.rejects(
      optimisticMutation(
        'recipes',
        (data) => removeDocs(data, ['a']),
        () => {
          // An SSE revalidate lands while the mutation is in flight.
          registry.applySnapshot('recipes', fresher)
          return Promise.reject(new Error('nope'))
        },
      ),
      /nope/,
    )
    assert.equal(registry.get('recipes').data, fresher)
  })

  it('keeps the optimistic state on success when the mutation returns no doc (204)', async () => {
    registry.applySnapshot('recipes', [recipe('a', 'A'), recipe('b', 'B')])
    const result = await optimisticMutation(
      'recipes',
      (data) => removeDocs(data, ['a']),
      () => Promise.resolve(null),
    )
    assert.equal(result, null)
    assert.deepEqual(
      registry.get('recipes').data?.map((r) => r.id),
      ['b'],
    )
  })

  it('runs the mutation without an optimistic apply when none is given (create)', async () => {
    registry.applySnapshot('recipes', [recipe('a', 'A')])
    const created = recipe('b', 'B')
    const result = await optimisticMutation('recipes', null, () =>
      Promise.resolve(created),
    )
    assert.equal(result, created)
    assert.deepEqual(
      registry.get('recipes').data?.map((r) => r.id),
      ['a', 'b'],
    )
  })

  it('leaves an unloaded collection alone but still runs the mutation', async () => {
    const created = recipe('a', 'A')
    const result = await optimisticMutation(
      'recipes',
      (data) => replaceDoc(data, created),
      () => Promise.resolve(created),
    )
    assert.equal(result, created)
    assert.equal(registry.get('recipes').data, null)
  })
})

describe('applyDoc()', () => {
  it('upserts the server-returned doc into the store', async () => {
    registry.applySnapshot('recipes', [recipe('a', 'A')])
    await applyDoc('recipes', recipe('b', 'B'))
    assert.deepEqual(
      registry.get('recipes').data?.map((r) => r.id),
      ['a', 'b'],
    )
    await applyDoc('recipes', recipe('a', 'A2', 2))
    assert.deepEqual(
      registry.get('recipes').data?.map((r) => r.name),
      ['A2', 'B'],
    )
  })

  it('no-ops when the collection holds no data (never fabricates a partial snapshot)', async () => {
    await applyDoc('recipes', recipe('a', 'A'))
    assert.equal(registry.get('recipes').data, null)
  })
})
