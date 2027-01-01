import { AnalysisRefused } from '../src/rules-apply.js'
import {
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
export const solutionRepo = 'nrf-solution'
/** Where the repos are checked out in nrf-solution. */
export const frontendPath = 'frontend'
export const backendPath = 'backend'
export const pythonRepoPath = 'impact-assessor'

/** @type {import('../src/types.js').PullRequest} */
export const pullRequest = {
  owner,
  repo: frontendRepo,
  number: 412,
  url: 'https://github.com/DEFRA/nrf-frontend/pull/412'
}

/** A conversation comment on pullRequest. */
export const commentUrl = `${pullRequest.url}#issuecomment-1`

/** The exact model a review ran on. */
export const opusModel = 'claude-opus-5-5'
export const haikuModel = 'claude-haiku-5-5'
export const gptModel = 'gpt-6.3-astra'
export const newerOpus = 'claude-opus-5-6'
/** Codex's models for the lesser kinds of run, and an older one for reviews. */
export const lunaModel = 'gpt-6-luna'
export const solModel = 'gpt-6.2-sol'
export const olderAstra = 'gpt-6-astra'
/** What `codex debug models` prints when it lists none. */
export const noCodexModels = '{"models":[]}'

export const headSha = '3f9c2a1d8e7b6c5a4f3e2d1c0b9a8f7e6d5c4b3a'

export const messageTs = '1765880000.000100'

/** The thread the PR was linked in, which a reply in it isn't. */
export const parentTs = '1765870000.000100'

/** A PR as a job or report records it. */
export const prDetails = {
  pr: pullRequest,
  title: 'Bind the Node inspector to localhost',
  author: 'octocat'
}

export const reviewTimes = {
  startedAt: '2026-12-16T10:00:00.000Z',
  finishedAt: '2026-12-16T10:06:00.000Z'
}

export const repoPaths = new Map([
  [frontendRepo, frontendPath],
  [backendRepo, backendPath]
])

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
  comment: 'Put the node: imports first, as the other files do.',
  startLine: null
}

/**
 * A suggestion a rule clearly covers, so the agent may post it.
 * @type {import('../src/types.js').Finding}
 */
export const ruleSuggestion = {
  ...suggestionFinding,
  rule: 'tests.md > Test readability',
  ruleStatus: 'covered',
  inDoubt: false
}

/** @type {import('../src/types.js').ReviewResult} */
export const review = {
  summary: 'One logging problem to fix before merge.',
  report:
    '### src/server/quote/controller.js\n\n**Blockers**\n- Line 12: string passed to logger.error',
  findings: [blockerFinding, suggestionFinding]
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

/** Another PR in the same repo, as insights refer to it. */
export const otherPrRef = prRefOf({
  ...pullRequest,
  number: pullRequest.number + 1
})

/** A branch reviewed while coding, as insights refer to it. */
export const branchRef = `${pullRequest.repo}@NRF2-123-quote-email`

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

/**
 * The error Slack's client throws for a missing scope.
 * @returns {Error & { data: { error: string } }} The error
 */
export const slackScopeError = () =>
  Object.assign(new Error('An API error occurred'), {
    data: { error: 'missing_scope' }
  })

/** The review page's settings as the bridge starts with none saved. */
export const allSettingsOff = {
  autoReview: false,
  autoAddress: false,
  harness: 'claude',
  ollamaModel: null
}

/** A commit pushed to a PR after the one it was reviewed at. */
export const pushedSha = 'b'.repeat(40)

/** The commit at the head of main, merged into a PR. */
export const mainSha = 'e'.repeat(40)

/** Someone else on the team, reviewing a PR. */
export const reviewerLogin = 'alice'

/** Their approval of a PR. */
export const approvedReview = {
  reviewer: reviewerLogin,
  kind: 'human',
  state: 'APPROVED',
  comments: 0
}

/** The journey tests' check run on a PR. */
export const journeyTestsCheck = 'Run Journey Tests'

/** The CI job that sends the code to SonarCloud. */
export const pullRequestChecks = 'Run Pull Request Checks'

/** A SonarCloud analysis that failed to run, and the CI job that sent it. */
export const failedAnalysis = {
  checkId: 157870151761,
  scanJobId: 157866597707
}
export const analysisFailed = 'SonarCloud: analysis failed'

/** A PR's checks with every one passed. */
export const passingChecks = { state: 'passing', failing: [], pending: [] }

/** A logger that says nothing, for code that logs as it goes. */
export const silentLogger = { info: () => {}, warn: () => {}, error: () => {} }

/**
 * A queue that holds work until the test runs it, as the bridge's queue
 * holds it behind reviews.
 * @returns {{ tasks: Array<() => Promise<void>>, enqueue: import('../src/types.js').Enqueue }} The work held, and how to queue more
 */
export const heldQueue = () => {
  const tasks = []
  return { tasks, enqueue: (task) => tasks.push(task) }
}

/** A rules analysis's ID, from when it was made. */
export const analysisId = '2026-12-16T10-30-00.000Z'

/** When that analysis's rule changes merged to main, later on the day of the review. */
export const rulesUpdate = {
  id: analysisId,
  at: '2026-12-16T14:00:00.000Z',
  day: reviewDate
}

/** The ID of an analysis that's no longer the latest. */
export const staleAnalysisId = '2026-12-01T09-00-00.000Z'

/** A rule renamed: what the analysis renames the blocker finding's rule to. */
export const renamedRule = `${rulesFile} > Logs`

/** @type {import('../src/rules-analysis.js').RulesAnalysis} */
export const savedAnalysis = {
  id: analysisId,
  generatedAt: '2026-12-16T10:30:00.000Z',
  reviews: 15,
  report: '# Themes',
  renames: [{ from: blockerFinding.rule, to: renamedRule }],
  snapshot: { date: reviewDate, reviews: 15 },
  appliedOn: null,
  changes: null
}

/** The Why section of a PR applying it. */
export const whySection = '## Why\n\n- Fixtures: 27 findings'
/** The nrf-library release its changes need, after the latest. */
export const releasedLibraryVersion = '5.3.0'
export const nextLibraryVersion = '5.4.0'

/**
 * @param {RegExp} reason - What the refusal should say
 * @returns {(error: Error) => boolean} Whether an error is a refusal saying it, so the page gets a 409, not a 500
 */
export const refusedWith = (reason) => (error) =>
  error instanceof AnalysisRefused && reason.test(error.message)

/** Other people who review or comment on PRs. */
export const otherReviewerLogin = 'bob'
export const thirdReviewerLogin = 'carol'
export const fourthReviewerLogin = 'dave'
/** Someone who can't push to the repo. */
export const strangerLogin = 'stranger'
export const botLogin = 'copilot[bot]'

/** A PR's branch. */
export const branchName = 'feature/nrf2-1'

/** When a comment was left, and when a PR was later refreshed. */
export const commentedAt = '2026-12-16T09:00:00Z'
export const refreshedAt = '2026-12-16T12:00:00Z'

/** The day before reviewDate. */
export const previousDay = '2026-12-15'

/** A PR check run that fails on lint and formatting. */
export const staticChecks = 'Run Static Checks'

/** The frontend's SonarCloud project, and a new issue in it. */
export const sonarProject = 'DEFRA_nrf-frontend'
export const sonarIssue = {
  key: 'AaJ_45p9',
  rule: 'javascript:S7776',
  severity: 'MINOR',
  type: 'CODE_SMELL',
  file: 'src/server/common/helpers/csrf.js',
  line: 15,
  message: '`NO_CRUMB_PATHS` should be a `Set`.'
}

/** The end of a failed job's log, as the fix is given it. */
export const failedLog = `[warn] ${sonarIssue.file}\n##[error]Process completed with exit code 1.`

/** A Slack user's ID. */
export const slackUserId = 'U1'

/** A file a merge conflicts on. */
export const conflictFile = 'a.js'

/** A comment asking a question. */
export const questionBody = 'Why?'

/** Text that isn't JSON. */
export const invalidJson = 'not json'

/** A PR description's Merge Danger section, for a change that can't be undone. */
export const riskyMergeDangerBody = `Adds a column.

## Merge Danger
**Reversible change:** no - the migration rewrites existing rows
**Blast Radius:** High - every quote

Depends-On: https://github.com/DEFRA/nrf-backend/pull/438`

/** What riskyMergeDangerBody says. */
export const riskyMergeDanger = {
  reversible: false,
  blastRadius: 'high',
  needsSignOff: true
}

/** A person's approval: the sign-off a risky PR waits for. */
export const signedOffReview = { ...approvedReview, signedOff: true }

/** An inline comment asking for the error to be logged properly. */
export const errorLoggingComment = 'Pass the error object to logger.error'

/** A person's approval with a short comment. */
export const approvalComment = 'Looks good'

/**
 * A review whose findings are a numbered list in its summary, with no inline
 * comments: three top-level findings, one with a numbered step under it.
 */
export const findingsSummaryBody = [
  'No blocking findings.',
  '',
  '**Major**',
  '',
  '1. **The levy is priced from an unverified id** (`app/orchestrator.py:340`)',
  '   1. Check it against the boundary first',
  '2. **One bad id breaks boundary checks** (`app/boundary/router.py:401`)',
  '',
  '**Minor**',
  '',
  '3. **Docs**',
  '',
  '- Deploy this first.'
].join('\n')

/** When a PR was opened on GitHub. */
export const prOpenedAt = '2026-12-14T09:30:00Z'

/** When a person's review with numbered findings was submitted. */
export const reviewSubmittedAt = '2026-12-15T10:00:00Z'

/** A person's review listing numbered findings in its summary, as github-reviews.js reads it. */
export const feedbackItem = ({
  id = 'R1',
  reviewer = reviewerLogin,
  findings = [1, 2, 3],
  status = 'open'
} = {}) => ({
  id,
  kind: 'review',
  reviewer,
  submittedAt: reviewSubmittedAt,
  body: findingsSummaryBody,
  findings,
  status
})

/** The end of a journey test job's log where Depends-On had two PRs from one repo. */
export const secondForkLog = [
  'writing depends-on.json: {"change_url":"https://github.com/DEFRA/nrf-backend/pull/447"}',
  'error: remote fork already exists.',
  'Command failed with exit code 768',
  '##[error]stage 2 or 3 failed',
  '##[error]Process completed with exit code 1.'
].join('\n')

/** The end of a journey test job's log where a Depends-On PR didn't merge with its main. */
export const unmergedDependencyLog = [
  '+ cd nrf-frontend && git fetch origin --no-depth main:origin_main',
  ' * [new branch]      main       -> origin_main',
  '+ cd nrf-frontend && git merge origin_main --no-edit',
  'Command failed with exit code 256',
  '##[error]stage 2 or 3 failed'
].join('\n')

/** When a PR's checks finished. */
export const checksCompletedAt = '2026-12-18T21:05:02Z'

/** When a PR's head commit was made: after its checks finished. */
export const headCommittedAt = '2026-12-18T21:07:43Z'

/**
 * @param {string} login - A GitHub login
 * @returns {import('../src/github-batch.js').GraphqlAuthor} The person, as GraphQL returns an author
 */
export const person = (login) => ({ login, __typename: 'User' })

/** What a person asks in a PR comment. */
export const libraryQuestion = 'is this available from nrf-library?'

/** The diff a line comment is on. */
export const diffHunk = '+const a = 1'

const lineCommentNumber = 255
/** The finding ID a comment on a line gets, from its number. */
export const lineCommentId = '1ff'

/**
 * @param {{ body?: string, login?: string, id?: number, review?: string }} left - What it says, who left it, its number, and its review's summary
 * @returns {import('../src/human-reviews.js').CommentNode} A comment as GitHub returns it
 */
export const commentNode = ({
  body = libraryQuestion,
  login = otherReviewerLogin,
  id = lineCommentNumber,
  review = ''
} = {}) => ({
  databaseId: id,
  author: person(login),
  body,
  createdAt: commentedAt,
  diffHunk,
  pullRequestReview: { body: review }
})

/**
 * @param {{ threads?: import('../src/human-reviews.js').CommentNode[][], reviews?: import('../src/human-reviews.js').CommentNode[], conversation?: import('../src/human-reviews.js').CommentNode[] }} comments - Each thread's comments, the review summaries, and the conversation
 * @returns {import('../src/human-reviews.js').CommentedPullRequest} A PR with them, as GitHub returns it
 */
export const prNode = ({ threads = [], reviews = [], conversation = [] }) => ({
  author: person(prDetails.author),
  headRefOid: headSha,
  additions: 3,
  deletions: 1,
  reviewThreads: {
    nodes: threads.map((nodes) => ({
      isResolved: true,
      isOutdated: true,
      path: blockerFinding.file,
      line: null,
      originalLine: blockerFinding.line,
      comments: { nodes }
    }))
  },
  reviews: { nodes: reviews },
  comments: { nodes: conversation }
})

/** Why a run of a coding agent failed, as the agent says. */
export const ranOutOfTurns = 'Ran out of turns'
export const notLoggedIn = 'Not logged in'
export const modelNotOnPlan = 'That model is not available on your plan.'
export const onChatGptPlan = 'Logged in using ChatGPT'
export const codexOnApiKey = 'API key configured - sk-***'
export const onClaudePlan = '{"loggedIn": true, "authMethod": "claude.ai"}'
