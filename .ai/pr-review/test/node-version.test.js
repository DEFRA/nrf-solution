import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { delimiter, join } from 'node:path'
import { describe, it, mock } from 'node:test'

import { installNode, nodeEnv } from '../src/node-version.js'
import { useTempDir } from './helpers.js'

const version = 'v24.24.0'

describe('installNode', () => {
  const tempDir = useTempDir({ prefix: 'nvm-' })

  /**
   * @param {string} [installed] - The version already installed
   * @returns {Promise<string>} A stand-in for nvm's script, which knows where a version is once it's installed
   */
  const fakeNvm = async (installed = '') => {
    const nvm = join(tempDir(), 'nvm.sh')
    await writeFile(
      nvm,
      `installed="${installed}"
nvm() {
  if [ "$1" = which ]; then
    [ "$2" = "$installed" ] && echo "/versions/$2/bin/node"
  elif [ -n "$installed" ]; then
    echo "Installed again" >&2; return 1
  else
    echo "Now using node $3"; installed="$3"
  fi
}`
    )
    return nvm
  }

  it('installs the version .nvmrc names, and says where it is', async () => {
    const nodeDir = await installNode({
      nvmrc: `${version}\n`,
      nvm: await fakeNvm()
    })

    assert.equal(nodeDir, `/versions/${version}/bin`)
  })

  it("doesn't install a version that's there, so works offline", async () => {
    const nodeDir = await installNode({
      nvmrc: version,
      nvm: await fakeNvm(version)
    })

    assert.equal(nodeDir, `/versions/${version}/bin`)
  })

  it("runs nothing for a .nvmrc that isn't a version number", async () => {
    const nvm = await fakeNvm()
    const run = mock.fn()

    for (const nvmrc of ['', 'lts/*', `${version}; echo planted`]) {
      assert.equal(await installNode({ nvmrc, nvm, run }), undefined)
    }
    assert.equal(run.mock.callCount(), 0)
  })

  it("does nothing if nvm isn't installed", async () => {
    const nvm = join(tempDir(), 'missing.sh')

    assert.equal(await installNode({ nvmrc: version, nvm }), undefined)
  })

  it('fails if nvm does', async () => {
    const nvm = join(tempDir(), 'broken.sh')
    await writeFile(nvm, 'nvm() { echo "Version not found" >&2; return 3; }')

    await assert.rejects(
      installNode({ nvmrc: version, nvm }),
      /Version not found/
    )
  })
})

describe('nodeEnv', () => {
  it('puts the version first on the path', () => {
    assert.equal(
      nodeEnv('/node/bin').PATH,
      ['/node/bin', process.env.PATH].join(delimiter)
    )
  })

  it("keeps the bridge's own Node without one", () => {
    assert.equal(nodeEnv().PATH, process.env.PATH)
  })
})
