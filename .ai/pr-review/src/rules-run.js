import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'

import { config } from './config.js'
import { readRecords } from './insights.js'
import { isPrReview } from './patterns.js'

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
 * @property {boolean} due - Whether enough different PRs have been reviewed to propose rule changes again
 * @property {string | null} lastRunDate - When rules were last updated from an analysis (YYYY-MM-DD), or null if never
 * @property {number} prsSince - Different PRs reviewed since then
 * @property {string} message - One line saying where things stand
 */

/**
 * Whether it's time to propose rule changes again: once enough different
 * PRs have been reviewed since the rules were last updated from an analysis
 * for patterns to show across several of them.
 * @param {{ lastRun: RulesRunSnapshot | null, prsSince: number, prsPerRun: number }} check - The last run's snapshot, the different PRs reviewed since it, and how many to wait for
 * @returns {RulesRunStatus} Where things stand
 */
export function rulesRunStatus({ lastRun, prsSince, prsPerRun }) {
  const due = prsSince >= prsPerRun
  const since = lastRun
    ? `${prsSince} PRs reviewed since the rules were last updated from an analysis`
    : `${prsSince} PRs reviewed and rules not yet updated from an analysis`
  return {
    due,
    lastRunDate: lastRun?.date ?? null,
    prsSince,
    message: due
      ? `${since}: time to analyse them for rule changes, on the Improve rules page or with \`npm run update-rules\` in \`.ai/pr-review\`.`
      : `${since}: analyse after ${prsPerRun - prsSince} more PRs, for a sample big enough to show patterns.`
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
 * counts as before it. A PR reviewed again after new commits counts once,
 * as the analysis weighs how many different PRs a pattern is seen on.
 * @param {{ reviews: import('./insights.js').ReviewRecord[], lastRun: Pick<RulesRunSnapshot, 'date'> | null }} count - Every review recorded, and the last run's snapshot
 * @returns {number} Different PRs reviewed since the last run, or ever if there's been none
 */
export const prsReviewedSince = ({ reviews, lastRun }) =>
  new Set(
    reviews
      .filter(
        (review) =>
          isPrReview(review) &&
          review.ref &&
          (!lastRun || review.date > lastRun.date)
      )
      .map(({ ref }) => ref)
  ).size

/**
 * Whether it's time to update the rules from the insights, from the saved
 * reviews and the last run's snapshot.
 * @returns {Promise<RulesRunStatus>} Where things stand
 */
export async function currentRulesRunStatus() {
  const lastRun = await readLastRulesRun(config.lastRulesRunFile)
  return rulesRunStatus({
    lastRun,
    prsSince: prsReviewedSince({
      reviews: await readRecords(config.reviewsFile),
      lastRun
    }),
    prsPerRun: config.prsPerRulesRun
  })
}
