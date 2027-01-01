import assert from 'node:assert/strict'
import { afterEach, describe, it, mock } from 'node:test'

import {
  chooseOllamaModel,
  loadOllamaModel,
  ollamaModel
} from '../src/ollama.js'
import { fakeOllama, localChoice, localModel } from './fake-ollama.js'

const chat = ['completion', 'tools']
const older = 'gpt-oss:20b'
const models = [
  {
    name: 'gpt-oss:120b-cloud',
    size: 384,
    remote_host: 'https://ollama.com',
    remote_model: 'gpt-oss:120b',
    capabilities: chat
  },
  { name: 'qwen3-embedding', capabilities: ['tools', 'embedding'] },
  { name: 'no-tools', capabilities: ['completion'] },
  {
    name: localModel,
    size: localChoice.size,
    capabilities: [...chat, 'thinking']
  },
  { name: older, size: 14e9, capabilities: chat }
]

describe('ollamaModel', () => {
  const modelWith = (loaded = []) =>
    ollamaModel({ fetch: fakeOllama({ loaded, models }) })
  afterEach(() => chooseOllamaModel(null))

  it('is the newest that can call tools, whatever is loaded, until one is picked', async () => {
    for (const loaded of [[], [{ name: older }]]) {
      const { name, isLoaded } = await modelWith(loaded)

      assert.equal(name, localModel)
      assert.equal(isLoaded, false)
    }
  })

  it('is the one picked, saying if it is loaded', async () => {
    chooseOllamaModel(older)

    const { name, isLoaded, isGone } = await modelWith([{ name: older }])

    assert.equal(name, older)
    assert.ok(isLoaded)
    assert.ok(!isGone)
  })

  it('lists only those on this machine that can hold a conversation and call tools, and whether each can think', async () => {
    const { choices } = await modelWith()

    assert.deepEqual(choices, [
      localChoice,
      { name: older, size: 14e9, canThink: false }
    ])
  })

  it('says when the one picked is gone, rather than using another', async () => {
    chooseOllamaModel('deleted')

    const { name, isGone } = await modelWith()

    assert.equal(name, 'deleted')
    assert.ok(isGone)
  })

  it('is nothing when none can call tools', async () => {
    const fetch = fakeOllama({ models: models.slice(0, 3) })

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
