import { dependencyProblems } from './check-dependencies.ts'
import { readWorkspaces } from './workspaces.ts'
import type { Workspace } from './workspaces.ts'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { test } from 'node:test'

const ROOT = join(import.meta.dirname, '..')
const workspace = (
  dir: string,
  fields: Partial<Workspace> = {},
): Workspace => ({
  dir,
  name: `@rm5k/${dir}`,
  dependencies: {},
  optionalDependencies: {},
  peerDependencies: {},
  ...fields,
})
const shared = workspace('shared')

test('a server workspace may depend on other workspaces only', () => {
  const ok = workspace('server', { dependencies: { '@rm5k/shared': '*' } })
  const bad = workspace('server', { dependencies: { leftpad: '^1.0.0' } })
  assert.deepEqual(dependencyProblems([shared, ok]), [])
  assert.equal(dependencyProblems([bad]).length, 1)
  assert.match(dependencyProblems([bad])[0], /@rm5k\/server depends on leftpad/)
})

test('an optional dependency of a server workspace is held to the same rule', () => {
  const ok = workspace('shared', {
    optionalDependencies: { '@rm5k/shared': '*' },
  })
  const bad = workspace('server', {
    optionalDependencies: { leftpad: '^1.0.0' },
  })
  assert.deepEqual(dependencyProblems([ok]), [])
  assert.equal(dependencyProblems([bad]).length, 1)
  assert.match(dependencyProblems([bad])[0], /@rm5k\/server depends on leftpad/)
})

test('a peer dependency of a server workspace is held to the same rule', () => {
  const ok = workspace('server', { peerDependencies: { '@rm5k/shared': '*' } })
  const bad = workspace('shared', { peerDependencies: { leftpad: '^1.0.0' } })
  assert.deepEqual(dependencyProblems([ok]), [])
  assert.equal(dependencyProblems([bad]).length, 1)
  assert.match(dependencyProblems([bad])[0], /@rm5k\/shared depends on leftpad/)
})

test('a client dependency not on the list is a problem, naming workspace and dependency', () => {
  const client = workspace('client', {
    dependencies: { react: '^19', lodash: '4.0.0' },
  })
  const problems = dependencyProblems([client])
  assert.equal(problems.length, 1)
  assert.match(problems[0], /@rm5k\/client depends on lodash/)
})

test("the client's listed dependencies are no problem", () => {
  const client = workspace('client', {
    dependencies: { react: '^19', 'react-dom': '^19' },
  })
  assert.deepEqual(dependencyProblems([client]), [])
})

test("another workspace in the client's dependencies is no problem", () => {
  const client = workspace('client', {
    dependencies: { '@rm5k/shared': '*', react: '^19', 'react-dom': '^19' },
  })
  assert.deepEqual(dependencyProblems([client]), [])
})

test('an optional or peer dependency of the client counts too', () => {
  const client = workspace('client', {
    optionalDependencies: { leftpad: '1' },
    peerDependencies: { lodash: '4' },
  })
  const problems = dependencyProblems([client])
  assert.equal(problems.length, 2)
  assert.match(problems[0], /leftpad/)
  assert.match(problems[1], /lodash/)
})

test('this repository has the three workspaces', () => {
  const dirs = readWorkspaces(ROOT).map((workspace) => workspace.dir)
  assert.deepEqual(dirs.sort(), ['client', 'server', 'shared'])
})

test('shared and server manifests carry no third-party dependencies', () => {
  const workspaces = readWorkspaces(ROOT)
  for (const dir of ['shared', 'server']) {
    const found = workspaces.find((workspace) => workspace.dir === dir)
    assert.ok(found, `${dir} workspace exists`)
    assert.deepEqual(dependencyProblems([found]), [])
  }
})

test('client runtime dependencies are react, react-dom and @rm5k/* only', () => {
  const workspaces = readWorkspaces(ROOT)
  const client = workspaces.find((workspace) => workspace.dir === 'client')
  assert.ok(client, 'client workspace exists')
  assert.deepEqual(dependencyProblems([client]), [])
  const runtime = [
    ...Object.keys(client.dependencies),
    ...Object.keys(client.optionalDependencies),
    ...Object.keys(client.peerDependencies),
  ]
  for (const dependency of runtime) {
    assert.ok(
      dependency === 'react' ||
        dependency === 'react-dom' ||
        dependency.startsWith('@rm5k/'),
      `client dependency ${dependency} is on the allowlist`,
    )
  }
})
