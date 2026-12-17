import { severityCounts } from './insights.js'

/** How many PR reviews before the last applied changes to compare with. */
const WINDOW = 15

/** How many PR reviews since the changes before the comparison means much. */
const ENOUGH = 10

/**
 * What the changes an applied analysis made were meant to reduce: rules it
 * added or changed, and categories of finding its lint settings catch.
 * @typedef {object} RuleTargets
 * @property {string[]} rules - Rules it added or changed, as findings cite them ("file > heading")
 * @property {string[]} categories - Categories of finding its lint settings now catch
 */

/**
 * Findings over some reviews.
 * @typedef {object} EffectWindow
 * @property {number} reviews - The reviews
 * @property {number} findings - The findings
 * @property {number | null} perReview - Findings per review, to 2 places; null with no reviews
 * @property {Record<import('./types.js').Severity, number | null>} perReviewBySeverity - The same for each severity
 */

/**
 * How findings changed after the last applied changes, measured per review
 * so busier periods don't look worse.
 * @typedef {object} RulesEffect
 * @property {string} appliedOn - When the changes were applied (YYYY-MM-DD)
 * @property {boolean} enough - Whether there are enough PR reviews since to judge
 * @property {number} needed - How many PR reviews since are enough
 * @property {{ before: EffectWindow, after: EffectWindow }} pr - PR reviews: the last WINDOW before the changes, and all since
 * @property {{ before: EffectWindow, after: EffectWindow }} coding - Reviews while coding, over the same dates
 * @property {Array<{ kind: 'rule' | 'category', name: string, before: number | null, after: number | null }>} targets - Findings per PR review of each thing the changes targeted
 */

/**
 * @param {{ count: number, reviews: number }} rate - A count, and the reviews it's over
 * @returns {number | null} The count per review, to 2 places; null with no reviews
 */
const perReview = ({ count, reviews }) =>
  reviews ? Math.round((count / reviews) * 100) / 100 : null

/**
 * @param {{ findings: import('./insights.js').LoggedFinding[], reviews: number }} window - The findings in a window, and the reviews they're from
 * @returns {EffectWindow} Their counts and rates
 */
function windowOf({ findings, reviews }) {
  const counts = severityCounts(findings)
  return {
    reviews,
    findings: findings.length,
    perReview: perReview({ count: findings.length, reviews }),
    perReviewBySeverity: /** @type {EffectWindow['perReviewBySeverity']} */ (
      Object.fromEntries(
        Object.entries(counts).map(([severity, count]) => [
          severity,
          perReview({ count, reviews })
        ])
      )
    )
  }
}

/**
 * @param {{ source: string, stage: string }} record - A review or finding
 * @returns {'pr' | 'coding' | null} Which comparison it counts in; follow-up checks count in neither
 */
const comparedIn = ({ source, stage }) =>
  source === 'recheck' ? null : /** @type {'pr' | 'coding'} */ (stage)

/**
 * Splits one stage's reviews and findings at the changes: the last WINDOW
 * reviews on or before the day they were applied (as the reminder counts
 * that day), and everything after.
 * @param {{ reviews: import('./insights.js').ReviewRecord[], findings: import('./insights.js').LoggedFinding[], appliedOn: string }} stage - The stage's reviews and findings, and when the changes were applied
 * @returns {{ before: { reviews: number, findings: import('./insights.js').LoggedFinding[] }, after: { reviews: number, findings: import('./insights.js').LoggedFinding[] } }} The two windows
 */
function splitAt({ reviews, findings, appliedOn }) {
  const earlier = reviews
    .filter(({ date }) => date <= appliedOn)
    .map(({ date }) => date)
    .sort()
    .slice(-WINDOW)
  const from = earlier[0] ?? appliedOn
  return {
    before: {
      reviews: earlier.length,
      findings: earlier.length
        ? findings.filter(({ date }) => date >= from && date <= appliedOn)
        : []
    },
    after: {
      reviews: reviews.filter(({ date }) => date > appliedOn).length,
      findings: findings.filter(({ date }) => date > appliedOn)
    }
  }
}

/**
 * How findings changed after the last applied changes: per PR review
 * overall, by severity and for each thing the changes targeted, and per
 * review while coding apart, so a gate catching more doesn't look like the
 * rules working.
 * @param {{ findings: import('./insights.js').LoggedFinding[], reviews: import('./insights.js').ReviewRecord[], lastRun: (Pick<import('./rules-run.js').RulesRunSnapshot, 'date'> & { targets?: RuleTargets }) | null }} insights - Every finding (citing rules where they are now) and review, and the last applied changes
 * @returns {RulesEffect | null} The effect, or null if no changes have been applied
 */
export function rulesEffect({ findings, reviews, lastRun }) {
  if (!lastRun) return null
  const appliedOn = lastRun.date
  const stageOf = (stage) =>
    splitAt({
      reviews: reviews.filter((review) => comparedIn(review) === stage),
      findings: findings.filter((finding) => comparedIn(finding) === stage),
      appliedOn
    })
  const pr = stageOf('pr')
  const coding = stageOf('coding')
  return {
    appliedOn,
    enough: pr.after.reviews >= ENOUGH,
    needed: ENOUGH,
    pr: { before: windowOf(pr.before), after: windowOf(pr.after) },
    coding: { before: windowOf(coding.before), after: windowOf(coding.after) },
    targets: targetRates({ targets: lastRun.targets, pr })
  }
}

/**
 * Each thing the changes targeted, with its findings per PR review before
 * and after.
 * @param {{ targets?: RuleTargets, pr: { before: { findings: import('./insights.js').LoggedFinding[], reviews: number }, after: { findings: import('./insights.js').LoggedFinding[], reviews: number } } }} effect - What the changes targeted, and the PR reviews' windows
 * @returns {RulesEffect['targets']} The rates
 */
function targetRates({ targets, pr }) {
  const { rules = [], categories = [] } = targets ?? {}
  const rate = ({ window, matches }) =>
    perReview({
      count: window.findings.filter(matches).length,
      reviews: window.reviews
    })
  return [
    ...rules.map((name) => ({
      kind: /** @type {const} */ ('rule'),
      name,
      matches: ({ rule }) => rule === name
    })),
    ...categories.map((name) => ({
      kind: /** @type {const} */ ('category'),
      name,
      matches: ({ category }) => category === name
    }))
  ].map(({ kind, name, matches }) => ({
    kind,
    name,
    before: rate({ window: pr.before, matches }),
    after: rate({ window: pr.after, matches })
  }))
}
