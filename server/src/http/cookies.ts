// Generic Cookie and Set-Cookie helpers (RFC 6265). The __Host-rm5k_session
// specifics of spec §7.4 — HttpOnly; Secure; SameSite=Lax; Path=/;
// Max-Age=31536000 — are Task 1.4's to choose; these helpers take them as
// options and choose no defaults of their own.

export type SameSite = 'Strict' | 'Lax' | 'None'

export type CookieOptions = {
  readonly domain?: string
  readonly path?: string
  readonly maxAge?: number
  readonly httpOnly?: boolean
  readonly secure?: boolean
  readonly sameSite?: SameSite
}

// The RFC 6265 token alphabet for a cookie name.
const NAME = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/

// Octets a cookie-value cannot contain (RFC 6265 cookie-octet): the space,
// the separators, the quote, the backslash and every control character. An
// empty value is allowed — that is how a cookie is cleared.
const hasForbiddenValueOctet = (value: string): boolean => {
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0
    if (
      code <= 0x20 ||
      code === 0x7f ||
      char === ';' ||
      char === ',' ||
      char === '"' ||
      char === '\\'
    ) {
      return true
    }
  }
  return false
}

// Parses a Cookie header into name → value. Interpretation calls, flagged for
// review: values are taken as sent (never URL-decoded), and a repeated name
// keeps its first occurrence — money refuses a repeated session cookie
// outright; Task 1.4 may wrap this helper with that strictness for
// __Host-rm5k_session specifically.
export const parseCookies = (
  header: string | undefined,
): Record<string, string> => {
  const cookies: Record<string, string> = {}
  if (header === undefined) return cookies
  for (const pair of header.split(';')) {
    const trimmed = pair.trim()
    if (trimmed === '') continue
    const equals = trimmed.indexOf('=')
    if (equals === -1) continue
    const name = trimmed.slice(0, equals).trim()
    if (name === '' || Object.hasOwn(cookies, name)) continue
    cookies[name] = trimmed.slice(equals + 1)
  }
  return cookies
}

// Serializes one Set-Cookie header value, attributes in a fixed order:
// Path, Domain, Max-Age, HttpOnly, Secure, SameSite. Throws on a name or
// value the header cannot carry: fail loudly, never emit a broken header.
export const serializeCookie = (
  name: string,
  value: string,
  options: CookieOptions = {},
): string => {
  if (!NAME.test(name))
    throw new TypeError(`invalid cookie name: ${JSON.stringify(name)}`)
  if (hasForbiddenValueOctet(value)) {
    throw new TypeError(`invalid cookie value for ${name}`)
  }
  const parts = [`${name}=${value}`]
  if (options.path !== undefined) parts.push(`Path=${options.path}`)
  if (options.domain !== undefined) parts.push(`Domain=${options.domain}`)
  if (options.maxAge !== undefined) {
    if (!Number.isInteger(options.maxAge) || options.maxAge < 0) {
      throw new TypeError(`invalid cookie maxAge: ${options.maxAge}`)
    }
    parts.push(`Max-Age=${options.maxAge}`)
  }
  if (options.httpOnly === true) parts.push('HttpOnly')
  if (options.secure === true) parts.push('Secure')
  if (options.sameSite !== undefined) parts.push(`SameSite=${options.sameSite}`)
  return parts.join('; ')
}

// The Set-Cookie that clears a cookie: an empty value that expires now.
export const clearedCookie = (
  name: string,
  options: CookieOptions = {},
): string => serializeCookie(name, '', { ...options, maxAge: 0 })
