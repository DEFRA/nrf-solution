import { config } from './config.js'
import { BREAKDOWN_KEYS, readRecords } from './insights.js'
import { currentFindings } from './rule-renames.js'

const MAX_EXAMPLES = 5
const MAX_PROPOSED_RULES = 5

/**
 * @typedef {object} Pattern
 * @property {string} category - Kind of problem, e.g. test-fixtures
 * @property {string | null} rule - Rule that covers it, e.g. "tests.md > Fixtures"
 * @property {import('./types.js').RuleStatus} ruleStatus - How the rules relate to it (never one-off: those aren't made into patterns)
 * @property {number} count - Findings seen
 * @property {Breakdown} breakdown - How they were classified
 * @property {string[]} prs - The PRs or branches it was seen on, e.g. nrf-frontend#665 or nrf-frontend@NRF2-123-quote-email
 * @property {string[]} examples - A few generalised summaries
 * @property {string[]} proposedRules - Distinct rule wordings proposed for it
 * @property {string} firstSeen - Date first seen (YYYY-MM-DD)
 * @property {string} lastSeen - Date last seen (YYYY-MM-DD)
 */

/**
 * Counts of findings by each classification, e.g. severity.nit or
 * concern.security.
 * @typedef {object} Breakdown
 * @property {Partial<Record<import('./types.js').Severity, number>>} severity - By severity
 * @property {Partial<Record<import('./types.js').Concern, number>>} concern - By concern
 * @property {Partial<Record<import('./types.js').Area, number>>} area - By area
 * @property {Partial<Record<import('./types.js').PreventableBy, number>>} preventableBy - By what would prevent it
 * @property {Partial<Record<import('./types.js').DetectedBy, number>>} detectedBy - By how it was found
 * @property {Partial<Record<import('./insights.js').Stage, number>>} stage - By whether it was caught while coding or in a PR
 * @property {number} ruleNotFollowed - How many broke an existing rule
 */

/**
 * The findings of every review, grouped into patterns. Worked out from the
 * findings and reviews logs whenever it's needed, never saved.
 * @typedef {object} Patterns
 * @property {number} reviews - PR reviews collated (follow-up checks aren't counted)
 * @property {number} codingReviews - Review skill runs while coding collated
 * @property {number} oneOffs - Findings left out as one-off
 * @property {{ findings: number } & Breakdown} totals - Every finding, one-offs included
 * @property {Pattern[]} patterns - Most common first
 */

/** @returns {Breakdown} A breakdown with nothing counted */
const emptyBreakdown = () =>
  /** @type {Breakdown} */ ({
    ...Object.fromEntries(BREAKDOWN_KEYS.map((key) => [key, {}])),
    ruleNotFollowed: 0
  })

/** @returns {Patterns} No patterns yet */
const emptyPatterns = () => ({
  reviews: 0,
  codingReviews: 0,
  oneOffs: 0,
  totals: { findings: 0, ...emptyBreakdown() },
  patterns: []
})

/**
 * Counts a finding in a breakdown, in place.
 * @param {{ breakdown: Breakdown, finding: import('./insights.js').LoggedFinding }} counted - The counts so far, and the finding
 */
const countIn = ({ breakdown, finding }) => {
  for (const key of BREAKDOWN_KEYS) {
    const value = finding[key]
    breakdown[key][value] = (breakdown[key][value] ?? 0) + 1
  }
  breakdown.ruleNotFollowed += finding.ruleNotFollowed ? 1 : 0
}

/**
 * @param {import('./insights.js').LoggedFinding} finding - The pattern's first finding
 * @returns {Pattern} A pattern with nothing counted yet
 */
const newPattern = ({ category, rule, ruleStatus, date }) => ({
  category,
  rule,
  ruleStatus,
  count: 0,
  breakdown: emptyBreakdown(),
  prs: [],
  examples: [],
  proposedRules: [],
  firstSeen: date,
  lastSeen: date
})

/**
 * Adds a finding to its pattern, in place.
 * @param {{ pattern: Pattern, finding: import('./insights.js').LoggedFinding }} added - The pattern, and a finding of its kind
 */
const addToPattern = ({ pattern, finding }) => {
  pattern.count += 1
  countIn({ breakdown: pattern.breakdown, finding })
  if (finding.date < pattern.firstSeen) pattern.firstSeen = finding.date
  if (finding.date > pattern.lastSeen) pattern.lastSeen = finding.date
  if (finding.ref && !pattern.prs.includes(finding.ref)) {
    pattern.prs.push(finding.ref)
  }
  if (pattern.examples.length < MAX_EXAMPLES) {
    pattern.examples.push(finding.summary)
  }
  const isNewProposal =
    finding.proposedRule &&
    !pattern.proposedRules.includes(finding.proposedRule)
  if (isNewProposal && pattern.proposedRules.length < MAX_PROPOSED_RULES) {
    pattern.proposedRules.push(finding.proposedRule)
  }
}

/**
 * @param {import('./insights.js').ReviewRecord} review - A review recorded
 * @returns {boolean} Whether it was a review of a PR, not a follow-up check or a review while coding
 */
export const isPrReview = ({ source, stage }) =>
  source !== 'recheck' && stage === 'pr'

/**
 * Groups every finding into patterns: findings with the same category, rule
 * and rule status are one pattern. One-off findings aren't patterns, so
 * they're only counted. Follow-up checks aren't counted as reviews.
 * @param {import('./insights.js').InsightLogs} logs - Every finding and review recorded. Their order doesn't matter: git's union merge can mix up dates.
 * @returns {Patterns} The patterns, seen on the most PRs or branches first
 */
export function collatePatterns({ findings, reviews }) {
  const collated = emptyPatterns()
  collated.reviews = reviews.filter(isPrReview).length
  collated.codingReviews = reviews.filter(
    ({ source, stage }) => source !== 'recheck' && stage === 'coding'
  ).length
  const byKind = new Map()

  for (const finding of findings) {
    collated.totals.findings += 1
    countIn({ breakdown: collated.totals, finding })
    if (finding.ruleStatus === 'one-off') {
      collated.oneOffs += 1
      continue
    }
    const kind = JSON.stringify([
      finding.category,
      finding.rule,
      finding.ruleStatus
    ])
    if (!byKind.has(kind)) {
      byKind.set(kind, newPattern(finding))
    }
    addToPattern({ pattern: byKind.get(kind), finding })
  }

  collated.patterns = [...byKind.values()].sort(
    (a, b) => b.prs.length - a.prs.length || b.count - a.count
  )
  return collated
}

/**
 * @returns {Promise<Patterns>} The patterns, from the findings and reviews recorded now
 */
export const currentPatterns = async () =>
  collatePatterns({
    findings: await currentFindings(),
    reviews: await readRecords(config.reviewsFile)
  })

/**
 * @param {Patterns} patterns - The collated patterns
 * @returns {string[]} Categories already in use, so reviews can reuse them
 */
export const categoriesOf = (patterns) =>
  [...new Set(patterns.patterns.map((pattern) => pattern.category))].sort()
