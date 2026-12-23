import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

import { config } from './config.js'
import { run } from './run.js'

/**
 * A submodule applying can change: its lint settings, the code they flag, and
 * any rules of its own.
 * @typedef {object} ApplyRepo
 * @property {string} path - Its folder in the checkout, e.g. frontend
 * @property {string[]} lint - The lint and format commands it may run there, as --allowedTools takes them
 */

/**
 * A submodule applying couldn't switch to the latest main, so leaves alone.
 * @typedef {object} SkippedRepo
 * @property {string} path - Its folder in the checkout, e.g. frontend
 * @property {string} reason - Why it couldn't be switched
 */

/**
 * Switches each submodule in the checkout to the latest main, so lint and
 * rule changes start from it and go in a PR of their own. A submodule with
 * uncommitted changes, or whose main can't fast-forward, is left as it is.
 * @param {{ cwd?: string, git?: typeof run }} [checkout] - The checkout, and how to run git
 * @returns {Promise<{ clean: ApplyRepo[], skipped: SkippedRepo[] }>} The submodules now on the latest main, which applying may change, and those it couldn't switch
 */
export async function applyRepos({ cwd = config.solutionDir, git = run } = {}) {
  const listed = await git({
    command: 'git',
    args: [
      'config',
      '--file',
      '.gitmodules',
      '--get-regexp',
      String.raw`^submodule\..*\.path$`
    ],
    cwd
  })
  const paths = listed
    .split('\n')
    .filter(Boolean)
    .map((line) => line.split(' ')[1])
  const results = await Promise.all(
    paths.map(async (path) => ({
      path,
      reason: await switchToMain({ at: { cwd: join(cwd, path) }, git })
    }))
  )
  return {
    clean: await Promise.all(
      results
        .filter(({ reason }) => !reason)
        .map(async ({ path }) => ({
          path,
          lint: await lintCommandsOf({ path, cwd })
        }))
    ),
    skipped: results.filter(({ reason }) => reason)
  }
}

/**
 * Checks out a submodule's main, fast-forwarded to origin's.
 * @param {{ at: { cwd: string }, git: typeof run }} repo - Where the submodule is, and how to run git
 * @returns {Promise<string | null>} Why it couldn't be switched, or null once it is
 */
async function switchToMain({ at, git }) {
  const [uncommitted, branch] = await Promise.all([
    git({ command: 'git', args: ['status', '--porcelain'], ...at }),
    git({ command: 'git', args: ['rev-parse', '--abbrev-ref', 'HEAD'], ...at })
  ])
  if (uncommitted.trim()) {
    const on = branch.trim() === 'HEAD' ? 'a detached HEAD' : branch.trim()
    return `it has uncommitted changes on ${on}`
  }
  try {
    await git({ command: 'git', args: ['fetch', 'origin', 'main'], ...at })
    // Creates main from origin's if there's none here yet.
    await git({ command: 'git', args: ['checkout', 'main'], ...at })
    await git({
      command: 'git',
      args: ['merge', '--ff-only', 'origin/main'],
      ...at
    })
  } catch (failure) {
    return `it couldn't be switched to the latest main: ${failure.message.slice(0, 200)}`
  }
  return null
}

/**
 * The checks a repo has that applying may run: its lint and format scripts,
 * or ruff for Python. Each only reads and fixes the repo's own files. Not its
 * tests: those can start containers and databases.
 * @param {{ path: string, cwd: string }} repo - The repo's folder, and the checkout
 * @returns {Promise<string[]>} The commands, as --allowedTools takes them
 */
async function lintCommandsOf({ path, cwd }) {
  const packageFile = join(cwd, path, 'package.json')
  if (existsSync(packageFile)) {
    const { scripts = {} } = JSON.parse(await readFile(packageFile, 'utf8'))
    const has = (prefix) =>
      Object.keys(scripts).some((name) => name.startsWith(prefix))
    // Each covers its variants, such as lint:js:fix or format:check; chained
    // commands are refused.
    return [
      ...(has('lint') ? [`Bash(npm --prefix ${path} run lint*)`] : []),
      ...(has('format') ? [`Bash(npm --prefix ${path} run format*)`] : [])
    ]
  }
  const pyproject = join(cwd, path, 'pyproject.toml')
  if (
    existsSync(pyproject) &&
    (await readFile(pyproject, 'utf8')).includes('ruff')
  ) {
    return [
      `Bash(uv run --directory ${path} ruff check*)`,
      `Bash(uv run --directory ${path} ruff format*)`
    ]
  }
  return []
}

/**
 * The tools applying may use in the repos it may change: editing anything
 * in them, and running their lint.
 * @param {ApplyRepo[]} repos - The repos it may change
 * @returns {string[]} The tools, as --allowedTools takes them
 */
export const repoTools = (repos) =>
  repos.flatMap(({ path, lint }) => [
    `Edit(./${path}/**)`,
    `Write(./${path}/**)`,
    ...lint
  ])

/**
 * What's uncommitted in some repos, to see whether the model changed any
 * it shouldn't have.
 * @param {{ paths: string[], cwd?: string, git?: typeof run }} repos - The repos' folders, the checkout, and how to run git
 * @returns {Promise<string>} Their changes, as git shows them
 */
export async function changesIn({
  paths,
  cwd = config.solutionDir,
  git = run
}) {
  const changes = await Promise.all(
    paths.map(async (path) => {
      const at = { cwd: join(cwd, path) }
      const [changed, untracked] = await Promise.all([
        git({ command: 'git', args: ['diff', 'HEAD'], ...at }),
        git({
          command: 'git',
          args: ['ls-files', '--others', '--exclude-standard'],
          ...at
        })
      ])
      return `${path}\n${changed}${untracked}`
    })
  )
  return changes.join('\n')
}

/**
 * Which of some repos have uncommitted changes now.
 * @param {{ paths: string[], cwd?: string, git?: typeof run }} repos - The repos' folders, the checkout, and how to run git
 * @returns {Promise<string[]>} The folders of those changed
 */
export async function changedRepos({
  paths,
  cwd = config.solutionDir,
  git = run
}) {
  const states = await Promise.all(
    paths.map(async (path) => ({
      path,
      changed: Boolean(
        (
          await git({
            command: 'git',
            args: ['status', '--porcelain'],
            cwd: join(cwd, path)
          })
        ).trim()
      )
    }))
  )
  return states.filter(({ changed }) => changed).map(({ path }) => path)
}
