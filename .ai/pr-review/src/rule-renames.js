import { config } from './config.js'
import { readRecords, ruleFileOf, withoutRepeatedFindings } from './insights.js'

/**
 * A rule that moved, was renamed, was merged into another or was dropped.
 * Saved findings keep the rule they cited when they were found; this maps
 * them to where that rule is now, so a renamed rule's findings stay together.
 * @typedef {object} RuleRename
 * @property {string} date - When the change was applied (YYYY-MM-DD)
 * @property {string} from - The rule as findings cite it, e.g. "tests.md > Constants vs literals in expectations"
 * @property {string | null} to - Where it is now, e.g. "tests.md > Fixtures", or null if it was dropped
 */

/**
 * Follows a rule through every rename since, in the order they were made.
 * @param {{ rule: string | null, renames: RuleRename[] }} lookup - The rule a finding cites, and every rename applied
 * @returns {string | null} Where the rule is now, or null if it was dropped
 */
export function currentRuleOf({ rule, renames }) {
  const renamedTo = new Map(renames.map(({ from, to }) => [from, to]))
  // A rename back to an earlier name would otherwise loop forever.
  const seen = new Set()
  let current = rule
  while (current !== null && renamedTo.has(current) && !seen.has(current)) {
    seen.add(current)
    current = renamedTo.get(current) ?? null
  }
  return current
}

/**
 * Names a rule by its file alone, as renames and most findings do, so a
 * finding citing it by path (impact-assessor/.ai/rules/python-fastapi.md >
 * Testing) counts with the rest.
 * @param {string | null} rule - The rule a finding cites
 * @returns {string | null} The rule without its file's folder; a lint setting, or no rule, as it is
 */
export function withoutFolder(rule) {
  const file = ruleFileOf(rule)
  return file ? rule.replace(/^[^>]*/, `${file} `).trim() : rule
}

/**
 * @template {import('./insights.js').LoggedFinding} T
 * @param {{ findings: T[], renames: RuleRename[] }} logs - Every finding recorded, and every rename applied
 * @returns {T[]} The findings, each citing its rule by its file alone, where it is now
 */
export const withCurrentRules = ({ findings, renames }) =>
  findings.map((finding) => {
    const rule = currentRuleOf({ rule: withoutFolder(finding.rule), renames })
    return rule === finding.rule
      ? finding
      : { ...finding, rule, ruleFile: ruleFileOf(rule) }
  })

/**
 * @returns {Promise<import('./insights.js').LoggedFinding[]>} Every finding saved, each problem once (leaving out repeats of a finding posted before), and each citing its rule where it is now
 */
export const currentFindings = async () =>
  withCurrentRules({
    findings: withoutRepeatedFindings({
      findings: await readRecords(config.findingsFile),
      repeats: await readRecords(config.repeatsFile)
    }),
    renames: await readRecords(config.ruleRenamesFile)
  })
