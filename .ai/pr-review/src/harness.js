import { askClaude } from './ask-claude.js'
import { askCodex, askOllama } from './ask-codex.js'
import { config } from './config.js'
import { ollamaModel } from './ollama.js'

/**
 * A coding agent the bridge can run headless, on your own plan or machine.
 * @typedef {object} Harness
 * @property {import('./types.js').HarnessName} name - The name it's saved under
 * @property {string} label - What people call it
 * @property {(request: import('./types.js').ModelRequest) => Promise<import('./types.js').ModelAnswer>} ask - How to ask it something
 * @property {() => Promise<Record<import('./types.js').ModelTask, string> | undefined>} models - The model it uses for each kind of run now, or undefined if it has none that will do
 * @property {{ pullRequest: string, commit: string }} credit - How a PR's description and a commit say it wrote them
 */

/** @type {Map<string, Harness>} */
const HARNESSES = new Map(
  [
    {
      name: 'claude',
      label: 'Claude Code',
      ask: askClaude,
      models: async () => config.models.claude,
      credit: {
        pullRequest:
          '🤖 Generated with [Claude Code](https://claude.com/claude-code)',
        commit: 'Co-Authored-By: Claude Code <noreply@anthropic.com>'
      }
    },
    {
      name: 'codex',
      label: 'Codex',
      ask: askCodex,
      models: async () => config.models.codex,
      credit: {
        pullRequest: '🤖 Generated with [Codex](https://openai.com/codex/)',
        commit: 'Co-Authored-By: Codex <noreply@openai.com>'
      }
    },
    {
      name: 'ollama',
      label: 'Ollama / Codex',
      ask: askOllama,
      models: async () => {
        const model = await ollamaModel()
        return model && { review: model, repeats: model, humanComments: model }
      },
      credit: {
        pullRequest:
          '🤖 Generated with [Codex](https://openai.com/codex/) and a local model in Ollama',
        commit: 'Co-Authored-By: Codex <noreply@openai.com>'
      }
    }
  ].map((harness) => [harness.name, harness])
)

/** The coding agent used until another is chosen. */
export const DEFAULT_HARNESS = 'claude'

// Kept here, not passed down, as the runs that read it are started from all
// over the bridge. Each reads it as it starts, so one under way isn't moved.
let chosen = HARNESSES.get(DEFAULT_HARNESS)

/** @returns {Harness[]} Every coding agent there is to choose from */
export const allHarnesses = () => [...HARNESSES.values()]

/**
 * @param {unknown} name - What may be a coding agent's name
 * @returns {name is import('./types.js').HarnessName} Whether it is
 */
export const isHarness = (name) => HARNESSES.has(name)

/**
 * Sets the coding agent every run from now on uses.
 * @param {import('./types.js').HarnessName} name - Its name
 */
export function chooseHarness(name) {
  if (!isHarness(name)) throw new Error(`There is no coding agent "${name}"`)
  chosen = HARNESSES.get(name)
}

/**
 * @param {import('./types.js').HarnessName} name - A coding agent's name
 * @returns {Harness} It
 */
export const harnessNamed = (name) => HARNESSES.get(name)

/** @returns {Harness} The coding agent chosen */
export const chosenHarness = () => chosen

/**
 * @param {import('./types.js').ModelTask} task - A kind of run
 * @returns {Promise<string | undefined>} The model the coding agent chosen would use for it now, if it can tell
 */
export const modelFor = async (task) => {
  const models = await chosen.models().catch(() => undefined)
  return models?.[task]
}

/**
 * Asks the coding agent chosen something, run headless and unattended.
 * @param {import('./types.js').ModelRequest} request - What to ask, and how
 * @returns {Promise<import('./types.js').ModelAnswer>} Its answer, and the exact model that gave it, if it says
 */
export const askNamedModel = (request) => chosen.ask(request)

/**
 * Asks the coding agent chosen something (see askNamedModel).
 * @param {import('./types.js').ModelRequest} request - What to ask, and how
 * @returns {Promise<any>} Its answer
 */
export const askModel = async (request) => (await askNamedModel(request)).answer
