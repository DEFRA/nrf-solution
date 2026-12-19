import { createHash } from 'node:crypto'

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

/** Versions already matched to their commit, which never changes. */
const knownCommits = new Map()

/** Versions no commit made, as of the newest rules commit searched. */
const uncommitted = { head: '', versions: new Set() }

/**
 * Searches the rules' history, newest first, for the commit that made each
 * version, stopping once all are found.
 * @param {{ cwd: string, wanted: Set<string> }} search - The checkout, and the versions still to find, which it removes as it finds them
 */
async function searchHistory({ cwd, wanted }) {
  const log = await git({
    cwd,
    args: [
      'log',
      // Every branch: the bridge reviews against main's rules, which this
      // checkout's branch may not have merged yet.
      '--all',
      `-${HISTORY}`,
      '--format=%h%x09%cI%x09%s',
      '--',
      '.ai/rules'
    ]
  }).catch(() => '')
  for (const line of log.split('\n').filter(Boolean)) {
    const [sha, date, subject] = line.split('\t')
    const version = versionOfFiles(await rulesFilesAt({ cwd, commit: sha }))
    if (wanted.delete(version)) {
      knownCommits.set(version, { sha, date, subject })
    }
    if (wanted.size === 0) break
  }
}

/**
 * Finds the commit that made each version (see searchHistory). A version
 * no commit made is remembered until the rules get a new commit, so pages
 * don't search the whole history every time. A version made by several
 * commits (a revert, say) gets the newest.
 * @param {{ cwd: string, versions: string[] }} lookup - The checkout, and the versions to find
 * @returns {Promise<Map<string, RulesCommit>>} The commit of each version found
 */
export async function ruleCommits({ cwd, versions }) {
  const head = (
    await git({
      cwd,
      args: ['log', '--all', '-1', '--format=%h', '--', '.ai/rules']
    }).catch(() => '')
  ).trim()
  if (head !== uncommitted.head) {
    uncommitted.head = head
    uncommitted.versions.clear()
  }
  const wanted = new Set(
    versions.filter(
      (version) =>
        !knownCommits.has(version) && !uncommitted.versions.has(version)
    )
  )
  if (wanted.size > 0) {
    await searchHistory({ cwd, wanted })
    wanted.forEach((version) => uncommitted.versions.add(version))
  }
  return new Map(
    versions
      .filter((version) => knownCommits.has(version))
      .map((version) => [version, knownCommits.get(version)])
  )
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
 * them. Removed rules are left out: no finding can cite them any more.
 * @param {{ cwd: string, from: string, to: string }} change - The checkout, and the commits before and after
 * @returns {Promise<string[]>} The rules, e.g. "tests.md > Fixtures"
 */
export async function changedRules({ cwd, from, to }) {
  const [before, after] = await Promise.all(
    [from, to].map(async (commit) =>
      sectionTexts(await rulesFilesAt({ cwd, commit }))
    )
  )
  return [...after]
    .filter(([key, text]) => before.get(key) !== text)
    .map(([key]) => key)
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
 * @param {{ findings: import('./insights.js').LoggedFinding[], reviews: import('./insights.js').ReviewRecord[], cwd: string, requested?: string, lastRun: { date: string, targets?: import('./rules-effect.js').RuleTargets } | null }} measure - The findings and reviews, the checkout whose history names the versions, the version asked for, and the last applied analysis
 * @returns {Promise<{ timeline: RulesVersion[], effect: import('./rules-effect.js').RulesEffect | null }>} Every version reviews read, oldest first, and the effect of the one measured
 */
export async function measureRulesVersion({
  findings,
  reviews,
  cwd,
  requested,
  lastRun
}) {
  const versions = versionTimeline(reviews)
  const commits = await ruleCommits({
    cwd,
    versions: versions.map(({ version }) => version)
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
          to: version.commit.sha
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
