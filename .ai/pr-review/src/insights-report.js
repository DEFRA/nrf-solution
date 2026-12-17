import { config } from './config.js'
import { readRecords, summariseInsights } from './insights.js'
import { overlapSummary } from './overlap.js'
import { currentPatterns } from './patterns.js'
import { currentFindings } from './rule-renames.js'
import { rulesEffect } from './rules-effect.js'
import { currentRulesRunStatus, readLastRulesRun } from './rules-run.js'
import { createUnpulledCounter } from './unpulled.js'

/**
 * What the review page's Insights shows: what kinds of problem reviews find,
 * how many reviews that's from, when the rules are next due an update, and
 * how findings changed after the last applied changes, and whether agent
 * reviews of the same commit caught the same blockers. It's all from this
 * checkout's logs; unpulled counts the reviews on main not pulled yet.
 * @typedef {import('./insights.js').InsightsSummary & { reviews: number, codingReviews: number, rulesRun: import('./rules-run.js').RulesRunStatus, effect: import('./rules-effect.js').RulesEffect | null, overlap: import('./overlap.js').OverlapSummary, unpulled: number | null }} InsightsReport
 */

/**
 * @param {{ patterns: import('./patterns.js').Patterns, findings: import('./insights.js').LoggedFinding[], reviews: import('./insights.js').ReviewRecord[], outcomes: import('./insights.js').OutcomeRecord[], rulesRun: import('./rules-run.js').RulesRunStatus, lastRun: import('./rules-run.js').RulesRunSnapshot | null, overlaps?: import('./overlap.js').OverlapRecord[], unpulled: number | null }} insights - The collated patterns, every finding, review and outcome recorded, when the rules are next due an update, the last applied changes, every comparison of agent reviews, and how many reviews on main aren't pulled (null if unknown)
 * @returns {InsightsReport} The report
 */
export const insightsReport = ({
  patterns,
  findings,
  reviews,
  outcomes,
  rulesRun,
  lastRun,
  overlaps = [],
  unpulled
}) => ({
  reviews: patterns.reviews,
  codingReviews: patterns.codingReviews,
  ...summariseInsights({ findings, outcomes }),
  rulesRun,
  effect: rulesEffect({ findings, reviews, lastRun }),
  overlap: overlapSummary(overlaps),
  unpulled
})

const countUnpulled = createUnpulledCounter()

/**
 * @returns {Promise<InsightsReport>} The report, from the insights saved now
 */
export const currentInsightsReport = async () =>
  insightsReport({
    patterns: await currentPatterns(),
    findings: await currentFindings(),
    reviews: await readRecords(config.reviewsFile),
    outcomes: await readRecords(config.outcomesFile),
    rulesRun: await currentRulesRunStatus(),
    lastRun: await readLastRulesRun(config.lastRulesRunFile),
    overlaps: await readRecords(config.overlapsFile),
    unpulled: await countUnpulled()
  })
