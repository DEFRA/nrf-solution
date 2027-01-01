import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { after, before, describe, it } from 'node:test'

import { config } from '../src/config.js'
import { OTHER_REPOS_DIR, checkOutOtherMain } from '../src/workspace.js'
import { libraryRepo, owner } from './fixtures.js'
import { git, identify } from './git.js'
import { useTempDir } from './helpers.js'

const lintFile = 'eslint.js'
const tag = 'v1.0.0'

describe('checkOutOtherMain', () => {
  const tempDir = useTempDir({ prefix: 'other-repos-' })
  const originalWorkspace = config.workspaceDir
  let remoteDir
  let cloneDir

  /**
   * @param {string} text - What the lint config says in the new commit
   * @returns {Promise<void>}
   */
  const commitToRemote = async (text) => {
    await writeFile(join(remoteDir, lintFile), text)
    git({ cwd: remoteDir, args: ['add', '.'] })
    git({ cwd: remoteDir, args: ['commit', '-m', text] })
  }

  before(async () => {
    config.workspaceDir = join(tempDir(), 'workspace')
    remoteDir = join(tempDir(), 'remote')
    cloneDir = join(config.workspaceDir, OTHER_REPOS_DIR, libraryRepo)
    git({ cwd: tempDir(), args: ['init', '-b', 'main', remoteDir] })
    identify(remoteDir)
    await commitToRemote('first')
    git({ cwd: tempDir(), args: ['clone', remoteDir, cloneDir] })
  })

  after(() => {
    config.workspaceDir = originalWorkspace
  })

  it('moves a clone a review left on a PR to the latest main, with its new tags', async () => {
    git({ cwd: cloneDir, args: ['checkout', '--detach'] })
    await writeFile(join(cloneDir, lintFile), 'from a PR')
    await commitToRemote('tagged')
    git({ cwd: remoteDir, args: ['tag', tag] })
    await commitToRemote('latest')

    const path = await checkOutOtherMain({ owner, repo: libraryRepo })

    assert.equal(path, `${OTHER_REPOS_DIR}/nrf-library`)
    assert.equal(await readFile(join(cloneDir, lintFile), 'utf8'), 'latest')
    assert.equal(
      git({ cwd: cloneDir, args: ['show', `${tag}:${lintFile}`] }),
      'tagged'
    )
  })
})
