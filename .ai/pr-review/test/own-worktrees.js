import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before } from 'node:test'

import { config } from '../src/config.js'
import { WorktreeNeedsYou, checkOutBranch } from '../src/workspace.js'
import { conflictFile, frontendPath, pullRequest } from './fixtures.js'
import { git } from './git.js'

// The repos the tests of your own PRs' worktrees share. Each test file that
// uses them gets its own, so the files run side by side: they take most of
// the suite's time, as each checkout runs a few dozen git commands.

export const ownPr = { ...pullRequest, number: 675 }
export const ownBranch = 'feature'
export const ownWorktree = `.worktrees/${frontendPath}-${ownPr.number}`

/**
 * @param {{ resume?: boolean }} [options] - Whether to carry on from a cut-off run's changes
 * @returns {ReturnType<typeof checkOutBranch>} The PR checked out in its worktree, to address comments
 */
export const checkOutOwn = ({ resume } = {}) =>
  checkOutBranch({
    pr: ownPr,
    repoPath: frontendPath,
    branch: ownBranch,
    task: 'address comments',
    resume
  })

/**
 * @param {RegExp} reason - What the error should say is wrong
 * @returns {(error: Error) => boolean} Whether an error says the PR's worktree needs you, for that reason
 */
export const needsYou = (reason) => (error) =>
  error instanceof WorktreeNeedsYou &&
  error.worktree === ownWorktree &&
  reason.test(error.reason)

/** @param {string} repo - A repo the tests commit in */
const identify = (repo) => {
  git({ cwd: repo, args: ['config', 'user.name', 'Test'] })
  git({ cwd: repo, args: ['config', 'user.email', 'test@example.com'] })
}

/**
 * Sets up, for the tests in the describe block it's called in, GitHub (a bare
 * repo, with main and the PR's branch), someone else's clone to push to it
 * from, the bridge's workspace, and your nrf-solution checkout with the repo
 * as a submodule. Removes them after.
 * @returns {{ repos: { root: string, pusher: string, yours: string }, pushFromElsewhere: (text: string) => void }} The repos' paths once the tests start (the temporary folder, the other clone, and your submodule), and a way to push a change to the PR's branch from the other clone
 */
export function useOwnRepos() {
  const repos = { root: '', pusher: '', yours: '' }
  let originals
  const pushFromElsewhere = (text) => {
    writeFileSync(join(repos.pusher, conflictFile), text)
    git({ cwd: repos.pusher, args: ['commit', '-am', text] })
    git({ cwd: repos.pusher, args: ['push', 'origin', ownBranch] })
  }

  before(() => {
    originals = { ...config }
    repos.root = mkdtempSync(join(tmpdir(), 'own-'))
    const origin = join(repos.root, 'origin')
    git({
      cwd: repos.root,
      args: ['init', '--bare', '--initial-branch=main', origin]
    })
    repos.pusher = join(repos.root, 'pusher')
    git({ cwd: repos.root, args: ['clone', origin, repos.pusher] })
    identify(repos.pusher)
    writeFileSync(join(repos.pusher, conflictFile), 'one\n')
    git({ cwd: repos.pusher, args: ['add', '.'] })
    git({ cwd: repos.pusher, args: ['commit', '-m', 'Start'] })
    git({ cwd: repos.pusher, args: ['push', 'origin', 'main'] })
    git({ cwd: repos.pusher, args: ['checkout', '-b', ownBranch] })
    pushFromElsewhere('two\n')
    config.workspaceDir = join(repos.root, 'workspace')
    git({ cwd: repos.root, args: ['clone', origin, config.workspaceDir] })
    config.solutionDir = join(repos.root, 'solution')
    git({ cwd: repos.root, args: ['init', config.solutionDir] })
    // As a submodule, since git then lists your checkout by its git folder
    git({
      cwd: config.solutionDir,
      args: [
        '-c',
        'protocol.file.allow=always',
        'submodule',
        'add',
        origin,
        frontendPath
      ]
    })
    repos.yours = join(config.solutionDir, frontendPath)
    identify(repos.yours)
  })

  after(() => {
    Object.assign(config, originals)
    rmSync(repos.root, { recursive: true, force: true })
  })

  return { repos, pushFromElsewhere }
}
