import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { gzipSync } from 'node:zlib'

// The client's bundle measurement and gate, spec §8.7: initial JS ≤ 128 KB
// gzip (131,072 B), CSS ≤ 8 KB gzip (8,192 B), no web fonts. Full history:
// proposed at 60 KB; raised to 80 KB by controller ruling 2027-01-01 and
// ratified by the owner the same evening (the measured React 19.3.1 floor
// alone is 69,117 B gzip, so 60 KB is infeasible with the confirmed React 19
// stack, and spec §8.7 anticipates recalibration once real numbers exist);
// suspended by owner directive 2027-01-02 (chat, verbatim): "Just remove the
// limit for now, get it done first. Then we will optimise later."; and
// re-instated as a HARD gate at 128 KB JS / 8 KB CSS gzip the same day
// (phase-3 kickoff owner decision — the later decision wins over the
// suspension). Zero-dep: node:zlib does the gzip at level 9, the same metric
// the gate is stated in.
//
// Run directly, it measures a built dist:
//
//   node client/scripts/budget.ts <distdir>
//
// It prints the measured sizes on every run, then the breach lines and exit 1
// on a breach (a usage error still exits 2). The build (client/build.ts) runs
// the same measurement and gate at the end of every production build.

export const JS_BUDGET_GZIP = 128 * 1024
export const CSS_BUDGET_GZIP = 8 * 1024

export type BudgetSizes = {
  jsGzip: number
  cssGzip: number
}

export type MeasuredBudget = BudgetSizes & {
  jsBytes: number
  cssBytes: number
  jsPath: string
  cssPath: string
}

// The lines a build prints for a measured dist, the gate budgets included so
// measured is seen against target at a glance.
export const formatSizes = (measured: MeasuredBudget): string[] => [
  `initial JS  ${measured.jsBytes} B raw, ${measured.jsGzip} B gzip (reference ${JS_BUDGET_GZIP} B gzip)  ${measured.jsPath}`,
  `initial CSS ${measured.cssBytes} B raw, ${measured.cssGzip} B gzip (reference ${CSS_BUDGET_GZIP} B gzip)  ${measured.cssPath}`,
]

// The gate, spec §8.7 (re-instated as a hard gate 2027-01-02): the breach
// lines for a measured dist, empty when both sizes are within budget. Pure —
// the build and the CLI decide what to do with the lines (throw / exit 1).
export const checkBudget = (measured: MeasuredBudget): string[] => {
  const lines: string[] = []
  if (measured.jsGzip > JS_BUDGET_GZIP) {
    lines.push(
      `budget breach: initial JS ${measured.jsGzip} B gzip exceeds the ${JS_BUDGET_GZIP} B gzip budget  ${measured.jsPath}`,
    )
  }
  if (measured.cssGzip > CSS_BUDGET_GZIP) {
    lines.push(
      `budget breach: initial CSS ${measured.cssGzip} B gzip exceeds the ${CSS_BUDGET_GZIP} B gzip budget  ${measured.cssPath}`,
    )
  }
  return lines
}

// The asset path index.html names for `what`, or an error: the build generates
// index.html, so a tag that is missing or malformed means the build is broken,
// not that the measurement passed.
const namedPath = (html: string, pattern: RegExp, what: string): string => {
  const match = pattern.exec(html)
  const path = match?.[1]
  if (path === undefined) {
    throw new Error(`index.html names no ${what}`)
  }
  return path
}

// Measures the initial JS (the module script) and CSS (the stylesheet) that
// index.html names, gzip at level 9. Paths in index.html are root-relative, so
// they resolve inside dist by construction; anything else is refused.
export const measureBudget = async (dist: string): Promise<MeasuredBudget> => {
  const html = await readFile(join(dist, 'index.html'), 'utf8')
  const jsPath = namedPath(
    html,
    /<script type="module" src="([^"]+)"><\/script>/,
    'initial script',
  )
  const cssPath = namedPath(
    html,
    /<link rel="stylesheet" href="([^"]+)">/,
    'stylesheet',
  )
  const read = async (rootRelative: string): Promise<Buffer> => {
    if (!rootRelative.startsWith('/')) {
      throw new Error(
        `index.html's asset path is not root-relative: ${JSON.stringify(rootRelative)}`,
      )
    }
    const inside = rootRelative.slice(1)
    if (inside.split('/').includes('..')) {
      throw new Error(
        `index.html's asset path leaves the dist: ${JSON.stringify(rootRelative)}`,
      )
    }
    return readFile(join(dist, inside))
  }
  const [js, css] = await Promise.all([read(jsPath), read(cssPath)])
  return {
    jsPath,
    cssPath,
    jsBytes: js.length,
    cssBytes: css.length,
    jsGzip: gzipSync(js, { level: 9 }).length,
    cssGzip: gzipSync(css, { level: 9 }).length,
  }
}

const main = async (): Promise<void> => {
  const dist = process.argv[2]
  if (dist === undefined || process.argv.length !== 3) {
    console.error('usage: node client/scripts/budget.ts <distdir>')
    process.exit(2)
  }
  const measured = await measureBudget(dist)
  for (const line of formatSizes(measured)) console.log(line)
  const breaches = checkBudget(measured)
  for (const line of breaches) console.error(line)
  if (breaches.length > 0) process.exit(1)
}

// Run only when executed directly, so the build and the tests can import the
// measurement above.
if (import.meta.main) await main()
