import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

import { config } from './config.js'

/**
 * Reads a prompt from prompts/ and fills in its {{placeholders}}. A placeholder
 * with no value is left as it is.
 * @param {{ name: string, values: Record<string, string> }} prompt - The prompt file's name without .md (e.g. review), and the placeholder values
 * @returns {Promise<string>} The prompt
 */
export async function loadPrompt({ name, values }) {
  const template = await readFile(join(config.promptsDir, `${name}.md`), 'utf8')
  return renderPrompt({ template, values })
}

/**
 * Fills in a template's {{placeholders}}.
 * @param {{ template: string, values: Record<string, string> }} prompt - The prompt template, and the placeholder values
 * @returns {string} The prompt
 */
export function renderPrompt({ template, values }) {
  return template.replaceAll(
    /\{\{(\w+)\}\}/g,
    (match, key) => values[key] ?? match
  )
}
