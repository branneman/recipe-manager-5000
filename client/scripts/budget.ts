import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { gzipSync } from 'node:zlib'

// The client's bundle budget, spec §8.7: initial JS ≤ 80 KB gzip, CSS ≤ 8 KB
// gzip, no web fonts. The JS gate was owner-confirmed at 60 KB on 2027-01-01 and
// raised to 80 KB by controller ruling 2027-01-01, ratified by the owner the
// same evening: the measured React 19.3.1 floor alone is 69,117 B gzip, so 60 KB
// is infeasible with the confirmed React 19 stack, and spec §8.7 anticipates
// recalibration once real numbers exist. Zero-dep: node:zlib does the gzip at
// level 9, the same metric the gate is stated in. Run directly, it measures a
// built dist:
//
//   node client/scripts/budget.ts <distdir>
//
// It prints the measured sizes on every run and exits non-zero on a breach, so
// the gate can be tightened once real numbers exist. The build (client/build.ts)
// runs the same check at the end of every production build.

export const JS_BUDGET_GZIP = 80 * 1024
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

// The ways a measured build breaks the budget, or [] when it is within it. The
// boundary is exact: a size equal to the budget passes, one byte over fails.
export const checkBudget = (sizes: BudgetSizes): string[] => {
  const problems: string[] = []
  if (sizes.jsGzip > JS_BUDGET_GZIP) {
    problems.push(
      `initial JS is ${sizes.jsGzip} B gzip, over the ${JS_BUDGET_GZIP} B budget (80 KB)`,
    )
  }
  if (sizes.cssGzip > CSS_BUDGET_GZIP) {
    problems.push(
      `initial CSS is ${sizes.cssGzip} B gzip, over the ${CSS_BUDGET_GZIP} B budget (8 KB)`,
    )
  }
  return problems
}

// The lines a build prints for a measured dist, budgets included.
export const formatSizes = (measured: MeasuredBudget): string[] => [
  `initial JS  ${measured.jsBytes} B raw, ${measured.jsGzip} B gzip (budget ${JS_BUDGET_GZIP} B gzip)  ${measured.jsPath}`,
  `initial CSS ${measured.cssBytes} B raw, ${measured.cssGzip} B gzip (budget ${CSS_BUDGET_GZIP} B gzip)  ${measured.cssPath}`,
]

// The asset path index.html names for `what`, or an error: the build generates
// index.html, so a tag that is missing or malformed means the build is broken,
// not that the budget passed.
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
  const problems = checkBudget(measured)
  for (const problem of problems) console.error(problem)
  if (problems.length > 0) process.exit(1)
}

// Run only when executed directly, so the build and the tests can import the
// rule above.
if (import.meta.main) await main()
