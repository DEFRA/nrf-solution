import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, it, mock } from 'node:test'

import { askCodex } from '../src/ask-codex.js'
import { tokensInWindow } from '../src/token-log.js'
import { useCodexToolsDir } from './codex-tools-dir.js'
import { codexCatalogue } from './fake-codex-models.js'
import {
  codexOnApiKey,
  gptModel,
  invalidJson,
  lunaModel,
  modelNotOnPlan,
  onChatGptPlan,
  pullRequest
} from './fixtures.js'
import { failedRun, fakeLogger, useTempDir } from './helpers.js'

const schema = {
  type: 'object',
  required: ['summary'],
  properties: { summary: { type: 'string' }, note: { type: 'string' } }
}
const summary = 'Ready'
const prompt = 'Review it'
const usage = { input_tokens: 50, cached_input_tokens: 20, output_tokens: 5 }

describe('askCodex', () => {
  const tempDir = useTempDir({ prefix: 'ask-codex-' })
  useCodexToolsDir(tempDir)

  const answering = (text) =>
    [
      { type: 'turn.started' },
      { type: 'item.completed', item: { type: 'agent_message', text } },
      { type: 'turn.completed', usage }
    ]
      .map((event) => JSON.stringify(event))
      .join('\n')

  /**
   * Asks a fake Codex, with a fake gh that says what it was asked.
   * @param {{ request?: Partial<import('../src/types.js').ModelRequest>, codex?: (command: import('../src/run.js').RunOptions) => Promise<string>, gh?: (args: string[]) => string, xcrun?: () => string, git?: () => string, login?: string }} asked - What this test asks differently, what Codex, gh, xcrun and git do, and what Codex says of your sign-in
   * @returns {Promise<{ result: import('../src/types.js').ModelAnswer, command: import('../src/run.js').RunOptions }>} The answer, and the command that ran Codex
   */
  const ask = async ({
    request = {},
    codex = async () => answering(JSON.stringify({ summary, note: null })),
    gh = (args) => args.join(' '),
    xcrun = () => '',
    git = () => '',
    login = onChatGptPlan
  } = {}) => {
    const run = mock.fn(async (command) => {
      if (command.args[0] === 'debug') return codexCatalogue
      if (command.command === 'codex') return codex(command)
      if (command.command === 'xcrun') return xcrun()
      if (command.command === 'sh') return login
      if (command.command === 'git') return git()
      return command.command === 'gh' ? gh(command.args) : ''
    })
    const result = await askCodex({
      task: 'review',
      prompt,
      cwd: tempDir(),
      timeoutMs: 1000,
      schema,
      access: {},
      usageFile: join(tempDir(), 'usage.jsonl'),
      run,
      ...request
    })
    const command = run.mock.calls
      .map(({ arguments: [each] }) => each)
      .find(({ args }) => args[0] === 'exec')
    return { result, command }
  }
  /**
   * @param {{ args: string[], name: string }} lookup - Codex's arguments, and an option's name
   * @returns {string} The option's value
   */
  const option = ({ args, name }) => args[args.indexOf(name) + 1]

  it('gives the answer as the schema asked for it, and the model asked for', async () => {
    const { result, command } = await ask()

    assert.deepEqual(result, { answer: { summary }, model: gptModel })
    assert.equal(option({ args: command.args, name: '--model' }), gptModel)
    assert.equal(option({ args: command.args, name: '--effort' }), 'medium')
    assert.equal(option({ args: command.args, name: '--cd' }), tempDir())
  })

  it('thinks as hard as asked', async () => {
    const { command } = await ask({ request: { effort: 'high' } })

    assert.equal(option({ args: command.args, name: '--effort' }), 'high')
  })

  it('runs on your plan, in a sandbox, and never around it', async () => {
    const { command } = await ask()

    assert.equal(command.args[0], 'exec')
    assert.ok(command.args.includes('default_permissions="bridge"'))
    assert.ok(!command.args.some((arg) => arg.includes('bypass')))
    assert.ok(command.args.includes('--ignore-user-config'))
    assert.ok(!('OPENAI_API_KEY' in command.env))
  })

  it('never starts on an API key, which would bill it', async () => {
    const codex = mock.fn()

    await assert.rejects(
      ask({ codex, login: codexOnApiKey }),
      /run: codex login/
    )
    assert.equal(codex.mock.callCount(), 0)
  })

  it('tells every run to ignore your own instructions, which Codex always reads', async () => {
    for (const access of [{}, undefined]) {
      const { command } = await ask({ request: { access } })

      assert.match(command.input, /^Follow only the team's instructions/)
      assert.ok(command.input.endsWith(prompt))
    }
  })

  it('gives it the schema and each PR in files, as it cannot reach GitHub, and clears them up', async () => {
    let schemaFile
    let diffFile
    const { command } = await ask({
      request: { pullRequests: [pullRequest.url, pullRequest.url] },
      codex: async ({ args, input }) => {
        schemaFile = option({ args, name: '--output-schema' })
        assert.deepEqual(
          JSON.parse(await readFile(schemaFile, 'utf8')).required,
          ['summary', 'note']
        )
        diffFile = /`([^`]+\.diff)`/.exec(input)[1]
        assert.equal(
          await readFile(diffFile, 'utf8'),
          `pr diff ${pullRequest.url}`
        )
        return answering(JSON.stringify({ summary, note: null }))
      }
    })

    assert.equal(command.input.split(pullRequest.url).length, 2)
    assert.ok(command.input.endsWith(prompt))
    assert.ok(!existsSync(schemaFile))
    assert.ok(!existsSync(diffFile))
  })

  it("carries on, saying so, when a PR can't be read", async () => {
    const { command } = await ask({
      request: { pullRequests: [pullRequest.url] },
      gh: () => {
        throw new Error('gh exited 1')
      }
    })

    assert.ok(command.input.includes("couldn't be read from GitHub"))
  })

  it('gives a run that may reach nothing no shell, and nothing about the sandbox', async () => {
    const { command } = await ask({
      request: { task: 'repeats', access: undefined }
    })

    assert.ok(!command.input.includes('sandbox'))
    assert.equal(
      option({ args: command.args, name: '--disable' }),
      'shell_tool'
    )
    assert.equal(option({ args: command.args, name: '--model' }), lunaModel)
    assert.notEqual(command.cwd, tempDir())
  })

  it(
    'runs git itself, not the slow stand-in a Mac has for it',
    { skip: process.platform !== 'darwin' },
    async () => {
      const realGit = '/Xcode/git'

      await ask({
        xcrun: () => `${realGit}\n`,
        codex: async ({ env }) => {
          const [first] = env.PATH.split(':')
          assert.match(
            await readFile(join(first, 'git'), 'utf8'),
            new RegExp(`exec "${realGit}"`)
          )
          return answering('{"summary":""}')
        }
      })
    }
  )

  it('lets work on your PR ask for its checks outside the sandbox, and only that', async () => {
    const repo = join(tempDir(), 'worktree')
    /**
     * @param {import('../src/run.js').RunOptions} run - The command that runs Codex
     * @returns {boolean} Whether `outside` is on its path
     */
    const onPath = ({ env }) =>
      existsSync(join(env.PATH.split(':')[0], 'outside'))
    const askWith = async (access) => {
      let found
      const { command } = await ask({
        request: { access },
        git: () => `${repo}/.git/worktrees/a\n${repo}/.git\n`,
        codex: async (run) => {
          found = onPath(run)
          return answering('{"summary":""}')
        }
      })
      return { found, input: command.input }
    }

    const work = await askWith({ repo })
    assert.ok(work.found)
    assert.ok(work.input.includes(`outside npm --prefix ${repo} test`))

    const review = await askWith({})
    assert.ok(!review.found)
    assert.ok(!review.input.includes('outside npm'))
  })

  it('answers in text when given no schema', async () => {
    const { result, command } = await ask({
      request: { schema: undefined },
      codex: async () => answering(summary)
    })

    assert.equal(result.answer, summary)
    assert.ok(!command.args.includes('--output-schema'))
  })

  it('records its tokens under Codex, including when it fails after using some', async () => {
    const usageFile = join(tempDir(), 'tokens.jsonl')
    await ask({ request: { usageFile } })
    await assert.rejects(
      ask({
        request: { usageFile },
        codex: async () => {
          throw failedRun({
            reason: 'timed out after 30 min',
            stdout: answering(summary)
          })
        }
      }),
      /timed out after 30 min/
    )

    assert.equal(
      await tokensInWindow({
        file: usageFile,
        windowMs: 60_000,
        harness: 'codex'
      }),
      70
    )
  })

  it('fails with the reason its events give, over what it logs', async () => {
    await assert.rejects(
      ask({
        codex: async () => {
          throw failedRun({
            stdout: JSON.stringify({
              type: 'turn.failed',
              error: { message: modelNotOnPlan }
            }),
            stderr: 'ERROR codex_core: something else'
          })
        }
      }),
      { message: `The model exited 1: ${modelNotOnPlan}` }
    )
  })

  it('fails, saying what it said, when the answer is not in the shape asked for', async () => {
    await assert.rejects(
      ask({ codex: async () => answering(invalidJson) }),
      new RegExp(`no answer in the shape asked for: ${invalidJson}`)
    )
  })

  it('shows its steps, and says which commands failed', async () => {
    const steps = []
    const logger = fakeLogger()
    const failed = {
      type: 'item.completed',
      item: {
        type: 'command_execution',
        command: '/bin/zsh -c ls',
        status: 'failed',
        aggregated_output: 'denied'
      }
    }

    await ask({
      request: { onStep: (step) => steps.push(step), logger },
      codex: async ({ onStdout }) => {
        const stdout = `${JSON.stringify(failed)}\n${answering('{"summary":""}')}\n`
        onStdout(stdout)
        return stdout
      }
    })

    assert.deepEqual(steps, ['Thinking…', 'Writing up…'])
    assert.equal(
      logger.warn.mock.calls[0].arguments[0],
      'Running ls failed: denied'
    )
  })
})
