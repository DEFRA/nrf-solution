import { childEnv, run as runCommand } from './run.js'

const STATUS_TIMEOUT_MS = 20 * 1000

/**
 * Variables a Codex run never sees: those that would bill an API account
 * instead of your ChatGPT plan, and logins its commands could push or post
 * with. Its sandbox keeps it from the files that hold others.
 */
const LEFT_OUT = new Set([
  'OPENAI_API_KEY',
  'OPENAI_BASE_URL',
  'OPENAI_IDENTITY_TOKEN_FILE',
  'CODEX_API_KEY',
  'CODEX_ACCESS_TOKEN',
  // Where to find a local model, if not on this machine.
  'CODEX_OSS_BASE_URL',
  'CODEX_OSS_PORT',
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_AUTH_TOKEN',
  'GH_TOKEN',
  'GITHUB_TOKEN',
  'SSH_AUTH_SOCK'
])

/**
 * Codex's settings for every run, in place of your own config.toml: no
 * connectors, plugins, browser or web for text planted in a PR to use, and
 * nothing asked for that the sandbox doesn't already allow.
 */
const SETTINGS = [
  'approval_policy="never"',
  'web_search="disabled"',
  'allow_login_shell=false',
  'shell_environment_policy.ignore_default_excludes=false',
  'skills.bundled.enabled=false',
  ...[
    'apps',
    'plugins',
    'browser_use',
    'computer_use',
    'image_generation',
    'goals'
  ].map((feature) => `features.${feature}=false`)
]

/** The arguments that give a run those settings, and not yours. */
export const SETTINGS_ARGS = [
  '--ignore-user-config',
  ...SETTINGS.flatMap((setting) => ['--config', setting])
]

/**
 * @param {Record<string, string | undefined>} env - An environment
 * @returns {Record<string, string | undefined>} It for running Codex: without API keys, logins, Slack tokens or your Atlassian login
 */
export const codexEnv = (env) =>
  Object.fromEntries(
    Object.entries(childEnv(env)).filter(
      ([name]) => !LEFT_OUT.has(name) && !name.startsWith('ATLASSIAN_')
    )
  )

/**
 * Whether Codex is signed in to your ChatGPT plan, not with an API key, which
 * would bill an API account. Codex's own setting for this signs you out if
 * you're on a key, so it's checked here instead.
 * @param {typeof runCommand} [run] - How to run commands
 * @returns {Promise<boolean>} Whether it is
 */
export async function isOnChatGptPlan(run = runCommand) {
  const said = await run({
    // It says on stderr, which run only gives for a command that fails.
    command: 'sh',
    args: ['-c', 'codex login status 2>&1'],
    env: codexEnv(process.env),
    timeoutMs: STATUS_TIMEOUT_MS
  }).catch(() => '')
  return said.includes('Logged in using ChatGPT')
}
