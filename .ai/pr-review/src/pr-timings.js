import { AGENT_MARK } from './github-reviews.js'
import { localDateOf } from './insights.js'
import { run as runCommand } from './run.js'

const HOUR_MS = 60 * 60 * 1000
const DAY_MS = 24 * HOUR_MS

/**
 * The periods the PR timings page shows, and what each point counts. Both
 * are worked out from one read of the longest.
 */
export const TIMING_PERIODS = {
  threeMonths: { days: 91, bucket: 'week' },
  month: { days: 30, bucket: 'day' }
}

/** How far back the timings are read from GitHub: the longest period. */
const READ_DAYS = Math.max(
  ...Object.values(TIMING_PERIODS).map(({ days }) => days)
)

/**
 * How long the timings are kept before they're read from GitHub again.
 * Reading 3 months takes about 20 searches of a point or so each, which
 * share GitHub's hourly query points with the bridge's checks.
 */
export const TIMINGS_FRESH_MS = 60 * 60 * 1000

/** Searches run at once: few, to stay well inside GitHub's per-minute limit. */
const PARALLEL_SEARCHES = 2

/**
 * Why no timings can be given yet, without reading GitHub: the bridge is
 * still starting, GitHub's query points are low, or a read failed a moment
 * ago.
 */
export class TimingsWaiting extends Error {}

/** How long after a failed read the next may start, so a failing read isn't repeated on every call. */
const RETRY_MS = 10 * 60 * 1000

/** Review states that are a review, not a pending draft or a dismissed one. */
const REVIEW_STATES = new Set(['APPROVED', 'CHANGES_REQUESTED', 'COMMENTED'])

const REPOS_QUERY = `query($q: String!) {
  search(type: REPOSITORY, query: $q, first: 100) { nodes { ... on Repository { name } } }
}`

const PULL_REQUESTS_QUERY = `query($q: String!, $after: String) {
  search(type: ISSUE, query: $q, first: 100, after: $after) {
    pageInfo { hasNextPage endCursor }
    nodes {
      ... on PullRequest {
        createdAt mergedAt isDraft
        author { login __typename }
        timelineItems(itemTypes: [READY_FOR_REVIEW_EVENT], first: 1) { nodes { ... on ReadyForReviewEvent { createdAt } } }
        reviews(first: 100) { nodes { author { login __typename } state submittedAt body } }
      }
    }
  }
}`

/**
 * @typedef {{ count: number, medianHours: number | null }} MedianTime - How many PRs a step was measured on, and their median, in hours to 1 place
 */

/**
 * A PR as PULL_REQUESTS_QUERY reads it.
 * @typedef {object} PullRequestNode
 * @property {string} createdAt - When it was opened (ISO)
 * @property {string | null} mergedAt - When it was merged (ISO)
 * @property {boolean} isDraft - Whether it's a draft now
 * @property {import('./github-batch.js').GraphqlAuthor} author - Who opened it
 * @property {{ nodes: Array<{ createdAt?: string }> }} timelineItems - When it was first marked ready for review
 * @property {{ nodes: Array<{ author: import('./github-batch.js').GraphqlAuthor, state: string, submittedAt: string | null, body: string }> }} reviews - Its first 100 reviews: AI reviewers' replies in threads count as reviews, so a busy PR can have dozens
 */

/**
 * When a PR became ready for review, was first reviewed and approved by a
 * person other than its author, and was merged. Bots' and AI reviewers'
 * reviews don't count.
 * @typedef {object} PullRequestTiming
 * @property {string} openedAt - When it was opened (ISO)
 * @property {string | null} readyAt - When it was first ready for review: when it was opened unless it started as a draft, or null if it's still one
 * @property {string | null} firstReviewAt - Its first review by a person (ISO)
 * @property {string | null} approvedAt - Its first approval by a person (ISO)
 * @property {string | null} mergedAt - When it was merged (ISO)
 */

/**
 * @typedef {'firstReview' | 'approval' | 'open'} TimingMetric - Ready for review to first review, ready for review to approval, or opened to merged
 */

/**
 * @typedef {object} TimingPoint
 * @property {string} date - The day, or the Monday of the week (YYYY-MM-DD)
 * @property {Record<TimingMetric, MedianTime>} metrics - Each step's median
 */

/**
 * @typedef {object} PeriodTimings
 * @property {'day' | 'week'} bucket - What each point counts
 * @property {string} from - The first day counted (YYYY-MM-DD)
 * @property {TimingPoint[]} points - One per day or week in the period, oldest first, including ones with nothing measured
 * @property {Record<TimingMetric, MedianTime & { slowestHours: number | null }>} summary - Over the whole period: each step's median, and the slowest tenth's threshold (90th percentile)
 */

/**
 * @typedef {object} PullRequestTimings
 * @property {Record<keyof typeof TIMING_PERIODS, PeriodTimings>} periods - Each period's timings
 * @property {string[]} repos - The repos read
 */

/**
 * @param {import('./github-batch.js').GraphqlAuthor} author - Who wrote something
 * @returns {boolean} Whether a person did, not a bot
 */
const isPerson = (author) => Boolean(author) && author.__typename !== 'Bot'

/**
 * The reviews by people other than a PR's author, oldest first. An AI
 * reviewer posts from a person's account, so a review starting with 🤖 is
 * left out, and so is a review with no text from an account that has posted
 * one: that's its replies in threads. Reading each review's comments would
 * tell for sure, but costs GitHub about 15 times the query points.
 * @param {{ reviews: PullRequestNode['reviews']['nodes'], author: string | undefined }} pr - The PR's reviews, and who opened it
 * @returns {PullRequestNode['reviews']['nodes']} The reviews by people
 */
const peopleReviews = ({ reviews, author }) => {
  const sorted = reviews
    .filter(
      (review) =>
        isPerson(review.author) &&
        review.author.login !== author &&
        review.submittedAt &&
        REVIEW_STATES.has(review.state)
    )
    .toSorted((a, b) => Date.parse(a.submittedAt) - Date.parse(b.submittedAt))
  const agents = new Set()
  return sorted.filter(({ author: { login }, body }) => {
    if (body.startsWith(AGENT_MARK)) agents.add(login)
    return (
      !agents.has(login) ||
      (Boolean(body.trim()) && !body.startsWith(AGENT_MARK))
    )
  })
}

/**
 * @param {PullRequestNode} node - A PR as GitHub returns it
 * @returns {PullRequestTiming} When each step happened
 */
export function toTiming(node) {
  const reviews = peopleReviews({
    reviews: node.reviews.nodes,
    author: node.author?.login
  })
  const readyEvent = node.timelineItems.nodes[0]?.createdAt
  return {
    openedAt: node.createdAt,
    readyAt: readyEvent ?? (node.isDraft ? null : node.createdAt),
    firstReviewAt: reviews[0]?.submittedAt ?? null,
    approvedAt:
      reviews.find(({ state }) => state === 'APPROVED')?.submittedAt ?? null,
    mergedAt: node.mergedAt
  }
}

/**
 * Each metric's measurement for a PR: when it ended, and how long it took.
 * A review before the PR was ready counts as no wait.
 * @param {PullRequestTiming} timing - A PR's timing
 * @returns {Array<{ metric: TimingMetric, endedAt: string, hours: number }>} What could be measured
 */
const measurementsOf = ({
  openedAt,
  readyAt,
  firstReviewAt,
  approvedAt,
  mergedAt
}) => {
  const span = ({ start, end }) =>
    Math.max(0, Date.parse(end) - Date.parse(start)) / HOUR_MS
  return [
    readyAt &&
      firstReviewAt && {
        metric: 'firstReview',
        endedAt: firstReviewAt,
        hours: span({ start: readyAt, end: firstReviewAt })
      },
    readyAt &&
      approvedAt && {
        metric: 'approval',
        endedAt: approvedAt,
        hours: span({ start: readyAt, end: approvedAt })
      },
    mergedAt && {
      metric: 'open',
      endedAt: mergedAt,
      hours: span({ start: openedAt, end: mergedAt })
    }
  ].filter(Boolean)
}

/**
 * @param {{ sorted: number[], share: number }} quantile - Values, smallest first, and the share below the one wanted
 * @returns {number | null} The value, interpolated, to 1 place; null if there are none
 */
const quantileOf = ({ sorted, share }) => {
  if (!sorted.length) return null
  const position = (sorted.length - 1) * share
  const below = Math.floor(position)
  const above = Math.ceil(position)
  const value =
    sorted[below] + (sorted[above] - sorted[below]) * (position - below)
  return Math.round(value * 10) / 10
}

/**
 * @param {Date} date - A local day
 * @returns {Date} The Monday of its week, at local midnight
 */
const mondayOf = (date) => {
  const monday = new Date(date.getFullYear(), date.getMonth(), date.getDate())
  monday.setDate(monday.getDate() - ((monday.getDay() + 6) % 7))
  return monday
}

/**
 * Every day or week from a day's to now's, in local time.
 * @param {{ from: Date, now: Date, bucket: 'day' | 'week' }} span - The first day, now, and what each counts
 * @returns {string[]} Each one's first day (YYYY-MM-DD), oldest first
 */
const bucketsOf = ({ from, now, bucket }) => {
  const step = bucket === 'week' ? 7 : 1
  const startOf = (date) =>
    bucket === 'week'
      ? mondayOf(date)
      : new Date(date.getFullYear(), date.getMonth(), date.getDate())
  const first = startOf(from)
  // Rounded, as a clock change makes a day an hour short or long.
  const days = Math.round((startOf(now).getTime() - first.getTime()) / DAY_MS)
  return Array.from({ length: days / step + 1 }, (_, index) =>
    localDateOf(
      new Date(
        first.getFullYear(),
        first.getMonth(),
        first.getDate() + index * step
      )
    )
  )
}

/** The steps measured, in the order the page shows them. */
const METRICS = /** @type {TimingMetric[]} */ ([
  'firstReview',
  'approval',
  'open'
])

/**
 * @template T
 * @param {(metric: TimingMetric) => T} figure - Works out a step's figure
 * @returns {Record<TimingMetric, T>} Each step's figure
 */
const perMetric = (figure) =>
  /** @type {Record<TimingMetric, T>} */ (
    Object.fromEntries(METRICS.map((metric) => [metric, figure(metric)]))
  )

/**
 * @param {{ measured: Array<{ metric: TimingMetric, hours: number }>, metric: TimingMetric }} measurements - Some measurements, and the step wanted
 * @returns {number[]} That step's hours, smallest first
 */
const hoursOf = ({ measured, metric }) =>
  measured
    .filter((item) => item.metric === metric)
    .map(({ hours }) => hours)
    .toSorted((a, b) => a - b)

/**
 * How long PRs waited for their first review and approval, and how long
 * they were open, by day or week over a period. Each measurement counts on
 * the day it ended: a first review on the day it was given, time open on the
 * day the PR merged. PRs closed without merging only count for their reviews.
 * @param {{ timings: PullRequestTiming[], now: Date, period: keyof typeof TIMING_PERIODS }} input - Every PR's timing, now, and the period
 * @returns {PeriodTimings} The period's timings
 */
export function summariseTimings({ timings, now, period }) {
  const { days, bucket } = TIMING_PERIODS[period]
  const from = new Date(now.getFullYear(), now.getMonth(), now.getDate())
  from.setDate(from.getDate() - (days - 1))
  const measured = timings
    .flatMap(measurementsOf)
    .filter(({ endedAt }) => Date.parse(endedAt) >= from.getTime())
  const bucketOf = (iso) =>
    localDateOf(bucket === 'week' ? mondayOf(new Date(iso)) : new Date(iso))
  const byBucket = Map.groupBy(measured, ({ endedAt }) => bucketOf(endedAt))
  const points = bucketsOf({ from, now, bucket }).map((date) => ({
    date,
    metrics: perMetric((metric) => {
      const sorted = hoursOf({ measured: byBucket.get(date) ?? [], metric })
      return {
        count: sorted.length,
        medianHours: quantileOf({ sorted, share: 0.5 })
      }
    })
  }))
  const summary = perMetric((metric) => {
    const sorted = hoursOf({ measured, metric })
    return {
      count: sorted.length,
      medianHours: quantileOf({ sorted, share: 0.5 }),
      slowestHours: quantileOf({ sorted, share: 0.9 })
    }
  })
  return { bucket, from: localDateOf(from), points, summary }
}

/**
 * Runs a GraphQL query with gh.
 * @param {{ query: string, variables: Record<string, string>, run: typeof runCommand }} request - The query, its variables, and how to run gh
 * @returns {Promise<any>} The answer's data
 */
async function graphql({ query, variables, run }) {
  const args = ['api', 'graphql', '-f', `query=${query}`]
  for (const [name, value] of Object.entries(variables)) {
    args.push('-f', `${name}=${value}`)
  }
  const { data } = JSON.parse(await run({ command: 'gh', args }))
  return data
}

/**
 * @param {{ owner: string, run: typeof runCommand }} lookup - The owner, and how to run gh
 * @returns {Promise<string[]>} Its nrf-* repos, by name
 */
async function nrfRepos({ owner, run }) {
  const data = await graphql({
    query: REPOS_QUERY,
    variables: { q: `org:${owner} nrf- in:name` },
    run
  })
  return data.search.nodes
    .map(({ name }) => name)
    .filter((name) => name.startsWith('nrf-'))
    .toSorted()
}

/**
 * Every PR in a repo updated since a day, other than Dependabot's.
 * @param {{ owner: string, repo: string, since: string, run: typeof runCommand }} lookup - The repo's owner and name, the first day (YYYY-MM-DD), and how to run gh
 * @returns {Promise<PullRequestNode[]>} The PRs
 */
async function updatedPullRequests({ owner, repo, since, run }) {
  const found = []
  let after
  do {
    const data = await graphql({
      query: PULL_REQUESTS_QUERY,
      variables: {
        q: `is:pr repo:${owner}/${repo} updated:>=${since} -author:app/dependabot`,
        ...(after && { after })
      },
      run
    })
    found.push(...data.search.nodes)
    after = data.search.pageInfo.hasNextPage
      ? data.search.pageInfo.endCursor
      : undefined
  } while (after)
  return found
}

/**
 * Reads how long PRs in the owner's nrf-* repos took from GitHub. Once
 * read, the timings are given straight away, and read again in the
 * background once they're TIMINGS_FRESH_MS old, unless GitHub's points are
 * low, so only the first read is waited for.
 * @param {{ owner: string, isStarted?: () => boolean, pointsLow?: () => string | undefined, logger?: Pick<import('./types.js').Logger, 'warn'>, run?: typeof runCommand, now?: () => Date }} options - The repos' owner, whether the bridge has finished starting (no read starts before, so it doesn't add to startup's own GitHub calls), when GitHub's points reset if they're low (otherwise undefined), where to say a read in the background failed, how to run gh, and the clock
 * @returns {() => Promise<PullRequestTimings>} Gives the timings; fails with TimingsWaiting if none have been read and none can be yet, or with why a read just failed
 */
export function createPullRequestTimings({
  owner,
  isStarted = () => true,
  pointsLow = () => undefined,
  logger = console,
  run = runCommand,
  now = () => new Date()
}) {
  // The last timings read, and when; the read under way, if one is; and
  // when the last read failed, if it did.
  let latest
  let reading
  let failedAt

  const read = async () => {
    const today = now()
    const since = new Date(today.getTime() - READ_DAYS * DAY_MS)
    const repos = await nrfRepos({ owner, run })
    const nodes = []
    for (let start = 0; start < repos.length; start += PARALLEL_SEARCHES) {
      const pages = await Promise.all(
        repos.slice(start, start + PARALLEL_SEARCHES).map((repo) =>
          updatedPullRequests({
            owner,
            repo,
            since: localDateOf(since),
            run
          })
        )
      )
      nodes.push(...pages.flat())
    }
    const timings = nodes.filter((node) => isPerson(node.author)).map(toTiming)
    const periods = Object.fromEntries(
      Object.keys(TIMING_PERIODS).map((period) => [
        period,
        summariseTimings({ timings, now: today, period })
      ])
    )
    return { periods, repos }
  }

  const readAgain = () => {
    const at = now().getTime()
    reading = read().then(
      (timings) => {
        latest = { at, timings }
        failedAt = undefined
        return timings
      },
      (error) => {
        failedAt = now().getTime()
        // Nothing waits for a read in the background to say it failed.
        if (latest) {
          logger.warn(`Couldn't read PR timings from GitHub: ${error.message}`)
        }
        throw error
      }
    )
    reading
      .finally(() => {
        reading = undefined
      })
      .catch(() => {})
    return reading
  }

  const clockTime = (time) =>
    new Date(time).toLocaleTimeString('en-GB', {
      hour: '2-digit',
      minute: '2-digit'
    })

  /**
   * @returns {string | undefined} Why a read can't start now, if it can't
   */
  const whyWaiting = () => {
    if (!isStarted()) {
      return 'The bridge is still starting. PR timings are read from GitHub once it has: reload in a minute.'
    }
    const resetAt = pointsLow()
    if (resetAt) {
      return `GitHub's query points are low, so the bridge is saving them for its checks. Try again after ${clockTime(resetAt)}.`
    }
    if (failedAt && now().getTime() - failedAt < RETRY_MS) {
      return `Couldn't read the PRs from GitHub just now. Try again after ${clockTime(failedAt + RETRY_MS)}.`
    }
    return undefined
  }

  return () => {
    const isFresh = latest && now().getTime() - latest.at < TIMINGS_FRESH_MS
    if (!isFresh && !reading && !whyWaiting()) readAgain()
    if (latest) return Promise.resolve(latest.timings)
    if (reading) return reading
    return Promise.reject(new TimingsWaiting(whyWaiting()))
  }
}
