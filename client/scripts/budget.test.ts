import { checkBudget, measureBudget } from './budget.ts'
import type { MeasuredBudget } from './budget.ts'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { gzipSync } from 'node:zlib'

// Spec §8.7 budgets, re-instated as a HARD gate on 2027-01-02 (phase-3
// kickoff owner decision — the later decision wins over the same-day
// suspension): initial JS ≤ 128 KB gzip (131,072 B), CSS ≤ 8 KB gzip
// (8,192 B), gzip measured with node:zlib at level 9. Full history: proposed
// at 60 KB, raised to 80 KB by controller ruling 2027-01-01 and ratified by
// the owner the same evening (the measured React 19.3.1 floor alone is
// 69,117 B gzip, so 60 KB was infeasible with the confirmed React 19 stack),
// suspended by owner directive 2027-01-02, re-instated at 128 KB the same
// day. These tests pin the gate: checkBudget returns no breach lines at or
// under the budgets and breach lines above them, and the CLI exits 1 on a
// breach (a usage error still exits 2).

const measuredOf = (jsGzip: number, cssGzip: number): MeasuredBudget => ({
  jsGzip,
  cssGzip,
  jsBytes: jsGzip * 2,
  cssBytes: cssGzip * 2,
  jsPath: '/assets/main-ABCD2345.js',
  cssPath: '/assets/main-EFGH6723.css',
})

describe('checkBudget()', () => {
  it('returns no breach lines at exactly the budgets: 131,072 B JS / 8,192 B CSS gzip', () => {
    assert.deepEqual(checkBudget(measuredOf(131072, 8192)), [])
  })

  it('returns no breach lines under the budgets', () => {
    assert.deepEqual(checkBudget(measuredOf(84283, 1544)), [])
  })

  it('returns a breach line when the initial JS is over budget', () => {
    const lines = checkBudget(measuredOf(131073, 8192))
    assert.equal(lines.length, 1)
    assert.match(
      lines[0] ?? '',
      /budget breach: initial JS 131073 B gzip exceeds the 131072 B gzip budget/,
    )
  })

  it('returns a breach line when the initial CSS is over budget', () => {
    const lines = checkBudget(measuredOf(131072, 8193))
    assert.equal(lines.length, 1)
    assert.match(
      lines[0] ?? '',
      /budget breach: initial CSS 8193 B gzip exceeds the 8192 B gzip budget/,
    )
  })

  it('returns one breach line per breached budget when both are over', () => {
    const lines = checkBudget(measuredOf(200000, 9000))
    assert.equal(lines.length, 2)
    assert.match(lines[0] ?? '', /budget breach: initial JS/)
    assert.match(lines[1] ?? '', /budget breach: initial CSS/)
  })
})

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

  const writeDist = async (
    dist: string,
    js: string,
    css: string,
  ): Promise<void> => {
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
  }

  const runCli = (args: string[]) =>
    spawnSync(
      process.execPath,
      [join(import.meta.dirname, 'budget.ts'), ...args],
      { encoding: 'utf8' },
    )

  it('prints the measured sizes and exits 1 on a budget breach (gate re-instated 2027-01-02)', async () => {
    await withDist(async (dist) => {
      // Incompressible enough to stay far over the 128 KB budget: random
      // base64 gzips to roughly its own size.
      const js = randomBytes(200 * 1024).toString('base64')
      const css = 'body { color: red; }\n'
      await writeDist(dist, js, css)
      const run = runCli([dist])
      assert.equal(
        run.status,
        1,
        `expected exit 1, got ${run.status}; stderr: ${run.stderr}`,
      )
      assert.match(run.stdout, /initial JS\s+\d+ B raw, \d+ B gzip/)
      assert.match(run.stdout, /initial CSS\s+\d+ B raw, \d+ B gzip/)
      assert.ok(
        run.stdout.includes(String(gzipSync(js, { level: 9 }).length)),
        'the printed JS gzip size is the measured one',
      )
      assert.match(run.stderr, /budget breach: initial JS/)
    })
  })

  it('prints the measured sizes and exits 0 within the budgets', async () => {
    await withDist(async (dist) => {
      const js = 'console.log("hello")\n'.repeat(100)
      const css = 'body { color: red; }\n'.repeat(100)
      await writeDist(dist, js, css)
      const run = runCli([dist])
      assert.equal(
        run.status,
        0,
        `expected exit 0, got ${run.status}; stderr: ${run.stderr}`,
      )
      assert.match(run.stdout, /initial JS\s+\d+ B raw, \d+ B gzip/)
      assert.match(run.stdout, /initial CSS\s+\d+ B raw, \d+ B gzip/)
      assert.equal(run.stderr, '')
    })
  })

  it('exits 2 on a usage error', () => {
    const run = runCli([])
    assert.equal(run.status, 2)
    assert.match(run.stderr, /usage: node client\/scripts\/budget\.ts/)
  })
})
