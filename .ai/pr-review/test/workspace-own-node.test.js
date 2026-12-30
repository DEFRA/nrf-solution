import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, it } from 'node:test'

import { mergeBase, pushBranch } from '../src/workspace.js'
import { git } from './git.js'
import {
  checkOutOwn,
  needsYou,
  ownBranch,
  useOwnRepos
} from './own-worktrees.js'

const branchVersion = 'v24.1.0'
const mainVersion = 'v24.2.0'

describe("the Node version for your own PRs' worktrees", () => {
  const { repos } = useOwnRepos()
  const nvmDir = process.env.NVM_DIR
  let asked

  /**
   * @param {{ exit?: number }} [nvm] - What nvm install exits with
   */
  const fakeNvm = ({ exit = 0 } = {}) => {
    const dir = join(repos.root, 'nvm')
    mkdirSync(dir, { recursive: true })
    asked = join(dir, 'asked')
    writeFileSync(asked, '')
    writeFileSync(
      join(dir, 'nvm.sh'),
      `nvm() {
  if [ "$1" = install ]; then echo "$3" >> "${asked}"; return ${exit}; fi
  grep -qx "$2" "${asked}" && echo "${dir}/$2/bin/node"
}`
    )
    process.env.NVM_DIR = dir
  }
  const installed = () =>
    readFileSync(asked, 'utf8').split('\n').filter(Boolean)
  const pushFile = ({ branch, name, content }) => {
    git({ cwd: repos.pusher, args: ['checkout', branch] })
    writeFileSync(join(repos.pusher, name), content)
    git({ cwd: repos.pusher, args: ['add', '.'] })
    git({ cwd: repos.pusher, args: ['commit', '-m', name] })
    git({ cwd: repos.pusher, args: ['push', 'origin', branch] })
  }

  beforeEach(() => fakeNvm())
  afterEach(() => {
    if (nvmDir === undefined) delete process.env.NVM_DIR
    else process.env.NVM_DIR = nvmDir
  })

  it("installs the branch's before a run, the base's before merging it, and checks with it first on the path", async () => {
    pushFile({
      branch: ownBranch,
      name: '.nvmrc',
      content: `${branchVersion}\n`
    })
    pushFile({
      branch: 'main',
      name: 'package.json',
      content: JSON.stringify({
        scripts: { 'git:pre-commit-hook': 'echo "$PATH" > checked-with' }
      })
    })
    pushFile({ branch: 'main', name: '.gitignore', content: 'checked-with\n' })

    const { path, headSha } = await checkOutOwn()
    assert.deepEqual(installed(), [branchVersion])

    pushFile({ branch: 'main', name: '.nvmrc', content: `${mainVersion}\n` })
    const { conflicts, baseSha } = await mergeBase({ path, base: 'main' })
    assert.deepEqual(conflicts, ['.nvmrc'])
    assert.deepEqual(installed(), [branchVersion, mainVersion])

    writeFileSync(join(path, '.nvmrc'), `${mainVersion}\n`)
    git({ cwd: path, args: ['add', '.'] })
    git({ cwd: path, args: ['commit', '--no-edit'] })
    await pushBranch({ path, branch: ownBranch, startSha: headSha, baseSha })

    assert.match(
      readFileSync(join(path, 'checked-with'), 'utf8'),
      new RegExp(`/nvm/${mainVersion}/bin:`)
    )
  })

  it("leaves the worktree for you when nvm can't install it", async () => {
    fakeNvm({ exit: 3 })

    await assert.rejects(checkOutOwn(), needsYou(/nvm couldn't install/))
  })
})
