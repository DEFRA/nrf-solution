import { isFullReview } from './insights.js'

/** Reviews a row needs before its rate means much. */
const ENOUGH_REVIEWS = 10

/** Records from before the model was saved. */
const NOT_RECORDED = 'Not recorded'

/**
 * How model IDs name their family, whoever makes them. Logs keep the exact ID,
 * which holds both the name and the version, so how they're grouped can change
 * without changing the logs.
 */
const FAMILIES = [
  { pattern: /\b(opus|sonnet|haiku|fable)\b/i, prefix: 'Claude ' },
  { pattern: /^(gpt)\b/i, upperCase: true },
  { pattern: /^(glm)\b/i, upperCase: true },
  { pattern: /^(gemini|qwen|deepseek|kimi|mistral|llama)/i }
]

/**
 * Claude Code adds [1m] to a model's ID when it runs with the larger context
 * window: the same model, so the same version.
 * @param {string | undefined} model - A model ID, e.g. claude-opus-5-6[1m]
 * @returns {string} It without that, e.g. claude-opus-5-6, or that it wasn't recorded
 */
const versionOf = (model) => model?.replace(/\[1m\]$/, '') || NOT_RECORDED

/**
 * @param {string | undefined} model - A model ID, e.g. claude-opus-5-5
 * @returns {string} Its family, e.g. Claude Opus; the ID itself if it isn't one known, or that it wasn't recorded
 */
export function familyOf(model) {
  const version = versionOf(model)
  for (const { pattern, prefix = '', upperCase } of FAMILIES) {
    const name = pattern.exec(version)?.[1]
    if (name) {
      return upperCase
        ? name.toUpperCase()
        : `${prefix}${name[0].toUpperCase()}${name.slice(1).toLowerCase()}`
    }
  }
  return version
}

/**
 * What a model's reviews caught. Blockers count under whichever review
 * raised them first.
 * @typedef {object} ReviewerRow
 * @property {string} name - The family, or for a version, the model ID (without any [1m])
 * @property {number} reviews - Full reviews it ran, of PRs and while coding
 * @property {number} blockers - Blockers they raised
 * @property {number | null} blockersPerReview - To 1 place; null with no reviews
 * @property {number} fixed - Blockers the author is known to have fixed
 * @property {number} disputed - Blockers the author disputed
 * @property {boolean} tooFew - Whether it's too few reviews to judge by
 */

/**
 * @typedef {object} ReviewerBreakdown
 * @property {Array<ReviewerRow & { versions: ReviewerRow[] }>} models - Each family, most reviews first (any not recorded last), with its versions
 * @property {{ findings: number, blockers: number, prs: number }} people - What people raised on merged PRs that the agents' reviews missed: not comparable with a model's rate, as what the agents caught too isn't in it
 */

/**
 * Some findings and reviews, and each finding's latest outcome, by its ID.
 * @typedef {import('./insights.js').InsightLogs & { outcomes: Map<string, import('./insights.js').Outcome> }} ReviewerLogs
 */

/**
 * @param {ReviewerLogs & { name: string }} reviewer - Its name, and its findings and reviews
 * @returns {ReviewerRow} Its row
 */
function rowOf({ name, findings, reviews, outcomes }) {
  const blockers = findings.filter(({ severity }) => severity === 'blocker')
  const withOutcome = (outcome) =>
    blockers.filter(({ id }) => outcomes.get(id) === outcome).length
  return {
    name,
    reviews: reviews.length,
    blockers: blockers.length,
    blockersPerReview: reviews.length
      ? Math.round((blockers.length / reviews.length) * 10) / 10
      : null,
    fixed: withOutcome('fixed'),
    disputed: withOutcome('disputed'),
    tooFew: reviews.length < ENOUGH_REVIEWS
  }
}

/**
 * @param {ReviewerLogs & { nameOf: (model: string | undefined) => string }} logs - Some findings and reviews, and how to name the row their model goes in
 * @returns {Array<ReviewerLogs & { name: string }>} Them split into rows, most reviews first, with any not recorded last
 */
function splitBy({ findings, reviews, outcomes, nameOf }) {
  const name = ({ model }) => nameOf(model)
  const findingsOf = Map.groupBy(findings, name)
  const reviewsOf = Map.groupBy(reviews, name)
  return [...new Set([...reviewsOf.keys(), ...findingsOf.keys()])]
    .map((each) => ({
      name: each,
      findings: findingsOf.get(each) ?? [],
      reviews: reviewsOf.get(each) ?? [],
      outcomes
    }))
    .sort(
      (a, b) =>
        Number(a.name === NOT_RECORDED) - Number(b.name === NOT_RECORDED) ||
        b.reviews.length - a.reviews.length
    )
}

/**
 * Which models' reviews catch the most blockers, and what people caught that
 * they all missed. Follow-up checks aren't counted, as they only look at new
 * commits, nor are reviews from before findings were logged one by one.
 * @param {import('./insights.js').InsightLogs & { outcomes: import('./insights.js').OutcomeRecord[] }} logs - The findings and reviews to count, and every outcome
 * @returns {ReviewerBreakdown} The breakdown
 */
export function reviewerBreakdown({ findings, reviews, outcomes }) {
  const counts = (record) =>
    isFullReview(record) && record.source !== 'migrated'
  const rows = splitBy({
    findings: findings.filter(counts),
    reviews: reviews.filter(counts),
    outcomes: new Map(
      outcomes.map(({ findingId, outcome }) => [findingId, outcome])
    ),
    nameOf: familyOf
  })
  const fromPeople = findings.filter(({ source }) => source === 'human')
  return {
    models: rows.map((family) => ({
      ...rowOf(family),
      versions: splitBy({ ...family, nameOf: versionOf }).map(rowOf)
    })),
    people: {
      findings: fromPeople.length,
      blockers: fromPeople.filter(({ severity }) => severity === 'blocker')
        .length,
      prs: new Set(fromPeople.map(({ ref }) => ref)).size
    }
  }
}
