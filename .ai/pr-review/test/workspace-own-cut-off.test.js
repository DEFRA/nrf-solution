import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, it } from 'node:test'

import {
  checkOutBranch,
  clearIdleRunMarks,
  finishRun,
  setAsideCutOffRun
} from '../src/workspace.js'
import { frontendPath } from './fixtures.js'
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
  const { pushFromElsewhere } = useOwnRepos()

  // Leaves the worktree as a run that stopped part way would: checked out,
  // then changed, with no finishRun.
  const stopPartWay = async () => {
    const { path } = await checkOutOwn()
    writeFileSync(join(path, 'half-done.js'), 'half done\n')
    return path
  }

  afterEach(async () => {
    await setAsideCutOffRun(yourPr)
  })

  it("leaves its changes for you to carry on from or start again, saying which task's they are", async () => {
    await stopPartWay()

    await assert.rejects(checkOutOwn(), (error) => {
      assert.ok(
        needsYou(/last run to address comments left uncommitted changes/)(error)
      )
      assert.equal(error.interrupted, 'address comments')
      return true
    })
  })

  it('keeps its changes to carry on from', async () => {
    const path = await stopPartWay()

    const { resumed } = await checkOutOwn({ resume: true })

    assert.equal(resumed, true)
    assert.match(
      git({ cwd: path, args: ['status', '--porcelain'] }),
      /half-done\.js/
    )
  })

  it("won't carry on from a run that was doing something else", async () => {
    await stopPartWay()

    await assert.rejects(
      checkOutBranch({
        ...yourPr,
        branch: ownBranch,
        task: 'fix failed checks',
        resume: true
      }),
      needsYou(/can't be carried on from by a run to fix failed checks/)
    )
  })

  it("won't carry on once the branch has moved on GitHub", async () => {
    await stopPartWay()
    pushFromElsewhere('moved\n')

    await assert.rejects(
      checkOutOwn({ resume: true }),
      needsYou(/branch has moved/)
    )
  })

  it('sets its changes aside in a stash named for it, to start again', async () => {
    const path = await stopPartWay()

    const name = await setAsideCutOffRun(yourPr)
    const { resumed } = await checkOutOwn()

    assert.match(name, /^pr-review: address comments, stopped part way/)
    assert.equal(git({ cwd: path, args: ['status', '--porcelain'] }), '')
    assert.ok(git({ cwd: path, args: ['stash', 'list'] }).includes(name))
    assert.equal(resumed, undefined)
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

  it("treats changes made after a run finished as yours, not the bridge's", async () => {
    const { path } = await checkOutOwn()
    await finishRun(yourPr)
    writeFileSync(join(path, 'yours.js'), 'yours\n')

    await assert.rejects(checkOutOwn(), (error) => {
      assert.ok(needsYou(/^it has uncommitted changes$/)(error))
      assert.equal(error.interrupted, undefined)
      return true
    })
    assert.equal(await setAsideCutOffRun(yourPr), undefined)
    git({ cwd: path, args: ['clean', '-fd'] })
  })
})
