/** The stages the Insights page can show: while coding, in PR reviews, or both. */
const STAGES = ['all', 'coding', 'pr']

/** What the model filter matches for records saved before the model was. */
export const UNKNOWN_MODEL = 'unknown'

/** A date, as the logs record them. */
const DATE = /^\d{4}-\d{2}-\d{2}$/

/** What counts only records after the latest rules update, whichever that is. */
export const LATEST_UPDATE = 'update'

/** An applied analysis's ID, e.g. 2026-12-16T10-30-00.000Z. */
const UPDATE_ID = /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}\.\d{3}Z$/

/**
 * What the Insights page is filtered to. Stage comes first: whether a
 * problem was left by the coding agent or got through to a PR is the
 * biggest difference between findings.
 * @typedef {object} InsightsFilters
 * @property {'all' | 'coding' | 'pr'} stage - While coding, in PR reviews, or both
 * @property {string} [repo] - e.g. nrf-frontend
 * @property {string} [model] - e.g. claude-opus-5-5, or UNKNOWN_MODEL for records saved before the model was
 * @property {string} [from] - The first day (YYYY-MM-DD)
 * @property {string} [to] - The last day (YYYY-MM-DD)
 * @property {string} [since] - Only reviews since a rules update, for the breakdown: its analysis's ID, or LATEST_UPDATE. The chart always shows every review
 * @property {import('./rules-updates.js').RulesUpdate} [afterUpdate] - Only records after this rules update
 */

/**
 * Whether a review or finding came after a rules update: by its time, or by
 * its day for records saved before they had a time, counting the update's
 * day as before it.
 * @param {{ record: { date: string, at?: string }, update: import('./rules-updates.js').RulesUpdate | null }} check - The record, and the update (none means every record counts)
 * @returns {boolean} Whether it came after
 */
export const isAfter = ({ record, update }) =>
  !update || (record.at ? record.at > update.at : record.date > update.day)

/**
 * @param {string} since - What the page's query says to count since
 * @returns {boolean} Whether it names a rules update
 */
const isUpdate = (since) => since === LATEST_UPDATE || UPDATE_ID.test(since)

/**
 * @param {URLSearchParams} params - The page's query
 * @returns {InsightsFilters} The filters it asks for; anything unrecognised is ignored
 */
export function parseFilters(params) {
  const stage = params.get('stage') ?? 'all'
  const text = (name) => params.get(name)?.trim() || undefined
  const date = (name) =>
    DATE.test(params.get(name) ?? '') ? params.get(name) : undefined
  return {
    stage: /** @type {InsightsFilters['stage']} */ (
      STAGES.includes(stage) ? stage : 'all'
    ),
    ...(text('repo') && { repo: text('repo') }),
    ...(text('model') && { model: text('model') }),
    ...(date('from') && { from: date('from') }),
    ...(date('to') && { to: date('to') }),
    ...(isUpdate(params.get('since') ?? '') && { since: params.get('since') })
  }
}

/**
 * @param {string | null} ref - A PR (nrf-frontend#665) or branch (nrf-frontend@NRF2-123)
 * @returns {string | null} Its repo, e.g. nrf-frontend; null for a migrated review
 */
export const repoOf = (ref) => ref?.split(/[#@]/)[0] ?? null

/**
 * @param {{ record: { ref: string | null, date: string, stage: string, model?: string }, filters: InsightsFilters }} check - A finding or review, and the filters
 * @returns {boolean} Whether the filters keep it
 */
const kept = ({ record, filters }) =>
  (filters.stage === 'all' || record.stage === filters.stage) &&
  (!filters.repo || repoOf(record.ref) === filters.repo) &&
  (!filters.model || (record.model ?? UNKNOWN_MODEL) === filters.model) &&
  (!filters.from || record.date >= filters.from) &&
  (!filters.to || record.date <= filters.to) &&
  (!filters.afterUpdate || isAfter({ record, update: filters.afterUpdate }))

/**
 * @template {{ findings: import('./insights.js').LoggedFinding[], reviews: import('./insights.js').ReviewRecord[] }} T
 * @param {T & { filters: InsightsFilters }} logs - The findings and reviews, and the filters
 * @returns {{ findings: T['findings'], reviews: T['reviews'] }} Those the filters keep
 */
export const filterRecords = ({ findings, reviews, filters }) => ({
  findings: findings.filter((record) => kept({ record, filters })),
  reviews: reviews.filter((record) => kept({ record, filters }))
})

/**
 * @typedef {object} FilterOptions
 * @property {string[]} repos - Every repo findings or reviews are from
 * @property {string[]} models - Every model reviews ran on, with UNKNOWN_MODEL if some didn't record it
 * @property {{ first: string | null, last: string | null }} dates - The first and last day recorded
 */

/**
 * What each filter can be set to, from every record, so a filter never
 * hides its own other values.
 * @param {{ findings: import('./insights.js').LoggedFinding[], reviews: import('./insights.js').ReviewRecord[] }} logs - Every finding and review
 * @returns {FilterOptions} The options
 */
export function filterOptions({ findings, reviews }) {
  const records = [...findings, ...reviews]
  const distinct = (values) => [...new Set(values)].sort()
  const dates = distinct(records.map(({ date }) => date))
  return {
    repos: distinct(records.map(({ ref }) => repoOf(ref)).filter(Boolean)),
    models: distinct(records.map(({ model }) => model ?? UNKNOWN_MODEL)),
    dates: { first: dates[0] ?? null, last: dates.at(-1) ?? null }
  }
}
