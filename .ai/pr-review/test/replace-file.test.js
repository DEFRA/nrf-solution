import assert from 'node:assert/strict'
import { readFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, it } from 'node:test'

import { replaceFile } from '../src/replace-file.js'
import { useTempDir } from './helpers.js'

describe('replaceFile', () => {
  const tempDir = useTempDir({ prefix: 'replace-' })

  it('leaves one whole file, and nothing else, after several writes at once', async () => {
    const dir = join(tempDir(), 'new')
    const file = join(dir, 'settings')
    const texts = ['one', 'two', 'three']

    await Promise.all(texts.map((text) => replaceFile({ file, text })))

    assert.ok(texts.includes(await readFile(file, 'utf8')))
    assert.deepEqual(await readdir(dir), ['settings'])
  })
})
