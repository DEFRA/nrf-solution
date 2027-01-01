import { randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import { appendFile, readFile } from 'node:fs/promises'

import { repoOf } from './insights-filters.js'

/** Marks the finding an inline comment came from, invisibly in GitHub's markdown. */
const FINDING_MARKER = /<!-- nrf-finding:([0-9a-f]+) -->/

/**
 * A finding's JSON schema properties, as reviews return them.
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
  preventableBy: { enum: ['lint', 'rule', 'spec', 'none'] },
  category: { type: 'string' },
  rule: { type: ['string', 'null'] },
  ruleStatus: { enum: ['covered', 'unclear', 'missing', 'one-off'] },
  summary: { type: 'string' },
  comment: { type: 'string' },
  startLine: { type: ['integer', 'null'] },
  inDoubt: { type: 'boolean' }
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

/** Every value each breakdown (and the rule status) can take, so the summary can show those no finding has yet. */
const BREAKDOWN_VALUES = {
  ...Object.fromEntries(
    [...BREAKDOWN_KEYS, 'ruleStatus']
      .filter((key) => key in FINDING_PROPERTIES)
      .map((key) => [key, FINDING_PROPERTIES[key].enum])
  ),
  stage: STAGES
}

/** What the summary breaks findings down by: the breakdown, the category, the rule status and the rule file. */
const DIMENSIONS = [...BREAKDOWN_KEYS, 'category', 'ruleStatus', 'ruleFile']

/**
 * @typedef {'fixed' | 'disputed' | 'ignored'} Outcome
 * @typedef {'review' | 'recheck' | 'skill' | 'human' | 'migrated'} FindingSource - Which run found a finding: the bridge's first review, its follow-up check, the review skill run by hand or by a coding agent, a person's comments on a merged PR (only what no agent's review had raised), or a review collated before findings were logged one by one (whose file and commit weren't kept)
 * @typedef {typeof STAGES[number]} Stage - Whether a finding was caught while the code was being written, or once it was in a PR
 */

/**
 * One finding as the findings log records it: its classifications, where it
 * was found and against which rules, but not the comment posted.
 * @typedef {Omit<import('./types.js').Finding, 'comment' | 'startLine' | 'inDoubt' | 'pr' | 'id'> & FindingRecordContext} FindingRecord
 */

/**
 * @typedef {object} FindingRecordContext
 * @property {string} id - Ties it to its GitHub comment, and to outcomes
 * @property {string} date - When it was found (YYYY-MM-DD)
 * @property {string} [at] - When it was found (ISO), to tell it from a rules update the same day; missing from findings recorded before it was
 * @property {string} ref - The PR it was found on (e.g. nrf-frontend#665), or the branch (e.g. nrf-frontend@NRF2-123-quote-email)
 * @property {Stage} stage - Whether it was caught while coding or in a PR
 * @property {string} headSha - The commit reviewed
 * @property {FindingSource} source - Which run found it
 * @property {string | null} ruleFile - The rule's file, e.g. tests.md
 * @property {string} [model] - The exact model the review ran on, e.g. claude-opus-5-5
 * @property {boolean} [agentReviewed] - For what a person raised: whether an AI reviewer had commented on the PR too, so missed it
 * @property {boolean} [modelAssumed] - Set when the model was filled in later from the bridge's default, for runs from before it was recorded
 * @property {boolean} [fromComments] - Set when it was logged later from the comments on GitHub, as its reviewer hadn't committed their insights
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
 * @property {string} [at] - When it ran (ISO), to tell it from a rules update the same day; missing from reviews recorded before it was
 * @property {string | null} ref - The PR or branch reviewed, or null for a migrated review
 * @property {Stage} stage - Whether it ran while coding or on a PR
 * @property {FindingSource} source - Which run it was
 * @property {number | null} findings - How many findings it recorded, or null for a migrated review
 * @property {string} [model] - The exact model it ran on, e.g. claude-opus-5-5, to compare what each finds; missing for people's comments and migrated reviews
 * @property {boolean} [modelAssumed] - Set when the model was filled in later from the bridge's default, for runs from before it was recorded
 * @property {boolean} [fromComments] - Set when it was logged later from the comments on GitHub, as its reviewer hadn't committed their insights
 * @property {string} [effort] - The effort it ran at, e.g. low, if one was set
 * @property {string} [headSha] - The commit reviewed
 * @property {number} [linesChanged] - Lines the PR or branch adds and removes, to compare reviews of different sizes
 * @property {string[]} [repeatedFindings] - The IDs of findings it raised that the log already had on the PR, so aren't counted or logged again
 * @property {string} [prOpenedAt] - When the PR was opened (ISO), to tell code written before a rule change from code written after
 */

/**
 * @typedef {Pick<ReviewRecord, 'model' | 'effort' | 'headSha' | 'linesChanged' | 'prOpenedAt'>} ReviewContext - What a review record notes about how and what it reviewed, where known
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
  at,
  ref,
  stage,
  source,
  findings,
  ...context
}) => ({
  date,
  ...(at && { at }),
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

/** Runs that aren't a review of the whole PR or branch: follow-up checks only look at new commits, and people's comments are only what no agent's review had raised. */
const PARTIAL_SOURCES = new Set(['recheck', 'human'])

/**
 * @param {{ source: string }} record - A review or finding
 * @returns {boolean} Whether it's from an agent's full review, so counts towards how many reviews there were and what each found
 */
export const isFullReview = ({ source }) => !PARTIAL_SOURCES.has(source)

/**
 * Leaves out findings that repeat one posted before, when that one is
 * recorded too. If it isn't (its reviewer never committed their insights),
 * the repeat is the only record of the problem, so it's kept. A person's
 * comment logged by two people's bridges has the same ID, so it's kept once.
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
  const seen = new Set()
  return findings.filter(({ id }) => {
    if (repeated.has(id) || seen.has(id)) return false
    seen.add(id)
    return true
  })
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

/** Says which model reviewed, on a line of its own, as the review-nrf-code skill writes it. */
const MODEL_LINE = /^_Reviewed by (.+)_$/gm

/**
 * Claude Code adds [1m] to a model's ID when it runs with the larger context
 * window: the same model, so it's left off.
 * @param {string} model - A model ID, e.g. claude-opus-5-6[1m]
 * @returns {string} It without that, e.g. claude-opus-5-6
 */
export const withoutContextWindow = (model) => model.replace(/\[1m\]$/, '')

/**
 * The line ending every comment and review an agent posts, in the format the
 * review-nrf-code skill sets, so every AI reviewer's comments read alike.
 * @param {string} model - The exact model, such as claude-opus-5-5
 * @returns {string} e.g. _Reviewed by claude-opus-5-5_
 */
export const modelLine = (model) =>
  `_Reviewed by ${withoutContextWindow(model)}_`

/**
 * @param {string} body - A posted review or comment
 * @returns {string | undefined} The model that reviewed, or models separated by commas, if it says
 */
export const modelIn = (body) => [...body.matchAll(MODEL_LINE)].at(-1)?.[1]

/**
 * @param {string} body - A posted comment
 * @returns {string} What it says, without the lines saying which model reviewed and which finding it's from
 */
export const findingText = (body) =>
  body.replaceAll(MODEL_LINE, '').replace(FINDING_MARKER, '').trim()

/**
 * @param {string | null} rule - e.g. "tests.md > Fixtures"
 * @returns {string | null} Its file, e.g. tests.md, without the folder a review may name it with; null if it cites something other than a rules file, such as a lint setting
 */
export const ruleFileOf = (rule) => {
  const file = rule?.split('>')[0].trim().split(/[\s/]/).at(-1)
  return file?.endsWith('.md') ? file : null
}

/**
 * @param {{ findings: import('./types.js').Finding[], ref: string, stage: Stage, headSha: string, source: FindingSource, date: string, at?: string, model?: string }} found - The findings, the PR or branch and stage they were found at, the commit reviewed, which run found them, the date and time (ISO), and the model the review ran on
 * @returns {FindingRecord[]} Them as insights records
 */
export const findingRecords = ({
  findings,
  ref,
  stage,
  headSha,
  source,
  date,
  at,
  model
}) =>
  withIds(findings).map(
    ({ comment, startLine, inDoubt, pr, id, ...finding }) => ({
      id,
      date,
      ...(at && { at }),
      ref,
      stage,
      headSha,
      source,
      ...finding,
      ruleFile: ruleFileOf(finding.rule),
      ...(model && { model })
    })
  )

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
