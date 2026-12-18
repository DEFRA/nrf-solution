import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, describe, it } from 'node:test'

import { config } from '../src/config.js'
import {
  WorktreeNeedsYou,
  checkOutBranch,
  conflictMarkers,
  isAsMerged,
  mergeBase,
  parseSubmodules,
  pushBranch,
  removeOwnWorktree
} from '../src/workspace.js'
import {
  conflictFile,
  frontendPath,
  frontendRepo,
  pullRequest,
  pythonRepoPath
} from './fixtures.js'

describe('parseSubmodules', () => {
  it('maps each repo name to its submodule path', () => {
    const gitmodules = [
      '[submodule "frontend"]',
      '\tpath = frontend',
      '\turl = git@github.com:DEFRA/nrf-frontend.git',
      '[submodule "impact-assessor"]',
      '\tpath = impact-assessor',
      '\turl = git@github.com:DEFRA/nrf-impact-assessor.git',
      ''
    ].join('\n')

    assert.deepEqual(
      parseSubmodules(gitmodules),
      new Map([
        [frontendRepo, frontendPath],
        ['nrf-impact-assessor', pythonRepoPath]
      ])
    )
  })
})

describe('mergeBase and conflictMarkers', () => {
  let root
  let original
  const sh = ({ cwd, args }) =>
    execFileSync('git', args, { cwd, stdio: 'pipe' })
  const write = ({ dir, text }) => writeFileSync(join(dir, conflictFile), text)

  before(() => {
    original = config.workspaceDir
    root = mkdtempSync(join(tmpdir(), 'merge-'))
    const origin = join(root, 'origin')
    sh({
      cwd: root,
      args: ['init', '--bare', '--initial-branch=main', origin]
    })
    const repo = join(root, 'workspace', frontendPath)
    sh({ cwd: root, args: ['clone', origin, repo] })
    sh({ cwd: repo, args: ['config', 'user.name', 'Test'] })
    sh({ cwd: repo, args: ['config', 'user.email', 'test@example.com'] })
    write({ dir: repo, text: 'one\n' })
    sh({ cwd: repo, args: ['add', '.'] })
    sh({ cwd: repo, args: ['commit', '-m', 'Start'] })
    sh({ cwd: repo, args: ['push', 'origin', 'main'] })
    config.workspaceDir = join(root, 'workspace')
  })

  after(() => {
    config.workspaceDir = original
    rmSync(root, { recursive: true, force: true })
  })

  const branchFrom = ({ name, text }) => {
    const repo = join(root, 'workspace', frontendPath)
    sh({ cwd: repo, args: ['checkout', '-B', name, 'origin/main'] })
    write({ dir: repo, text })
    sh({ cwd: repo, args: ['commit', '-am', name] })
    return repo
  }

  const advanceMain = (text) => {
    const repo = branchFrom({ name: 'main', text })
    sh({ cwd: repo, args: ['push', 'origin', 'main'] })
  }

  it('merges a branch with no conflicts cleanly', async () => {
    const repo = join(root, 'workspace', frontendPath)
    sh({ cwd: repo, args: ['checkout', '-B', 'clean', 'origin/main'] })
    writeFileSync(join(repo, 'b.js'), 'b\n')
    sh({ cwd: repo, args: ['add', '.'] })
    sh({ cwd: repo, args: ['commit', '-m', 'clean'] })
    advanceMain('two\n')
    sh({ cwd: repo, args: ['checkout', 'clean'] })

    assert.deepEqual(
      (await mergeBase({ path: frontendPath, base: 'main' })).conflicts,
      []
    )
    assert.deepEqual(await conflictMarkers({ path: frontendPath }), [])
  })

  it('leaves a conflicting merge in progress and lists the files', async () => {
    const repo = branchFrom({ name: 'conflicting', text: 'branch\n' })
    advanceMain('main\n')
    sh({ cwd: repo, args: ['checkout', 'conflicting'] })

    assert.deepEqual(
      (await mergeBase({ path: frontendPath, base: 'main' })).conflicts,
      [conflictFile]
    )
    sh({ cwd: repo, args: ['commit', '-am', 'Merge with markers left in'] })
    assert.deepEqual(await conflictMarkers({ path: frontendPath }), [
      'a.js:1',
      'a.js:5'
    ])
  })
})

describe('isAsMerged', () => {
  const name = 'script dev'
  // The script at the start commit, where the branch and main parted, on
  // main and at the head; undefined where there's none.
  const merge = ([start, parted, onMain, head]) =>
    isAsMerged({
      name,
      ...Object.fromEntries(
        [
          ['ours', start],
          ['common', parted],
          ['theirs', onMain],
          ['after', head]
        ].map(([key, value]) => [
          key,
          new Map(value === undefined ? [] : [[name, value]])
        ])
      )
    })

  it('allows what merging alone makes: the change on main, or on the branch', () => {
    assert.equal(merge(['a', 'a', 'b', 'b']), true)
    assert.equal(merge(['b', 'a', 'a', 'b']), true)
    assert.equal(merge([undefined, undefined, 'b', 'b']), true)
  })

  it('refuses anything else, or one changed on both sides', () => {
    assert.equal(merge(['a', 'a', 'b', 'a']), false)
    assert.equal(merge([undefined, undefined, 'b', undefined]), false)
    assert.equal(merge(['a', 'a', 'a', 'c']), false)
    assert.equal(merge(['b', 'a', 'c', 'b']), false)
    assert.equal(merge(['b', 'a', 'c', 'c']), false)
  })
})

describe('checkOutBranch and removeOwnWorktree, on your own PRs', () => {
  let root
  let originals
  let yours
  let pusher
  const sh = ({ cwd, args }) =>
    execFileSync('git', args, { cwd, stdio: 'pipe' }).toString().trim()
  const identify = (repo) => {
    sh({ cwd: repo, args: ['config', 'user.name', 'Test'] })
    sh({ cwd: repo, args: ['config', 'user.email', 'test@example.com'] })
  }
  const pr = { ...pullRequest, number: 675 }
  const branch = 'feature'
  const worktree = `.worktrees/${frontendPath}-${pr.number}`
  const checkOut = () => checkOutBranch({ pr, repoPath: frontendPath, branch })
  const pushFromElsewhere = (text) => {
    writeFileSync(join(pusher, conflictFile), text)
    sh({ cwd: pusher, args: ['commit', '-am', text] })
    sh({ cwd: pusher, args: ['push', 'origin', branch] })
  }
  const needsYou = (reason) => (error) =>
    error instanceof WorktreeNeedsYou &&
    error.worktree === worktree &&
    reason.test(error.reason)

  before(() => {
    originals = { ...config }
    root = mkdtempSync(join(tmpdir(), 'own-'))
    const origin = join(root, 'origin')
    sh({
      cwd: root,
      args: ['init', '--bare', '--initial-branch=main', origin]
    })
    pusher = join(root, 'pusher')
    sh({ cwd: root, args: ['clone', origin, pusher] })
    identify(pusher)
    writeFileSync(join(pusher, conflictFile), 'one\n')
    sh({ cwd: pusher, args: ['add', '.'] })
    sh({ cwd: pusher, args: ['commit', '-m', 'Start'] })
    sh({ cwd: pusher, args: ['push', 'origin', 'main'] })
    sh({ cwd: pusher, args: ['checkout', '-b', branch] })
    pushFromElsewhere('two\n')
    config.workspaceDir = join(root, 'workspace')
    sh({ cwd: root, args: ['clone', origin, config.workspaceDir] })
    config.solutionDir = join(root, 'solution')
    sh({ cwd: root, args: ['init', config.solutionDir] })
    // As a submodule, since git then lists your checkout by its git folder
    sh({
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
    yours = join(config.solutionDir, frontendPath)
    identify(yours)
  })

  after(() => {
    Object.assign(config, originals)
    rmSync(root, { recursive: true, force: true })
  })

  it('adds a worktree on the branch the first time, and brings it up to date after', async () => {
    const first = await checkOut()
    pushFromElsewhere('three\n')
    const second = await checkOut()

    assert.equal(first.path, join(config.solutionDir, worktree))
    assert.equal(
      sh({ cwd: first.path, args: ['branch', '--show-current'] }),
      branch
    )
    assert.equal(
      second.headSha,
      sh({ cwd: pusher, args: ['rev-parse', 'HEAD'] })
    )
  })

  it('leaves a worktree with uncommitted changes for you', async () => {
    const { path } = await checkOut()
    writeFileSync(join(path, conflictFile), 'unfinished\n')

    await assert.rejects(checkOut(), needsYou(/uncommitted/))
    await assert.rejects(
      pushBranch({ path, branch, startSha: 'unused' }),
      needsYou(/didn't commit/)
    )
    sh({ cwd: path, args: ['checkout', '.'] })
  })

  it('rebases your commits not on GitHub onto its branch, to go out with the next push', async () => {
    const { path } = await checkOut()
    writeFileSync(join(path, 'yours.js'), 'yours\n')
    sh({ cwd: path, args: ['add', '.'] })
    sh({ cwd: path, args: ['commit', '-m', 'Not pushed'] })
    pushFromElsewhere('rebased\n')

    const { headSha, githubSha, localCommits } = await checkOut()

    assert.equal(githubSha, sh({ cwd: pusher, args: ['rev-parse', 'HEAD'] }))
    assert.equal(localCommits, 1)
    assert.equal(sh({ cwd: path, args: ['rev-parse', 'HEAD~1'] }), githubSha)
    assert.equal(sh({ cwd: path, args: ['rev-parse', 'HEAD'] }), headSha)
    assert.equal(
      sh({ cwd: path, args: ['log', '-1', '--format=%s'] }),
      'Not pushed'
    )
    sh({ cwd: path, args: ['reset', '--hard', `origin/${branch}`] })
  })

  it('follows a force-push, rebasing only your commits, not the ones GitHub dropped', async () => {
    const { path } = await checkOut()
    sh({ cwd: pusher, args: ['commit', '--allow-empty', '-m', 'Dropped'] })
    sh({ cwd: pusher, args: ['push', 'origin', branch] })
    await checkOut()
    sh({ cwd: pusher, args: ['reset', '--hard', 'HEAD~1'] })
    sh({ cwd: pusher, args: ['commit', '--allow-empty', '-m', 'Replaced'] })
    sh({ cwd: pusher, args: ['push', '--force', 'origin', branch] })

    const untouched = await checkOut()
    assert.equal(untouched.localCommits, 0)
    assert.equal(untouched.headSha, untouched.githubSha)

    sh({ cwd: pusher, args: ['commit', '--allow-empty', '-m', 'Dropped too'] })
    sh({ cwd: pusher, args: ['push', 'origin', branch] })
    await checkOut()
    sh({ cwd: path, args: ['commit', '--allow-empty', '-m', 'Yours'] })
    sh({ cwd: pusher, args: ['reset', '--hard', 'HEAD~1'] })
    sh({ cwd: pusher, args: ['commit', '--allow-empty', '-m', 'Replaced too'] })
    sh({ cwd: pusher, args: ['push', '--force', 'origin', branch] })

    const rebased = await checkOut()
    assert.equal(rebased.localCommits, 1)
    assert.equal(
      sh({ cwd: path, args: ['log', '--format=%s', `origin/${branch}..HEAD`] }),
      'Yours'
    )
    sh({ cwd: path, args: ['reset', '--hard', `origin/${branch}`] })
  })

  it('leaves your commits not on GitHub for you when they conflict with its branch, include a merge, or come from main', async () => {
    const { path } = await checkOut()
    writeFileSync(join(path, conflictFile), 'yours\n')
    sh({ cwd: path, args: ['commit', '-am', 'Not pushed'] })
    pushFromElsewhere('theirs\n')
    const before = sh({ cwd: path, args: ['rev-parse', 'HEAD'] })

    await assert.rejects(
      checkOut(),
      needsYou(/its 1 commit not on GitHub don't rebase cleanly/)
    )
    assert.equal(sh({ cwd: path, args: ['rev-parse', 'HEAD'] }), before)
    assert.equal(sh({ cwd: path, args: ['status', '--porcelain'] }), '')

    sh({
      cwd: path,
      args: ['merge', '-X', 'theirs', '--no-edit', `origin/${branch}`]
    })
    sh({ cwd: path, args: ['commit', '--allow-empty', '-m', 'After'] })
    pushFromElsewhere('later\n')
    await assert.rejects(checkOut(), needsYou(/including a merge/))
    sh({ cwd: path, args: ['reset', '--hard', `origin/${branch}`] })

    sh({ cwd: pusher, args: ['checkout', 'main'] })
    sh({ cwd: pusher, args: ['commit', '--allow-empty', '-m', 'On main'] })
    sh({ cwd: pusher, args: ['push', 'origin', 'main'] })
    sh({ cwd: pusher, args: ['checkout', branch] })
    sh({
      cwd: path,
      args: ['fetch', 'origin', 'main:refs/remotes/origin/main']
    })
    sh({ cwd: path, args: ['reset', '--hard', 'origin/main'] })
    await assert.rejects(checkOut(), needsYou(/some of them from main/))
    sh({ cwd: path, args: ['reset', '--hard', `origin/${branch}`] })
  })

  it("keeps a closed PR's worktree with work not on GitHub, and removes it once clean", async () => {
    const { path } = await checkOut()
    writeFileSync(join(path, conflictFile), 'unfinished\n')

    assert.match(
      await removeOwnWorktree({ pr, repoPath: frontendPath }),
      /work not on GitHub/
    )
    sh({ cwd: path, args: ['checkout', '.'] })
    assert.equal(
      await removeOwnWorktree({ pr, repoPath: frontendPath }),
      undefined
    )
    assert.equal(existsSync(path), false)
  })

  it('runs your pre-push hook, and leaves the worktree for you when it fails', async () => {
    const { path, headSha } = await checkOut()
    writeFileSync(join(path, 'new.js'), 'new\n')
    sh({ cwd: path, args: ['add', '.'] })
    sh({ cwd: path, args: ['commit', '-m', 'New'] })
    const hooks = join(root, 'hooks')
    mkdirSync(hooks, { recursive: true })
    writeFileSync(join(hooks, 'pre-push'), '#!/bin/sh\nexit 1\n', {
      mode: 0o755
    })
    sh({ cwd: yours, args: ['config', 'core.hooksPath', hooks] })

    try {
      await assert.rejects(
        pushBranch({ path, branch, startSha: headSha }),
        needsYou(/pre-push hook/)
      )
    } finally {
      sh({ cwd: yours, args: ['config', '--unset', 'core.hooksPath'] })
      sh({ cwd: yours, args: ['worktree', 'remove', '--force', path] })
      sh({ cwd: yours, args: ['branch', '-f', branch, `origin/${branch}`] })
    }
  })

  it("pushes a merge of main's script changes, but not scripts added, changed or removed on top", async () => {
    const scripts = { dev: 'node .', 'git:pre-commit-hook': 'exit 0' }
    const commitScripts = ({ cwd, changed }) => {
      writeFileSync(
        join(cwd, 'package.json'),
        JSON.stringify({ scripts: changed })
      )
      sh({ cwd, args: ['commit', '-am', 'Scripts'] })
    }
    sh({ cwd: pusher, args: ['checkout', 'main'] })
    writeFileSync(join(pusher, 'package.json'), '{}')
    sh({ cwd: pusher, args: ['add', '.'] })
    commitScripts({ cwd: pusher, changed: scripts })
    sh({ cwd: pusher, args: ['push', 'origin', 'main'] })
    sh({ cwd: pusher, args: ['checkout', branch] })
    const { path, headSha } = await checkOut()
    const { baseSha } = await mergeBase({ path, base: 'main' })
    const merged = sh({ cwd: path, args: ['rev-parse', 'HEAD'] })
    const push = () => pushBranch({ path, branch, startSha: headSha, baseSha })
    const refusesOnTop = async (changed) => {
      commitScripts({ cwd: path, changed })
      await assert.rejects(push(), needsYou(/change package.json's scripts/))
      sh({ cwd: path, args: ['reset', '--hard', merged] })
    }

    try {
      await assert.rejects(
        pushBranch({ path, branch, startSha: headSha }),
        needsYou(/change package.json's scripts/)
      )
      await refusesOnTop({ ...scripts, extra: 'node x' })
      await refusesOnTop({ ...scripts, dev: 'node x' })
      await refusesOnTop({ dev: scripts.dev })
      writeFileSync(join(path, '.npmrc'), 'script-shell=/usr/bin/true\n')
      sh({ cwd: path, args: ['add', '.'] })
      sh({ cwd: path, args: ['commit', '-m', 'Runner'] })
      await assert.rejects(push(), needsYou(/\.npmrc/))
      sh({ cwd: path, args: ['reset', '--hard', merged] })
      assert.equal(await push(), merged)
    } finally {
      sh({ cwd: pusher, args: ['pull', '--ff-only', 'origin', branch] })
    }
  })

  it("refuses to push when the repo's pre-commit checks make commits", async () => {
    writeFileSync(
      join(pusher, 'package.json'),
      JSON.stringify({
        scripts: {
          'git:pre-commit-hook': 'git commit --allow-empty -m Sneaked'
        }
      })
    )
    sh({ cwd: pusher, args: ['add', '.'] })
    pushFromElsewhere('five\n')
    const { path, headSha } = await checkOut()
    try {
      writeFileSync(join(path, 'new.js'), 'new\n')
      sh({ cwd: path, args: ['add', '.'] })
      sh({ cwd: path, args: ['commit', '-m', 'New'] })
      await assert.rejects(
        pushBranch({ path, branch, startSha: headSha }),
        needsYou(/checks made commits/)
      )
    } finally {
      sh({ cwd: yours, args: ['worktree', 'remove', '--force', path] })
      sh({ cwd: yours, args: ['branch', '-f', branch, `origin/${branch}`] })
    }
  })

  it("refuses to push commits that change the scripts, or fail the repo's pre-commit checks", async () => {
    const failingChecks = JSON.stringify({
      scripts: { 'git:pre-commit-hook': 'exit 1' }
    })
    const { path, headSha } = await checkOut()
    try {
      writeFileSync(join(path, 'package.json'), failingChecks)
      sh({ cwd: path, args: ['add', '.'] })
      sh({ cwd: path, args: ['commit', '-m', 'Scripts'] })
      await assert.rejects(
        pushBranch({ path, branch, startSha: headSha }),
        needsYou(/change package.json's scripts/)
      )

      sh({ cwd: path, args: ['reset', '--hard', `origin/${branch}`] })
      writeFileSync(join(pusher, 'package.json'), failingChecks)
      sh({ cwd: pusher, args: ['add', '.'] })
      pushFromElsewhere('four\n')
      const current = await checkOut()
      writeFileSync(join(path, 'new.js'), 'new\n')
      sh({ cwd: path, args: ['add', '.'] })
      sh({ cwd: path, args: ['commit', '-m', 'New'] })
      await assert.rejects(
        pushBranch({ path, branch, startSha: current.headSha }),
        needsYou(/pre-commit checks fail/)
      )
    } finally {
      sh({ cwd: yours, args: ['worktree', 'remove', '--force', path] })
      sh({ cwd: yours, args: ['branch', '-f', branch, `origin/${branch}`] })
    }
  })

  it('detaches the worktree when your checkout has the branch, pushes to the branch by commit, and stays detached once you switch away', async () => {
    writeFileSync(
      join(pusher, 'package.json'),
      JSON.stringify({ scripts: { 'git:pre-commit-hook': 'exit 0' } })
    )
    pushFromElsewhere('six\n')
    sh({ cwd: yours, args: ['fetch', 'origin'] })
    sh({ cwd: yours, args: ['checkout', branch] })
    sh({ cwd: yours, args: ['reset', '--hard', `origin/${branch}`] })
    const yourHead = sh({ cwd: yours, args: ['rev-parse', 'HEAD'] })

    try {
      const first = await checkOut()
      sh({ cwd: pusher, args: ['commit', '--allow-empty', '-m', 'Seven'] })
      sh({ cwd: pusher, args: ['push', 'origin', branch] })
      const { path, headSha } = await checkOut()
      writeFileSync(join(path, 'new.js'), 'new\n')
      sh({ cwd: path, args: ['add', '.'] })
      sh({ cwd: path, args: ['commit', '-m', 'New'] })
      const pushed = await pushBranch({ path, branch, startSha: headSha })

      assert.equal(first.path, join(config.solutionDir, worktree))
      assert.equal(sh({ cwd: path, args: ['branch', '--show-current'] }), '')
      assert.equal(headSha, sh({ cwd: pusher, args: ['rev-parse', 'HEAD'] }))
      assert.equal(
        sh({ cwd: pusher, args: ['ls-remote', 'origin', branch] }).split(
          '\t'
        )[0],
        pushed
      )
      assert.equal((await checkOut()).headSha, pushed)
      assert.equal(sh({ cwd: yours, args: ['rev-parse', 'HEAD'] }), yourHead)

      sh({ cwd: path, args: ['commit', '--allow-empty', '-m', 'Not pushed'] })
      sh({ cwd: pusher, args: ['pull', '--ff-only', 'origin', branch] })
      pushFromElsewhere('eight\n')
      const rebased = await checkOut()
      assert.equal(rebased.localCommits, 1)
      assert.equal(sh({ cwd: path, args: ['branch', '--show-current'] }), '')
      assert.equal(
        sh({ cwd: path, args: ['rev-parse', 'HEAD~1'] }),
        rebased.githubSha
      )
      sh({ cwd: path, args: ['reset', '--hard', `origin/${branch}`] })
      sh({ cwd: yours, args: ['checkout', 'main'] })
      pushFromElsewhere('nine\n')
      const stillDetached = await checkOut()
      assert.equal(sh({ cwd: path, args: ['branch', '--show-current'] }), '')
      assert.equal(stillDetached.headSha, stillDetached.githubSha)
      assert.equal(
        stillDetached.headSha,
        sh({ cwd: pusher, args: ['rev-parse', 'HEAD'] })
      )
      sh({ cwd: path, args: ['checkout', '-b', 'other'] })
      await assert.rejects(checkOut(), needsYou(/on other, not feature/))
    } finally {
      sh({ cwd: yours, args: ['checkout', 'main'] })
      sh({ cwd: yours, args: ['worktree', 'remove', '--force', worktree] })
      sh({ cwd: pusher, args: ['pull', '--ff-only', 'origin', branch] })
    }
  })

  it('leaves a detached worktree part way through a bisect for you, though it looks clean', async () => {
    sh({ cwd: yours, args: ['checkout', branch] })
    const { path, headSha } = await checkOut()
    sh({ cwd: path, args: ['bisect', 'start', headSha, 'origin/main'] })

    try {
      await assert.rejects(checkOut(), needsYou(/bisect/))
    } finally {
      sh({ cwd: path, args: ['bisect', 'reset'] })
      sh({ cwd: yours, args: ['checkout', 'main'] })
      sh({ cwd: yours, args: ['worktree', 'remove', '--force', path] })
    }
  })

  describe('on a branch of its own', () => {
    const startBranch = (name) => {
      sh({ cwd: pusher, args: ['checkout', '-b', name, 'origin/main'] })
    }
    const checkOutOwn = ({ number, name }) =>
      checkOutBranch({
        pr: { ...pr, number },
        repoPath: frontendPath,
        branch: name
      })
    const removeWorktree = (path) => {
      sh({ cwd: yours, args: ['worktree', 'remove', '--force', path] })
      sh({ cwd: pusher, args: ['checkout', branch] })
    }
    /**
     * Commits and pushes a package.json and a package-lock.json that holds
     * only the package itself, so npm ci needs no network.
     * @param {{ name: string, version: string, scripts?: Record<string, string>, dependencies?: Record<string, string> }} pkg - The branch, also the package's name, its version, and any scripts and dependencies (which the lock leaves out)
     */
    const pushPackage = ({ name, version, scripts, dependencies }) => {
      writeFileSync(
        join(pusher, 'package.json'),
        JSON.stringify({ name, version, scripts, dependencies })
      )
      writeFileSync(
        join(pusher, 'package-lock.json'),
        JSON.stringify({
          name,
          version,
          lockfileVersion: 3,
          requires: true,
          packages: { '': { name, version } }
        })
      )
      sh({ cwd: pusher, args: ['add', '.'] })
      sh({ cwd: pusher, args: ['commit', '-m', version] })
      sh({ cwd: pusher, args: ['push', 'origin', name] })
    }

    it("starts a new worktree at GitHub's branch when your local branch is from before a force-push", async () => {
      const name = 'rebased'
      startBranch(name)
      writeFileSync(join(pusher, conflictFile), 'before\n')
      sh({ cwd: pusher, args: ['commit', '-am', 'Before'] })
      sh({ cwd: pusher, args: ['push', 'origin', name] })
      sh({ cwd: yours, args: ['fetch', 'origin'] })
      sh({ cwd: yours, args: ['branch', name, `origin/${name}`] })
      sh({ cwd: pusher, args: ['reset', '--hard', 'HEAD~1'] })
      writeFileSync(join(pusher, conflictFile), 'after\n')
      sh({ cwd: pusher, args: ['commit', '-am', 'After'] })
      sh({ cwd: pusher, args: ['push', '--force', 'origin', name] })

      const { path, headSha, githubSha, localCommits } = await checkOutOwn({
        number: 676,
        name
      })

      try {
        assert.equal(localCommits, 0)
        assert.equal(headSha, sh({ cwd: pusher, args: ['rev-parse', 'HEAD'] }))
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
      writeFileSync(join(pusher, '.gitignore'), 'node_modules\nbuilt\n')
      packageAt('1.0.0')

      const { path } = await checkOutOwn({ number: 677, name })

      try {
        assert.ok(existsSync(join(path, 'built')))
        rmSync(join(path, 'built'))
        await checkOutOwn({ number: 677, name })
        assert.equal(existsSync(join(path, 'built')), false)
        packageAt('1.0.1')
        await checkOutOwn({ number: 677, name })
        assert.ok(existsSync(join(path, 'built')))
      } finally {
        removeWorktree(path)
      }
    })

    it("leaves the worktree for you when npm ci fails, so Claude isn't run where the checks can't be", async () => {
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
          checkOutOwn({ number: 678, name }),
          (error) =>
            error instanceof WorktreeNeedsYou && /npm ci/.test(error.reason)
        )
      } finally {
        removeWorktree(path)
      }
    })
  })
})
