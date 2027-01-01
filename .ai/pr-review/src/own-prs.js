import { checksPassed } from './checks.js'
import {
  addDependsOn,
  decisionTag,
  feedbackMarker,
  pointsForYou,
  fetchPullRequest,
  rerunJob,
  updateBranch
} from './github-reviews.js'
import {
  fetchFailedLog,
  fetchServiceErrors,
  setupFailureOf
} from './check-logs.js'
import { unresolvedBy } from './groups.js'
import { awaitsSignOff } from './merge-danger.js'
import { addressComments, fixChecks, resolveConflicts } from './review.js'
import { fetchSonarIssues } from './sonar.js'
import {
  canPush,
  commentOnPullRequest,
  fetchThreads,
  incomingComments,
  isFromTeam,
  replyToThread
} from './threads.js'
import {
  checkOutBranch,
  conflictMarkers,
  finishRun,
  isWorktreeSettled,
  mergeBase,
  pushBranch
} from './workspace.js'

/** GitHub's merge states in which an approved PR can be merged. */
const MERGEABLE_STATES = new Set(['CLEAN', 'HAS_HOOKS'])

/** How long whether someone can push to a repo is remembered. */
const TEAM_MAX_AGE_MS = 60 * 60 * 1000

/** gh api's errors for a reply that can never be posted: the thread or comment has gone, or the PR is locked. */
const UNDELIVERABLE = /HTTP (404|422)/

/**
 * Where the comments others left on your PR stand. Each numbered finding in
 * a review's summary counts as a comment: unanswered until you comment in the
 * PR's conversation after it, then replied to until the reviewer approves.
 * @typedef {object} OwnPullRequestStatus
 * @property {string} headSha - The PR's head commit at the last refresh
 * @property {string} [headCommittedAt] - When that commit was made (ISO)
 * @property {number} total - Comments others left on the PR: threads they started, and points in their feedback outside threads (review summaries and conversation comments)
 * @property {number} resolved - How many of them are resolved
 * @property {number} unanswered - Unresolved comments waiting for an answer from you
 * @property {number} waiting - Unanswered comments from the team the bridge hasn't addressed yet
 * @property {string[]} from - Who left the unanswered comments
 * @property {number} replied - Unresolved comments you've replied to, waiting for whoever left them to resolve them
 * @property {string[]} repliedFrom - Who left those
 * @property {DecisionWaiting[]} [needsYou] - Comments the bridge left for you to decide that are still waiting: its reply tagging you is the thread's last word, or it's in its answer to feedback not yet settled
 * @property {boolean} readyToMerge - Approved, every comment resolved, and mergeable
 */

/** @typedef {'fixed' | 'answered' | 'flagged'} AddressOutcome - Changed the code, answered without a change, or left for you with a reply tagging you */

/**
 * A reply to post: in a thread, or as a comment answering a review's
 * findings.
 * @typedef {object} AddressAction
 * @property {import('./threads.js').AgentThread} [thread] - The thread to reply in
 * @property {import('./github-reviews.js').Feedback} [review] - The feedback (a review summary or conversation comment) whose points the comment answers
 * @property {string} body - The reply to post
 * @property {boolean} fixed - Whether the code was changed for it
 * @property {AddressOutcome[]} outcomes - What was done: one for a thread, one per point for feedback
 * @property {string[]} [flagged] - Where each comment it leaves for you is, as NeedsYou names it
 * @property {boolean} [replied] - Set once the reply is posted
 */

/**
 * A comment left for you to decide, with a reply on the PR tagging you.
 * @typedef {object} NeedsYou
 * @property {string} [where] - Where it is, as the dashboard and Slack name it: "app/x.py:12", or "engingem's point 3"
 * @property {string} [url] - The reply tagging you, on GitHub
 * @property {string} [path] - The file the thread is on, for a thread
 * @property {number | null} [line] - Its line
 * @property {string} reply - What you need to decide
 */

/** @typedef {Pick<NeedsYou, 'where' | 'reply' | 'url'>} DecisionWaiting - A comment left for you that's still waiting, read from GitHub */

/**
 * @typedef {object} AddressPlan
 * @property {AddressAction[]} actions - The replies to post
 * @property {NeedsYou[]} needsYou - The comments left for you
 */

/**
 * @typedef {object} AddressCounts
 * @property {number} fixed - Comments fixed and replied to
 * @property {number} answered - Comments answered without a change
 * @property {number} [flagged] - Comments left for you, with a reply tagging you
 * @property {number} skipped - Replies that couldn't be posted, such as to a deleted thread
 */

/**
 * @typedef {object} WaitingComments
 * @property {import('./threads.js').AgentThread[]} threads - Unanswered threads to address
 * @property {import('./github-reviews.js').Feedback[]} reviews - Feedback outside threads with points to address: unanswered, or with your decision on them
 */

/**
 * @typedef {object} PendingAddress
 * @property {string} headSha - The commit pushed (or the branch's head, if nothing changed)
 * @property {boolean} pushed - Whether any commits were pushed
 * @property {string} summary - What was changed, and which checks ran
 * @property {AddressAction[]} actions - Replies still to post
 * @property {string[]} reviewers - Who to tag in Slack
 * @property {NeedsYou[]} needsYou - Threads left for you to decide
 * @property {number[]} handled - The last comment of each thread addressed, so it isn't addressed again
 * @property {string[]} [handledReviews] - The feedback addressed (keyed by handledKey), so it isn't addressed again
 * @property {AddressCounts} done - Replies posted so far
 * @property {boolean} [slackPosted] - Set once the Slack thread has been told, or what to tell it is held back on the job
 * @property {string} [slackError] - Why the Slack thread couldn't be told
 */

/**
 * @typedef {AddressCounts & { headSha: string, pushed: boolean, summary: string, needsYou: NeedsYou[], slackError?: string, at: string }} LastAddress
 */

/** GitHub's merge states for a branch behind its base, or conflicting with it. */
const OUT_OF_DATE = new Set(['BEHIND', 'DIRTY'])

/**
 * What the last run bringing a PR up to date with its base branch did.
 * @typedef {object} LastBranchUpdate
 * @property {string} triedOn - The PR's head commit it started from
 * @property {string} headSha - The commit pushed (or the branch's head, if nothing changed)
 * @property {boolean} pushed - Whether the branch was updated
 * @property {string[]} conflicts - The files that conflicted, none if it merged cleanly
 * @property {string} summary - What was done
 * @property {string} at - When it finished (ISO)
 */

/** How many fixes in a row the bridge tries on commits its own fixes pushed. */
const MAX_FIX_ATTEMPTS = 2

/**
 * What the last run fixing failed checks and SonarCloud's issues did.
 * @typedef {object} LastChecksFix
 * @property {string} triedOn - The commit the problems were found on
 * @property {string} headSha - The commit pushed (or the branch's head, if nothing changed)
 * @property {boolean} pushed - Whether any commits were pushed
 * @property {number} attempt - How many fixes in a row this is, counting those on commits earlier fixes pushed
 * @property {number} fixed - How many problems were fixed
 * @property {Array<{ what: string, reason: string }>} notFixed - The problems left, and why
 * @property {string[]} [dependsOnAdded] - PRs added to the description as Depends-On
 * @property {string} summary - What was changed, and which checks ran
 * @property {string} at - When it finished (ISO)
 */

/**
 * A failed check or SonarCloud issue, as the fix is given it.
 * @typedef {object} CheckProblem
 * @property {string} id - The check's name, or SonarCloud's key for the issue
 * @property {'check' | 'sonar'} source - A failed CI job, or a SonarCloud issue
 * @property {string} what - How the dashboard names it
 * @property {{ log: string, serviceErrors?: string } | import('./sonar.js').SonarIssue} details - What went wrong: the end of the job's log (and for the journey tests, what the services logged), or the issue
 * @property {number} [jobId] - A failed CI job's ID, to re-run it
 */

/**
 * What a run fixing a PR's checks did, counting only the problems it was
 * given, and how many runs in a row this is on commits its fixes pushed.
 * @param {{ job: import('./jobs.js').Job, headSha: string, pushedSha: string, dependsOnAdded: string[], result: import('./review.js').ChecksFixResult, problems: CheckProblem[] }} run - The PR's job, the commit fixed and the one pushed, the PRs now depended on, the agent's result, and the problems it was given
 * @returns {LastChecksFix} The record
 */
function checksFixRecord({
  job,
  headSha,
  pushedSha,
  dependsOnAdded,
  result,
  problems
}) {
  const byId = new Map(problems.map((problem) => [problem.id, problem]))
  const last = job.lastChecksFix
  return {
    triedOn: headSha,
    headSha: pushedSha,
    pushed: pushedSha !== headSha,
    dependsOnAdded,
    attempt: last?.headSha === headSha ? last.attempt + 1 : 1,
    fixed: result.fixed.filter((id) => byId.has(id)).length,
    notFixed: result.notFixed
      .filter(({ id }) => byId.has(id))
      .map(({ id, reason }) => ({ what: byId.get(id).what, reason })),
    summary: result.summary,
    at: new Date().toISOString()
  }
}

/**
 * @param {string} sha - A commit SHA
 * @returns {string} Its short form
 */
const short = (sha) => sha.slice(0, 7)

/**
 * @param {string} url - A PR's URL
 * @returns {string | undefined} Its repo, e.g. DEFRA/nrf-backend
 */
const repoOf = (url) =>
  url.match(/github\.com\/([^/]+\/[^/]+)\/pull\//)?.[1]?.toLowerCase()

/**
 * The PRs to add as Depends-On, leaving out any from a repo the PR already
 * depends on a PR in, or one earlier in the list: CI's Depends-On step can't
 * check out two PRs from one repo, so the top of a stack is enough.
 * @param {{ dependsOn: string[], urls: string[] }} add - The PRs depended on now, and those to add
 * @returns {string[]} Those to add
 */
function withoutSecondFromRepo({ dependsOn, urls }) {
  const repos = new Set(dependsOn.map(repoOf))
  return urls.filter((url) => {
    const isNew = !repos.has(repoOf(url))
    repos.add(repoOf(url))
    return isNew
  })
}

/**
 * The repos whose PRs can be Depends-On: the running services and journey
 * tests, deployed together for the journey tests. An nrf-library change
 * reaches a repo through a tagged version in package.json instead, and
 * nrf-solution isn't deployed.
 */
const DEPENDS_ON_REPOS = new Set(
  [
    'nrf-frontend',
    'nrf-backend',
    'nrf-impact-assessor',
    'nrf-admin-frontend',
    'nrf-journey-tests'
  ].map((repo) => `defra/${repo}`)
)

/** How long a re-run SonarCloud scan has to give a result before it needs you. */
const SCAN_RERUN_MAX_MS = 30 * 60 * 1000

/**
 * What was done about a SonarCloud analysis that failed to run. There's no
 * code to fix, so it's never given to the agent or left in a worktree.
 * @typedef {object} ScanRerun
 * @property {string} headSha - The commit it failed on
 * @property {number} checkId - SonarCloud's check run that failed
 * @property {string} at - When the scan was re-run (ISO)
 * @property {string} url - Where to re-run it yourself
 * @property {string} [needsYou] - Why it needs you, once re-running it hasn't worked
 */

/**
 * A SonarCloud analysis that failed on one of your PRs.
 * @typedef {object} AnalysisToRerun
 * @property {import('./jobs.js').Job} job - The PR's job
 * @property {string} headSha - Its head commit
 * @property {import('./checks.js').FailedAnalysis} analysis - The analysis
 */

/**
 * Where to re-run a PR's SonarCloud scan yourself.
 * @param {{ pr: import('./types.js').PullRequest, scanJobId?: number }} scan - The PR, and the CI job that runs its scan, if known
 * @returns {string} The job's page, or the PR's checks
 */
const scanUrl = ({ pr, scanJobId }) =>
  scanJobId
    ? `https://github.com/${pr.owner}/${pr.repo}/runs/${scanJobId}`
    : `${pr.url}/checks`

/** The CI job that runs the journey tests, which check Depends-On PRs out. */
const JOURNEY_TESTS = /journey tests/i

/**
 * Whether a PR a failed CI job depends on has moved since: its head changed
 * since the job's failure was last seen or, the first time it's seen, its
 * head commit was made after the job finished, which catches a move before
 * the bridge started. Only the first sighting goes by time, so a re-run
 * GitHub hasn't shown yet, or one it refused, isn't sent again.
 * @param {{ failed: import('./checks.js').FailedRun[], seen?: import('./jobs.js').Job['dependencyWatch'], dependencies: Array<[string, OwnPullRequestStatus]> }} watch - The failed jobs, the heads noted when they were last seen (if they were), and where each PR they depend on stands
 * @returns {boolean} Whether one has moved
 */
function hasDependencyMoved({ failed, seen, dependencies }) {
  const finishedTimes = failed
    .map(({ completedAt }) => Date.parse(completedAt ?? ''))
    .filter((time) => !Number.isNaN(time))
  const finished =
    finishedTimes.length > 0 ? Math.min(...finishedTimes) : Infinity
  return dependencies.some(([url, own]) =>
    seen
      ? seen.heads[url] !== undefined && seen.heads[url] !== own.headSha
      : Date.parse(own.headCommittedAt ?? '') > finished
  )
}

/**
 * Why a checks fix that said it fixed something left nothing to push, with
 * the Depends-On lines it asked for that weren't added (see addDependsOnFrom)
 * and what the agent said, so the dashboard shows why.
 * @param {{ result: import('./review.js').ChecksFixResult, view: import('./github-reviews.js').PullRequestView }} fix - The agent's result, and how GitHub has the PR
 * @returns {string} The error message
 */
function noCommitMessage({ result, view }) {
  const refused = (result.dependsOn ?? []).filter(
    (url) => !(view.dependsOn ?? []).includes(url)
  )
  const asked =
    refused.length > 0
      ? ` It asked for Depends-On ${refused.join(', ')}, which the bridge only adds for a PR it offered in a service or journey tests repo, one per repo.`
      : ''
  return `The agent said it fixed some checks but made no commit.${asked} It said: ${result.summary}`
}

/** What a checks fix says when every failure was a CI setup failure. */
const NO_FIX_RUN =
  'Not given to the agent: CI failed while setting up, before any test ran.'

/**
 * Splits a PR's problems into those for the agent to fix, and failed CI jobs
 * that stopped while checking out their Depends-On PRs, which are never the
 * PR's code to fix (see setupFailureOf).
 * @param {CheckProblem[]} problems - The problems
 * @returns {{ toFix: CheckProblem[], setupFailures: import('./review.js').ChecksFixResult['notFixed'] }} Those for the agent, and the setup failures with why
 */
function splitSetupFailures(problems) {
  const toFix = []
  const setupFailures = []
  for (const problem of problems) {
    const reason =
      problem.source === 'check'
        ? setupFailureOf(problem.details.log)
        : undefined
    if (reason) {
      setupFailures.push({ id: problem.id, reason })
    } else {
      toFix.push(problem)
    }
  }
  return { toFix, setupFailures }
}

/**
 * Whether one of your PRs can be merged: approved, with no thread waiting for
 * your answer, GitHub's required checks passing, and every check passed too
 * (journey tests, and SonarCloud's quality gate). Threads you've replied to
 * don't hold it back if whoever started them has approved: GitHub doesn't
 * require them resolved. Those from a reviewer who hasn't approved do: one
 * reviewer's approval doesn't settle another's comments. If its Merge Danger
 * needs a sign-off, a person must have approved it. Unread
 * checks mean not ready.
 * @param {{ view: { reviewDecision?: string | null, mergeStateStatus?: string | null, checks?: import('./checks.js').Checks, reviews?: import('./github-reviews.js').PeerReview[], mergeDanger?: import('./merge-danger.js').MergeDanger }, openComments: number }} pr - The PR as GitHub has it, with its checks, reviews and Merge Danger, and how many comments hold it back: unresolved threads others started waiting for your answer, and findings in review summaries not yet settled
 * @returns {boolean} Whether it's ready to merge
 */
export const isReadyToMerge = ({ view, openComments }) =>
  view.reviewDecision === 'APPROVED' &&
  openComments === 0 &&
  unresolvedBy(view.reviews ?? []).length === 0 &&
  !awaitsSignOff({
    reviews: view.reviews ?? [],
    mergeDanger: view.mergeDanger
  }) &&
  MERGEABLE_STATES.has(view.mergeStateStatus ?? '') &&
  checksPassed(view.checks)

/**
 * The threads on your PR waiting for the bridge, not already addressed: those
 * someone else had the last word in, and those where you answered the
 * bridge's reply leaving a comment for you to decide.
 * @param {{ threads: import('./threads.js').ReviewThread[], handled: number[], myLogin: string }} pr - The PR's threads, the last comments already addressed, and your login
 * @returns {import('./threads.js').AgentThread[]} The threads
 */
export function newThreads({ threads, handled, myLogin }) {
  const done = new Set(handled)
  return [
    ...incomingComments({ threads, myLogin }).unanswered,
    ...decidedThreads({ threads, myLogin })
  ].filter((thread) => !done.has(thread.comments.at(-1).databaseId))
}

/**
 * Unresolved threads where your reply follows the bridge's reply leaving the
 * comment for you to decide: your decision, for the bridge to act on.
 * @param {{ threads: import('./threads.js').ReviewThread[], myLogin: string }} pr - The PR's threads, and your login
 * @returns {import('./threads.js').ReviewThread[]} The threads
 */
function decidedThreads({ threads, myLogin }) {
  const asked = `🤖 ${decisionTag(myLogin)}`
  return threads.filter(({ isResolved, comments }) => {
    const [question, decision] = comments.slice(-2)
    return (
      !isResolved &&
      comments[0].author !== myLogin &&
      question?.author === myLogin &&
      question.body.startsWith(asked) &&
      decision?.author === myLogin &&
      !decision.body.startsWith('🤖')
    )
  })
}

/**
 * The agent's first decision for each key, ignoring any later one.
 * @template T
 * @param {{ decisions: T[], keyOf: (decision: T) => string }} found - Its decisions, and what each is about
 * @returns {Map<string, T>} The first decision for each
 */
function firstDecisions({ decisions, keyOf }) {
  const first = new Map()
  for (const decision of decisions) {
    if (!first.has(keyOf(decision))) {
      first.set(keyOf(decision), decision)
    }
  }
  return first
}

/**
 * Where a thread is, as the dashboard and Slack name it: "app/x.py:12".
 * @param {Pick<import('./threads.js').AgentThread, 'path' | 'line'>} thread - The thread
 * @returns {string} Where it is
 */
const threadWhere = ({ path, line }) => `${path}${line ? `:${line}` : ''}`

/**
 * The comments the bridge left for you to decide that are still waiting,
 * read from GitHub so they survive a restart: an unresolved thread whose last
 * word is its reply tagging you, and each point tagging you in its answer to
 * a review not yet settled. Your reply after it, or the reviewer approving,
 * clears one.
 * @param {{ prUrl: string, threads: import('./threads.js').ReviewThread[], feedback?: import('./github-reviews.js').Feedback[], myLogin: string }} pr - The PR's URL, its threads and feedback outside them, and your login
 * @returns {DecisionWaiting[]} Where each is, what you need to decide, and the reply tagging you
 */
export function decisionsWaiting({ prUrl, threads, feedback = [], myLogin }) {
  const reply = `🤖 ${decisionTag(myLogin)}`
  const inThreads = threads
    .filter(({ isResolved }) => !isResolved)
    .flatMap((thread) => {
      const last = thread.comments.at(-1)
      return last?.author === myLogin && last.body.startsWith(reply)
        ? [
            {
              where: threadWhere(thread),
              reply: last.body.slice(reply.length),
              url: `${prUrl}#discussion_r${last.databaseId}`
            }
          ]
        : []
    })
  const inAnswers = feedback
    .filter(({ status, answer }) => status === 'replied' && answer)
    .flatMap((item) =>
      pointsForYou({ answer: item.answer, author: myLogin }).map(
        ({ number, reply: text }) => ({
          where: pointWhere({ item, number }),
          reply: text,
          url: item.answerUrl
        })
      )
    )
  return [...inThreads, ...inAnswers]
}

/** What each job on your PRs was doing, as "Couldn't …" says it. */
const FAILED_TASKS = {
  addressError: 'address comments',
  checksFixError: 'fix failed checks',
  branchUpdateError: 'fix merge conflicts'
}

/** Where each of those jobs records the PR's head commit it ran on. */
const FAILED_HEADS = {
  addressError: 'addressHead',
  checksFixError: 'checksFixHead',
  branchUpdateError: 'branchUpdateHead'
}

const NO_DECISION = {
  status: 'needs-you',
  reply: 'No decision was made on this.'
}

/**
 * What a reply says about one comment: what was fixed and in which commit,
 * the answer, or that you need to decide, tagging you.
 * @param {{ decision: Pick<import('./review.js').AddressDecision, 'status' | 'reply'>, headSha: string, myLogin: string }} reply - The agent's decision, the commit pushed, and your login
 * @returns {{ text: string, outcome: AddressOutcome }} The reply, and what was done
 */
function replyText({ decision: { status, reply }, headSha, myLogin }) {
  if (status === 'fixed') {
    return {
      text: `Fixed in \`${short(headSha)}\`: ${reply}`,
      outcome: 'fixed'
    }
  }
  if (status === 'needs-you') {
    return { text: `${decisionTag(myLogin)}${reply}`, outcome: 'flagged' }
  }
  return { text: reply, outcome: 'answered' }
}

/**
 * The replies to post for what the agent did about each thread: one per thread,
 * keeping its first decision if it gave two. A thread it gave no decision on,
 * or left for you, gets a reply tagging you.
 * @param {{ decisions: import('./review.js').AddressDecision[], threads: import('./threads.js').AgentThread[], headSha: string, myLogin: string }} result - The agent's decisions, the threads it was given, the commit pushed, and your login
 * @returns {AddressPlan} The replies to post, and the threads left for you
 */
export function addressActions({ decisions, threads, headSha, myLogin }) {
  const first = firstDecisions({ decisions, keyOf: ({ id }) => id })
  const actions = []
  const needsYou = []
  for (const thread of threads) {
    const decision = first.get(thread.id) ?? NO_DECISION
    const { text, outcome } = replyText({ decision, headSha, myLogin })
    if (outcome === 'flagged') {
      needsYou.push({
        where: threadWhere(thread),
        path: thread.path,
        line: thread.line,
        reply: decision.reply
      })
    }
    actions.push({
      thread,
      body: `🤖 ${text}`,
      fixed: outcome === 'fixed',
      outcomes: [outcome],
      ...(outcome === 'flagged' && { flagged: [threadWhere(thread)] })
    })
  }
  return { actions, needsYou }
}

/**
 * Whether some feedback is answered as a whole rather than point by point:
 * a comment with no numbered headings.
 * @param {import('./github-reviews.js').Feedback} item - The feedback
 * @returns {boolean} Whether it's one point
 */
const isSinglePoint = ({ kind, findings }) =>
  kind === 'comment' && findings.length === 1

/**
 * Where a point of some feedback is, as the dashboard and Slack name it:
 * "engingem's point 3", or "engingem's comment" for a comment answered whole.
 * @param {{ item: import('./github-reviews.js').Feedback, number: number }} point - The feedback, and the point's number
 * @returns {string} Where it is
 */
const pointWhere = ({ item, number }) =>
  isSinglePoint(item)
    ? `${item.reviewer}'s comment`
    : `${item.reviewer}'s point ${number}`

/**
 * What the bridge's answer calls some feedback: "your review", or "your
 * comment", linked when it can be.
 * @param {import('./github-reviews.js').Feedback} item - The feedback
 * @returns {string} Its name, in GitHub's markdown
 */
const feedbackName = ({ kind, url }) => {
  if (kind === 'review') {
    return 'your review'
  }
  return url ? `[your comment](${url})` : 'your comment'
}

/**
 * Which piece of feedback the bridge has addressed: the feedback itself, or
 * your decision on it, so a later decision is acted on too.
 * @param {import('./github-reviews.js').Feedback} item - The feedback
 * @returns {string} Its key in a job's handledReviews
 */
export const handledKey = ({ id, decisionId }) =>
  decisionId ? `${id}@${decisionId}` : id

/**
 * One comment per piece of feedback answering it point by point, keeping
 * the agent's first decision on each, and marked so it's matched to the
 * feedback it answers. A point it gave no decision on, or left for you, tags
 * you.
 * @param {{ decisions: import('./review.js').FindingDecision[], feedback: import('./github-reviews.js').Feedback[], headSha: string, myLogin: string }} result - The agent's decisions on the points, the feedback it was given, the commit pushed, and your login
 * @returns {AddressPlan} The comments to post, and the points left for you
 */
export function feedbackActions({ decisions, feedback, headSha, myLogin }) {
  const first = firstDecisions({
    decisions,
    keyOf: ({ review, number }) => `${review}#${number}`
  })
  const actions = []
  const needsYou = []
  for (const item of feedback) {
    const flagged = []
    const lines = (item.decided ?? item.findings).map((number) => {
      const decision = first.get(`${item.id}#${number}`) ?? NO_DECISION
      const reply = replyText({ decision, headSha, myLogin })
      if (reply.outcome === 'flagged') {
        const where = pointWhere({ item, number })
        flagged.push(where)
        needsYou.push({ where, reply: decision.reply })
      }
      return { number, ...reply }
    })
    const outcomes = lines.map(({ outcome }) => outcome)
    actions.push({
      review: item,
      body: [
        `🤖 @${item.reviewer}, on ${feedbackName(item)}:`,
        '',
        ...(isSinglePoint(item)
          ? [lines[0].text]
          : lines.map(({ number, text }) => `${number}. ${text}`)),
        '',
        feedbackMarker(item.id)
      ].join('\n'),
      fixed: outcomes.includes('fixed'),
      outcomes,
      ...(flagged.length > 0 && { flagged })
    })
  }
  return { actions, needsYou }
}

/**
 * Replies to tell the reviewers about, held back while any comment is still
 * waiting for your decision, so they aren't asked to look again too soon.
 * @typedef {object} ReviewNudge
 * @property {string[]} reviewers - Who to tag
 * @property {Pick<AddressCounts, 'fixed' | 'answered'>} done - Comments fixed and answered, across the runs held back
 * @property {string} headSha - The last commit pushed (or the branch's head, if nothing was)
 * @property {boolean} pushed - Whether any of the runs pushed
 */

/**
 * The reply in the PR's Slack thread telling the reviewers their comments are
 * addressed. They're tagged where they can be; anyone who can't is named, and
 * asked to set their GitHub name to their Slack name.
 * @param {{ pr: import('./types.js').PullRequest, mentions: import('./people.js').Mention[], done: Pick<AddressCounts, 'fixed' | 'answered'>, headSha: string, pushed: boolean }} addressed - The PR, the reviewers, what was done, and the commit pushed
 * @returns {string} The message, in Slack's markup
 */
export function addressedMessage({ pr, mentions, done, headSha, pushed }) {
  const counts = [
    done.fixed > 0 ? `${done.fixed} fixed` : '',
    done.answered > 0 ? `${done.answered} answered` : ''
  ]
    .filter(Boolean)
    .join(', ')
  const commit = pushed ? ` in \`${short(headSha)}\`` : ''
  const who = mentions.map(({ text }) => text).join(' ')
  const unmatched = mentions
    .filter((mention) => mention.unmatched)
    .map(({ text }) => text)
  const nudge = unmatched.length
    ? ` (Couldn't tag ${unmatched.join(', ')}: set the name on your GitHub profile to your Slack name, and you'll be tagged next time.)`
    : ''
  return `Comments on ${linkTo(pr)} addressed${commit} (${counts}). ${who} ready for another look.${nudge}`
}

/**
 * Gives the comments a reply leaves for you its link, so Slack links to it.
 * Two comments can be in the same place (two threads on one line), so each
 * place links one comment not yet linked.
 * @param {{ pending: PendingAddress, action: AddressAction, url?: string }} posted - What's being posted, the reply, and its link on GitHub
 */
function linkDecisions({ pending, action, url }) {
  if (!url) {
    return
  }
  for (const where of action.flagged ?? []) {
    const item = pending.needsYou.find(
      (decision) => decision.where === where && !decision.url
    )
    if (item) {
      item.url = url
    }
  }
}

/**
 * @param {string} text - Text for Slack
 * @returns {string} It with the characters Slack's markup uses escaped
 */
const escapeSlack = (text) =>
  text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')

/**
 * The reply in the PR's Slack thread tagging you with the comments left for
 * you to decide, each linked to the reply tagging you if it's known.
 * @param {{ pr: import('./types.js').PullRequest, owner?: import('./people.js').Mention, needsYou: NeedsYou[] }} decisions - The PR, you, and the comments
 * @returns {string} The message, in Slack's markup
 */
export function decisionsMessage({ pr, owner, needsYou }) {
  const what =
    needsYou.length === 1
      ? '1 comment needs'
      : `${needsYou.length} comments need`
  return [
    `${owner?.text ?? 'You'}: ${what} your decision on ${linkTo(pr)}:`,
    ...needsYou.map(
      ({ where, reply, url }) =>
        `• ${url ? `<${url}|${escapeSlack(where)}>` : where}: ${reply}`
    )
  ].join('\n')
}

/**
 * @param {import('./types.js').PullRequest} pr - A PR
 * @returns {string} A Slack link to it: "<url|nrf-frontend#412>"
 */
const linkTo = (pr) => `<${pr.url}|${pr.repo}#${pr.number}>`

/**
 * Adds a run's replies to those already held back from the reviewers.
 * @param {{ earlier?: ReviewNudge, pending: PendingAddress }} runs - What's held back, if anything, and the run just posted
 * @returns {ReviewNudge | undefined} Everything to tell them, or undefined if nothing was answered
 */
export function mergeNudge({ earlier, pending }) {
  if (pending.done.fixed + pending.done.answered === 0) {
    return earlier
  }
  return {
    reviewers: [
      ...new Set([...(earlier?.reviewers ?? []), ...pending.reviewers])
    ],
    done: {
      fixed: (earlier?.done.fixed ?? 0) + pending.done.fixed,
      answered: (earlier?.done.answered ?? 0) + pending.done.answered
    },
    headSha: pending.pushed || !earlier ? pending.headSha : earlier.headSha,
    pushed: pending.pushed || Boolean(earlier?.pushed)
  }
}

/**
 * How many findings some reviews list between them.
 * @param {import('./github-reviews.js').Feedback[]} reviews - The reviews
 * @returns {number} How many
 */
const findingsIn = (reviews) =>
  reviews.reduce((total, { findings }) => total + findings.length, 0)

/**
 * Where the comments on your PR stand, counting each numbered finding in a
 * review's summary as a comment.
 * @param {{ incoming: import('./threads.js').IncomingComments, feedback?: import('./github-reviews.js').Feedback[] }} pr - Its threads' state, and its feedback outside threads
 * @returns {Omit<OwnPullRequestStatus, 'headSha' | 'waiting' | 'readyToMerge'>} The counts, and who left the comments still open
 */
export function commentsStatus({ incoming, feedback = [] }) {
  const withStatus = (status) =>
    feedback.filter((review) => review.status === status)
  const open = withStatus('open')
  const replied = withStatus('replied')
  /**
   * @param {{ names: string[], reviews: import('./github-reviews.js').Feedback[] }} sources - People who started threads, and reviews
   * @returns {string[]} Everyone, once each
   */
  const people = ({ names, reviews }) => [
    ...new Set([...names, ...reviews.map(({ reviewer }) => reviewer)])
  ]
  return {
    total: incoming.total + findingsIn(feedback),
    resolved: incoming.resolved + findingsIn(withStatus('settled')),
    unanswered: incoming.unanswered.length + findingsIn(open),
    from: people({ names: incoming.from, reviews: open }),
    replied: incoming.replied + findingsIn(replied),
    repliedFrom: people({ names: incoming.repliedFrom, reviews: replied })
  }
}

/**
 * Refuses a PR whose branch the bridge mustn't push to: one from a fork
 * (origin's branch of that name would be someone else's), or one whose head is
 * its own base branch.
 * @param {import('./github-reviews.js').PullRequestView} view - The PR as GitHub has it
 */
function refuseUnsafeBranch(view) {
  if (view.isFromFork) {
    throw new Error("The PR's branch is in a fork, so the bridge can't push it")
  }
  if (view.branch === view.baseBranch) {
    throw new Error(
      `The PR's branch is its base branch (${view.branch}), so the bridge won't push to it`
    )
  }
}

/**
 * What to post after the agent has addressed the threads and review findings,
 * and the commits are pushed.
 * @param {{ result: import('./review.js').AddressResult, waiting: WaitingComments, startSha: string, headSha: string, myLogin: string }} run - The agent's result, the comments it was given, the branch's head before and after, and your login
 * @returns {PendingAddress} The replies to post, and what to tell Slack
 */
function pendingFrom({ result, waiting, startSha, headSha, myLogin }) {
  const onThreads = addressActions({
    decisions: result.threads,
    threads: waiting.threads,
    headSha,
    myLogin
  })
  const onReviews = feedbackActions({
    decisions: result.findings ?? [],
    feedback: waiting.reviews,
    headSha,
    myLogin
  })
  const actions = [...onThreads.actions, ...onReviews.actions]
  if (actions.some(({ fixed }) => fixed) && headSha === startSha) {
    throw new Error(
      'The agent said it fixed some comments but made no commit, so nothing was posted'
    )
  }
  const answered = actions.filter(({ outcomes }) =>
    outcomes.some((outcome) => outcome !== 'flagged')
  )
  return {
    headSha,
    pushed: headSha !== startSha,
    summary: result.summary,
    actions,
    needsYou: [...onThreads.needsYou, ...onReviews.needsYou],
    reviewers: [
      ...new Set(
        answered.map(
          ({ thread, review }) => review?.reviewer ?? thread.comments[0].author
        )
      )
    ],
    handled: waiting.threads.map(({ comments }) => comments.at(-1).databaseId),
    handledReviews: waiting.reviews.map(handledKey),
    done: { fixed: 0, answered: 0, flagged: 0, skipped: 0 }
  }
}

/**
 * Looks after your own PRs: tracks the comments others leave on them,
 * addresses the team's with the agent (changing and pushing the code, and
 * replying in each thread), tells the reviewers in the PR's Slack thread, and
 * flags a PR once it's ready to merge.
 * @param {{ jobs: import('./jobs.js').JobStore, slack: { replyInThread: (reply: { threadTs: string, text: string }) => Promise<void> }, people: { mention: (login: string) => Promise<import('./people.js').Mention> }, settings: { autoAddress?: boolean }, logger: import('./types.js').Logger, myLogin: string, pathOf: (pr: import('./types.js').PullRequest) => Promise<string>, enqueue: import('./types.js').Enqueue, github?: { fetchThreads: typeof fetchThreads, fetchPullRequest: typeof fetchPullRequest, replyToThread: typeof replyToThread, commentOnPullRequest: typeof commentOnPullRequest, canPush: typeof canPush, updateBranch: typeof updateBranch, addDependsOn: typeof addDependsOn, rerunJob: typeof rerunJob }, workspace?: { checkOutBranch: typeof checkOutBranch, pushBranch: typeof pushBranch, mergeBase: typeof mergeBase, conflictMarkers: typeof conflictMarkers, finishRun: typeof finishRun, isWorktreeSettled: typeof isWorktreeSettled }, resolve?: typeof resolveConflicts, address?: typeof addressComments, checks?: { fetchIssues: typeof fetchSonarIssues, fetchLog: typeof fetchFailedLog, fetchServiceErrors: typeof fetchServiceErrors, fix: typeof fixChecks } }} deps - The job store, Slack, how to tag people, the settings, a logger, your GitHub login, where each repo lives, how to queue work in the workspace, and (for tests) GitHub, the workspace, the agent, and the failed checks and SonarCloud issues with the agent's fixes for them
 */
export function createOwnPullRequests({
  jobs,
  slack,
  people,
  settings,
  logger,
  myLogin,
  pathOf,
  enqueue,
  github = {
    fetchThreads,
    fetchPullRequest,
    replyToThread,
    commentOnPullRequest,
    canPush,
    updateBranch,
    addDependsOn,
    rerunJob
  },
  workspace = {
    checkOutBranch,
    pushBranch,
    mergeBase,
    conflictMarkers,
    finishRun,
    isWorktreeSettled
  },
  resolve = resolveConflicts,
  address = addressComments,
  checks = {
    fetchIssues: fetchSonarIssues,
    fetchLog: fetchFailedLog,
    fetchServiceErrors,
    fix: fixChecks
  }
}) {
  const pushAccess = new Map()

  /**
   * Checks out a PR's branch in its worktree, refusing if GitHub's branch
   * isn't at the PR's head yet, so nothing is built on a stale commit. Your
   * commits not on GitHub are on top, and recorded, as they go out with the
   * next push; any that clashed with GitHub's branch were set aside, which is
   * recorded until a push, so you can look at them.
   * @param {{ job: import('./jobs.js').Job, branch: string, headSha: string }} checkout - One of your PRs, its branch, and its head commit
   * @returns {Promise<{ path: string, startSha: string, githubSha: string }>} Where it's checked out, the commit checked out (the PR's head, plus any of your commits not on GitHub), and the PR's head
   */
  async function checkOutAtHead({ job, branch, headSha, field }) {
    const { pr } = job
    showStep({ id: job.id, step: 'Checking out the branch in its worktree' })
    const {
      path,
      headSha: startSha,
      githubSha,
      localCommits,
      setAside,
      setAsideRun
    } = await workspace.checkOutBranch({
      pr,
      repoPath: await pathOf(pr),
      branch,
      task: FAILED_TASKS[field]
    })
    jobs.update({
      id: job.id,
      stuckWorktree: undefined,
      localCommits: localCommits || undefined,
      ...(setAside && { setAside }),
      ...(setAsideRun && { setAsideRun })
    })
    if (setAsideRun) {
      logger.info(
        `Set aside the changes a run on ${pr.url} left when it stopped part way: ${setAsideRun}`
      )
    }
    if (githubSha !== headSha) {
      throw new Error(
        `The branch is at ${short(githubSha)} but the PR's head is ${short(headSha)}. Try again once GitHub catches up`
      )
    }
    return { path, startSha, githubSha }
  }

  /**
   * Ends the bridge's run in one of your PRs' worktrees (see finishRun).
   * @param {import('./types.js').PullRequest} pr - The PR
   */
  async function finishRunOn(pr) {
    await workspace.finishRun({ pr, repoPath: await pathOf(pr) })
  }

  /**
   * Pushes any commits made on one of your PRs' branches, which takes your
   * commits not on GitHub with them, so they're no longer flagged. If the
   * worktree needs you, the agent's summary goes with it, since it's often the
   * only record of why nothing was committed.
   * @param {{ job: import('./jobs.js').Job, summary?: string } & import('./workspace.js').PushFrom & { branch: string }} push - The PR's job, what the agent said it did, and what to push (see pushBranch)
   * @returns {Promise<string>} The branch's head commit now: startSha if there was nothing to push
   */
  async function pushFor({ job, summary, ...push }) {
    const pushedSha = await workspace.pushBranch(push).catch((error) => {
      if (error.worktree) {
        error.summary = summary
      }
      throw error
    })
    if (pushedSha !== push.startSha) {
      jobs.update({ id: job.id, localCommits: undefined, setAside: undefined })
    }
    return pushedSha
  }

  /**
   * Shows the step a job on one of your PRs has reached on the review page,
   * with when the job started.
   * @param {{ id: string, step: string }} reached - The job, and the step
   */
  function showStep({ id, step }) {
    const since = jobs.get(id)?.progress?.since ?? new Date().toISOString()
    jobs.update({ id, progress: { step, since } })
  }

  /**
   * @param {string} id - A job on one of your PRs
   * @returns {import('./analysis-progress.js').OnStep} What to call with each step the agent takes for it
   */
  const stepsFor = (id) => (step) => showStep({ id, step })

  /**
   * Records why a job on one of your PRs failed. If its worktree needs you,
   * that's recorded instead, with what the job was, so the review page says
   * it in one line naming the worktree to switch to.
   * @param {{ id: string, field: keyof typeof FAILED_TASKS, error: Error & { worktree?: string, reason?: string, summary?: string } }} failed - The job, which of its errors to set, and the error
   */
  function recordFailure({ id, field, error }) {
    const headSha = jobs.get(id)?.[FAILED_HEADS[field]]
    jobs.update(
      error.worktree
        ? {
            id,
            stuckWorktree: {
              name: error.worktree,
              reason: error.reason,
              task: FAILED_TASKS[field],
              ...(headSha && { headSha }),
              ...(error.summary && { summary: error.summary.slice(0, 1000) })
            }
          }
        : { id, [field]: error.message.slice(0, 1000) }
    )
  }

  /**
   * Whether someone can push to a PR's repo, remembered for an hour.
   * @param {{ pr: import('./types.js').PullRequest, login: string }} lookup - The PR, and their login
   * @returns {Promise<boolean>} Whether they have write access
   */
  async function canPushCached({ pr, login }) {
    const key = `${pr.owner}/${pr.repo}/${login}`
    const cached = pushAccess.get(key)
    if (cached && Date.now() - cached.at < TEAM_MAX_AGE_MS) {
      return cached.allowed
    }
    const allowed = await github.canPush({ pr, login })
    pushAccess.set(key, { allowed, at: Date.now() })
    return allowed
  }

  /**
   * The unanswered comments on your PR that can be addressed unattended: not
   * already addressed, and only from people who can push to the repo. A
   * thread anyone outside the team has written in is left alone.
   * @param {{ job: import('./jobs.js').Job, view: import('./github-reviews.js').PullRequestView, threads: import('./threads.js').ReviewThread[] }} pr - Its job, the PR as GitHub has it, and its threads
   * @returns {Promise<WaitingComments>} The threads and feedback to address
   */
  async function waitingComments({ job, view, threads }) {
    const candidates = newThreads({
      threads,
      handled: job.handledComments ?? [],
      myLogin
    })
    const handledReviews = new Set(job.handledReviews ?? [])
    const reviews = (view.feedback ?? []).filter(
      (item) => item.status === 'open' && !handledReviews.has(handledKey(item))
    )
    const logins = new Set([
      ...candidates.flatMap(({ comments }) =>
        comments.map(({ author }) => author)
      ),
      ...reviews.map(({ reviewer }) => reviewer)
    ])
    const team = new Set()
    for (const login of logins) {
      if (await canPushCached({ pr: job.pr, login })) {
        team.add(login)
      }
    }
    return {
      threads: candidates.filter((thread) =>
        isFromTeam({ thread, myLogin, team })
      ),
      reviews: reviews.filter(({ reviewer }) => team.has(reviewer))
    }
  }

  /**
   * @param {WaitingComments} waiting - Comments to address
   * @returns {number} How many: each thread, and each review finding
   */
  const waitingCount = (waiting) =>
    waiting.threads.length + findingsIn(waiting.reviews)

  /**
   * Records where the comments on one of your open PRs stand, and whether
   * it's ready to merge.
   * @param {{ job: import('./jobs.js').Job, view: import('./github-reviews.js').PullRequestView, threads: import('./threads.js').ReviewThread[] }} pr - Its job, the PR as GitHub has it now, and its threads
   * @returns {Promise<{ updated: import('./jobs.js').Job, waiting: WaitingComments }>} The updated job, and the comments that can be addressed unattended
   */
  async function recordComments({ job, view, threads }) {
    const incoming = incomingComments({ threads, myLogin })
    const counts = commentsStatus({
      incoming,
      feedback: view.feedback
    })
    const waiting = await waitingComments({ job, view, threads })
    // A review's findings hold the PR back until its reviewer approves; a
    // comment only until it's answered.
    const unsettledFindings = findingsIn(
      (view.feedback ?? []).filter(
        ({ kind, status }) =>
          status === 'open' || (status === 'replied' && kind === 'review')
      )
    )
    const readyToMerge = isReadyToMerge({
      view,
      openComments: incoming.unanswered.length + unsettledFindings
    })
    if (readyToMerge && !job.own?.readyToMerge) {
      logger.info(`Ready to merge: ${job.pr.url}`)
    }
    const updated = jobs.update({
      id: job.id,
      own: {
        headSha: view.headSha,
        ...(view.headCommittedAt && { headCommittedAt: view.headCommittedAt }),
        ...counts,
        needsYou: decisionsWaiting({
          prUrl: job.pr.url,
          threads,
          feedback: view.feedback,
          myLogin
        }),
        waiting: waitingCount(waiting),
        readyToMerge
      }
    })
    return { updated, waiting }
  }

  /**
   * Stops saying a PR's worktree needs you once you've dealt with it: the PR
   * has a new commit since, and the worktree holds nothing that isn't on
   * GitHub. A new commit alone doesn't show that, such as main merged in.
   * @param {{ job: import('./jobs.js').Job, view: import('./github-reviews.js').PullRequestView }} pr - Its job, and the PR as GitHub has it now
   */
  async function clearSettledWorktree({ job, view }) {
    const { id, pr, stuckWorktree } = job
    const stuckAt = stuckWorktree?.headSha
    if (!stuckAt || stuckAt === view.headSha) return
    try {
      const repoPath = await pathOf(pr)
      const { branch } = view
      const isSettled = await workspace.isWorktreeSettled({
        pr,
        repoPath,
        branch
      })
      // Not if a run you started meanwhile has got stuck again.
      if (isSettled && jobs.get(id).stuckWorktree === stuckWorktree) {
        jobs.update({ id, stuckWorktree: undefined })
      }
    } catch (error) {
      logger.warn(
        `Couldn't tell whether ${stuckWorktree.name} still needs you: ${error.message}`
      )
    }
  }

  /**
   * Updates one of your open PRs' comments and whether it's ready to merge,
   * and with auto-fix on, queues addressing new comments, or else, once its
   * checks have finished, fixing those that failed and SonarCloud's new
   * issues. A run isn't repeated automatically on the commit it failed on.
   * @param {{ job: import('./jobs.js').Job, view: import('./github-reviews.js').PullRequestView, threads?: import('./threads.js').ReviewThread[] }} pr - Its job, the PR as GitHub has it now, and its threads if already read
   */
  async function refresh({ job, view, threads: known }) {
    const threads = known ?? (await github.fetchThreads({ pr: job.pr }))
    const { updated, waiting } = await recordComments({ job, view, threads })
    const isBusy =
      updated.addressing ||
      updated.pendingAddress ||
      updated.checksFixing ||
      updated.branchUpdating
    if (!isBusy) {
      await clearSettledWorktree({ job: updated, view })
    }
    if (
      settings.autoAddress &&
      !isBusy &&
      !(await rerunForMovedDependencies({ job: updated, view }))
    ) {
      await autoFix({ job: jobs.get(job.id), view, waiting })
    }
    if (!isBusy && (updated.threadTs ?? updated.messageTs)) {
      await tellHeldBack({ job: updated, waiting }).catch((error) =>
        logger.warn(
          `Couldn't reply in the Slack thread for ${job.pr.url}: ${error.data?.error ?? error.message}`
        )
      )
    }
  }

  /**
   * Tells the PR's Slack thread what was held back: you, about comments left
   * for you before its Slack message was found, and the reviewers once
   * nothing is waiting for you.
   * @param {{ job: import('./jobs.js').Job, waiting: WaitingComments }} pr - Its job, linked to its Slack message, and the comments that can be addressed unattended
   */
  async function tellHeldBack({ job, waiting }) {
    if (job.decisionsUntold) {
      await tellDecisions(job)
    }
    const readyForReviewers =
      job.reviewNudge &&
      waitingCount(waiting) === 0 &&
      (job.own?.needsYou?.length ?? 0) === 0
    if (readyForReviewers) {
      await nudgeReviewers(job)
    }
  }

  /**
   * Tags you in the PR's Slack thread with the comments still waiting for
   * your decision, if any. Tried again on the next refresh if Slack fails.
   * @param {import('./jobs.js').Job} job - One of your PRs, whose comments left for you were held back
   */
  async function tellDecisions(job) {
    const needsYou = job.own?.needsYou ?? []
    jobs.update({ id: job.id, decisionsUntold: undefined })
    if (needsYou.length === 0) {
      return
    }
    try {
      await sendDecisions({ job, needsYou })
    } catch (error) {
      jobs.update({ id: job.id, decisionsUntold: true })
      throw error
    }
  }

  /**
   * Tags you in the PR's Slack thread with comments left for you.
   * @param {{ job: import('./jobs.js').Job, needsYou: NeedsYou[] }} decisions - The PR's job, linked to its Slack message, and the comments
   */
  async function sendDecisions({ job, needsYou }) {
    await slack.replyInThread({
      threadTs: job.threadTs ?? job.messageTs,
      text: decisionsMessage({
        pr: job.pr,
        owner: await people.mention(myLogin),
        needsYou
      })
    })
  }

  /**
   * Where each of your PRs a PR depends on stood at its last refresh. Others'
   * PRs aren't refreshed, so aren't included.
   * @param {string[]} dependsOn - The PRs it depends on
   * @returns {Array<[string, OwnPullRequestStatus]>} Each PR's URL, and where it stood
   */
  function dependencyStatuses(dependsOn) {
    // GitHub's owner and repo names ignore case, so a Depends-On line may not.
    const byUrl = new Map(
      jobs.list().map((other) => [other.pr.url.toLowerCase(), other])
    )
    return dependsOn
      .map((url) => [url, byUrl.get(url.toLowerCase())?.own])
      .filter(([, own]) => own?.headSha)
  }

  /**
   * Re-runs a PR's failed journey tests once one of your PRs it depends on
   * has moved since they failed, which CI doesn't do: they'd stay failed on
   * that PR's old commit, such as one that didn't merge with its main. A move
   * counts if it's seen while the bridge runs, or its commit was made after
   * the tests finished (see hasDependencyMoved).
   * @param {{ job: import('./jobs.js').Job, view: import('./github-reviews.js').PullRequestView }} pr - Its job, and the PR as GitHub has it now
   * @returns {Promise<boolean>} Whether the tests were re-run
   */
  async function rerunForMovedDependencies({ job, view }) {
    const failed = (view.checks?.failedRuns ?? []).filter(({ name }) =>
      JOURNEY_TESTS.test(name)
    )
    if (failed.length === 0 || (view.checks?.pending.length ?? 0) > 0) {
      return false
    }
    const runs = failed.map(({ jobId }) => jobId).join(',')
    const dependencies = dependencyStatuses(view.dependsOn ?? [])
    const heads = Object.fromEntries(
      dependencies.map(([url, own]) => [url, own.headSha])
    )
    const moved = hasDependencyMoved({
      failed,
      seen:
        job.dependencyWatch?.runs === runs ? job.dependencyWatch : undefined,
      dependencies
    })
    jobs.update({ id: job.id, dependencyWatch: { runs, heads } })
    if (!moved) {
      return false
    }
    // A real failure on the re-run then gets its own fix attempt.
    jobs.update({ id: job.id, checksFixHead: undefined })
    logger.info(
      `Re-running journey tests on ${job.pr.url}: a Depends-On PR moved`
    )
    await Promise.all(
      failed.map(({ jobId }) => github.rerunJob({ pr: job.pr, jobId }))
    ).catch((error) =>
      logger.warn(
        `Couldn't re-run journey tests on ${job.pr.url}: ${error.message}`
      )
    )
    return true
  }

  /**
   * Queues the first thing auto-fix should do on one of your PRs: address
   * new comments, bring it up to date with its base branch or fix its failed
   * checks (neither if it's a draft), or re-run a SonarCloud analysis that failed.
   * @param {{ job: import('./jobs.js').Job, view: import('./github-reviews.js').PullRequestView, waiting: WaitingComments }} pr - Its job, the PR as GitHub has it now, and the comments that can be addressed unattended
   */
  async function autoFix({ job, view, waiting }) {
    // A failure before the head was known counts as on this commit. So does
    // a worktree that needs you, or every refresh would try again.
    const failedBefore =
      (job.addressError ||
        job.stuckWorktree?.task === FAILED_TASKS.addressError) &&
      (job.addressHead ?? view.headSha) === view.headSha
    // A draft can fail its checks on purpose, such as one waiting for an
    // nrf-library release, whose packages won't install to merge main in
    // either. The page can still do both when you ask.
    const isDraft = view.readyAt === null
    if (waitingCount(waiting) > 0 && !failedBefore) {
      logger.info(`Auto-addressing comments on ${job.pr.url}`)
      queueAddress({ id: job.id, headSha: view.headSha })
    } else if (
      !isDraft &&
      OUT_OF_DATE.has(view.mergeStateStatus ?? '') &&
      job.branchUpdateHead !== view.headSha
    ) {
      logger.info(`Bringing ${job.pr.url} up to date with its base branch`)
      queueBranchUpdate({
        id: job.id,
        headSha: view.headSha,
        conflicts: view.mergeStateStatus === 'DIRTY'
      })
    } else if (
      !isDraft &&
      hasFixableChecks(view.checks) &&
      mayFixChecksOn({ job, headSha: view.headSha })
    ) {
      logger.info(`Fixing failed checks on ${job.pr.url}`)
      queueChecksFix({ id: job.id, headSha: view.headSha, found: view.checks })
    } else if (
      view.checks?.failedAnalysis &&
      view.checks.pending.length === 0
    ) {
      await followFailedAnalysis({
        job,
        headSha: view.headSha,
        analysis: view.checks.failedAnalysis
      })
    }
  }

  /**
   * Re-runs the scan of a PR whose SonarCloud analysis failed, once per
   * commit. If that fails too, or gives no result, it needs you.
   * @param {AnalysisToRerun} failed - One of your PRs, its head commit, and the analysis
   */
  async function followFailedAnalysis({ job, headSha, analysis }) {
    const last = job.scanRerun
    if (last?.headSha !== headSha) {
      await rerunScan({ job, headSha, analysis })
      return
    }
    if (last.needsYou) {
      return
    }
    // Until SonarCloud reports again, the failure showing is the old one.
    const failedAgain = analysis.checkId !== last.checkId
    if (failedAgain || Date.now() - Date.parse(last.at) > SCAN_RERUN_MAX_MS) {
      const needsYou = failedAgain
        ? 'it failed again after a re-run'
        : 'a re-run gave no new result'
      const url = scanUrl({ pr: job.pr, scanJobId: analysis.scanJobId })
      jobs.update({ id: job.id, scanRerun: { ...last, url, needsYou } })
    }
  }

  /**
   * Re-runs the CI job that sends a PR's code to SonarCloud.
   * @param {AnalysisToRerun} failed - One of your PRs, its head commit, and the analysis that failed
   */
  async function rerunScan({ job, headSha, analysis }) {
    const { pr } = job
    const { checkId, scanJobId } = analysis
    const scanRerun = {
      headSha,
      checkId,
      at: new Date().toISOString(),
      url: scanUrl({ pr, scanJobId })
    }
    // Recorded first, so a refresh meanwhile doesn't re-run it too.
    jobs.update({ id: job.id, scanRerun })
    if (!scanJobId) {
      const needsYou = "the CI job that runs the scan wasn't found"
      jobs.update({ id: job.id, scanRerun: { ...scanRerun, needsYou } })
      return
    }
    logger.info(`Re-running the SonarCloud scan on ${pr.url}: analysis failed`)
    try {
      await github.rerunJob({ pr, jobId: scanJobId })
    } catch (error) {
      logger.warn(
        `Couldn't re-run the SonarCloud scan on ${pr.url}: ${error.message}`
      )
      const needsYou = `re-running it failed: ${error.message.slice(0, 300)}`
      jobs.update({ id: job.id, scanRerun: { ...scanRerun, needsYou } })
    }
  }

  /**
   * Queues bringing one of your PRs up to date with its base branch:
   * alongside work on PRs in other repos, but not reviews, which share the
   * workspace. Tried once per head commit.
   * @param {{ id: string, headSha: string, conflicts: boolean }} request - Which job, its head commit, and whether GitHub says it conflicts with its base branch
   */
  function queueBranchUpdate({ id, headSha, conflicts }) {
    const job = jobs.update({
      id,
      branchUpdating: 'queued',
      branchUpdateConflicts: conflicts,
      branchUpdateHead: headSha,
      branchUpdateError: undefined
    })
    enqueue(() => runBranchUpdate({ job, headSha }), { repo: job.pr.repo })
  }

  /**
   * Merges the base branch into one of your PRs' worktrees, with the agent
   * resolving any conflicts.
   * @param {{ job: import('./jobs.js').Job, path: string, branch: string, base: string }} merge - The PR's job, where it's checked out, its branch, and its base branch
   * @returns {Promise<{ conflicts: string[], baseSha: string, resolved: boolean, summary: string }>} The files that conflicted, the base's commit, whether it's merged, and what was done
   */
  async function mergeIn({ job, path, branch, base }) {
    showStep({ id: job.id, step: `Merging ${base} in` })
    const { conflicts, baseSha } = await workspace.mergeBase({ path, base })
    const { resolved, summary } =
      conflicts.length > 0
        ? await resolveMerge({
            pr: job.pr,
            path,
            branch,
            base,
            conflicts,
            onStep: stepsFor(job.id)
          })
        : { resolved: true, summary: `Merged ${base} in cleanly.` }
    return { conflicts, baseSha, resolved, summary }
  }

  /**
   * Merges the base branch in locally, has the agent resolve any conflicts and
   * commit, then pushes. Never forced, so if someone else pushed meanwhile
   * the push fails rather than losing their work.
   * @param {{ job: import('./jobs.js').Job, view: import('./github-reviews.js').PullRequestView }} merge - One of your PRs, and how GitHub has it
   * @returns {Promise<LastBranchUpdate>} What was done
   */
  async function mergeLocally({ job, view }) {
    const { branch, baseBranch: base, headSha } = view
    const checkout = await checkOutAtHead({
      job,
      branch,
      headSha,
      field: 'branchUpdateError'
    })
    const { path, startSha } = checkout
    const { conflicts, baseSha, resolved, summary } = await mergeIn({
      job,
      path,
      branch,
      base
    })
    if (resolved) {
      showStep({ id: job.id, step: 'Checking and pushing' })
    }
    const pushedSha = resolved
      ? await pushFor({
          job,
          summary,
          ...checkout,
          branch,
          // Only main is reviewed: a stacked PR's base is another PR's branch.
          baseSha: base === 'main' ? baseSha : undefined
        })
      : startSha
    return {
      triedOn: headSha,
      headSha: pushedSha,
      pushed: pushedSha !== startSha,
      conflicts,
      summary,
      at: new Date().toISOString()
    }
  }

  /**
   * Has the agent resolve a merge's conflicts and commit it, checking it left no
   * conflict markers behind.
   * @param {{ pr: import('./types.js').PullRequest, path: string, branch: string, base: string, conflicts: string[], onStep: import('./analysis-progress.js').OnStep }} merge - The PR, where it's checked out, its branch and base branch, the files that conflict, and what to call with each step the agent takes
   * @returns {Promise<{ resolved: boolean, summary: string }>} Whether the merge was committed, and how or why not
   */
  async function resolveMerge({ pr, path, branch, base, conflicts, onStep }) {
    logger.info(`Resolving ${conflicts.length} conflicts on ${pr.url}`)
    const { resolved, summary } = await resolve({
      pr,
      path,
      branch,
      base,
      onStep,
      files: conflicts
    })
    if (resolved) {
      const markers = await workspace.conflictMarkers({ path })
      if (markers.length > 0) {
        throw new Error(
          `Conflict markers were left in ${markers.join(', ')}, so nothing was pushed`
        )
      }
    }
    return { resolved, summary }
  }

  /**
   * Brings one of your PRs up to date with its base branch: GitHub merges it
   * when it can, as its Update branch button does; otherwise it's merged in
   * the workspace, with the agent resolving the conflicts.
   * @param {{ job: import('./jobs.js').Job, headSha: string }} update - One of your PRs, and the head commit it was queued at
   */
  async function runBranchUpdate({ job, headSha }) {
    const { id, pr } = job
    jobs.update({ id, branchUpdating: 'running' })
    try {
      const view = await github.fetchPullRequest({ url: pr.url, myLogin })
      if (view.headSha !== headSha) {
        return
      }
      refuseUnsafeBranch(view)
      let lastBranchUpdate
      if (view.mergeStateStatus === 'BEHIND') {
        try {
          await github.updateBranch({ pr, headSha })
          lastBranchUpdate = {
            triedOn: headSha,
            headSha,
            pushed: true,
            conflicts: [],
            summary: `GitHub merged ${view.baseBranch} in.`,
            at: new Date().toISOString()
          }
        } catch (error) {
          logger.warn(
            `GitHub couldn't update ${pr.url}, so merging locally: ${error.message}`
          )
        }
      }
      lastBranchUpdate ??= await mergeLocally({ job, view })
      jobs.update({ id, lastBranchUpdate })
      logger.info(`Brought ${pr.url} up to date: ${lastBranchUpdate.summary}`)
    } catch (error) {
      logger.error(`Bringing ${pr.url} up to date failed`, error)
      recordFailure({ id, field: 'branchUpdateError', error })
    } finally {
      jobs.update({ id, branchUpdating: undefined, progress: undefined })
      await finishRunOn(pr)
    }
  }

  /**
   * Whether a PR's checks have all finished, with some failed in CI or
   * SonarCloud finding new issues.
   * @param {import('./checks.js').Checks | undefined} found - The PR's checks
   * @returns {boolean} Whether there's something to fix
   */
  const hasFixableChecks = (found) =>
    Boolean(found) &&
    found.pending.length === 0 &&
    (Boolean(found.sonar) || (found.failedRuns ?? []).length > 0)

  /**
   * Whether to try fixing the checks on a commit: not if it's been tried
   * there, and on a commit an earlier fix pushed, only up to
   * MAX_FIX_ATTEMPTS in a row, so fixes that keep failing can't go round in
   * circles.
   * @param {{ job: import('./jobs.js').Job, headSha: string }} pr - One of your PRs, and its head commit
   * @returns {boolean} Whether to try
   */
  function mayFixChecksOn({ job, headSha }) {
    if (job.checksFixHead === headSha) {
      return false
    }
    const last = job.lastChecksFix
    return last?.headSha !== headSha || last.attempt < MAX_FIX_ATTEMPTS
  }

  /**
   * Queues fixing the failed checks on one of your PRs: alongside work on
   * PRs in other repos, but not reviews, which share the workspace.
   * @param {{ id: string, headSha: string, found: import('./checks.js').Checks }} request - Which job, the commit the checks ran on, and the checks
   */
  function queueChecksFix({ id, headSha, found }) {
    const job = jobs.update({
      id,
      checksFixing: 'queued',
      checksFixHead: headSha,
      checksFixError: undefined
    })
    enqueue(() => runChecksFix({ job, headSha, found }), { repo: job.pr.repo })
  }

  /**
   * What a failed CI job's problem holds: the end of its log and, for the
   * journey tests, the warnings and errors the services logged, which
   * usually name the cause.
   * @param {{ pr: import('./types.js').PullRequest, name: string, jobId: number }} failed - The PR, and the job's name and ID
   * @returns {Promise<{ log: string, serviceErrors?: string }>} Its details
   */
  async function failedJobDetails({ pr, name, jobId }) {
    const log = await checks.fetchLog({ pr, jobId })
    const serviceErrors =
      JOURNEY_TESTS.test(name) && !setupFailureOf(log)
        ? await checks.fetchServiceErrors({ pr, jobId })
        : ''
    return { log, ...(serviceErrors && { serviceErrors }) }
  }

  /**
   * Reads what went wrong: each failed CI job's details (see
   * failedJobDetails), and SonarCloud's open issues.
   * @param {{ pr: import('./types.js').PullRequest, found: import('./checks.js').Checks }} lookup - The PR, and its checks
   * @returns {Promise<CheckProblem[]>} The problems
   */
  async function problemsIn({ pr, found }) {
    const failed = await Promise.all(
      (found.failedRuns ?? []).map(async ({ name, jobId }) => ({
        id: name,
        source: /** @type {const} */ ('check'),
        what: name,
        jobId,
        details: await failedJobDetails({ pr, name, jobId })
      }))
    )
    const issues = found.sonar
      ? await checks.fetchIssues({ sonar: found.sonar })
      : []
    return [
      ...failed,
      ...issues.map(({ key, file, line, ...issue }) => ({
        id: key,
        source: /** @type {const} */ ('sonar'),
        what: `SonarCloud: ${file}${line ? `:${line}` : ''}: ${issue.message}`,
        details: { file, line, ...issue }
      }))
    ]
  }

  /**
   * The problems to fix on a PR, if it's still at the commit the checks ran
   * on. Refuses a branch that isn't safe to push to.
   * @param {{ pr: import('./types.js').PullRequest, view: import('./github-reviews.js').PullRequestView, headSha: string, found: import('./checks.js').Checks }} lookup - The PR, how GitHub has it now, the commit the checks ran on, and the checks
   * @returns {Promise<CheckProblem[]>} The problems, or none if the PR has moved on
   */
  async function problemsAt({ pr, view, headSha, found }) {
    if (view.headSha !== headSha) {
      return []
    }
    refuseUnsafeBranch(view)
    return problemsIn({ pr, found })
  }

  /**
   * Fixes a PR's failed checks: CI setup failures are left with their reason
   * (see setupFailureOf), and the rest go to the agent.
   * @param {{ job: import('./jobs.js').Job, headSha: string, found: import('./checks.js').Checks }} fix - One of your PRs, the commit the checks ran on, and the checks
   * @returns {Promise<LastChecksFix | undefined>} What was done, or undefined if the PR has moved on or the problems have gone
   */
  async function buildChecksFix({ job, headSha, found }) {
    const view = await github.fetchPullRequest({ url: job.pr.url, myLogin })
    const problems = await problemsAt({ pr: job.pr, view, headSha, found })
    if (problems.length === 0) {
      return undefined
    }
    const { toFix, setupFailures } = splitSetupFailures(problems)
    if (toFix.length === 0) {
      return checksFixRecord({
        job,
        headSha,
        pushedSha: headSha,
        dependsOnAdded: [],
        result: { summary: NO_FIX_RUN, fixed: [], notFixed: setupFailures },
        problems
      })
    }
    return fixWithAgent({ job, view, headSha, toFix, setupFailures, problems })
  }

  /**
   * Checks the PR's branch out, has the agent fix its failed checks and
   * SonarCloud's issues and commit, then pushes.
   * @param {{ job: import('./jobs.js').Job, view: import('./github-reviews.js').PullRequestView, headSha: string, toFix: CheckProblem[], setupFailures: import('./review.js').ChecksFixResult['notFixed'], problems: CheckProblem[] }} fix - One of your PRs, how GitHub has it, the commit the checks ran on, the problems the agent is given, the CI setup failures left, and every problem
   * @returns {Promise<LastChecksFix>} What was done
   */
  async function fixWithAgent({
    job,
    view,
    headSha,
    toFix,
    setupFailures,
    problems
  }) {
    const { pr } = job
    const { path, startSha, githubSha } = await checkOutAtHead({
      job,
      branch: view.branch,
      headSha,
      field: 'checksFixError'
    })
    logger.info(`Fixing ${toFix.length} failed checks and issues on ${pr.url}`)
    const related = relatedPullRequests(job)
    const result = await checks.fix({
      pr,
      path,
      branch: view.branch,
      headSha,
      problems: toFix,
      dependsOn: view.dependsOn ?? [],
      related,
      onStep: stepsFor(job.id)
    })
    showStep({ id: job.id, step: 'Checking and pushing' })
    return pushChecksFix({
      job,
      view,
      path,
      startSha,
      githubSha,
      result: { ...result, notFixed: [...result.notFixed, ...setupFailures] },
      related,
      problems
    })
  }

  /**
   * Pushes what fixing the checks committed, adds any Depends-On lines it
   * asked for, and records what it did.
   * @param {{ job: import('./jobs.js').Job, view: import('./github-reviews.js').PullRequestView, path: string, startSha: string, githubSha: string, result: import('./review.js').ChecksFixResult, related: Array<{ url: string, title: string }>, problems: CheckProblem[] }} fix - The PR's job, how GitHub has it, where it's checked out, the commit it started from and the PR's head, the agent's result, the PRs it was offered, and the problems it was given
   * @returns {Promise<LastChecksFix>} What was done
   */
  async function pushChecksFix({
    job,
    view,
    path,
    startSha,
    githubSha,
    result,
    related,
    problems
  }) {
    const { pr } = job
    const checkout = { path, branch: view.branch, startSha, githubSha }
    const pushedSha = await pushFor({
      job,
      summary: result.summary,
      ...checkout
    })
    const pushed = pushedSha !== startSha
    const dependsOnAdded = await addDependsOnFrom({
      pr,
      view,
      result,
      related
    })
    if (result.fixed.length > 0 && !pushed && dependsOnAdded.length === 0) {
      throw new Error(noCommitMessage({ result, view }))
    }
    return checksFixRecord({
      job,
      headSha: startSha,
      pushedSha,
      dependsOnAdded,
      result,
      problems
    })
  }

  /**
   * Adds the Depends-On lines the fix asked for, only for PRs it was offered
   * in DEPENDS_ON_REPOS, so a log can't get it to link anything else, and
   * never a second PR from one repo, which CI can't check out (see
   * withoutSecondFromRepo). Editing the description runs every check again
   * in each of those repos, so nothing is re-run here.
   * @param {{ pr: import('./types.js').PullRequest, view: import('./github-reviews.js').PullRequestView, result: import('./review.js').ChecksFixResult, related: Array<{ url: string, title: string }> }} fix - The PR, how GitHub has it, the fix's result, and the PRs it was offered
   * @returns {Promise<string[]>} The PRs now depended on
   */
  async function addDependsOnFrom({ pr, view, result, related }) {
    const offered = new Set(
      related
        .map(({ url }) => url)
        .filter((url) => DEPENDS_ON_REPOS.has(repoOf(url)))
    )
    const dependsOnAdded = withoutSecondFromRepo({
      dependsOn: view.dependsOn ?? [],
      urls: (result.dependsOn ?? []).filter(
        (url) => offered.has(url) && !(view.dependsOn ?? []).includes(url)
      )
    })
    if (dependsOnAdded.length > 0) {
      await github.addDependsOn({ pr, urls: dependsOnAdded })
    }
    return dependsOnAdded
  }

  /**
   * Your other open PRs, and the open PRs in this one's feature group: the
   * PRs it might need a Depends-On for, such as a backend or journey tests
   * change its journey tests rely on.
   * @param {import('./jobs.js').Job} job - One of your PRs
   * @returns {Array<{ url: string, title: string }>} The PRs, each once
   */
  function relatedPullRequests(job) {
    const byUrl = new Map()
    for (const other of jobs.list()) {
      const isRelated =
        other.status === 'yours' ||
        (job.groupId !== undefined && other.groupId === job.groupId)
      const isOpen = !other.prState && other.status !== 'closed'
      if (isRelated && isOpen && other.pr.url !== job.pr.url) {
        byUrl.set(other.pr.url, { url: other.pr.url, title: other.title })
      }
    }
    return [...byUrl.values()]
  }

  /**
   * Fixes the failed checks on one of your PRs and pushes the fixes.
   * @param {{ job: import('./jobs.js').Job, headSha: string, found: import('./checks.js').Checks }} fix - One of your PRs, the commit the checks ran on, and the checks
   */
  async function runChecksFix(fix) {
    const { id, pr } = fix.job
    jobs.update({ id, checksFixing: 'running' })
    try {
      const lastChecksFix = await buildChecksFix(fix)
      if (lastChecksFix) {
        jobs.update({ id, lastChecksFix })
        logger.info(
          `Fixed ${lastChecksFix.fixed} failed checks and issues on ${pr.url}, ${lastChecksFix.notFixed.length} left`
        )
      }
    } catch (error) {
      logger.error(`Fixing the failed checks on ${pr.url} failed`, error)
      recordFailure({ id, field: 'checksFixError', error })
    } finally {
      jobs.update({ id, checksFixing: undefined, progress: undefined })
      await finishRunOn(pr)
    }
  }

  /**
   * Queues addressing the comments on one of your PRs: alongside work on
   * PRs in other repos, but not reviews, which share the workspace.
   * @param {{ id: string, headSha?: string }} request - Which job, and the PR's head commit (the last refresh's, if not given)
   */
  function queueAddress({ id, headSha }) {
    const job = jobs.update({
      id,
      addressing: 'queued',
      addressError: undefined
    })
    jobs.update({ id, addressHead: headSha ?? job.own?.headSha })
    enqueue(() => runAddress(job), { repo: job.pr.repo })
  }

  /**
   * Checks the PR's branch out, has the agent address the waiting threads and
   * commit, then pushes. The push can't be undone, so it's the last step that
   * can fail before the replies are saved for posting.
   * @param {import('./jobs.js').Job} job - One of your PRs
   * @returns {Promise<PendingAddress | undefined>} What to post, or undefined if there's nothing to address
   */
  async function buildAddress(job) {
    const { pr } = job
    const view = await github.fetchPullRequest({ url: pr.url, myLogin })
    const waiting = await waitingComments({
      job,
      view,
      threads: await github.fetchThreads({ pr })
    })
    if (waitingCount(waiting) === 0) {
      return undefined
    }
    jobs.update({ id: job.id, addressHead: view.headSha })
    refuseUnsafeBranch(view)
    const { branch } = view
    const { path, startSha, githubSha } = await checkOutAtHead({
      job,
      branch,
      headSha: view.headSha,
      field: 'addressError'
    })
    logger.info(
      `Addressing ${waiting.threads.length} threads and ${waiting.reviews.length} reviews on ${pr.url}`
    )
    const result = await address({
      pr,
      path,
      branch,
      headSha: startSha,
      ...waiting,
      onStep: stepsFor(job.id)
    })
    showStep({ id: job.id, step: 'Checking and pushing' })
    const checkout = { path, branch, startSha, githubSha }
    const headSha = await pushFor({ job, summary: result.summary, ...checkout })
    return pendingFrom({ result, waiting, startSha, headSha, myLogin })
  }

  /**
   * Addresses the waiting comments on one of your PRs, then posts the replies
   * and tells the reviewers in Slack.
   * @param {import('./jobs.js').Job} job - One of your PRs
   */
  async function runAddress(job) {
    const { id, pr } = job
    jobs.update({ id, addressing: 'running' })
    let pending
    try {
      pending = await buildAddress(job)
    } catch (error) {
      logger.error(`Addressing comments on ${pr.url} failed`, error)
      recordFailure({ id, field: 'addressError', error })
      return
    } finally {
      jobs.update({ id, addressing: undefined, progress: undefined })
      await finishRunOn(pr)
    }
    if (!pending) {
      logger.info(`No comments waiting to be addressed on ${pr.url}`)
      return
    }
    jobs.update({ id, pendingAddress: pending })
    // postAddress logs and records its own failure, for Post replies.
    await postAddress({ id }).catch(() => {})
  }

  /**
   * Posts each waiting reply, dropping it once posted so a retry never
   * repeats one. A reply that can never be posted (its thread deleted, say)
   * is skipped rather than blocking the rest for good.
   * @param {{ pr: import('./types.js').PullRequest, pending: PendingAddress }} post - The PR, and what to post
   */
  async function postReplies({ pr, pending }) {
    while (pending.actions.length > 0) {
      const [action] = pending.actions
      let outcomes = action.outcomes
      if (!action.replied) {
        try {
          linkDecisions({
            pending,
            action,
            url: await postReply({ pr, action })
          })
        } catch (error) {
          if (!UNDELIVERABLE.test(error.message)) {
            throw error
          }
          logger.warn(
            `Skipped a reply on ${pr.url} that GitHub won't take: ${error.message}`
          )
          outcomes = ['skipped']
        }
        action.replied = true
      }
      pending.actions.shift()
      for (const outcome of outcomes) {
        pending.done[outcome] = (pending.done[outcome] ?? 0) + 1
      }
    }
  }

  /**
   * Posts one reply: in its thread, or as a comment on the PR answering a
   * review's findings.
   * @param {{ pr: import('./types.js').PullRequest, action: AddressAction }} post - The PR, and the reply
   * @returns {Promise<string | undefined>} The reply's link on GitHub
   */
  async function postReply({ pr, action }) {
    if (action.review) {
      return github.commentOnPullRequest({ pr, body: action.body })
    }
    return github.replyToThread({
      pr,
      thread: action.thread,
      body: action.body
    })
  }

  /**
   * Replies in the PR's Slack thread that its comments are addressed, tagging
   * the reviewers. Best effort: the replies on GitHub are what matter, so a
   * failure (such as a missing chat:write scope) is only recorded. With no
   * Slack message found for the PR yet, it's held back until there is.
   * @param {{ job: import('./jobs.js').Job, pending: PendingAddress }} addressed - The PR's job, and what was done
   */
  async function tellReviewers({ job, pending }) {
    if (pending.slackPosted) {
      return
    }
    const nudge = mergeNudge({ earlier: job.reviewNudge, pending })
    if (!(job.threadTs ?? job.messageTs)) {
      holdBack({ job, pending, nudge })
      return
    }
    const withYou =
      pending.needsYou.length > 0 || (job.own?.needsYou?.length ?? 0) > 0
    try {
      if (pending.needsYou.length > 0) {
        await sendDecisions({ job, needsYou: pending.needsYou })
      }
      jobs.update({ id: job.id, reviewNudge: nudge })
      if (nudge && !withYou) {
        await nudgeReviewers(jobs.get(job.id))
      }
      pending.slackPosted = true
    } catch (error) {
      pending.slackError = error.data?.error ?? error.message
      logger.warn(
        `Couldn't reply in the Slack thread for ${job.pr.url}: ${pending.slackError}`
      )
    }
  }

  /**
   * Keeps what to tell a PR's Slack thread until its message is found.
   * @param {{ job: import('./jobs.js').Job, pending: PendingAddress, nudge?: ReviewNudge }} untold - The PR's job, what was done, and what to tell the reviewers
   */
  function holdBack({ job, pending, nudge }) {
    const decisionsUntold = job.decisionsUntold || pending.needsYou.length > 0
    jobs.update({ id: job.id, reviewNudge: nudge, decisionsUntold })
    pending.slackPosted = true
    if (nudge || decisionsUntold) {
      logger.info(
        `Holding back the Slack reply for ${job.pr.url}: no Slack message linking it found yet`
      )
    }
  }

  /**
   * Tells the reviewers in the PR's Slack thread that the replies held back
   * for them are posted, and clears them. Restored if Slack fails, to try
   * again on the next refresh.
   * @param {import('./jobs.js').Job} job - One of your PRs, with replies held back
   */
  async function nudgeReviewers(job) {
    const nudge = job.reviewNudge
    jobs.update({ id: job.id, reviewNudge: undefined })
    try {
      const mentions = await Promise.all(
        nudge.reviewers.map((login) => people.mention(login))
      )
      await slack.replyInThread({
        threadTs: job.threadTs ?? job.messageTs,
        text: addressedMessage({ pr: job.pr, mentions, ...nudge })
      })
    } catch (error) {
      jobs.update({ id: job.id, reviewNudge: nudge })
      throw error
    }
  }

  /**
   * Posts the replies from addressing comments, then tells the PR's Slack
   * thread: you, about comments left for you, and the reviewers once nothing
   * is waiting for you. Only one post runs at a time.
   * @param {{ id: string }} request - Which job
   */
  async function postAddress({ id }) {
    const job = jobs.update({ id, posting: true })
    const { pr, pendingAddress: pending } = job
    try {
      await postReplies({ pr, pending })
      await tellReviewers({ job, pending })
      /** @type {LastAddress} */
      const lastAddress = {
        ...pending.done,
        headSha: pending.headSha,
        pushed: pending.pushed,
        summary: pending.summary,
        needsYou: pending.needsYou,
        slackError: pending.slackError,
        at: new Date().toISOString()
      }
      jobs.update({
        id,
        pendingAddress: undefined,
        addressError: undefined,
        handledComments: [...(job.handledComments ?? []), ...pending.handled],
        handledReviews: [
          ...(job.handledReviews ?? []),
          ...(pending.handledReviews ?? [])
        ],
        lastAddress
      })
      logger.info(
        `Addressed comments on ${pr.url}: ${pending.done.fixed} fixed, ${pending.done.answered} answered, ${pending.needsYou.length} left for you`
      )
    } catch (error) {
      logger.error(`Couldn't post the replies on ${pr.url}`, error)
      recordFailure({ id, field: 'addressError', error })
      throw error
    } finally {
      jobs.update({ id, posting: false })
    }
  }

  return { refresh, queueAddress, postAddress }
}
