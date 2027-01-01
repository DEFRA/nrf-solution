/** Where Ollama listens, which is where Codex looks for it. */
const OLLAMA_URL = 'http://127.0.0.1:11434'

const ANSWER_TIMEOUT_MS = 5 * 1000

/** Loading a big model from disk can take a while. */
const LOAD_TIMEOUT_MS = 5 * 60 * 1000

/** How long a model stays loaded after it's last used, so a run's next step, or the next run, needn't load it again. */
const KEEP_LOADED = '30m'

/** The fewest tokens of context a run needs: with less, Ollama quietly drops the start of the prompt. */
const MIN_CONTEXT = 64_000

/**
 * A model Ollama has.
 * @typedef {{ name: string, size: number, remote_host?: string, remote_model?: string, capabilities?: string[], context_length?: number }} OllamaModel
 */

/**
 * @param {{ path: string, body?: unknown, timeoutMs?: number, fetch: typeof globalThis.fetch }} call - Ollama's API path, what to post, if anything, how long it may take, and how to fetch
 * @returns {Promise<any>} Its answer
 */
async function ask({ path, body, timeoutMs = ANSWER_TIMEOUT_MS, fetch }) {
  const response = await fetch(`${OLLAMA_URL}${path}`, {
    ...(body && { method: 'POST', body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(timeoutMs)
  })
  const answer = await response.json()
  if (!response.ok) throw new Error(`Ollama: ${answer.error}`)
  return answer
}

/**
 * Whether a model will do for a run: it can hold a conversation and call
 * tools, which an embedding model can't, and runs on this machine, which
 * Ollama's cloud models don't.
 * @param {OllamaModel} model - The model
 * @returns {boolean} Whether it will
 */
const isCapable = ({
  capabilities = [],
  remote_host: host,
  remote_model: of
}) =>
  !host &&
  !of &&
  ['completion', 'tools'].every((needed) => capabilities.includes(needed))

// Kept here, as the coding agent chosen is (see harness.js): each run reads
// it as it starts.
/** @type {string | null} */
let picked = null

/**
 * Sets the model every run on Ollama from now on uses.
 * @param {string | null} name - Its name, or null for the newest that will do
 */
export function chooseOllamaModel(name) {
  picked = name
}

/**
 * @typedef {object} OllamaChoice
 * @property {string} name - The model a run would use: the one picked, or the newest that will do
 * @property {boolean} isLoaded - Whether it's loaded now; Ollama unloads idle ones, and a run loads it again
 * @property {boolean} isGone - Whether it was picked, but Ollama no longer has it
 * @property {import('./types.js').LocalModel[]} choices - Every model that will do, newest first
 */

/**
 * The model a run would use, and those it could. Only some will do (see
 * isCapable).
 * @param {{ fetch?: typeof globalThis.fetch }} [options] - How to fetch
 * @returns {Promise<OllamaChoice | undefined>} Them, or undefined if there's none that will do; fails if Ollama isn't running
 */
export async function ollamaModel({ fetch = globalThis.fetch } = {}) {
  /** @type {[{ models: OllamaModel[] }, { models: OllamaModel[] }]} */
  const [loaded, all] = await Promise.all(
    ['/api/ps', '/api/tags'].map((path) => ask({ path, fetch }))
  )
  // Listed newest first.
  const choices = all.models
    .filter(isCapable)
    .map(({ name, size, capabilities }) => ({
      name,
      size,
      canThink: capabilities.includes('thinking')
    }))
  if (choices.length === 0) return undefined
  const name = picked ?? choices[0].name
  const has = (models) => models.some((model) => model.name === name)
  return {
    name,
    isLoaded: has(loaded.models),
    isGone: !has(choices),
    choices
  }
}

/**
 * @param {string} name - A model's name
 * @returns {string} What to say when it was picked, but is gone
 */
export const goneMessage = (name) =>
  `${name} is no longer in Ollama. Choose another model.`

/**
 * Loads a model, and checks it has room for a run's prompt.
 * @param {{ model: string, fetch?: typeof globalThis.fetch }} load - Its name, and how to fetch
 * @returns {Promise<void>} Resolves once it's ready
 */
export async function loadOllamaModel({ model, fetch = globalThis.fetch }) {
  await ask({
    path: '/api/generate',
    body: { model, keep_alive: KEEP_LOADED, stream: false },
    timeoutMs: LOAD_TIMEOUT_MS,
    fetch
  })
  const { models } = await ask({ path: '/api/ps', fetch })
  const context = models.find(({ name }) => name === model)?.context_length
  if (context && context < MIN_CONTEXT) {
    throw new Error(
      `Ollama has loaded ${model} with room for only ${context} tokens, and a run needs ${MIN_CONTEXT}. Set a longer context length in Ollama's settings.`
    )
  }
}
