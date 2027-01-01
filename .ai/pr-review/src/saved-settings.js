import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'

import { DEFAULT_HARNESS, isHarness } from './harness.js'
import { replaceFile } from './replace-file.js'

/**
 * @typedef {{ autoReview: boolean, autoAddress: boolean, harness: import('./types.js').HarnessName, ollamaModel: string | null }} Settings - autoReview also posts the review's comments; harness is the coding agent that does the work; ollamaModel is the model picked for it in Ollama, or null for the newest that will do
 */

/** Each switch is off unless it was saved as on. */
const ALL_OFF = { autoReview: false, autoAddress: false }

const DEFAULTS = { ...ALL_OFF, harness: DEFAULT_HARNESS, ollamaModel: null }

/**
 * Reads the settings last chosen on the review page, so the bridge starts as
 * you left it.
 * @param {string} file - Where they're saved
 * @returns {Promise<Settings>} The settings; every switch off and the default coding agent if none are saved or they can't be read
 */
export async function readSettings(file) {
  if (!existsSync(file)) {
    return { ...DEFAULTS }
  }
  try {
    const saved = JSON.parse(await readFile(file, 'utf8'))
    return {
      ...Object.fromEntries(
        Object.keys(ALL_OFF).map((name) => [name, saved?.[name] === true])
      ),
      harness: isHarness(saved?.harness) ? saved.harness : DEFAULT_HARNESS,
      ollamaModel:
        typeof saved?.ollamaModel === 'string' ? saved.ollamaModel : null
    }
  } catch {
    return { ...DEFAULTS }
  }
}

/**
 * Saves the settings for the next start.
 * @param {{ file: string, settings: Settings }} save - Where to save them, and the settings
 * @returns {Promise<void>} Resolves once they're saved
 */
export const writeSettings = ({ file, settings }) =>
  replaceFile({ file, text: JSON.stringify(settings) })
