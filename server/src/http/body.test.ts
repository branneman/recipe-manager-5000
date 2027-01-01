import { JSON_BODY_LIMIT, readJson } from './body.ts'
import assert from 'node:assert/strict'
import { createServer, request as httpRequest } from 'node:http'
import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { describe, it } from 'node:test'

const LIMIT = 4096

type Outcome = Awaited<ReturnType<typeof readJson>>

const withServer = async (
  run: (port: number, outcome: Promise<Outcome>) => Promise<void>,
): Promise<void> => {
  let resolveOutcome!: (value: Outcome) => void
  const outcome = new Promise<Outcome>((resolve) => (resolveOutcome = resolve))
  const server: Server = createServer((req, res) => {
    void readJson(req, LIMIT).then((result) => {
      resolveOutcome(result)
      res
        .writeHead(result.ok ? 200 : result.status, { Connection: 'close' })
        .end()
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  try {
    await run((server.address() as AddressInfo).port, outcome)
  } finally {
    server.closeAllConnections()
    await new Promise((resolve) => server.close(resolve))
  }
}

const send = (
  port: number,
  headers: Record<string, string>,
  chunks: readonly Buffer[],
): Promise<void> =>
  new Promise((resolve) => {
    const req = httpRequest(
      { port, host: '127.0.0.1', method: 'POST', headers },
      (res) => {
        res.resume()
        res.on('close', resolve)
      },
    )
    // The server may answer and hang up before the body is all sent.
    req.on('error', () => resolve())
    for (const chunk of chunks) req.write(chunk)
    req.end()
  })

const json = { 'Content-Type': 'application/json' }

describe('JSON_BODY_LIMIT', () => {
  it('is 1 MiB, the DoS bound Task 1.2’s limits refer to (interpretation call)', () => {
    assert.equal(JSON_BODY_LIMIT, 1024 * 1024)
  })
})

describe('readJson()', () => {
  it('parses valid JSON, and allows charset parameters', async () => {
    await withServer(async (port, outcome) => {
      await send(port, { 'Content-Type': 'application/json; charset=utf-8' }, [
        Buffer.from('{"a":1}'),
      ])
      assert.deepEqual(await outcome, { ok: true, value: { a: 1 } })
    })
  })

  it('answers 400 for invalid UTF-8 inside a JSON string, not a replaced character', async () => {
    await withServer(async (port, outcome) => {
      await send(port, json, [
        Buffer.from([0x7b, 0x22, 0x61, 0x22, 0x3a, 0x22, 0xff, 0x22, 0x7d]),
      ])
      assert.deepEqual(await outcome, { ok: false, status: 400 })
    })
  })

  it('answers 415 for a non-JSON content type, and for a missing one', async () => {
    await withServer(async (port, outcome) => {
      await send(port, { 'Content-Type': 'text/plain' }, [Buffer.from('{}')])
      assert.deepEqual(await outcome, { ok: false, status: 415 })
    })
    await withServer(async (port, outcome) => {
      await send(port, {}, [Buffer.from('{}')])
      assert.deepEqual(await outcome, { ok: false, status: 415 })
    })
  })

  it('answers 413 over the limit, with a Content-Length', async () => {
    await withServer(async (port, outcome) => {
      const body = Buffer.alloc(LIMIT + 1, 0x20)
      await send(port, { ...json, 'Content-Length': String(body.length) }, [
        body,
      ])
      assert.deepEqual(await outcome, { ok: false, status: 413 })
    })
  })

  it('answers 413 over the limit, chunked with no Content-Length', async () => {
    await withServer(async (port, outcome) => {
      const chunks = Array.from({ length: 5 }, () => Buffer.alloc(1000, 0x20))
      await send(port, json, chunks)
      assert.deepEqual(await outcome, { ok: false, status: 413 })
    })
  })

  it('accepts exactly the limit', async () => {
    await withServer(async (port, outcome) => {
      const body = Buffer.concat([
        Buffer.from('[]'),
        Buffer.alloc(LIMIT - 2, 0x20),
      ])
      await send(port, json, [body])
      assert.deepEqual(await outcome, { ok: true, value: [] })
    })
  })

  it('answers 400 for invalid JSON, and for an empty body', async () => {
    await withServer(async (port, outcome) => {
      await send(port, json, [Buffer.from('{nope')])
      assert.deepEqual(await outcome, { ok: false, status: 400 })
    })
    await withServer(async (port, outcome) => {
      await send(port, json, [])
      assert.deepEqual(await outcome, { ok: false, status: 400 })
    })
  })
})
