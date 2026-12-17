import { checksPassed } from './checks.js'

/** A PR in any of these isn't reviewed yet, or is one of yours. */
const NOT_REVIEWED_STATUSES = new Set(['pending', 'queued', 'running', 'yours'])

/**
 * The review of a PR whose threads are followed up: your agent's latest
 * review that's on GitHub (one saved before reviews with nothing to raise
 * were posted has posted unset), or else one you posted elsewhere.
 * @param {import('./jobs.js').Job[]} group - The PR's jobs, newest first
 * @returns {import('./jobs.js').Job | undefined} The job, if the PR has been reviewed
 */
export const followedJob = (group) =>
  group.find((job) => job.status === 'done' && job.posted !== false) ??
  group.find((job) => job.status === 'reviewedByYou')

/**
 * Whether a reviewed, open PR is ready for you to approve: none of your
 * account's threads on it are open, its checks (PR checks, journey tests and
 * SonarCloud's quality gate) have passed, nothing is waiting to be posted
 * or checked, and you haven't approved it yet. A repo with no checks has
 * nothing to wait for.
 * @param {import('./jobs.js').Job[]} group - The PR's jobs, newest first
 * @returns {boolean} Whether it's ready
 */
export function isReadyToApprove(group) {
  const followed = followedJob(group)
  const latestReview = group.find((job) => job.status === 'done')
  // The followed job's reviews are refreshed every check; a skipped job's
  // aren't.
  const approvedByYou = (followed?.reviews ?? []).some(
    (review) => review.kind === 'me' && review.state === 'APPROVED'
  )
  const isBusy = group.some(
    (job) =>
      NOT_REVIEWED_STATUSES.has(job.status) ||
      job.prState ||
      job.followUp ||
      job.rechecking ||
      job.pendingFollowUp
  )
  return (
    followed?.openThreads === 0 &&
    checksPassed(followed.checks) &&
    latestReview?.posted !== false &&
    !approvedByYou &&
    !isBusy
  )
}

/**
 * Marks the job the review page shows as ready to approve, for each PR that
 * is. Worked out afresh for every request, so it's never out of date.
 * @param {import('./jobs.js').Job[]} jobs - Every job, newest first
 * @returns {Array<import('./jobs.js').Job & { readyToApprove?: true }>} The jobs, with the flag added
 */
export function markReadyToApprove(jobs) {
  const ready = new Set()
  for (const group of Map.groupBy(jobs, (job) => job.pr.url).values()) {
    if (isReadyToApprove(group)) {
      ready.add(followedJob(group))
    }
  }
  return jobs.map((job) =>
    ready.has(job) ? { ...job, readyToApprove: true } : job
  )
}
