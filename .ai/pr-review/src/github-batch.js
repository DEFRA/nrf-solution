import { CHECK_FIELDS, toChecks } from './checks.js'
import { toPullRequestView } from './github-reviews.js'
import { run as runCommand } from './run.js'
import { loginOf, toThread } from './threads.js'

const HOUR_MS = 60 * 60 * 1000

/** PRs per query: GitHub charges more points the more nested items a query can return. */
const BATCH_SIZE = 20

// Threads and comments per thread read in a check. A PR with more has its
// threads read in full separately (see fetchThreads), since the bridge needs
// every thread's real last comment.
const MAX_THREADS = 50
const MAX_THREAD_COMMENTS = 30

const PULL_REQUEST_FIELDS = `
  state headRefOid headRefName baseRefName isCrossRepository title body
  reviewDecision mergeStateStatus createdAt additions deletions isDraft
  timelineItems(itemTypes: [READY_FOR_REVIEW_EVENT], last: 1) { nodes { ... on ReadyForReviewEvent { createdAt } } }
  author { login __typename }
  reviews(last: 100) { nodes { id author { login __typename } state body submittedAt commit { oid } } }
  comments(last: 100) { nodes { id author { login __typename } body createdAt url } }
  reviewThreads(first: ${MAX_THREADS}) {
    totalCount
    nodes {
      id isResolved path line originalLine
      comments(first: ${MAX_THREAD_COMMENTS}) { totalCount nodes { databaseId author { login __typename } body createdAt } }
    }
  }
  ${CHECK_FIELDS}`

/**
 * @typedef {{ login: string, __typename: string } | null} GraphqlAuthor
 */

/**
 * A PR as PULL_REQUEST_FIELDS reads it.
 * @typedef {object} PullRequestNode
 * @property {string} state - OPEN, MERGED or CLOSED
 * @property {string} headRefOid - Its head commit
 * @property {string} headRefName - Its branch
 * @property {string} baseRefName - The branch it merges into
 * @property {boolean} isCrossRepository - Whether it's from a fork
 * @property {string} title - Its title
 * @property {string} body - Its description
 * @property {string} createdAt - When it was opened (ISO)
 * @property {boolean} isDraft - Whether it's a draft
 * @property {import('./github-reviews.js').ReadyForReviewEvents} timelineItems - When it was last marked ready for review, if it was ever a draft
 * @property {number} additions - Lines it adds
 * @property {number} deletions - Lines it removes
 * @property {string | null} reviewDecision - APPROVED, CHANGES_REQUESTED or REVIEW_REQUIRED
 * @property {string | null} mergeStateStatus - Whether it can be merged, such as CLEAN or BEHIND
 * @property {GraphqlAuthor} author - Who opened it
 * @property {{ nodes: Array<{ id: string, author: GraphqlAuthor, state: string, body: string, submittedAt: string, commit: { oid: string } | null }> }} reviews - Its last 100 reviews
 * @property {{ nodes: Array<{ id: string, author: GraphqlAuthor, body: string, createdAt: string, url: string }> }} comments - Its last 100 conversation comments
 * @property {{ totalCount: number, nodes: Array<import('./threads.js').GraphqlThread & { comments: { totalCount: number } }> }} reviewThreads - Its first review threads
 * @property {{ nodes: Array<{ commit: { committedDate?: string, statusCheckRollup: import('./checks.js').StatusCheckRollup | null } }> }} [commits] - Its head commit's date and checks
 */

/**
 * @typedef {object} PullRequestSnapshot
 * @property {import('./github-reviews.js').PullRequestView} view - The PR
 * @property {import('./threads.js').ReviewThread[] | undefined} threads - Its review threads, or undefined if it has more than one check reads (then read them with fetchThreads)
 */

/**
 * @typedef {object} QueryCost
 * @property {number} cost - Points the queries used
 * @property {number} remaining - Points left this hour
 * @property {string} resetAt - When the hour's points reset (ISO)
 */

/**
 * Builds one GraphQL query for a batch of PRs, each under its own alias.
 * Owner and repo names come from parsed URLs (letters, digits, . _ -), so
 * they're safe in the query.
 * @param {import('./types.js').PullRequest[]} prs - The PRs
 * @returns {string} The query
 */
export function buildQuery(prs) {
  const parts = prs.map(
    ({ owner, repo, number }, index) =>
      `pr${index}: repository(owner: ${JSON.stringify(owner)}, name: ${JSON.stringify(repo)}) { pullRequest(number: ${Number(number)}) { ${PULL_REQUEST_FIELDS} } }`
  )
  return `query { ${parts.join('\n')}\nrateLimit { cost remaining resetAt } }`
}

/** PRs per change check: about 3 items each, so 30 still cost 1 point. */
const CHANGE_BATCH_SIZE = 30

// What the change check reads: whatever a full read would act on. A PR's
// updatedAt moves with new commits, reviews, comments and edits; the rest
// covers what doesn't move it: checks (a re-run has a new ID), threads
// resolved, main moving on.
const CHANGE_FIELDS = `
  updatedAt state headRefOid mergeStateStatus reviewDecision
  reviewThreads(first: ${MAX_THREADS}) { totalCount nodes { isResolved } }
  commits(last: 1) { nodes { commit { statusCheckRollup { state contexts(first: 50) { nodes {
    ... on CheckRun { databaseId status conclusion }
    ... on StatusContext { state }
  } } } } } }`

/**
 * Builds the change check's query for a batch of PRs.
 * @param {import('./types.js').PullRequest[]} prs - The PRs
 * @returns {string} The query
 */
export function buildChangeQuery(prs) {
  const parts = prs.map(
    ({ owner, repo, number }, index) =>
      `pr${index}: repository(owner: ${JSON.stringify(owner)}, name: ${JSON.stringify(repo)}) { pullRequest(number: ${Number(number)}) { ${CHANGE_FIELDS} } }`
  )
  return `query { ${parts.join('\n')}\nrateLimit { cost remaining resetAt } }`
}

/**
 * Adds a query's cost to what earlier queries in the same check cost.
 * @param {{ total: QueryCost | undefined, data: Record<string, any> }} costs - The total so far, and a query's answer
 * @returns {QueryCost | undefined} The new total, with GitHub's latest points left
 */
const addCost = ({ total, data }) =>
  data.rateLimit
    ? { ...data.rateLimit, cost: (total?.cost ?? 0) + data.rateLimit.cost }
    : total

/**
 * Reads, cheaply, a mark of where each PR stands, which changes whenever
 * anything a full read acts on does, so only PRs whose mark has changed need
 * a full read. A PR that couldn't be read has no mark.
 * @param {{ prs: import('./types.js').PullRequest[], run?: typeof runCommand }} lookup - The PRs, and how to run gh
 * @returns {Promise<{ marks: Map<string, string>, rateLimit?: QueryCost }>} Each PR's mark by URL, and what the queries cost
 */
export async function fetchChangeMarks({ prs, run = runCommand }) {
  const marks = new Map()
  let rateLimit
  for (let start = 0; start < prs.length; start += CHANGE_BATCH_SIZE) {
    const batch = prs.slice(start, start + CHANGE_BATCH_SIZE)
    const data = await queryBatch({ batch, run, build: buildChangeQuery })
    batch.forEach((pr, index) => {
      const node = data[`pr${index}`]?.pullRequest
      if (node) marks.set(pr.url, JSON.stringify(node))
    })
    rateLimit = addCost({ total: rateLimit, data })
  }
  return { marks, rateLimit }
}

/**
 * Reads one PR out of a query's answer, with its checks.
 * @param {{ node: PullRequestNode, myLogin: string }} answer - The PR's part of the answer, and your login
 * @returns {PullRequestSnapshot} The PR and its threads
 */
export function toSnapshot({ node, myLogin }) {
  const isComplete =
    node.reviewThreads.totalCount <= node.reviewThreads.nodes.length &&
    node.reviewThreads.nodes.every(
      ({ comments }) => comments.totalCount <= comments.nodes.length
    )
  const threads = isComplete
    ? node.reviewThreads.nodes.map(toThread)
    : undefined
  const summary = (comment) => ({
    login: loginOf(comment.author),
    body: comment.body.slice(0, 8)
  })
  const reviews = node.reviews.nodes.map((review) => ({
    ...review,
    author: { login: loginOf(review.author) }
  }))
  const comments = [
    ...node.reviewThreads.nodes.flatMap((thread) =>
      thread.comments.nodes.map(summary)
    ),
    ...node.comments.nodes.map(summary)
  ]
  return {
    view: {
      ...toPullRequestView({
        view: {
          ...node,
          author: { login: loginOf(node.author) },
          reviews,
          comments: node.comments.nodes.map((comment) => ({
            ...comment,
            author: { login: loginOf(comment.author) }
          }))
        },
        comments,
        myLogin,
        threads
      }),
      checks: toChecks(node.commits?.nodes?.[0]?.commit?.statusCheckRollup),
      headCommittedAt: node.commits?.nodes?.[0]?.commit?.committedDate
    },
    threads
  }
}

/**
 * Reads many PRs from GitHub in as few queries as possible: their state,
 * reviews, comments and review threads.
 * @param {{ prs: import('./types.js').PullRequest[], myLogin: string, run?: typeof runCommand }} lookup - The PRs, your login, and how to run gh
 * @returns {Promise<{ snapshots: Map<string, PullRequestSnapshot>, errors: Map<string, string>, rateLimit?: QueryCost }>} Each PR by URL, why any couldn't be read, and what the queries cost
 */
export async function fetchPullRequests({ prs, myLogin, run = runCommand }) {
  const snapshots = new Map()
  const errors = new Map()
  let rateLimit
  for (let start = 0; start < prs.length; start += BATCH_SIZE) {
    const batch = prs.slice(start, start + BATCH_SIZE)
    let data
    try {
      data = await queryBatch({ batch, run })
    } catch (error) {
      // A failed batch only loses its own PRs.
      for (const pr of batch) {
        errors.set(pr.url, error.message.slice(0, 300))
      }
      continue
    }
    batch.forEach((pr, index) => {
      const node = data[`pr${index}`]?.pullRequest
      if (node) {
        snapshots.set(pr.url, toSnapshot({ node, myLogin }))
      } else {
        errors.set(pr.url, 'not found on GitHub')
      }
    })
    rateLimit = addCost({ total: rateLimit, data })
  }
  return { snapshots, errors, rateLimit }
}

/**
 * Runs one batch's query. gh exits non-zero when part of the answer has
 * errors (such as a PR that's gone), but still prints the rest, which is kept.
 * @param {{ batch: import('./types.js').PullRequest[], run: typeof runCommand, build?: (prs: import('./types.js').PullRequest[]) => string }} query - The batch's PRs, how to run gh, and how to build the query (the full one unless given)
 * @returns {Promise<Record<string, any>>} The answer's data, each PR under its alias, and the rate limit
 */
async function queryBatch({ batch, run, build = buildQuery }) {
  const output = await run({
    command: 'gh',
    args: ['api', 'graphql', '-f', `query=${build(batch)}`]
  }).catch((error) => {
    if (!error.stdout?.trim().startsWith('{')) {
      throw error
    }
    return error.stdout
  })
  return JSON.parse(output).data ?? {}
}

/**
 * How long to wait before the next check: minMs while checks have spent
 * under budgetPerHour of GitHub's query points in the last hour, else until
 * enough of that spend is an hour old; and until the hour resets if few
 * points are left. Pacing by the hour's total, not the last check's cost,
 * keeps checks quick after a costly one, such as just after a burst of
 * activity.
 * After a failed check it waits twice as long as last time, up to maxMs, so
 * it backs off if GitHub is limiting it.
 * @param {{ rateLimit?: QueryCost, spent?: Array<{ at: number, cost: number }>, failed?: boolean, lastDelay?: number, minMs: number, maxMs: number, budgetPerHour: number, reserve: number, now: number }} pacing - What GitHub said of its points after the last check, each check's cost and when it ran (oldest first), whether the last check failed, the last wait, the shortest and longest waits, the points per hour checks may use, the points always left for other work, and the time now
 * @returns {number} Milliseconds to wait
 */
export function nextCheckDelay({
  rateLimit,
  spent = [],
  failed = false,
  lastDelay,
  minMs,
  maxMs,
  budgetPerHour,
  reserve,
  now
}) {
  if (failed) {
    return Math.min(maxMs, Math.max(minMs, (lastDelay ?? minMs) * 2))
  }
  if (rateLimit && rateLimit.remaining < reserve) {
    return Math.max(minMs, Date.parse(rateLimit.resetAt) - now)
  }
  const recent = spent.filter(({ at }) => now - at < HOUR_MS)
  let total = recent.reduce((sum, { cost }) => sum + cost, 0)
  for (const { at, cost } of recent) {
    if (total < budgetPerHour) break
    total -= cost
    if (total < budgetPerHour) return Math.max(minMs, at + HOUR_MS - now)
  }
  return minMs
}
