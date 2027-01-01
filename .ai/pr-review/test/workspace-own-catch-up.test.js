import assert from 'node:assert/strict'
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { dirname, join } from 'node:path'
import { describe, it } from 'node:test'

import { config } from '../src/config.js'
import {
  finishRun,
  pushBranch,
  removeClosedWorktrees,
  removeOwnWorktree
} from '../src/workspace.js'
import { conflictFile, frontendPath, frontendRepo } from './fixtures.js'
import { git } from './git.js'
import {
  checkOutOwn,
  needsYou,
  ownBranch,
  ownPr,
  ownWorktree,
  useOwnRepos
} from './own-worktrees.js'

describe('checkOutBranch on your own PRs: catching up with GitHub, and removeOwnWorktree', () => {
  const { repos, pushFromElsewhere } = useOwnRepos()

  it('adds a worktree detached at the branch the first time, so you can still switch to the branch, and brings it up to date after', async () => {
    const first = await checkOutOwn()
    pushFromElsewhere('three\n')
    const second = await checkOutOwn()

    assert.equal(first.path, join(config.solutionDir, ownWorktree))
    assert.equal(
      git({ cwd: first.path, args: ['branch', '--show-current'] }),
      ''
    )
    assert.equal(
      second.headSha,
      git({ cwd: repos.pusher, args: ['rev-parse', 'HEAD'] })
    )
    git({ cwd: repos.yours, args: ['checkout', ownBranch] })
    git({ cwd: repos.yours, args: ['checkout', 'main'] })
  })

  it('detaches a worktree made on the branch, so you can switch to the branch', async () => {
    const { path } = await checkOutOwn()
    git({
      cwd: path,
      args: ['checkout', '-B', ownBranch, `origin/${ownBranch}`]
    })

    await checkOutOwn()

    assert.equal(git({ cwd: path, args: ['branch', '--show-current'] }), '')
    git({ cwd: repos.yours, args: ['checkout', ownBranch] })
    git({ cwd: repos.yours, args: ['checkout', 'main'] })
  })

  it('leaves a worktree with uncommitted changes for you', async () => {
    const { path } = await checkOutOwn()
    await finishRun({ pr: ownPr, repoPath: frontendPath })
    writeFileSync(join(path, conflictFile), 'unfinished\n')

    await assert.rejects(checkOutOwn(), needsYou(/uncommitted/))
    await assert.rejects(
      pushBranch({ path, branch: ownBranch, startSha: 'unused' }),
      needsYou(/didn't commit/)
    )
    git({ cwd: path, args: ['checkout', '.'] })
  })

  it('rebases your commits not on GitHub onto its branch, to go out with the next push', async () => {
    const { path } = await checkOutOwn()
    writeFileSync(join(path, 'yours.js'), 'yours\n')
    git({ cwd: path, args: ['add', '.'] })
    git({ cwd: path, args: ['commit', '-m', 'Not pushed'] })
    pushFromElsewhere('rebased\n')

    const { headSha, githubSha, localCommits } = await checkOutOwn()

    assert.equal(
      githubSha,
      git({ cwd: repos.pusher, args: ['rev-parse', 'HEAD'] })
    )
    assert.equal(localCommits, 1)
    assert.equal(git({ cwd: path, args: ['rev-parse', 'HEAD~1'] }), githubSha)
    assert.equal(git({ cwd: path, args: ['rev-parse', 'HEAD'] }), headSha)
    assert.equal(
      git({ cwd: path, args: ['log', '-1', '--format=%s'] }),
      'Not pushed'
    )
    git({ cwd: path, args: ['reset', '--hard', `origin/${ownBranch}`] })
  })

  it('follows a force-push, rebasing only your commits, not the ones GitHub dropped', async () => {
    const { path } = await checkOutOwn()
    git({
      cwd: repos.pusher,
      args: ['commit', '--allow-empty', '-m', 'Dropped']
    })
    git({ cwd: repos.pusher, args: ['push', 'origin', ownBranch] })
    await checkOutOwn()
    git({ cwd: repos.pusher, args: ['reset', '--hard', 'HEAD~1'] })
    git({
      cwd: repos.pusher,
      args: ['commit', '--allow-empty', '-m', 'Replaced']
    })
    git({ cwd: repos.pusher, args: ['push', '--force', 'origin', ownBranch] })

    const untouched = await checkOutOwn()
    assert.equal(untouched.localCommits, 0)
    assert.equal(untouched.headSha, untouched.githubSha)

    git({
      cwd: repos.pusher,
      args: ['commit', '--allow-empty', '-m', 'Dropped too']
    })
    git({ cwd: repos.pusher, args: ['push', 'origin', ownBranch] })
    await checkOutOwn()
    git({ cwd: path, args: ['commit', '--allow-empty', '-m', 'Yours'] })
    git({ cwd: repos.pusher, args: ['reset', '--hard', 'HEAD~1'] })
    git({
      cwd: repos.pusher,
      args: ['commit', '--allow-empty', '-m', 'Replaced too']
    })
    git({ cwd: repos.pusher, args: ['push', '--force', 'origin', ownBranch] })

    const rebased = await checkOutOwn()
    assert.equal(rebased.localCommits, 1)
    assert.equal(
      git({
        cwd: path,
        args: ['log', '--format=%s', `origin/${ownBranch}..HEAD`]
      }),
      'Yours'
    )
    git({ cwd: path, args: ['reset', '--hard', `origin/${ownBranch}`] })
  })

  it('sets your commits not on GitHub aside when they conflict with its branch, and leaves them for you when they include a merge or come from main', async () => {
    const { path } = await checkOutOwn()
    writeFileSync(join(path, conflictFile), 'yours\n')
    git({ cwd: path, args: ['commit', '-am', 'Not pushed'] })
    pushFromElsewhere('theirs\n')
    const before = git({ cwd: path, args: ['rev-parse', 'HEAD'] })

    const caughtUp = await checkOutOwn()

    assert.equal(caughtUp.localCommits, 0)
    assert.equal(caughtUp.headSha, caughtUp.githubSha)
    assert.equal(caughtUp.setAside.commits, 1)
    assert.match(caughtUp.setAside.ref, /^refs\/pr-review\/set-aside\//)
    assert.equal(
      git({ cwd: path, args: ['rev-parse', caughtUp.setAside.ref] }),
      before
    )
    assert.equal(git({ cwd: path, args: ['status', '--porcelain'] }), '')

    git({ cwd: path, args: ['commit', '--allow-empty', '-m', 'Side'] })
    const side = git({ cwd: path, args: ['rev-parse', 'HEAD'] })
    git({ cwd: path, args: ['reset', '--hard', 'HEAD~1'] })
    git({ cwd: path, args: ['commit', '--allow-empty', '-m', 'After'] })
    git({ cwd: path, args: ['merge', '--no-ff', '--no-edit', side] })
    pushFromElsewhere('later\n')
    await assert.rejects(checkOutOwn(), needsYou(/including a merge/))
    git({ cwd: path, args: ['reset', '--hard', `origin/${ownBranch}`] })

    git({ cwd: repos.pusher, args: ['checkout', 'main'] })
    git({
      cwd: repos.pusher,
      args: ['commit', '--allow-empty', '-m', 'On main']
    })
    git({ cwd: repos.pusher, args: ['push', 'origin', 'main'] })
    git({ cwd: repos.pusher, args: ['checkout', ownBranch] })
    git({
      cwd: path,
      args: ['fetch', 'origin', 'main:refs/remotes/origin/main']
    })
    git({ cwd: path, args: ['reset', '--hard', 'origin/main'] })
    await assert.rejects(checkOutOwn(), needsYou(/some of them from main/))
    git({ cwd: path, args: ['reset', '--hard', `origin/${ownBranch}`] })
  })

  it('drops a merge of main not pushed, such as one a restart cut off, keeping it under a ref', async () => {
    const { path } = await checkOutOwn()
    git({ cwd: repos.pusher, args: ['checkout', 'main'] })
    git({
      cwd: repos.pusher,
      args: ['commit', '--allow-empty', '-m', 'Newer main']
    })
    git({ cwd: repos.pusher, args: ['push', 'origin', 'main'] })
    git({ cwd: repos.pusher, args: ['checkout', ownBranch] })
    git({
      cwd: path,
      args: ['fetch', 'origin', 'main:refs/remotes/origin/main']
    })
    git({ cwd: path, args: ['merge', '--no-ff', '--no-edit', 'origin/main'] })
    const merged = git({ cwd: path, args: ['rev-parse', 'HEAD'] })

    const caughtUp = await checkOutOwn()

    assert.equal(caughtUp.localCommits, 0)
    assert.equal(caughtUp.headSha, caughtUp.githubSha)
    assert.equal(caughtUp.setAside, undefined)
    assert.match(
      git({
        cwd: path,
        args: [
          'for-each-ref',
          '--format=%(objectname)',
          'refs/pr-review/set-aside/'
        ]
      }),
      new RegExp(merged)
    )
  })

  it("leaves a merge not pushed for you when git can't redo it exactly: a change of its own, or a branch other than main", async () => {
    const { path } = await checkOutOwn()
    const pushToMain = (message) => {
      git({ cwd: repos.pusher, args: ['checkout', 'main'] })
      git({
        cwd: repos.pusher,
        args: ['commit', '--allow-empty', '-m', message]
      })
      git({ cwd: repos.pusher, args: ['push', 'origin', 'main'] })
      git({ cwd: repos.pusher, args: ['checkout', ownBranch] })
      git({
        cwd: path,
        args: ['fetch', 'origin', 'main:refs/remotes/origin/main']
      })
    }

    pushToMain('Main again')
    git({
      cwd: path,
      args: ['merge', '--no-ff', '--no-commit', 'origin/main']
    })
    writeFileSync(join(path, 'yours.js'), 'yours\n')
    git({ cwd: path, args: ['add', '.'] })
    git({ cwd: path, args: ['commit', '--no-edit'] })
    await assert.rejects(checkOutOwn(), needsYou(/including a merge/))
    git({ cwd: path, args: ['reset', '--hard', `origin/${ownBranch}`] })

    git({ cwd: repos.pusher, args: ['checkout', '-b', 'other-pr', 'main'] })
    git({
      cwd: repos.pusher,
      args: ['commit', '--allow-empty', '-m', 'Other PR']
    })
    git({ cwd: repos.pusher, args: ['push', 'origin', 'other-pr'] })
    git({ cwd: repos.pusher, args: ['checkout', ownBranch] })
    git({
      cwd: path,
      args: ['fetch', 'origin', 'other-pr:refs/remotes/origin/other-pr']
    })
    git({
      cwd: path,
      args: ['merge', '--no-ff', '--no-edit', 'origin/other-pr']
    })
    await assert.rejects(checkOutOwn(), needsYou(/including a merge/))
    git({ cwd: path, args: ['reset', '--hard', `origin/${ownBranch}`] })
  })

  it("keeps a closed PR's worktree with work not on GitHub, and removes it once clean", async () => {
    const { path } = await checkOutOwn()
    writeFileSync(join(path, conflictFile), 'unfinished\n')

    assert.match(
      await removeOwnWorktree({ pr: ownPr, repoPath: frontendPath }),
      /work not on GitHub/
    )
    git({ cwd: path, args: ['checkout', '.'] })
    const exclude = git({
      cwd: path,
      args: [
        'rev-parse',
        '--path-format=absolute',
        '--git-path',
        'info/exclude'
      ]
    })
    mkdirSync(dirname(exclude), { recursive: true })
    appendFileSync(exclude, '.env\n')
    writeFileSync(join(path, '.env'), 'SECRET=1\n')
    assert.match(
      await removeOwnWorktree({ pr: ownPr, repoPath: frontendPath }),
      /\.env file/
    )
    rmSync(join(path, '.env'))
    assert.equal(
      await removeOwnWorktree({ pr: ownPr, repoPath: frontendPath }),
      undefined
    )
    assert.equal(existsSync(path), false)
  })

  it("removes the worktrees of closed PRs it finds, keeping open PRs' and folders it didn't name", async () => {
    const { path } = await checkOutOwn()
    const yours = join(
      config.solutionDir,
      '.worktrees',
      `${frontendPath}-notes`
    )
    mkdirSync(yours, { recursive: true })
    const asked = []
    const sweep = (closed) =>
      removeClosedWorktrees({
        repoPaths: new Map([[frontendRepo, frontendPath]]),
        isClosed: async (pr) => {
          asked.push(pr)
          return closed
        }
      })

    try {
      assert.deepEqual(await sweep(false), { removed: [], kept: [] })
      assert.equal(existsSync(path), true)

      assert.deepEqual(await sweep(true), { removed: [ownWorktree], kept: [] })
      assert.equal(existsSync(path), false)
      assert.equal(existsSync(yours), true)
      assert.deepEqual(asked, [
        { repo: frontendRepo, number: ownPr.number },
        { repo: frontendRepo, number: ownPr.number }
      ])
    } finally {
      rmSync(yours, { recursive: true, force: true })
    }
  })
})
