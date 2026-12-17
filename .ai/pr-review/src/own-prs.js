import { checksPassed } from './checks.js'
import {
  addDependsOn,
  fetchPullRequest,
  rerunJob,
  updateBranch
} from './github-reviews.js'
import { fetchFailedLog } from './check-logs.js'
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
 * @property {number} total - Comments others left on the PR: threads they started, and findings in their review summaries
 * @property {number} resolved - How many of them are resolved
 * @property {number} unanswered - Unresolved comments waiting for an answer from you
 * @property {number} waiting - Unanswered comments from the team the bridge hasn't addressed yet
 * @property {string[]} from - Who left the unanswered comments
 * @property {number} replied - Unresolved comments you've replied to, waiting for whoever left them to resolve them
 * @property {string[]} repliedFrom - Who left those
 * @property {DecisionWaiting[]} [needsYou] - Comments the bridge left for you to decide that are still waiting: its reply tagging you is the thread's last word, or it's in its answer to a review not yet settled
 * @property {boolean} readyToMerge - Approved, every comment resolved, and mergeable
 */

/** @typedef {'fixed' | 'answered' | 'flagged'} AddressOutcome - Changed the code, answered without a change, or left for you with a reply tagging you */

/**
 * A reply to post: in a thread, or as a comment answering a review's
 * findings.
 * @typedef {object} AddressAction
 * @property {import('./threads.js').AgentThread} [thread] - The thread to reply in
 * @property {import('./github-reviews.js').SummaryReview} [review] - The review whose findings the comment answers
 * @property {string} body - The reply to post
 * @property {boolean} fixed - Whether the code was changed for it
 * @property {AddressOutcome[]} outcomes - What was done: one for a thread, one per finding for a review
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
 * @property {import('./github-reviews.js').SummaryReview[]} reviews - Reviews whose findings are unanswered, to address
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
 * @property {string[]} [handledReviews] - The reviews whose findings were addressed, so they aren't addressed again
 * @property {AddressCounts} done - Replies posted so far
 * @property {boolean} [slackPosted] - Set once the Slack thread has been told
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
 * @property {{ log: string } | import('./sonar.js').SonarIssue} details - What went wrong: the end of the job's log, or the issue
 * @property {number} [jobId] - A failed CI job's ID, to re-run it
 */

/**
 * What a run fixing a PR's checks did, counting only the problems it was
 * given, and how many runs in a row this is on commits its fixes pushed.
 * @param {{ job: import('./jobs.js').Job, headSha: string, pushedSha: string, dependsOnAdded: string[], result: import('./review.js').ChecksFixResult, problems: CheckProblem[] }} run - The PR's job, the commit fixed and the one pushed, the PRs now depended on, Claude's result, and the problems it was given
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
 * Whether one of your PRs can be merged: approved, with no thread waiting for
 * your answer, GitHub's required checks passing, and every check passed too
 * (journey tests, and SonarCloud's quality gate). Threads you've replied to
 * don't hold it back if whoever started them has approved: GitHub doesn't
 * require them resolved. Those from a reviewer who hasn't approved do: one
 * reviewer's approval doesn't settle another's comments. If its Merge Danger
 * needs a sign-off, someone must have approved it with a comment. Unread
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
 * The unanswered threads on your PR not already addressed.
 * @param {{ threads: import('./threads.js').ReviewThread[], handled: number[], myLogin: string }} pr - The PR's threads, the last comments already addressed, and your login
 * @returns {import('./threads.js').AgentThread[]} The threads
 */
export function newThreads({ threads, handled, myLogin }) {
  const done = new Set(handled)
  return incomingComments({ threads, myLogin }).unanswered.filter(
    (thread) => !done.has(thread.comments.at(-1).databaseId)
  )
}

/**
 * Claude's first decision for each key, ignoring any later one.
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
 * How a reply leaving a comment for you starts, after the bridge's 🤖.
 * @param {string} myLogin - Your login
 * @returns {string} "@you, this needs your decision: "
 */
const decisionTag = (myLogin) => `@${myLogin}, this needs your decision: `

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
 * @param {{ prUrl: string, threads: import('./threads.js').ReviewThread[], summaryReviews?: import('./github-reviews.js').SummaryReview[], myLogin: string }} pr - The PR's URL, its threads and reviews with numbered findings, and your login
 * @returns {DecisionWaiting[]} Where each is, what you need to decide, and the reply tagging you
 */
export function decisionsWaiting({
  prUrl,
  threads,
  summaryReviews = [],
  myLogin
}) {
  const tag = decisionTag(myLogin)
  const reply = `🤖 ${tag}`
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
  const inAnswers = summaryReviews
    .filter(({ status, answer }) => status === 'replied' && answer)
    .flatMap(({ reviewer, answer, answerUrl }) =>
      [...answer.matchAll(/^(\d+)\. (.*)$/gm)]
        .filter(([, , text]) => text.startsWith(tag))
        .map(([, number, text]) => ({
          where: `${reviewer}'s point ${number}`,
          reply: text.slice(tag.length),
          url: answerUrl
        }))
    )
  return [...inThreads, ...inAnswers]
}

const NO_DECISION = {
  status: 'needs-you',
  reply: 'No decision was made on this.'
}

/**
 * What a reply says about one comment: what was fixed and in which commit,
 * the answer, or that you need to decide, tagging you.
 * @param {{ decision: Pick<import('./review.js').AddressDecision, 'status' | 'reply'>, headSha: string, myLogin: string }} reply - Claude's decision, the commit pushed, and your login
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
 * The replies to post for what Claude did about each thread: one per thread,
 * keeping its first decision if it gave two. A thread it gave no decision on,
 * or left for you, gets a reply tagging you.
 * @param {{ decisions: import('./review.js').AddressDecision[], threads: import('./threads.js').AgentThread[], headSha: string, myLogin: string }} result - Claude's decisions, the threads it was given, the commit pushed, and your login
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
      outcomes: [outcome]
    })
  }
  return { actions, needsYou }
}

/**
 * One comment per review answering its findings in order, keeping Claude's
 * first decision on each. A finding it gave no decision on, or left for you,
 * tags you.
 * @param {{ decisions: import('./review.js').FindingDecision[], reviews: import('./github-reviews.js').SummaryReview[], headSha: string, myLogin: string }} result - Claude's decisions on the findings, the reviews it was given, the commit pushed, and your login
 * @returns {AddressPlan} The comments to post, and the findings left for you
 */
export function reviewActions({ decisions, reviews, headSha, myLogin }) {
  const first = firstDecisions({
    decisions,
    keyOf: ({ review, number }) => `${review}#${number}`
  })
  const actions = []
  const needsYou = []
  for (const review of reviews) {
    const lines = review.findings.map((number) => {
      const decision = first.get(`${review.id}#${number}`) ?? NO_DECISION
      const reply = replyText({ decision, headSha, myLogin })
      if (reply.outcome === 'flagged') {
        needsYou.push({
          where: `${review.reviewer}'s point ${number}`,
          reply: decision.reply
        })
      }
      return { number, ...reply }
    })
    const outcomes = lines.map(({ outcome }) => outcome)
    actions.push({
      review,
      body: [
        `🤖 @${review.reviewer}, on your review:`,
        '',
        ...lines.map(({ number, text }) => `${number}. ${text}`)
      ].join('\n'),
      fixed: outcomes.includes('fixed'),
      outcomes
    })
  }
  return { actions, needsYou }
}

/**
 * The reply in the PR's Slack thread once its comments are addressed.
 * The reviewers are tagged where they can be; anyone who can't is named, and
 * asked to set their GitHub name to their Slack name. Comments left for you
 * are listed, tagging you.
 * @param {{ pr: import('./types.js').PullRequest, mentions: import('./people.js').Mention[], done: AddressCounts, headSha: string, pushed: boolean, needsYou?: NeedsYou[], owner?: import('./people.js').Mention }} addressed - The PR, the reviewers, what was done, the commit pushed, the comments left for you, and you
 * @returns {string} The message, in Slack's markup
 */
export function addressedMessage({
  pr,
  mentions,
  done,
  headSha,
  pushed,
  needsYou = [],
  owner
}) {
  const link = `<${pr.url}|${pr.repo}#${pr.number}>`
  const parts = []
  if (done.fixed + done.answered > 0) {
    parts.push(addressedLine({ link, mentions, done, headSha, pushed }))
  }
  if (needsYou.length > 0) {
    const what =
      needsYou.length === 1
        ? '1 comment needs'
        : `${needsYou.length} comments need`
    parts.push(
      [
        `${owner?.text ?? 'You'}: ${what} your decision on ${link}:`,
        ...needsYou.map(({ where, reply }) => `• ${where}: ${reply}`)
      ].join('\n')
    )
  }
  return parts.join('\n\n')
}

/**
 * "Comments on nrf-frontend#412 addressed in `bbbbbbb` (2 fixed). @alice
 * ready for another look."
 * @param {{ link: string, mentions: import('./people.js').Mention[], done: AddressCounts, headSha: string, pushed: boolean }} addressed - The PR's link, the reviewers, what was done, and the commit pushed
 * @returns {string} The line
 */
function addressedLine({ link, mentions, done, headSha, pushed }) {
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
  return `Comments on ${link} addressed${commit} (${counts}). ${who} ready for another look.${nudge}`
}

/**
 * How many findings some reviews list between them.
 * @param {import('./github-reviews.js').SummaryReview[]} reviews - The reviews
 * @returns {number} How many
 */
const findingsIn = (reviews) =>
  reviews.reduce((total, { findings }) => total + findings.length, 0)

/**
 * Where the comments on your PR stand, counting each numbered finding in a
 * review's summary as a comment.
 * @param {{ incoming: import('./threads.js').IncomingComments, summaryReviews?: import('./github-reviews.js').SummaryReview[] }} pr - Its threads' state, and its reviews with numbered findings
 * @returns {Omit<OwnPullRequestStatus, 'headSha' | 'waiting' | 'readyToMerge'>} The counts, and who left the comments still open
 */
export function commentsStatus({ incoming, summaryReviews = [] }) {
  const withStatus = (status) =>
    summaryReviews.filter((review) => review.status === status)
  const open = withStatus('open')
  const replied = withStatus('replied')
  /**
   * @param {{ names: string[], reviews: import('./github-reviews.js').SummaryReview[] }} sources - People who started threads, and reviews
   * @returns {string[]} Everyone, once each
   */
  const people = ({ names, reviews }) => [
    ...new Set([...names, ...reviews.map(({ reviewer }) => reviewer)])
  ]
  return {
    total: incoming.total + findingsIn(summaryReviews),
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
 * What to post after Claude has addressed the threads and review findings,
 * and the commits are pushed.
 * @param {{ result: import('./review.js').AddressResult, waiting: WaitingComments, startSha: string, headSha: string, myLogin: string }} run - Claude's result, the comments it was given, the branch's head before and after, and your login
 * @returns {PendingAddress} The replies to post, and what to tell Slack
 */
function pendingFrom({ result, waiting, startSha, headSha, myLogin }) {
  const onThreads = addressActions({
    decisions: result.threads,
    threads: waiting.threads,
    headSha,
    myLogin
  })
  const onReviews = reviewActions({
    decisions: result.findings ?? [],
    reviews: waiting.reviews,
    headSha,
    myLogin
  })
  const actions = [...onThreads.actions, ...onReviews.actions]
  if (actions.some(({ fixed }) => fixed) && headSha === startSha) {
    throw new Error(
      'Claude said it fixed some comments but made no commit, so nothing was posted'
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
    handledReviews: waiting.reviews.map(({ id }) => id),
    done: { fixed: 0, answered: 0, flagged: 0, skipped: 0 }
  }
}

/**
 * Looks after your own PRs: tracks the comments others leave on them,
 * addresses the team's with Claude (changing and pushing the code, and
 * replying in each thread), tells the reviewers in the PR's Slack thread, and
 * flags a PR once it's ready to merge.
 * @param {{ jobs: import('./jobs.js').JobStore, slack: { replyInThread: (reply: { threadTs: string, text: string }) => Promise<void> }, people: { mention: (login: string) => Promise<import('./people.js').Mention> }, settings: { autoAddress?: boolean }, logger: import('./types.js').Logger, myLogin: string, pathOf: (pr: import('./types.js').PullRequest) => Promise<string>, enqueue: import('./types.js').Enqueue, github?: { fetchThreads: typeof fetchThreads, fetchPullRequest: typeof fetchPullRequest, replyToThread: typeof replyToThread, commentOnPullRequest: typeof commentOnPullRequest, canPush: typeof canPush, updateBranch: typeof updateBranch, addDependsOn: typeof addDependsOn, rerunJob: typeof rerunJob }, workspace?: { checkOutBranch: typeof checkOutBranch, pushBranch: typeof pushBranch, mergeBase: typeof mergeBase, conflictMarkers: typeof conflictMarkers }, resolve?: typeof resolveConflicts, address?: typeof addressComments, checks?: { fetchIssues: typeof fetchSonarIssues, fetchLog: typeof fetchFailedLog, fix: typeof fixChecks } }} deps - The job store, Slack, how to tag people, the settings, a logger, your GitHub login, where each repo lives, how to queue work in the workspace, and (for tests) GitHub, the workspace, Claude, and the failed checks and SonarCloud issues with Claude's fixes for them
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
  workspace = { checkOutBranch, pushBranch, mergeBase, conflictMarkers },
  resolve = resolveConflicts,
  address = addressComments,
  checks = {
    fetchIssues: fetchSonarIssues,
    fetchLog: fetchFailedLog,
    fix: fixChecks
  }
}) {
  const pushAccess = new Map()

  /**
   * Checks out a PR's branch in the workspace, refusing if it isn't at the
   * PR's head yet, so nothing is built on a stale commit.
   * @param {{ pr: import('./types.js').PullRequest, path: string, branch: string, headSha: string }} checkout - The PR, its repo's path, its branch, and its head commit
   * @returns {Promise<string>} The commit checked out, the PR's head
   */
  async function checkOutAtHead({ pr, path, branch, headSha }) {
    const startSha = await workspace.checkOutBranch({ pr, path, branch })
    if (startSha !== headSha) {
      throw new Error(
        `The branch is at ${short(startSha)} but the PR's head is ${short(headSha)}. Try again once GitHub catches up`
      )
    }
    return startSha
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
   * @returns {Promise<WaitingComments>} The threads and reviews to address
   */
  async function waitingComments({ job, view, threads }) {
    const candidates = newThreads({
      threads,
      handled: job.handledComments ?? [],
      myLogin
    })
    const handledReviews = new Set(job.handledReviews ?? [])
    const reviews = (view.summaryReviews ?? []).filter(
      ({ id, status }) => status === 'open' && !handledReviews.has(id)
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
      summaryReviews: view.summaryReviews
    })
    const waiting = await waitingComments({ job, view, threads })
    // A review's findings hold the PR back until its reviewer approves.
    const unsettledFindings = findingsIn(
      (view.summaryReviews ?? []).filter(({ status }) => status !== 'settled')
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
        ...counts,
        needsYou: decisionsWaiting({
          prUrl: job.pr.url,
          threads,
          summaryReviews: view.summaryReviews,
          myLogin
        }),
        waiting: waitingCount(waiting),
        readyToMerge
      }
    })
    return { updated, waiting }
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
    if (settings.autoAddress && !isBusy) {
      autoFix({ job: updated, view, waiting })
    }
  }

  /**
   * Queues the first thing auto-fix should do on one of your PRs: address
   * new comments, bring it up to date with its base branch, or fix its
   * failed checks.
   * @param {{ job: import('./jobs.js').Job, view: import('./github-reviews.js').PullRequestView, waiting: WaitingComments }} pr - Its job, the PR as GitHub has it now, and the comments that can be addressed unattended
   */
  function autoFix({ job, view, waiting }) {
    // A failure before the head was known counts as on this commit.
    const failedBefore =
      job.addressError && (job.addressHead ?? view.headSha) === view.headSha
    if (waitingCount(waiting) > 0 && !failedBefore) {
      logger.info(`Auto-addressing comments on ${job.pr.url}`)
      queueAddress({ id: job.id, headSha: view.headSha })
    } else if (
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
      hasFixableChecks(view.checks) &&
      mayFixChecksOn({ job, headSha: view.headSha })
    ) {
      logger.info(`Fixing failed checks on ${job.pr.url}`)
      queueChecksFix({ id: job.id, headSha: view.headSha, found: view.checks })
    }
  }

  /**
   * Queues bringing one of your PRs up to date with its base branch, one at a
   * time with reviews, since resolving conflicts uses the workspace. Tried
   * once per head commit.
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
    enqueue(() => runBranchUpdate({ job, headSha }))
  }

  /**
   * Merges the base branch in locally, has Claude resolve any conflicts and
   * commit, then pushes. Never forced, so if someone else pushed meanwhile
   * the push fails rather than losing their work.
   * @param {{ pr: import('./types.js').PullRequest, view: import('./github-reviews.js').PullRequestView }} merge - The PR, and how GitHub has it
   * @returns {Promise<LastBranchUpdate>} What was done
   */
  async function mergeLocally({ pr, view }) {
    const { branch, baseBranch: base, headSha } = view
    const path = await pathOf(pr)
    const startSha = await checkOutAtHead({ pr, path, branch, headSha })
    const conflicts = await workspace.mergeBase({ path, base })
    const { resolved, summary } =
      conflicts.length > 0
        ? await resolveMerge({ pr, path, branch, base, conflicts })
        : { resolved: true, summary: `Merged ${base} in cleanly.` }
    const pushedSha = resolved
      ? await workspace.pushBranch({ path, branch, startSha })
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
   * Has Claude resolve a merge's conflicts and commit it, checking it left no
   * conflict markers behind.
   * @param {{ pr: import('./types.js').PullRequest, path: string, branch: string, base: string, conflicts: string[] }} merge - The PR, where it's checked out, its branch and base branch, and the files that conflict
   * @returns {Promise<{ resolved: boolean, summary: string }>} Whether the merge was committed, and how or why not
   */
  async function resolveMerge({ pr, path, branch, base, conflicts }) {
    logger.info(`Resolving ${conflicts.length} conflicts on ${pr.url}`)
    const { resolved, summary } = await resolve({
      pr,
      path,
      branch,
      base,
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
   * the workspace, with Claude resolving the conflicts.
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
      lastBranchUpdate ??= await mergeLocally({ pr, view })
      jobs.update({ id, lastBranchUpdate })
      logger.info(`Brought ${pr.url} up to date: ${lastBranchUpdate.summary}`)
    } catch (error) {
      logger.error(`Bringing ${pr.url} up to date failed`, error)
      jobs.update({ id, branchUpdateError: error.message.slice(0, 500) })
    } finally {
      jobs.update({ id, branchUpdating: undefined })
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
   * Queues fixing the failed checks on one of your PRs, one at a time with
   * reviews, since it uses the same workspace.
   * @param {{ id: string, headSha: string, found: import('./checks.js').Checks }} request - Which job, the commit the checks ran on, and the checks
   */
  function queueChecksFix({ id, headSha, found }) {
    const job = jobs.update({
      id,
      checksFixing: 'queued',
      checksFixHead: headSha,
      checksFixError: undefined
    })
    enqueue(() => runChecksFix({ job, headSha, found }))
  }

  /**
   * Reads what went wrong: the end of each failed CI job's log, and
   * SonarCloud's open issues.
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
        details: { log: await checks.fetchLog({ pr, jobId }) }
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
   * Checks the PR's branch out, has Claude fix its failed checks and
   * SonarCloud's issues and commit, then pushes.
   * @param {{ job: import('./jobs.js').Job, headSha: string, found: import('./checks.js').Checks }} fix - One of your PRs, the commit the checks ran on, and the checks
   * @returns {Promise<LastChecksFix | undefined>} What was done, or undefined if the PR has moved on or the problems have gone
   */
  async function buildChecksFix({ job, headSha, found }) {
    const { pr } = job
    const view = await github.fetchPullRequest({ url: pr.url, myLogin })
    const problems = await problemsAt({ pr, view, headSha, found })
    if (problems.length === 0) {
      return undefined
    }
    const path = await pathOf(pr)
    const startSha = await checkOutAtHead({
      pr,
      path,
      branch: view.branch,
      headSha
    })
    logger.info(
      `Fixing ${problems.length} failed checks and issues on ${pr.url}`
    )
    const related = relatedPullRequests(job)
    const result = await checks.fix({
      pr,
      path,
      branch: view.branch,
      headSha,
      problems,
      dependsOn: view.dependsOn ?? [],
      related
    })
    return pushChecksFix({
      job,
      view,
      path,
      startSha,
      result,
      related,
      problems
    })
  }

  /**
   * Pushes what fixing the checks committed, adds any Depends-On lines it
   * asked for, and records what it did.
   * @param {{ job: import('./jobs.js').Job, view: import('./github-reviews.js').PullRequestView, path: string, startSha: string, result: import('./review.js').ChecksFixResult, related: Array<{ url: string, title: string }>, problems: CheckProblem[] }} fix - The PR's job, how GitHub has it, where it's checked out and the commit it started from, Claude's result, the PRs it was offered, and the problems it was given
   * @returns {Promise<LastChecksFix>} What was done
   */
  async function pushChecksFix({
    job,
    view,
    path,
    startSha,
    result,
    related,
    problems
  }) {
    const { pr } = job
    const branch = view.branch
    const pushedSha = await workspace.pushBranch({ path, branch, startSha })
    const pushed = pushedSha !== startSha
    const dependsOnAdded = await addDependsOnFrom({
      pr,
      view,
      result,
      related,
      problems,
      pushed
    })
    if (result.fixed.length > 0 && !pushed && dependsOnAdded.length === 0) {
      throw new Error('Claude said it fixed some checks but made no commit')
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
   * Adds the Depends-On lines the fix asked for, only for PRs it was offered,
   * so a log can't get it to link anything else. A push runs every check
   * again; otherwise the failed jobs are re-run to pick up the PRs now
   * depended on.
   * @param {{ pr: import('./types.js').PullRequest, view: import('./github-reviews.js').PullRequestView, result: import('./review.js').ChecksFixResult, related: Array<{ url: string, title: string }>, problems: CheckProblem[], pushed: boolean }} fix - The PR, how GitHub has it, the fix's result, the PRs it was offered, the problems it was given, and whether it pushed
   * @returns {Promise<string[]>} The PRs now depended on
   */
  async function addDependsOnFrom({
    pr,
    view,
    result,
    related,
    problems,
    pushed
  }) {
    const offered = new Set(related.map(({ url }) => url))
    const dependsOnAdded = (result.dependsOn ?? []).filter(
      (url) => offered.has(url) && !(view.dependsOn ?? []).includes(url)
    )
    if (dependsOnAdded.length > 0) {
      await github.addDependsOn({ pr, urls: dependsOnAdded })
      if (!pushed) {
        for (const { jobId } of problems.filter(({ jobId }) => jobId)) {
          await github.rerunJob({ pr, jobId })
        }
      }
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
      jobs.update({ id, checksFixError: error.message.slice(0, 500) })
    } finally {
      jobs.update({ id, checksFixing: undefined })
    }
  }

  /**
   * Queues addressing the comments on one of your PRs, one at a time with
   * reviews, since it uses the same workspace.
   * @param {{ id: string, headSha?: string }} request - Which job, and the PR's head commit (the last refresh's, if not given)
   */
  function queueAddress({ id, headSha }) {
    const job = jobs.update({
      id,
      addressing: 'queued',
      addressError: undefined
    })
    jobs.update({ id, addressHead: headSha ?? job.own?.headSha })
    enqueue(() => runAddress(job))
  }

  /**
   * Checks the PR's branch out, has Claude address the waiting threads and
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
    const path = await pathOf(pr)
    const startSha = await checkOutAtHead({
      pr,
      path,
      branch,
      headSha: view.headSha
    })
    logger.info(
      `Addressing ${waiting.threads.length} threads and ${waiting.reviews.length} reviews on ${pr.url}`
    )
    const result = await address({
      pr,
      path,
      branch,
      headSha: startSha,
      ...waiting
    })
    const headSha = await workspace.pushBranch({ path, branch, startSha })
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
      jobs.update({ id, addressError: error.message.slice(0, 500) })
      return
    } finally {
      jobs.update({ id, addressing: undefined })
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
          await postReply({ pr, action })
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
   */
  async function postReply({ pr, action }) {
    if (action.review) {
      await github.commentOnPullRequest({ pr, body: action.body })
    } else {
      await github.replyToThread({
        pr,
        thread: action.thread,
        body: action.body
      })
    }
  }

  /**
   * Replies in the PR's Slack thread that its comments are addressed, tagging
   * the reviewers. Best effort: the replies on GitHub are what matter, so a
   * failure (such as a missing chat:write scope) is only recorded.
   * @param {{ job: import('./jobs.js').Job, pending: PendingAddress }} addressed - The PR's job, and what was done
   */
  async function tellReviewers({ job, pending }) {
    const repliedTo = pending.done.fixed + pending.done.answered
    const threadTs = job.threadTs ?? job.messageTs
    const hasNews = repliedTo > 0 || pending.needsYou.length > 0
    if (pending.slackPosted || !hasNews || !threadTs) {
      return
    }
    try {
      const mentions = await Promise.all(
        pending.reviewers.map((login) => people.mention(login))
      )
      const owner =
        pending.needsYou.length > 0 ? await people.mention(myLogin) : undefined
      await slack.replyInThread({
        threadTs,
        text: addressedMessage({ pr: job.pr, mentions, owner, ...pending })
      })
      pending.slackPosted = true
    } catch (error) {
      pending.slackError = error.data?.error ?? error.message
      logger.warn(
        `Couldn't reply in the Slack thread for ${job.pr.url}: ${pending.slackError}`
      )
    }
  }

  /**
   * Posts the replies from addressing comments, then one reply in the PR's
   * Slack thread tagging the reviewers. Only one post runs at a time.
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
      jobs.update({ id, addressError: error.message.slice(0, 500) })
      throw error
    } finally {
      jobs.update({ id, posting: false })
    }
  }

  return { refresh, queueAddress, postAddress }
}
