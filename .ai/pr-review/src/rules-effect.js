import { severityCounts } from './insights.js'

/** How many reviews before a rules version to compare it with, at each stage. */
const WINDOW = 15

/** How many PR reviews under a rules version before the comparison means much. */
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
 * @property {number | null} per100Lines - Findings per 100 lines changed, over the reviews that recorded their size, to 2 places; null if none did
 * @property {Record<import('./types.js').Severity, number | null>} perReviewBySeverity - Findings per review of each severity
 */

/**
 * @typedef {object} StageEffect
 * @property {EffectWindow} before - The last WINDOW reviews under earlier rules
 * @property {EffectWindow} after - Every review under the rules version
 */

/**
 * How findings changed with a rules version, at each stage, measured per
 * review and per 100 lines changed so busier periods and bigger PRs don't
 * look worse. Reviews while coding come first: the coding agent and the
 * review read the same rules, so they show most directly whether the
 * coding agent follows them. PR reviews of PRs opened before the rules
 * changed are left out, as their code was written under the old rules.
 * @typedef {object} RulesEffect
 * @property {import('./rules-versions.js').RulesVersion} version - The rules version measured
 * @property {import('./rules-versions.js').RulesVersion | null} previous - The version before it; null when it's the only one, so its numbers are a baseline
 * @property {string[] | null} changedRules - Rules it added or changed since the previous version; null if either wasn't committed, so git can't say
 * @property {boolean} enough - Whether there are enough PR reviews under it to judge
 * @property {number} needed - How many PR reviews under it are enough
 * @property {number} openedBefore - PR reviews under it left out, as their PRs were opened before it
 * @property {{ coding: StageEffect, pr: StageEffect }} stages - The comparison at each stage
 * @property {Array<{ kind: 'rule' | 'category', name: string, coding: { before: number | null, after: number | null }, pr: { before: number | null, after: number | null } }>} targets - Findings per review of each rule it changed, and each category the lint changes applied with it catch
 */

/**
 * @param {{ count: number, over: number }} rate - A count, and what it's over
 * @returns {number | null} The rate, to 2 places; null over nothing
 */
const rateOf = ({ count, over }) =>
  over ? Math.round((count / over) * 100) / 100 : null

/**
 * @param {{ ref: string | null, headSha?: string | null }} record - A review or finding
 * @returns {string} What ties a finding to the review that found it
 */
const reviewedKey = ({ ref, headSha }) => `${ref}@${headSha ?? ''}`

/**
 * @param {{ reviews: import('./insights.js').ReviewRecord[], findings: import('./insights.js').LoggedFinding[] }} window - Some reviews, and their findings
 * @returns {number | null} Findings per 100 lines changed, over the reviews that recorded their size
 */
function per100LinesOf({ reviews, findings }) {
  const sized = reviews.filter(({ linesChanged }) => linesChanged)
  const keys = new Set(sized.map(reviewedKey))
  const lines = sized.reduce(
    (sum, { linesChanged = 0 }) => sum + linesChanged,
    0
  )
  const count = findings.filter((finding) =>
    keys.has(reviewedKey(finding))
  ).length
  return rateOf({ count: count * 100, over: lines })
}

/**
 * @param {{ reviews: import('./insights.js').ReviewRecord[], findings: import('./insights.js').LoggedFinding[] }} window - Some reviews, and their findings
 * @returns {EffectWindow} Their counts and rates
 */
function windowOf({ reviews, findings }) {
  const over = reviews.length
  return {
    reviews: over,
    findings: findings.length,
    perReview: rateOf({ count: findings.length, over }),
    per100Lines: per100LinesOf({ reviews, findings }),
    perReviewBySeverity: /** @type {EffectWindow['perReviewBySeverity']} */ (
      Object.fromEntries(
        Object.entries(severityCounts(findings)).map(([severity, count]) => [
          severity,
          rateOf({ count, over })
        ])
      )
    )
  }
}

/**
 * @param {{ source: string, stage: string }} record - A review or finding
 * @returns {'pr' | 'coding' | null} Which comparison it counts in; follow-up checks count in neither, as they only look at new commits
 */
const comparedIn = ({ source, stage }) =>
  source === 'recheck' ? null : /** @type {'pr' | 'coding'} */ (stage)

/**
 * @typedef {{ reviews: import('./insights.js').ReviewRecord[], findings: import('./insights.js').LoggedFinding[] }} Window - Some reviews, and their findings
 */

/**
 * Splits one stage's reviews and findings at a rules version: the last
 * WINDOW reviews under earlier versions, with the findings recorded under
 * those versions since the first of them, and every review and finding
 * under it, but not those on PRs opened before it.
 * @param {{ reviews: import('./insights.js').ReviewRecord[], findings: import('./insights.js').LoggedFinding[], earlier: Set<string>, version: string, since: string }} stage - The stage's reviews and findings, the earlier versions, the version, and when it was made (ISO date or time)
 * @returns {{ before: Window, after: Window, openedBefore: number }} The two windows, and how many PR reviews were left out
 */
function splitAt({ reviews, findings, earlier, version, since }) {
  const isEarlier = ({ rulesVersion }) =>
    Boolean(rulesVersion) && earlier.has(rulesVersion)
  const before = reviews.filter(isEarlier).slice(-WINDOW)
  const from = before[0]?.date
  const under = reviews.filter(({ rulesVersion }) => rulesVersion === version)
  const openedBefore = under.filter(
    ({ prOpenedAt }) => prOpenedAt && Date.parse(prOpenedAt) < Date.parse(since)
  )
  const leftOut = new Set(openedBefore.map(({ ref }) => ref))
  return {
    before: {
      reviews: before,
      findings: from
        ? findings.filter((f) => isEarlier(f) && f.date >= from)
        : []
    },
    after: {
      reviews: under.filter((review) => !openedBefore.includes(review)),
      findings: findings.filter(
        (f) => f.rulesVersion === version && !leftOut.has(f.ref)
      )
    },
    openedBefore: openedBefore.length
  }
}

/**
 * How findings changed with a rules version (see RulesEffect).
 * @param {{ findings: import('./insights.js').LoggedFinding[], reviews: import('./insights.js').ReviewRecord[], timeline: import('./rules-versions.js').RulesVersion[], version: import('./rules-versions.js').RulesVersion | undefined, changedRules: string[] | null, lintCategories?: string[] }} insights - Every finding (citing rules where they are now) and review, every rules version in order, the one to measure, the rules it changed, and the categories lint changes applied with it catch
 * @returns {RulesEffect | null} The effect, or null if no review has recorded its rules version yet
 */
export function rulesEffect({
  findings,
  reviews,
  timeline,
  version,
  changedRules,
  lintCategories = []
}) {
  if (!version) return null
  const index = timeline.findIndex(({ version: v }) => v === version.version)
  const earlier = new Set(timeline.slice(0, index).map((v) => v.version))
  const since = version.commit?.date ?? version.firstSeen
  const split = (stage) =>
    splitAt({
      reviews: reviews.filter((review) => comparedIn(review) === stage),
      findings: findings.filter((finding) => comparedIn(finding) === stage),
      earlier,
      version: version.version,
      since
    })
  const coding = split('coding')
  const pr = split('pr')
  return {
    version,
    previous: timeline[index - 1] ?? null,
    changedRules,
    enough: pr.after.reviews.length >= ENOUGH,
    needed: ENOUGH,
    openedBefore: pr.openedBefore,
    stages: {
      coding: {
        before: windowOf(coding.before),
        after: windowOf(coding.after)
      },
      pr: { before: windowOf(pr.before), after: windowOf(pr.after) }
    },
    targets: targetRates({
      rules: changedRules ?? [],
      categories: lintCategories,
      coding,
      pr
    })
  }
}

/**
 * Each rule the version changed, and each category its lint changes catch,
 * with their findings per review before and after at each stage.
 * @param {{ rules: string[], categories: string[], coding: { before: Window, after: Window }, pr: { before: Window, after: Window } }} targets - What changed, and each stage's windows
 * @returns {RulesEffect['targets']} The rates
 */
function targetRates({ rules, categories, coding, pr }) {
  const rate = ({ window, matches }) =>
    rateOf({
      count: window.findings.filter(matches).length,
      over: window.reviews.length
    })
  const both = (matches) =>
    Object.fromEntries(
      Object.entries({ coding, pr }).map(([stage, windows]) => [
        stage,
        {
          before: rate({ window: windows.before, matches }),
          after: rate({ window: windows.after, matches })
        }
      ])
    )
  return [
    ...rules.map((name) => ({
      kind: /** @type {const} */ ('rule'),
      name,
      ...both(({ rule }) => rule === name)
    })),
    ...categories.map((name) => ({
      kind: /** @type {const} */ ('category'),
      name,
      ...both(({ category }) => category === name)
    }))
  ].map(({ kind, name, coding: c, pr: p }) => ({
    kind,
    name,
    coding: c,
    pr: p
  }))
}
