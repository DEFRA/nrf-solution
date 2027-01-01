import { reviewerBreakdown } from './by-reviewer.js'
import { config } from './config.js'
import {
  filterOptions,
  filterRecords,
  LATEST_UPDATE,
  repoOf
} from './insights-filters.js'
import { readRecords, summariseInsights } from './insights.js'
import { overlapSummary } from './overlap.js'
import { isPrReview } from './patterns.js'
import { currentFindings } from './rule-renames.js'
import {
  appliedAnalyses,
  findingsTrend,
  updateEffects
} from './insights-trend.js'
import { currentRulesRunStatus, prsReviewedSince } from './rules-run.js'
import { rulesUpdates } from './rules-updates.js'
import { createUnpulledCounter } from './unpulled.js'

/**
 * What the Insights page needs of each finding, to count those the summary
 * doesn't (by repo) and what's under a row when it's opened (issue types
 * under a severity, categories under an issue type, and whether a rule
 * file's rule was broken or too vague).
 * @typedef {Pick<import('./insights.js').FindingRecord, 'stage' | 'severity' | 'concern' | 'category' | 'preventableBy' | 'ruleFile' | 'ruleStatus'> & { repo: string | null }} ListedFinding
 */

/**
 * What the Insights page shows, for the filters it asks for: what kinds of
 * problem reviews find and how many reviews that's from, what the page
 * counts of each finding, which models catch the most blockers and what people
 * caught that they missed, how findings per review have changed over time and
 * when the rules changed, when the rules are next due an update, every update
 * so far and the one the breakdown counts since (its ID, or null for every
 * review), whether agent reviews of the same commit caught the same blockers,
 * and how many reviews on main aren't pulled yet.
 * @typedef {import('./insights.js').InsightsSummary & { filters: import('./insights-filters.js').InsightsFilters, options: import('./insights-filters.js').FilterOptions, stageCounts: StageCounts, reviews: number, prs: number, codingReviews: number, byReviewer: import('./by-reviewer.js').ReviewerBreakdown, items: ListedFinding[], trend: import('./insights-trend.js').FindingsTrend, rulesRun: import('./rules-run.js').RulesRunStatus, updates: import('./rules-updates.js').RulesUpdate[], countedSince: string | null, overlap: import('./overlap.js').OverlapSummary, unpulled: number | null }} InsightsReport
 */

/**
 * How many findings each stage filter would show, with the other filters
 * applied, for the stage buttons to say.
 * @typedef {{ all: number, coding: number, pr: number }} StageCounts
 */

/**
 * @param {import('./insights.js').LoggedFinding[]} findings - Findings at both stages
 * @returns {StageCounts} How many in all, and at each stage
 */
const stageCountsOf = (findings) => ({
  all: findings.length,
  coding: findings.filter(({ stage }) => stage === 'coding').length,
  pr: findings.filter(({ stage }) => stage === 'pr').length
})

/**
 * @param {import('./insights.js').LoggedFinding} finding - A finding
 * @returns {ListedFinding} What the page lists of it
 */
const listed = ({
  stage,
  ref,
  severity,
  concern,
  category,
  preventableBy,
  ruleFile,
  ruleStatus
}) => ({
  stage,
  repo: repoOf(ref),
  severity,
  concern,
  category,
  preventableBy,
  ruleFile,
  ruleStatus
})

/**
 * @param {{ since: string | undefined, updates: import('./rules-updates.js').RulesUpdate[] }} asked - What the breakdown is asked to count since, and every rules update merged to main, oldest first
 * @returns {import('./rules-updates.js').RulesUpdate | null} The update, or null to count every review: none was asked for, or it isn't on main
 */
const updateAsked = ({ since, updates }) =>
  (since === LATEST_UPDATE
    ? updates.at(-1)
    : updates.find(({ id }) => id === since)) ?? null

/**
 * The records the breakdown counts: those shown, or only those after a rules
 * update (see isAfter).
 * @param {{ shown: import('./insights.js').InsightLogs, update: import('./rules-updates.js').RulesUpdate | null }} records - The records shown, and the update (null for none)
 * @returns {import('./insights.js').InsightLogs} The records to count
 */
const countedSince = ({ shown, update }) =>
  update
    ? filterRecords({
        ...shown,
        filters: { stage: 'all', afterUpdate: update }
      })
    : shown

/**
 * @param {import('./insights.js').ReviewRecord[]} reviews - The reviews to count
 * @returns {Pick<InsightsReport, 'reviews' | 'prs' | 'codingReviews'>} How many were of PRs, of how many PRs, and while coding
 */
const reviewCountsOf = (reviews) => ({
  reviews: reviews.filter(isPrReview).length,
  // Counted as the Improve rules & skills page counts them, so the two agree.
  prs: prsReviewedSince({ reviews, update: null }),
  codingReviews: reviews.filter(({ stage }) => stage === 'coding').length
})

/**
 * @param {{ findings: import('./insights.js').LoggedFinding[], reviews: import('./insights.js').ReviewRecord[], outcomes: import('./insights.js').OutcomeRecord[], filters: import('./insights-filters.js').InsightsFilters, appliedAnalyses: import('./insights-trend.js').AppliedAnalysis[], rulesRun: import('./rules-run.js').RulesRunStatus, updates?: import('./rules-updates.js').RulesUpdate[], overlaps?: import('./overlap.js').OverlapRecord[], unpulled: number | null }} insights - Every finding and review, every outcome, the filters, each analysis merged to main since the first review shown, when the rules are next due an update, every rules update merged to main (oldest first), every comparison of agent reviews, and how many reviews on main aren't pulled (null if unknown)
 * @returns {InsightsReport} The report
 */
export function insightsReport({
  findings,
  reviews,
  outcomes,
  filters,
  appliedAnalyses: applied,
  rulesRun,
  updates = [],
  overlaps = [],
  unpulled
}) {
  const shown = filterRecords({ findings, reviews, filters })
  const update = updateAsked({ since: filters.since, updates })
  const counted = countedSince({ shown, update })
  const bothStages = filterRecords({
    findings,
    reviews,
    filters: { ...filters, stage: 'all' }
  })
  return {
    filters,
    options: filterOptions({ findings, reviews }),
    stageCounts: stageCountsOf(
      countedSince({ shown: bothStages, update }).findings
    ),
    ...reviewCountsOf(counted.reviews),
    byReviewer: reviewerBreakdown(counted),
    ...summariseInsights({ findings: counted.findings, outcomes }),
    items: counted.findings.map(listed),
    trend: {
      ...findingsTrend(shown),
      appliedAnalyses: updateEffects({ applied, ...shown })
    },
    rulesRun,
    updates,
    countedSince: update?.id ?? null,
    overlap: overlapSummary(overlaps),
    unpulled
  }
}

const countUnpulled = createUnpulledCounter()

/**
 * @param {import('./insights-filters.js').InsightsFilters} filters - What to show
 * @returns {Promise<InsightsReport>} The report, from the insights saved now
 */
export async function currentInsightsReport(filters) {
  const findings = await currentFindings()
  const reviews = await readRecords(config.reviewsFile)
  const shown = filterRecords({ findings, reviews, filters })
  const updates = await rulesUpdates()
  return insightsReport({
    findings,
    reviews,
    outcomes: await readRecords(config.outcomesFile),
    filters,
    appliedAnalyses: await appliedAnalyses({
      dir: config.appliedAnalysesDir,
      merged: updates.merged,
      since: shown.reviews.map(({ date }) => date).sort()[0]
    }),
    rulesRun: await currentRulesRunStatus({ updates }),
    updates: updates.merged,
    overlaps: await readRecords(config.overlapsFile),
    unpulled: await countUnpulled()
  })
}
