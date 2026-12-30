import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { describe, it, mock } from 'node:test'

import {
  claudeEnv,
  pruneTokens,
  recordTokens,
  runClaudeCode,
  tokensInWindow,
  modelOf,
  tokensUsed
} from '../src/claude.js'
import { haikuModel, invalidJson, opusModel } from './fixtures.js'
import { useTempDir } from './helpers.js'

const HOUR = 60 * 60 * 1000
const fiveHours = 5 * HOUR
const now = Date.parse('2026-12-16T18:00:00Z')

describe('claudeEnv', () => {
  it('leaves out Slack tokens, the Atlassian login and Anthropic API credentials, and keeps the rest', () => {
    const env = claudeEnv({
      PATH: '/bin',
      SLACK_BOT_TOKEN: 'slack',
      ATLASSIAN_TOKEN: 'atlassian',
      ANTHROPIC_API_KEY: 'key',
      ANTHROPIC_AUTH_TOKEN: 'token',
      ANTHROPIC_BASE_URL: 'https://proxy',
      CLAUDE_CODE_USE_BEDROCK: '1',
      CLAUDE_CODE_USE_VERTEX: '1',
      CLAUDE_CODE_USE_FOUNDRY: '1',
      ANTHROPIC_MODEL: 'opus'
    })

    assert.deepEqual(env, { PATH: '/bin', ANTHROPIC_MODEL: 'opus' })
  })
})

describe('tokensUsed', () => {
  it('adds input, output and cache writes, leaving out cache reads', () => {
    const usage = {
      input_tokens: 10,
      output_tokens: 200,
      cache_creation_input_tokens: 3000,
      cache_read_input_tokens: 40000
    }

    assert.equal(tokensUsed({ usage }), 3210)
  })

  it('is nothing for output with no usage', () => {
    assert.equal(tokensUsed({}), 0)
  })
})

describe('the token log', () => {
  const tempDir = useTempDir({ prefix: 'tokens-' })

  it('totals only the runs in the window', async () => {
    const file = join(tempDir(), 'window.jsonl')
    await recordTokens({ file, tokens: 100, now: now - 6 * HOUR })
    await recordTokens({ file, tokens: 20, now: now - 4 * HOUR })
    await recordTokens({ file, tokens: 3, now: now - HOUR })

    assert.equal(await tokensInWindow({ file, windowMs: fiveHours, now }), 23)
  })

  it('is nothing before any run, and skips broken lines', async () => {
    const file = join(tempDir(), 'broken.jsonl')
    assert.equal(await tokensInWindow({ file, windowMs: fiveHours, now }), 0)

    await writeFile(file, `{\n${JSON.stringify({ at: now, tokens: 5 })}\n`)

    assert.equal(await tokensInWindow({ file, windowMs: fiveHours, now }), 5)
  })

  it('drops runs older than a day when pruned', async () => {
    const file = join(tempDir(), 'prune.jsonl')
    await recordTokens({ file, tokens: 1, now: now - 25 * HOUR })
    await recordTokens({ file, tokens: 2, now: now - HOUR })

    await pruneTokens({ file, now })

    assert.equal(
      await readFile(file, 'utf8'),
      `${JSON.stringify({ at: now - HOUR, tokens: 2 })}\n`
    )
  })

  it('runs Claude without API credentials and records its tokens', async () => {
    const usageFile = join(tempDir(), 'run.jsonl')
    const stdout = JSON.stringify({
      usage: { input_tokens: 7, output_tokens: 8 }
    })
    const run = mock.fn(async () => stdout)

    const result = await runClaudeCode({
      args: ['--print'],
      cwd: tempDir(),
      input: 'prompt',
      timeoutMs: 1000,
      usageFile,
      run
    })

    assert.equal(result, stdout)
    const [options] = run.mock.calls[0].arguments
    assert.equal(options.command, 'claude')
    assert.equal(options.args.at(-1), '--print')
    assert.deepEqual(options.env, claudeEnv(process.env))
    assert.equal(
      await tokensInWindow({ file: usageFile, windowMs: fiveHours }),
      15
    )
  })

  it('leaves your own CLAUDE.md and rules out of the run', async () => {
    const run = mock.fn(async () => '{}')

    await runClaudeCode({
      args: ['--print'],
      cwd: tempDir(),
      input: 'prompt',
      timeoutMs: 1000,
      usageFile: join(tempDir(), 'instructions.jsonl'),
      run
    })

    const { args } = run.mock.calls[0].arguments[0]
    const settings = JSON.parse(args[args.indexOf('--settings') + 1])
    const yours = process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), '.claude')
    assert.deepEqual(settings.claudeMdExcludes, [
      join(yours, 'CLAUDE.md'),
      join(yours, 'rules', '**')
    ])
  })

  it('records the tokens of a run that fails, then passes the failure on', async () => {
    const usageFile = join(tempDir(), 'failed.jsonl')
    const failure = Object.assign(new Error('timed out'), {
      stdout: JSON.stringify({ usage: { output_tokens: 9 } })
    })

    await assert.rejects(
      runClaudeCode({
        args: [],
        cwd: tempDir(),
        input: '',
        timeoutMs: 1,
        usageFile,
        run: async () => {
          throw failure
        }
      }),
      failure
    )
    assert.equal(
      await tokensInWindow({ file: usageFile, windowMs: fiveHours }),
      9
    )
  })

  it('records the tokens from the result event, the last line, of streamed output', async () => {
    const usageFile = join(tempDir(), 'streamed.jsonl')
    const stdout = [
      JSON.stringify({ type: 'assistant', message: { content: [] } }),
      JSON.stringify({ type: 'result', usage: { output_tokens: 4 } })
    ].join('\n')
    const onStdout = () => {}
    const run = mock.fn(async () => `${stdout}\n`)

    await runClaudeCode({
      args: [],
      cwd: tempDir(),
      input: '',
      timeoutMs: 1,
      onStdout,
      usageFile,
      run
    })

    assert.equal(run.mock.calls[0].arguments[0].onStdout, onStdout)
    assert.equal(
      await tokensInWindow({ file: usageFile, windowMs: fiveHours }),
      4
    )
  })

  it("records nothing for output that isn't JSON or used no tokens", async () => {
    const usageFile = join(tempDir(), 'nothing.jsonl')
    for (const stdout of [invalidJson, JSON.stringify({ usage: {} })]) {
      assert.equal(
        await runClaudeCode({
          args: [],
          cwd: tempDir(),
          input: '',
          timeoutMs: 1,
          usageFile,
          run: async () => stdout
        }),
        stdout
      )
    }
    assert.equal(
      await tokensInWindow({ file: usageFile, windowMs: fiveHours }),
      0
    )
  })
})

describe('modelOf', () => {
  it('gives the model that wrote the most, as a run can use a small one too', () => {
    const modelUsage = {
      [haikuModel]: { outputTokens: 40 },
      [opusModel]: { outputTokens: 2100 }
    }

    assert.equal(modelOf({ modelUsage }), opusModel)
  })

  it("gives nothing when the output doesn't say", () => {
    assert.equal(modelOf({}), undefined)
  })
})
