import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, it } from 'node:test'

import { mergeBase, pushBranch } from '../src/workspace.js'
import { git } from './git.js'
import {
  checkOutOwn,
  needsYou,
  ownBranch,
  useOwnRepos
} from './own-worktrees.js'

describe('pushBranch from your own PRs worktrees', () => {
  const { repos, pushFromElsewhere } = useOwnRepos()

  it('runs your pre-push hook, and leaves the worktree for you when it fails', async () => {
    const { path, headSha } = await checkOutOwn()
    writeFileSync(join(path, 'new.js'), 'new\n')
    git({ cwd: path, args: ['add', '.'] })
    git({ cwd: path, args: ['commit', '-m', 'New'] })
    const hooks = join(repos.root, 'hooks')
    mkdirSync(hooks, { recursive: true })
    writeFileSync(join(hooks, 'pre-push'), '#!/bin/sh\nexit 1\n', {
      mode: 0o755
    })
    git({ cwd: repos.yours, args: ['config', 'core.hooksPath', hooks] })

    try {
      await assert.rejects(
        pushBranch({ path, branch: ownBranch, startSha: headSha }),
        needsYou(/pre-push hook/)
      )
    } finally {
      git({ cwd: repos.yours, args: ['config', '--unset', 'core.hooksPath'] })
      git({ cwd: repos.yours, args: ['worktree', 'remove', '--force', path] })
      git({
        cwd: repos.yours,
        args: ['branch', '-f', ownBranch, `origin/${ownBranch}`]
      })
    }
  })

  it("pushes a merge of main's script changes, but not scripts added, changed or removed on top", async () => {
    const scripts = { dev: 'node .', 'git:pre-commit-hook': 'exit 0' }
    const commitScripts = ({ cwd, changed }) => {
      writeFileSync(
        join(cwd, 'package.json'),
        JSON.stringify({ scripts: changed })
      )
      git({ cwd, args: ['commit', '-am', 'Scripts'] })
    }
    git({ cwd: repos.pusher, args: ['checkout', 'main'] })
    writeFileSync(join(repos.pusher, 'package.json'), '{}')
    git({ cwd: repos.pusher, args: ['add', '.'] })
    commitScripts({ cwd: repos.pusher, changed: scripts })
    git({ cwd: repos.pusher, args: ['push', 'origin', 'main'] })
    git({ cwd: repos.pusher, args: ['checkout', ownBranch] })
    const { path, headSha } = await checkOutOwn()
    const { baseSha } = await mergeBase({ path, base: 'main' })
    const merged = git({ cwd: path, args: ['rev-parse', 'HEAD'] })
    const push = () =>
      pushBranch({ path, branch: ownBranch, startSha: headSha, baseSha })
    const refusesOnTop = async (changed) => {
      commitScripts({ cwd: path, changed })
      await assert.rejects(push(), needsYou(/change package.json's scripts/))
      git({ cwd: path, args: ['reset', '--hard', merged] })
    }

    try {
      await assert.rejects(
        pushBranch({ path, branch: ownBranch, startSha: headSha }),
        needsYou(/change package.json's scripts/)
      )
      await refusesOnTop({ ...scripts, extra: 'node x' })
      await refusesOnTop({ ...scripts, dev: 'node x' })
      await refusesOnTop({ dev: scripts.dev })
      writeFileSync(join(path, '.npmrc'), 'script-shell=/usr/bin/true\n')
      git({ cwd: path, args: ['add', '.'] })
      git({ cwd: path, args: ['commit', '-m', 'Runner'] })
      await assert.rejects(push(), needsYou(/\.npmrc/))
      git({ cwd: path, args: ['reset', '--hard', merged] })
      assert.equal(await push(), merged)
    } finally {
      git({
        cwd: repos.pusher,
        args: ['pull', '--ff-only', 'origin', ownBranch]
      })
    }
  })

  it("refuses to push when the repo's pre-commit checks make commits", async () => {
    writeFileSync(
      join(repos.pusher, 'package.json'),
      JSON.stringify({
        scripts: {
          'git:pre-commit-hook': 'git commit --allow-empty -m Sneaked'
        }
      })
    )
    git({ cwd: repos.pusher, args: ['add', '.'] })
    pushFromElsewhere('five\n')
    const { path, headSha } = await checkOutOwn()
    try {
      writeFileSync(join(path, 'new.js'), 'new\n')
      git({ cwd: path, args: ['add', '.'] })
      git({ cwd: path, args: ['commit', '-m', 'New'] })
      await assert.rejects(
        pushBranch({ path, branch: ownBranch, startSha: headSha }),
        needsYou(/checks made commits/)
      )
    } finally {
      git({ cwd: repos.yours, args: ['worktree', 'remove', '--force', path] })
      git({
        cwd: repos.yours,
        args: ['branch', '-f', ownBranch, `origin/${ownBranch}`]
      })
    }
  })

  it("refuses to push commits that change the scripts, or fail the repo's pre-commit checks", async () => {
    const failingChecks = JSON.stringify({
      scripts: { 'git:pre-commit-hook': 'exit 1' }
    })
    const { path, headSha } = await checkOutOwn()
    try {
      writeFileSync(join(path, 'package.json'), failingChecks)
      git({ cwd: path, args: ['add', '.'] })
      git({ cwd: path, args: ['commit', '-m', 'Scripts'] })
      await assert.rejects(
        pushBranch({ path, branch: ownBranch, startSha: headSha }),
        needsYou(/change package.json's scripts/)
      )

      git({ cwd: path, args: ['reset', '--hard', `origin/${ownBranch}`] })
      writeFileSync(join(repos.pusher, 'package.json'), failingChecks)
      git({ cwd: repos.pusher, args: ['add', '.'] })
      pushFromElsewhere('four\n')
      const current = await checkOutOwn()
      writeFileSync(join(path, 'new.js'), 'new\n')
      git({ cwd: path, args: ['add', '.'] })
      git({ cwd: path, args: ['commit', '-m', 'New'] })
      await assert.rejects(
        pushBranch({ path, branch: ownBranch, startSha: current.headSha }),
        needsYou(/pre-commit checks fail/)
      )
    } finally {
      git({ cwd: repos.yours, args: ['worktree', 'remove', '--force', path] })
      git({
        cwd: repos.yours,
        args: ['branch', '-f', ownBranch, `origin/${ownBranch}`]
      })
    }
  })
})
