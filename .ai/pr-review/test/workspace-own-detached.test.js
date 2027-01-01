import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, it } from 'node:test'

import { config } from '../src/config.js'
import { pushBranch } from '../src/workspace.js'
import { git } from './git.js'
import {
  checkOutOwn,
  needsYou,
  ownBranch,
  ownWorktree,
  useOwnRepos
} from './own-worktrees.js'

describe('checkOutBranch on your own PRs, when you have the branch checked out', () => {
  const { repos, pushFromElsewhere } = useOwnRepos()

  it('detaches the worktree when your checkout has the branch, pushes to the branch by commit, and stays detached once you switch away', async () => {
    writeFileSync(
      join(repos.pusher, 'package.json'),
      JSON.stringify({ scripts: { 'git:pre-commit-hook': 'exit 0' } })
    )
    pushFromElsewhere('six\n')
    git({ cwd: repos.yours, args: ['fetch', 'origin'] })
    git({ cwd: repos.yours, args: ['checkout', ownBranch] })
    git({ cwd: repos.yours, args: ['reset', '--hard', `origin/${ownBranch}`] })
    const yourHead = git({ cwd: repos.yours, args: ['rev-parse', 'HEAD'] })

    try {
      const first = await checkOutOwn()
      git({
        cwd: repos.pusher,
        args: ['commit', '--allow-empty', '-m', 'Seven']
      })
      git({ cwd: repos.pusher, args: ['push', 'origin', ownBranch] })
      const { path, headSha } = await checkOutOwn()
      writeFileSync(join(path, 'new.js'), 'new\n')
      git({ cwd: path, args: ['add', '.'] })
      git({ cwd: path, args: ['commit', '-m', 'New'] })
      const pushed = await pushBranch({
        path,
        branch: ownBranch,
        startSha: headSha
      })

      assert.equal(first.path, join(config.solutionDir, ownWorktree))
      assert.equal(git({ cwd: path, args: ['branch', '--show-current'] }), '')
      assert.equal(
        headSha,
        git({ cwd: repos.pusher, args: ['rev-parse', 'HEAD'] })
      )
      assert.equal(
        git({
          cwd: repos.pusher,
          args: ['ls-remote', 'origin', ownBranch]
        }).split('\t')[0],
        pushed
      )
      assert.equal((await checkOutOwn()).headSha, pushed)
      assert.equal(
        git({ cwd: repos.yours, args: ['rev-parse', 'HEAD'] }),
        yourHead
      )

      git({ cwd: path, args: ['commit', '--allow-empty', '-m', 'Not pushed'] })
      git({
        cwd: repos.pusher,
        args: ['pull', '--ff-only', 'origin', ownBranch]
      })
      pushFromElsewhere('eight\n')
      const rebased = await checkOutOwn()
      assert.equal(rebased.localCommits, 1)
      assert.equal(git({ cwd: path, args: ['branch', '--show-current'] }), '')
      assert.equal(
        git({ cwd: path, args: ['rev-parse', 'HEAD~1'] }),
        rebased.githubSha
      )
      git({ cwd: path, args: ['reset', '--hard', `origin/${ownBranch}`] })
      git({ cwd: repos.yours, args: ['checkout', 'main'] })
      pushFromElsewhere('nine\n')
      const stillDetached = await checkOutOwn()
      assert.equal(git({ cwd: path, args: ['branch', '--show-current'] }), '')
      assert.equal(stillDetached.headSha, stillDetached.githubSha)
      assert.equal(
        stillDetached.headSha,
        git({ cwd: repos.pusher, args: ['rev-parse', 'HEAD'] })
      )
      git({ cwd: path, args: ['checkout', '-b', 'other'] })
      await assert.rejects(checkOutOwn(), needsYou(/on other, not feature/))
    } finally {
      git({ cwd: repos.yours, args: ['checkout', 'main'] })
      git({
        cwd: repos.yours,
        args: ['worktree', 'remove', '--force', ownWorktree]
      })
      git({
        cwd: repos.pusher,
        args: ['pull', '--ff-only', 'origin', ownBranch]
      })
    }
  })

  it('leaves a detached worktree part way through a bisect for you, though it looks clean', async () => {
    git({ cwd: repos.yours, args: ['checkout', ownBranch] })
    const { path, headSha } = await checkOutOwn()
    git({ cwd: path, args: ['bisect', 'start', headSha, 'origin/main'] })

    try {
      await assert.rejects(checkOutOwn(), needsYou(/bisect/))
    } finally {
      git({ cwd: path, args: ['bisect', 'reset'] })
      git({ cwd: repos.yours, args: ['checkout', 'main'] })
      git({ cwd: repos.yours, args: ['worktree', 'remove', '--force', path] })
    }
  })
})
