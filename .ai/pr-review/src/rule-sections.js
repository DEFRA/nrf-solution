import { existsSync } from 'node:fs'
import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'

/**
 * A heading in a rules file, with the lines its section covers.
 * @typedef {object} RuleSection
 * @property {string} file - The rules file, e.g. tests.md
 * @property {string} [repo] - The submodule the file is in, e.g. impact-assessor; missing for nrf-solution's own
 * @property {number} start - The heading's line, from 1
 * @property {number} end - The section's last line, before the next heading at the same level or higher
 */

/**
 * Finds every heading in some rules files, skipping lines in code blocks.
 * @param {Array<{ file: string, text: string }>} files - Each rules file's name and contents
 * @returns {Map<string, RuleSection>} Each heading's section, by file and heading, e.g. "tests.md > Fixtures"
 */
export function ruleSections(files) {
  const sections = new Map()
  for (const { file, text } of files) {
    const lines = text.split('\n')
    const headings = []
    let inCode = false
    lines.forEach((line, index) => {
      if (line.startsWith('```')) inCode = !inCode
      const heading = !inCode && /^(#+)\s+(.+?)\s*$/.exec(line)
      if (heading) {
        headings.push({
          level: heading[1].length,
          text: heading[2],
          line: index + 1
        })
      }
    })
    headings.forEach((heading, index) => {
      const next = headings
        .slice(index + 1)
        .find(({ level }) => level <= heading.level)
      sections.set(`${file} > ${heading.text}`, {
        file,
        start: heading.line,
        end: next ? next.line - 1 : lines.length
      })
    })
  }
  return sections
}

/**
 * @param {string} rulesDir - The rules folder
 * @returns {Promise<Map<string, RuleSection>>} Every heading's section in its markdown files
 */
export async function readRuleSections(rulesDir) {
  const names = (await readdir(rulesDir)).filter((name) => name.endsWith('.md'))
  return ruleSections(
    await Promise.all(
      names.map(async (file) => ({
        file,
        text: await readFile(join(rulesDir, file), 'utf8')
      }))
    )
  )
}

/**
 * Every rule's section in a checkout: nrf-solution's, then any submodule's
 * own, such as impact-assessor's Python rules. Findings name a rule by its
 * file alone, or by its path, so a submodule's is found by either; where
 * both have a file and heading of the same name, the file alone means
 * nrf-solution's.
 * @param {{ cwd: string, rulesPath: string, submodules: string[] }} checkout - The checkout, where a repo's rules are in it, and its submodules' paths
 * @returns {Promise<Map<string, RuleSection>>} Every heading's section
 */
export async function readAllRuleSections({ cwd, rulesPath, submodules }) {
  const sections = await readRuleSections(join(cwd, rulesPath))
  for (const repo of submodules) {
    const rulesDir = join(cwd, repo, rulesPath)
    if (!existsSync(rulesDir)) continue
    for (const [key, section] of await readRuleSections(rulesDir)) {
      const found = { ...section, repo }
      sections.set(`${join(repo, rulesPath)}/${key}`, found)
      if (!sections.has(key)) sections.set(key, found)
    }
  }
  return sections
}
