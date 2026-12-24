import assert from 'node:assert/strict'
import { describe, it, mock } from 'node:test'

import { askModel, modelFailure } from '../src/ask-model.js'

describe('modelFailure', () => {
  /**
   * @param {{ stdout?: string, stderr?: string }} output - What the run printed
   * @returns {Error & { reason: string, stdout: string, stderr: string }} The error `run` fails with when the model exits 1
   */
  const failed = (output) =>
    Object.assign(new Error('claude --print exited 1: {"type":"assistant"}'), {
      reason: 'exited 1',
      stdout: '',
      stderr: '',
      ...output
    })

  it('says why the run failed and what stderr says, not the streamed output', () => {
    const failure = failed({ stderr: 'Not logged in\n' })
    const error = modelFailure(failure)

    assert.equal(error.message, 'The model exited 1: Not logged in')
    assert.equal(error.cause, failure)
  })

  it("says the result event's message when stderr says nothing", () => {
    const stdout = [
      JSON.stringify({ type: 'assistant' }),
      JSON.stringify({
        type: 'result',
        subtype: 'error_max_turns',
        result: 'Ran out of turns'
      })
    ].join('\n')

    assert.equal(
      modelFailure(failed({ stdout })).message,
      'The model exited 1: error_max_turns: Ran out of turns'
    )
  })

  it("gives the reason alone when there's no result event, and an error that isn't the run's as it is", () => {
    assert.equal(
      modelFailure(failed({ stdout: 'partial' })).message,
      'The model exited 1.'
    )
    assert.equal(
      modelFailure(new Error('spawn claude ENOENT')).message,
      'spawn claude ENOENT'
    )
  })
})

describe('askModel', () => {
  it('fails, saying why, when the model gives no answer in the shape asked for', async () => {
    const result = { type: 'result', subtype: 'success', result: 'Done' }

    await assert.rejects(
      askModel({
        prompt: 'Apply the rules',
        cwd: '.',
        schema: {},
        tools: [],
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
    const ask = { prompt: 'Analyse', cwd: '.', schema: {}, tools: [] }

    await askModel({ ...ask, onStep: () => {}, effort: 'high', run })
    await askModel({ ...ask, onStep: () => {}, run })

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

    await askModel({
      prompt: 'Analyse',
      cwd: '.',
      schema: {},
      tools: [],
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

    const answer = await askModel({
      prompt: '/doctor prompt-audit',
      cwd: '.',
      tools: [],
      onStep: () => {},
      run
    })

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

    await askModel({
      prompt: 'Analyse',
      cwd: '.',
      schema: {},
      tools: [],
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
})
