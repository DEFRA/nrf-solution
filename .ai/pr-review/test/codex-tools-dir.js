import { join } from 'node:path'
import { after, before } from 'node:test'

import { config } from '../src/config.js'

/**
 * Keeps what Codex's runs download in a temporary folder for the tests in the
 * describe block it's called in.
 * @param {() => string} tempDir - Gives the temporary folder (see useTempDir)
 */
export function useCodexToolsDir(tempDir) {
  const { codexToolsDir } = config
  before(() => {
    config.codexToolsDir = join(tempDir(), 'codex-tools')
  })
  after(() => {
    config.codexToolsDir = codexToolsDir
  })
}
