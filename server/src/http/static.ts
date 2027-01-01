import { notFoundReply } from './errors.ts'
import type { Reply } from './reply.ts'
import { open } from 'node:fs/promises'
import { relative, resolve, sep } from 'node:path'

// Static serving for client/dist, spec §7.5, ported from money's
// server/src/http/static.ts. The path logic is pure; serveStatic reads the
// file and answers. Interpretation calls, flagged for review:
// - The SPA fallback is money's rule: a last segment without a dot is a
//   client-side route and serves index.html; a file-like path that is missing
//   is a 404. Spec §7.5 says "unknown non-/api paths fall back to
//   index.html"; serving index.html for a missing .js would mask a broken
//   deploy, so the dot rule is kept.
// - /api paths never fall back: an API path that does not exist says so.
// - Cache classes: index.html, sw.js and manifest.webmanifest are no-cache
//   by name; a hashed name (esbuild's [name]-[hash]) directly under assets/
//   is immutable for a year; everything else is no-cache. The phase 2 client
//   build must emit its hashed files under assets/ with that name shape.

const MAX_SEGMENT_BYTES = 255
const MAX_PATH_BYTES = 1024

// Maps a request target to a path inside root, or null for "404".
export const resolveStatic = (root: string, rawPath: string): string | null => {
  if (!rawPath.startsWith('/')) return null

  const withoutQuery = rawPath.split('?', 1)[0] ?? ''

  let decoded: string
  try {
    // Exactly once: a second decode would turn "%252e" into a ".".
    decoded = decodeURIComponent(withoutQuery)
  } catch {
    return null // a malformed escape
  }
  if (decoded.includes('\0') || decoded.includes('\\')) return null

  // Never the client's index.html: an API path that does not exist says so.
  if (decoded === '/api' || decoded.startsWith('/api/')) return null

  const rootPath = resolve(root)
  if (decoded === '/') return resolve(rootPath, 'index.html')

  const segments = decoded.slice(1).split('/')
  // Empty segments (// and a trailing /), ".", ".." and every dotfile.
  if (segments.some((segment) => segment === '' || segment.startsWith('.')))
    return null

  // Longer than a filesystem allows: opening it would fail with
  // ENAMETOOLONG, not "missing".
  if (
    segments.some((segment) => Buffer.byteLength(segment) > MAX_SEGMENT_BYTES)
  )
    return null

  const last = segments[segments.length - 1] ?? ''
  // A last segment with a dot is a file; without one it is a client-side
  // route, and the SPA fallback serves the shell.
  const target = last.includes('.')
    ? resolve(rootPath, ...segments)
    : resolve(rootPath, 'index.html')

  // The per-segment refusals above should make this unreachable; it is the
  // belt to their braces.
  if (!target.startsWith(rootPath + sep)) return null
  // Many short segments can still pass PATH_MAX (1024 on macOS), and open
  // would fail with ENAMETOOLONG. This keeps it from trying.
  return Buffer.byteLength(target) > MAX_PATH_BYTES ? null : target
}

const CONTENT_TYPES: Readonly<Record<string, string>> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.woff2': 'font/woff2',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
}

// null for an extension that is not served: the caller answers 404.
export const contentTypeOf = (path: string): string | null => {
  const name = path.slice(path.lastIndexOf('/') + 1)
  const dot = name.lastIndexOf('.')
  if (dot === -1) return null
  const extension = name.slice(dot)
  return Object.hasOwn(CONTENT_TYPES, extension)
    ? (CONTENT_TYPES[extension] ?? null)
    : null
}

// esbuild's "[name]-[hash]": the name changes whenever the content does, so a
// year is safe. Only the bundler's own output is trusted to be named that
// way: a file directly under assets/ in the client directory.
const HASHED_NAME = /-[A-Z0-9]{8}\.[a-z0-9.]+$/
const ASSETS = 'assets'
const NO_CACHE_FILES: readonly string[] = [
  'index.html',
  'sw.js',
  'manifest.webmanifest',
]

export const cacheControlOf = (root: string, path: string): string => {
  const inside = relative(resolve(root), path).split(sep)
  const name = inside[inside.length - 1] ?? ''
  if (NO_CACHE_FILES.includes(name)) return 'no-cache'
  const hashed =
    inside[0] === ASSETS && inside.length > 1 && HASHED_NAME.test(name)
  return hashed ? 'public, max-age=31536000, immutable' : 'no-cache'
}

const isMissing = (error: unknown): boolean =>
  error instanceof Error &&
  'code' in error &&
  ['ENOENT', 'ENOTDIR', 'ENAMETOOLONG'].includes(String(error.code))

// Serves one static path from root as a Reply. Opened once and checked
// through the same handle, so what is served is the regular file that was
// checked: a directory, even one named like a file, is not found.
export const serveStatic = async (
  root: string,
  rawPath: string,
): Promise<Reply> => {
  const path = resolveStatic(root, rawPath)
  const type = path === null ? null : contentTypeOf(path)
  if (path === null || type === null) return notFoundReply()
  let file
  try {
    file = await open(path, 'r')
  } catch (error) {
    if (isMissing(error)) return notFoundReply()
    throw error
  }
  try {
    if (!(await file.stat()).isFile()) return notFoundReply()
    const body = await file.readFile()
    return {
      status: 200,
      headers: {
        'Content-Type': type,
        'Cache-Control': cacheControlOf(root, path),
      },
      body,
    }
  } finally {
    await file.close()
  }
}
