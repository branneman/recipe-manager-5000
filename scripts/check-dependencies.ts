import { readWorkspaces } from './workspaces.ts'
import type { Workspace } from './workspaces.ts'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

// Code that runs on the server, next to user data. See the rewrite spec, Global Constraints:
// server workspaces carry zero third-party runtime dependencies.
const SERVER_WORKSPACES = ['shared', 'server']

// The browser's runtime dependencies beyond other workspaces. Each is chosen deliberately:
// adding one means editing this list. See the rewrite spec, Global Constraints.
export const CLIENT_RUNTIME_DEPENDENCIES = ['react', 'react-dom']

// Optional and peer dependencies are installed and loaded at run time too.
const allDependencies = (workspace: Workspace): string[] => [
  ...Object.keys(workspace.dependencies),
  ...Object.keys(workspace.optionalDependencies),
  ...Object.keys(workspace.peerDependencies),
]

export const dependencyProblems = (
  workspaces: readonly Workspace[],
): string[] => [
  ...workspaces
    .filter((workspace) => SERVER_WORKSPACES.includes(workspace.dir))
    .flatMap((workspace) =>
      allDependencies(workspace)
        .filter((dependency) => !dependency.startsWith('@rm5k/'))
        .map(
          (dependency) =>
            `${workspace.name} depends on ${dependency}. Server workspaces may depend on other workspaces only.`,
        ),
    ),
  ...workspaces
    .filter((workspace) => workspace.dir === 'client')
    .flatMap((workspace) =>
      allDependencies(workspace)
        .filter((dependency) => !dependency.startsWith('@rm5k/'))
        .filter(
          (dependency) => !CLIENT_RUNTIME_DEPENDENCIES.includes(dependency),
        )
        .map(
          (dependency) =>
            `${workspace.name} depends on ${dependency}, which is not on the client's list. Add it on purpose, in scripts/check-dependencies.ts.`,
        ),
    ),
]

const main = (): void => {
  const root = join(import.meta.dirname, '..')
  const problems = dependencyProblems(readWorkspaces(root))
  for (const problem of problems) console.error(problem)
  if (problems.length > 0) process.exit(1)
}

// Run only when executed directly, so the tests can import the rule above.
if (
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  main()
}
