import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join, relative } from 'node:path'

import { config } from './config.js'
import { isFullReview } from './insights.js'
import { isAfter } from './insights-filters.js'

/** Past this many days of reviews, findings are counted by week, not by day. */
const DAILY_SPAN_DAYS = 60

const DAY_MS = 24 * 60 * 60 * 1000

/**
 * Findings per review over a stretch of reviews, by severity.
 * @typedef {object} FindingRates
 * @property {number} reviews - Reviews in it
 * @property {number} blockersPerReview - Blockers per review, to 2 places
 * @property {number} suggestionsPerReview - Suggestions per review, to 2 places
 * @property {number} nitsPerReview - Nits per review, to 2 places
 */

/**
 * Findings per review in one day or week: the day, or the Monday of the week
 * (YYYY-MM-DD), and its rates.
 * @typedef {FindingRates & { date: string }} TrendPoint
 */

/**
 * An analysis whose rule changes merged to main, with how many PR reviews it
 * was made from, or null if its report doesn't say.
 * @typedef {import('./rules-updates.js').RulesUpdate & { reviews: number | null }} AppliedAnalysis
 */

/**
 * An applied analysis, with the findings per review before its rule changes
 * merged and since, for the reader to see whether they cut them.
 * @typedef {AppliedAnalysis & { reportUrl: string, before: FindingRates | null, since: FindingRates | null }} RulesUpdateEffect
 */

/**
 * How findings per review have changed over time, and when analyses updated
 * the rules, for the Insights page's chart.
 * @typedef {object} FindingsTrend
 * @property {'day' | 'week'} bucket - What each point counts
 * @property {TrendPoint[]} points - One per day or week with a review, oldest first
 * @property {RulesUpdateEffect[]} appliedAnalyses - Each analysis whose rule changes merged to main since the first point, oldest first, with its effect
 */

/**
 * @param {string} day - A date (YYYY-MM-DD)
 * @returns {string} The Monday of its week (YYYY-MM-DD)
 */
const mondayOf = (day) => {
  const date = new Date(`${day}T00:00:00Z`)
  const sinceMonday = (date.getUTCDay() + 6) % 7
  return new Date(date.getTime() - sinceMonday * DAY_MS)
    .toISOString()
    .slice(0, 10)
}

/**
 * @param {{ count: number, over: number }} rate - A count, and what it's over
 * @returns {number} The rate, to 2 places
 */
const rateOf = ({ count, over }) => Math.round((count / over) * 100) / 100

/**
 * @param {import('./insights.js').InsightLogs} counted - Full reviews' findings, and the full reviews
 * @returns {FindingRates} Findings per review across them
 */
const ratesOf = ({ findings, reviews }) => {
  const over = reviews.length
  const ofSeverity = (severity) =>
    findings.filter((finding) => finding.severity === severity).length
  return {
    reviews: over,
    blockersPerReview: rateOf({ count: ofSeverity('blocker'), over }),
    suggestionsPerReview: rateOf({ count: ofSeverity('suggestion'), over }),
    nitsPerReview: rateOf({ count: ofSeverity('nit'), over })
  }
}

/**
 * Findings per review in each day with a review, or each week once the
 * reviews span more than DAILY_SPAN_DAYS. Reviews while coding and of PRs
 * count together; follow-up checks don't count, as they only look at new
 * commits, nor do people's comments, as they aren't a review's findings.
 * @param {{ findings: import('./insights.js').LoggedFinding[], reviews: import('./insights.js').ReviewRecord[] }} logs - Every finding and review
 * @returns {Pick<FindingsTrend, 'bucket' | 'points'>} The points, and what each counts
 */
export function findingsTrend({ findings, reviews }) {
  const counted = reviews.filter(isFullReview)
  const days = counted.map(({ date }) => date).sort()
  const span = days.length
    ? (Date.parse(days.at(-1)) - Date.parse(days[0])) / DAY_MS
    : 0
  const bucket = span > DAILY_SPAN_DAYS ? 'week' : 'day'
  const bucketOf = bucket === 'week' ? mondayOf : (day) => day
  const reviewsIn = Map.groupBy(counted, ({ date }) => bucketOf(date))
  const findingsIn = Map.groupBy(findings.filter(isFullReview), ({ date }) =>
    bucketOf(date)
  )
  const points = [...reviewsIn.keys()].sort().map((date) => ({
    date,
    ...ratesOf({
      findings: findingsIn.get(date) ?? [],
      reviews: reviewsIn.get(date)
    })
  }))
  return { bucket, points }
}

/**
 * Findings per review before each applied analysis's rule changes merged,
 * back to the update before it (or the first review shown), and since, up
 * to the update after it. Counted as the chart counts them.
 * @param {import('./insights.js').InsightLogs & { applied: AppliedAnalysis[] }} logs - The applied analyses, oldest first, and the findings and reviews shown
 * @returns {RulesUpdateEffect[]} Each analysis, with a link to its report on main, and its rates before and since; null for a stretch with no reviews
 */
export function updateEffects({ applied, findings, reviews }) {
  /**
   * @param {{ from: AppliedAnalysis | undefined, to: AppliedAnalysis | undefined }} stretch - The updates it's after and before, if any
   * @returns {FindingRates | null} Its rates, or null if it has no reviews
   */
  const ratesBetween = ({ from, to }) => {
    const within = (record) =>
      isAfter({ record, update: from ?? null }) &&
      !(to && isAfter({ record, update: to }))
    const counted = reviews.filter(isFullReview).filter(within)
    return counted.length
      ? ratesOf({
          findings: findings.filter(isFullReview).filter(within),
          reviews: counted
        })
      : null
  }
  return applied.map((update, index) => ({
    ...update,
    reportUrl: `https://github.com/${config.githubOwner}/nrf-solution/blob/main/${relative(config.solutionDir, config.appliedAnalysesDir)}/${update.id}.md`,
    before: ratesBetween({ from: applied[index - 1], to: update }),
    since: ratesBetween({ from: update, to: applied[index + 1] })
  }))
}

/**
 * Each analysis whose rule changes merged to main since a day: the rule
 * updates worth marking, unlike small edits by hand. Its report, saved when
 * it was applied, says how many PR reviews it was made from.
 * @param {{ dir: string, merged: import('./rules-updates.js').RulesUpdate[], since: string | undefined }} lookup - The applied analyses' folder, every update merged to main (oldest first), and the first day to include (none gives none)
 * @returns {Promise<AppliedAnalysis[]>} The analyses, oldest first
 */
export async function appliedAnalyses({ dir, merged, since }) {
  if (!since) return []
  return Promise.all(
    merged
      .filter(({ day }) => day >= since)
      .map(async ({ id, at, day }) => {
        const file = join(dir, `${id}.md`)
        const report = existsSync(file) ? await readFile(file, 'utf8') : ''
        const reviews = /^- Made .*, from (\d+) PR reviews$/m.exec(report)?.[1]
        return { id, at, day, reviews: reviews ? Number(reviews) : null }
      })
  )
}
