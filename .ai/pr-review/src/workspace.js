import { createHash } from 'node:crypto'
import { existsSync, realpathSync } from 'node:fs'
import {
  appendFile,
  mkdir,
  readFile,
  readdir,
  rename,
  rm,
  writeFile
} from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative } from 'node:path'

import { claudeEnv } from './claude.js'
import { config } from './config.js'
import { installNode, nodeEnv } from './node-version.js'
import { run, childEnv } from './run.js'

// Git hooks off, and no Slack tokens: a PR's hooks are untrusted, and running
// a PR's npm ci points git at hooks inside the repo (husky), where a run
// addressing comments can edit them. Pushing your own PRs' worktrees is the
// one exception: your pre-push hook runs, with the same environment as a
// run of the agent, after checkBeforePush has refused any change to the scripts.
const NO_HOOKS = ['-c', 'core.hooksPath=/dev/null']
/**
 * @param {{ cwd: string, args: string[], hooks?: boolean }} command - Where to run git, its arguments, and whether to run the repo's hooks: only for pushing your own PRs' worktrees, whose hooks are yours
 * @returns {Promise<string>} stdout
 */
const git = ({ cwd, args, hooks = false }) =>
  run({
    command: 'git',
    args: hooks ? args : [...NO_HOOKS, ...args],
    cwd,
    env: hooks ? claudeEnv(process.env) : childEnv(process.env)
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
      env: childEnv(process.env)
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
 * @param {string} branch - A branch on GitHub
 * @returns {string} The refspec that fetches it to origin/<branch>
 */
const branchRefspec = (branch) =>
  `+refs/heads/${branch}:refs/remotes/origin/${branch}`

/**
 * Fetches a ref, and main for diffs against it, in one round trip to GitHub.
 * Some repos have no main (an older master, say), which fails the fetch, so
 * the ref is then fetched alone; the PR's diff comes from gh pr diff anyway.
 * @param {{ repoDir: string, refspec: string }} fetch - Where the repo is, and the refspec to fetch with main
 */
async function fetchWithMain({ repoDir, refspec }) {
  await git({
    cwd: repoDir,
    args: ['fetch', 'origin', refspec, branchRefspec('main')]
  }).catch(() => git({ cwd: repoDir, args: ['fetch', 'origin', refspec] }))
}

/**
 * Fetches a PR's head and main in one repo, and checks the PR out.
 * @param {{ pr: import('./types.js').PullRequest, repoDir: string }} checkout - The PR, and where its repo is
 * @returns {Promise<string>} The PR's head commit SHA
 */
async function checkOutHead({ pr, repoDir }) {
  await fetchWithMain({
    repoDir,
    refspec: `+refs/pull/${pr.number}/head:refs/remotes/origin/pr/${pr.number}`
  })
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
    return cloneOtherRepo(pr)
  }
}

/**
 * Clones a repo that isn't an nrf-solution submodule into the workspace, if
 * it isn't there yet.
 * @param {{ owner: string, repo: string }} source - The repo on GitHub
 * @returns {Promise<string>} Its path in the workspace
 */
async function cloneOtherRepo({ owner, repo }) {
  const path = `${OTHER_REPOS_DIR}/${repo}`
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
        `git@github.com:${owner}/${repo}.git`,
        partialPath
      ],
      cwd: config.workspaceDir,
      timeoutMs: 30 * 60 * 1000,
      env: childEnv(process.env)
    })
    await rename(partialPath, fullPath)
  }
  return path
}

/**
 * Checks out the latest main of a repo that isn't an nrf-solution submodule,
 * with its tags, so the version another repo pins can be read too. A review
 * may have left its clone on a PR.
 * @param {{ owner: string, repo: string }} source - The repo on GitHub
 * @returns {Promise<string>} Its path in the workspace
 */
export async function checkOutOtherMain({ owner, repo }) {
  const path = await cloneOtherRepo({ owner, repo })
  const cwd = join(config.workspaceDir, path)
  await git({
    cwd,
    args: ['fetch', '--tags', '--force', 'origin', branchRefspec('main')]
  })
  await git({
    cwd,
    args: ['checkout', '--force', '--detach', 'origin/main']
  })
  await git({ cwd, args: ['clean', '-fd'] })
  return path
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
 * Checks out main in the workspace, where the agent runs, so work on your PRs
 * uses main's rules and skills. Done once before a batch of that work, since
 * doing it again would reset the workspace under work already running.
 * @returns {Promise<void>}
 */
export async function checkOutMain() {
  await checkOutSolution(undefined)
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
 * Where a repo is on disk: your PRs' worktrees are given by their full path,
 * and anything else is in the bridge's workspace.
 * @param {string} path - A full path, or one relative to the workspace
 * @returns {string} The full path
 */
const repoDirOf = (path) =>
  isAbsolute(path) ? path : join(config.workspaceDir, path)

/** Why nothing was pushed when the agent stopped with its changes not committed. */
const UNCOMMITTED = "The agent didn't commit its changes, so nothing was pushed"

/**
 * Raised when one of your PRs' worktrees is in a state the bridge won't
 * touch, so you need to step in: it names the worktree, to switch to.
 */
// A class, as extending Error is the only way to keep a stack trace and instanceof.
export class WorktreeNeedsYou extends Error {
  /**
   * @param {{ worktree: string, reason: string, details?: string }} stuck - The worktree, relative to your nrf-solution checkout (e.g. .worktrees/frontend-675), what's wrong as a clause ("it has uncommitted changes"), and any output that says more, for the log
   */
  constructor({ worktree, reason, details }) {
    super(`${reason}, in ${worktree}${details ? `\n${details}` : ''}`)
    this.name = 'WorktreeNeedsYou'
    this.worktree = worktree
    this.reason = reason
  }
}

/**
 * @param {string} dir - A worktree's full path
 * @returns {string} Its name, relative to your nrf-solution checkout
 */
const worktreeName = (dir) => {
  // git gives real paths, so a symlinked folder (/tmp on macOS) still matches.
  const real = (path) => (existsSync(path) ? realpathSync(path) : path)
  return relative(real(config.solutionDir), real(dir)) || '.'
}

/**
 * Where one of your PRs is worked on: .worktrees/<repo folder>-<number> in
 * your nrf-solution checkout, as you'd name one yourself.
 * @param {{ pr: import('./types.js').PullRequest, repoPath: string }} pr - The PR, and its repo's submodule path
 * @returns {string} The worktree's full path
 */
const ownWorktreeDir = ({ pr, repoPath }) =>
  join(
    config.solutionDir,
    '.worktrees',
    `${repoPath === SOLUTION_PATH ? SOLUTION_REPO : basename(repoPath)}-${pr.number}`
  )

/**
 * @param {string} path - A submodule path, or SOLUTION_PATH
 * @returns {string} Where that repo is in your nrf-solution checkout
 */
const yourRepoDir = (path) =>
  path === SOLUTION_PATH ? config.solutionDir : join(config.solutionDir, path)

/**
 * Git's markers of an operation stopped part way in a worktree, which
 * detaches HEAD or leaves a commit to finish.
 */
const IN_PROGRESS = [
  'MERGE_HEAD',
  'rebase-merge',
  'rebase-apply',
  'BISECT_LOG',
  'sequencer'
]

/**
 * @param {string} dir - A worktree
 * @returns {Promise<boolean>} Whether a merge, rebase, bisect, cherry-pick or revert is in progress there
 */
async function hasOperationInProgress(dir) {
  const paths = await git({
    cwd: dir,
    args: [
      'rev-parse',
      '--path-format=absolute',
      ...IN_PROGRESS.flatMap((marker) => ['--git-path', marker])
    ]
  })
  return paths
    .split('\n')
    .filter(Boolean)
    .some((path) => existsSync(path))
}

/**
 * How many commits are in a range, in a worktree.
 * @param {{ dir: string, range: string, merges?: boolean }} count - The worktree, the range (e.g. origin/feature..HEAD), and whether to count only merge commits
 * @returns {Promise<number>} The count
 */
async function countCommits({ dir, range, merges = false }) {
  const count = await git({
    cwd: dir,
    args: ['rev-list', '--count', ...(merges ? ['--merges'] : []), range]
  })
  return Number(count.trim())
}

/**
 * Where a worktree's own commits start: the last commit it has that was ever
 * on GitHub's branch, from the branch's history in your repo, so commits
 * dropped from GitHub by a force-push aren't taken for yours. Where the two
 * meet, if that history doesn't go back far enough.
 * @param {{ dir: string, branch: string }} worktree - The worktree, and its branch
 * @returns {Promise<string>} The commit
 */
async function ownCommitsBase({ dir, branch }) {
  const upstream = `origin/${branch}`
  const base = await git({
    cwd: dir,
    args: ['merge-base', '--fork-point', upstream, 'HEAD']
  }).catch(() => git({ cwd: dir, args: ['merge-base', upstream, 'HEAD'] }))
  return base.trim()
}

/**
 * Whether any commit in a range is on main, such as a worktree detached or
 * reset at a newer main: those aren't yours to rebase onto the PR.
 * @param {{ dir: string, range: string }} commits - The worktree, and the range
 * @returns {Promise<boolean>} Whether any is, or false if main wasn't fetched
 */
async function hasCommitsFromMain({ dir, range }) {
  const hasMain = await git({
    cwd: dir,
    args: ['rev-parse', '--verify', '--quiet', 'origin/main']
  }).then(
    () => true,
    () => false
  )
  if (!hasMain) {
    return false
  }
  const notOnMain = await git({
    cwd: dir,
    args: ['rev-list', '--count', range, '^origin/main']
  })
  return Number(notOnMain.trim()) < (await countCommits({ dir, range }))
}

/**
 * Whether a range's commits are only clean merges of main: every merge in it
 * brings in main and is exactly what git makes merging its two parents
 * without help, and every other commit is on main. Such as the bridge's own
 * merge of main, cut off before its push by a restart. Bringing the PR up to
 * date again redoes them exactly, so nothing is lost by dropping them. A
 * merge with conflicts resolved, or changes of its own, or of anything but
 * main, isn't one.
 * @param {{ dir: string, range: string }} commits - The worktree, and the range
 * @returns {Promise<boolean>} Whether they are
 */
async function isOnlyMergesOfMain({ dir, range }) {
  const succeeds = (args) =>
    git({ cwd: dir, args }).then(
      () => true,
      () => false
    )
  if (!(await succeeds(['rev-parse', '--verify', '--quiet', 'origin/main']))) {
    return false
  }
  const others = await git({
    cwd: dir,
    args: ['rev-list', '--count', '--no-merges', range, '^origin/main']
  })
  if (Number(others.trim()) > 0) return false
  const merges = (
    await git({ cwd: dir, args: ['rev-list', '--merges', '--parents', range] })
  )
    .split('\n')
    .filter(Boolean)
    .map((line) => line.split(' '))
  for (const [merge, ...parents] of merges) {
    if (!(await isCleanMergeOfMain({ dir, merge, parents, succeeds }))) {
      return false
    }
  }
  return merges.length > 0
}

/**
 * Whether a merge brings in main and is exactly what git makes merging its
 * two parents without help (see isOnlyMergesOfMain).
 * @param {{ dir: string, merge: string, parents: string[], succeeds: (args: string[]) => Promise<boolean> }} commit - The worktree, the merge, its parents, and how to tell whether a git command succeeds there
 * @returns {Promise<boolean>} Whether it is
 */
async function isCleanMergeOfMain({ dir, merge, parents, succeeds }) {
  if (parents.length !== 2) return false
  if (
    !(await succeeds([
      'merge-base',
      '--is-ancestor',
      parents[1],
      'origin/main'
    ]))
  ) {
    return false
  }
  // Fails when the parents conflict: then the merge was resolved by hand.
  const automatic = await git({
    cwd: dir,
    args: ['merge-tree', '--write-tree', ...parents]
  }).catch(() => '')
  const tree = await git({ cwd: dir, args: ['rev-parse', `${merge}^{tree}`] })
  return automatic.trim() !== '' && automatic.trim() === tree.trim()
}

/**
 * @typedef {object} SetAside
 * @property {string} ref - Where the commits are kept, e.g. refs/pr-review/set-aside/frontend-679-db1d1d6
 * @property {number} commits - How many there were
 */

/** Where commits set aside from your PRs' worktrees are kept. */
const SET_ASIDE_REFS = 'refs/pr-review/set-aside'

/**
 * Rebases a worktree's own commits onto GitHub's branch, so they sit on the
 * PR's head and go out with the next push. Commits that conflict with it are
 * set aside: kept under a ref, with the worktree moved to GitHub's branch.
 * GitHub's branch moving under commits not pushed yet (a push that failed)
 * in a way they clash with nearly always means the same change was made and
 * pushed elsewhere, so the job carries on from GitHub's branch rather than
 * getting stuck. Merge commits, which a rebase would flatten, and commits
 * from main are left for you, except clean merges of main that git can
 * redo exactly (see isOnlyMergesOfMain): those are kept under a ref and
 * dropped.
 * @param {{ dir: string, branch: string, base: string, ahead: number, stuck: (reason: string) => WorktreeNeedsYou }} worktree - The worktree, its branch, where its own commits start and how many there are, and how to say it needs you
 * @returns {Promise<SetAside | undefined>} The commits set aside, if they were
 */
async function rebaseOntoGitHub({ dir, branch, base, ahead, stuck }) {
  const commits = `${ahead} commit${ahead === 1 ? '' : 's'} not on GitHub`
  if (await countCommits({ dir, range: `${base}..HEAD`, merges: true })) {
    if (await isOnlyMergesOfMain({ dir, range: `${base}..HEAD` })) {
      // Such as the bridge's own merge of main, cut off before its push by
      // a restart: bringing the PR up to date again redoes it.
      await setAside({ dir, branch, commits: ahead })
      return undefined
    }
    throw stuck(
      `it has ${commits}, including a merge, so they can't be rebased`
    )
  }
  if (await hasCommitsFromMain({ dir, range: `${base}..HEAD` })) {
    throw stuck(
      `it has ${commits}, some of them from main, so they can't be rebased onto the PR`
    )
  }
  const rebased = await git({
    cwd: dir,
    args: ['rebase', '--onto', `origin/${branch}`, base]
  }).then(
    () => true,
    () => false
  )
  if (rebased) {
    return undefined
  }
  if (await hasOperationInProgress(dir)) {
    await git({ cwd: dir, args: ['rebase', '--abort'] })
  }
  return setAside({ dir, branch, commits: ahead })
}

/**
 * Keeps a worktree's commits under a ref and moves it to GitHub's branch
 * (see rebaseOntoGitHub).
 * @param {{ dir: string, branch: string, commits: number }} worktree - The worktree, its PR's branch, and how many of its commits aren't on GitHub
 * @returns {Promise<SetAside>} Where they're kept
 */
async function setAside({ dir, branch, commits }) {
  const head = (
    await git({ cwd: dir, args: ['rev-parse', '--short', 'HEAD'] })
  ).trim()
  const ref = `${SET_ASIDE_REFS}/${basename(dir)}-${head}`
  await git({ cwd: dir, args: ['update-ref', ref, 'HEAD'] })
  await git({ cwd: dir, args: ['reset', '--hard', `origin/${branch}`] })
  return { ref, commits }
}

/**
 * @typedef {object} CaughtUp
 * @property {number} localCommits - How many of its own commits are on top, not counting any the rebase found already on GitHub
 * @property {SetAside} [setAside] - Its own commits set aside, as they clashed with GitHub's branch
 */

/**
 * Moves a clean worktree to GitHub's branch, even after a force-push, with
 * its own commits rebased on top or set aside (see rebaseOntoGitHub).
 * @param {{ dir: string, branch: string, stuck: (reason: string) => WorktreeNeedsYou }} worktree - The worktree, detached, its PR's branch, and how to say it needs you
 * @returns {Promise<CaughtUp>} What's on top, and what was set aside
 */
async function catchUp({ dir, branch, stuck }) {
  const upstream = `origin/${branch}`
  const base = await ownCommitsBase({ dir, branch })
  const ahead = await countCommits({ dir, range: `${base}..HEAD` })
  let aside
  if (ahead > 0) {
    aside = await rebaseOntoGitHub({ dir, branch, base, ahead, stuck })
  } else {
    // None of its commits are yours, and it's clean, so nothing is lost.
    await git({ cwd: dir, args: ['checkout', '--detach', upstream] })
  }
  const localCommits = await countCommits({ dir, range: `${upstream}..HEAD` })
  return { localCommits, ...(aside && { setAside: aside }) }
}

/**
 * Refuses a submodule folder that isn't a repo of its own (not initialised),
 * where git would otherwise fall through to nrf-solution itself.
 * @param {string} repoDir - The repo's folder in your nrf-solution checkout
 */
async function refuseUninitialised(repoDir) {
  const top = existsSync(repoDir)
    ? (
        await git({ cwd: repoDir, args: ['rev-parse', '--show-toplevel'] })
      ).trim()
    : ''
  if (!top || realpathSync(top) !== realpathSync(repoDir)) {
    throw new WorktreeNeedsYou({
      worktree: worktreeName(repoDir),
      reason: "this submodule isn't set up; run git submodule update --init"
    })
  }
}

/**
 * Adds a worktree for a branch, detached at GitHub's branch: git lets a
 * branch be checked out in one place only, so a worktree on it would stop
 * you switching to it in your checkout. Pushes go to the branch by commit.
 * @param {{ repoDir: string, dir: string, branch: string }} add - Your repo, the worktree's path, and the branch
 */
async function addWorktree({ repoDir, dir, branch }) {
  await git({
    cwd: repoDir,
    args: ['worktree', 'add', '--detach', dir, `origin/${branch}`]
  })
}

/**
 * Brings one of your PRs' worktrees up to date with GitHub's branch (see
 * catchUp), detached at it. One made on the branch, before worktrees were
 * detached, is detached first, so you can switch to the branch in your
 * checkout. Left for you if it's on another branch, part way through an
 * operation (such as a bisect), or has uncommitted changes.
 * @param {{ dir: string, branch: string }} worktree - The worktree, and its PR's branch
 * @returns {Promise<CaughtUp>} Your commits not on GitHub on top, and any set aside
 */
async function bringUpToDate({ dir, branch }) {
  const stuck = (reason) =>
    new WorktreeNeedsYou({ worktree: worktreeName(dir), reason })
  const current = (
    await git({ cwd: dir, args: ['branch', '--show-current'] })
  ).trim()
  if (current && current !== branch) {
    throw stuck(`it's on ${current}, not ${branch}`)
  }
  if (await hasOperationInProgress(dir)) {
    throw stuck('it has a merge, rebase, bisect or cherry-pick in progress')
  }
  if ((await git({ cwd: dir, args: ['status', '--porcelain'] })).trim()) {
    throw stuck('it has uncommitted changes')
  }
  if (current) {
    await git({ cwd: dir, args: ['checkout', '--detach'] })
  }
  return catchUp({ dir, branch, stuck })
}

/**
 * Where a worktree records the package-lock.json it last installed, inside
 * node_modules so it goes when they do.
 */
const INSTALLED_MARKER = join('node_modules', '.pr-review-installed')

/** How long installing a repo's packages and building its client may take. */
const INSTALL_TIMEOUT_MS = 15 * 60 * 1000

/**
 * Installs the Node version a commit's .nvmrc names, so the repo's checks and
 * git hooks can run.
 * @param {{ dir: string, commit?: string }} repo - Where the repo is, and the commit to read .nvmrc at
 * @returns {Promise<string | undefined>} The folder that version is in, if .nvmrc names one
 */
async function installNodeFor({ dir, commit = 'HEAD' }) {
  const nvmrc = await git({
    cwd: dir,
    args: ['show', `${commit}:.nvmrc`]
  }).catch(() => '')
  return installNode({ nvmrc }).catch((error) => {
    throw new WorktreeNeedsYou({
      worktree: worktreeName(dir),
      reason:
        "nvm couldn't install the Node version .nvmrc names, so its checks can't run",
      details: outputTail(error)
    })
  })
}

/**
 * Runs npm ci in a repo, then the repo's client build if it has one,
 * which some tests and the pre-commit checks need.
 * @param {{ dir: string, nodeDir?: string }} repo - Where the repo is, such as one of your PRs' worktrees, and the folder its Node version is in
 */
export async function installAndBuild({ dir, nodeDir }) {
  const npm = (args) =>
    run({
      command: 'npm',
      args,
      cwd: dir,
      env: nodeEnv(nodeDir),
      timeoutMs: INSTALL_TIMEOUT_MS
    })
  await npm(['ci'])
  const { scripts } = JSON.parse(
    await readFile(join(dir, 'package.json'), 'utf8')
  )
  if (scripts?.['build:frontend']) {
    await npm(['run', 'build:frontend'])
  }
}

/**
 * Installs a worktree's packages when they're missing, or its
 * package-lock.json has changed since they were installed, so the agent
 * can run the repo's checks and commit through its hooks without having to
 * remember to install them first.
 * @param {{ dir: string, nodeDir?: string }} worktree - One of your PRs' worktrees, and the folder its Node version is in
 */
async function installPackages({ dir, nodeDir }) {
  const lockFile = join(dir, 'package-lock.json')
  if (!existsSync(lockFile)) {
    return
  }
  const lock = createHash('sha256')
    .update(await readFile(lockFile))
    .digest('hex')
  const marker = join(dir, INSTALLED_MARKER)
  if ((await readFile(marker, 'utf8').catch(() => '')) === lock) {
    return
  }
  await installAndBuild({ dir, nodeDir }).catch((error) => {
    throw new WorktreeNeedsYou({
      worktree: worktreeName(dir),
      reason: "npm ci or the client build fails in it, so its checks can't run",
      details: outputTail(error)
    })
  })
  await mkdir(dirname(marker), { recursive: true })
  await writeFile(marker, lock)
}

/**
 * Checks out one of your PRs in its worktree in your nrf-solution checkout
 * (added the first time), and brings it up to date with GitHub: on its real
 * branch, or detached at it if you had the branch checked out when it was
 * added. Your
 * commits not on GitHub are rebased onto it, to go out with the next push, or
 * set aside under a ref if they clash with it (see rebaseOntoGitHub); a
 * worktree with uncommitted changes or an operation in progress is left
 * alone for you, so nothing is lost. Uncommitted changes left by the
 * bridge's own run, which stopped part way (see startRun), are set aside in a
 * stash first, so the run starts again from the PR's branch. Its Node
 * version and packages are installed (see installNodeFor and
 * installPackages). A repo that isn't an
 * nrf-solution submodule is checked out in the workspace.
 * @param {{ pr: import('./types.js').PullRequest, repoPath: string, branch: string, task: string }} checkout - The PR, its repo's path in nrf-solution (from the repo locator), its head branch, and what the bridge is about to do in it ("address comments")
 * @returns {Promise<{ path: string, headSha: string, githubSha: string, setAsideRun?: string } & CaughtUp>} Where it's checked out, the commit checked out, GitHub's head of the branch (headSha, unless you have commits not on GitHub), how many of those you have, any set aside as they clashed with it, and the stash holding a stopped run's changes, if it set them aside
 */
export async function checkOutBranch({ pr, repoPath, branch, task }) {
  if (repoPath.startsWith(OTHER_REPOS_DIR)) {
    const headSha = await checkOutInWorkspace({ path: repoPath, branch })
    return { path: repoPath, headSha, githubSha: headSha, localCommits: 0 }
  }
  const repoDir = yourRepoDir(repoPath)
  const dir = ownWorktreeDir({ pr, repoPath })
  await refuseUninitialised(repoDir)
  await fetchWithMain({ repoDir, refspec: branchRefspec(branch) })
  if (!existsSync(dir)) {
    await addWorktree({ repoDir, dir, branch })
  }
  const setAsideRun = await setAsideStoppedRun(dir)
  const caughtUp = await bringUpToDate({ dir, branch })
  const nodeDir = await installNodeFor({ dir })
  await installPackages({ dir, nodeDir })
  const [headSha, githubSha] = (
    await git({ cwd: dir, args: ['rev-parse', 'HEAD', `origin/${branch}`] })
  )
    .trim()
    .split('\n')
  await startRun({ dir, task, headSha })
  return {
    path: dir,
    headSha,
    githubSha,
    ...caughtUp,
    ...(setAsideRun && { setAsideRun })
  }
}

/**
 * @typedef {object} RunMark
 * @property {string} task - What the bridge was doing ("address comments")
 * @property {string} headSha - The commit it started from
 * @property {string} at - When it started (ISO)
 */

/**
 * @param {string} dir - A worktree
 * @returns {Promise<string>} Its git folder
 */
const gitDirOf = async (dir) =>
  (await git({ cwd: dir, args: ['rev-parse', '--absolute-git-dir'] })).trim()

/**
 * @param {string} dir - One of your PRs' worktrees
 * @returns {Promise<string>} The file marking the bridge's run in it: in the
 *   worktree's git folder, so it's never part of the PR
 */
const runMarkFile = async (dir) =>
  join(await gitDirOf(dir), 'pr-review-run.json')

/**
 * Marks that the bridge is changing a worktree, so if it stops part way
 * (restarted, say), its uncommitted changes are known to be its own.
 * @param {{ dir: string } & RunMark} run - The worktree, and the run
 */
async function startRun({ dir, task, headSha }) {
  await writeFile(
    await runMarkFile(dir),
    JSON.stringify({ task, headSha, at: new Date().toISOString() })
  )
}

/**
 * The bridge's run in a worktree that stopped part way, leaving uncommitted
 * changes. A mark with nothing uncommitted is cleared.
 * @param {string} dir - One of your PRs' worktrees
 * @returns {Promise<RunMark | undefined>} The run, if it left changes
 */
async function cutOffRun(dir) {
  const file = await runMarkFile(dir)
  if (!existsSync(file)) {
    return undefined
  }
  if (await hasUncommittedChanges(dir)) {
    try {
      return JSON.parse(await readFile(file, 'utf8'))
    } catch {
      // Unreadable, so it can only be started again.
      return { task: 'change it', headSha: '', at: 'an unknown time' }
    }
  }
  await rm(file, { force: true })
  return undefined
}

/**
 * Clears the marks of runs that left nothing uncommitted in your PRs'
 * worktrees, at startup, before any run. A mark left by a bridge stopped
 * while the worktree was still clean would otherwise make changes you make
 * there later look like the bridge's. Best effort.
 */
export async function clearIdleRunMarks() {
  const root = join(config.solutionDir, '.worktrees')
  const names = await readdir(root).catch(() => [])
  await Promise.all(
    names.map((name) => cutOffRun(join(root, name)).catch(() => undefined))
  )
}

/**
 * @param {string} dir - A worktree
 * @returns {Promise<boolean>} Whether it has changes not committed
 */
const hasUncommittedChanges = async (dir) =>
  Boolean((await git({ cwd: dir, args: ['status', '--porcelain'] })).trim())

/**
 * Ends the bridge's run in one of your PRs' worktrees, clearing its mark,
 * so only a run the bridge stopped part way leaves one. Changes a run that
 * failed left are then yours to deal with, as the review page says, and the
 * next run won't set aside edits you make to them. Best effort.
 * @param {{ pr: import('./types.js').PullRequest, repoPath: string }} worktree - The PR, and its repo's path in nrf-solution
 */
export async function finishRun({ pr, repoPath }) {
  const dir = ownWorktreeDir({ pr, repoPath })
  if (repoPath.startsWith(OTHER_REPOS_DIR) || !existsSync(dir)) {
    return
  }
  await rm(await runMarkFile(dir), { force: true }).catch(() => {})
}

/**
 * Whether one of your PRs' worktrees holds nothing that isn't on GitHub:
 * no uncommitted changes, operation in progress or commits of its own.
 * @param {{ pr: import('./types.js').PullRequest, repoPath: string, branch: string }} worktree - The PR, its repo's path in nrf-solution, and its head branch
 * @returns {Promise<boolean>} Whether it's all on GitHub, or the worktree has gone
 */
export async function isWorktreeSettled({ pr, repoPath, branch }) {
  const dir = ownWorktreeDir({ pr, repoPath })
  if (repoPath.startsWith(OTHER_REPOS_DIR) || !existsSync(dir)) {
    return true
  }
  await git({ cwd: dir, args: ['fetch', 'origin', branchRefspec(branch)] })
  if (
    (await hasUncommittedChanges(dir)) ||
    (await hasOperationInProgress(dir))
  ) {
    return false
  }
  const base = await ownCommitsBase({ dir, branch })
  return (await countCommits({ dir, range: `${base}..HEAD` })) === 0
}

/**
 * Sets aside the changes the bridge's own run left in a worktree when it
 * stopped part way (restarted, say), in a stash named for it, so the next
 * run starts again from the PR's branch: a new run wouldn't know what the
 * last one was thinking. A merge it left part way is aborted first; any
 * other operation part way (a rebase, say) is left for you, with the mark.
 * Kept in the stash in case any are wanted.
 * @param {string} dir - One of your PRs' worktrees
 * @returns {Promise<string | undefined>} The stash's name, or undefined if nothing was stashed
 */
async function setAsideStoppedRun(dir) {
  const stopped = await cutOffRun(dir)
  if (!stopped) {
    return undefined
  }
  if (existsSync(join(await gitDirOf(dir), 'MERGE_HEAD'))) {
    await git({ cwd: dir, args: ['merge', '--abort'] })
  }
  if (await hasOperationInProgress(dir)) {
    return undefined
  }
  let name
  if (await hasUncommittedChanges(dir)) {
    name = `pr-review: ${stopped.task}, stopped part way (started ${stopped.at})`
    await git({
      cwd: dir,
      args: ['stash', 'push', '--include-untracked', '--message', name]
    })
  }
  await rm(await runMarkFile(dir), { force: true })
  return name
}

/**
 * Checks a branch out in the bridge's workspace, for a repo you have no
 * checkout of: one that isn't an nrf-solution submodule.
 * @param {{ path: string, branch: string }} checkout - Where the repo is in the workspace, and the branch
 * @returns {Promise<string>} The branch's head commit SHA
 */
async function checkOutInWorkspace({ path, branch }) {
  const repoDir = join(config.workspaceDir, path)
  await fetchWithMain({ repoDir, refspec: branchRefspec(branch) })
  await git({
    cwd: repoDir,
    args: ['checkout', '--force', '-B', branch, `origin/${branch}`]
  })
  await git({ cwd: repoDir, args: ['clean', '-fd'] })
  return (await git({ cwd: repoDir, args: ['rev-parse', 'HEAD'] })).trim()
}

/**
 * Removes a closed PR's worktree, unless it holds work that isn't on GitHub:
 * uncommitted changes, commits no remote branch has, or a .env file.
 * @param {{ pr: Pick<import('./types.js').PullRequest, 'number'>, repoPath: string }} closed - The PR, and its repo's path in nrf-solution
 * @returns {Promise<string | undefined>} Why it was kept, if it was
 */
export async function removeOwnWorktree({ pr, repoPath }) {
  const dir = ownWorktreeDir({ pr, repoPath })
  if (repoPath.startsWith(OTHER_REPOS_DIR) || !existsSync(dir)) {
    return undefined
  }
  const uncommitted = (
    await git({ cwd: dir, args: ['status', '--porcelain'] })
  ).trim()
  const onGitHub = (
    await git({ cwd: dir, args: ['branch', '-r', '--contains', 'HEAD'] })
  ).trim()
  if (uncommitted || !onGitHub) {
    return `${worktreeName(dir)} has work not on GitHub, so it was kept`
  }
  // Removing a worktree deletes the files git ignores too, such as a .env
  // you made to run it.
  const ignored = await git({
    cwd: dir,
    args: ['ls-files', '--others', '--ignored', '--exclude-standard']
  })
  if (ignored.split('\n').some((file) => /(^|\/)\.env/.test(file))) {
    return `${worktreeName(dir)} has a .env file, so it was kept`
  }
  await git({
    cwd: yourRepoDir(repoPath),
    args: ['worktree', 'remove', dir]
  })
  return undefined
}

/**
 * Removes your PRs' worktrees whose PRs are merged or closed, as
 * removeOwnWorktree does, catching any the bridge missed when the PR
 * closed: while it was stopped, or after it stopped tracking the PR. Only
 * folders named as the bridge names them (.worktrees/<repo folder>-<number>)
 * are looked at, so worktrees you made yourself are left alone.
 * @param {{ repoPaths: Map<string, string>, isClosed: (pr: { repo: string, number: number }) => Promise<boolean> }} sweep - Repo name to submodule path (from ensureWorkspace), and whether a PR is merged or closed
 * @returns {Promise<{ removed: string[], kept: string[] }>} The worktrees removed, and why closed PRs' worktrees were kept
 */
export async function removeClosedWorktrees({ repoPaths, isClosed }) {
  const byFolder = new Map(
    [...repoPaths]
      .filter(([, path]) => !path.startsWith(OTHER_REPOS_DIR))
      .map(([repo, path]) => [
        path === SOLUTION_PATH ? SOLUTION_REPO : basename(path),
        { repo, path }
      ])
  )
  const names = await readdir(join(config.solutionDir, '.worktrees')).catch(
    () => []
  )
  const removed = []
  const kept = []
  for (const name of names) {
    const [, folder, number] = /^(.+)-(\d+)$/.exec(name) ?? []
    const repo = byFolder.get(folder)
    const pr = repo && { repo: repo.repo, number: Number(number) }
    if (pr && (await isClosed(pr))) {
      const why = await removeOwnWorktree({ pr, repoPath: repo.path })
      if (why) kept.push(why)
      else removed.push(`.worktrees/${name}`)
    }
  }
  return { removed, kept }
}

/**
 * Merges the latest of a PR's base branch into its checked-out branch. A
 * merge that conflicts is left in progress, for the conflicts to be resolved.
 * @param {{ path: string, base: string }} merge - Where the PR's repo is, and its base branch
 * @returns {Promise<{ conflicts: string[], baseSha: string }>} The files that conflict (none if it merged cleanly), and the base commit merged in
 */
export async function mergeBase({ path, base }) {
  const repoDir = repoDirOf(path)
  await git({
    cwd: repoDir,
    args: ['fetch', 'origin', branchRefspec(base)]
  })
  // Read now, before the agent runs, so later checks use the commit merged in.
  const baseSha = (
    await git({ cwd: repoDir, args: ['rev-parse', `origin/${base}`] })
  ).trim()
  // Merging can change .nvmrc, before the agent commits any conflicts it resolves.
  await installNodeFor({ dir: repoDir, commit: baseSha })
  try {
    await git({ cwd: repoDir, args: ['merge', '--no-edit', baseSha] })
    return { conflicts: [], baseSha }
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
    return { conflicts: conflicted, baseSha }
  }
}

/**
 * Lists files at a branch's head that still hold conflict markers, so a
 * merge committed with them in isn't pushed.
 * @param {{ path: string }} repo - Where the repo is
 * @returns {Promise<string[]>} The files, as path:line
 */
export async function conflictMarkers({ path }) {
  const repoDir = repoDirOf(path)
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
 * @param {Error & { stderr?: string }} error - A failed command
 * @returns {string} The end of what it said, which is where the failure is
 */
export const outputTail = (error) =>
  String(error.stderr ?? error.message).slice(-1000)

/** How long the repo's pre-commit checks may take before a push: its tests. */
const CHECKS_TIMEOUT_MS = 30 * 60 * 1000

/**
 * The commits to push from your PR's worktree.
 * @typedef {object} PushFrom
 * @property {string} path - Your PR's worktree
 * @property {string} startSha - The commit it started at
 * @property {string} [githubSha] - GitHub's head of the branch when it was checked out, if your commits not on GitHub were on top: the checks before pushing cover those too
 * @property {string} [baseSha] - The commit of main merged in, if one was
 */

/** Files that decide how the repo's checks and hooks run, besides its scripts. */
const RUNNER_FILES = ['.npmrc', '.husky']

/**
 * What decides how the repo's checks and hooks run at a commit: package.json's
 * scripts, and the files in RUNNER_FILES.
 * @param {{ path: string, ref: string }} at - The repo, and the commit
 * @returns {Promise<{ scripts: Record<string, string>, runners: Map<string, string> }>} The scripts, and each script and file as a name and its value or blob
 */
async function runnersAt({ path, ref }) {
  const scripts =
    JSON.parse(
      await git({ cwd: path, args: ['show', `${ref}:package.json`] }).catch(
        () => '{}'
      )
    ).scripts ?? {}
  const files = (
    await git({
      cwd: path,
      args: ['ls-tree', '-r', ref, '--', ...RUNNER_FILES]
    })
  )
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const [object, file] = line.split('\t')
      return [`file ${file}`, object]
    })
  return {
    scripts,
    runners: new Map([
      ...Object.entries(scripts).map(([name, value]) => [
        `script ${name}`,
        value
      ]),
      ...files
    ])
  }
}

/**
 * Whether a script or file ends up as merging alone makes it: main's if only
 * main changed it since the two parted, otherwise the branch's. One both
 * changed never does.
 * @param {{ name: string, ours: Map<string, string>, common: Map<string, string>, theirs: Map<string, string>, after: Map<string, string> }} merge - The script or file, and every one at the start commit, where the branch and main parted, on main and at the head
 * @returns {boolean} Whether it does
 */
export const isAsMerged = ({ name, ours, common, theirs, after }) => {
  const [start, parted, onMain, head] = [ours, common, theirs, after].map(
    (runners) => runners.get(name)
  )
  const bothChanged = start !== parted && onMain !== parted && start !== onMain
  return !bothChanged && head === (start === parted ? onMain : start)
}

/**
 * Whether commits change what decides how the repo's checks and hooks run:
 * add, change or remove a script, or a file in RUNNER_FILES. Changes merged
 * in from main are fine.
 * @param {PushFrom} push - The commits
 * @returns {Promise<{ changed: boolean, scripts: Record<string, string> }>} Whether they do, and the scripts at the head
 */
async function changesRunners({ path, startSha, baseSha }) {
  const parted = baseSha
    ? (await git({ cwd: path, args: ['merge-base', startSha, baseSha] })).trim()
    : startSha
  const [ours, common, theirs, after] = await Promise.all(
    [startSha, parted, baseSha ?? startSha, 'HEAD'].map((ref) =>
      runnersAt({ path, ref })
    )
  )
  const names = new Set(
    [ours, theirs, after].flatMap(({ runners }) => [...runners.keys()])
  )
  const changed = [...names].some(
    (name) =>
      !isAsMerged({
        name,
        ours: ours.runners,
        common: common.runners,
        theirs: theirs.runners,
        after: after.runners
      })
  )
  return { changed, scripts: after.scripts }
}

/**
 * Runs the repo's pre-commit checks (its git:pre-commit-hook script) on the
 * commits about to be pushed from your PR's worktree, so they pass whether or
 * not a commit skipped its hook. Refuses if the commits change package.json's
 * scripts, .npmrc or .husky, which decide how the checks and hooks run (see
 * changesRunners).
 * @param {PushFrom} push - The commits
 */
async function checkBeforePush({ path, startSha, baseSha }) {
  const worktree = worktreeName(path)
  const { changed, scripts: after } = await changesRunners({
    path,
    startSha,
    baseSha
  })
  if (changed) {
    throw new WorktreeNeedsYou({
      worktree,
      reason:
        "the commits change package.json's scripts, .npmrc or .husky, so check them before pushing"
    })
  }
  if (!after['git:pre-commit-hook']) {
    return
  }
  const nodeDir = await installNodeFor({ dir: path })
  await run({
    command: 'npm',
    args: ['run', 'git:pre-commit-hook'],
    cwd: path,
    env: nodeEnv(nodeDir),
    timeoutMs: CHECKS_TIMEOUT_MS
  }).catch((error) => {
    throw new WorktreeNeedsYou({
      worktree,
      reason:
        "the repo's pre-commit checks fail on these commits, so nothing was pushed",
      details: outputTail(error)
    })
  })
}

/**
 * Refuses to push with changes left uncommitted, since the replies would then
 * describe code that isn't on the PR: from your PR's worktree, it needs you.
 * @param {{ path: string, repoDir: string }} checkout - Where the repo lives in nrf-solution, and its folder
 */
async function refuseUncommitted({ path, repoDir }) {
  const uncommitted = (
    await git({ cwd: repoDir, args: ['status', '--porcelain'] })
  ).trim()
  if (uncommitted && isAbsolute(path)) {
    throw new WorktreeNeedsYou({
      worktree: worktreeName(path),
      reason: UNCOMMITTED
    })
  }
  if (uncommitted) {
    throw new Error(`${UNCOMMITTED[0].toUpperCase()}${UNCOMMITTED.slice(1)}`)
  }
}

/**
 * Pushes any commits made on a checked-out branch to the PR. Never forced, so
 * if someone else pushed in the meantime the push fails rather than losing
 * their work. Refuses if changes were left uncommitted, since the replies
 * would then describe code that isn't on the PR. From your own PRs'
 * worktrees, the repo's pre-commit checks must pass first (see
 * checkBeforePush), and your pre-push hook runs; elsewhere hooks are off.
 * @param {PushFrom & { branch: string }} push - Where the repo lives in nrf-solution (Your PR's worktree, or a path in the workspace), the commit it was checked out at, any commit of main merged in, and the branch
 * @returns {Promise<string>} The branch's head commit now: startSha if there was nothing to push
 */
export async function pushBranch({
  path,
  branch,
  startSha,
  githubSha,
  baseSha
}) {
  const repoDir = repoDirOf(path)
  await refuseUncommitted({ path, repoDir })
  const headSha = (
    await git({ cwd: repoDir, args: ['rev-parse', 'HEAD'] })
  ).trim()
  if (headSha !== startSha && isAbsolute(path)) {
    await checkBeforePush({ path, startSha: githubSha ?? startSha, baseSha })
    const checkedSha = (
      await git({ cwd: repoDir, args: ['rev-parse', 'HEAD'] })
    ).trim()
    if (checkedSha !== headSha) {
      throw new WorktreeNeedsYou({
        worktree: worktreeName(path),
        reason:
          "the repo's pre-commit checks made commits, so nothing was pushed"
      })
    }
  }
  if (headSha !== startSha) {
    await git({
      cwd: repoDir,
      // The commit checked, whatever HEAD is now.
      args: ['push', 'origin', `${headSha}:refs/heads/${branch}`],
      // Your repo's pre-push hook runs, as when you push.
      hooks: isAbsolute(path)
    }).catch((error) => {
      // Its commits stay in your worktree, rebased by later runs to go out with their pushes.
      throw isAbsolute(path)
        ? new WorktreeNeedsYou({
            worktree: worktreeName(path),
            reason:
              'the push failed: your pre-push hook failed, or someone pushed since',
            details: outputTail(error)
          })
        : error
    })
  }
  return headSha
}
