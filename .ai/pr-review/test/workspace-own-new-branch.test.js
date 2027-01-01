import assert from 'node:assert/strict'
import { existsSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, it } from 'node:test'

import { config } from '../src/config.js'
import {
  OTHER_REPOS_DIR,
  WorktreeNeedsYou,
  checkOutBranch
} from '../src/workspace.js'
import { conflictFile, frontendPath } from './fixtures.js'
import { git } from './git.js'
import { ownBranch, ownPr, useOwnRepos } from './own-worktrees.js'

describe('checkOutBranch on your own PRs, on a branch of its own', () => {
  const { repos } = useOwnRepos()

  const startBranch = (name) => {
    git({ cwd: repos.pusher, args: ['checkout', '-b', name, 'origin/main'] })
  }
  const checkOutNew = ({ number, name }) =>
    checkOutBranch({
      pr: { ...ownPr, number },
      repoPath: frontendPath,
      branch: name
    })
  const removeWorktree = (path) => {
    git({ cwd: repos.yours, args: ['worktree', 'remove', '--force', path] })
    git({ cwd: repos.pusher, args: ['checkout', ownBranch] })
  }
  /**
   * Commits and pushes a package.json and a package-lock.json that holds
   * only the package itself, so npm ci needs no network.
   * @param {{ name: string, version: string, scripts?: Record<string, string>, dependencies?: Record<string, string> }} pkg - The branch, also the package's name, its version, and any scripts and dependencies (which the lock leaves out)
   */
  const pushPackage = ({ name, version, scripts, dependencies }) => {
    writeFileSync(
      join(repos.pusher, 'package.json'),
      JSON.stringify({ name, version, scripts, dependencies })
    )
    writeFileSync(
      join(repos.pusher, 'package-lock.json'),
      JSON.stringify({
        name,
        version,
        lockfileVersion: 3,
        requires: true,
        packages: { '': { name, version } }
      })
    )
    git({ cwd: repos.pusher, args: ['add', '.'] })
    git({ cwd: repos.pusher, args: ['commit', '-m', version] })
    git({ cwd: repos.pusher, args: ['push', 'origin', name] })
  }

  it("starts a new worktree at GitHub's branch when your local branch is from before a force-push", async () => {
    const name = 'rebased'
    startBranch(name)
    writeFileSync(join(repos.pusher, conflictFile), 'before\n')
    git({ cwd: repos.pusher, args: ['commit', '-am', 'Before'] })
    git({ cwd: repos.pusher, args: ['push', 'origin', name] })
    git({ cwd: repos.yours, args: ['fetch', 'origin'] })
    git({ cwd: repos.yours, args: ['branch', name, `origin/${name}`] })
    git({ cwd: repos.pusher, args: ['reset', '--hard', 'HEAD~1'] })
    writeFileSync(join(repos.pusher, conflictFile), 'after\n')
    git({ cwd: repos.pusher, args: ['commit', '-am', 'After'] })
    git({ cwd: repos.pusher, args: ['push', '--force', 'origin', name] })

    const { path, headSha, githubSha, localCommits } = await checkOutNew({
      number: 676,
      name
    })

    try {
      assert.equal(localCommits, 0)
      assert.equal(
        headSha,
        git({ cwd: repos.pusher, args: ['rev-parse', 'HEAD'] })
      )
      assert.equal(githubSha, headSha)
    } finally {
      removeWorktree(path)
    }
  })

  it('installs its packages and builds its client, again only when package-lock.json changes', async () => {
    const name = 'packages'
    const packageAt = (version) =>
      pushPackage({
        name,
        version,
        scripts: {
          'build:frontend':
            "node -e \"require('fs').writeFileSync('built', '')\""
        }
      })
    startBranch(name)
    writeFileSync(join(repos.pusher, '.gitignore'), 'node_modules\nbuilt\n')
    packageAt('1.0.0')

    const { path } = await checkOutNew({ number: 677, name })

    try {
      assert.ok(existsSync(join(path, 'built')))
      rmSync(join(path, 'built'))
      await checkOutNew({ number: 677, name })
      assert.equal(existsSync(join(path, 'built')), false)
      packageAt('1.0.1')
      await checkOutNew({ number: 677, name })
      assert.ok(existsSync(join(path, 'built')))
    } finally {
      removeWorktree(path)
    }
  })

  it("leaves the worktree for you when npm ci fails, so the agent isn't run where the checks can't be", async () => {
    const name = 'broken-packages'
    startBranch(name)
    pushPackage({
      name,
      version: '1.0.0',
      dependencies: { missing: '1.0.0' }
    })
    const path = join(config.solutionDir, `.worktrees/${frontendPath}-678`)

    try {
      await assert.rejects(
        checkOutNew({ number: 678, name }),
        (error) =>
          error instanceof WorktreeNeedsYou && /npm ci/.test(error.reason)
      )
    } finally {
      removeWorktree(path)
    }
  })

  it("checks out a repo that isn't a submodule in the workspace, though GitHub has no main for it", async () => {
    const name = 'no-main'
    const origin = join(repos.root, name)
    const repoPath = `${OTHER_REPOS_DIR}/${name}`
    git({
      cwd: repos.root,
      args: ['init', '--bare', '--initial-branch=develop', origin]
    })
    git({
      cwd: repos.pusher,
      args: ['push', origin, `HEAD:refs/heads/${name}`]
    })
    git({
      cwd: repos.root,
      args: ['clone', origin, join(config.workspaceDir, repoPath)]
    })

    const { path, headSha } = await checkOutBranch({
      pr: ownPr,
      repoPath,
      branch: name
    })

    assert.equal(path, repoPath)
    assert.equal(
      headSha,
      git({ cwd: repos.pusher, args: ['rev-parse', 'HEAD'] })
    )
  })
})
