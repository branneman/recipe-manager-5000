import { measureBudget } from './budget.ts'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { gzipSync } from 'node:zlib'

// Spec §8.7 reference budgets: initial JS ≤ 80 KB gzip, CSS ≤ 8 KB gzip, gzip
// measured with node:zlib at level 9. The JS gate was owner-confirmed at 60 KB
// on 2027-01-01 and raised to 80 KB by controller ruling 2027-01-01, ratified by
// the owner the same evening (the measured React 19.3.1 floor alone is 69,117 B
// gzip, so 60 KB is infeasible with the confirmed React 19 stack).
//
// **Suspended by owner directive 2027-01-02** (chat, verbatim): "Just remove the
// limit for now, get it done first. Then we will optimise later." The gate no
// longer fails the build; measurement and printing on every run stay, because
// the numbers feed the later optimisation pass. These tests therefore assert
// measurement correctness only — never that a size is within any limit, and
// never that a breach fails anything.

describe('measureBudget()', () => {
  const withDist = async (
    run: (dist: string) => Promise<void>,
  ): Promise<void> => {
    const dist = await mkdtemp(join(tmpdir(), 'rm5k-budget-'))
    try {
      await run(dist)
    } finally {
      await rm(dist, { recursive: true, force: true })
    }
  }

  const writeDist = async (
    dist: string,
    html: string,
    files: Record<string, string>,
  ): Promise<void> => {
    await mkdir(join(dist, 'assets'), { recursive: true })
    await writeFile(join(dist, 'index.html'), html)
    for (const [name, contents] of Object.entries(files)) {
      await writeFile(join(dist, name), contents)
    }
  }

  it('measures the initial JS and CSS named by index.html, gzip at level 9', async () => {
    await withDist(async (dist) => {
      const js = 'console.log("hello")\n'.repeat(100)
      const css = 'body { color: red; }\n'.repeat(100)
      await writeDist(
        dist,
        [
          '<!doctype html>',
          '<script src="/assets/boot-ABCD1234.js"></script>',
          '<link rel="stylesheet" href="/assets/main-EFGH6723.css">',
          '<script type="module" src="/assets/main-IJKL4567.js"></script>',
        ].join('\n'),
        {
          'assets/boot-ABCD1234.js': 'boot\n',
          'assets/main-EFGH6723.css': css,
          'assets/main-IJKL4567.js': js,
        },
      )
      const measured = await measureBudget(dist)
      assert.equal(measured.jsBytes, js.length)
      assert.equal(measured.cssBytes, css.length)
      assert.equal(measured.jsGzip, gzipSync(js, { level: 9 }).length)
      assert.equal(measured.cssGzip, gzipSync(css, { level: 9 }).length)
      assert.equal(measured.jsPath, '/assets/main-IJKL4567.js')
      assert.equal(measured.cssPath, '/assets/main-EFGH6723.css')
    })
  })

  it('refuses an index.html that names no module script', async () => {
    await withDist(async (dist) => {
      await writeDist(dist, '<!doctype html><p>no scripts</p>\n', {})
      await assert.rejects(measureBudget(dist), /no initial script/)
    })
  })

  it('refuses an index.html that names no stylesheet', async () => {
    await withDist(async (dist) => {
      await writeDist(
        dist,
        '<script type="module" src="/assets/main-IJKL4567.js"></script>\n',
        { 'assets/main-IJKL4567.js': 'x\n' },
      )
      await assert.rejects(measureBudget(dist), /no stylesheet/)
    })
  })

  it('refuses an asset path that is not root-relative', async () => {
    await withDist(async (dist) => {
      await writeDist(
        dist,
        [
          '<link rel="stylesheet" href="/assets/main-EFGH6723.css">',
          '<script type="module" src="assets/main-IJKL4567.js"></script>',
        ].join('\n'),
        {
          'assets/main-EFGH6723.css': 'x\n',
          'assets/main-IJKL4567.js': 'x\n',
        },
      )
      await assert.rejects(measureBudget(dist), /root-relative/)
    })
  })
})

describe('the budget CLI', () => {
  const withDist = async (
    run: (dist: string) => Promise<void>,
  ): Promise<void> => {
    const dist = await mkdtemp(join(tmpdir(), 'rm5k-budget-'))
    try {
      await run(dist)
    } finally {
      await rm(dist, { recursive: true, force: true })
    }
  }

  it('prints the measured sizes and exits zero even far over the reference budget (gate suspended 2027-01-02)', async () => {
    await withDist(async (dist) => {
      // Incompressible enough to stay far over the 80 KB reference: random
      // base64 gzips to roughly its own size.
      const js = randomBytes(200 * 1024).toString('base64')
      const css = 'body { color: red; }\n'
      await mkdir(join(dist, 'assets'), { recursive: true })
      await writeFile(
        join(dist, 'index.html'),
        [
          '<!doctype html>',
          '<link rel="stylesheet" href="/assets/main-EFGH6723.css">',
          '<script type="module" src="/assets/main-IJKL4567.js"></script>',
        ].join('\n'),
      )
      await writeFile(join(dist, 'assets/main-EFGH6723.css'), css)
      await writeFile(join(dist, 'assets/main-IJKL4567.js'), js)
      const run = spawnSync(
        process.execPath,
        [join(import.meta.dirname, 'budget.ts'), dist],
        { encoding: 'utf8' },
      )
      assert.equal(
        run.status,
        0,
        `expected exit 0, got ${run.status}; stderr: ${run.stderr}`,
      )
      assert.match(run.stdout, /initial JS\s+\d+ B raw, \d+ B gzip/)
      assert.match(run.stdout, /initial CSS\s+\d+ B raw, \d+ B gzip/)
      assert.ok(
        run.stdout.includes(String(gzipSync(js, { level: 9 }).length)),
        'the printed JS gzip size is the measured one',
      )
    })
  })
})
