import { isOnClaudePlan } from './claude.js'
import { codexEnv, isOnChatGptPlan } from './codex.js'
import { allHarnesses } from './harness.js'
import { run as runCommand } from './run.js'

/**
 * What stops a coding agent being used, and the command that fixes it.
 * @typedef {{ problem: string, fix: string }} NotReady
 */

/**
 * @typedef {object} HarnessStatus
 * @property {import('./types.js').HarnessName} name - The coding agent
 * @property {string} label - What people call it
 * @property {Record<import('./types.js').ModelTask, string>} [models] - The model it uses for each kind of run, if it has one
 * @property {boolean} [needsLoading] - Whether the next run has to load its model first, which doesn't stop it being used
 * @property {NotReady} [notReady] - What stops it being used, if anything does
 */

/** The oldest Codex the bridge's sandbox settings and models have been tried with. */
const OLDEST_CODEX = '0.180.0'

const STATUS_TIMEOUT_MS = 20 * 1000

/**
 * @param {string} version - A version, e.g. 0.180.0
 * @returns {number[]} Its parts
 */
const partsOf = (version) => version.split('.').map(Number)

/**
 * @param {{ version: string, oldest: string }} versions - A version, and the oldest allowed
 * @returns {boolean} Whether it's older
 */
function isOlder({ version, oldest }) {
  const found = partsOf(version)
  const differs = partsOf(oldest).map((part, at) => (found[at] ?? 0) - part)
  return (differs.find((difference) => difference !== 0) ?? 0) < 0
}

/**
 * Runs a status command, which may exit with an error to say you're signed
 * out.
 * @param {{ command: string, args: string[], env: Record<string, string | undefined>, run: typeof runCommand }} check - The command, its environment, and how to run it
 * @returns {Promise<string | undefined>} What it printed, or undefined if it isn't installed
 */
const printed = async ({ run, ...command }) =>
  run({ ...command, timeoutMs: STATUS_TIMEOUT_MS }).catch((error) => {
    if (error.code === 'ENOENT') return undefined
    return error.stdout ?? ''
  })

/**
 * @param {typeof runCommand} run - How to run commands
 * @returns {Promise<NotReady | undefined>} What stops Claude Code being used, if anything does
 */
async function claudeNotReady(run) {
  try {
    return (await isOnClaudePlan(run))
      ? undefined
      : {
          problem: "Claude Code isn't signed in to your Claude plan.",
          fix: 'claude auth login'
        }
  } catch {
    return {
      problem: "Claude Code isn't installed.",
      fix: 'npm install -g @anthropic-ai/claude-code'
    }
  }
}

/**
 * @param {typeof runCommand} run - How to run commands
 * @returns {Promise<NotReady | undefined>} What stops Codex running, whatever model it uses, if anything does
 */
async function codexMissing(run) {
  const env = codexEnv(process.env)
  const said = await printed({
    command: 'codex',
    args: ['--version'],
    env,
    run
  })
  if (said === undefined) {
    return {
      problem: "Codex isn't installed.",
      fix: 'npm install -g @openai/codex'
    }
  }
  const version = /\d+\.\d+\.\d+/.exec(said)?.[0] ?? '0.0.0'
  if (isOlder({ version, oldest: OLDEST_CODEX })) {
    return {
      problem: `Codex ${version} is too old: it needs ${OLDEST_CODEX} or later.`,
      fix: 'codex update'
    }
  }
  return undefined
}

/**
 * @param {typeof runCommand} run - How to run commands
 * @returns {Promise<NotReady | undefined>} What stops Codex being used on your plan, if anything does
 */
async function codexNotReady(run) {
  const missing = await codexMissing(run)
  if (missing) return missing
  return (await isOnChatGptPlan(run))
    ? undefined
    : {
        problem: "Codex isn't signed in to your ChatGPT plan.",
        fix: 'codex login'
      }
}

const CHECKS = {
  claude: claudeNotReady,
  codex: codexNotReady,
  ollama: codexMissing
}

/**
 * @param {typeof runCommand} run - How to run commands
 * @returns {Promise<NotReady>} Why Ollama can't be reached
 */
async function ollamaUnreachable(run) {
  const installed = await printed({
    command: 'ollama',
    args: ['--version'],
    env: process.env,
    run
  })
  return installed === undefined
    ? {
        problem: "Ollama isn't installed.",
        fix:
          process.platform === 'darwin'
            ? 'brew install ollama'
            : 'curl -fsSL https://ollama.com/install.sh | sh'
      }
    : { problem: "Ollama isn't running.", fix: 'ollama serve' }
}

/**
 * The models a coding agent uses, or what stops it having any: only Ollama's
 * can be missing.
 * @param {{ harness: import('./harness.js').Harness, run: typeof runCommand }} lookup - The coding agent, and how to run commands
 * @returns {Promise<Pick<HarnessStatus, 'models' | 'needsLoading' | 'notReady'>>} Either
 */
async function modelsOf({ harness, run }) {
  try {
    return (
      (await harness.uses()) ?? {
        notReady: {
          problem: 'Ollama has no model that can call tools.',
          fix: 'ollama pull gpt-oss:20b'
        }
      }
    )
  } catch {
    return { notReady: await ollamaUnreachable(run) }
  }
}

/**
 * Whether each coding agent can be used: installed, signed in to your plan if
 * it uses one, and with a model.
 * @param {{ run?: typeof runCommand, harnesses?: import('./harness.js').Harness[] }} [options] - How to run commands, and the coding agents
 * @returns {Promise<HarnessStatus[]>} Each, with what stops it if it can't
 */
export const harnessStatuses = ({
  run = runCommand,
  harnesses = allHarnesses()
} = {}) =>
  Promise.all(
    harnesses.map(async (harness) => {
      const { name, label } = harness
      const [stopped, models] = await Promise.all([
        CHECKS[name](run),
        modelsOf({ harness, run })
      ])
      return { name, label, ...models, ...(stopped && { notReady: stopped }) }
    })
  )
