import {
  buildClient,
  buildHashOf,
  outdirRefusal,
  precacheListOf,
  renderIndexHtml,
  staleAssets,
  unexpectedEntries,
  writeOutputs,
} from './build.ts'
import type { BuildHashInput, BuiltClient } from './build.ts'
import { checkBudget, measureBudget } from './scripts/budget.ts'
import { classifyFetch, isHashedAsset } from './src/sw-core.ts'
import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  stat,
  utimes,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { after, before, describe, it } from 'node:test'

const CLIENT = import.meta.dirname
const REPO = dirname(CLIENT)
const SRC = join(CLIENT, 'src')

const ASSETS = {
  script: 'assets/main-ABCD2345.js',
  style: 'assets/main-EFGH6723.css',
  boot: 'assets/boot-IJKL4567.js',
}

const html = renderIndexHtml(ASSETS)

// The build hash the emitted sw.js must carry, recomputed here from the dist
// itself. Independent of build.ts: the byte reading — this helper reads each
// file's bytes from the built dist and SHA-256s them, so a build that stopped
// hashing file content fails here. Shared with the modules under test: the
// classification — precacheListOf and isHashedAsset decide which paths are
// precached and which hashed /assets/ names already encode their content, so
// only the stable-named files contribute their bytes' SHA-256 alongside the
// path (controller ruling 1, Task 3.4).
const expectedHashOf = async (
  dist: string,
  files: readonly string[],
): Promise<string> => {
  const precache = precacheListOf(files)
  const lines = await Promise.all(
    precache.map(async (path) =>
      isHashedAsset(path)
        ? path
        : `${path} ${createHash('sha256')
            .update(await readFile(join(dist, path.slice(1))))
            .digest('hex')}`,
    ),
  )
  return createHash('sha256')
    .update(lines.join('\n'))
    .digest('hex')
    .slice(0, 16)
}

describe('renderIndexHtml()', () => {
  it('names the boot script, stylesheet and app script, root-relative under /assets/', () => {
    const at = (needle: string): number => {
      const index = html.indexOf(needle)
      assert.notEqual(index, -1, `index.html has no ${needle}`)
      return index
    }
    // Classic and blocking, before the stylesheet, so the theme is set before
    // first paint; the app script is a module at the end of the body.
    const boot = at(`<script src="/${ASSETS.boot}"></script>`)
    const style = at(`<link rel="stylesheet" href="/${ASSETS.style}">`)
    const script = at(`<script type="module" src="/${ASSETS.script}"></script>`)
    assert.ok(boot < style, 'the boot script must come before the stylesheet')
    assert.ok(style < script, 'the stylesheet must come before the app script')
    assert.match(html, /<link rel="icon" href="\/favicon\.ico"/)
    assert.match(html, /<link rel="manifest" href="\/manifest\.webmanifest">/)
    assert.match(html, /<div id="root"><\/div>/)
  })

  it('has no inline script: every script tag carries a src and an empty body', () => {
    const tags = html.match(/<script[^>]*>[\s\S]*?<\/script>/g) ?? []
    assert.ok(
      tags.length >= 2,
      'index.html names at least the boot and app scripts',
    )
    for (const tag of tags) {
      assert.match(tag, /^<script[^>]*\ssrc="[^"]+"/, tag)
      const body = tag.replace(/^<script[^>]*>/, '').replace(/<\/script>$/, '')
      assert.equal(body, '', `inline script body in ${tag}`)
    }
  })

  it('has no <style> tag and no style attribute: the CSP allows neither', () => {
    assert.doesNotMatch(html, /<style/i)
    assert.doesNotMatch(html, /\sstyle=/i)
  })

  it('refuses an asset path that is not a file directly under assets/', () => {
    for (const bad of [
      'main-ABCD2345.js',
      '/assets/main-ABCD2345.js',
      'assets/nested/main-ABCD2345.js',
      'assets/main-ABCD2345.js/extra',
    ]) {
      assert.throws(
        () => renderIndexHtml({ ...ASSETS, script: bad }),
        /directly under assets\//,
        bad,
      )
    }
  })
})

describe('outdirRefusal()', () => {
  it('refuses a filesystem root', () => {
    assert.match(outdirRefusal('/') ?? '', /filesystem root/)
  })

  it('refuses the repository and everything above it', () => {
    assert.match(outdirRefusal(REPO) ?? '', /holds the repository/)
    assert.match(outdirRefusal(dirname(REPO)) ?? '', /holds the repository/)
  })

  it("refuses the client's sources, and anything holding or inside them", () => {
    assert.match(outdirRefusal(SRC) ?? '', /client's sources/)
    assert.match(outdirRefusal(CLIENT) ?? '', /client's sources/)
    assert.match(outdirRefusal(join(SRC, 'nested')) ?? '', /client's sources/)
  })

  it('allows client/dist and a scratch directory', () => {
    assert.equal(outdirRefusal(join(CLIENT, 'dist')), null)
    assert.equal(outdirRefusal(join(tmpdir(), 'rm5k-build-test')), null)
  })
})

describe('unexpectedEntries()', () => {
  it('allows exactly what a build writes at the top of the outdir', () => {
    assert.deepEqual(
      unexpectedEntries([
        { name: 'index.html', directory: false },
        { name: 'favicon.ico', directory: false },
        { name: 'manifest.webmanifest', directory: false },
        { name: 'icon-192.png', directory: false },
        { name: 'icon-512.png', directory: false },
        { name: 'icon-maskable-192.png', directory: false },
        { name: 'icon-maskable-512.png', directory: false },
        { name: 'sw.js', directory: false },
        { name: '.index.html.tmp', directory: false },
        { name: 'assets', directory: true },
      ]),
      [],
    )
  })

  it('names what no build writes, directories with a trailing slash, sorted', () => {
    assert.deepEqual(
      unexpectedEntries([
        { name: 'src', directory: true },
        { name: 'package.json', directory: false },
        { name: 'assets', directory: true },
      ]),
      ['package.json', 'src/'],
    )
  })
})

describe('precacheListOf()', () => {
  it('lists every dist file except sw.js, root-relative, sorted', () => {
    assert.deepEqual(
      precacheListOf([
        'index.html',
        'sw.js',
        'assets/main-ABCD2345.js',
        'favicon.ico',
      ]),
      ['/assets/main-ABCD2345.js', '/favicon.ico', '/index.html'],
    )
  })

  it('refuses a dist file that is not a valid precache path', () => {
    assert.throws(
      () => precacheListOf(['assets/my file.js']),
      /not a valid precache path/,
    )
  })

  it('excludes sourcemap files: devtools-only bytes are not precached (controller ruling 2)', () => {
    assert.deepEqual(
      precacheListOf([
        'index.html',
        'sw.js',
        'assets/main-ABCD2345.js',
        'assets/main-ABCD2345.js.map',
        'assets/boot-IJKL4567.js.map',
        'manifest.webmanifest',
      ]),
      ['/assets/main-ABCD2345.js', '/index.html', '/manifest.webmanifest'],
    )
  })
})

describe('buildHashOf()', () => {
  const base: BuildHashInput[] = [
    { path: '/assets/main-ABCD2345.js', contentHash: null },
    { path: '/favicon.ico', contentHash: 'aaaa' },
    { path: '/index.html', contentHash: 'bbbb' },
    { path: '/manifest.webmanifest', contentHash: 'cccc' },
  ]

  it('is 16 hex chars and stable for identical inputs', () => {
    const hash = buildHashOf(base)
    assert.match(hash, /^[0-9a-f]{16}$/)
    assert.equal(buildHashOf(base), hash)
  })

  it('rotates when a precache path changes: hashed-asset content changes rotate via their names', () => {
    const changed = base.map((entry) =>
      entry.path === '/assets/main-ABCD2345.js'
        ? { ...entry, path: '/assets/main-WXYZ6789.js' }
        : entry,
    )
    assert.notEqual(buildHashOf(changed), buildHashOf(base))
  })

  it('rotates on a content-only change to a stable-named root file (controller ruling 1)', () => {
    // Same paths in the same order — only the manifest's content hash differs.
    const changed = base.map((entry) =>
      entry.path === '/manifest.webmanifest'
        ? { ...entry, contentHash: 'dddd' }
        : entry,
    )
    assert.notEqual(buildHashOf(changed), buildHashOf(base))
  })
})

describe('staleAssets()', () => {
  it('names the files under assets/ the current build did not write', () => {
    assert.deepEqual(
      staleAssets(
        ['assets/old-ABCD1234.js', 'assets/kept-EFGH6723.css', 'index.html'],
        new Set(['assets/kept-EFGH6723.css']),
      ),
      ['assets/old-ABCD1234.js'],
    )
  })
})

describe('writeOutputs()', () => {
  const withRoot = async (
    run: (root: string) => Promise<void>,
  ): Promise<void> => {
    const root = await mkdtemp(join(tmpdir(), 'rm5k-write-'))
    try {
      await mkdir(join(root, 'assets'), { recursive: true })
      await run(root)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  }

  it('writes a file that is not there yet', async () => {
    await withRoot(async (root) => {
      const path = join(root, 'assets', 'main-ABCD1234.js')
      await writeOutputs(root, [{ path, contents: Buffer.from('one\n') }])
      assert.equal(await readFile(path, 'utf8'), 'one\n')
    })
  })

  it('leaves a file with the same bytes alone: watch mode must not truncate a file the server may be reading', async () => {
    await withRoot(async (root) => {
      const path = join(root, 'assets', 'main-ABCD1234.js')
      await writeFile(path, 'same\n')
      const past = new Date('2000-01-01T00:00:00Z')
      await utimes(path, past, past)
      await writeOutputs(root, [{ path, contents: Buffer.from('same\n') }])
      assert.equal(await readFile(path, 'utf8'), 'same\n')
      const { mtime } = await stat(path)
      assert.equal(mtime.toISOString(), past.toISOString())
    })
  })

  it('rewrites a file whose bytes differ', async () => {
    await withRoot(async (root) => {
      const path = join(root, 'assets', 'main-ABCD1234.js')
      await writeFile(path, 'old\n')
      await writeOutputs(root, [{ path, contents: Buffer.from('new\n') }])
      assert.equal(await readFile(path, 'utf8'), 'new\n')
    })
  })

  it('refuses to write outside the root', async () => {
    await withRoot(async (root) => {
      await assert.rejects(
        writeOutputs(root, [
          { path: join(root, '..', 'escape.js'), contents: Buffer.from('x') },
        ]),
        /outside/,
      )
    })
  })
})

describe('checkBudget() against a synthetic dist', () => {
  it('flags a synthetic over-budget dist: the gate bites before any real build regresses', async () => {
    const dist = await mkdtemp(join(tmpdir(), 'rm5k-budget-gate-'))
    try {
      await mkdir(join(dist, 'assets'), { recursive: true })
      // Incompressible enough to stay far over the 128 KB JS budget: random
      // base64 gzips to roughly its own size.
      const js = randomBytes(200 * 1024).toString('base64')
      await writeFile(
        join(dist, 'index.html'),
        [
          '<!doctype html>',
          '<link rel="stylesheet" href="/assets/main-EFGH6723.css">',
          '<script type="module" src="/assets/main-IJKL4567.js"></script>',
        ].join('\n'),
      )
      await writeFile(
        join(dist, 'assets/main-EFGH6723.css'),
        'body { color: red; }\n',
      )
      await writeFile(join(dist, 'assets/main-IJKL4567.js'), js)
      const lines = checkBudget(await measureBudget(dist))
      assert.equal(lines.length, 1)
      assert.match(lines[0] ?? '', /budget breach: initial JS/)
    } finally {
      await rm(dist, { recursive: true, force: true })
    }
  })
})

describe('buildClient() — the built dist against the static-serving contract', () => {
  let dist: string
  let built: BuiltClient
  let html: string

  before(async () => {
    dist = await mkdtemp(join(tmpdir(), 'rm5k-build-'))
    built = await buildClient({ outdir: dist, mode: 'production' })
    html = await readFile(join(dist, 'index.html'), 'utf8')
  })

  after(async () => {
    await rm(dist, { recursive: true, force: true })
  })

  it('names every file under assets/ with the HASHED_NAME shape', () => {
    // Keep in sync with HASHED_NAME in server/src/http/static.ts: a file
    // directly under assets/ with this name shape gets a year of immutable
    // caching; anything else is served no-cache.
    const HASHED_NAME = /-[A-Z0-9]{8}\.[a-z0-9.]+$/
    const assets = built.files.filter((file) => file.startsWith('assets/'))
    assert.ok(
      assets.length >= 3,
      `expected app, style and boot under assets/, got ${assets.length}`,
    )
    for (const file of assets) {
      assert.match(file.slice('assets/'.length), HASHED_NAME, file)
    }
    assert.deepEqual(
      built.files.filter((file) => !file.includes('/')),
      [
        'favicon.ico',
        'icon-192.png',
        'icon-512.png',
        'icon-maskable-192.png',
        'icon-maskable-512.png',
        'index.html',
        'manifest.webmanifest',
        'sw.js',
      ],
    )
  })

  it('copies the manifest and the four icons to the dist root; the manifest names exactly them', async () => {
    for (const name of [
      'manifest.webmanifest',
      'icon-192.png',
      'icon-512.png',
      'icon-maskable-192.png',
      'icon-maskable-512.png',
    ]) {
      assert.ok(existsSync(join(dist, name)), `missing on disk: ${name}`)
    }
    const manifest = JSON.parse(
      await readFile(join(dist, 'manifest.webmanifest'), 'utf8'),
    ) as {
      name: string
      short_name: string
      display: string
      theme_color: string
      background_color: string
      start_url: string
      scope: string
      icons: {
        src: string
        sizes: string
        type: string
        purpose: string
      }[]
    }
    // The spec §8.5 fields, Task 3.4 step 6.
    assert.equal(manifest.name, 'Recipe Manager 5000')
    assert.equal(manifest.short_name, 'RM5K')
    assert.equal(manifest.display, 'standalone')
    assert.equal(manifest.theme_color, '#f3eed9')
    assert.equal(manifest.background_color, '#f3eed9')
    assert.equal(manifest.start_url, '/')
    assert.equal(manifest.scope, '/')
    assert.deepEqual(manifest.icons.map((icon) => icon.src).sort(), [
      '/icon-192.png',
      '/icon-512.png',
      '/icon-maskable-192.png',
      '/icon-maskable-512.png',
    ])
    assert.deepEqual(manifest.icons.map((icon) => icon.purpose).sort(), [
      'any',
      'any',
      'maskable',
      'maskable',
    ])
    for (const icon of manifest.icons) {
      assert.equal(icon.type, 'image/png')
      assert.match(icon.sizes, /^\d+x\d+$/)
      assert.ok(
        existsSync(join(dist, icon.src.slice(1))),
        `missing on disk: ${icon.src}`,
      )
    }
  })

  it('links the manifest from index.html', () => {
    assert.match(html, /<link rel="manifest" href="\/manifest\.webmanifest">/)
  })

  it('writes every path index.html references', () => {
    const refs = [...html.matchAll(/(?:src|href)="([^"]+)"/g)].map(
      (match) => match[1] ?? '',
    )
    assert.ok(refs.length >= 4, `index.html references ${refs.length} paths`)
    for (const ref of refs) {
      assert.ok(ref.startsWith('/'), `not root-relative: ${ref}`)
      assert.ok(existsSync(join(dist, ref.slice(1))), `missing on disk: ${ref}`)
    }
  })

  it('builds an index.html with no inline script, no <style>, no style attribute', () => {
    const tags = html.match(/<script[^>]*>[\s\S]*?<\/script>/g) ?? []
    assert.ok(tags.length >= 2)
    for (const tag of tags) {
      assert.match(tag, /^<script[^>]*\ssrc="[^"]+"/, tag)
      const body = tag.replace(/^<script[^>]*>/, '').replace(/<\/script>$/, '')
      assert.equal(body, '', `inline script body in ${tag}`)
    }
    assert.doesNotMatch(html, /<style/i)
    assert.doesNotMatch(html, /\sstyle=/i)
  })

  it('measures the initial JS and CSS sizes on every build (non-zero, sane)', () => {
    // The budget gate is re-instated as a hard gate (owner decision
    // 2027-01-02, phase-3 kickoff): initial JS ≤ 131,072 B gzip, CSS ≤
    // 8,192 B gzip, enforced inside buildClient — a breach throws there, so
    // this build existing at all already proves it is within the gate. The
    // ceilings below are sanity bounds against a pathological build (an
    // accidental multi-MB dependency), not budget limits.
    const { measured } = built
    assert.ok(measured.jsGzip > 0, 'the initial JS gzip size is measured')
    assert.ok(measured.cssGzip > 0, 'the initial CSS gzip size is measured')
    assert.ok(measured.jsBytes >= measured.jsGzip)
    assert.ok(measured.cssBytes >= measured.cssGzip)
    assert.ok(
      measured.jsGzip < 1024 * 1024,
      `initial JS ${measured.jsGzip} B gzip is not sane`,
    )
    assert.ok(
      measured.cssGzip < 256 * 1024,
      `initial CSS ${measured.cssGzip} B gzip is not sane`,
    )
  })

  it('passes the re-instated budget gate: checkBudget returns no breach lines for the real build', () => {
    // Owner decision 2027-01-02 (phase-3 kickoff): initial JS ≤ 131,072 B
    // gzip, CSS ≤ 8,192 B gzip, a hard gate enforced inside buildClient.
    assert.deepEqual(checkBudget(built.measured), [])
  })

  describe('the emitted service worker', () => {
    let sw: string

    before(async () => {
      sw = await readFile(join(dist, 'sw.js'), 'utf8')
    })

    it('sits at the dist root, unhashed, not under assets/', () => {
      assert.ok(
        existsSync(join(dist, 'sw.js')),
        'sw.js exists at the dist root',
      )
      assert.deepEqual(
        built.files.filter((file) => file.endsWith('sw.js')),
        ['sw.js'],
      )
    })

    it('injects a precache list equal to the dist listing minus sw.js and the sourcemaps, root-relative', () => {
      const expected = precacheListOf(built.files)
      // The define-injected JSON array appears verbatim in the bundle. This
      // assertion depends on esbuild printing define values byte-identically
      // to JSON.stringify: an esbuild upgrade that reprints them (different
      // escaping or spacing) fails here loudly — acceptable, and pinned by
      // this comment (controller ruling 3, Task 3.4).
      assert.ok(
        sw.includes(JSON.stringify(expected)),
        'the emitted sw.js carries the exact precache list',
      )
      // …and names every dist file's root-relative path. sw.js itself is
      // excepted: it must always come from the network, so it is not
      // precached. The .map sourcemaps are excepted too: devtools-only bytes
      // wasting cache (controller ruling 2); their immutable serving under
      // /assets/ is unaffected.
      for (const file of built.files) {
        if (file === 'sw.js' || file.endsWith('.map')) continue
        assert.ok(sw.includes(`/${file}`), `sw.js does not name /${file}`)
      }
      // The manifest and the four icons are precached…
      for (const path of [
        '/manifest.webmanifest',
        '/icon-192.png',
        '/icon-512.png',
        '/icon-maskable-192.png',
        '/icon-maskable-512.png',
      ]) {
        assert.ok(expected.includes(path), `the precache list misses ${path}`)
        assert.ok(sw.includes(`"${path}"`), `sw.js does not name ${path}`)
      }
      // …and no sourcemap is.
      assert.ok(
        expected.every((path) => !path.endsWith('.map')),
        'no .map entry is precached',
      )
    })

    it('injects the build hash: SHA-256 over the precache paths plus the content hashes of the stable-named root files', async () => {
      const expected = await expectedHashOf(dist, built.files)
      assert.ok(
        sw.includes(`"${expected}"`),
        `the emitted sw.js carries the build hash ${expected}`,
      )
    })

    it('classifies every root-file precache entry as a precached root file', () => {
      // Carried from the Task 3.1 review: guards against a future root
      // filename the ROOT_FILE pattern misses (e.g. one containing @ or +).
      // Root-file entries are the precache entries not under /assets/;
      // /index.html is excluded because sw-core treats it as the navigation
      // shell, served through the navigation strategy — mirrored below.
      const rootFiles = precacheListOf(built.files).filter(
        (path) => !path.startsWith('/assets/') && path !== '/index.html',
      )
      assert.ok(
        rootFiles.length >= 1,
        'expected at least the favicon at the root',
      )
      for (const path of rootFiles) {
        assert.equal(
          classifyFetch(`https://x${path}`, 'same-origin'),
          'precached-root',
          path,
        )
      }
      assert.equal(
        classifyFetch('https://x/index.html', 'navigate'),
        'navigation',
      )
      assert.equal(
        classifyFetch('https://x/index.html', 'same-origin'),
        'network-only',
      )
    })
  })
})

describe('buildClient() — the build hash rotates with content', () => {
  it('changes the injected hash when an asset content changes', async () => {
    const first = await mkdtemp(join(tmpdir(), 'rm5k-rotate-a-'))
    const second = await mkdtemp(join(tmpdir(), 'rm5k-rotate-b-'))
    // The touch must survive esbuild's minification — comments are stripped —
    // so it is an inert rule for a class no element carries; it changes the
    // stylesheet's content hash, and with it the hashed filename that the
    // precache list (and the build hash over it) is computed from.
    const touched = join(SRC, 'style.css')
    const original = await readFile(touched, 'utf8')
    try {
      const a = await buildClient({ outdir: first, mode: 'production' })
      const swA = await readFile(join(first, 'sw.js'), 'utf8')
      await writeFile(
        touched,
        `${original}\n.rm5k-hash-rotation-touch {\n  display: none;\n}\n`,
      )
      const b = await buildClient({ outdir: second, mode: 'production' })
      const swB = await readFile(join(second, 'sw.js'), 'utf8')

      const hashA = await expectedHashOf(first, a.files)
      const hashB = await expectedHashOf(second, b.files)
      assert.ok(
        swA.includes(`"${hashA}"`),
        'the emitted sw.js carries the hash over its own dist listing',
      )
      assert.ok(
        swB.includes(`"${hashB}"`),
        'the emitted sw.js carries the hash over its own dist listing',
      )

      assert.notDeepEqual(
        precacheListOf(a.files),
        precacheListOf(b.files),
        'the touched asset changes the precache list',
      )
      assert.notEqual(hashA, hashB)
    } finally {
      await writeFile(touched, original)
      await rm(first, { recursive: true, force: true })
      await rm(second, { recursive: true, force: true })
    }
  })

  it('rotates the hash on a content-only change to a stable-named root file: the manifest (controller ruling 1)', async () => {
    const first = await mkdtemp(join(tmpdir(), 'rm5k-rotate-manifest-a-'))
    const second = await mkdtemp(join(tmpdir(), 'rm5k-rotate-manifest-b-'))
    // A content-only change: the same file name, so the precache list is
    // byte-identical between the two builds. Only the file's bytes differ —
    // and the cache name rm5k-<hash> must still rotate, or the SW would keep
    // serving the stale manifest cache-first.
    const touched = join(SRC, 'manifest.webmanifest')
    const original = await readFile(touched, 'utf8')
    try {
      const a = await buildClient({ outdir: first, mode: 'production' })
      const swA = await readFile(join(first, 'sw.js'), 'utf8')
      await writeFile(touched, `${original}\n`)
      const b = await buildClient({ outdir: second, mode: 'production' })
      const swB = await readFile(join(second, 'sw.js'), 'utf8')

      assert.deepEqual(
        precacheListOf(a.files),
        precacheListOf(b.files),
        'the precache list is unchanged — the change is content-only',
      )
      const hashA = await expectedHashOf(first, a.files)
      const hashB = await expectedHashOf(second, b.files)
      assert.ok(swA.includes(`"${hashA}"`), 'sw.js A carries its own hash')
      assert.ok(swB.includes(`"${hashB}"`), 'sw.js B carries its own hash')
      assert.notEqual(
        hashA,
        hashB,
        'a content-only manifest change rotates the cache name',
      )
    } finally {
      await writeFile(touched, original)
      await rm(first, { recursive: true, force: true })
      await rm(second, { recursive: true, force: true })
    }
  })
})
