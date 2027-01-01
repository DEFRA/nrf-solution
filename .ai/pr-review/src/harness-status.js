import { isOnClaudePlan } from './claude.js'
import { codexEnv, isOnChatGptPlan } from './codex.js'
import { allHarnesses } from './harness.js'
import { newerVersionOf } from './latest-models.js'
import { run as runCommand } from './run.js'
import { isOlder, versionIn } from './versions.js'

/**
 * What stops a coding agent being used, and the command that fixes it, if one
 * does, or whether signing in from the page does.
 * @typedef {{ problem: string, fix?: string, needsSignIn?: boolean }} NotReady
 */

/**
 * @typedef {object} HarnessStatus
 * @property {import('./types.js').HarnessName} name - The coding agent
 * @property {string} label - What people call it
 * @property {import('./types.js').TaskModels} [models] - The model it uses for each kind of run, if it has one
 * @property {boolean} [needsLoading] - Whether the next run has to load its model first, which doesn't stop it being used
 * @property {import('./types.js').LocalModel[]} [choices] - The models it could use instead, if there's a choice, with their sizes in bytes
 * @property {{ version: string, fix: string }} [newer] - A newer version of it, which may know of newer models, and the command that gets it
 * @property {NotReady} [notReady] - What stops it being used, if anything does
 */

/** The oldest Codex the bridge's sandbox settings and models have been tried with. */
const OLDEST_CODEX = '0.180.0'

const STATUS_TIMEOUT_MS = 20 * 1000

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
          fix: 'claude auth login',
          needsSignIn: true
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
  const version = versionIn(said) ?? '0.0.0'
  if (isOlder({ version, than: OLDEST_CODEX })) {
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
        fix: 'codex login',
        needsSignIn: true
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
 * The models a coding agent uses, or what stops it having any.
 * @param {{ harness: import('./harness.js').Harness, run: typeof runCommand }} lookup - The coding agent, and how to run commands
 * @returns {Promise<Pick<HarnessStatus, 'models' | 'needsLoading' | 'choices' | 'notReady'>>} Either
 */
async function modelsOf({ harness, run }) {
  try {
    return (
      (await harness.uses({ run })) ?? {
        notReady: {
          problem: 'Ollama has no model that can call tools.',
          fix: 'ollama pull gpt-oss:20b'
        }
      }
    )
  } catch (error) {
    return {
      notReady:
        harness.name === 'ollama'
          ? await ollamaUnreachable(run)
          : { problem: `${error.message}.`, fix: `${harness.name} update` }
    }
  }
}

/**
 * Whether each coding agent can be used: installed, signed in to your plan if
 * it uses one, and with a model.
 * @param {{ run?: typeof runCommand, harnesses?: import('./harness.js').Harness[], fetch?: typeof globalThis.fetch }} [options] - How to run commands, the coding agents, and how to fetch
 * @returns {Promise<HarnessStatus[]>} Each, with what stops it if it can't
 */
export const harnessStatuses = ({
  run = runCommand,
  harnesses = allHarnesses(),
  fetch
} = {}) =>
  Promise.all(
    harnesses.map(async (harness) => {
      const { name, label } = harness
      const command = name === 'claude' ? 'claude' : 'codex'
      const [stopped, models, version] = await Promise.all([
        CHECKS[name](run),
        modelsOf({ harness, run }),
        name === 'ollama' ? undefined : newerVersionOf({ command, run, fetch })
      ])
      return {
        name,
        label,
        ...models,
        ...(version && { newer: { version, fix: `${command} update` } }),
        ...(stopped && { notReady: stopped })
      }
    })
  )
