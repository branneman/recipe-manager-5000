// What a route answers, as data. The router writes it, with the headers every
// response carries; a route never touches the response itself.
//
// closeConnection (Task 1.5, ruling D): set on the 413/415 replies of a body
// readJson refused without draining. The write path answers and then closes
// the socket, so a slow client cannot hold the connection open.
export type Reply = {
  readonly status: number
  readonly headers: Readonly<Record<string, string>>
  readonly body: string | Buffer
  readonly closeConnection?: boolean
}

const JSON_TYPE = 'application/json; charset=utf-8'

export const jsonReply = (
  status: number,
  value: unknown,
  headers: Readonly<Record<string, string>> = {},
): Reply => ({
  status,
  headers: { 'Content-Type': JSON_TYPE, ...headers },
  body: JSON.stringify(value),
})

export const emptyReply = (
  status = 204,
  headers: Readonly<Record<string, string>> = {},
): Reply => ({
  status,
  headers,
  body: '',
})
