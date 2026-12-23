import { AGENT_MARK } from './github-reviews.js'
import { run as runCommand } from './run.js'

const THREADS_QUERY = `query($owner: String!, $repo: String!, $number: Int!) {
  repository(owner: $owner, name: $repo) {
    pullRequest(number: $number) {
      reviewThreads(first: 100) {
        nodes {
          id
          isResolved
          path
          line
          originalLine
          comments(first: 50) {
            nodes { databaseId author { login __typename } body createdAt }
          }
        }
      }
    }
  }
}`

const RESOLVE_MUTATION = `mutation($id: ID!) {
  resolveReviewThread(input: { threadId: $id }) { thread { isResolved } }
}`

/**
 * @typedef {object} ThreadComment
 * @property {number} databaseId - The comment's REST ID, for replying
 * @property {string} author - GitHub login
 * @property {string} body - What it says
 * @property {string} createdAt - When it was posted (ISO)
 */

/**
 * @typedef {object} AgentThread
 * @property {string} id - The thread's GraphQL ID, for resolving it
 * @property {string} path - The file it's on
 * @property {number | null} line - Its line now, or its original line if the code has moved
 * @property {ThreadComment[]} comments - The agent's comment, then the replies
 */

/**
 * A GraphQL author's login, written as REST writes it: GraphQL leaves the
 * [bot] off a bot's login, which would make it look like a person.
 * @param {{ login?: string, __typename?: string } | null | undefined} author - The author from GraphQL
 * @returns {string} Their login, such as alice or sonarqubecloud[bot]
 */
export const loginOf = (author) => {
  if (!author?.login) {
    return 'ghost'
  }
  return author.__typename === 'Bot' ? `${author.login}[bot]` : author.login
}

/**
 * @param {Pick<GraphqlThread, 'comments'>} thread - A review thread from GraphQL
 * @returns {ThreadComment[]} Its comments
 */
const commentsOf = (thread) =>
  thread.comments.nodes.map(({ databaseId, author, body, createdAt }) => ({
    databaseId,
    author: loginOf(author),
    body,
    createdAt
  }))

/** Permissions that let someone push to a repo. */
const PUSH_PERMISSIONS = new Set(['admin', 'maintain', 'write'])

/**
 * Whether someone can push to a PR's repo. Org membership isn't enough: every
 * DEFRA org member is a member.
 * @param {{ pr: import('./types.js').PullRequest, login: string, run?: typeof runCommand }} lookup - The PR, the person's login, and how to run gh
 * @returns {Promise<boolean>} Whether they have write access
 */
export async function canPush(lookup) {
  // Not knowing counts as no, so nothing is acted on by mistake.
  return hasPushAccess(lookup).catch(() => false)
}

/**
 * As canPush, but fails if GitHub can't say, for callers that can try again.
 * @param {{ pr: import('./types.js').PullRequest, login: string, run?: typeof runCommand }} lookup - The PR, the person's login, and how to run gh
 * @returns {Promise<boolean>} Whether they have write access
 */
export async function hasPushAccess({ pr, login, run = runCommand }) {
  try {
    const permission = await run({
      command: 'gh',
      args: [
        'api',
        `repos/${pr.owner}/${pr.repo}/collaborators/${login}/permission`,
        '--jq',
        '.permission'
      ]
    })
    return PUSH_PERMISSIONS.has(permission.trim())
  } catch (error) {
    // GitHub's answer for someone with no account or access.
    if (/HTTP 404/.test(error.message)) return false
    throw error
  }
}

/**
 * Whether every comment in a thread is from you or someone who can push to
 * the repo, and none from a bot. The DEFRA repos are public, so anyone can
 * comment; only threads that pass this are addressed without you.
 * @param {{ thread: AgentThread, myLogin: string, team: Set<string> }} check - A thread, your login, and who can push to the repo
 * @returns {boolean} Whether it's safe to address unattended
 */
export const isFromTeam = ({ thread, myLogin, team }) =>
  thread.comments.every(
    ({ author }) =>
      author === myLogin || (!author.endsWith('[bot]') && team.has(author))
  )

/**
 * @typedef {AgentThread & { isResolved: boolean }} ReviewThread
 */

/**
 * A review thread as GitHub's GraphQL API returns it.
 * @typedef {object} GraphqlThread
 * @property {string} id - The thread's node ID
 * @property {boolean} isResolved - Whether it's resolved
 * @property {string} path - The file it's on
 * @property {number | null} [line] - The line it's on now
 * @property {number | null} [originalLine] - The line it was left on
 * @property {{ nodes: Array<{ databaseId: number, author?: { login?: string, __typename?: string }, body: string, createdAt: string }> }} comments - Its comments
 */

/**
 * Why a reviewed PR needs a follow-up check.
 * @typedef {'fixes-pushed' | 'new-commits' | 'replied'} FollowUpReason
 */

/**
 * Reads every review thread on a PR, resolved or not.
 * @param {{ pr: import('./types.js').PullRequest, run?: typeof runCommand }} lookup - The PR, and how to run gh
 * @returns {Promise<ReviewThread[]>} The threads
 */
export async function fetchThreads({ pr, run = runCommand }) {
  const output = await run({
    command: 'gh',
    args: [
      'api',
      'graphql',
      '-f',
      `query=${THREADS_QUERY}`,
      '-F',
      `owner=${pr.owner}`,
      '-F',
      `repo=${pr.repo}`,
      '-F',
      `number=${pr.number}`
    ]
  })
  return JSON.parse(output).data.repository.pullRequest.reviewThreads.nodes.map(
    toThread
  )
}

/**
 * @param {GraphqlThread} thread - A review thread from GraphQL
 * @returns {ReviewThread} The thread
 */
export const toThread = (thread) => ({
  id: thread.id,
  isResolved: thread.isResolved,
  path: thread.path,
  line: thread.line ?? thread.originalLine,
  comments: commentsOf(thread)
})

/**
 * The unresolved threads started from your account.
 * @param {{ threads: ReviewThread[], myLogin: string }} pr - A PR's threads, and your login
 * @returns {AgentThread[]} The open threads
 */
export const yourOpenThreads = ({ threads, myLogin }) =>
  threads.filter(
    ({ isResolved, comments: [first] }) =>
      !isResolved && first?.author === myLogin
  )

/**
 * The threads your agent started: its comments start with 🤖. Follow-up
 * checks only answer these; a comment you left yourself is for the PR's
 * author to answer.
 * @param {AgentThread[]} threads - Threads started from your account
 * @returns {AgentThread[]} Those your agent started
 */
export const agentThreads = (threads) =>
  threads.filter(({ comments: [first] }) => first?.body.startsWith(AGENT_MARK))

/**
 * The unresolved review threads started from your account on a PR: by your
 * agent, a Claude session or you.
 * @param {{ pr: import('./types.js').PullRequest, myLogin: string, run?: typeof runCommand }} lookup - The PR, your login, and how to run gh
 * @returns {Promise<AgentThread[]>} The open threads
 */
export async function fetchYourOpenThreads({ pr, myLogin, run }) {
  return yourOpenThreads({ threads: await fetchThreads({ pr, run }), myLogin })
}

/**
 * @typedef {object} IncomingComments
 * @property {number} total - Threads others started on your PR
 * @property {number} resolved - How many of them are resolved
 * @property {AgentThread[]} unanswered - Unresolved threads where someone else has the last word
 * @property {string[]} from - Who started the unanswered ones
 * @property {number} replied - Unresolved threads you've had the last word on, waiting for whoever started them to resolve them
 * @property {string[]} repliedFrom - Who started those
 */

/**
 * Where the comments others left on your PR stand: how many are resolved, and
 * which are waiting for an answer from you.
 * @param {{ threads: ReviewThread[], myLogin: string }} pr - The PR's threads, and your login
 * @returns {IncomingComments} The summary
 */
export function incomingComments({ threads, myLogin }) {
  const theirs = threads.filter(
    ({ comments: [first] }) => first && first.author !== myLogin
  )
  const open = theirs.filter(({ isResolved }) => !isResolved)
  const isAnswered = ({ comments }) => comments.at(-1).author === myLogin
  const unanswered = open.filter((thread) => !isAnswered(thread))
  const replied = open.filter(isAnswered)
  const startersOf = (threads) => [
    ...new Set(threads.map(({ comments: [first] }) => first.author))
  ]
  return {
    total: theirs.length,
    resolved: theirs.length - open.length,
    unanswered,
    from: startersOf(unanswered),
    replied: replied.length,
    repliedFrom: startersOf(replied)
  }
}

/**
 * Why a reviewed PR needs a follow-up check, if it does: new commits since the
 * review (or the last check), or a thread where someone else has the last
 * word, with a reply since the last check. With no open threads, new commits
 * only count if watchCommits is set, for a PR your agent reviewed here.
 * @param {{ threads: AgentThread[], headSha: string, checkedSha: string, checkedAt: string, myLogin: string, watchCommits?: boolean }} state - Your agent's open threads, the PR's head, the commit and time last checked, your login, and whether to review any new commits
 * @returns {FollowUpReason | undefined} The reason, or undefined if there's nothing to check
 */
export function followUpReason({
  threads,
  headSha,
  checkedSha,
  checkedAt,
  myLogin,
  watchCommits = false
}) {
  if (threads.length === 0) {
    return watchCommits && headSha !== checkedSha ? 'new-commits' : undefined
  }
  if (headSha !== checkedSha) {
    return 'fixes-pushed'
  }
  const hasNewReply = threads.some(({ comments }) => {
    const last = comments.at(-1)
    return (
      last.author !== myLogin &&
      Date.parse(last.createdAt) > Date.parse(checkedAt)
    )
  })
  return hasNewReply ? 'replied' : undefined
}

/**
 * @param {string} output - What gh printed for a comment it posted
 * @returns {string | undefined} The comment's link on GitHub, if it gave one
 */
const postedUrl = (output) => output.trim() || undefined

/**
 * Replies in one of your threads.
 * @param {{ pr: import('./types.js').PullRequest, thread: AgentThread, body: string, run?: typeof runCommand }} reply - The PR, the thread, what to say, and how to run gh
 * @returns {Promise<string | undefined>} The reply's link on GitHub
 */
export async function replyToThread({ pr, thread, body, run = runCommand }) {
  const [first] = thread.comments
  return postedUrl(
    await run({
      command: 'gh',
      args: [
        'api',
        `repos/${pr.owner}/${pr.repo}/pulls/${pr.number}/comments/${first.databaseId}/replies`,
        '-f',
        `body=${body}`,
        '--jq',
        '.html_url'
      ]
    })
  )
}

/**
 * Comments in a PR's conversation, such as answering a review's findings.
 * @param {{ pr: import('./types.js').PullRequest, body: string, run?: typeof runCommand }} comment - The PR, what to say, and how to run gh
 * @returns {Promise<string | undefined>} The comment's link on GitHub
 */
export async function commentOnPullRequest({ pr, body, run = runCommand }) {
  return postedUrl(
    await run({
      command: 'gh',
      args: [
        'api',
        `repos/${pr.owner}/${pr.repo}/issues/${pr.number}/comments`,
        '-f',
        `body=${body}`,
        '--jq',
        '.html_url'
      ]
    })
  )
}

/**
 * Marks one of your threads resolved.
 * @param {{ thread: AgentThread, run?: typeof runCommand }} resolve - The thread, and how to run gh
 */
export async function resolveThread({ thread, run = runCommand }) {
  await run({
    command: 'gh',
    args: [
      'api',
      'graphql',
      '-f',
      `query=${RESOLVE_MUTATION}`,
      '-F',
      `id=${thread.id}`
    ]
  })
}

/**
 * @typedef {object} ThreadDecision
 * @property {string} id - The thread's ID
 * @property {'resolved' | 'not-addressed' | 'unchanged'} status - Whether it's fixed
 * @property {string} reply - What to say in the thread
 * @property {import('./insights.js').Outcome | null} outcome - What the author did about it, or null if nothing's changed
 */

/**
 * @typedef {object} ThreadAction
 * @property {AgentThread} thread - The thread
 * @property {boolean} resolve - Whether to resolve it after replying
 * @property {string} body - The reply
 * @property {boolean} [replied] - Whether the reply is posted, so a retry only resolves
 */

/**
 * Turns a follow-up check's decisions into replies to post: a resolved thread
 * gets its reply and is resolved, a thread still not addressed gets its
 * reply, and an unchanged thread gets nothing. Decisions for threads that
 * aren't your agent's open threads are ignored.
 * @param {{ decisions: ThreadDecision[], threads: AgentThread[] }} check - The decisions, and the open threads they were made on
 * @returns {ThreadAction[]} What to post
 */
export function followUpActions({ decisions, threads }) {
  const byId = new Map(threads.map((thread) => [thread.id, thread]))
  // One decision per thread, so a thread never gets two replies.
  const seen = new Set()
  const firstPerThread = decisions.filter(
    ({ id }) => !seen.has(id) && seen.add(id)
  )
  return firstPerThread
    .filter(
      ({ id, status, reply }) =>
        byId.has(id) &&
        (status === 'resolved' ||
          (status === 'not-addressed' && reply.trim() !== ''))
    )
    .map(({ id, status, reply }) => ({
      thread: byId.get(id),
      resolve: status === 'resolved',
      body: `🤖 ${reply.trim() || 'This looks fixed now.'}`
    }))
}
