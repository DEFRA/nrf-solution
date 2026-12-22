import {
  branchRefOf,
  findingMarker,
  findingRecords,
  prRefOf,
  reviewRecord
} from '../src/insights.js'

/** The GitHub owner of the team's repos. */
export const owner = 'DEFRA'
export const frontendRepo = 'nrf-frontend'
export const backendRepo = 'nrf-backend'
export const libraryRepo = 'nrf-library'

/** @type {import('../src/types.js').PullRequest} */
export const pullRequest = {
  owner,
  repo: frontendRepo,
  number: 412,
  url: 'https://github.com/DEFRA/nrf-frontend/pull/412'
}

export const headSha = '3f9c2a1d8e7b6c5a4f3e2d1c0b9a8f7e6d5c4b3a'

/** A PR as a job or report records it. */
export const prDetails = {
  pr: pullRequest,
  title: 'Bind the Node inspector to localhost',
  author: 'octocat'
}

/** The rules file the blocker finding's rule is in. */
export const rulesFile = 'javascript.md'

/** @type {import('../src/types.js').Finding} */
export const blockerFinding = {
  file: 'src/server/quote/controller.js',
  line: 12,
  severity: 'blocker',
  concern: 'correctness',
  ruleNotFollowed: true,
  area: 'javascript',
  preventableBy: 'rule',
  category: 'error-logging',
  rule: `${rulesFile} > Logging`,
  ruleStatus: 'covered',
  summary: 'logger.error is given a string instead of an error',
  proposedRule: null,
  comment: 'Pass the error itself, so its stack trace is logged.',
  startLine: null
}

/** @type {import('../src/types.js').Finding} */
export const suggestionFinding = {
  file: 'src/server/quote/controller.test.js',
  line: null,
  severity: 'suggestion',
  concern: 'readability',
  ruleNotFollowed: false,
  area: 'tests',
  preventableBy: 'rule',
  category: 'test-naming',
  rule: null,
  ruleStatus: 'missing',
  summary: 'test name describes the implementation rather than the behaviour',
  proposedRule: 'Name tests after the behaviour they check.',
  comment: "Name this test after what the user sees, e.g. 'shows the quote'.",
  startLine: null
}

/** @type {import('../src/types.js').Finding} */
export const nitFinding = {
  file: blockerFinding.file,
  line: 3,
  severity: 'nit',
  concern: 'readability',
  ruleNotFollowed: false,
  area: 'javascript',
  preventableBy: 'lint',
  category: 'import-order',
  rule: null,
  ruleStatus: 'missing',
  summary: "imports aren't grouped as the other files group them",
  proposedRule: 'ESLint `import/order`: `error`',
  comment: 'Put the node: imports first, as the other files do.',
  startLine: null
}

/** Your GitHub login, in tests. */
export const myLogin = 'me'

/**
 * A review thread on a PR, as threads.js reads it.
 * @param {{ id: string, authors: string[], isResolved?: boolean }} thread - Its ID, who wrote each comment in order, and whether it's resolved
 * @returns {import('../src/threads.js').ReviewThread} The thread
 */
export const reviewThread = ({ id, authors, isResolved = false }) => ({
  id,
  isResolved,
  path: blockerFinding.file,
  line: blockerFinding.line,
  comments: authors.map((login, index) => ({
    databaseId: Number(`${id.replaceAll(/\D/g, '')}${index}`),
    author: login,
    body: blockerFinding.comment,
    createdAt: commentedAt
  }))
})

/** The PR, as insights refer to it. */
export const prRef = prRefOf(pullRequest)

/** A branch reviewed while coding, as insights refer to it. */
export const branchRef = branchRefOf({
  repo: pullRequest.repo,
  branch: 'NRF2-123-quote-email'
})

/** The date of a review, as insights record it. */
export const reviewDate = '2026-12-16'

/** When on that day it ran, as insights record it. */
export const reviewedAt = '2026-12-16T11:00:00.000Z'

/** The day after the review. */
export const nextDay = '2026-12-17'

/**
 * What one review adds to the findings and reviews logs.
 * @param {{ ref?: string | null, stage?: import('../src/insights.js').Stage, source?: import('../src/insights.js').FindingSource, findings: import('../src/types.js').Finding[], date?: string, at?: string } & import('../src/insights.js').ReviewContext} review - Where and when it ran, which run it was, what it found, and what else its record notes
 * @returns {import('../src/insights.js').InsightLogs} Its lines in each log
 */
export const loggedReview = ({
  ref = prRef,
  stage = 'pr',
  source = 'review',
  findings,
  date = reviewDate,
  at,
  headSha: reviewed = headSha,
  ...context
}) => ({
  findings: findingRecords({
    findings,
    ref,
    stage,
    headSha: reviewed,
    source,
    date,
    at
  }),
  reviews: [
    reviewRecord({
      date,
      at,
      ref,
      stage,
      source,
      findings,
      headSha: reviewed,
      ...context
    })
  ]
})

/**
 * @param {import('../src/insights.js').InsightLogs[]} reviews - What each review added to the logs
 * @returns {import('../src/insights.js').InsightLogs} The logs with all of them, in order
 */
export const logsOf = (reviews) => ({
  findings: reviews.flatMap(({ findings }) => findings),
  reviews: reviews.flatMap(({ reviews: lines }) => lines)
})

/** A finding's ID, as posted hidden in its comment. */
export const findingId = 'a1b2c3'

/**
 * One of the agent's threads, answered by the PR's author.
 * @param {{ id: string, findingId?: string }} thread - The thread's ID, and the finding its first comment was posted from
 * @returns {import('../src/threads.js').AgentThread} The thread
 */
export const agentThread = ({ id, findingId: postedFrom }) => {
  const thread = reviewThread({ id, authors: [myLogin, prDetails.author] })
  if (postedFrom) {
    thread.comments[0].body = `🤖 **Blocker:** ${blockerFinding.comment}\n\n${findingMarker(postedFrom)}`
  }
  return thread
}

/** A rules analysis's ID, from when it was made. */
export const analysisId = '2026-12-16T10-30-00.000Z'

/** When that analysis's rule changes merged to main, later on the day of the review. */
export const rulesUpdate = {
  id: analysisId,
  at: '2026-12-16T14:00:00.000Z',
  day: reviewDate
}

/** When a comment was left, and when a PR was later refreshed. */
export const commentedAt = '2026-12-16T09:00:00Z'

/** The day before reviewDate. */
export const previousDay = '2026-12-15'
