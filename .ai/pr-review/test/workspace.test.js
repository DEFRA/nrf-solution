import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, describe, it } from 'node:test'

import { config } from '../src/config.js'
import {
  conflictMarkers,
  isAsMerged,
  mergeBase,
  parseSubmodules
} from '../src/workspace.js'
import {
  conflictFile,
  frontendPath,
  frontendRepo,
  pythonRepoPath
} from './fixtures.js'
import { git } from './git.js'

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
  const write = ({ dir, text }) => writeFileSync(join(dir, conflictFile), text)

  before(() => {
    original = config.workspaceDir
    root = mkdtempSync(join(tmpdir(), 'merge-'))
    const origin = join(root, 'origin')
    git({
      cwd: root,
      args: ['init', '--bare', '--initial-branch=main', origin]
    })
    const repo = join(root, 'workspace', frontendPath)
    git({ cwd: root, args: ['clone', origin, repo] })
    git({ cwd: repo, args: ['config', 'user.name', 'Test'] })
    git({ cwd: repo, args: ['config', 'user.email', 'test@example.com'] })
    write({ dir: repo, text: 'one\n' })
    git({ cwd: repo, args: ['add', '.'] })
    git({ cwd: repo, args: ['commit', '-m', 'Start'] })
    git({ cwd: repo, args: ['push', 'origin', 'main'] })
    config.workspaceDir = join(root, 'workspace')
  })

  after(() => {
    config.workspaceDir = original
    rmSync(root, { recursive: true, force: true })
  })

  const branchFrom = ({ name, text }) => {
    const repo = join(root, 'workspace', frontendPath)
    git({ cwd: repo, args: ['checkout', '-B', name, 'origin/main'] })
    write({ dir: repo, text })
    git({ cwd: repo, args: ['commit', '-am', name] })
    return repo
  }

  const advanceMain = (text) => {
    const repo = branchFrom({ name: 'main', text })
    git({ cwd: repo, args: ['push', 'origin', 'main'] })
  }

  it('merges a branch with no conflicts cleanly', async () => {
    const repo = join(root, 'workspace', frontendPath)
    git({ cwd: repo, args: ['checkout', '-B', 'clean', 'origin/main'] })
    writeFileSync(join(repo, 'b.js'), 'b\n')
    git({ cwd: repo, args: ['add', '.'] })
    git({ cwd: repo, args: ['commit', '-m', 'clean'] })
    advanceMain('two\n')
    git({ cwd: repo, args: ['checkout', 'clean'] })

    assert.deepEqual(
      (await mergeBase({ path: frontendPath, base: 'main' })).conflicts,
      []
    )
    assert.deepEqual(await conflictMarkers({ path: frontendPath }), [])
  })

  it('leaves a conflicting merge in progress and lists the files', async () => {
    const repo = branchFrom({ name: 'conflicting', text: 'branch\n' })
    advanceMain('main\n')
    git({ cwd: repo, args: ['checkout', 'conflicting'] })

    assert.deepEqual(
      (await mergeBase({ path: frontendPath, base: 'main' })).conflicts,
      [conflictFile]
    )
    git({ cwd: repo, args: ['commit', '-am', 'Merge with markers left in'] })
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
