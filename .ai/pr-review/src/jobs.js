import { randomUUID } from 'node:crypto'

/**
 * @typedef {'pending' | 'queued' | 'running' | 'done' | 'yours' | 'reviewedByYou' | 'skipped' | 'expired' | 'closed'} JobStatus - yours: a PR you opened, never offered for review. reviewedByYou: you or your agent reviewed it outside the bridge, such as from a Claude session
 */

/**
 * @typedef {object} Job
 * @property {string} id - Random ID, or the report's ID for a review saved before this run
 * @property {import('./types.js').PullRequest} pr - The PR
 * @property {string} title - PR title
 * @property {string} author - GitHub login of the PR's author
 * @property {import('./github-reviews.js').PeerReview[]} [reviews] - Its GitHub reviews, from your agent, you and others
 * @property {string} [prState] - MERGED or CLOSED, once a reviewed PR is
 * @property {string} [messageTs] - The Slack message that linked it, for reactions
 * @property {string} [branch] - Its head branch, to tell stacked PRs apart
 * @property {string} [baseBranch] - The branch it merges into: another PR's branch when it's stacked on that PR
 * @property {string} [threadTs] - The Slack thread that message is in: the message itself if it's top-level
 * @property {string} [groupId] - The feature it belongs to: PRs in a group are reviewed together
 * @property {string[]} [dependsOn] - PR URLs its description says it depends on
 * @property {import('./merge-danger.js').MergeDanger} [mergeDanger] - Its description's Merge Danger section, if it has one
 * @property {JobStatus} status - Where it's got to
 * @property {string} [createdAt] - When the link was seen (ISO)
 * @property {string} [openedAt] - When the PR was opened on GitHub (ISO)
 * @property {string | null} [readyAt] - When the PR was last ready for review (ISO), null while it's a draft
 * @property {number} [waitingHours] - Working hours since it was ready for review, worked out when the list is sent
 * @property {number} [linesChanged] - Lines the PR adds and removes, as GitHub last said
 * @property {string} [startedAt] - When the review started (ISO)
 * @property {string} [finishedAt] - When it finished, was skipped or expired (ISO)
 * @property {string} [headSha] - Commit reviewed
 * @property {import('./outcome.js').ReviewOutcome} [outcome] - The reaction it got
 * @property {number} [blockers] - Blocker count
 * @property {number} [suggestions] - Suggestion count
 * @property {number} [nits] - Nit count
 * @property {import('./types.js').Finding[]} [findings] - What the review found
 * @property {number} [comments] - How many of them the agent posts itself
 * @property {number} [postedByYou] - How many of those left for you you've posted
 * @property {import('./left-for-you.js').LeftFinding[]} [leftForYou] - Those it left for you to post or dismiss, and any from follow-up checks
 * @property {boolean} [posted] - Whether the findings, or the note that there are none, are on the PR
 * @property {boolean} [posting] - Whether they're being posted right now
 * @property {string} [checkedSha] - The commit the last follow-up check looked at
 * @property {string} [checkedAt] - When it read the threads (ISO)
 * @property {import('./threads.js').FollowUpReason} [followUp] - Why the PR needs a follow-up check
 * @property {import('./checks.js').Checks} [checks] - Where the PR's checks on its head commit stand
 * @property {number} [openThreads] - How many review threads from your account (your agent's included) are still open on the PR
 * @property {string} [followUpSeenHead] - The PR's head commit when it was flagged for a follow-up
 * @property {string} [followUpHead] - The PR's head commit when the check was queued
 * @property {'queued' | 'running'} [rechecking] - Where a follow-up check has got to
 * @property {import('./types.js').FollowUp} [pendingFollowUp] - A check's results waiting to be posted
 * @property {{ resolved: number, notAddressed: number, at: string }} [lastFollowUp] - The last posted check
 * @property {string} [followUpError] - Why the last check or its posting failed
 * @property {number} [alreadyRaised] - How many findings weren't posted because someone had already raised them on the PR
 * @property {import('./own-prs.js').OwnPullRequestStatus} [own] - For your own PRs: the comments others left, and whether it's ready to merge
 * @property {'queued' | 'running'} [addressing] - Where addressing your PR's comments has got to
 * @property {string} [addressHead] - The PR's head commit when addressing was queued
 * @property {import('./own-prs.js').PendingAddress} [pendingAddress] - Replies from addressing comments, waiting to be posted
 * @property {import('./own-prs.js').LastAddress} [lastAddress] - What the last run addressing comments did
 * @property {string} [addressError] - Why addressing comments, or posting the replies, failed
 * @property {{ step: string, since: string }} [progress] - The step a job on one of your PRs (addressing comments, fixing checks, merging main in) has reached, such as the agent's latest tool call, and when the job started (ISO), for the review page
 * @property {string} [setAsideRun] - The stash holding the changes the bridge's own run left in one of your PRs' worktrees when it stopped part way (restarted, say), set aside so the next run started again
 * @property {{ name: string, reason: string, task: string, headSha?: string, summary?: string }} [stuckWorktree] - One of your PRs' worktrees in a state the bridge won't touch (uncommitted changes, a merge in progress, commits not on GitHub that won't rebase cleanly, npm ci failing): its name, relative to your nrf-solution checkout (e.g. .worktrees/frontend-675), for you or a coding agent to switch to, what's wrong, what the bridge couldn't do (e.g. address comments), the PR's head commit then, and what the agent said it did, if it ran
 * @property {{ runs: string, heads: Record<string, string> }} [dependencyWatch] - One of your PRs' failed journey test jobs (their IDs, joined), and the head commit of each of your PRs it depends on when they were last seen, to re-run them once one moves
 * @property {import('./workspace.js').SetAside} [setAside] - Your commits in one of your PRs' worktrees that weren't on GitHub and clashed with its branch, so were kept under a ref and the worktree moved to GitHub's branch
 * @property {number} [localCommits] - How many of your commits in one of your PRs' worktrees aren't on GitHub, rebased onto the PR's head at the last checkout, to go out with the next push
 * @property {number[]} [handledComments] - Last comments of threads already addressed, so they aren't addressed again
 * @property {string[]} [handledReviews] - Feedback outside threads already addressed, keyed by own-prs' handledKey, so it isn't addressed again
 * @property {import('./own-prs.js').ReviewNudge} [reviewNudge] - Replies not yet told to the reviewers in Slack, held back while comments wait for your decision, or until the PR's Slack message is found
 * @property {boolean} [decisionsUntold] - Whether you're still to be told in Slack about comments left for you, held back until the PR's Slack message is found
 * @property {'queued' | 'running'} [checksFixing] - Where fixing your PR's failed checks and SonarCloud issues has got to
 * @property {string} [checksFixHead] - The commit fixing them was last tried on, so it isn't tried there again
 * @property {import('./own-prs.js').ScanRerun} [scanRerun] - The re-run of the SonarCloud scan after its analysis of one of your PRs failed
 * @property {import('./own-prs.js').LastChecksFix} [lastChecksFix] - What the last run fixing them did
 * @property {string} [checksFixError] - Why fixing them failed
 * @property {'queued' | 'running'} [branchUpdating] - Where bringing your PR up to date with its base branch has got to
 * @property {boolean} [branchUpdateConflicts] - Whether GitHub said it conflicts with its base branch when the update was queued
 * @property {string} [branchUpdateHead] - The head commit that was last tried from, so it isn't tried again
 * @property {import('./own-prs.js').LastBranchUpdate} [lastBranchUpdate] - What the last run bringing it up to date did
 * @property {string} [branchUpdateError] - Why bringing it up to date failed
 * @property {string} [reportPath] - Where the report is saved
 * @property {string} [error] - Why the last review failed, while it waits to be tried again
 */

const OPEN_STATUSES = new Set(['pending', 'queued', 'running'])

/** @typedef {ReturnType<typeof createJobStore>} JobStore */

/**
 * When a PR was last ready for review: what GitHub said, or what its job
 * already knew when GitHub didn't say (gh pr view doesn't say when a PR was
 * marked ready, only the batched checks do).
 * @param {{ view: import('./github-reviews.js').PullRequestView, job?: Job }} known - What GitHub said of the PR, and its job, if it has one
 * @returns {{ readyAt?: string | null }} When it was last ready, if known
 */
export function keptReadyAt({ view, job }) {
  if (view.readyAt !== undefined) return { readyAt: view.readyAt }
  return job?.readyAt === undefined ? {} : { readyAt: job.readyAt }
}

/**
 * What the review page shows, held in memory only. Finished reviews come from
 * the saved reports, and PRs still waiting are found again in Slack at
 * startup, so nothing here needs saving.
 * @param {{ reports: import('./reports.js').ReportSummary[], now?: () => Date }} options - Saved reports, and a clock
 */
export function createJobStore({ reports, now = () => new Date() }) {
  /** @type {Job[]} */
  const jobs = reports.map((report) => ({ ...report, status: 'done' }))
  const timestamp = () => now().toISOString()
  /**
   * @param {{ job: Job, pr: import('./types.js').PullRequest }} pair - A job, and a PR
   * @returns {boolean} Whether the job is for that PR
   */
  const isSamePr = ({ job, pr }) =>
    job.pr.repo === pr.repo && job.pr.number === pr.number

  return {
    /**
     * @param {{ pr: import('./types.js').PullRequest, title: string, author: string, reviews: import('./github-reviews.js').PeerReview[], messageTs: string, status?: JobStatus }} details - The PR, its GitHub reviews, the message that linked it, and its status if it isn't waiting for approval
     * @returns {Job} The new job
     */
    add(details) {
      const job = {
        id: randomUUID(),
        status: 'pending',
        createdAt: timestamp(),
        ...details
      }
      jobs.unshift(job)
      return job
    },

    /**
     * @param {Partial<Job> & { id: string }} change - The job's ID, and the fields to change
     * @returns {Job | undefined} The updated job, if it exists
     */
    update({ id, ...changes }) {
      const job = jobs.find((candidate) => candidate.id === id)
      return job && Object.assign(job, changes)
    },

    /**
     * @param {string} groupId - A group
     * @returns {Job[]} The group's jobs, newest first
     */
    inGroup: (groupId) => jobs.filter((job) => job.groupId === groupId),

    /**
     * Moves every job in one group into another.
     * @param {{ from: string, to: string }} groups - The group to empty, and the one to join
     */
    regroup({ from, to }) {
      for (const job of jobs) {
        if (job.groupId === from) {
          job.groupId = to
        }
      }
    },

    /**
     * @param {{ pr: import('./types.js').PullRequest, statuses: JobStatus[] }} lookup - The PR, and the statuses to look for
     * @returns {Job | undefined} The newest job for the PR with one of them
     */
    latestFor: ({ pr, statuses }) =>
      jobs.find(
        (job) => statuses.includes(job.status) && isSamePr({ job, pr })
      ),

    /**
     * @param {string} id - Job ID
     * @returns {Job | undefined} The job
     */
    get: (id) => jobs.find((job) => job.id === id),

    /** @returns {Job[]} Every job, newest first */
    list: () => [...jobs],

    /**
     * @param {import('./types.js').PullRequest} pr - The PR
     * @returns {boolean} Whether it's already waiting, queued or being reviewed
     */
    hasOpenJob: (pr) =>
      jobs.some(
        (job) => OPEN_STATUSES.has(job.status) && isSamePr({ job, pr })
      ),

    /**
     * @param {{ pr: import('./types.js').PullRequest, headSha?: string }} lookup - The PR, and a commit (any commit if left out)
     * @returns {boolean} Whether a review of it is saved
     */
    isReviewed: ({ pr, headSha }) =>
      jobs.some(
        (job) =>
          job.status === 'done' &&
          isSamePr({ job, pr }) &&
          (!headSha || job.headSha === headSha)
      ),

    /**
     * Marks jobs still waiting for approval after maxAgeMs as expired.
     * @param {number} maxAgeMs - How long a job may wait
     */
    expirePending(maxAgeMs) {
      const cutoff = now().getTime() - maxAgeMs
      for (const job of jobs) {
        if (
          job.status === 'pending' &&
          new Date(job.createdAt).getTime() < cutoff
        ) {
          Object.assign(job, { status: 'expired', finishedAt: timestamp() })
        }
      }
    }
  }
}
