import { appendFile, mkdir, readFile, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

import { config } from './config.js'
import { run as runCommand, childEnv } from './run.js'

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

/** How long run records are kept: more than the page's 5-hour window. */
const KEEP_MS = 24 * 60 * 60 * 1000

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
 * Reads the runs recorded since a time.
 * @param {{ file: string, since: number }} read - Where runs are recorded, and the earliest time (ms) to count
 * @returns {Promise<Array<{ at: number, tokens: number }>>} The runs
 */
async function runsSince({ file, since }) {
  if (!existsSync(file)) {
    return []
  }
  return (await readFile(file, 'utf8'))
    .split('\n')
    .filter(Boolean)
    .flatMap((line) => {
      try {
        const entry = JSON.parse(line)
        return Number.isFinite(entry.at) && Number.isFinite(entry.tokens)
          ? [entry]
          : []
      } catch {
        return []
      }
    })
    .filter(({ at }) => at >= since)
}

/**
 * Adds up the tokens the bridge's Claude runs used in a recent window.
 * @param {{ file: string, windowMs: number, now?: number }} window - Where runs are recorded, how far back to count, and the time now
 * @returns {Promise<number>} The tokens
 */
export async function tokensInWindow({ file, windowMs, now = Date.now() }) {
  const runs = await runsSince({ file, since: now - windowMs })
  return runs.reduce((total, { tokens }) => total + tokens, 0)
}

/**
 * Records a run's tokens.
 * @param {{ file: string, tokens: number, now?: number }} entry - Where runs are recorded, the tokens, and the time now
 */
export async function recordTokens({ file, tokens, now = Date.now() }) {
  await mkdir(dirname(file), { recursive: true })
  await appendFile(file, `${JSON.stringify({ at: now, tokens })}\n`)
}

/**
 * Drops records older than a day, so the file stays small. Run at startup.
 * @param {{ file: string, now?: number }} prune - Where runs are recorded, and the time now
 */
export async function pruneTokens({ file, now = Date.now() }) {
  if (!existsSync(file)) {
    return
  }
  const kept = await runsSince({ file, since: now - KEEP_MS })
  await writeFile(
    file,
    kept.map((entry) => `${JSON.stringify(entry)}\n`).join('')
  )
}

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
      await recordTokens({ file: usageFile, tokens })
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
