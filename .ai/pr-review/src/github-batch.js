import { CHECK_FIELDS, toChecks } from './checks.js'
import { toPullRequestView } from './github-reviews.js'
import { run as runCommand } from './run.js'
import { loginOf, toThread } from './threads.js'

/** PRs per query: GitHub charges more points the more nested items a query can return. */
const BATCH_SIZE = 20

// Threads and comments per thread read in a check. A PR with more has its
// threads read in full separately (see fetchThreads), since the bridge needs
// every thread's real last comment.
const MAX_THREADS = 50
const MAX_THREAD_COMMENTS = 30

const PULL_REQUEST_FIELDS = `
  state headRefOid headRefName baseRefName isCrossRepository title body
  reviewDecision mergeStateStatus createdAt additions deletions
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
    if (data.rateLimit) {
      rateLimit = {
        ...data.rateLimit,
        cost: (rateLimit?.cost ?? 0) + data.rateLimit.cost
      }
    }
  }
  return { snapshots, errors, rateLimit }
}

/**
 * Runs one batch's query. gh exits non-zero when part of the answer has
 * errors (such as a PR that's gone), but still prints the rest, which is kept.
 * @param {{ batch: import('./types.js').PullRequest[], run: typeof runCommand }} query - The batch's PRs, and how to run gh
 * @returns {Promise<Record<string, { pullRequest: PullRequestNode | null } | QueryCost>>} The answer's data, each PR under its alias, and the rate limit
 */
async function queryBatch({ batch, run }) {
  const output = await run({
    command: 'gh',
    args: ['api', 'graphql', '-f', `query=${buildQuery(batch)}`]
  }).catch((error) => {
    if (!error.stdout?.trim().startsWith('{')) {
      throw error
    }
    return error.stdout
  })
  return JSON.parse(output).data ?? {}
}

/**
 * How long to wait before the next check: as often as minMs allows, but slow
 * enough that checks use at most budgetPerHour of GitHub's query points, and
 * until the hour resets if few points are left.
 * After a failed check it waits twice as long as last time, up to maxMs, so
 * it backs off if GitHub is limiting it.
 * @param {{ rateLimit?: QueryCost, failed?: boolean, lastDelay?: number, minMs: number, maxMs: number, budgetPerHour: number, reserve: number, now: number }} pacing - What the last check cost, whether it failed, the last wait, the shortest and longest waits, the points per hour checks may use, the points always left for other work, and the time now
 * @returns {number} Milliseconds to wait
 */
export function nextCheckDelay({
  rateLimit,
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
  if (!rateLimit) {
    return minMs
  }
  if (rateLimit.remaining < reserve) {
    return Math.max(minMs, Date.parse(rateLimit.resetAt) - now)
  }
  const hour = 60 * 60 * 1000
  return Math.max(minMs, Math.ceil((rateLimit.cost * hour) / budgetPerHour))
}
