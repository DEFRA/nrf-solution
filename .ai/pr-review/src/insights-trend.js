import { existsSync } from 'node:fs'
import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'

/** Past this many days of reviews, findings are counted by week, not by day. */
const DAILY_SPAN_DAYS = 60

const DAY_MS = 24 * 60 * 60 * 1000

/**
 * Blockers and suggestions per review in one day or week.
 * @typedef {object} TrendPoint
 * @property {string} date - The day, or the Monday of the week (YYYY-MM-DD)
 * @property {number} reviews - Reviews in it
 * @property {number} blockersPerReview - Blockers per review, to 2 places
 * @property {number} suggestionsPerReview - Suggestions per review, to 2 places
 */

/**
 * An analysis whose rule changes were applied.
 * @typedef {object} AppliedAnalysis
 * @property {string} date - When it was applied (YYYY-MM-DD)
 * @property {number | null} reviews - PR reviews it was made from, or null if its report doesn't say
 */

/**
 * How blockers and suggestions per review have changed over time, and when
 * analyses updated the rules, for the Insights page's chart.
 * @typedef {object} FindingsTrend
 * @property {'day' | 'week'} bucket - What each point counts
 * @property {TrendPoint[]} points - One per day or week with a review, oldest first
 * @property {AppliedAnalysis[]} appliedAnalyses - Each analysis applied since the first point, oldest first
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
 * @param {{ source: string }} record - A review or finding
 * @returns {boolean} Whether it counts: follow-up checks don't, as they only look at new commits
 */
const counts = ({ source }) => source !== 'recheck'

/**
 * Blockers and suggestions per review in each day with a review, or each
 * week once the reviews span more than DAILY_SPAN_DAYS. Reviews while coding
 * and of PRs count together; follow-up checks don't count, as they only look
 * at new commits.
 * @param {{ findings: import('./insights.js').LoggedFinding[], reviews: import('./insights.js').ReviewRecord[] }} logs - Every finding and review
 * @returns {Pick<FindingsTrend, 'bucket' | 'points'>} The points, and what each counts
 */
export function findingsTrend({ findings, reviews }) {
  const counted = reviews.filter(counts)
  const days = counted.map(({ date }) => date).sort()
  const span = days.length
    ? (Date.parse(days.at(-1)) - Date.parse(days[0])) / DAY_MS
    : 0
  const bucket = span > DAILY_SPAN_DAYS ? 'week' : 'day'
  const bucketOf = bucket === 'week' ? mondayOf : (day) => day
  const reviewsIn = Map.groupBy(counted, ({ date }) => bucketOf(date))
  const findingsIn = Map.groupBy(findings.filter(counts), ({ date }) =>
    bucketOf(date)
  )
  const points = [...reviewsIn.keys()].sort().map((date) => {
    const over = reviewsIn.get(date).length
    const found = findingsIn.get(date) ?? []
    const ofSeverity = (severity) =>
      found.filter((finding) => finding.severity === severity).length
    return {
      date,
      reviews: over,
      blockersPerReview: rateOf({ count: ofSeverity('blocker'), over }),
      suggestionsPerReview: rateOf({ count: ofSeverity('suggestion'), over })
    }
  })
  return { bucket, points }
}

/**
 * Each analysis applied since a day, from the reports applying commits with
 * its rule changes: the rule updates worth marking, unlike small edits by hand.
 * @param {{ dir: string, since: string | undefined }} lookup - The applied analyses' folder, and the first day to include (none gives none)
 * @returns {Promise<AppliedAnalysis[]>} The analyses, oldest first
 */
export async function appliedAnalyses({ dir, since }) {
  if (!since || !existsSync(dir)) return []
  const names = (await readdir(dir)).filter((name) => name.endsWith('.md'))
  const applied = await Promise.all(
    names.map(async (name) => {
      const report = await readFile(join(dir, name), 'utf8')
      const date = /^- Applied on (\d{4}-\d{2}-\d{2})$/m.exec(report)?.[1]
      const reviews = /^- Made .*, from (\d+) PR reviews$/m.exec(report)?.[1]
      return { date, reviews: reviews ? Number(reviews) : null }
    })
  )
  return applied
    .filter(({ date }) => date && date >= since)
    .sort((a, b) => a.date.localeCompare(b.date))
}
