import { existsSync } from 'node:fs'
import { readdir } from 'node:fs/promises'
import { basename, relative } from 'node:path'

import { config } from './config.js'
import { localDateOf } from './insights.js'
import { run } from './run.js'

/**
 * When an applied analysis's rule changes took effect: when the report
 * applying it saved, committed with the changes, merged to main. Reviews and
 * findings after then were made under the new rules.
 * @typedef {object} RulesUpdate
 * @property {string} id - The applied analysis's ID, its report's file name without .md
 * @property {string} at - When it merged to main (ISO)
 * @property {string} day - That day, locally (YYYY-MM-DD), for records saved before they had a time
 */

/**
 * Where the rules stand: every update merged to main, the latest, and how
 * many analyses have been applied in this checkout but not merged yet.
 * @typedef {object} RulesUpdates
 * @property {RulesUpdate[]} merged - Every update merged to main, oldest first
 * @property {RulesUpdate | null} latest - The latest, or null if none has merged
 * @property {number} unmerged - Analyses applied here whose changes haven't merged to main yet
 */

/**
 * Parses git log's commits, each a NUL, its commit time, then the files it
 * added, one a line.
 * @param {string} log - What git log printed
 * @returns {RulesUpdate[]} An update for each report added, oldest first
 */
const updatesOf = (log) =>
  log
    .split('\0')
    .filter((commit) => commit.trim())
    .flatMap((commit) => {
      const [time, ...files] = commit.trim().split('\n')
      const merged = new Date(time)
      return files
        .filter((file) => file.endsWith('.md'))
        .map((file) => ({
          id: basename(file, '.md'),
          at: merged.toISOString(),
          day: localDateOf(merged)
        }))
    })
    .sort((a, b) => a.at.localeCompare(b.at))

/**
 * When each applied analysis's report reached main: the commit on main's own
 * history (a squash or merge of its PR) that added it. Main is as this
 * checkout last fetched it.
 * @param {{ cwd?: string, dir?: string, git?: typeof run }} [lookup] - The checkout, the applied analyses' folder, and how to run git
 * @returns {Promise<RulesUpdates>} Where the rules stand; nothing merged if git can't say
 */
export async function rulesUpdates({
  cwd = config.solutionDir,
  dir = config.appliedAnalysesDir,
  git = run
} = {}) {
  const log = await git({
    command: 'git',
    args: [
      'log',
      'origin/main',
      '--first-parent',
      '--diff-filter=A',
      '--name-only',
      '--format=%x00%cI',
      '--',
      relative(cwd, dir)
    ],
    cwd
  }).catch(() => '')
  const merged = updatesOf(log)
  const mergedIds = new Set(merged.map(({ id }) => id))
  const applied = existsSync(dir)
    ? (await readdir(dir)).filter((name) => name.endsWith('.md'))
    : []
  return {
    merged,
    latest: merged.at(-1) ?? null,
    unmerged: applied.filter((name) => !mergedIds.has(basename(name, '.md')))
      .length
  }
}
