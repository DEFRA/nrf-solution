import { AGENT_NOTHING_RAISED, AGENT_REVIEW_PREFIX } from './github-reviews.js'
import { findingMarker, modelLine, severityCounts } from './insights.js'
import { run as runCommand } from './run.js'

const SEVERITY_LABELS = {
  blocker: 'Blocker',
  suggestion: 'Suggestion',
  nit: 'Nit'
}

/** Starts every inline comment the agent posts, so its threads can be found again. */
export const AGENT_COMMENT_PREFIX = '🤖 **'

/**
 * A finding's comment, in the format the review-nrf-code skill sets: marked
 * as an agent's, then the model that reviewed, then the finding's ID, hidden,
 * so a follow-up can record its outcome.
 * @param {{ finding: import('./types.js').Finding, model?: string }} posted - The finding, and the model, if known and not said elsewhere
 * @returns {string} The comment
 */
const commentBody = ({ finding, model }) =>
  [
    `${agentLabelOf(finding.severity)} ${finding.comment}`,
    ...(model ? [modelLine(model)] : []),
    ...(finding.id ? [findingMarker(finding.id)] : [])
  ].join('\n\n')

/**
 * @param {import('./types.js').Severity} severity - A finding's severity
 * @returns {string} What starts the agent's comment for it, e.g. "🤖 **Blocker:**"
 */
export const agentLabelOf = (severity) =>
  `${AGENT_COMMENT_PREFIX}${SEVERITY_LABELS[severity]}:**`

/**
 * @param {import('./types.js').Finding[]} findings - What the review found
 * @returns {string} e.g. "1 blocker, 2 suggestions", with nits only if there are any
 */
const totals = (findings) => {
  const { blocker, suggestion, nit } = severityCounts(findings)
  return [
    plural({ count: blocker, noun: 'blocker' }),
    plural({ count: suggestion, noun: 'suggestion' }),
    ...(nit > 0 ? [plural({ count: nit, noun: 'nit' })] : [])
  ].join(', ')
}

/**
 * @param {{ count: number, noun: string }} quantity - How many of what
 * @returns {string} e.g. "1 blocker", "2 suggestions"
 */
const plural = ({ count, noun }) => `${count} ${noun}${count === 1 ? '' : 's'}`

/** gh api's error when GitHub rejects the review, such as a line outside the diff. */
const UNPROCESSABLE = /HTTP 422/

/**
 * Builds the GitHub review for a set of findings: one inline comment per
 * finding with a line, and the rest in the review's body. With no findings,
 * it's just a note in the body that the PR was reviewed, which adds no
 * comments to the PR's counts. Always a plain comment review, never an
 * approval or change request.
 * @param {{ headSha: string, findings: import('./types.js').Finding[], inline: boolean, model?: string }} review - The commit reviewed, the findings, whether to anchor comments to lines, and the model that reviewed, if known
 * @returns {{ commit_id: string, event: 'COMMENT', body: string, comments: Array<{ path: string, line: number, side: 'RIGHT', start_line?: number, start_side?: 'RIGHT', body: string }> }} The request body for GitHub's create-review API
 */
export function buildReview({ headSha, findings, inline, model }) {
  const reviewedBy = model ? [modelLine(model)] : []
  if (findings.length === 0) {
    return {
      commit_id: headSha,
      event: 'COMMENT',
      body: [
        `${AGENT_NOTHING_RAISED} at \`${headSha.slice(0, 7)}\`.`,
        ...reviewedBy
      ].join('\n\n'),
      comments: []
    }
  }
  const anchored = inline ? findings.filter((f) => f.line) : []
  const unanchored = findings.filter((f) => !anchored.includes(f))

  const summary = `${AGENT_REVIEW_PREFIX}: ${totals(findings)}`
  const listed = unanchored.map(
    (f) =>
      `- \`${f.file}${f.line ? `:${f.line}` : ''}\`: ${commentBody({ finding: f })}`
  )
  return {
    commit_id: headSha,
    event: 'COMMENT',
    body: [summary, ...listed, ...reviewedBy].join('\n\n'),
    comments: anchored.map((f) => ({
      path: f.file,
      line: f.line,
      side: 'RIGHT',
      ...(f.startLine && f.startLine < f.line
        ? { start_line: f.startLine, start_side: 'RIGHT' }
        : {}),
      body: commentBody({ finding: f, model })
    }))
  }
}

/**
 * Posts the agent's findings on the PR as one review from your GitHub account.
 * If GitHub rejects the line numbers (a line outside the diff fails the whole
 * review with a 422), it posts again with every finding in the review's body,
 * and if it still does, on the PR's latest commit.
 * Any other failure is thrown, so a post that may have gone through is never
 * repeated.
 * @param {import('./types.js').ReviewToPost & { run?: typeof runCommand }} review - The PR, the commit reviewed, the findings, the model, and how to run gh
 * @returns {Promise<{ inline: boolean }>} Whether the comments went on their lines
 */
export async function postReview({
  pr,
  headSha,
  findings,
  model,
  run = runCommand
}) {
  const endpoint = `repos/${pr.owner}/${pr.repo}/pulls/${pr.number}/reviews`
  const post = (review) =>
    run({
      command: 'gh',
      args: ['api', endpoint, '--method', 'POST', '--input', '-'],
      input: JSON.stringify(review)
    })
  try {
    await post(buildReview({ headSha, findings, inline: true, model }))
    return { inline: true }
  } catch (error) {
    if (!UNPROCESSABLE.test(error.message)) {
      throw error
    }
    const inBody = buildReview({ headSha, findings, inline: false, model })
    await post(inBody).catch((rejected) => {
      if (!UNPROCESSABLE.test(rejected.message)) throw rejected
      // Its commit is gone from the PR, such as after a force-push. Without
      // one, GitHub puts the review on the latest.
      const { commit_id: _, ...onLatest } = inBody
      return post(onLatest)
    })
    return { inline: false }
  }
}
