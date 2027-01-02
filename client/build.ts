import { formatSizes, measureBudget } from './scripts/budget.ts'
import type { MeasuredBudget } from './scripts/budget.ts'
import { isPrecachePath } from './src/sw-core.ts'
import { build, context, formatMessages } from 'esbuild'
import type {
  BuildOptions,
  BuildResult,
  Message,
  Metafile,
  OutputFile,
  Plugin,
} from 'esbuild'
import { createHash } from 'node:crypto'
import {
  copyFile,
  mkdir,
  readFile,
  readdir,
  rename,
  rm,
  writeFile,
} from 'node:fs/promises'
import {
  dirname,
  isAbsolute,
  join,
  parse,
  relative,
  resolve,
  sep,
} from 'node:path'

// The client's build: esbuild over the app and the pre-paint theme boot script,
// the favicon beside them, an index.html that names what it wrote, and then a
// second pass bundling the service worker with the precache list and the build
// hash injected (phase 3, Task 3.2).
// Modeled on money's client/build.ts, adapted per the phase-2 plan: no web fonts
// (system font stack, spec §8.6), the favicon copied from public/ instead of an
// esbuild entry, and the spec §8.7 bundle measurement run at the end of every
// build. The budget gate is suspended per owner directive 2027-01-02 ("Just
// remove the limit for now, get it done first. Then we will optimise later."):
// sizes are still measured and printed on every build for the later optimisation
// pass, but a breach no longer fails the build.
//
// Run directly, it builds in production mode:
//
//   node client/build.ts <outdir> [--watch]
//
// This file runs in Node, so the client tsconfig checks it too. The budget
// measurement is computed here and returned; printing happens at the command
// line edge. Per owner directive 2027-01-02 nothing exits non-zero on a breach.

export type Mode = 'production' | 'development'

// Paths relative to the output directory, each a file directly under assets/.
export type IndexAssets = {
  script: string
  style: string
  boot: string
}

export type BuiltClient = {
  files: string[]
  measured: MeasuredBudget
}

const CLIENT = import.meta.dirname
const REPO = dirname(CLIENT)
const SRC = join(CLIENT, 'src')
const FAVICON = join(REPO, 'public', 'favicon.ico')
const ASSETS = 'assets'

// As esbuild's metafile names them: relative to CLIENT, its working directory.
const MAIN_ENTRY = 'src/main.tsx'
const BOOT_ENTRY = 'src/boot.ts'
const SW_ENTRY = 'src/sw.js'

// --- index.html --------------------------------------------------------------------------

const ASSET_PATH = /^assets\/[A-Za-z0-9_-]+(?:\.[A-Za-z0-9]+)+$/

// Root-relative, so a client-side route such as /recipes/123 still loads
// /assets/…, and of this origin by construction: no scheme and no host.
const hrefOf = (name: keyof IndexAssets, path: string): string => {
  if (!ASSET_PATH.test(path)) {
    throw new Error(
      `index.html's ${name} must be a file directly under assets/, not ${JSON.stringify(path)}`,
    )
  }
  return `/${path}`
}

// No inline script, no <style> and no style attribute: the CSP allows neither.
export const renderIndexHtml = (assets: IndexAssets): string => {
  const boot = hrefOf('boot', assets.boot)
  const style = hrefOf('style', assets.style)
  const script = hrefOf('script', assets.script)
  return [
    '<!doctype html>',
    '<html lang="en">',
    '  <head>',
    '    <meta charset="utf-8">',
    '    <meta name="viewport" content="width=device-width, initial-scale=1">',
    '    <meta name="color-scheme" content="light dark">',
    '    <title>Recipe Manager 5000</title>',
    // Classic and blocking, before the stylesheet, so the theme is set before first paint.
    `    <script src="${boot}"></script>`,
    `    <link rel="stylesheet" href="${style}">`,
    // Copied to the dist root by the build; named, so the browser does not also
    // ask for /favicon.ico.
    '    <link rel="icon" href="/favicon.ico" sizes="any">',
    '  </head>',
    '  <body>',
    '    <div id="root"></div>',
    `    <script type="module" src="${script}"></script>`,
    '    <noscript>Recipe Manager 5000 needs JavaScript.</noscript>',
    '  </body>',
    '</html>',
    '',
  ].join('\n')
}

// --- the output directory ----------------------------------------------------------------

const within = (parent: string, path: string): boolean =>
  path === parent || path.startsWith(parent + sep)

// Why emptying outdir would be a disaster, or null when it would not.
export const outdirRefusal = (outdir: string): string | null => {
  const path = resolve(outdir)
  if (parse(path).root === path) {
    return `refusing to empty ${path}: it is a filesystem root`
  }
  if (within(path, REPO)) {
    return `refusing to empty ${path}: it holds the repository`
  }
  if (within(path, SRC) || within(SRC, path)) {
    return `refusing to empty ${path}: it holds or is the client's sources`
  }
  return null
}

// What a build leaves at the top of outdir: index.html, favicon.ico and sw.js
// as files, assets/ as a directory, and the temporary index.html if a build
// stopped between its two steps.
const BUILD_FILES: ReadonlySet<string> = new Set([
  'index.html',
  'favicon.ico',
  'sw.js',
  '.index.html.tmp',
])

// The entries of outdir that no build writes, sorted, a directory with a trailing
// slash. What is inside assets/ is not judged: whatever it holds, a build put it
// there.
export const unexpectedEntries = (
  entries: readonly { name: string; directory: boolean }[],
): string[] =>
  entries
    .filter(({ name, directory }) =>
      directory ? name !== ASSETS : !BUILD_FILES.has(name),
    )
    .map(({ name, directory }) => (directory ? `${name}/` : name))
    .sort()

// The precache list the service worker is injected with (Task 3.2): every
// file the build wrote, root-relative and sorted, except sw.js itself — the
// worker must always come from the network so an update is never served
// stale. Each entry is validated against sw-core's precache-path rule before
// it is injected.
export const precacheListOf = (distFiles: readonly string[]): string[] => {
  const precache = distFiles
    .filter((file) => file !== 'sw.js')
    .map((file) => `/${file}`)
    .sort()
  for (const path of precache) {
    if (!isPrecachePath(path)) {
      throw new Error(
        `refusing to precache ${JSON.stringify(path)}: not a valid precache path`,
      )
    }
  }
  return precache
}

// Every file under assets/ that the current build did not write.
export const staleAssets = (
  present: readonly string[],
  kept: ReadonlySet<string>,
): string[] =>
  present
    .filter((file) => file.startsWith(`${ASSETS}/`) && !kept.has(file))
    .sort()

// The path of a file inside root, with forward slashes; anything outside root is
// an error.
const insideOf = (root: string, path: string): string => {
  const inside = relative(root, path)
  if (inside === '' || inside.startsWith('..') || isAbsolute(inside)) {
    throw new Error(`the build would write ${path}, outside ${root}`)
  }
  return inside.split(sep).join('/')
}

// Empties outdir, only when it is missing, empty, or holds nothing but what a
// build writes, so a mistyped path is refused before anything in it is touched.
// The refusals of outdirRefusal are a second line behind that one.
const prepare = async (outdir: string): Promise<string> => {
  const root = resolve(outdir)
  const refusal = outdirRefusal(root)
  if (refusal !== null) throw new Error(refusal)
  await mkdir(root, { recursive: true })
  const entries = await readdir(root, { withFileTypes: true })
  const unexpected = unexpectedEntries(
    entries.map((entry) => ({
      name: entry.name,
      directory: entry.isDirectory(),
    })),
  )
  if (unexpected.length > 0) {
    throw new Error(
      `refusing to empty ${root}: it holds what no build writes: ${unexpected.join(', ')}`,
    )
  }
  for (const entry of entries) {
    await rm(join(root, entry.name), { recursive: true })
  }
  return root
}

const listFiles = async (root: string): Promise<string[]> => {
  const entries = await readdir(root, { recursive: true, withFileTypes: true })
  return entries
    .filter((entry) => entry.isFile())
    .map((entry) => insideOf(root, join(entry.parentPath, entry.name)))
    .sort()
}

// The bytes of the file at path, or null when there is none.
const bytesAt = async (path: string): Promise<Uint8Array | null> => {
  try {
    return await readFile(path)
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return null
    }
    throw error
  }
}

// A file already there with the same bytes is left alone: in watch mode the
// server may be reading it, and rewriting truncates it first. A hashed name
// nearly always means the same bytes, but a source map is named after its script
// rather than its own content, so the bytes are compared instead of the name
// trusted.
export const writeOutputs = async (
  root: string,
  files: readonly Pick<OutputFile, 'path' | 'contents'>[],
): Promise<void> => {
  for (const file of files) {
    insideOf(root, file.path)
    const present = await bytesAt(file.path)
    if (present !== null && Buffer.compare(present, file.contents) === 0)
      continue
    await mkdir(dirname(file.path), { recursive: true })
    await writeFile(file.path, file.contents)
  }
}

// Whole or not at all: the server may be reading it. A dotfile, so it is never
// served.
const writeIndex = async (root: string, html: string): Promise<void> => {
  const temporary = join(root, '.index.html.tmp')
  await writeFile(temporary, html)
  await rename(temporary, join(root, 'index.html'))
}

// --- esbuild -----------------------------------------------------------------------------

type Built = { outputFiles: OutputFile[]; metafile: Metafile }

const optionsOf = (
  root: string,
  mode: Mode,
): { main: BuildOptions; boot: BuildOptions } => {
  const common: BuildOptions = {
    absWorkingDir: CLIENT,
    outdir: root,
    bundle: true,
    minify: mode === 'production',
    sourcemap: 'linked',
    entryNames: `${ASSETS}/[name]-[hash]`,
    assetNames: `${ASSETS}/[name]-[hash]`,
    jsx: 'automatic',
    define: {
      'process.env.NODE_ENV': JSON.stringify(mode),
      // Task 3.3, controller ruling 1: the build mode, so the client can
      // gate service-worker registration on production builds. A dedicated
      // define rather than process.env.NODE_ENV: eslint's
      // no-restricted-globals bars `process` in client/src. Declared for
      // tsc in client/src/defines.d.ts.
      __RM5K_MODE__: JSON.stringify(mode),
    },
    metafile: true,
    write: false,
    logLevel: 'silent',
  }
  return {
    // The app: an ES module, loaded at the end of the body.
    main: { ...common, entryPoints: [MAIN_ENTRY], format: 'esm' },
    // The pre-paint theme script: a classic blocking script, so an IIFE.
    boot: { ...common, entryPoints: [BOOT_ENTRY], format: 'iife' },
  }
}

const builtOf = (result: BuildResult): Built => {
  if (result.outputFiles === undefined || result.metafile === undefined) {
    throw new Error('esbuild returned no output files or no metafile')
  }
  return { outputFiles: result.outputFiles, metafile: result.metafile }
}

const formatted = async (
  messages: Message[],
  kind: 'error' | 'warning',
): Promise<string> => (await formatMessages(messages, { kind })).join('')

const assetsOf = (
  root: string,
  main: Metafile,
  boot: Metafile,
): IndexAssets => {
  const outputsOf = (metafile: Metafile) =>
    Object.entries(metafile.outputs).map(([path, output]) => ({
      path: insideOf(root, resolve(CLIENT, path)),
      output,
    }))
  const only = <T>(found: T[], what: string): T => {
    const [one] = found
    if (found.length !== 1 || one === undefined) {
      throw new Error(`the build wrote ${found.length} ${what}, not one`)
    }
    return one
  }

  const script = only(
    outputsOf(main).filter(
      ({ path, output }) =>
        output.entryPoint === MAIN_ENTRY && path.endsWith('.js'),
    ),
    'app scripts',
  )
  const cssBundle = script.output.cssBundle
  if (cssBundle === undefined) {
    throw new Error('the build wrote no stylesheet for the app')
  }
  const bootScript = only(
    outputsOf(boot).filter(
      ({ path, output }) =>
        output.entryPoint === BOOT_ENTRY && path.endsWith('.js'),
    ),
    'boot scripts',
  )
  return {
    script: script.path,
    style: insideOf(root, resolve(CLIENT, cssBundle)),
    boot: bootScript.path,
  }
}

// The build hash (phase-3 plan): the first 16 hex chars of the SHA-256 over
// the sorted precache list, so the cache name rm5k-<hash> rotates whenever
// any emitted file's content — and with it its hashed name — changes. Node
// side only; the SW core stays browser-pure.
const buildHashOf = (precache: readonly string[]): string =>
  createHash('sha256').update(precache.join('\n')).digest('hex').slice(0, 16)

// The second pass: the service worker (spec §8.5), bundled as a classic
// worker (iife) and emitted at the dist root, unhashed — scope / requires it.
// No sourcemap: a sw.js.map at the root is a file no build writes, and
// prepare() would refuse to empty a dist holding one. Config reaches it via
// define, the same mechanism client/src/sw.test.ts bundles with; there are no
// dev fallbacks in sw.js.
const swOptionsOf = (
  root: string,
  mode: Mode,
  precache: readonly string[],
): BuildOptions => ({
  absWorkingDir: CLIENT,
  outdir: root,
  bundle: true,
  minify: mode === 'production',
  entryPoints: [SW_ENTRY],
  format: 'iife',
  define: {
    __RM5K_PRECACHE__: JSON.stringify(precache),
    __RM5K_BUILD_HASH__: JSON.stringify(buildHashOf(precache)),
  },
  metafile: true,
  write: false,
  logLevel: 'silent',
})

const buildOnce = async (options: BuildOptions): Promise<Built> => {
  const result = await build(options)
  if (result.warnings.length > 0) {
    throw new Error(
      `the client's build warned:\n${await formatted(result.warnings, 'warning')}`,
    )
  }
  return builtOf(result)
}

// The bundle measurement, spec §8.7: measured on the written dist, so what is
// measured is exactly what the server will serve. Gate suspended per owner
// directive 2027-01-02 — this only measures; nothing fails on a breach.
const budgetOf = async (root: string): Promise<Omit<BuiltClient, 'files'>> => {
  const measured = await measureBudget(root)
  return { measured }
}

// Empties outdir, then writes assets/…, favicon.ico and, last, index.html,
// then bundles the service worker in a second pass with the precache list
// (the dist listing so far, minus sw.js) and the build hash injected, and
// measures the bundle over what was written. Fails on any esbuild warning as
// well as any error. The measured sizes are returned, not judged: the command
// line edge prints them, and per owner directive 2027-01-02 no breach fails
// the build.
export const buildClient = async (options: {
  outdir: string
  mode: Mode
}): Promise<BuiltClient> => {
  const root = await prepare(options.outdir)
  const { main, boot } = optionsOf(root, options.mode)
  const [app, theme] = await Promise.all([buildOnce(main), buildOnce(boot)])
  await writeOutputs(root, [...app.outputFiles, ...theme.outputFiles])
  await copyFile(FAVICON, join(root, 'favicon.ico'))
  await writeIndex(
    root,
    renderIndexHtml(assetsOf(root, app.metafile, theme.metafile)),
  )
  // The precache list and the build hash only exist once pass 1 has written
  // its outputs, so the worker is bundled in a second pass over the listing.
  const precache = precacheListOf(await listFiles(root))
  const worker = await buildOnce(swOptionsOf(root, options.mode, precache))
  await writeOutputs(root, worker.outputFiles)
  const budget = await budgetOf(root)
  return { files: await listFiles(root), ...budget }
}

// Development mode, rebuilding on every change. The promise resolves once the
// first build is written, and rejects if it fails; onBuilt runs after every
// build, the first included. After a rebuild the new files are written first,
// then index.html, and only then are the files under assets/ that no current
// output names removed, so a page loaded at any moment finds what it names. A
// later build's errors and warnings are printed, and the last good build stays
// in place. The budget sizes are printed after every build; per owner directive
// 2027-01-02 the gate is suspended — a development bundle is unminified by
// design and no build fails on size.
export const watchClient = async (
  options: { outdir: string },
  onBuilt: (files: string[]) => void,
): Promise<{ stop(): Promise<void> }> => {
  const root = await prepare(options.outdir)
  await copyFile(FAVICON, join(root, 'favicon.ico'))

  const latest: { main?: Built; boot?: Built } = {}
  const first = Promise.withResolvers<void>()
  let published = false
  // One build's results are written at a time: the two builds share assets/.
  let queue: Promise<void> = Promise.resolve()

  const publish = async (
    name: 'main' | 'boot',
    result: BuildResult,
  ): Promise<void> => {
    if (result.warnings.length > 0) {
      console.error(await formatted(result.warnings, 'warning'))
    }
    if (result.errors.length > 0) {
      throw new Error(await formatted(result.errors, 'error'))
    }
    const built = builtOf(result)
    await writeOutputs(root, built.outputFiles)
    latest[name] = built
    if (latest.main === undefined || latest.boot === undefined) return

    await writeIndex(
      root,
      renderIndexHtml(
        assetsOf(root, latest.main.metafile, latest.boot.metafile),
      ),
    )
    const kept = new Set(
      [...latest.main.outputFiles, ...latest.boot.outputFiles].map((file) =>
        insideOf(root, file.path),
      ),
    )
    for (const stale of staleAssets(await listFiles(root), kept)) {
      await rm(join(root, stale))
    }
    const { measured } = await budgetOf(root)
    for (const line of formatSizes(measured)) console.log(line)
    const files = await listFiles(root)
    published = true
    first.resolve()
    onBuilt(files)
  }

  const publishing = (name: 'main' | 'boot'): Plugin => ({
    name: `publish-${name}`,
    setup: (build) => {
      build.onEnd((result) => {
        queue = queue
          .then(() => publish(name, result))
          .catch((error: unknown) => {
            if (!published) {
              first.reject(error)
              return
            }
            const message =
              error instanceof Error ? error.message : String(error)
            console.error(`client build failed: ${message}`)
          })
      })
    },
  })

  const { main, boot } = optionsOf(root, 'development')
  const contexts = await Promise.all([
    context({ ...main, plugins: [publishing('main')] }),
    context({ ...boot, plugins: [publishing('boot')] }),
  ])
  const stop = async (): Promise<void> => {
    await Promise.all(contexts.map((each) => each.dispose()))
    await queue
  }

  // Awaited together, so a first build that fails while watch() is still starting
  // is never an unhandled rejection.
  try {
    await Promise.all([...contexts.map((each) => each.watch()), first.promise])
  } catch (error) {
    await stop()
    throw error
  }
  return { stop }
}

// --- the command line --------------------------------------------------------------------

if (import.meta.main) {
  const args = process.argv.slice(2)
  const outdir = args[0]
  const watch = args.includes('--watch')
  if (
    outdir === undefined ||
    outdir.startsWith('--') ||
    args.length > 2 ||
    (args.length === 2 && !watch)
  ) {
    console.error('usage: node client/build.ts <outdir> [--watch]')
    process.exit(2)
  }
  if (watch) {
    const watching = await watchClient({ outdir }, (files) => {
      console.log(`client built files=${files.length}`)
    })
    const shutdown = (): void => {
      void watching
        .stop()
        .then(() => process.exit(0))
        .catch(() => process.exit(1))
    }
    process.on('SIGINT', shutdown)
    process.on('SIGTERM', shutdown)
  } else {
    const { files, measured } = await buildClient({
      outdir,
      mode: 'production',
    })
    for (const line of formatSizes(measured)) console.log(line)
    // Gate suspended per owner directive 2027-01-02: sizes are printed for the
    // later optimisation pass; no breach fails the build.
    console.log(`client built files=${files.length}`)
  }
}
