import assert from 'node:assert/strict'
import { join } from 'node:path'
import { describe, it, mock } from 'node:test'

import { askClaude } from '../src/ask-claude.js'
import { opusModel, ranOutOfTurns } from './fixtures.js'
import { failedRun, option, signedIn, useTempDir } from './helpers.js'

describe('askClaude', () => {
  const tempDir = useTempDir({ prefix: 'ask-claude-' })

  /**
   * @param {Partial<import('../src/types.js').ModelRequest>} request - What this test asks differently
   * @returns {ReturnType<typeof askClaude>} The answer
   */
  const ask = ({ run, ...request }) =>
    askClaude({
      task: 'review',
      prompt: 'Analyse',
      cwd: '.',
      timeoutMs: 1000,
      schema: {},
      tools: { allowed: [] },
      usageFile: join(tempDir(), 'usage.jsonl'),
      run: signedIn(run),
      ...request
    })

  it('fails, saying why, when the model gives no answer in the shape asked for', async () => {
    const result = { type: 'result', subtype: 'success', result: 'Done' }

    await assert.rejects(
      ask({
        onStep: () => {},
        run: async () => `${JSON.stringify(result)}\n`
      }),
      /no answer in the shape asked for: Done/
    )
  })

  it('thinks as hard as asked, or as Claude Code does by default', async () => {
    const result = {
      type: 'result',
      subtype: 'success',
      structured_output: { report: '' }
    }
    const run = mock.fn(async () => `${JSON.stringify(result)}\n`)

    await ask({ effort: 'high', run })
    await ask({ run })

    const [high, unset] = run.mock.calls.map(({ arguments: [{ args }] }) =>
      args.join(' ')
    )
    assert.match(high, / --effort high /)
    assert.doesNotMatch(unset, /--effort/)
    assert.match(unset, / --disallowedTools .*Bash\(git \* --out\*\)/)
  })

  it('says which tool calls the model was refused, to see what to allow', async () => {
    const result = {
      type: 'result',
      subtype: 'success',
      structured_output: { report: '' },
      permission_denials: [
        { tool_name: 'Bash', tool_input: { command: 'npm ls' } },
        {
          tool_name: 'Grep',
          tool_input: { pattern: 'logger', path: '/elsewhere' }
        },
        { tool_name: 'WebFetch', tool_input: {} }
      ]
    }
    const logger = { warn: mock.fn() }

    await ask({
      onStep: () => {},
      logger,
      run: async () => `${JSON.stringify(result)}\n`
    })

    assert.deepEqual(
      logger.warn.mock.calls.map(({ arguments: [message] }) => message),
      [
        "The model wasn't allowed to use Bash: npm ls",
        "The model wasn't allowed to use Grep: logger in /elsewhere",
        "The model wasn't allowed to use WebFetch"
      ]
    )
  })

  it('answers in text, without asking for a shape, when given no schema', async () => {
    const result = { type: 'result', subtype: 'success', result: 'Findings' }
    const run = mock.fn(async () => `${JSON.stringify(result)}\n`)

    const { answer } = await ask({ schema: undefined, run })

    assert.equal(answer, 'Findings')
    assert.ok(!run.mock.calls[0].arguments[0].args.includes('--json-schema'))
  })

  it('says which tool calls ran but failed, leaving out those refused', async () => {
    const toolCall = ({ id, command }) => ({
      type: 'assistant',
      message: {
        content: [{ type: 'tool_use', id, name: 'Bash', input: { command } }]
      }
    })
    const toolResult = ({ id, content }) => ({
      type: 'user',
      message: {
        content: [
          { type: 'tool_result', tool_use_id: id, is_error: true, content }
        ]
      }
    })
    const events = [
      toolCall({ id: 'toolu_1', command: 'git show abc123' }),
      toolResult({ id: 'toolu_1', content: 'fatal: bad object abc123\nmore' }),
      toolCall({ id: 'toolu_2', command: 'npm ls' }),
      toolResult({
        id: 'toolu_2',
        content: 'Permission to use Bash has been denied.'
      }),
      {
        type: 'result',
        subtype: 'success',
        structured_output: { report: '' },
        permission_denials: [
          { tool_use_id: 'toolu_2', tool_name: 'Bash', tool_input: {} }
        ]
      }
    ]
    const logger = { warn: mock.fn() }

    await ask({
      onStep: () => {},
      logger,
      run: async () => events.map((event) => JSON.stringify(event)).join('\n')
    })

    assert.deepEqual(
      logger.warn.mock.calls.map(({ arguments: [message] }) => message),
      [
        "The model wasn't allowed to use Bash",
        'Running git show abc123 failed: fatal: bad object abc123'
      ]
    )
  })
  it('gives the exact model that answered, if the output says', async () => {
    const answered = (fields) =>
      ask({
        run: async () =>
          JSON.stringify({ structured_output: { report: '' }, ...fields })
      })

    assert.deepEqual(
      await answered({ modelUsage: { [opusModel]: { outputTokens: 10 } } }),
      { answer: { report: '' }, model: opusModel }
    )
    assert.equal((await answered({})).model, undefined)
  })

  it('fails with the reason when the model says it failed', async () => {
    const result = {
      is_error: true,
      subtype: 'error_max_turns',
      result: ranOutOfTurns
    }

    await assert.rejects(
      ask({ run: async () => JSON.stringify(result) }),
      /error_max_turns.*Ran out of turns/
    )
  })

  it('uses no tools when given none, and the model for the kind of run', async () => {
    const run = mock.fn(async () => JSON.stringify({ structured_output: {} }))

    await ask({ task: 'repeats', tools: undefined, run })

    const { args } = run.mock.calls[0].arguments[0]
    assert.deepEqual(args.slice(-2), ['--tools', ''])
    assert.equal(option({ args, name: '--model' }), 'haiku')
  })

  it("says the result event's message when the run exits with an error and stderr says nothing", async () => {
    const stdout = [
      JSON.stringify({ type: 'assistant' }),
      JSON.stringify({
        type: 'result',
        subtype: 'error_max_turns',
        result: ranOutOfTurns
      })
    ].join('\n')

    await assert.rejects(
      ask({
        run: async () => {
          throw failedRun({ stdout })
        }
      }),
      /^Error: The model exited 1: error_max_turns: Ran out of turns$/
    )
  })

  it('never starts in a way that would bill the API', async () => {
    const run = mock.fn(
      async () => '{"loggedIn": true, "authMethod": "api_key"}'
    )

    await assert.rejects(
      askClaude({
        task: 'review',
        prompt: 'Analyse',
        cwd: '.',
        timeoutMs: 1000,
        run
      }),
      /run: claude auth login/
    )
    assert.equal(run.mock.callCount(), 1)
  })
})
