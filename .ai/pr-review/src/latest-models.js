import { tmpdir } from 'node:os'

import { claudeEnv, isOnClaudePlan } from './claude.js'
import { codexEnv } from './codex.js'
import { config } from './config.js'
import { run as runCommand } from './run.js'
import { isOlder, versionIn } from './versions.js'

const ASK_TIMEOUT_MS = 30 * 1000
const REGISTRY_TIMEOUT_MS = 5 * 1000

/** How long a published version is remembered, so opening the panel doesn't ask each time. */
const REMEMBER_MS = 60 * 60 * 1000

/** A kind of model by name alone, such as opus or astra, not an exact ID. */
const KIND = /^[a-z]+$/

/**
 * What Claude Code's short names mean, by its version and the name: only an
 * update changes it.
 * @type {Map<string, Promise<string>>}
 */
const meanings = new Map()

/**
 * Asks Claude Code which model a short name means, as it has no command that
 * says. Its first event does, so it's stopped there, before it answers.
 * @param {{ name: string, run: typeof runCommand }} ask - The name, and how to run commands
 * @returns {Promise<string>} The exact model, e.g. claude-opus-5-6; fails if it doesn't say
 */
async function meaningOf({ name, run }) {
  const stop = new AbortController()
  let model
  let partial = ''
  const onStdout = (chunk) => {
    partial += chunk
    model ??= /"subtype":"init".*?"model":"([^"]+)"/.exec(partial)?.[1]
    if (model) stop.abort()
  }
  const failure = await run({
    command: 'claude',
    args: [
      '--print',
      '--output-format',
      'stream-json',
      '--verbose',
      '--no-session-persistence',
      '--model',
      name,
      '--tools',
      ''
    ],
    cwd: tmpdir(),
    input: 'Say ok',
    env: claudeEnv(process.env),
    timeoutMs: ASK_TIMEOUT_MS,
    onStdout,
    signal: stop.signal
  }).then(
    () => undefined,
    (error) => error
  )
  if (!model) {
    throw new Error(`Claude Code didn't say which model ${name} is`, {
      cause: failure
    })
  }
  return model
}

/**
 * The exact models Claude Code would use now. Its short names mean the
 * latest it knows of, so a run is given those, and this is to show. A name
 * it can't explain is given as it is, as they all are when it isn't signed in
 * to your plan.
 * @param {{ run?: typeof runCommand }} [options] - How to run commands
 * @returns {Promise<import('./types.js').TaskModels>} The model for each kind of run
 */
export async function claudeModels({ run = runCommand } = {}) {
  const names = config.models.claude
  // Asking starts a run, which must only ever be on your plan.
  if (!(await isOnClaudePlan(run).catch(() => false))) return names
  const version = await run({
    command: 'claude',
    args: ['--version'],
    env: claudeEnv(process.env),
    timeoutMs: ASK_TIMEOUT_MS
  }).catch(() => '')
  const exact = async (name) => {
    if (!version || !KIND.test(name)) return name
    const key = `${version} ${name}`
    if (!meanings.has(key)) meanings.set(key, meaningOf({ name, run }))
    try {
      return await meanings.get(key)
    } catch {
      meanings.delete(key)
      return name
    }
  }
  return eachTask({ names, exact })
}

/**
 * @param {{ names: import('./types.js').TaskModels, exact: (name: string) => Promise<string> | string }} lookup - The name of the model for each kind of run, and how to find the exact one
 * @returns {Promise<import('./types.js').TaskModels>} The exact ones
 */
const eachTask = async ({ names, exact }) =>
  Object.fromEntries(
    await Promise.all(
      Object.entries(names).map(async ([task, name]) => [
        task,
        await exact(name)
      ])
    )
  )

/**
 * The exact models Codex would use now: for each kind, such as astra, the
 * newest it lists for your account, or the review model's if it lists none.
 * @param {{ run?: typeof runCommand }} [options] - How to run commands
 * @returns {Promise<import('./types.js').TaskModels>} The model for each kind of run; fails if it lists none for reviews
 */
export async function codexModels({ run = runCommand } = {}) {
  const names = config.models.codex
  if (!Object.values(names).some((name) => KIND.test(name))) return names
  const { models } = await run({
    command: 'codex',
    // Your own settings may name another provider, with other models.
    args: ['debug', 'models', '--config', 'model_provider="openai"'],
    env: codexEnv(process.env),
    timeoutMs: ASK_TIMEOUT_MS
  })
    .then(JSON.parse)
    .catch((cause) => {
      // Its output is long, and no help on the page.
      throw new Error("Codex couldn't say which models it has", { cause })
    })
  const listed = models
    .filter(({ visibility }) => visibility === 'list')
    .map(({ slug }) => slug)
  const found = (name) =>
    KIND.test(name) ? newestOf({ kind: name, models: listed }) : name
  const review = found(names.review)
  if (!review) throw new Error(`Codex lists no ${names.review} model`)
  // An account without one of the lesser kinds uses the review model for it.
  const exact = (name) => found(name) ?? review
  return eachTask({ names, exact })
}

/**
 * @param {{ kind: string, models: string[] }} find - A kind of OpenAI model, and the models there are, e.g. gpt-6.3-astra
 * @returns {string | undefined} The newest of that kind
 */
function newestOf({ kind, models }) {
  const versionOf = (model) =>
    new RegExp(`^gpt-([\\d.]+)-${kind}$`).exec(model)?.[1]
  return models
    .filter(versionOf)
    .reduce(
      (newest, model) =>
        newest &&
        !isOlder({ version: versionOf(newest), than: versionOf(model) })
          ? newest
          : model,
      undefined
    )
}

/** The newest published version of each coding agent, and when it was read. */
const published = new Map()

/**
 * @param {{ name: string, fetch: typeof globalThis.fetch }} lookup - An npm package, and how to fetch
 * @returns {Promise<string | undefined>} Its newest version, or undefined if npm can't be asked
 */
async function newestPublished({ name, fetch }) {
  const known = published.get(name)
  if (known && Date.now() - known.at < REMEMBER_MS) return known.version
  try {
    const response = await fetch(`https://registry.npmjs.org/${name}/latest`, {
      signal: AbortSignal.timeout(REGISTRY_TIMEOUT_MS)
    })
    const { version } = await response.json()
    if (version) published.set(name, { version, at: Date.now() })
    return version
  } catch {
    // Offline, say: only the panel's hint is missed.
    return undefined
  }
}

const PACKAGES = { claude: '@anthropic-ai/claude-code', codex: '@openai/codex' }

/**
 * Whether there's a newer version of a coding agent than the one here, as
 * each only knows the models there were when it came out.
 * @param {{ command: 'claude' | 'codex', run?: typeof runCommand, fetch?: typeof globalThis.fetch }} check - Its command, how to run commands, and how to fetch
 * @returns {Promise<string | undefined>} The newer version, if there is one
 */
export async function newerVersionOf({
  command,
  run = runCommand,
  fetch = globalThis.fetch
}) {
  const [said, newest] = await Promise.all([
    run({
      command,
      args: ['--version'],
      env:
        command === 'claude' ? claudeEnv(process.env) : codexEnv(process.env),
      timeoutMs: ASK_TIMEOUT_MS
    }).catch(() => ''),
    newestPublished({ name: PACKAGES[command], fetch })
  ])
  const version = versionIn(said)
  return version && newest && isOlder({ version, than: newest })
    ? newest
    : undefined
}
