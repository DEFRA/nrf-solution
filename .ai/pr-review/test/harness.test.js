import assert from 'node:assert/strict'
import { join } from 'node:path'
import { afterEach, describe, it, mock } from 'node:test'

import {
  askModel,
  chooseHarness,
  chosenHarness,
  harnessNamed,
  isHarness,
  modelFor
} from '../src/harness.js'
import { chooseOllamaModel } from '../src/ollama.js'
import { useCodexToolsDir } from './codex-tools-dir.js'
import { codexCatalogue } from './fake-codex-models.js'
import { fakeOllama, localModel } from './fake-ollama.js'
import { signedIn, useTempDir } from './helpers.js'
import { gptModel, onChatGptPlan } from './fixtures.js'

describe('the coding agent chosen', () => {
  const tempDir = useTempDir({ prefix: 'harness-' })
  useCodexToolsDir(tempDir)
  afterEach(() => chooseHarness('claude'))

  /** @returns {Promise<string[]>} The commands that asking something ran */
  const commandsRun = async () => {
    const answers = {
      claude: '{"result":"Hi"}',
      codex:
        '{"type":"item.completed","item":{"type":"agent_message","text":"Hi"}}',
      sh: onChatGptPlan
    }
    const run = mock.fn(async ({ command, args }) =>
      args[0] === 'debug' ? codexCatalogue : (answers[command] ?? '')
    )
    const answer = await askModel({
      task: 'repeats',
      prompt: 'Hello',
      cwd: tempDir(),
      timeoutMs: 1000,
      usageFile: join(tempDir(), 'usage.jsonl'),
      run: signedIn(run)
    })
    assert.equal(answer, 'Hi')
    return run.mock.calls.map(({ arguments: [{ command }] }) => command)
  }

  it('is Claude Code until another is chosen', async () => {
    assert.equal(chosenHarness().label, 'Claude Code')
    assert.deepEqual(await commandsRun(), ['claude'])
  })

  it('does every run after it is chosen, with its own model', async () => {
    chooseHarness('codex')

    const commands = await commandsRun()
    assert.ok(commands.includes('codex'))
    assert.ok(!commands.includes('claude'))
  })

  describe('with a local model', () => {
    /** @param {typeof globalThis.fetch} ollama - How Ollama answers */
    const useOllama = (ollama) => {
      mock.method(globalThis, 'fetch', ollama)
      chooseHarness('ollama')
    }
    afterEach(() => mock.restoreAll())

    it('uses the one Ollama has for every kind of run, and says if it has to be loaded first', async () => {
      const models = {
        review: localModel,
        repeats: localModel,
        humanComments: localModel
      }
      const choices = [{ name: localModel, size: 36e9 }]

      useOllama(fakeOllama())
      assert.deepEqual(await chosenHarness().uses(), {
        models,
        needsLoading: true,
        choices
      })
      assert.equal(await modelFor('review'), localModel)

      useOllama(fakeOllama({ loaded: [{ name: localModel }] }))
      assert.deepEqual(await chosenHarness().uses(), {
        models,
        needsLoading: false,
        choices
      })
    })

    it('says when the one picked is gone', async () => {
      useOllama(fakeOllama())
      chooseOllamaModel('deleted')

      const { notReady, choices } = await chosenHarness()
        .uses()
        .finally(() => chooseOllamaModel(null))

      assert.match(notReady.problem, /deleted is no longer in Ollama/)
      assert.equal(choices.length, 1)
    })

    it("can't say which when Ollama has none that will do, or isn't running", async () => {
      useOllama(fakeOllama({ models: [] }))
      assert.equal(await chosenHarness().uses(), undefined)
      assert.equal(await modelFor('review'), undefined)

      useOllama(async () => {
        throw new TypeError('fetch failed')
      })
      assert.equal(await modelFor('review'), undefined)
    })
  })

  it('says the exact models each would run on', async () => {
    const run = async ({ args }) => (args[0] === 'debug' ? codexCatalogue : '')

    const [claude, codex] = await Promise.all(
      ['claude', 'codex'].map((name) => harnessNamed(name).uses({ run }))
    )

    // As it's named, when Claude Code can't say which it is.
    assert.equal(claude.models.review, 'opus')
    assert.equal(codex.models.review, gptModel)
  })

  it("can't be one there isn't", () => {
    assert.equal(isHarness('constructor'), false)
    assert.throws(() => chooseHarness('constructor'), /no coding agent/)
    assert.equal(chosenHarness().name, 'claude')
  })
})
