import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { before, describe, it, mock } from 'node:test'

import {
  applyRepos,
  changedRepos,
  changesIn,
  repoTools
} from '../src/apply-repos.js'
import {
  backendPath,
  frontendPath,
  libraryRepo,
  pythonRepoPath
} from './fixtures.js'
import { useTempDir } from './helpers.js'

const jsRepo = frontendPath
const pythonRepo = pythonRepoPath
const noLintRepo = 'performance-tests'
const busyRepo = backendPath
const divergedRepo = 'journey-tests'
/** One of the team's repos cloned beside nrf-solution, not a submodule. */
const siblingRepo = libraryRepo

/**
 * A git that lists the submodules. The busy one has uncommitted changes (in
 * its status and its diff),
 * and the diverged one's main can't fast-forward; the rest switch cleanly.
 * @returns {import('node:test').Mock<(command: import('../src/run.js').RunOptions) => Promise<string>>} The git
 */
const gitOfSubmodules = () =>
  mock.fn(async ({ args: [subcommand], cwd }) => {
    if (subcommand === 'config') {
      return [jsRepo, pythonRepo, noLintRepo, busyRepo, divergedRepo]
        .map((path) => `submodule.${path}.path ${path}`)
        .join('\n')
    }
    if (subcommand === 'rev-parse') return 'sign-out-with-post\n'
    if (subcommand === 'status' || subcommand === 'diff') {
      return cwd.endsWith(busyRepo) ? ' M src/index.js\n' : ''
    }
    if (subcommand === 'merge' && cwd.endsWith(divergedRepo)) {
      throw new Error(
        'git merge exited 128: fatal: Not possible to fast-forward'
      )
    }
    return ''
  })

describe('applyRepos', () => {
  const tempDir = useTempDir({ prefix: 'apply-repos-' })
  let dir

  before(async () => {
    dir = tempDir()
    for (const path of [
      jsRepo,
      pythonRepo,
      noLintRepo,
      busyRepo,
      divergedRepo
    ]) {
      await mkdir(join(dir, path))
    }
    await writeFile(
      join(dir, jsRepo, 'package.json'),
      JSON.stringify({
        scripts: {
          lint: 'eslint .',
          format: 'prettier --write .',
          test: 'vitest'
        }
      })
    )
    await writeFile(
      join(dir, pythonRepo, 'pyproject.toml'),
      '[dependency-groups]\ndev = ["ruff==0.17.7"]\n'
    )
  })

  it("switches each submodule to the latest main, with its lint commands, and says why any couldn't be switched", async () => {
    const git = gitOfSubmodules()

    assert.deepEqual(await applyRepos({ cwd: dir, git }), {
      clean: [
        {
          path: jsRepo,
          lint: [
            `Bash(npm --prefix ${jsRepo} run lint*)`,
            `Bash(npm --prefix ${jsRepo} run format*)`
          ]
        },
        {
          path: pythonRepo,
          lint: [
            `Bash(uv run --directory ${pythonRepo} ruff check*)`,
            `Bash(uv run --directory ${pythonRepo} ruff format*)`
          ]
        },
        { path: noLintRepo, lint: [] }
      ],
      skipped: [
        {
          path: busyRepo,
          reason: 'it has uncommitted changes on sign-out-with-post'
        },
        {
          path: divergedRepo,
          reason:
            "it couldn't be switched to the latest main: git merge exited 128: fatal: Not possible to fast-forward"
        }
      ]
    })
    const switched = git.mock.calls
      .filter(({ arguments: [{ cwd }] }) => cwd.endsWith(jsRepo))
      .map(({ arguments: [{ args }] }) => args.join(' '))
    assert.deepEqual(switched.slice(2), [
      'fetch origin main',
      'checkout main',
      'merge --ff-only origin/main'
    ])
  })

  it('says which repos have changed, and what changed in them', async () => {
    const git = gitOfSubmodules()
    const paths = [jsRepo, busyRepo]

    assert.deepEqual(await changedRepos({ paths, cwd: dir, git }), [busyRepo])
    assert.match(
      await changesIn({ paths, cwd: dir, git }),
      new RegExp(`${busyRepo}\\n M src/index.js`)
    )
  })

  it('switches a repo cloned beside the checkout too, and skips one not there', async () => {
    const solution = join(dir, 'nrf-solution')
    await mkdir(join(dir, siblingRepo, '.git'), { recursive: true })
    await mkdir(solution, { recursive: true })

    const { clean, skipped } = await applyRepos({
      cwd: solution,
      git: gitOfSubmodules(),
      siblings: [siblingRepo, 'nrf-missing']
    })

    const beside = (path) => path.startsWith('..')
    assert.deepEqual(
      clean.filter(({ path }) => beside(path)),
      [{ path: join('..', siblingRepo), lint: [] }]
    )
    assert.ok(!skipped.some(({ path }) => beside(path)))
  })
})

describe('repoTools', () => {
  it('gives a repo beside the checkout by its full path, as it is outside ./', () => {
    assert.deepEqual(
      repoTools({
        repos: [{ path: join('..', siblingRepo), lint: [] }],
        cwd: '/repos/nrf-solution'
      }),
      [`Edit(//repos/${siblingRepo}/**)`, `Write(//repos/${siblingRepo}/**)`]
    )
  })

  it('lets the model edit each repo and run its lint, and nothing else there', () => {
    assert.deepEqual(
      repoTools({
        repos: [
          { path: jsRepo, lint: [`Bash(npm --prefix ${jsRepo} run lint*)`] }
        ]
      }),
      [
        `Edit(./${jsRepo}/**)`,
        `Write(./${jsRepo}/**)`,
        `Bash(npm --prefix ${jsRepo} run lint*)`
      ]
    )
  })
})
