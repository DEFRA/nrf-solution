import { branchRefOf, invalidFields, prRefOf } from './insights.js'
import { findPullRequests } from './pr-links.js'

/**
 * A review the review-nrf-code skill ran, ready to record: where it ran, at
 * which stage, and what it found.
 * @typedef {object} SkillReview
 * @property {string} ref - The PR (e.g. nrf-frontend#665) or branch (e.g. nrf-frontend@NRF2-123-quote-email) reviewed
 * @property {import('./insights.js').Stage} stage - pr for a PR, coding for a branch
 * @property {string} headSha - The commit reviewed
 * @property {import('./types.js').PullRequest | null} pullRequest - The PR reviewed, if it was one
 * @property {import('./types.js').Finding[]} findings - What it found, classified
 * @property {string} [model] - The model it ran on, e.g. claude-opus-5-5
 * @property {string} [effort] - The effort it ran at, if one was set
 * @property {number} [linesChanged] - Lines the branch or PR adds and removes
 */

/**
 * @typedef {{ review: SkillReview, problems: [] } | { review: null, problems: string[] }} ParsedSkillReview
 */

/**
 * @param {{ model?: unknown, effort?: unknown, linesChanged?: unknown }} input - What the skill sent
 * @returns {Pick<SkillReview, 'model' | 'effort' | 'linesChanged'>} The model and effort the review ran on, and the size of what it reviewed, where it said
 */
const ranOn = ({ model, effort, linesChanged }) => ({
  ...(typeof model === 'string' && model && { model }),
  ...(typeof effort === 'string' && effort && { effort }),
  ...(Number.isInteger(linesChanged) &&
    /** @type {number} */ (linesChanged) >= 0 && { linesChanged })
})

/**
 * @param {string[]} problems - What's wrong with the input
 * @returns {ParsedSkillReview} No review, and the problems to fix
 */
const rejected = (problems) => ({ review: null, problems })

/**
 * @param {Array<{ file?: unknown }>} findings - The findings given, not yet checked
 * @returns {string[]} A line for each finding with missing or invalid fields
 */
const findingProblems = (findings) =>
  findings.flatMap((finding, index) => {
    const fields = invalidFields(finding)
    return fields.length > 0
      ? [`findings[${index}] (${finding?.file}): ${fields.join(', ')}`]
      : []
  })

/**
 * Reads the JSON the review skill pipes to the findings recorder, and checks
 * it: { repo, branch, pr, headSha, model, effort, linesChanged, findings }. A review of a PR is recorded
 * against the PR, as the bridge records it; any other against its branch.
 * @param {{ json: string, owner: string }} input - What the skill sent, and the GitHub owner whose PRs are reviewed
 * @returns {ParsedSkillReview} The review to record, or what to fix
 */
export function parseSkillReview({ json, owner }) {
  let input
  try {
    input = JSON.parse(json)
  } catch (error) {
    return rejected([`The input isn't valid JSON: ${error.message}`])
  }
  const { repo, branch, pr, headSha, findings } = input ?? {}
  if (!repo || !headSha || !(branch || pr)) {
    return rejected(['Give "repo", "headSha", and "branch" or "pr".'])
  }
  if (!Array.isArray(findings)) {
    return rejected(['"findings" should be an array, even if it is empty.'])
  }
  const [pullRequest] = pr
    ? findPullRequests({ event: { text: pr }, owner }).accepted
    : []
  if (pr && !pullRequest) {
    return rejected([
      `"pr" should be a URL of a ${owner} GitHub PR, not ${pr}.`
    ])
  }
  const problems = findingProblems(findings)
  if (problems.length > 0) {
    return rejected(problems)
  }
  return {
    review: {
      ref: pullRequest ? prRefOf(pullRequest) : branchRefOf({ repo, branch }),
      stage: pullRequest ? 'pr' : 'coding',
      headSha,
      pullRequest: pullRequest ?? null,
      findings,
      ...ranOn(input)
    },
    problems: []
  }
}
