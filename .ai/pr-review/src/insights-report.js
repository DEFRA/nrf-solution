import { config } from './config.js'
import { filterOptions, filterRecords, repoOf } from './insights-filters.js'
import { readRecords, summariseInsights } from './insights.js'
import { overlapSummary } from './overlap.js'
import { isPrReview } from './patterns.js'
import { currentFindings } from './rule-renames.js'
import { currentRulesRunStatus, readLastRulesRun } from './rules-run.js'
import { measureRulesVersion } from './rules-versions.js'
import { createUnpulledCounter } from './unpulled.js'

/**
 * A finding as the Insights page lists it when you open one of its rows.
 * @typedef {Pick<import('./insights.js').FindingRecord, 'id' | 'date' | 'stage' | 'ref' | 'file' | 'line' | 'severity' | 'concern' | 'category' | 'preventableBy' | 'rule' | 'ruleFile' | 'summary'> & { repo: string | null }} ListedFinding
 */

/**
 * What the Insights page shows, for the filters it asks for: what kinds of
 * problem reviews find and how many reviews that's from, each finding to
 * list, how findings changed with a rules version, when the rules are next
 * due an update, whether agent reviews of the same commit caught the same
 * blockers, and how many reviews on main aren't pulled yet.
 * @typedef {import('./insights.js').InsightsSummary & { filters: import('./insights-filters.js').InsightsFilters, options: import('./insights-filters.js').FilterOptions, stageCounts: StageCounts, reviews: number, codingReviews: number, categoriesByConcern: Record<string, Record<string, number>>, items: ListedFinding[], versions: import('./rules-versions.js').RulesVersion[], effect: import('./rules-effect.js').RulesEffect | null, rulesRun: import('./rules-run.js').RulesRunStatus, overlap: import('./overlap.js').OverlapSummary, unpulled: number | null }} InsightsReport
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
 * Each issue type's findings by category. A category can come under more
 * than one type, as each finding's type is judged on its own.
 * @param {import('./insights.js').LoggedFinding[]} findings - The findings
 * @returns {Record<string, Record<string, number>>} The counts, by type and then category
 */
export function categoriesByConcern(findings) {
  const counts = {}
  for (const { concern, category } of findings) {
    counts[concern] ??= {}
    counts[concern][category] = (counts[concern][category] ?? 0) + 1
  }
  return counts
}

/**
 * @param {import('./insights.js').LoggedFinding} finding - A finding
 * @returns {ListedFinding} What the page lists of it
 */
const listed = ({
  id,
  date,
  stage,
  ref,
  file,
  line,
  severity,
  concern,
  category,
  preventableBy,
  rule,
  ruleFile,
  summary
}) => ({
  id,
  date,
  stage,
  ref,
  repo: repoOf(ref),
  file,
  line,
  severity,
  concern,
  category,
  preventableBy,
  rule,
  ruleFile,
  summary
})

/**
 * @param {{ findings: import('./insights.js').LoggedFinding[], reviews: import('./insights.js').ReviewRecord[], outcomes: import('./insights.js').OutcomeRecord[], filters: import('./insights-filters.js').InsightsFilters, measured: { timeline: import('./rules-versions.js').RulesVersion[], effect: import('./rules-effect.js').RulesEffect | null }, rulesRun: import('./rules-run.js').RulesRunStatus, overlaps?: import('./overlap.js').OverlapRecord[], unpulled: number | null }} insights - Every finding and review, every outcome, the filters, the rules version measured (from the findings and reviews the filters keep at both stages), when the rules are next due an update, every comparison of agent reviews, and how many reviews on main aren't pulled (null if unknown)
 * @returns {InsightsReport} The report
 */
export function insightsReport({
  findings,
  reviews,
  outcomes,
  filters,
  measured,
  rulesRun,
  overlaps = [],
  unpulled
}) {
  const shown = filterRecords({ findings, reviews, filters })
  const bothStages = filterRecords({
    findings,
    reviews,
    filters: { ...filters, stage: 'all' }
  })
  return {
    filters,
    options: filterOptions({ findings, reviews }),
    stageCounts: stageCountsOf(bothStages.findings),
    reviews: shown.reviews.filter(isPrReview).length,
    codingReviews: shown.reviews.filter(({ stage }) => stage === 'coding')
      .length,
    ...summariseInsights({ findings: shown.findings, outcomes }),
    categoriesByConcern: categoriesByConcern(shown.findings),
    items: shown.findings.map(listed),
    versions: measured.timeline,
    effect: measured.effect,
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
  // Both stages, as the comparison shows each; the page hides the other
  // stage's rows when one is chosen.
  const bothStages = filterRecords({
    findings,
    reviews,
    filters: { ...filters, stage: 'all' }
  })
  return insightsReport({
    findings,
    reviews,
    outcomes: await readRecords(config.outcomesFile),
    filters,
    measured: await measureRulesVersion({
      ...bothStages,
      cwd: config.solutionDir,
      requested: filters.rulesVersion,
      lastRun: await readLastRulesRun(config.lastRulesRunFile)
    }),
    rulesRun: await currentRulesRunStatus(),
    overlaps: await readRecords(config.overlapsFile),
    unpulled: await countUnpulled()
  })
}
