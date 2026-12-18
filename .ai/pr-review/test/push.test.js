import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, describe, it } from 'node:test'

// The workspace's location is read when config.js loads, so it's set first,
// before anything that loads config.js (the fixtures do, too).
const cacheDir = await mkdtemp(join(tmpdir(), 'push-'))
process.env.REVIEW_CACHE_DIR = cacheDir
const { OTHER_REPOS_DIR, createRepoLocator, pushBranch } =
  await import('../src/workspace.js')
const { branchName, frontendPath, frontendRepo, libraryRepo, owner } =
  await import('./fixtures.js')

const branch = branchName
const path = frontendPath
const remoteDir = join(cacheDir, 'remote.git')
const repoDir = join(cacheDir, 'nrf-solution', path)

const git = ({ cwd, args }) =>
  execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()

const commit = async (message) => {
  await writeFile(join(repoDir, `${message}.txt`), message)
  git({ cwd: repoDir, args: ['add', '.'] })
  git({ cwd: repoDir, args: ['commit', '-m', message] })
  return git({ cwd: repoDir, args: ['rev-parse', 'HEAD'] })
}

describe('pushBranch', () => {
  let startSha

  before(async () => {
    git({
      cwd: cacheDir,
      args: ['init', '--bare', '--initial-branch=main', remoteDir]
    })
    await mkdir(repoDir, { recursive: true })
    git({ cwd: repoDir, args: ['init', '--initial-branch', branch] })
    git({ cwd: repoDir, args: ['config', 'user.name', 'Test'] })
    git({ cwd: repoDir, args: ['config', 'user.email', 'test@example.com'] })
    git({ cwd: repoDir, args: ['remote', 'add', 'origin', remoteDir] })
    startSha = await commit('first')
    git({ cwd: repoDir, args: ['push', 'origin', `HEAD:refs/heads/${branch}`] })
  })

  after(async () => {
    await rm(cacheDir, { recursive: true, force: true })
  })

  const remoteHead = () => git({ cwd: remoteDir, args: ['rev-parse', branch] })

  it('pushes nothing when there are no new commits', async () => {
    assert.equal(await pushBranch({ path, branch, startSha }), startSha)
    assert.equal(remoteHead(), startSha)
  })

  it('refuses to push while changes are left uncommitted', async () => {
    await writeFile(join(repoDir, 'stray.txt'), 'stray')

    await assert.rejects(
      pushBranch({ path, branch, startSha }),
      /didn't commit its changes, so nothing was pushed/
    )
    assert.equal(remoteHead(), startSha)
    await rm(join(repoDir, 'stray.txt'))
  })

  it('pushes new commits to the branch', async () => {
    const newSha = await commit('second')

    assert.equal(await pushBranch({ path, branch, startSha }), newSha)
    assert.equal(remoteHead(), newSha)
  })

  it("runs no git hooks, such as ones a PR's npm ci set up", async () => {
    const hooksDir = join(cacheDir, 'hooks')
    await mkdir(hooksDir)
    await writeFile(join(hooksDir, 'pre-push'), '#!/bin/sh\nexit 1\n', {
      mode: 0o755
    })
    git({ cwd: repoDir, args: ['config', 'core.hooksPath', hooksDir] })
    const newSha = await commit('hooked')

    assert.equal(
      await pushBranch({ path, branch, startSha: remoteHead() }),
      newSha
    )
    assert.equal(remoteHead(), newSha)
    git({ cwd: repoDir, args: ['config', '--unset', 'core.hooksPath'] })
  })

  it("fails rather than overwrite someone else's push", async () => {
    const before = remoteHead()
    git({ cwd: repoDir, args: ['reset', '--hard', startSha] })
    await commit('diverged')

    await assert.rejects(pushBranch({ path, branch, startSha }))
    assert.equal(remoteHead(), before)
  })
})

describe('createRepoLocator', () => {
  const pathOf = createRepoLocator(new Map([[frontendRepo, frontendPath]]))
  const pr = (repo) => ({ owner, repo, number: 1, url: '' })

  it("finds a submodule's path without cloning", async () => {
    assert.equal(await pathOf(pr(frontendRepo)), frontendPath)
  })

  it('reuses a repo already cloned', async () => {
    await mkdir(join(cacheDir, 'nrf-solution', OTHER_REPOS_DIR, libraryRepo), {
      recursive: true
    })

    assert.equal(
      await pathOf(pr(libraryRepo)),
      `${OTHER_REPOS_DIR}/nrf-library`
    )
  })
})
