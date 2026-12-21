import assert from 'node:assert/strict'
import { describe, it, mock } from 'node:test'

import {
  createPullRequestTimings,
  TimingsWaiting,
  summariseTimings,
  toTiming
} from '../src/pr-timings.js'

const HOUR_MS = 60 * 60 * 1000

// Midday local time, so a few hours either way stays on the same day.
const now = new Date(2026, 11, 21, 12)

/**
 * @param {number} hours - Hours before now
 * @returns {string} That time (ISO)
 */
const hoursAgo = (hours) =>
  new Date(now.getTime() - hours * HOUR_MS).toISOString()

/** Every hour between two times, as the summary tests aren't about which count. */
const calendarHours = ({ start, end }) =>
  Math.max(0, Date.parse(end) - Date.parse(start)) / HOUR_MS

const noHolidays = async () => new Set()

const person = (login) => ({ login, __typename: 'User' })

const review = ({
  login = 'reviewer',
  state = 'COMMENTED',
  at,
  body = ''
}) => ({
  author: person(login),
  state,
  submittedAt: at,
  body
})

const pullRequest = ({
  openedAt = hoursAgo(10),
  mergedAt = null,
  isDraft = false,
  readyAt,
  reviews = [],
  author = person('author'),
  additions = 30,
  deletions = 12
} = {}) => ({
  createdAt: openedAt,
  mergedAt,
  isDraft,
  additions,
  deletions,
  author,
  timelineItems: { nodes: readyAt ? [{ createdAt: readyAt }] : [] },
  reviews: { nodes: reviews }
})

describe('toTiming', () => {
  it("takes a PR's first review and first approval by a person other than its author", () => {
    const timing = toTiming(
      pullRequest({
        mergedAt: hoursAgo(1),
        reviews: [
          review({ login: 'author', at: hoursAgo(9) }),
          review({ login: 'github-actions', at: hoursAgo(8) }),
          review({
            login: 'teammate',
            at: hoursAgo(6),
            body: '🤖 Review agent: 2 points'
          }),
          review({ login: 'teammate', at: hoursAgo(5) }),
          review({ state: 'APPROVED', at: hoursAgo(2) }),
          review({ state: 'CHANGES_REQUESTED', at: hoursAgo(4) })
        ].map((item, index) =>
          index === 1
            ? {
                ...item,
                author: { login: 'github-actions', __typename: 'Bot' }
              }
            : item
        )
      })
    )

    assert.deepEqual(timing, {
      readyAt: hoursAgo(10),
      firstReviewAt: hoursAgo(4),
      approvedAt: hoursAgo(2),
      mergedAt: hoursAgo(1),
      linesChanged: 42
    })
  })

  it('counts a review with text from an account whose AI reviewer posted earlier', () => {
    const timing = toTiming(
      pullRequest({
        reviews: [
          review({ at: hoursAgo(6), body: '🤖 Review agent: 2 points' }),
          review({ at: hoursAgo(5) }),
          review({ at: hoursAgo(3), body: 'Looks good to me' })
        ]
      })
    )

    assert.equal(timing.firstReviewAt, hoursAgo(3))
  })

  it('counts a PR opened as a draft as ready when it was marked ready for review', () => {
    assert.equal(
      toTiming(pullRequest({ readyAt: hoursAgo(3) })).readyAt,
      hoursAgo(3)
    )
  })

  it('gives no ready time for a PR that is still a draft', () => {
    assert.equal(toTiming(pullRequest({ isDraft: true })).readyAt, null)
  })
})

describe('summariseTimings', () => {
  const timing = ({
    readyAt = hoursAgo(10),
    firstReviewAt = null,
    approvedAt = null,
    mergedAt = null,
    linesChanged = 10
  }) => ({
    readyAt,
    firstReviewAt,
    approvedAt,
    mergedAt,
    linesChanged
  })

  it('gives the median of each step in the week it ended, and over the 3 months', () => {
    const summary = summariseTimings({
      hoursBetween: calendarHours,
      period: 'threeMonths',
      now,
      timings: [
        timing({
          firstReviewAt: hoursAgo(8),
          approvedAt: hoursAgo(6),
          mergedAt: hoursAgo(5)
        }),
        timing({
          readyAt: hoursAgo(11),
          firstReviewAt: hoursAgo(7),
          approvedAt: hoursAgo(7),
          mergedAt: hoursAgo(1)
        })
      ]
    })

    assert.equal(summary.from, '2026-09-22')
    assert.deepEqual(summary.points.at(-1), {
      date: '2026-12-21',
      metrics: {
        firstReview: { count: 2, medianHours: 3 },
        approval: { count: 2, medianHours: 4 },
        merge: { count: 2, medianHours: 7.5 }
      },
      merged: { count: 2, linesChanged: 20 }
    })
    assert.deepEqual(summary.points.at(-2).metrics.merge, {
      count: 0,
      medianHours: null
    })
    assert.deepEqual(summary.summary.merge, {
      count: 2,
      medianHours: 7.5,
      slowestHours: 9.5
    })
  })

  it('counts the PRs merged each week, and their lines changed, leaving out those merged before the period or not merged', () => {
    const { points, merged } = summariseTimings({
      hoursBetween: calendarHours,
      period: 'threeMonths',
      now,
      timings: [
        timing({ mergedAt: hoursAgo(1), linesChanged: 100 }),
        timing({ mergedAt: hoursAgo(2), linesChanged: 5 }),
        timing({ mergedAt: hoursAgo(24 * 3), linesChanged: 40 }),
        timing({ mergedAt: hoursAgo(24 * 200), linesChanged: 1000 }),
        timing({ linesChanged: 7 })
      ]
    })

    assert.deepEqual(points.at(-1).merged, { count: 2, linesChanged: 105 })
    assert.deepEqual(points.at(-2).merged, { count: 1, linesChanged: 40 })
    assert.deepEqual(points.at(-3).merged, { count: 0, linesChanged: 0 })
    assert.deepEqual(merged, { count: 3, linesChanged: 145 })
  })

  it('times the merge from when the PR was ready for review, not from when it was opened as a draft', () => {
    const { summary } = summariseTimings({
      hoursBetween: calendarHours,
      period: 'threeMonths',
      now,
      timings: [
        toTiming(
          pullRequest({
            openedAt: hoursAgo(48),
            readyAt: hoursAgo(6),
            mergedAt: hoursAgo(1)
          })
        )
      ]
    })

    assert.equal(summary.merge.medianHours, 5)
  })

  it('counts a review before the PR was ready as no wait', () => {
    const { summary } = summariseTimings({
      hoursBetween: calendarHours,
      period: 'threeMonths',
      now,
      timings: [timing({ readyAt: hoursAgo(2), firstReviewAt: hoursAgo(4) })]
    })

    assert.equal(summary.firstReview.medianHours, 0)
  })

  it("leaves out steps that ended before the period, and a draft's reviews", () => {
    const { summary } = summariseTimings({
      hoursBetween: calendarHours,
      period: 'threeMonths',
      now,
      timings: [
        timing({
          readyAt: hoursAgo(24 * 200),
          firstReviewAt: hoursAgo(24 * 190),
          mergedAt: hoursAgo(1)
        }),
        timing({ readyAt: null, firstReviewAt: hoursAgo(1) })
      ]
    })

    assert.equal(summary.firstReview.count, 0)
    assert.equal(summary.merge.count, 1)
  })

  it('gives a point for each week of the last 3 months, from the Monday of the first', () => {
    const { points } = summariseTimings({
      hoursBetween: calendarHours,
      period: 'threeMonths',
      now,
      timings: []
    })

    assert.equal(points.length, 14)
    assert.equal(points[0].date, '2026-09-21')
    assert.equal(points.at(-1).date, '2026-12-21')
  })

  it('gives a point for each week of the last 6 months, from the Monday of the first', () => {
    const { bucket, points } = summariseTimings({
      hoursBetween: calendarHours,
      period: 'sixMonths',
      now,
      timings: []
    })

    assert.equal(bucket, 'week')
    assert.equal(points.length, 27)
    assert.equal(points[0].date, '2026-06-22')
    assert.equal(points.at(-1).date, '2026-12-21')
  })

  it('gives a point for each day of the last month', () => {
    const { bucket, from, points } = summariseTimings({
      hoursBetween: calendarHours,
      period: 'month',
      now,
      timings: []
    })

    assert.equal(bucket, 'day')
    assert.equal(from, '2026-11-22')
    assert.equal(points.length, 30)
    assert.equal(points.at(-1).date, '2026-12-21')
  })
  it('counts each step on the day it ended, for the last month', () => {
    const { points } = summariseTimings({
      hoursBetween: calendarHours,
      period: 'month',
      now,
      timings: [
        timing({ readyAt: hoursAgo(30), firstReviewAt: hoursAgo(26) }),
        timing({ readyAt: hoursAgo(4), firstReviewAt: hoursAgo(2) })
      ]
    })

    assert.deepEqual(points.at(-2).metrics.firstReview, {
      count: 1,
      medianHours: 4
    })
    assert.deepEqual(points.at(-1).metrics.firstReview, {
      count: 1,
      medianHours: 2
    })
  })
})

describe('createPullRequestTimings', () => {
  const answer = (data) => JSON.stringify({ data })

  const fakeGh = () =>
    mock.fn(async ({ args }) => {
      const query = args.find((arg) => arg.startsWith('q=')).slice(2)
      if (query.includes('in:name')) {
        return answer({
          search: {
            nodes: [{ name: 'nrf-library' }, { name: 'other-nrf-tool' }]
          }
        })
      }
      return answer({
        search: {
          pageInfo: { hasNextPage: false, endCursor: null },
          nodes: [
            pullRequest({ mergedAt: hoursAgo(1) }),
            pullRequest({
              author: { login: 'renovate', __typename: 'Bot' },
              mergedAt: hoursAgo(1)
            })
          ]
        }
      })
    })

  it("reads PRs from the owner's nrf-* repos only, leaving out bots' PRs", async () => {
    const gh = fakeGh()

    const timings = await createPullRequestTimings({
      owner: 'DEFRA',
      readHolidays: noHolidays,
      run: gh,
      now: () => now
    })()

    assert.deepEqual(timings.repos, ['nrf-library'])
    assert.equal(timings.periods.threeMonths.summary.merge.count, 1)
    assert.equal(timings.periods.month.summary.merge.count, 1)
    const searched = gh.mock.calls[1].arguments[0].args.at(-1)
    assert.match(searched, /repo:DEFRA\/nrf-library updated:>=2026-06-22/)
  })

  it("keeps a period's timings for a while, rather than asking GitHub again", async () => {
    const gh = fakeGh()
    const read = createPullRequestTimings({
      owner: 'DEFRA',
      readHolidays: noHolidays,
      run: gh,
      now: () => now
    })

    await read()
    await read()

    assert.equal(gh.mock.callCount(), 2)
  })

  it('gives the last timings straight away once they are an hour old, reading them again in the background', async () => {
    const gh = fakeGh()
    let time = now
    const read = createPullRequestTimings({
      owner: 'DEFRA',
      readHolidays: noHolidays,
      run: gh,
      now: () => time
    })
    const first = await read()
    time = new Date(now.getTime() + 61 * 60 * 1000)

    const given = await read()
    await new Promise((resolve) => setImmediate(resolve))

    assert.equal(given, first)
    // Two calls for each read: the repos, then their PRs.
    assert.equal(gh.mock.callCount(), 4)
  })

  it('keeps the last timings, and says why, when reading them again fails', async () => {
    const gh = fakeGh()
    const logger = { warn: mock.fn() }
    let time = now
    const read = createPullRequestTimings({
      owner: 'DEFRA',
      readHolidays: noHolidays,
      logger,
      run: gh,
      now: () => time
    })
    const first = await read()
    gh.mock.mockImplementation(async () => {
      throw new Error('gh: rate limited')
    })
    time = new Date(now.getTime() + 61 * 60 * 1000)

    await read()
    await new Promise((resolve) => setImmediate(resolve))

    assert.equal(await read(), first)
    assert.match(logger.warn.mock.calls[0].arguments[0], /rate limited/)
  })

  it('waits 10 minutes after a failed read before asking GitHub again', async () => {
    const gh = fakeGh()
    gh.mock.mockImplementationOnce(async () => {
      throw new Error('gh: rate limited')
    })
    let time = now
    const read = createPullRequestTimings({
      owner: 'DEFRA',
      readHolidays: noHolidays,
      run: gh,
      now: () => time
    })

    await assert.rejects(read(), /rate limited/)
    await assert.rejects(read(), TimingsWaiting)
    time = new Date(now.getTime() + 10 * 60 * 1000)
    const timings = await read()

    assert.deepEqual(timings.repos, ['nrf-library'])
  })

  it('reads GitHub once for calls made while a read is under way', async () => {
    const gh = fakeGh()
    const read = createPullRequestTimings({
      owner: 'DEFRA',
      readHolidays: noHolidays,
      run: gh,
      now: () => now
    })

    const [first, second] = await Promise.all([read(), read()])

    assert.equal(first, second)
    assert.equal(gh.mock.callCount(), 2)
  })

  it("doesn't read GitHub until the bridge has started", async () => {
    const gh = fakeGh()
    const read = createPullRequestTimings({
      owner: 'DEFRA',
      readHolidays: noHolidays,
      isStarted: () => false,
      run: gh,
      now: () => now
    })

    await assert.rejects(read(), TimingsWaiting)
    assert.equal(gh.mock.callCount(), 0)
  })

  it('gives the last timings without reading GitHub again while its query points are low', async () => {
    const gh = fakeGh()
    let time = now
    const points = { resetAt: undefined }
    const read = createPullRequestTimings({
      owner: 'DEFRA',
      readHolidays: noHolidays,
      pointsLow: () => points.resetAt,
      run: gh,
      now: () => time
    })
    const first = await read()
    points.resetAt = hoursAgo(-1)
    time = new Date(now.getTime() + 61 * 60 * 1000)

    assert.equal(await read(), first)
    assert.equal(gh.mock.callCount(), 2)
  })

  it("doesn't read GitHub while its query points are low", async () => {
    const gh = fakeGh()
    const read = createPullRequestTimings({
      owner: 'DEFRA',
      readHolidays: noHolidays,
      pointsLow: () => hoursAgo(-1),
      run: gh,
      now: () => now
    })

    await assert.rejects(read(), TimingsWaiting)
    assert.equal(gh.mock.callCount(), 0)
  })
  it('counts times in working hours, leaving out bank holidays', async () => {
    // Opened at 17:00 on Thursday 24 Dec, merged at 10:00 on Tuesday 29 Dec:
    // past Christmas Day, the weekend and the Boxing Day holiday.
    const gh = mock.fn(async ({ args }) =>
      args.some((arg) => arg.includes('in:name'))
        ? answer({ search: { nodes: [{ name: 'nrf-library' }] } })
        : answer({
            search: {
              pageInfo: { hasNextPage: false, endCursor: null },
              nodes: [
                pullRequest({
                  openedAt: '2026-12-24T17:00:00Z',
                  mergedAt: '2026-12-29T10:00:00Z'
                })
              ]
            }
          })
    )

    const timings = await createPullRequestTimings({
      owner: 'DEFRA',
      readHolidays: async () => new Set(['2026-12-25', '2026-12-28']),
      run: gh,
      now: () => new Date('2026-12-29T12:00:00Z')
    })()

    assert.equal(timings.periods.month.summary.merge.medianHours, 1.5)
    assert.equal(timings.workingDayHours, 8.5)
  })

  it('reads the bank holidays once, not on every read', async () => {
    const readHolidays = mock.fn(async () => new Set())
    let time = now
    const read = createPullRequestTimings({
      owner: 'DEFRA',
      readHolidays,
      run: fakeGh(),
      now: () => time
    })
    await read()
    time = new Date(now.getTime() + 61 * 60 * 1000)

    await read()
    await new Promise((resolve) => setImmediate(resolve))

    assert.equal(readHolidays.mock.callCount(), 1)
  })

  it("leaves out weekends only, and says so, when GOV.UK's bank holidays can't be read", async () => {
    const logger = { warn: mock.fn() }

    const timings = await createPullRequestTimings({
      owner: 'DEFRA',
      readHolidays: async () => {
        throw new Error('HTTP 503')
      },
      logger,
      run: fakeGh(),
      now: () => now
    })()

    assert.equal(timings.periods.month.summary.merge.count, 1)
    assert.match(logger.warn.mock.calls[0].arguments[0], /bank holidays.*503/)
  })
})
