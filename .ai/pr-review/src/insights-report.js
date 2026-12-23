import { reviewerBreakdown } from './by-reviewer.js'
import { config } from './config.js'
import { filterOptions, filterRecords, repoOf } from './insights-filters.js'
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
 * caught that they missed, how blockers and suggestions per review have
 * changed over time and when the rules changed, when the rules are next due
 * an update, whether agent reviews of the same commit caught the same
 * blockers, and how many reviews on main aren't pulled yet.
 * @typedef {import('./insights.js').InsightsSummary & { filters: import('./insights-filters.js').InsightsFilters, options: import('./insights-filters.js').FilterOptions, stageCounts: StageCounts, reviews: number, prs: number, codingReviews: number, byReviewer: import('./by-reviewer.js').ReviewerBreakdown, items: ListedFinding[], trend: import('./insights-trend.js').FindingsTrend, rulesRun: import('./rules-run.js').RulesRunStatus, overlap: import('./overlap.js').OverlapSummary, unpulled: number | null }} InsightsReport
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
 * The records the breakdown counts: those shown, or only those since the
 * rules were last updated from an analysis, if asked for and there's been
 * one (see isAfter).
 * @param {{ shown: { findings: import('./insights.js').LoggedFinding[], reviews: import('./insights.js').ReviewRecord[] }, filters: import('./insights-filters.js').InsightsFilters, rulesRun: import('./rules-run.js').RulesRunStatus }} records - The records shown, the filters, and when the rules were last updated
 * @returns {{ findings: import('./insights.js').LoggedFinding[], reviews: import('./insights.js').ReviewRecord[] }} The records to count
 */
const sinceUpdate = ({ shown, filters, rulesRun }) =>
  filters.since === 'update' && rulesRun.lastUpdate
    ? filterRecords({
        ...shown,
        filters: { stage: 'all', afterUpdate: rulesRun.lastUpdate }
      })
    : shown

/**
 * @param {{ findings: import('./insights.js').LoggedFinding[], reviews: import('./insights.js').ReviewRecord[], outcomes: import('./insights.js').OutcomeRecord[], filters: import('./insights-filters.js').InsightsFilters, appliedAnalyses: import('./insights-trend.js').AppliedAnalysis[], rulesRun: import('./rules-run.js').RulesRunStatus, overlaps?: import('./overlap.js').OverlapRecord[], unpulled: number | null }} insights - Every finding and review, every outcome, the filters, each analysis merged to main since the first review shown, when the rules are next due an update, every comparison of agent reviews, and how many reviews on main aren't pulled (null if unknown)
 * @returns {InsightsReport} The report
 */
export function insightsReport({
  findings,
  reviews,
  outcomes,
  filters,
  appliedAnalyses: applied,
  rulesRun,
  overlaps = [],
  unpulled
}) {
  const shown = filterRecords({ findings, reviews, filters })
  const counted = sinceUpdate({ shown, filters, rulesRun })
  const bothStages = sinceUpdate({
    shown: filterRecords({
      findings,
      reviews,
      filters: { ...filters, stage: 'all' }
    }),
    filters,
    rulesRun
  })
  return {
    filters,
    options: filterOptions({ findings, reviews }),
    stageCounts: stageCountsOf(bothStages.findings),
    reviews: counted.reviews.filter(isPrReview).length,
    // Counted as the Improve rules & skills page counts them, so the two agree.
    prs: prsReviewedSince({ reviews: counted.reviews, update: null }),
    codingReviews: counted.reviews.filter(({ stage }) => stage === 'coding')
      .length,
    byReviewer: reviewerBreakdown(counted),
    ...summariseInsights({ findings: counted.findings, outcomes }),
    items: counted.findings.map(listed),
    trend: {
      ...findingsTrend(shown),
      appliedAnalyses: updateEffects({ applied, ...shown })
    },
    rulesRun,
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
    overlaps: await readRecords(config.overlapsFile),
    unpulled: await countUnpulled()
  })
}
