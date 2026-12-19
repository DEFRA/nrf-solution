import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'

import { config } from './config.js'

import { rulesEffect } from './rules-effect.js'
import { ruleSections } from './rule-sections.js'
import { run } from './run.js'

/** How far back the rules' history is searched for a version's commit. */
const HISTORY = 100

/**
 * A version of the rules, as reviews recorded them: when it was first seen,
 * and the commit that made it, if it was committed.
 * @typedef {object} RulesVersion
 * @property {string} version - Hash of the rules (see rulesVersionOf in insights.js)
 * @property {string} firstSeen - When a review first read it (YYYY-MM-DD)
 * @property {number} reviews - How many reviews read it
 * @property {RulesCommit} [commit] - The commit that made it; missing if it was never committed (local edits, say), or is older than the history searched
 */

/**
 * @typedef {object} RulesCommit
 * @property {string} sha - Its short SHA
 * @property {string} date - When it was committed (ISO)
 * @property {string} subject - Its message's first line
 */

/**
 * Each rules version reviews read, in the order they were first read. The
 * reviews log only grows, so its order is the order reviews ran in.
 * @param {import('./insights.js').ReviewRecord[]} reviews - Every review recorded
 * @returns {RulesVersion[]} The versions, oldest first
 */
export function versionTimeline(reviews) {
  const versions = new Map()
  for (const { rulesVersion, date } of reviews) {
    if (rulesVersion) {
      const seen = versions.get(rulesVersion) ?? {
        version: rulesVersion,
        firstSeen: date,
        reviews: 0
      }
      versions.set(rulesVersion, { ...seen, reviews: seen.reviews + 1 })
    }
  }
  return [...versions.values()]
}

/**
 * @param {{ cwd: string, args: string[] }} command - Where to run git, and its arguments
 * @returns {Promise<string>} What it printed
 */
const git = ({ cwd, args }) => run({ command: 'git', args, cwd })

/**
 * The rules files at a commit, as rulesVersionOf reads them from disk.
 * @param {{ cwd: string, commit: string }} at - The checkout, and the commit
 * @returns {Promise<Array<{ file: string, text: string }>>} Each rules file's name and contents, by name; none if the commit has no rules folder
 */
async function rulesFilesAt({ cwd, commit }) {
  // A commit that removed or moved the folder has no rules.
  const names = (
    await git({
      cwd,
      args: ['ls-tree', '--name-only', `${commit}:.ai/rules/`]
    }).catch(() => '')
  )
    .split('\n')
    .filter((name) => name.endsWith('.md'))
    .sort()
  return Promise.all(
    names.map(async (file) => ({
      file,
      text: await git({ cwd, args: ['show', `${commit}:.ai/rules/${file}`] })
    }))
  )
}

/**
 * The same hash as rulesVersionOf, of files already read.
 * @param {Array<{ file: string, text: string }>} files - The rules files, by name
 * @returns {string} The first 12 hex digits
 */
const versionOfFiles = (files) => {
  const hash = createHash('sha256')
  for (const { file, text } of files) {
    hash.update(`${file}\0`)
    hash.update(text)
    hash.update('\0')
  }
  return hash.digest('hex').slice(0, 12)
}

/**
 * What's been worked out from the rules' history, which never changes: the
 * rules version at each commit, by full SHA, and the rules changed between
 * two commits, by "from..to".
 * @typedef {{ versions: Record<string, string>, changes: Record<string, string[]> }} HistoryCache
 */

/**
 * @param {string} file - Where the cache is kept
 * @returns {Promise<HistoryCache>} The cache; empty if there's none yet, or it can't be read
 */
async function readCache(file) {
  const cache = await readFile(file, 'utf8')
    .then(JSON.parse)
    .catch(() => ({}))
  return { versions: cache.versions ?? {}, changes: cache.changes ?? {} }
}

/**
 * @param {{ file: string, cache: HistoryCache }} save - Where to keep it, and the cache
 */
async function writeCache({ file, cache }) {
  // A cache that can't be kept only costs the work next time.
  await mkdir(dirname(file), { recursive: true })
    .then(() => writeFile(file, JSON.stringify(cache)))
    .catch(() => {})
}

/**
 * Finds the commit that made each version, searching the rules' history
 * newest first until all are found. A version made by several commits (a
 * revert, say) gets the newest. Each commit's version is worked out once and
 * kept in the cache, so a page only hashes commits made since the last one.
 * @param {{ cwd: string, versions: string[], cacheFile?: string }} lookup - The checkout, the versions to find, and where the cache is kept
 * @returns {Promise<Map<string, RulesCommit>>} The commit of each version found; a version never committed (local edits, say) isn't
 */
export async function ruleCommits({
  cwd,
  versions,
  cacheFile = config.rulesCommitsFile
}) {
  const cache = await readCache(cacheFile)
  const log = await git({
    cwd,
    args: [
      'log',
      // Every branch: the bridge reviews against main's rules, which this
      // checkout's branch may not have merged yet.
      '--all',
      `-${HISTORY}`,
      '--format=%H%x09%h%x09%cI%x09%s',
      '--',
      '.ai/rules'
    ]
  }).catch(() => '')
  const wanted = new Set(versions)
  const found = new Map()
  let hashed = false
  for (const line of log.split('\n').filter(Boolean)) {
    if (wanted.size === 0) break
    const [full, sha, date, subject] = line.split('\t')
    if (!(full in cache.versions)) {
      cache.versions[full] = versionOfFiles(
        await rulesFilesAt({ cwd, commit: full })
      )
      hashed = true
    }
    if (wanted.delete(cache.versions[full])) {
      found.set(cache.versions[full], { sha, date, subject })
    }
  }
  if (hashed) await writeCache({ file: cacheFile, cache })
  return found
}

/**
 * Each section's own text: from its heading to the next heading of any
 * level, so a change to a subsection doesn't count as one to its parent.
 * @param {Array<{ file: string, text: string }>} files - Rules files
 * @returns {Map<string, string>} Each section's own text, by file and heading, e.g. "tests.md > Fixtures"
 */
const sectionTexts = (files) => {
  const lines = new Map(files.map(({ file, text }) => [file, text.split('\n')]))
  const sections = [...ruleSections(files)]
  const startsIn = (file) =>
    sections
      .filter(([, section]) => section.file === file)
      .map(([, { start }]) => start)
  return new Map(
    sections.map(([key, { file, start, end }]) => {
      const next = startsIn(file).find((line) => line > start)
      const ownEnd = next ? Math.min(next - 1, end) : end
      return [
        key,
        lines
          .get(file)
          .slice(start - 1, ownEnd)
          .join('\n')
      ]
    })
  )
}

/**
 * The rules one commit added or changed since another, as findings cite
 * them. Removed rules are left out: no finding can cite them any more. Kept
 * in the cache, as two commits' rules never change.
 * @param {{ cwd: string, from: string, to: string, cacheFile?: string }} change - The checkout, the commits before and after, and where the cache is kept
 * @returns {Promise<string[]>} The rules, e.g. "tests.md > Fixtures"
 */
export async function changedRules({
  cwd,
  from,
  to,
  cacheFile = config.rulesCommitsFile
}) {
  const cache = await readCache(cacheFile)
  const key = `${from}..${to}`
  if (!cache.changes[key]) {
    const [before, after] = await Promise.all(
      [from, to].map(async (commit) =>
        sectionTexts(await rulesFilesAt({ cwd, commit }))
      )
    )
    cache.changes[key] = [...after]
      .filter(([rule, text]) => before.get(rule) !== text)
      .map(([rule]) => rule)
    await writeCache({ file: cacheFile, cache })
  }
  return cache.changes[key]
}

/**
 * The lint categories the last applied analysis targeted, if its changes
 * made this version: applied after the version before it was first read,
 * and no later than this one was.
 * @param {{ lastRun: { date: string, targets?: import('./rules-effect.js').RuleTargets } | null, version: RulesVersion, previous: RulesVersion | undefined }} match - The last applied analysis, the version, and the one before it
 * @returns {string[]} The categories, or none
 */
const lintCategoriesFor = ({ lastRun, version, previous }) =>
  lastRun?.targets &&
  lastRun.date <= version.firstSeen &&
  lastRun.date >= (previous?.firstSeen ?? '')
    ? lastRun.targets.categories
    : []

/**
 * Measures a rules version against the ones before it (see rulesEffect in
 * rules-effect.js): the one asked for, or the latest reviews read. Works
 * for any change to the rules, however it was made: by applying an
 * analysis, by hand, or in a PR.
 * @param {{ findings: import('./insights.js').LoggedFinding[], reviews: import('./insights.js').ReviewRecord[], cwd: string, requested?: string, lastRun: { date: string, targets?: import('./rules-effect.js').RuleTargets } | null, cacheFile?: string }} measure - The findings and reviews, the checkout whose history names the versions, the version asked for, the last applied analysis, and where the history cache is kept
 * @returns {Promise<{ timeline: RulesVersion[], effect: import('./rules-effect.js').RulesEffect | null }>} Every version reviews read, oldest first, and the effect of the one measured
 */
export async function measureRulesVersion({
  findings,
  reviews,
  cwd,
  requested,
  lastRun,
  cacheFile = config.rulesCommitsFile
}) {
  const versions = versionTimeline(reviews)
  const commits = await ruleCommits({
    cwd,
    versions: versions.map(({ version }) => version),
    cacheFile
  })
  const timeline = versions.map((version) =>
    commits.has(version.version)
      ? { ...version, commit: commits.get(version.version) }
      : version
  )
  const version =
    timeline.find((v) => v.version === requested) ?? timeline.at(-1)
  if (!version) return { timeline, effect: null }
  const previous = timeline[timeline.indexOf(version) - 1]
  const changed =
    version.commit && previous?.commit
      ? await changedRules({
          cwd,
          from: previous.commit.sha,
          to: version.commit.sha,
          cacheFile
        }).catch(() => null)
      : null
  return {
    timeline,
    effect: rulesEffect({
      findings,
      reviews,
      timeline,
      version,
      changedRules: changed,
      lintCategories: lintCategoriesFor({ lastRun, version, previous })
    })
  }
}
