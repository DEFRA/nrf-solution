import assert from 'node:assert/strict'
import { existsSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, it } from 'node:test'

import { clearIdleRunMarks, finishRun } from '../src/workspace.js'
import { conflictFile, frontendPath } from './fixtures.js'
import { git } from './git.js'
import {
  checkOutOwn,
  needsYou,
  ownBranch,
  ownPr,
  useOwnRepos
} from './own-worktrees.js'

const yourPr = { pr: ownPr, repoPath: frontendPath }

describe("checkOutBranch on your own PRs: a run of the bridge's that stopped part way", () => {
  const { repos, pushFromElsewhere } = useOwnRepos()

  // Leaves the worktree as a run that stopped part way would: checked out,
  // then changed, with no finishRun.
  const stopPartWay = async () => {
    const { path } = await checkOutOwn()
    writeFileSync(join(path, 'half-done.js'), 'half done\n')
    writeFileSync(join(path, conflictFile), 'half changed\n')
    return path
  }

  it('sets its changes aside in a stash named for it, and starts again from the branch', async () => {
    const path = await stopPartWay()
    pushFromElsewhere('moved on\n')

    const { setAsideRun, headSha, githubSha } = await checkOutOwn()

    assert.match(setAsideRun, /^pr-review: address comments, stopped part way/)
    assert.equal(git({ cwd: path, args: ['status', '--porcelain'] }), '')
    assert.ok(git({ cwd: path, args: ['stash', 'list'] }).includes(setAsideRun))
    assert.equal(headSha, githubSha)
    await finishRun(yourPr)
  })

  it('aborts a merge of main it left part way', async () => {
    const { path } = await checkOutOwn()
    git({ cwd: repos.pusher, args: ['checkout', 'main'] })
    writeFileSync(join(repos.pusher, 'on-main.js'), 'on main\n')
    git({ cwd: repos.pusher, args: ['add', '.'] })
    git({ cwd: repos.pusher, args: ['commit', '-m', 'On main'] })
    git({ cwd: repos.pusher, args: ['push', 'origin', 'main'] })
    git({ cwd: repos.pusher, args: ['checkout', ownBranch] })
    git({ cwd: path, args: ['fetch', 'origin', 'main'] })
    git({ cwd: path, args: ['merge', '--no-ff', '--no-commit', 'origin/main'] })

    const { setAsideRun } = await checkOutOwn()

    assert.equal(setAsideRun, undefined)
    assert.equal(git({ cwd: path, args: ['status', '--porcelain'] }), '')
    assert.ok(!existsSync(join(path, 'on-main.js')))
    await finishRun(yourPr)
  })

  it('leaves the changes a run left when it failed for you, as you may be finishing them', async () => {
    const path = await stopPartWay()
    await finishRun(yourPr)

    await assert.rejects(
      checkOutOwn(),
      needsYou(/^it has uncommitted changes$/)
    )
    git({ cwd: path, args: ['checkout', '.'] })
    git({ cwd: path, args: ['clean', '-fd'] })
  })

  it('leaves a worktree alone once its run finished, as any changes since are yours', async () => {
    const { path } = await checkOutOwn()
    await finishRun(yourPr)
    writeFileSync(join(path, 'yours.js'), 'yours\n')

    await assert.rejects(
      checkOutOwn(),
      needsYou(/^it has uncommitted changes$/)
    )
    git({ cwd: path, args: ['clean', '-fd'] })
  })

  it("treats changes made after the bridge restarts as yours, once it's cleared the marks of runs that left nothing", async () => {
    const { path } = await checkOutOwn()
    await clearIdleRunMarks()
    writeFileSync(join(path, 'yours.js'), 'yours\n')

    await assert.rejects(
      checkOutOwn(),
      needsYou(/^it has uncommitted changes$/)
    )
    git({ cwd: path, args: ['clean', '-fd'] })
  })
})
