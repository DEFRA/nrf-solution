import { existsSync } from 'node:fs'
import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'

import { config } from './config.js'
import { readRecords } from './insights.js'
import { isAfter } from './insights-filters.js'
import { isPrReview } from './patterns.js'
import { rulesUpdates } from './rules-updates.js'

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
 * @property {import('./rules-updates.js').RulesUpdate | null} lastUpdate - When the latest applied analysis's rule changes merged to main, or null if none has
 * @property {number} unmerged - Analyses applied in this checkout whose changes haven't merged to main yet
 * @property {number} prsSince - Different PRs reviewed since the last update
 * @property {number} prsPerRun - How many different PRs to wait for between updates
 * @property {string} message - One line saying where things stand
 */

/**
 * Whether it's time to propose rule changes again: once enough different
 * PRs have been reviewed since the rules were last updated from an analysis
 * for patterns to show across several of them.
 * @param {{ updates: Pick<import('./rules-updates.js').RulesUpdates, 'latest' | 'unmerged'>, prsSince: number, prsPerRun: number }} check - Where the rules stand, the different PRs reviewed since the last update, and how many to wait for
 * @returns {RulesRunStatus} Where things stand
 */
export function rulesRunStatus({ updates, prsSince, prsPerRun }) {
  const { latest, unmerged } = updates
  const due = prsSince >= prsPerRun
  const since = latest
    ? `${prsSince} PRs reviewed since the rules were last updated from an analysis`
    : `${prsSince} PRs reviewed and rules not yet updated from an analysis`
  const waiting = unmerged
    ? " The last applied analysis's changes haven't merged to main yet: the count restarts once they do."
    : ''
  return {
    due,
    lastUpdate: latest,
    unmerged,
    prsSince,
    prsPerRun,
    message: `${
      due
        ? `${since}: time to analyse them for rule changes, on the Improve rules & skills page.`
        : `${since}: analyse after ${prsPerRun - prsSince} more PRs, for a sample big enough to show patterns.`
    }${waiting}`
  }
}

/**
 * The snapshot saved beside the newest applied analysis's report. Their IDs
 * are when they were made, so they sort by time.
 * @param {string} [dir] - The applied analyses' folder
 * @returns {Promise<RulesRunSnapshot | null>} The snapshot, or null if rules haven't been updated from the insights yet
 */
export async function readLastRulesRun(dir = config.appliedAnalysesDir) {
  const newest = existsSync(dir)
    ? (await readdir(dir))
        .filter((name) => name.endsWith('.json'))
        .sort()
        .at(-1)
    : undefined
  return newest ? JSON.parse(await readFile(join(dir, newest), 'utf8')) : null
}

/**
 * Counted by time, not against the snapshot's total, which the analysis made
 * from main and this checkout together. Reads this checkout only, so pull to
 * see an analysis a teammate applied. A review saved before reviews had a
 * time counts as before an update the same day. A PR reviewed again after
 * new commits counts once, as the analysis weighs how many different PRs a
 * pattern is seen on.
 * @param {{ reviews: import('./insights.js').ReviewRecord[], update: import('./rules-updates.js').RulesUpdate | null }} count - Every review recorded, and the last rules update
 * @returns {number} Different PRs reviewed since the update, or ever if there's been none
 */
export const prsReviewedSince = ({ reviews, update }) =>
  new Set(
    reviews
      .filter(
        (review) =>
          isPrReview(review) &&
          review.ref &&
          isAfter({ record: review, update })
      )
      .map(({ ref }) => ref)
  ).size

/**
 * Whether it's time to update the rules from the insights, from the saved
 * reviews and when the rules were last updated.
 * @param {{ updates?: import('./rules-updates.js').RulesUpdates }} [known] - Where the rules stand, if already looked up
 * @returns {Promise<RulesRunStatus>} Where things stand
 */
export async function currentRulesRunStatus({ updates } = {}) {
  const known = updates ?? (await rulesUpdates())
  return rulesRunStatus({
    updates: known,
    prsSince: prsReviewedSince({
      reviews: await readRecords(config.reviewsFile),
      update: known.latest
    }),
    prsPerRun: config.prsPerRulesRun
  })
}
