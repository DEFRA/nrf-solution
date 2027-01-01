import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, it } from 'node:test'

import { readSettings, writeSettings } from '../src/saved-settings.js'
import { allSettingsOff } from './fixtures.js'
import { localModel } from './fake-ollama.js'
import { useTempDir } from './helpers.js'

describe('saved settings', () => {
  const tempDir = useTempDir({ prefix: 'settings-' })

  it('are all off when none are saved', async () => {
    assert.deepEqual(
      await readSettings(join(tempDir(), 'none.json')),
      allSettingsOff
    )
  })

  it('are read back as saved', async () => {
    const file = join(tempDir(), 'nested', 'settings.json')
    const settings = {
      autoReview: true,
      autoAddress: true,
      harness: 'codex',
      ollamaModel: localModel
    }

    await writeSettings({ file, settings })

    assert.deepEqual(await readSettings(file), settings)
  })

  it('are all off when the file is broken', async () => {
    const file = join(tempDir(), 'broken.json')
    await writeFile(file, '{')

    assert.deepEqual(await readSettings(file), allSettingsOff)
  })

  it('treat anything but true as off, an unknown coding agent as the default, and ignore unknown names', async () => {
    const file = join(tempDir(), 'odd.json')
    await writeFile(
      file,
      JSON.stringify({
        autoReview: 'yes',
        harness: 'constructor',
        ollamaModel: 4,
        other: true
      })
    )

    assert.deepEqual(await readSettings(file), allSettingsOff)
  })
})
