import { homedir } from 'node:os'
import { join } from 'node:path'

import { config } from './config.js'
import { run as runCommand, childEnv } from './run.js'
import { recordTokens } from './token-log.js'

/**
 * Settings that would send a Claude run anywhere but your Claude Code login
 * (your plan's allowance): an API key or token, another endpoint, or a cloud
 * provider. A run never sees them, so it never bills an API account.
 */
const BILLING_ENV = new Set([
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_AUTH_TOKEN',
  'ANTHROPIC_BASE_URL',
  'CLAUDE_CODE_USE_BEDROCK',
  'CLAUDE_CODE_USE_VERTEX',
  'CLAUDE_CODE_USE_FOUNDRY'
])

/**
 * @param {Record<string, string | undefined>} env - An environment
 * @returns {Record<string, string | undefined>} It without Slack tokens, your Atlassian login or Anthropic API credentials
 */
export const claudeEnv = (env) =>
  Object.fromEntries(
    Object.entries(childEnv(env)).filter(
      ([name]) => !BILLING_ENV.has(name) && !name.startsWith('ATLASSIAN_')
    )
  )

/**
 * The tokens a run used, from claude --output-format json: input, output and
 * tokens written to the cache. Reads from the cache are left out: they're
 * cheap, and would swamp the rest.
 * @param {{ usage?: { input_tokens?: number, output_tokens?: number, cache_creation_input_tokens?: number } }} output - The run's JSON output
 * @returns {number} The tokens
 */
export const tokensUsed = ({ usage = {} }) =>
  (usage.input_tokens ?? 0) +
  (usage.output_tokens ?? 0) +
  (usage.cache_creation_input_tokens ?? 0)

/**
 * The exact model a run used, such as claude-opus-5-5, from claude
 * --output-format json: an alias such as opus says nothing of which version
 * ran. A run can use more than one, such as a small one for housekeeping, so
 * it's the one that wrote the most.
 * @param {{ modelUsage?: Record<string, { outputTokens?: number }> }} output - The run's JSON output
 * @returns {string | undefined} The model, if the output says
 */
export const modelOf = ({ modelUsage = {} }) =>
  Object.entries(modelUsage).toSorted(
    ([, a], [, b]) => (b.outputTokens ?? 0) - (a.outputTokens ?? 0)
  )[0]?.[0]

/**
 * The run's result: its whole stdout with --output-format json, or the last
 * line, the result event, with --output-format stream-json.
 * @param {string | undefined} stdout - The run's stdout
 * @returns {any} The result
 */
export const resultOf = (stdout) =>
  JSON.parse((stdout ?? '').trim().split('\n').at(-1) ?? '')

/**
 * Records the tokens a run used, from its JSON output. Best effort: output
 * that isn't JSON, or a failure to write, only leaves the run uncounted.
 * @param {{ stdout: string | undefined, usageFile: string }} run - The run's stdout, and where runs are recorded
 */
async function recordRunTokens({ stdout, usageFile }) {
  try {
    const tokens = tokensUsed(resultOf(stdout))
    if (tokens > 0) {
      await recordTokens({ file: usageFile, tokens, harness: 'claude' })
    }
  } catch {
    // Only the page's token count misses this run.
  }
}

/** Your own instructions and rules for Claude Code, for every project. */
const YOUR_INSTRUCTIONS = ['CLAUDE.md', join('rules', '**')].map((path) =>
  join(process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), '.claude'), path)
)

/**
 * Leaves your own instructions out of a run, so it works from the team's
 * alone, whosever bridge it is. --setting-sources can't do this: the
 * bridge's workspace is in your home folder, so Claude Code would still find
 * them there as a parent folder's.
 */
const TEAM_INSTRUCTIONS_ONLY = [
  '--settings',
  JSON.stringify({ claudeMdExcludes: YOUR_INSTRUCTIONS })
]

/**
 * Runs headless Claude Code with your login, never an API key, and records
 * the tokens it used, including when it fails or times out after using some.
 * @param {{ args: string[], cwd: string, input: string, timeoutMs: number, onStdout?: (chunk: string) => void, usageFile?: string, run?: typeof runCommand }} claude - Its arguments (with --output-format json or stream-json), where to run it, the prompt, the timeout, what to call with stdout as it arrives, where to record tokens, and how to run commands
 * @returns {Promise<string>} Its stdout
 */
export async function runClaudeCode({
  args,
  cwd,
  input,
  timeoutMs,
  onStdout,
  usageFile = config.usageFile,
  run = runCommand
}) {
  let stdout
  try {
    stdout = await run({
      command: 'claude',
      // First, as the arguments may end with a list of tools.
      args: [...TEAM_INSTRUCTIONS_ONLY, ...args],
      cwd,
      input,
      timeoutMs,
      env: claudeEnv(process.env),
      onStdout
    })
  } catch (error) {
    await recordRunTokens({ stdout: error.stdout, usageFile })
    throw error
  }
  await recordRunTokens({ stdout, usageFile })
  return stdout
}

const STATUS_TIMEOUT_MS = 20 * 1000

/** The sign-ins that use your plan: in a browser, or with a token made for it. Any other bills an API account. */
const PLAN_SIGN_IN = /"authMethod":\s*"(?:claude\.ai|oauth_token)"/

/**
 * Whether Claude Code is signed in to your Claude plan, not in a way that
 * would bill an API account, such as a key from its settings.
 * @param {typeof runCommand} [run] - How to run commands
 * @returns {Promise<boolean>} Whether it is
 */
export async function isOnClaudePlan(run = runCommand) {
  const status = await run({
    command: 'claude',
    args: ['auth', 'status'],
    env: claudeEnv(process.env),
    timeoutMs: STATUS_TIMEOUT_MS
  }).catch((error) => {
    // Not installed: not the same as signed out.
    if (error.code === 'ENOENT') throw error
    return ''
  })
  return /"loggedIn":\s*true/.test(status) && PLAN_SIGN_IN.test(status)
}
