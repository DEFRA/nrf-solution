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
  const reviewsPerRun = 30

  it('is due once there have been enough PR reviews since the last run', () => {
    const status = rulesRunStatus({ lastRun, reviewsSince: 30, reviewsPerRun })

    assert.equal(status.due, true)
    assert.equal(status.reviewsSince, 30)
    assert.match(
      status.message,
      /time to analyse them for rule changes, on the Improve rules page or with `npm run update-rules` in `.ai\/pr-review`/
    )
  })

  it('says how many more PR reviews to wait for', () => {
    const status = rulesRunStatus({ lastRun, reviewsSince: 21, reviewsPerRun })

    assert.equal(status.due, false)
    assert.match(status.message, /analyse after 9 more, /)
  })

  it('counts every PR review before the first run', () => {
    const status = rulesRunStatus({
      lastRun: null,
      reviewsSince: 30,
      reviewsPerRun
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
