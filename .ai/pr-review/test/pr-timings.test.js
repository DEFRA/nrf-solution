import assert from 'node:assert/strict'
import { describe, it, mock } from 'node:test'

import {
  createPullRequestTimings,
  PointsLow,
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
  author = person('author')
} = {}) => ({
  createdAt: openedAt,
  mergedAt,
  isDraft,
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
      openedAt: hoursAgo(10),
      readyAt: hoursAgo(10),
      firstReviewAt: hoursAgo(4),
      approvedAt: hoursAgo(2),
      mergedAt: hoursAgo(1)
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
    openedAt = hoursAgo(10),
    readyAt = openedAt,
    firstReviewAt = null,
    approvedAt = null,
    mergedAt = null
  }) => ({ openedAt, readyAt, firstReviewAt, approvedAt, mergedAt })

  it('gives the median of each step in the week it ended, and over the 6 months', () => {
    const summary = summariseTimings({
      period: 'sixMonths',
      now,
      timings: [
        timing({
          firstReviewAt: hoursAgo(8),
          approvedAt: hoursAgo(6),
          mergedAt: hoursAgo(5)
        }),
        timing({
          openedAt: hoursAgo(11),
          firstReviewAt: hoursAgo(7),
          approvedAt: hoursAgo(7),
          mergedAt: hoursAgo(1)
        })
      ]
    })

    assert.equal(summary.from, '2026-06-23')
    assert.deepEqual(summary.points.at(-1), {
      date: '2026-12-21',
      metrics: {
        firstReview: { count: 2, medianHours: 3 },
        approval: { count: 2, medianHours: 4 },
        open: { count: 2, medianHours: 7.5 }
      }
    })
    assert.deepEqual(summary.points.at(-2).metrics.open, {
      count: 0,
      medianHours: null
    })
    assert.deepEqual(summary.summary.open, {
      count: 2,
      medianHours: 7.5,
      slowestHours: 9.5
    })
  })

  it('counts a review before the PR was ready as no wait', () => {
    const { summary } = summariseTimings({
      period: 'sixMonths',
      now,
      timings: [timing({ readyAt: hoursAgo(2), firstReviewAt: hoursAgo(4) })]
    })

    assert.equal(summary.firstReview.medianHours, 0)
  })

  it("leaves out steps that ended before the period, and a draft's reviews", () => {
    const { summary } = summariseTimings({
      period: 'sixMonths',
      now,
      timings: [
        timing({
          openedAt: hoursAgo(24 * 200),
          firstReviewAt: hoursAgo(24 * 190),
          mergedAt: hoursAgo(1)
        }),
        timing({ readyAt: null, firstReviewAt: hoursAgo(1) })
      ]
    })

    assert.equal(summary.firstReview.count, 0)
    assert.equal(summary.open.count, 1)
  })

  it('gives a point for each week of the last 6 months, from the Monday of the first', () => {
    const { points } = summariseTimings({
      period: 'sixMonths',
      now,
      timings: []
    })

    assert.equal(points.length, 27)
    assert.equal(points[0].date, '2026-06-22')
    assert.equal(points.at(-1).date, '2026-12-21')
  })

  it('gives a point for each day of the last month', () => {
    const { bucket, from, points } = summariseTimings({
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
      period: 'month',
      now,
      timings: [
        timing({ openedAt: hoursAgo(30), firstReviewAt: hoursAgo(26) }),
        timing({ openedAt: hoursAgo(4), firstReviewAt: hoursAgo(2) })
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
      run: gh,
      now: () => now
    })()

    assert.deepEqual(timings.repos, ['nrf-library'])
    assert.equal(timings.periods.sixMonths.summary.open.count, 1)
    assert.equal(timings.periods.month.summary.open.count, 1)
    const searched = gh.mock.calls[1].arguments[0].args.at(-1)
    assert.match(searched, /repo:DEFRA\/nrf-library updated:>=2026-06-22/)
  })

  it("keeps a period's timings for a while, rather than asking GitHub again", async () => {
    const gh = fakeGh()
    const read = createPullRequestTimings({
      owner: 'DEFRA',
      run: gh,
      now: () => now
    })

    await read()
    await read()

    assert.equal(gh.mock.callCount(), 2)
  })

  it('asks GitHub again after a failed read', async () => {
    const gh = fakeGh()
    gh.mock.mockImplementationOnce(async () => {
      throw new Error('gh: rate limited')
    })
    const read = createPullRequestTimings({
      owner: 'DEFRA',
      run: gh,
      now: () => now
    })

    await assert.rejects(read(), /rate limited/)
    const timings = await read()

    assert.deepEqual(timings.repos, ['nrf-library'])
  })

  it("doesn't read GitHub while its query points are low", async () => {
    const gh = fakeGh()
    const read = createPullRequestTimings({
      owner: 'DEFRA',
      pointsLow: () => hoursAgo(-1),
      run: gh,
      now: () => now
    })

    await assert.rejects(read(), PointsLow)
    assert.equal(gh.mock.callCount(), 0)
  })
})
