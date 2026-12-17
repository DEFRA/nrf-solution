import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, describe, it } from 'node:test'

import { config } from '../src/config.js'
import {
  conflictMarkers,
  mergeBase,
  parseSubmodules
} from '../src/workspace.js'
import {
  conflictFile,
  frontendPath,
  frontendRepo,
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
    sh({ cwd: root, args: ['init', '--bare', '--initial-branch=main', origin] })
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

    assert.deepEqual(await mergeBase({ path: frontendPath, base: 'main' }), [])
    assert.deepEqual(await conflictMarkers({ path: frontendPath }), [])
  })

  it('leaves a conflicting merge in progress and lists the files', async () => {
    const repo = branchFrom({ name: 'conflicting', text: 'branch\n' })
    advanceMain('main\n')
    sh({ cwd: repo, args: ['checkout', 'conflicting'] })

    assert.deepEqual(await mergeBase({ path: frontendPath, base: 'main' }), [
      conflictFile
    ])
    sh({ cwd: repo, args: ['commit', '-am', 'Merge with markers left in'] })
    assert.deepEqual(await conflictMarkers({ path: frontendPath }), [
      'a.js:1',
      'a.js:5'
    ])
  })
})
