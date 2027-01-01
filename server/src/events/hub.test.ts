import { makeHub } from './hub.ts'
import assert from 'node:assert/strict'
import type { ServerResponse } from 'node:http'
import { describe, it } from 'node:test'

// Tier-1 tests for the SSE hub (spec §7.3/§7.5: /api/events is
// text/event-stream with a 25 s heartbeat comment and a retry: hint). The
// hub writes to ServerResponses; a stub captures the writes and lets the
// test fire 'close'.

const stubResponse = (): {
  response: ServerResponse
  written: string[]
  fireClose: () => void
} => {
  const written: string[] = []
  const listeners = new Map<string, () => void>()
  const response = {
    write(chunk: string): boolean {
      written.push(chunk)
      return true
    },
    on(event: string, listener: () => void): unknown {
      listeners.set(event, listener)
      return response
    },
  } as unknown as ServerResponse
  return {
    response,
    written,
    fireClose: () => listeners.get('close')?.(),
  }
}

const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms))

describe('SSE hub', () => {
  it('greets a subscriber with the retry hint', () => {
    const hub = makeHub({ retryMs: 5000 })
    const stub = stubResponse()
    hub.subscribe(stub.response)
    assert.deepEqual(stub.written, ['retry: 5000\n\n'])
    hub.close()
  })

  it('publishes an event to every subscriber as id + data lines', () => {
    const hub = makeHub()
    const first = stubResponse()
    const second = stubResponse()
    hub.subscribe(first.response)
    hub.subscribe(second.response)
    hub.publish({ collection: 'recipes', id: 'r1', rev: 7 })
    const expected =
      'id: 7\ndata: {"collection":"recipes","id":"r1","rev":7}\n\n'
    assert.deepEqual(first.written, ['retry: 3000\n\n', expected])
    assert.deepEqual(second.written, ['retry: 3000\n\n', expected])
    hub.close()
  })

  it('omits the id when the event has none (bulk writes)', () => {
    const hub = makeHub()
    const stub = stubResponse()
    hub.subscribe(stub.response)
    hub.publish({ collection: 'recipes', rev: 3 })
    assert.ok(stub.written[1]?.includes('"rev":3'))
    assert.ok(!stub.written[1]?.includes('"id"'))
    hub.close()
  })

  it('sends a heartbeat comment on the interval', async () => {
    const hub = makeHub({ heartbeatMs: 20 })
    const stub = stubResponse()
    hub.subscribe(stub.response)
    await sleep(70)
    assert.ok(
      stub.written.some((chunk) => chunk.startsWith(': ')),
      `expected a heartbeat comment, got ${JSON.stringify(stub.written)}`,
    )
    hub.close()
  })

  it('drops a subscriber when its response closes', () => {
    const hub = makeHub()
    const stub = stubResponse()
    hub.subscribe(stub.response)
    stub.fireClose()
    hub.publish({ collection: 'recipes', rev: 1 })
    assert.equal(stub.written.length, 1) // only the retry hint
    hub.close()
  })

  it('close() stops the heartbeat', async () => {
    const hub = makeHub({ heartbeatMs: 20 })
    const stub = stubResponse()
    hub.subscribe(stub.response)
    hub.close()
    const count = stub.written.length
    await sleep(70)
    assert.equal(stub.written.length, count)
  })
})
