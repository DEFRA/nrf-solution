import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { before, describe, it } from 'node:test'
import { createContext, runInContext } from 'node:vm'

import { gptModel, haikuModel, newerOpus } from './fixtures.js'
import { localChoice, localModel } from './fake-ollama.js'

describe("the pages' shared helpers", () => {
  // A classic script, so its helpers are only there by name.
  const page = createContext({})

  before(async () => {
    const file = join(import.meta.dirname, '..', 'web', 'common.js')
    runInContext(await readFile(file, 'utf8'), page)
  })

  it('name a model as people call it, with its version', () => {
    const modelName = runInContext('modelName', page)

    for (const [model, expected] of [
      [newerOpus, 'Opus 5.6'],
      [`${newerOpus}[1m]`, 'Opus 5.6'],
      [haikuModel, 'Haiku 5.5'],
      ['claude-opus-5', 'Opus 5'],
      ['claude-opus-4-20250514', 'Opus 4'],
      ['opus', 'Opus'],
      [gptModel, 'GPT-6.3 Astra'],
      [localModel, localModel]
    ]) {
      assert.equal(modelName(model), expected)
    }
  })

  it("give a model's size in GB, never as none", () => {
    const formatSize = runInContext('formatSize', page)

    assert.equal(formatSize(13_793_441_566), '14 GB')
    assert.equal(formatSize(400_000_000), '1 GB')
  })

  it('say of each local model whether it can think', () => {
    const describeChoice = runInContext('describeChoice', page)

    assert.equal(describeChoice(localChoice), 'qwen4:35b (36 GB, thinking)')
    assert.equal(
      describeChoice({ ...localChoice, canThink: false }),
      'qwen4:35b (36 GB, no thinking)'
    )
  })
})
