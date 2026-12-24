import { existsSync } from 'node:fs'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { randomUUID } from 'node:crypto'

/**
 * @typedef {{ autoReview: boolean, autoAddress: boolean }} Settings - autoReview also posts the review's comments
 */

/** Each setting is off unless it was saved as on. */
const ALL_OFF = { autoReview: false, autoAddress: false }

/**
 * Reads the settings last chosen on the review page, so the bridge starts as
 * you left it.
 * @param {string} file - Where they're saved
 * @returns {Promise<Settings>} The settings, all off if none are saved or they can't be read
 */
export async function readSettings(file) {
  if (!existsSync(file)) {
    return { ...ALL_OFF }
  }
  try {
    const saved = JSON.parse(await readFile(file, 'utf8'))
    return Object.fromEntries(
      Object.keys(ALL_OFF).map((name) => [name, saved?.[name] === true])
    )
  } catch {
    return { ...ALL_OFF }
  }
}

/**
 * Saves the settings for the next start. They're written to a file of their
 * own and moved into place, so two saves close together can't leave a broken
 * file.
 * @param {{ file: string, settings: Settings }} save - Where to save them, and the settings
 */
export async function writeSettings({ file, settings }) {
  await mkdir(dirname(file), { recursive: true })
  const partial = `${file}.${randomUUID()}.partial`
  await writeFile(partial, JSON.stringify(settings))
  await rename(partial, file)
}
