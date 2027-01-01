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
 * @typedef {{ name: string, capabilities?: string[], context_length?: number }} OllamaModel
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
 * The model a run would use: the one loaded now, or if none is, as Ollama
 * unloads idle ones, the one added last. Only one that can hold a
 * conversation and call tools will do, which an embedding model can't.
 * @param {{ fetch?: typeof globalThis.fetch }} [options] - How to fetch
 * @returns {Promise<{ name: string, isLoaded: boolean } | undefined>} Its name and whether it's loaded, or undefined if there's none that will do; fails if Ollama isn't running
 */
export async function ollamaModel({ fetch = globalThis.fetch } = {}) {
  /** @type {[{ models: OllamaModel[] }, { models: OllamaModel[] }]} */
  const [loaded, all] = await Promise.all(
    ['/api/ps', '/api/tags'].map((path) => ask({ path, fetch }))
  )
  // Listed newest first.
  const usable = all.models
    .filter(({ capabilities = [] }) =>
      ['completion', 'tools'].every((needed) => capabilities.includes(needed))
    )
    .map(({ name }) => name)
  const inUse = loaded.models.find(({ name }) => usable.includes(name))
  const name = inUse?.name ?? usable[0]
  return name ? { name, isLoaded: Boolean(inUse) } : undefined
}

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
