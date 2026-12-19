import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { summariseInsights } from '../src/insights.js'
import { collatePatterns } from '../src/patterns.js'
import {
  prReviewsSince,
  rulesRunSnapshot,
  rulesRunStatus
} from '../src/rules-run.js'
import {
  blockerFinding,
  branchRef,
  loggedReview,
  logsOf,
  nextDay,
  reviewDate
} from './fixtures.js'

const date = reviewDate

describe('rulesRunStatus', () => {
  const lastRun = { date: '2026-12-01', reviews: 10 }
  const limits = { reviewsPerRun: 15, daysPerRun: 14 }

  it('is due once there have been enough reviews and enough days since the last run', () => {
    const status = rulesRunStatus({
      lastRun,
      reviewsSince: 15,
      now: new Date(2026, 11, 16),
      ...limits
    })

    assert.equal(status.due, true)
    assert.equal(status.reviewsSince, 15)
    assert.equal(status.daysSince, 15)
    assert.match(
      status.message,
      /time to analyse the findings for rule changes, on the Improve rules page or with `npm run update-rules` in `.ai\/pr-review`/
    )
  })

  it('says how many more reviews and days to wait', () => {
    const status = rulesRunStatus({
      lastRun,
      reviewsSince: 10,
      now: new Date(2026, 11, 10),
      ...limits
    })

    assert.equal(status.due, false)
    assert.match(status.message, /after 5 more reviews and 5 more days\.$/)
  })

  it('only waits for reviews before the first run', () => {
    const status = rulesRunStatus({
      lastRun: null,
      reviewsSince: 15,
      now: new Date(2026, 11, 16),
      ...limits
    })

    assert.equal(status.due, true)
    assert.equal(status.lastRunDate, null)
  })
})

describe('prReviewsSince', () => {
  const { reviews } = logsOf([
    loggedReview({ findings: [] }),
    loggedReview({ findings: [], date: nextDay }),
    loggedReview({ findings: [], date: nextDay, source: 'recheck' }),
    loggedReview({
      findings: [],
      date: nextDay,
      ref: branchRef,
      stage: 'coding',
      source: 'skill'
    })
  ])

  it('counts PR reviews after the day of the last run, but not follow-up checks or reviews while coding', () => {
    assert.equal(prReviewsSince({ reviews, lastRun: { date: reviewDate } }), 1)
  })

  it('counts every PR review before the first run', () => {
    assert.equal(prReviewsSince({ reviews, lastRun: null }), 2)
  })
})

describe('rulesRunSnapshot', () => {
  it("keeps the totals, outcomes and each pattern's size, for the next run to compare with", async () => {
    const patterns = collatePatterns(
      loggedReview({ findings: [blockerFinding] })
    )
    const outcomes = summariseInsights({ findings: [], outcomes: [] })

    const snapshot = rulesRunSnapshot({ patterns, outcomes, date })

    assert.deepEqual(snapshot, {
      date,
      reviews: 1,
      totals: patterns.totals,
      patterns: [
        {
          category: blockerFinding.category,
          rule: blockerFinding.rule,
          ruleStatus: blockerFinding.ruleStatus,
          count: 1,
          prs: 1
        }
      ],
      outcomes
    })
  })
})
