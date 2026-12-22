import { agentLabelOf } from './github-post.js'
import { AGENT_REVIEW_PREFIX } from './github-reviews.js'
import { findingText, modelIn } from './insights.js'
import { matchFindings, readApiLines } from './repeats.js'
import { run as runCommand } from './run.js'

/**
 * Whether two agent reviews of the same commit caught the same blockers.
 * @typedef {object} OverlapCounts
 * @property {number} blockers - Blockers this review found
 * @property {number} otherBlockers - Blockers the other review posted
 * @property {number} both - Blockers both caught
 * @property {number} onlyThis - Blockers only this review caught
 * @property {number} onlyOther - Blockers only the other review caught
 * @property {number} severityDiffers - Blockers both caught, but one rated lower
 */

/**
 * @typedef {OverlapCounts & { date: string, ref: string, headSha: string, model?: string, otherModel?: string }} OverlapRecord - With the exact model each review ran on, where known; the other's may be several, separated by commas
 */

/**
 * @typedef {object} AgentComment
 * @property {string} where - The file and line it's on
 * @property {string} body - What it says
 * @property {boolean} blocker - Whether the agent marked it a blocker
 */

/**
 * @typedef {object} OtherReview
 * @property {string} [model] - The exact model it ran on, or models separated by commas, if it says
 * @property {AgentComment[]} comments - The findings it posted
 */

/**
 * @typedef {object} PostedReview
 * @property {number} id - GitHub's ID for the review
 * @property {string} author - Whose agent posted it
 * @property {string} commit - The commit it reviewed
 * @property {string} body - Its summary, with any findings that had no line
 */

/**
 * @typedef {object} PostedComment
 * @property {number} review - The ID of the review it was posted in
 * @property {string} where - The file and line it's on
 * @property {string} body - What it says
 */

const BLOCKER_LABEL = agentLabelOf('blocker')
// Where each finding with no line starts in a review's summary.
const LISTED_ITEM = '\n\n- `'

/**
 * @param {{ where: string, body: string }} comment - Where a finding the agent posted is, and its text
 * @returns {AgentComment} It, without its hidden finding ID or model, marked whether it's a blocker
 */
const asAgentComment = ({ where, body }) => {
  const text = findingText(body)
  return { where, body: text, blocker: text.includes(BLOCKER_LABEL) }
}

/**
 * A review's findings with no line, which it lists in its summary after the
 * totals.
 * @param {string} body - The review's summary
 * @returns {AgentComment[]} Its listed findings
 */
const listedFindings = (body) =>
  body
    .split(LISTED_ITEM)
    .slice(1)
    .map((item) =>
      asAgentComment({ where: 'review summary', body: `- \`${item}` })
    )

/**
 * Other people's latest agent review of the commit, one per person: a bridge
 * that reviewed it twice counts once. Your own agent's are left out.
 * @param {{ base: string, headSha: string, myLogin: string, run: typeof runCommand }} lookup - The PR's API path, the commit reviewed, your login, and how to run gh
 * @returns {Promise<PostedReview[]>} The reviews
 */
async function otherAgentReviewsOf({ base, headSha, myLogin, run }) {
  /** @type {PostedReview[]} */
  const reviews = await readApiLines({
    endpoint: `${base}/reviews`,
    jq: '.[] | {id, author: .user.login, commit: .commit_id, body}',
    run
  })
  const theirs = reviews.filter(
    ({ author, commit, body }) =>
      author !== myLogin &&
      commit === headSha &&
      body.startsWith(AGENT_REVIEW_PREFIX)
  )
  // GitHub lists reviews oldest first, so each person's latest wins.
  return [...new Map(theirs.map((review) => [review.author, review])).values()]
}

/**
 * Other people's agent reviews of the same commit, each with the findings it
 * posted.
 * @param {{ pr: import('./types.js').PullRequest, headSha: string, myLogin: string, run?: typeof runCommand }} lookup - The PR, the commit reviewed, your login, and how to run gh
 * @returns {Promise<OtherReview[]>} Each review
 */
export async function fetchOtherAgentReviews({
  pr,
  headSha,
  myLogin,
  run = runCommand
}) {
  const base = `repos/${pr.owner}/${pr.repo}/pulls/${pr.number}`
  const reviews = await otherAgentReviewsOf({ base, headSha, myLogin, run })
  if (reviews.length === 0) {
    return []
  }
  /** @type {PostedComment[]} */
  const comments = await readApiLines({
    endpoint: `${base}/comments`,
    jq: '.[] | select(.in_reply_to_id == null) | {review: .pull_request_review_id, where: "\\(.path):\\(.line // .original_line)", body}',
    run
  })
  return reviews.map(({ id, body }) => ({
    model: modelIn(body),
    comments: [
      ...comments.filter(({ review }) => review === id).map(asAgentComment),
      ...listedFindings(body)
    ]
  }))
}

/**
 * @typedef {object} Compared
 * @property {import('./types.js').Finding[]} findings - This review's findings
 * @property {AgentComment[]} comments - The other review's findings
 * @property {import('./repeats.js').Repeat[]} matches - Which of this review's findings match which of the other's
 */

/**
 * Where this review's blockers stand against the other review.
 * @param {Compared} compared - Both reviews' findings and their matches
 * @returns {{ blockers: number, both: number, onlyThis: number, severityDiffers: number }} The counts
 */
function ourBlockerCounts({ findings, comments, matches }) {
  const matchOf = new Map(matches.map(({ index, comment }) => [index, comment]))
  const counts = { blockers: 0, both: 0, onlyThis: 0, severityDiffers: 0 }
  findings.forEach((finding, index) => {
    if (finding.severity !== 'blocker') {
      return
    }
    counts.blockers++
    const comment = comments[matchOf.get(index)]
    if (!comment) {
      counts.onlyThis++
    } else if (comment.blocker) {
      counts.both++
    } else {
      counts.severityDiffers++
    }
  })
  return counts
}

/**
 * Where the other review's blockers stand against this one. One that this
 * review's blockers matched is counted by ourBlockerCounts as both.
 * @param {Compared} compared - Both reviews' findings and their matches
 * @returns {{ otherBlockers: number, onlyOther: number, severityDiffers: number }} The counts
 */
function theirBlockerCounts({ findings, comments, matches }) {
  const counts = { otherBlockers: 0, onlyOther: 0, severityDiffers: 0 }
  comments.forEach(({ blocker }, comment) => {
    if (!blocker) {
      return
    }
    counts.otherBlockers++
    const matchedBy = matches.filter((match) => match.comment === comment)
    if (matchedBy.length === 0) {
      counts.onlyOther++
    } else if (
      !matchedBy.some(({ index }) => findings[index].severity === 'blocker')
    ) {
      counts.severityDiffers++
    }
  })
  return counts
}

/**
 * Counts which blockers each review caught. A blocker one review raised that
 * the other raised as a suggestion or nit counts as rated differently.
 * @param {Compared} compared - Both reviews' findings and their matches
 * @returns {OverlapCounts} The counts
 */
export function overlapCounts(compared) {
  const ours = ourBlockerCounts(compared)
  const theirs = theirBlockerCounts(compared)
  return {
    ...ours,
    ...theirs,
    severityDiffers: ours.severityDiffers + theirs.severityDiffers
  }
}

/**
 * Compares a review's findings with each other agent review of the same
 * commit, one quick Claude run per review that posted findings.
 * @param {{ findings: import('./types.js').Finding[], others: OtherReview[], run?: typeof runCommand }} compared - This review's findings, each other review's, and how to run claude
 * @returns {Promise<Array<OverlapCounts & { otherModel?: string }>>} The counts against each other review, and its model, or models, if known
 */
export async function compareWithOthers({
  findings,
  others,
  run = runCommand
}) {
  const results = []
  for (const { model, comments } of others) {
    const matches =
      findings.length > 0 && comments.length > 0
        ? await matchFindings({
            findings,
            comments: comments.map(({ where, body }) => ({
              author: 'review agent',
              where,
              body
            })),
            run
          })
        : []
    results.push({
      ...overlapCounts({ findings, comments, matches }),
      ...(model && { otherModel: model })
    })
  }
  return results
}

/**
 * @typedef {object} OverlapSummary
 * @property {number} comparisons - Pairs of agent reviews of the same commit compared
 * @property {number} prs - PRs they were on
 * @property {number} blockers - Blockers either review caught
 * @property {number} caughtByOne - Blockers only one of the two caught
 * @property {number} both - Blockers both caught
 * @property {number} severityDiffers - Blockers both caught, but one rated lower
 */

/**
 * @param {OverlapRecord[]} records - Every comparison recorded
 * @returns {OverlapSummary} The totals
 */
export function overlapSummary(records) {
  const total = (key) => records.reduce((sum, record) => sum + record[key], 0)
  const caughtByOne = total('onlyThis') + total('onlyOther')
  const both = total('both')
  const severityDiffers = total('severityDiffers')
  return {
    comparisons: records.length,
    prs: new Set(records.map(({ ref }) => ref)).size,
    blockers: caughtByOne + both + severityDiffers,
    caughtByOne,
    both,
    severityDiffers
  }
}
