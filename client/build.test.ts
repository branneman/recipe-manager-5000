import {
  buildClient,
  outdirRefusal,
  precacheListOf,
  renderIndexHtml,
  staleAssets,
  unexpectedEntries,
  writeOutputs,
} from './build.ts'
import type { BuiltClient } from './build.ts'
import { classifyFetch } from './src/sw-core.ts'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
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
      ['favicon.ico', 'index.html', 'sw.js'],
    )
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
    // The bundle budget gate is suspended per owner directive 2027-01-02
    // ("Just remove the limit for now, get it done first. Then we will optimise
    // later."): sizes are measured and printed on every build for the later
    // optimisation pass, but nothing here asserts a size is within any limit.
    // The ceilings below are sanity bounds against a pathological build (an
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

    it('injects a precache list equal to the dist listing minus sw.js, root-relative', () => {
      const expected = precacheListOf(built.files)
      // The define-injected JSON array appears verbatim in the bundle…
      assert.ok(
        sw.includes(JSON.stringify(expected)),
        'the emitted sw.js carries the exact precache list',
      )
      // …and names every dist file's root-relative path. sw.js itself is
      // excepted: it must always come from the network, so it is not precached.
      for (const file of built.files) {
        if (file === 'sw.js') continue
        assert.ok(sw.includes(`/${file}`), `sw.js does not name /${file}`)
      }
    })

    it('injects the build hash: the first 16 hex chars of the SHA-256 over the sorted precache list', () => {
      const precache = precacheListOf(built.files)
      const expected = createHash('sha256')
        .update(precache.join('\n'))
        .digest('hex')
        .slice(0, 16)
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

      const hashOf = (result: BuiltClient, sw: string): string => {
        const precache = precacheListOf(result.files)
        const hash = createHash('sha256')
          .update(precache.join('\n'))
          .digest('hex')
          .slice(0, 16)
        assert.ok(
          sw.includes(`"${hash}"`),
          'the emitted sw.js carries the hash over its own dist listing',
        )
        return hash
      }

      assert.notDeepEqual(
        precacheListOf(a.files),
        precacheListOf(b.files),
        'the touched asset changes the precache list',
      )
      assert.notEqual(hashOf(a, swA), hashOf(b, swB))
    } finally {
      await writeFile(touched, original)
      await rm(first, { recursive: true, force: true })
      await rm(second, { recursive: true, force: true })
    }
  })
})
