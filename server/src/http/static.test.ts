import {
  cacheControlOf,
  contentTypeOf,
  resolveStatic,
  serveStatic,
} from './static.ts'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, describe, it } from 'node:test'

const dir = '/srv/client'

describe('resolveStatic()', () => {
  it('maps the root and extensionless paths to index.html (the SPA fallback)', () => {
    for (const path of ['/', '/login', '/a/b', '/?x=1', '/recipes']) {
      assert.equal(resolveStatic(dir, path), `${dir}/index.html`, path)
    }
  })

  it('resolves a file inside the directory, and drops the query', () => {
    assert.equal(
      resolveStatic(dir, '/app-ABCD1234.js'),
      `${dir}/app-ABCD1234.js`,
    )
    assert.equal(resolveStatic(dir, '/assets/a.css?v=2'), `${dir}/assets/a.css`)
  })

  it('never falls back to index.html for an /api path', () => {
    for (const path of ['/api', '/api/', '/api/recipes', '/api/recipes/r1']) {
      assert.equal(resolveStatic(dir, path), null, path)
    }
  })

  it('refuses every way out of the directory', () => {
    for (const path of [
      '/../x',
      '/%2e%2e/x',
      '/..%2fx',
      '/a/../../x',
      '/./x',
      '/%2E%2E/x.js',
    ]) {
      assert.equal(resolveStatic(dir, path), null, path)
    }
  })

  it('decodes a path exactly once: %252e%252e/x.js is a literal name inside', () => {
    assert.equal(resolveStatic(dir, '/%252e%252e/x.js'), `${dir}/%2e%2e/x.js`)
  })

  it('refuses a backslash, an empty segment, a NUL, a dotfile and a malformed escape', () => {
    for (const path of [
      '/a\\b',
      '//etc/passwd',
      '/a//b',
      '/x%00.js',
      '/%zz',
      '/.well-known/x',
      '/a/.hidden',
    ]) {
      assert.equal(resolveStatic(dir, path), null, path)
    }
  })

  it('refuses a path that does not start with /', () => {
    assert.equal(resolveStatic(dir, 'etc/passwd'), null)
  })
})

describe('contentTypeOf()', () => {
  it('knows the types the client build emits', () => {
    assert.equal(contentTypeOf('/x/index.html'), 'text/html; charset=utf-8')
    assert.equal(
      contentTypeOf('/x/app-ABCD1234.js'),
      'text/javascript; charset=utf-8',
    )
    assert.equal(contentTypeOf('/x/assets/a.css'), 'text/css; charset=utf-8')
    assert.equal(
      contentTypeOf('/x/manifest.webmanifest'),
      'application/manifest+json',
    )
    assert.equal(contentTypeOf('/x/icon.png'), 'image/png')
    assert.equal(contentTypeOf('/x/font.woff2'), 'font/woff2')
    assert.equal(contentTypeOf('/x/sw.js'), 'text/javascript; charset=utf-8')
  })

  it('returns null for an extension that is not served, and for none', () => {
    assert.equal(contentTypeOf('/x/file.zip'), null)
    assert.equal(contentTypeOf('/x/noextension'), null)
  })
})

describe('cacheControlOf()', () => {
  it('gives the spec §7.5 no-cache to index.html, sw.js and manifest.webmanifest', () => {
    for (const name of ['index.html', 'sw.js', 'manifest.webmanifest']) {
      assert.equal(cacheControlOf(dir, `${dir}/${name}`), 'no-cache', name)
    }
  })

  it('gives a hashed asset under assets/ a year, immutable', () => {
    assert.equal(
      cacheControlOf(dir, `${dir}/assets/app-ABCD1234.js`),
      'public, max-age=31536000, immutable',
    )
  })

  it('keeps everything else no-cache: unhashed assets, loose files, other directories', () => {
    assert.equal(cacheControlOf(dir, `${dir}/assets/style.css`), 'no-cache')
    assert.equal(cacheControlOf(dir, `${dir}/robots.txt`), 'no-cache')
    assert.equal(cacheControlOf(dir, `${dir}/page.html`), 'no-cache')
    assert.equal(
      cacheControlOf(dir, `${dir}/other/app-ABCD1234.js`),
      'no-cache',
    )
    // A hash-shaped name outside assets/ is only a name.
    assert.equal(cacheControlOf(dir, `${dir}/app-ABCD1234.js`), 'no-cache')
  })
})

describe('serveStatic()', () => {
  let root: string

  before(() => {
    root = mkdtempSync(join(tmpdir(), 'rm5k-static-'))
    mkdirSync(join(root, 'assets'))
    writeFileSync(join(root, 'index.html'), '<html>shell</html>')
    writeFileSync(join(root, 'sw.js'), '// sw')
    writeFileSync(join(root, 'manifest.webmanifest'), '{"name":"rm5k"}')
    writeFileSync(join(root, 'robots.txt'), 'User-agent: *')
    writeFileSync(join(root, 'assets', 'app-ABCD1234.js'), '// bundled')
    writeFileSync(join(root, 'assets', 'style.css'), 'body {}')
  })

  after(() => {
    rmSync(root, { recursive: true, force: true })
  })

  it('serves index.html at the root with no-cache', async () => {
    const reply = await serveStatic(root, '/')
    assert.equal(reply.status, 200)
    assert.equal(reply.headers['Content-Type'], 'text/html; charset=utf-8')
    assert.equal(reply.headers['Cache-Control'], 'no-cache')
    assert.equal(String(reply.body), '<html>shell</html>')
  })

  it('serves sw.js and manifest.webmanifest with no-cache and their types', async () => {
    const sw = await serveStatic(root, '/sw.js')
    assert.equal(sw.status, 200)
    assert.equal(sw.headers['Cache-Control'], 'no-cache')
    assert.equal(sw.headers['Content-Type'], 'text/javascript; charset=utf-8')
    const manifest = await serveStatic(root, '/manifest.webmanifest')
    assert.equal(manifest.status, 200)
    assert.equal(manifest.headers['Cache-Control'], 'no-cache')
    assert.equal(manifest.headers['Content-Type'], 'application/manifest+json')
  })

  it('serves a hashed asset under assets/ as immutable, an unhashed one as no-cache', async () => {
    const hashed = await serveStatic(root, '/assets/app-ABCD1234.js')
    assert.equal(hashed.status, 200)
    assert.equal(
      hashed.headers['Cache-Control'],
      'public, max-age=31536000, immutable',
    )
    assert.equal(String(hashed.body), '// bundled')
    const plain = await serveStatic(root, '/assets/style.css')
    assert.equal(plain.status, 200)
    assert.equal(plain.headers['Cache-Control'], 'no-cache')
  })

  it('falls back to index.html for unknown non-/api paths (the SPA fallback)', async () => {
    for (const path of ['/recipes', '/recipe/abc123', '/meal-plans/m1/days']) {
      const reply = await serveStatic(root, path)
      assert.equal(reply.status, 200, path)
      assert.equal(String(reply.body), '<html>shell</html>', path)
      assert.equal(reply.headers['Cache-Control'], 'no-cache', path)
    }
  })

  it('answers 404 for a missing file, an unserved extension and any /api path', async () => {
    for (const path of [
      '/missing.js',
      '/assets/missing-ABCD1234.js',
      '/file.zip',
      '/api',
      '/api/recipes',
      '/api/recipes/r1',
    ]) {
      const reply = await serveStatic(root, path)
      assert.equal(reply.status, 404, path)
      assert.deepEqual(JSON.parse(String(reply.body)), {
        error: { code: 'not_found', message: 'Not found' },
      })
    }
  })

  it('refuses path traversal', async () => {
    for (const path of [
      '/../x',
      '/%2e%2e/x',
      '/..%2fx',
      '/a/../../x',
      '/assets/../index.html',
    ]) {
      const reply = await serveStatic(root, path)
      assert.equal(reply.status, 404, path)
    }
  })
})
