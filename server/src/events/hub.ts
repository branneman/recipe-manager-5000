import type { ServerResponse } from 'node:http'

// The SSE hub (spec §7.3: GET /api/events is text/event-stream with a
// heartbeat comment every 25 s and a retry: hint; §7.2: every domain mutation
// emits its event after commit, carrying the bumped global rev). The server
// wiring writes the response headers and then hands the response to
// subscribe(); the hub owns the subscriber set, the heartbeat and publish().
//
// Interpretation calls, flagged for review:
// - The retry hint is 3000 ms (the spec names no number).
// - Events are written as an SSE id line (the rev, so a reconnecting client
//   can resume) plus one data line of JSON: {collection, id?, rev}.
// - A write to a dead subscriber drops that subscriber instead of failing the
//   mutation that published: a dropped phone is normal, not an error.

export type SseEvent = {
  readonly collection: string
  readonly id?: string
  readonly rev: number
}

export type Hub = {
  subscribe(response: ServerResponse): void
  publish(event: SseEvent): void
  close(): void
}

export const HEARTBEAT_MS = 25_000
export const RETRY_MS = 3_000

export const makeHub = (
  options: { readonly heartbeatMs?: number; readonly retryMs?: number } = {},
): Hub => {
  const heartbeatMs = options.heartbeatMs ?? HEARTBEAT_MS
  const retryMs = options.retryMs ?? RETRY_MS
  const subscribers = new Set<ServerResponse>()

  const heartbeat = setInterval(() => {
    for (const response of subscribers) {
      try {
        response.write(': heartbeat\n\n')
      } catch {
        subscribers.delete(response)
      }
    }
  }, heartbeatMs)
  // Never keep the process alive for a heartbeat alone.
  heartbeat.unref()

  const write = (response: ServerResponse, chunk: string): void => {
    try {
      response.write(chunk)
    } catch {
      subscribers.delete(response)
    }
  }

  return {
    subscribe(response) {
      subscribers.add(response)
      response.on('close', () => {
        subscribers.delete(response)
      })
      write(response, `retry: ${retryMs}\n\n`)
    },
    publish(event) {
      const data = JSON.stringify(event)
      for (const response of subscribers) {
        write(response, `id: ${event.rev}\ndata: ${data}\n\n`)
      }
    },
    close() {
      clearInterval(heartbeat)
      subscribers.clear()
    },
  }
}
