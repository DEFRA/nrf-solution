import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, it } from 'node:test'

import { isWorktreeSettled } from '../src/workspace.js'
import { conflictFile, frontendPath } from './fixtures.js'
import { git } from './git.js'
import { checkOutOwn, ownBranch, ownPr, useOwnRepos } from './own-worktrees.js'

describe('isWorktreeSettled', () => {
  const { repos, pushFromElsewhere } = useOwnRepos()
  const isSettled = () =>
    isWorktreeSettled({
      pr: ownPr,
      repoPath: frontendPath,
      branch: ownBranch
    })

  it('is settled only while everything in the worktree is on GitHub', async () => {
    assert.equal(await isSettled(), true, 'no worktree')
    const { path } = await checkOutOwn()
    pushFromElsewhere('pushed from elsewhere\n')
    assert.equal(await isSettled(), true, 'behind GitHub')

    writeFileSync(join(path, conflictFile), 'fixed\n')
    assert.equal(await isSettled(), false, 'uncommitted')

    git({ cwd: path, args: ['commit', '-am', 'Fix'] })
    assert.equal(await isSettled(), false, 'not pushed')

    git({
      cwd: path,
      args: ['push', '--force', 'origin', `HEAD:${ownBranch}`]
    })
    assert.equal(await isSettled(), true, 'pushed')
  })

  it('is settled after a force-push, though it holds commits GitHub dropped', async () => {
    await checkOutOwn()
    git({ cwd: repos.pusher, args: ['fetch', 'origin'] })
    git({
      cwd: repos.pusher,
      args: ['reset', '--hard', `origin/${ownBranch}`]
    })
    git({ cwd: repos.pusher, args: ['commit', '--amend', '-m', 'Amended'] })
    git({ cwd: repos.pusher, args: ['push', '--force', 'origin', ownBranch] })

    assert.equal(await isSettled(), true)
  })

  it("isn't settled part way through an operation that changes no files", async () => {
    const { path } = await checkOutOwn()
    git({ cwd: path, args: ['bisect', 'start'] })

    assert.equal(git({ cwd: path, args: ['status', '--porcelain'] }), '')
    assert.equal(await isSettled(), false)
  })
})
