import { awaitsSignOff } from './merge-danger.js'

const DEPENDS_ON_PATTERN =
  /^\s*Depends-On:\s*<?(https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+)/gim

/**
 * Reads the PRs a PR's description says it depends on: lines such as
 * `Depends-On: https://github.com/DEFRA/nrf-backend/pull/438`.
 * @param {string} [body] - The PR's description
 * @returns {string[]} PR URLs
 */
export const parseDependsOn = (body = '') =>
  [...body.matchAll(DEPENDS_ON_PATTERN)].map(([, url]) => url)

/**
 * @param {string} url - A PR URL
 * @returns {string} The same URL in lower case, as GitHub's owner and repo names aren't case sensitive
 */
const normalised = (url) => url.toLowerCase()

/**
 * Works out which group a linked PR joins. PRs belong to one feature when one
 * depends on the other (either way round), or when they were linked in the
 * same Slack message. A PR with neither starts a group named after its
 * message. A PR related to several groups joins them all into one.
 * @param {{ pr: import('./types.js').PullRequest, messageTs?: string, dependsOn: string[], jobs: import('./jobs.js').Job[] }} link - The PR, the message that linked it (none if it was found on GitHub), the PRs it depends on, and the jobs so far
 * @returns {{ groupId: string, mergeFrom: string[] }} The group to join, and groups to merge into it
 */
export function groupFor({ pr, messageTs, dependsOn, jobs }) {
  const url = normalised(pr.url)
  const dependencies = new Set(dependsOn.map(normalised))
  const related = jobs.filter(
    (job) =>
      job.groupId &&
      normalised(job.pr.url) !== url &&
      (dependencies.has(normalised(job.pr.url)) ||
        job.dependsOn?.some((other) => normalised(other) === url) ||
        (messageTs !== undefined && job.messageTs === messageTs))
  )
  const groups = [...new Set(related.map((job) => job.groupId))]
  // A PR found on GitHub rather than in Slack has no message to name a group.
  const [groupId = messageTs ?? pr.url, ...mergeFrom] = groups
  return { groupId, mergeFrom }
}

/**
 * One PR's findings from a group review. File paths are made relative to the
 * PR's repo, as GitHub needs, in case the review gave them from the workspace
 * root (such as frontend/src/... rather than src/...).
 * @param {{ findings: import('./types.js').Finding[], url: string, path: string }} pr - The group review's findings, and the PR's URL and checkout path
 * @returns {import('./types.js').Finding[]} The findings on that PR
 */
export const findingsFor = ({ findings, url, path }) =>
  findings
    .filter((finding) => finding.pr === url)
    .map((finding) => ({
      ...finding,
      file: finding.file.startsWith(`${path}/`)
        ? finding.file.slice(path.length + 1)
        : finding.file
    }))

/**
 * The Slack messages that get 💬 after a group review: those where any of
 * their PRs has findings. A message whose PRs had nothing to raise gets no
 * reaction.
 * @param {import('./types.js').PullRequestFindings[]} reviewed - Each PR's message and findings
 * @returns {Set<string>} The messages' timestamps
 */
export const messagesWithFindings = (reviewed) =>
  new Set(
    reviewed
      .filter(({ messageTs, findings }) => messageTs && findings.length > 0)
      .map(({ messageTs }) => messageTs)
  )

/**
 * Who's holding back an approval: reviewers who haven't approved and still
 * have threads open on the PR. Their comments need resolving (or their own
 * approval) before the PR counts as approved, even if someone else approved.
 * @param {import('./github-reviews.js').PeerReview[]} reviews - The PR's reviews, with their open threads
 * @returns {string[]} Their logins
 */
export function unresolvedBy(reviews) {
  const approvers = new Set(
    reviews
      .filter(({ state }) => state === 'APPROVED')
      .map(({ reviewer }) => reviewer)
  )
  return [
    ...new Set(
      reviews
        .filter(
          ({ reviewer, openThreads = 0 }) =>
            openThreads > 0 && !approvers.has(reviewer)
        )
        .map(({ reviewer }) => reviewer)
    )
  ]
}

/**
 * Whether a PR's reviews approve it: someone's latest review approves it,
 * nobody's asks for changes, as GitHub's own review decision would have it,
 * no other reviewer still has comments open, and if its Merge Danger needs a
 * sign-off, someone approved it with a comment.
 * @param {import('./merge-danger.js').ApprovalState} pr - The PR's reviews and Merge Danger
 * @returns {boolean} Whether it's approved
 */
export const reviewsApprove = ({ reviews, mergeDanger }) => {
  const states = new Set(reviews.map((review) => review.state))
  return (
    states.has('APPROVED') &&
    !states.has('CHANGES_REQUESTED') &&
    unresolvedBy(reviews).length === 0 &&
    !awaitsSignOff({ reviews, mergeDanger })
  )
}

/**
 * @param {import('./jobs.js').Job[]} prJobs - The PR's jobs, newest first
 * @returns {import('./merge-danger.js').ApprovalState} The reviews and Merge Danger on its newest job that has reviews
 */
const latestApprovalState = (prJobs) => {
  const job = prJobs.find(({ reviews }) => reviews)
  return { reviews: job?.reviews ?? [], mergeDanger: job?.mergeDanger }
}

/**
 * Each Slack message's PRs, with each PR's jobs.
 * @param {import('./jobs.js').Job[]} jobs - Every job, newest first
 * @returns {Array<[string, import('./jobs.js').Job[][]]>} Each message's timestamp, and its PRs' jobs
 */
const messagePullRequests = (jobs) =>
  [
    ...Map.groupBy(
      jobs.filter((job) => job.messageTs),
      (job) => job.messageTs
    )
  ].map(([messageTs, messageJobs]) => [
    messageTs,
    [...Map.groupBy(messageJobs, (job) => job.pr.url).values()]
  ])

/**
 * The Slack messages to mark ✅: every PR the message linked has been approved
 * by someone, with no other reviewer's comments still open. Approval is
 * always by a person, never your agent, whose reviews are only ever comments.
 * @param {import('./jobs.js').Job[]} jobs - Every job, newest first
 * @returns {Set<string>} The messages' timestamps
 */
export const approvedMessages = (jobs) =>
  new Set(
    messagePullRequests(jobs)
      .filter(([, prs]) =>
        prs.every((prJobs) => reviewsApprove(latestApprovalState(prJobs)))
      )
      .map(([messageTs]) => messageTs)
  )

/**
 * The Slack messages that lose their ✅: an open PR the message linked has
 * been approved, but another reviewer's comments are open or someone asks for
 * changes, such as comments left after the approval. They should at least be
 * considered before the PR is merged. A merged or closed PR's reviews aren't
 * read any more, so it's left as it was.
 * @param {import('./jobs.js').Job[]} jobs - Every job, newest first
 * @returns {Set<string>} The messages' timestamps
 */
export function heldBackMessages(jobs) {
  const isHeldBack = (prJobs) => {
    const approval = latestApprovalState(prJobs)
    return (
      !prJobs.some((job) => job.prState) &&
      approval.reviews.some(({ state }) => state === 'APPROVED') &&
      !reviewsApprove(approval)
    )
  }
  return new Set(
    messagePullRequests(jobs)
      .filter(([, prs]) => prs.some(isHeldBack))
      .map(([messageTs]) => messageTs)
  )
}
