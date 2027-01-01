import assert from 'node:assert/strict'
import { join } from 'node:path'
import { describe, it, mock } from 'node:test'

import { askOllama } from '../src/ask-codex.js'
import { chooseOllamaModel } from '../src/ollama.js'
import { tokensInWindow } from '../src/token-log.js'
import { useCodexToolsDir } from './codex-tools-dir.js'
import { fakeOllama, localModel } from './fake-ollama.js'
import { option, useTempDir } from './helpers.js'

const schema = {
  type: 'object',
  required: ['summary'],
  properties: { summary: { type: 'string' } }
}
const answer = { summary: 'Ready' }
const inJson = JSON.stringify(answer)
const command = {
  type: 'item.completed',
  item: { type: 'command_execution', status: 'completed' }
}
const says = (text) => ({
  type: 'item.completed',
  item: { type: 'agent_message', text }
})
const used = {
  type: 'turn.completed',
  usage: { input_tokens: 10, output_tokens: 5 }
}

describe('askOllama', () => {
  const tempDir = useTempDir({ prefix: 'ask-ollama-' })
  useCodexToolsDir(tempDir)

  /**
   * @param {{ runs: Array<Array<Record<string, any>>>, request?: Partial<import('../src/types.js').ModelRequest> }} asked - The events of each run of Codex in turn, and what this test asks differently
   * @returns {Promise<{ result: import('../src/types.js').ModelAnswer, codex: import('../src/run.js').RunOptions[] }>} The answer, and the commands that ran Codex
   */
  const ask = async ({ runs, request }) => {
    const codex = []
    const run = mock.fn(async (each) => {
      if (each.command !== 'codex') return ''
      codex.push(each)
      return runs[codex.length - 1]
        .map((event) => JSON.stringify(event))
        .join('\n')
    })
    const result = await askOllama({
      task: 'review',
      prompt: 'Review it',
      cwd: tempDir(),
      timeoutMs: 1000,
      schema,
      access: {},
      usageFile: join(tempDir(), 'usage.jsonl'),
      run,
      fetch: fakeOllama(),
      ...request
    })
    return { result, codex }
  }

  it("asks Codex with Ollama's model, needing no ChatGPT sign-in", async () => {
    const { result, codex } = await ask({ runs: [[command, says(inJson)]] })

    assert.deepEqual(result, { answer, model: localModel })
    const args = codex[0].args.join(' ')
    assert.ok(
      args.includes(`--model ${localModel} --oss --local-provider ollama`)
    )
  })

  it('asks for the shape rather than holding it to one, which would stop it using tools', async () => {
    const { codex } = await ask({ runs: [[command, says(inJson)]] })

    assert.ok(!codex[0].args.includes('--output-schema'))
    assert.ok(codex[0].input.includes(JSON.stringify(schema)))
  })

  it('thinks hard for a review, unless asked otherwise, and less for a quick check', async () => {
    /**
     * @param {Partial<import('../src/types.js').ModelRequest>} request - What's asked differently
     * @returns {Promise<string>} How hard Codex is told to think
     */
    const effortFor = async (request) => {
      const { codex } = await ask({ runs: [[command, says(inJson)]], request })
      const { args } = codex[0]
      return option({ args, name: '--effort' })
    }

    assert.equal(await effortFor({}), 'high')
    assert.equal(await effortFor({ effort: 'medium' }), 'medium')
    assert.equal(await effortFor({ task: 'repeats', access: undefined }), 'low')
  })

  it('reads the answer out of a fence or other text', async () => {
    const { result, codex } = await ask({
      runs: [[command, says(`Here it is:\n\`\`\`json\n${inJson}\n\`\`\``)]]
    })

    assert.deepEqual(result.answer, answer)
    assert.equal(codex.length, 1)
  })

  it('has an answer in another shape put in the right one, with no tools', async () => {
    for (const other of ['It is ready', '{"verdict":"Ready"}']) {
      const { result, codex } = await ask({
        runs: [[command, says(other)], [says(inJson)]]
      })

      assert.deepEqual(result.answer, answer)
      assert.ok(codex[1].args.includes('--output-schema'))
      assert.ok(codex[1].args.includes('shell_tool'))
      assert.ok(codex[1].input.includes(other))
    }
  })

  it('refuses an answer given without reading anything, as it is made up', async () => {
    await assert.rejects(
      ask({ runs: [[says(inJson)]] }),
      /answered without reading anything/
    )
  })

  it('holds a run with no tools to the shape from the start', async () => {
    const { result, codex } = await ask({
      runs: [[says(inJson), used]],
      request: {
        access: undefined,
        usageFile: join(tempDir(), 'tokens.jsonl')
      }
    })

    assert.deepEqual(result.answer, answer)
    assert.ok(codex[0].args.includes('--output-schema'))
    assert.equal(
      await tokensInWindow({
        file: join(tempDir(), 'tokens.jsonl'),
        windowMs: 60_000,
        harness: 'ollama'
      }),
      15
    )
  })

  it('says when Ollama has no model that will do', async () => {
    await assert.rejects(
      ask({ runs: [], request: { fetch: fakeOllama({ models: [] }) } }),
      /no model that can call tools/
    )
  })

  it('refuses one whose commands all failed', async () => {
    const refused = {
      ...command,
      item: { ...command.item, status: 'failed' }
    }

    await assert.rejects(
      ask({ runs: [[refused, says(inJson)]] }),
      /answered without reading anything/
    )
  })

  it('fails when it stops without an answer, rather than finding nothing', async () => {
    for (const events of [[command], [command, says(' ')]]) {
      await assert.rejects(
        ask({ runs: [events, [says(inJson)]] }),
        /stopped without an answer/
      )
    }
  })

  it('fails when the one picked is gone, rather than using another', async () => {
    chooseOllamaModel('deleted')

    await assert.rejects(
      ask({ runs: [] }).finally(() => chooseOllamaModel(null)),
      /deleted is no longer in Ollama/
    )
  })
})
