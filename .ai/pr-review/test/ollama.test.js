import assert from 'node:assert/strict'
import { describe, it, mock } from 'node:test'

import { loadOllamaModel, ollamaModel } from '../src/ollama.js'
import { fakeOllama, localModel } from './fake-ollama.js'

const chat = ['completion', 'tools']
const older = 'gpt-oss:20b'
const models = [
  { name: 'qwen3-embedding', capabilities: ['tools', 'embedding'] },
  { name: 'no-tools', capabilities: ['completion'] },
  { name: localModel, capabilities: chat },
  { name: older, capabilities: chat }
]

describe('ollamaModel', () => {
  const modelWith = (loaded) =>
    ollamaModel({ fetch: fakeOllama({ loaded, models }) })

  it('is the one loaded, even if a newer one is there', async () => {
    assert.deepEqual(await modelWith([{ name: older }]), {
      name: older,
      isLoaded: true
    })
  })

  it('is the newest that can call tools when none that can is loaded', async () => {
    for (const loaded of [[], [{ name: 'qwen3-embedding' }]]) {
      assert.deepEqual(await modelWith(loaded), {
        name: localModel,
        isLoaded: false
      })
    }
  })

  it('is nothing when none can call tools', async () => {
    const fetch = fakeOllama({ models: models.slice(0, 2) })

    assert.equal(await ollamaModel({ fetch }), undefined)
  })

  it("fails when Ollama isn't running", async () => {
    await assert.rejects(
      ollamaModel({
        fetch: async () => {
          throw new TypeError('fetch failed')
        }
      }),
      /fetch failed/
    )
  })
})

describe('loadOllamaModel', () => {
  const load = (context) =>
    loadOllamaModel({
      model: localModel,
      fetch: fakeOllama({
        loaded: [{ name: localModel, context_length: context }]
      })
    })

  it('accepts a model with room for a prompt, and refuses one without, which would lose its start', async () => {
    await load(262_144)
    await assert.rejects(load(4096), /room for only 4096 tokens/)
  })

  it("says why Ollama couldn't load it", async () => {
    const fetch = mock.fn(async () =>
      Response.json({ error: 'not enough memory' }, { status: 500 })
    )

    await assert.rejects(
      loadOllamaModel({ model: localModel, fetch }),
      /not enough memory/
    )
  })
})
