// What a route answers, as data. The router writes it, with the headers every
// response carries; a route never touches the response itself.
export type Reply = {
  readonly status: number
  readonly headers: Readonly<Record<string, string>>
  readonly body: string | Buffer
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
