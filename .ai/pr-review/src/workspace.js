import { existsSync } from 'node:fs'
import { appendFile, mkdir, readFile, rename, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'

import { config } from './config.js'
import { run, withoutSlackTokens } from './run.js'

// Git hooks off, and no Slack tokens: a PR's hooks are untrusted, and running
// a PR's npm ci points git at hooks inside the repo (husky), where a run
// addressing comments can edit them.
const NO_HOOKS = ['-c', 'core.hooksPath=/dev/null']
/**
 * @param {{ cwd: string, args: string[] }} command - Where to run git, and its arguments
 * @returns {Promise<string>} stdout
 */
const git = ({ cwd, args }) =>
  run({
    command: 'git',
    args: [...NO_HOOKS, ...args],
    cwd,
    env: withoutSlackTokens(process.env)
  })

/**
 * @typedef {object} CheckedOut
 * @property {string} path - Where a PR is checked out, relative to the workspace
 * @property {string} headSha - The commit checked out
 */

/** nrf-solution's own PRs, such as rule changes, are checked out at the root. */
export const SOLUTION_REPO = 'nrf-solution'
export const SOLUTION_PATH = '.'

/**
 * Clones nrf-solution with its submodules into the bridge's workspace on first
 * run, then reads which repo lives at which submodule path.
 * @returns {Promise<Map<string, string>>} Repo name (e.g. nrf-frontend) to submodule path (e.g. frontend), plus nrf-solution itself at .
 */
export async function ensureWorkspace() {
  if (!existsSync(config.workspaceDir)) {
    // Clone beside the final path and rename, so an interrupted clone is
    // never mistaken for a working one on the next start.
    const partialDir = `${config.workspaceDir}.partial`
    await rm(partialDir, { recursive: true, force: true })
    await mkdir(dirname(config.workspaceDir), { recursive: true })
    await run({
      command: 'git',
      args: [
        ...NO_HOOKS,
        'clone',
        '--recurse-submodules',
        config.solutionRepoUrl,
        partialDir
      ],
      cwd: dirname(config.workspaceDir),
      timeoutMs: 30 * 60 * 1000,
      env: withoutSlackTokens(process.env)
    })
    await rename(partialDir, config.workspaceDir)
  }
  const gitmodules = await readFile(
    join(config.workspaceDir, '.gitmodules'),
    'utf8'
  )
  return parseSubmodules(gitmodules).set(SOLUTION_REPO, SOLUTION_PATH)
}

/**
 * Reads repo name to path pairs out of a .gitmodules file.
 * @param {string} gitmodules - Contents of .gitmodules
 * @returns {Map<string, string>} Repo name to submodule path
 */
export function parseSubmodules(gitmodules) {
  const repoPaths = new Map()
  for (const section of gitmodules.split('[submodule ').slice(1)) {
    const path = /^\s*path\s*=\s*(.+)$/m.exec(section)?.[1].trim()
    const url = /^\s*url\s*=\s*(.+)$/m.exec(section)?.[1].trim()
    const repo = url
      ?.split('/')
      .pop()
      ?.replace(/\.git$/, '')
    if (path && repo) {
      repoPaths.set(repo, path)
    }
  }
  return repoPaths
}

/**
 * Fetches main, for diffs against it. Some repos have no main (an older
 * master, say); the PR's diff comes from gh pr diff anyway, so that's fine.
 * @param {string} repoDir - Where the repo is
 */
async function fetchMain(repoDir) {
  await git({
    cwd: repoDir,
    args: ['fetch', 'origin', '+refs/heads/main:refs/remotes/origin/main']
  }).catch(() => {})
}

/**
 * Fetches a PR's head and main in one repo, and checks the PR out.
 * @param {{ pr: import('./types.js').PullRequest, repoDir: string }} checkout - The PR, and where its repo is
 * @returns {Promise<string>} The PR's head commit SHA
 */
async function checkOutHead({ pr, repoDir }) {
  await git({
    cwd: repoDir,
    args: [
      'fetch',
      'origin',
      `+refs/pull/${pr.number}/head:refs/remotes/origin/pr/${pr.number}`
    ]
  })
  await fetchMain(repoDir)
  await git({
    cwd: repoDir,
    args: ['checkout', '--force', '--detach', `origin/pr/${pr.number}`]
  })
  await git({ cwd: repoDir, args: ['clean', '-fd'] })
  return (await git({ cwd: repoDir, args: ['rev-parse', 'HEAD'] })).trim()
}

/** Where extra PRs for a repo already checked out go, inside the workspace so the review can read them. */
const WORKTREES_DIR = '.pr-review-worktrees'

/** Where repos that aren't nrf-solution submodules are cloned, inside the workspace so reviews can read them. */
export const OTHER_REPOS_DIR = '.pr-review-repos'

/**
 * Finds where a repo lives in the workspace: its submodule path, or for any
 * other repo, its own clone under OTHER_REPOS_DIR, cloned the first time it's
 * needed. The clone is git-ignored in the workspace, so checking nrf-solution
 * out (with git clean) never removes it.
 * @param {Map<string, string>} repoPaths - Repo name to submodule path, from ensureWorkspace
 * @returns {(pr: import('./types.js').PullRequest) => Promise<string>} Finds a PR's repo's path
 */
export function createRepoLocator(repoPaths) {
  return async (pr) => {
    const submodulePath = repoPaths.get(pr.repo)
    if (submodulePath) {
      return submodulePath
    }
    const path = `${OTHER_REPOS_DIR}/${pr.repo}`
    const fullPath = join(config.workspaceDir, path)
    if (!existsSync(fullPath)) {
      await ignoreInWorkspace(OTHER_REPOS_DIR)
      // Cloned beside the final path and renamed, so an interrupted clone is
      // never mistaken for a working one.
      const partialPath = `${fullPath}.partial`
      await rm(partialPath, { recursive: true, force: true })
      await mkdir(dirname(fullPath), { recursive: true })
      await run({
        command: 'git',
        args: [
          ...NO_HOOKS,
          'clone',
          `git@github.com:${pr.owner}/${pr.repo}.git`,
          partialPath
        ],
        cwd: config.workspaceDir,
        timeoutMs: 30 * 60 * 1000,
        env: withoutSlackTokens(process.env)
      })
      await rename(partialPath, fullPath)
    }
    return path
  }
}

/**
 * Adds a folder to the workspace's own git exclude list.
 * @param {string} folder - The folder, relative to the workspace
 */
async function ignoreInWorkspace(folder) {
  const excludeFile = join(config.workspaceDir, '.git', 'info', 'exclude')
  const current = existsSync(excludeFile)
    ? await readFile(excludeFile, 'utf8')
    : ''
  if (!current.split('\n').includes(`/${folder}/`)) {
    await mkdir(dirname(excludeFile), { recursive: true })
    await appendFile(
      excludeFile,
      `${current.endsWith('\n') || !current ? '' : '\n'}/${folder}/\n`
    )
  }
}

/**
 * Checks out a PR into its own worktree, for a second PR in a repo whose
 * folder another PR in the group already has.
 * @param {{ pr: import('./types.js').PullRequest, repoDir: string, worktreePath: string }} checkout - The PR, where its repo is, and the worktree's path in the workspace
 * @returns {Promise<string>} The PR's head commit SHA
 */
async function checkOutWorktree({ pr, repoDir, worktreePath }) {
  await git({
    cwd: repoDir,
    args: [
      'fetch',
      'origin',
      `+refs/pull/${pr.number}/head:refs/remotes/origin/pr/${pr.number}`
    ]
  })
  await git({ cwd: repoDir, args: ['worktree', 'prune'] })
  const fullPath = join(config.workspaceDir, worktreePath)
  await git({
    cwd: repoDir,
    args: [
      'worktree',
      'add',
      '--force',
      '--detach',
      fullPath,
      `origin/pr/${pr.number}`
    ]
  })
  return (await git({ cwd: fullPath, args: ['rev-parse', 'HEAD'] })).trim()
}

/**
 * Moves nrf-solution to its PR if the group has one, so the review uses the
 * rules and skills as that PR changes them, otherwise to the latest main.
 * @param {import('./types.js').PullRequest | undefined} solutionPr - The group's first nrf-solution PR
 * @returns {Promise<string | undefined>} The PR's head commit SHA, if there is one
 */
async function checkOutSolution(solutionPr) {
  const workspace = config.workspaceDir
  let headSha
  if (solutionPr) {
    headSha = await checkOutHead({ pr: solutionPr, repoDir: workspace })
  } else {
    await git({ cwd: workspace, args: ['fetch', 'origin', 'main'] })
    await git({
      cwd: workspace,
      args: ['checkout', '--force', '--detach', 'origin/main']
    })
  }
  await git({
    cwd: workspace,
    args: ['submodule', 'update', '--init', '--force']
  })
  return headSha
}

/**
 * Checks out a group of PRs together: nrf-solution first (see
 * checkOutSolution), then each other PR's head in its submodule, with
 * origin/main fetched so the review can diff against it. A PR whose repo
 * folder another PR already has (a stacked pair, say) gets its own worktree.
 * Put the PRs being reviewed first, so they get their repo's own folder.
 * @param {Array<{ pr: import('./types.js').PullRequest, path: string }>} targets - Each PR, and where its repo lives in nrf-solution
 * @returns {Promise<Map<string, CheckedOut>>} PR URL to where it's checked out and at which commit
 */
export async function checkOutPullRequests(targets) {
  const workspace = config.workspaceDir
  await rm(join(workspace, WORKTREES_DIR), { recursive: true, force: true })
  const solution = targets.find(({ path }) => path === SOLUTION_PATH)
  const checkouts = new Map()
  if (solution) {
    checkouts.set(solution.pr.url, {
      path: SOLUTION_PATH,
      headSha: await checkOutSolution(solution.pr)
    })
  } else {
    await checkOutSolution(undefined)
  }
  const usedPaths = new Set([SOLUTION_PATH])
  for (const { pr, path } of targets) {
    if (checkouts.has(pr.url)) {
      continue
    }
    const repoDir = join(workspace, path)
    if (usedPaths.has(path)) {
      const worktreePath = `${WORKTREES_DIR}/${pr.repo}-${pr.number}`
      checkouts.set(pr.url, {
        path: worktreePath,
        headSha: await checkOutWorktree({ pr, repoDir, worktreePath })
      })
    } else {
      usedPaths.add(path)
      checkouts.set(pr.url, {
        path,
        headSha: await checkOutHead({ pr, repoDir })
      })
    }
  }
  return checkouts
}

/**
 * Checks out one of your PRs on its real branch, so commits made to address
 * comments can be pushed back to it. nrf-solution moves to main first (or to
 * the branch itself, for an nrf-solution PR), so the run uses the current
 * rules and skills.
 * @param {{ pr: import('./types.js').PullRequest, path: string, branch: string }} checkout - The PR, where its repo lives in nrf-solution, and its head branch
 * @returns {Promise<string>} The branch's head commit SHA
 */
export async function checkOutBranch({ pr, path, branch }) {
  const workspace = config.workspaceDir
  await rm(join(workspace, WORKTREES_DIR), { recursive: true, force: true })
  if (path !== SOLUTION_PATH) {
    await checkOutSolution(undefined)
  }
  const repoDir = join(workspace, path)
  await git({
    cwd: repoDir,
    args: [
      'fetch',
      'origin',
      `+refs/heads/${branch}:refs/remotes/origin/${branch}`
    ]
  })
  await fetchMain(repoDir)
  await git({
    cwd: repoDir,
    args: ['checkout', '--force', '-B', branch, `origin/${branch}`]
  })
  await git({ cwd: repoDir, args: ['clean', '-fd'] })
  if (path === SOLUTION_PATH) {
    await git({
      cwd: workspace,
      args: ['submodule', 'update', '--init', '--force']
    })
  }
  return (await git({ cwd: repoDir, args: ['rev-parse', 'HEAD'] })).trim()
}

/**
 * Merges the latest of a PR's base branch into its checked-out branch. A
 * merge that conflicts is left in progress, for the conflicts to be resolved.
 * @param {{ path: string, base: string }} merge - Where the PR's repo is, and its base branch
 * @returns {Promise<string[]>} The files that conflict, none if it merged cleanly
 */
export async function mergeBase({ path, base }) {
  const repoDir = join(config.workspaceDir, path)
  await git({
    cwd: repoDir,
    args: ['fetch', 'origin', `+refs/heads/${base}:refs/remotes/origin/${base}`]
  })
  try {
    await git({ cwd: repoDir, args: ['merge', '--no-edit', `origin/${base}`] })
    return []
  } catch (error) {
    const conflicted = (
      await git({
        cwd: repoDir,
        args: ['diff', '--name-only', '--diff-filter=U']
      })
    )
      .split('\n')
      .filter(Boolean)
    if (conflicted.length === 0) {
      throw error
    }
    return conflicted
  }
}

/**
 * Lists files at a branch's head that still hold conflict markers, so a
 * merge committed with them in isn't pushed.
 * @param {{ path: string }} repo - Where the repo is
 * @returns {Promise<string[]>} The files, as path:line
 */
export async function conflictMarkers({ path }) {
  const repoDir = join(config.workspaceDir, path)
  try {
    const found = await git({
      cwd: repoDir,
      args: ['grep', '-n', '-I', '-e', '^<<<<<<< ', '-e', '^>>>>>>> ', 'HEAD']
    })
    return found
      .split('\n')
      .filter(Boolean)
      .map((line) => line.split(':').slice(1, 3).join(':'))
  } catch {
    // git grep fails when it finds nothing.
    return []
  }
}

/**
 * Pushes any commits made on a checked-out branch to the PR. Never forced, so
 * if someone else pushed in the meantime the push fails rather than losing
 * their work, and with hooks off like every git call here. Refuses if changes were left uncommitted, since the replies
 * would then describe code that isn't on the PR.
 * @param {{ path: string, branch: string, startSha: string }} push - Where the repo lives in nrf-solution, the branch, and the commit it was checked out at
 * @returns {Promise<string>} The branch's head commit now: startSha if there was nothing to push
 */
export async function pushBranch({ path, branch, startSha }) {
  const repoDir = join(config.workspaceDir, path)
  const uncommitted = (
    await git({ cwd: repoDir, args: ['status', '--porcelain'] })
  ).trim()
  if (uncommitted) {
    throw new Error(
      `Changes were left uncommitted in ${path}, so nothing was pushed:\n${uncommitted.slice(0, 300)}`
    )
  }
  const headSha = (
    await git({ cwd: repoDir, args: ['rev-parse', 'HEAD'] })
  ).trim()
  if (headSha !== startSha) {
    await git({
      cwd: repoDir,
      args: ['push', 'origin', `HEAD:refs/heads/${branch}`]
    })
  }
  return headSha
}
