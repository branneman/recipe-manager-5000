import { checkBudget, measureBudget } from './budget.ts'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { gzipSync } from 'node:zlib'

// Spec §8.7: initial JS ≤ 80 KB gzip, CSS ≤ 8 KB gzip, gzip measured with
// node:zlib at level 9. The JS gate was owner-confirmed at 60 KB on 2027-01-01
// and raised to 80 KB by PROVISIONAL controller ruling 2027-01-01, pending owner
// ratification (the measured React 19.3.1 floor alone is 69,117 B gzip, so 60 KB
// is infeasible with the confirmed React 19 stack). The boundary is exact: a size
// equal to the budget passes, one byte over fails.

const JS_BUDGET = 80 * 1024
const CSS_BUDGET = 8 * 1024

describe('checkBudget()', () => {
  it('returns no problems well under both budgets', () => {
    assert.deepEqual(checkBudget({ jsGzip: 1000, cssGzip: 500 }), [])
    assert.deepEqual(checkBudget({ jsGzip: 0, cssGzip: 0 }), [])
  })

  it('returns no problems exactly at both boundaries', () => {
    assert.deepEqual(
      checkBudget({ jsGzip: JS_BUDGET, cssGzip: CSS_BUDGET }),
      [],
    )
  })

  it('returns a problem one byte over the JS budget, CSS at its boundary', () => {
    const problems = checkBudget({ jsGzip: JS_BUDGET + 1, cssGzip: CSS_BUDGET })
    assert.equal(problems.length, 1)
    assert.match(problems[0] ?? '', /initial JS/)
    assert.match(problems[0] ?? '', new RegExp(String(JS_BUDGET + 1)))
  })

  it('returns a problem one byte over the CSS budget, JS at its boundary', () => {
    const problems = checkBudget({ jsGzip: JS_BUDGET, cssGzip: CSS_BUDGET + 1 })
    assert.equal(problems.length, 1)
    assert.match(problems[0] ?? '', /initial CSS/)
    assert.match(problems[0] ?? '', new RegExp(String(CSS_BUDGET + 1)))
  })

  it('returns both problems when both are over', () => {
    const problems = checkBudget({
      jsGzip: JS_BUDGET + 1,
      cssGzip: CSS_BUDGET + 1,
    })
    assert.equal(problems.length, 2)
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
