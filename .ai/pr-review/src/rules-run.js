import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'

import { config } from './config.js'
import { localDateOf, readRecords } from './insights.js'
import { isPrReview } from './patterns.js'

const MS_PER_DAY = 24 * 60 * 60 * 1000

/**
 * What the changes an applied analysis made were meant to reduce: rules it
 * added or changed, and categories of finding its lint settings catch.
 * @typedef {object} RuleTargets
 * @property {string[]} rules - Rules it added or changed, as findings cite them ("file > heading")
 * @property {string[]} categories - Categories of finding its lint settings now catch
 */

/**
 * What the insights looked like when rule changes were proposed: enough for
 * the next proposals to say which themes have grown or shrunk since.
 * @typedef {object} RulesRunSnapshot
 * @property {string} date - When the changes were proposed (YYYY-MM-DD)
 * @property {number} reviews - Reviews collated by then
 * @property {import('./patterns.js').Patterns['totals']} totals - Every finding, broken down
 * @property {Array<Pick<import('./patterns.js').Pattern, 'category' | 'rule' | 'ruleStatus' | 'count'> & { prs: number }>} patterns - Each pattern's size, with how many PRs it was seen in
 * @property {import('./insights.js').InsightsSummary} outcomes - What authors did about the findings
 * @property {RuleTargets} [targets] - What the changes applied that day were meant to reduce; missing until an analysis is applied, and from those applied before it was saved
 */

/**
 * @param {{ patterns: import('./patterns.js').Patterns, outcomes: import('./insights.js').InsightsSummary, date: string }} run - The patterns and outcomes the proposals were made from, and the date
 * @returns {RulesRunSnapshot} The snapshot to compare the next run with
 */
export const rulesRunSnapshot = ({ patterns, outcomes, date }) => ({
  date,
  reviews: patterns.reviews,
  totals: patterns.totals,
  patterns: patterns.patterns.map(
    ({ category, rule, ruleStatus, count, prs }) => ({
      category,
      rule,
      ruleStatus,
      count,
      prs: prs.length
    })
  ),
  outcomes
})

/**
 * @typedef {object} RulesRunStatus
 * @property {boolean} due - Whether it's time to propose rule changes again
 * @property {string | null} lastRunDate - When they were last proposed (YYYY-MM-DD), or null if never
 * @property {number} reviewsSince - PR reviews collated since then
 * @property {number | null} daysSince - Days since then, or null if never
 * @property {string} message - One line saying where things stand
 */

/**
 * @param {{ lastRun: RulesRunSnapshot | null, reviewsSince: number, daysSince: number | null }} since - The last run's snapshot, and the PR reviews and days since it
 * @returns {string} Where things stand since then, e.g. "12 PR reviews since rules were last updated from the insights, 9 days ago"
 */
const describeSince = ({ lastRun, reviewsSince, daysSince }) =>
  lastRun
    ? `${reviewsSince} PR reviews since rules were last updated from the insights, ${daysSince} days ago`
    : `${reviewsSince} PR reviews collated and rules not yet updated from the insights`

/**
 * @param {{ reviewsLeft: number, daysLeft: number }} left - The PR reviews and days still to wait
 * @returns {string} e.g. "5 more reviews and 3 more days"
 */
const describeWait = ({ reviewsLeft, daysLeft }) =>
  [
    ...(reviewsLeft > 0 ? [`${reviewsLeft} more reviews`] : []),
    ...(daysLeft > 0 ? [`${daysLeft} more days`] : [])
  ].join(' and ')

/**
 * Whether it's time to propose rule changes again: once there have been
 * enough PR reviews since the last time for themes to show, and enough days
 * for the team to have acted on the last proposals, whichever comes later.
 * @param {{ lastRun: RulesRunSnapshot | null, reviewsSince: number, now: Date, reviewsPerRun: number, daysPerRun: number }} check - The last run's snapshot, the PR reviews since it, the time now, and how many reviews and days to wait
 * @returns {RulesRunStatus} Where things stand
 */
export function rulesRunStatus({
  lastRun,
  reviewsSince,
  now,
  reviewsPerRun,
  daysPerRun
}) {
  const daysSince = lastRun
    ? Math.floor(
        (Date.parse(localDateOf(now)) - Date.parse(lastRun.date)) / MS_PER_DAY
      )
    : null
  const reviewsLeft = Math.max(reviewsPerRun - reviewsSince, 0)
  const daysLeft = daysSince === null ? 0 : Math.max(daysPerRun - daysSince, 0)
  const due = reviewsLeft === 0 && daysLeft === 0
  const since = describeSince({ lastRun, reviewsSince, daysSince })
  return {
    due,
    lastRunDate: lastRun?.date ?? null,
    reviewsSince,
    daysSince,
    message: due
      ? `${since}: time to analyse the findings for rule changes, on the Improve rules page or with \`npm run update-rules\` in \`.ai/pr-review\`.`
      : `${since}: next rule update after ${describeWait({ reviewsLeft, daysLeft })}.`
  }
}

/**
 * @param {string} file - The last rule update's snapshot file
 * @returns {Promise<RulesRunSnapshot | null>} The snapshot, or null if rules haven't been updated from the insights yet
 */
export async function readLastRulesRun(file) {
  return existsSync(file) ? JSON.parse(await readFile(file, 'utf8')) : null
}

/**
 * Counted by date, not against the snapshot's total, which the analysis made
 * from main and this checkout together. Reads this checkout only, so pull to
 * see an analysis a teammate applied. A review on the day of the last run
 * counts as before it.
 * @param {{ reviews: import('./insights.js').ReviewRecord[], lastRun: Pick<RulesRunSnapshot, 'date'> | null }} count - Every review recorded, and the last run's snapshot
 * @returns {number} PR reviews since the last run, or all of them if there's been none
 */
export const prReviewsSince = ({ reviews, lastRun }) =>
  reviews.filter(
    (review) => isPrReview(review) && (!lastRun || review.date > lastRun.date)
  ).length

/**
 * Whether it's time to update the rules from the insights, from the saved
 * reviews and the last run's snapshot.
 * @param {{ now?: Date }} [check] - The time now
 * @returns {Promise<RulesRunStatus>} Where things stand
 */
export async function currentRulesRunStatus({ now = new Date() } = {}) {
  const lastRun = await readLastRulesRun(config.lastRulesRunFile)
  return rulesRunStatus({
    lastRun,
    reviewsSince: prReviewsSince({
      reviews: await readRecords(config.reviewsFile),
      lastRun
    }),
    now,
    reviewsPerRun: config.reviewsPerRulesRun,
    daysPerRun: config.daysPerRulesRun
  })
}
