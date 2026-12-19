import { createHash, randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import { appendFile, readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'

import { repoOf } from './insights-filters.js'

/** Marks the finding an inline comment came from, invisibly in GitHub's markdown. */
const FINDING_MARKER = /<!-- nrf-finding:([0-9a-f]+) -->/

/**
 * A finding's JSON schema properties, as reviews return them and the
 * findings recorder checks them.
 */
export const FINDING_PROPERTIES = {
  file: { type: 'string' },
  line: { type: ['integer', 'null'] },
  severity: { enum: ['blocker', 'suggestion', 'nit'] },
  concern: {
    enum: [
      'readability',
      'maintainability',
      'correctness',
      'security',
      'accessibility',
      'performance'
    ]
  },
  ruleNotFollowed: { type: 'boolean' },
  area: {
    enum: [
      'javascript',
      'html',
      'styling',
      'tests',
      'python',
      'sql-migrations',
      'config-infra',
      'docs'
    ]
  },
  preventableBy: { enum: ['lint', 'rule', 'none'] },
  category: { type: 'string' },
  rule: { type: ['string', 'null'] },
  ruleStatus: { enum: ['covered', 'unclear', 'missing', 'one-off'] },
  summary: { type: 'string' },
  proposedRule: { type: ['string', 'null'] },
  comment: { type: 'string' },
  startLine: { type: ['integer', 'null'] }
}

/** What findings are counted by: their classifications, and the stage they were found at. */
export const BREAKDOWN_KEYS = [
  'severity',
  'concern',
  'area',
  'preventableBy',
  'stage'
]

/** Where a finding can be caught: while the code was being written, or in a PR. */
const STAGES = /** @type {const} */ (['coding', 'pr'])

/** Every value each breakdown can take, so the summary can show those no finding has yet. */
const BREAKDOWN_VALUES = {
  ...Object.fromEntries(
    BREAKDOWN_KEYS.filter((key) => key in FINDING_PROPERTIES).map((key) => [
      key,
      FINDING_PROPERTIES[key].enum
    ])
  ),
  stage: STAGES
}

/** What the summary breaks findings down by: the breakdown, the category and the rule file. */
const DIMENSIONS = [...BREAKDOWN_KEYS, 'category', 'ruleFile']

/**
 * @typedef {'fixed' | 'disputed' | 'ignored'} Outcome
 * @typedef {'review' | 'recheck' | 'skill' | 'migrated'} FindingSource - Which run found a finding: the bridge's first review, its follow-up check, the review skill run by hand or by a coding agent, or a review collated before findings were logged one by one (whose file and commit weren't kept)
 * @typedef {typeof STAGES[number]} Stage - Whether a finding was caught while the code was being written, or once it was in a PR
 */

/**
 * One finding as the findings log records it: its classifications, where it
 * was found and against which rules, but not the comment posted.
 * @typedef {Omit<import('./types.js').Finding, 'comment' | 'startLine' | 'pr' | 'id'> & FindingRecordContext} FindingRecord
 */

/**
 * @typedef {object} FindingRecordContext
 * @property {string} id - Ties it to its GitHub comment, and to outcomes
 * @property {string} date - When it was found (YYYY-MM-DD)
 * @property {string} ref - The PR it was found on (e.g. nrf-frontend#665), or the branch (e.g. nrf-frontend@NRF2-123-quote-email)
 * @property {Stage} stage - Whether it was caught while coding or in a PR
 * @property {string} headSha - The commit reviewed
 * @property {string | null} rulesVersion - Hash of the rules the review read
 * @property {FindingSource} source - Which run found it
 * @property {string | null} ruleFile - The rule's file, e.g. tests.md
 * @property {string} [model] - The model the review ran on, e.g. opus
 */

/**
 * A finding collated before findings were logged one by one: its file and
 * commit weren't kept, so they're null. Its classifications were filled in by
 * hand when it was migrated.
 * @typedef {Omit<FindingRecord, 'headSha' | 'file' | 'line' | 'source'> & { source: 'migrated', headSha: null, file: null, line: null }} MigratedFindingRecord
 */

/**
 * A line of the findings log: a finding as recorded, or one migrated.
 * @typedef {FindingRecord | MigratedFindingRecord} LoggedFinding
 */

/**
 * One review, as the reviews log records it, so reviews that found nothing
 * still count.
 * @typedef {object} ReviewRecord
 * @property {string} date - When it ran (YYYY-MM-DD)
 * @property {string | null} ref - The PR or branch reviewed, or null for a migrated review
 * @property {Stage} stage - Whether it ran while coding or on a PR
 * @property {FindingSource} source - Which run it was
 * @property {number | null} findings - How many findings it recorded, or null for a migrated review
 * @property {string} [model] - The model it ran on, e.g. opus or sonnet, to compare what each finds; missing for reviews recorded before it was
 * @property {string} [effort] - The effort it ran at, e.g. low, if one was set
 * @property {string | null} [rulesVersion] - Hash of the rules it read (see rulesVersionOf), so reviews can be compared across rule changes however they were made
 * @property {string} [headSha] - The commit reviewed
 * @property {number} [linesChanged] - Lines the PR or branch adds and removes, to compare reviews of different sizes
 * @property {string} [prOpenedAt] - When the PR was opened (ISO), to tell code written before a rule change from code written after
 */

/**
 * @typedef {Pick<ReviewRecord, 'model' | 'effort' | 'rulesVersion' | 'headSha' | 'linesChanged' | 'prOpenedAt'>} ReviewContext - What a review record notes about how and what it reviewed, where known
 */

/**
 * The findings and reviews logs, which patterns are worked out from.
 * @typedef {object} InsightLogs
 * @property {LoggedFinding[]} findings - Every finding recorded, in the order the log holds them
 * @property {ReviewRecord[]} reviews - Every review recorded
 */

/**
 * @param {Omit<ReviewRecord, 'findings'> & { findings: unknown[] }} review - The review, with the findings it recorded; context it wasn't told is left out
 * @returns {ReviewRecord} Its line in the reviews log
 */
export const reviewRecord = ({
  date,
  ref,
  stage,
  source,
  findings,
  ...context
}) => ({
  date,
  ref,
  stage,
  source,
  findings: findings.length,
  ...Object.fromEntries(
    Object.entries(context).filter(
      ([, value]) => value !== undefined && value !== null && value !== ''
    )
  )
})

/**
 * What happened to a posted finding, as a follow-up check judged it. The
 * outcomes log only grows, so a finding's latest outcome wins.
 * @typedef {object} OutcomeRecord
 * @property {string} findingId - The finding it's about
 * @property {string} date - When it was judged (YYYY-MM-DD)
 * @property {string} pr - e.g. nrf-frontend#665
 * @property {Outcome} outcome - What the author did
 * @property {import('./threads.js').ThreadDecision['status']} status - What the agent did with its thread
 */

/**
 * A finding left unposted because it repeats one already posted on the PR,
 * by this review or another agent's: the same problem, so it's counted once,
 * under the finding posted first.
 * @typedef {object} RepeatRecord
 * @property {string} findingId - The finding left unposted
 * @property {string} repeatOf - The finding posted first, from its comment's marker
 * @property {string} date - When it was found to repeat (YYYY-MM-DD)
 * @property {string} pr - e.g. nrf-frontend#665
 */

/**
 * @param {{ links: { findingId: string, repeatOf: string }[], pr: import('./types.js').PullRequest, date: string }} found - Each finding that repeats one posted before, the PR and the date
 * @returns {RepeatRecord[]} Them as records, leaving out a finding that repeats its own earlier comment
 */
export const repeatRecords = ({ links, pr, date }) =>
  links
    .filter(({ findingId, repeatOf }) => findingId !== repeatOf)
    .map(({ findingId, repeatOf }) => ({
      findingId,
      repeatOf,
      date,
      pr: prRefOf(pr)
    }))

/**
 * Leaves out findings that repeat one posted before, when that one is
 * recorded too. If it isn't (its reviewer never committed their insights),
 * the repeat is the only record of the problem, so it's kept.
 * @template {LoggedFinding} T
 * @param {{ findings: T[], repeats: RepeatRecord[] }} logs - Every finding and repeat recorded
 * @returns {T[]} The findings, each problem once
 */
export const withoutRepeatedFindings = ({ findings, repeats }) => {
  const ids = new Set(findings.map(({ id }) => id))
  const repeated = new Set(
    repeats
      .filter(({ repeatOf }) => ids.has(repeatOf))
      .map(({ findingId }) => findingId)
  )
  return findings.filter(({ id }) => !repeated.has(id))
}

/** Repos whose reviews the insights leave out: tooling, such as this bridge, not production code. */
const TOOLING_REPOS = new Set(['nrf-solution'])

/**
 * @param {string} ref - A PR (nrf-frontend#665) or branch (nrf-frontend@NRF2-123)
 * @returns {boolean} Whether its reviews count in the insights: it's production code, not tooling
 */
export const isProductionRef = (ref) => !TOOLING_REPOS.has(repoOf(ref))

/**
 * @param {Date} date - A moment
 * @returns {string} Its local date (YYYY-MM-DD), as insights record dates
 */
export const localDateOf = (date) =>
  [date.getFullYear(), date.getMonth() + 1, date.getDate()]
    .map((part) => String(part).padStart(2, '0'))
    .join('-')

/**
 * @param {import('./types.js').PullRequest} pr - A PR
 * @returns {string} A short reference to it, e.g. nrf-frontend#665
 */
export const prRefOf = (pr) => `${pr.repo}#${pr.number}`

/**
 * @param {{ repo: string, branch: string }} branch - A repo, e.g. nrf-frontend, and a branch in it
 * @returns {string} A short reference to it, e.g. nrf-frontend@NRF2-123-quote-email
 */
export const branchRefOf = ({ repo, branch }) => `${repo}@${branch}`

/**
 * @param {{ value: unknown, property: { type?: string | string[], enum?: unknown[] } }} check - A finding's value for a property, and the property's schema
 * @returns {boolean} Whether the value fits it. A required string mustn't be empty.
 */
const fitsProperty = ({ value, property }) => {
  if (property.enum) {
    return property.enum.includes(value)
  }
  const types = [property.type].flat()
  return types.some(
    (type) =>
      (type === 'null' && value === null) ||
      (type === 'integer' && Number.isInteger(value)) ||
      (type === 'string' && typeof value === 'string' && value.trim() !== '') ||
      (type === 'boolean' && typeof value === 'boolean')
  )
}

/**
 * The fields of a finding that don't fit the findings schema. The comment
 * and its start line are optional: only reviews that post need them.
 * @param {unknown} finding - A finding, as given
 * @returns {string[]} The names of the fields that are missing or invalid
 */
export const invalidFields = (finding) =>
  Object.entries(FINDING_PROPERTIES)
    .filter(([name]) => !['comment', 'startLine'].includes(name))
    .filter(
      ([name, property]) => !fitsProperty({ value: finding?.[name], property })
    )
    .map(([name]) => name)

/**
 * What makes two findings the same problem on a PR or branch: the same file,
 * category and rule.
 * @param {Pick<FindingRecord, 'ref' | 'file' | 'category' | 'rule'>} finding - A finding
 * @returns {string} Its key
 */
const sameProblemKey = ({ ref, file, category, rule }) =>
  JSON.stringify([ref, file, category, rule])

/**
 * Leaves out findings already recorded on the same PR or branch: the same
 * file, category and rule. The review skill runs again after fixes, so it
 * would otherwise count a problem it's still seeing once per run.
 * @param {{ records: FindingRecord[], existing: LoggedFinding[] }} findings - The new records, and those already in the findings log
 * @returns {FindingRecord[]} The new records not recorded before
 */
export const unrecordedFindings = ({ records, existing }) => {
  const seen = new Set(existing.map(sameProblemKey))
  return records.filter((record) => !seen.has(sameProblemKey(record)))
}

/**
 * The ID each finding is recorded under: its own, or the earlier record's if
 * the same problem was recorded before, so a comment marked with it is
 * matched to the record that counts.
 * @param {{ records: FindingRecord[], existing: LoggedFinding[] }} findings - The new records, and those already in the findings log
 * @returns {string[]} The IDs, in the records' order
 */
export const recordedIds = ({ records, existing }) => {
  const earlier = new Map(
    existing.map((finding) => [sameProblemKey(finding), finding.id])
  )
  return records.map(
    (record) => earlier.get(sameProblemKey(record)) ?? record.id
  )
}

/**
 * @param {import('./types.js').Finding[]} findings - What a review found
 * @returns {Record<import('./types.js').Severity, number>} How many of each severity
 */
export const severityCounts = (findings) => {
  const counts = { blocker: 0, suggestion: 0, nit: 0 }
  for (const { severity } of findings) {
    counts[severity] += 1
  }
  return counts
}

/**
 * @param {import('./types.js').Finding[]} findings - Findings without IDs
 * @returns {import('./types.js').Finding[]} Each with a new ID
 */
export const withIds = (findings) =>
  findings.map((finding) => ({
    ...finding,
    id: finding.id ?? randomBytes(6).toString('hex')
  }))

/**
 * @param {string} id - A finding's ID
 * @returns {string} The marker to end its comment with
 */
export const findingMarker = (id) => `<!-- nrf-finding:${id} -->`

/**
 * @param {string} body - A comment
 * @returns {string | null} The ID of the finding it was posted from, if any
 */
export const findingIdOf = (body) => body.match(FINDING_MARKER)?.[1] ?? null

/**
 * @param {string | null} rule - e.g. "tests.md > Fixtures"
 * @returns {string | null} Its file, e.g. tests.md, without the folder a review may name it with; null if it cites something other than a rules file, such as a lint setting
 */
export const ruleFileOf = (rule) => {
  const file = rule?.split('>')[0].trim().split(/[\s/]/).at(-1)
  return file?.endsWith('.md') ? file : null
}

/**
 * @param {{ findings: import('./types.js').Finding[], ref: string, stage: Stage, headSha: string, rulesVersion: string | null, source: FindingSource, date: string, model?: string }} found - The findings, the PR or branch and stage they were found at, the commit and rules reviewed, which run found them, the date, and the model the review ran on
 * @returns {FindingRecord[]} Them as insights records
 */
export const findingRecords = ({
  findings,
  ref,
  stage,
  headSha,
  rulesVersion,
  source,
  date,
  model
}) =>
  withIds(findings).map(({ comment, startLine, pr, id, ...finding }) => ({
    id,
    date,
    ref,
    stage,
    headSha,
    rulesVersion,
    source,
    ...finding,
    ruleFile: ruleFileOf(finding.rule),
    ...(model && { model })
  }))

/**
 * The outcomes a follow-up check found for the agent's threads. Threads it
 * gave no outcome (nothing new on the PR), and threads from comments posted
 * before findings had IDs, have none.
 * @param {{ decisions: import('./threads.js').ThreadDecision[], threads: import('./threads.js').AgentThread[], pr: import('./types.js').PullRequest, date: string }} check - The check's decisions, the threads it was given, the PR and the date
 * @returns {OutcomeRecord[]} The outcomes
 */
export function outcomeRecords({ decisions, threads, pr, date }) {
  const byId = new Map(threads.map((thread) => [thread.id, thread]))
  const seen = new Set()
  return decisions.flatMap(({ id, status, outcome }) => {
    const findingId = findingIdOf(byId.get(id)?.comments[0]?.body ?? '')
    if (!outcome || !findingId || seen.has(id)) {
      return []
    }
    seen.add(id)
    return [{ findingId, date, pr: prRefOf(pr), outcome, status }]
  })
}

/**
 * A version for the rules a review read: a hash of every rule file, so
 * reviews against the same rules can be compared.
 * @param {string} rulesDir - The workspace's .ai/rules
 * @returns {Promise<string | null>} The first 12 hex digits, or null if there are no rules
 */
export async function rulesVersionOf(rulesDir) {
  if (!existsSync(rulesDir)) {
    return null
  }
  const names = (await readdir(rulesDir)).filter((name) => name.endsWith('.md'))
  const hash = createHash('sha256')
  for (const name of names.sort()) {
    hash.update(`${name}\0`)
    hash.update(await readFile(join(rulesDir, name)))
    hash.update('\0')
  }
  return hash.digest('hex').slice(0, 12)
}

/**
 * Adds records to a JSON Lines file. The insights logs only ever grow, so
 * git can merge everyone's additions with a union merge.
 * @param {{ file: string, records: (LoggedFinding | OutcomeRecord | ReviewRecord | RepeatRecord | import('./rule-renames.js').RuleRename)[] }} append - The .jsonl file, and what to add
 */
export async function appendRecords({ file, records }) {
  if (records.length > 0) {
    await appendFile(
      file,
      records.map((record) => `${JSON.stringify(record)}\n`).join('')
    )
  }
}

/**
 * @template {LoggedFinding | OutcomeRecord | ReviewRecord | import('./rule-renames.js').RuleRename} T
 * @param {string} file - A .jsonl file of T records
 * @returns {Promise<T[]>} Its records, or none if it doesn't exist
 */
export async function readRecords(file) {
  if (!existsSync(file)) {
    return []
  }
  return (await readFile(file, 'utf8'))
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line) => JSON.parse(line))
}

/**
 * @typedef {object} Tally
 * @property {number} count - Findings
 * @property {number} fixed - Fixed by the author
 * @property {number} disputed - Disputed by the author
 * @property {number} ignored - Neither fixed nor answered after new commits
 */

/** @returns {Tally} An empty tally */
const emptyTally = () => ({ count: 0, fixed: 0, disputed: 0, ignored: 0 })

/**
 * Counts a finding in a tally, in place.
 * @param {{ tally: Tally, outcome: Outcome | undefined }} counted - The tally, and the finding's latest outcome if it has one
 */
const addToTally = ({ tally, outcome }) => {
  tally.count += 1
  if (outcome) {
    tally[outcome] += 1
  }
}

/**
 * @typedef {object} InsightsSummary
 * @property {number} findings - Findings recorded
 * @property {number} withOutcome - How many have an outcome yet
 * @property {Tally} ruleNotFollowed - Findings an existing rule covers
 * @property {Record<string, Record<string, Tally>>} by - Tallies for each value of each dimension, e.g. by.concern.security
 */

/**
 * Tallies the findings by each classification, with what happened to them.
 * @param {{ findings: LoggedFinding[], outcomes: OutcomeRecord[] }} insights - Every finding and outcome recorded
 * @returns {InsightsSummary} The tallies
 */
export function summariseInsights({ findings, outcomes }) {
  const latest = new Map(
    outcomes.map(({ findingId, outcome }) => [findingId, outcome])
  )
  // Every possible value starts at zero, so readers see the ones not found yet.
  const by = Object.fromEntries(
    DIMENSIONS.map((name) => [
      name,
      Object.fromEntries(
        (BREAKDOWN_VALUES[name] ?? []).map((value) => [value, emptyTally()])
      )
    ])
  )
  const ruleNotFollowed = emptyTally()
  for (const finding of findings) {
    const outcome = latest.get(finding.id)
    for (const name of DIMENSIONS) {
      // Only the rule file can be null: no rule covers the finding.
      const value = finding[name] ?? 'none'
      by[name][value] ??= emptyTally()
      addToTally({ tally: by[name][value], outcome })
    }
    if (finding.ruleNotFollowed) {
      addToTally({ tally: ruleNotFollowed, outcome })
    }
  }
  return {
    findings: findings.length,
    withOutcome: findings.filter(({ id }) => latest.has(id)).length,
    ruleNotFollowed,
    by
  }
}
