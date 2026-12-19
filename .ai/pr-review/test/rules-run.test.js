import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { summariseInsights } from '../src/insights.js'
import { collatePatterns } from '../src/patterns.js'
import {
  prsReviewedSince,
  rulesRunSnapshot,
  rulesRunStatus
} from '../src/rules-run.js'
import {
  blockerFinding,
  branchRef,
  loggedReview,
  logsOf,
  nextDay,
  otherPrRef,
  reviewDate
} from './fixtures.js'

const date = reviewDate

describe('rulesRunStatus', () => {
  const lastRun = { date: '2026-12-01', reviews: 10 }
  const prsPerRun = 30

  it('is due once enough different PRs have been reviewed since the last run', () => {
    const status = rulesRunStatus({ lastRun, prsSince: 30, prsPerRun })

    assert.equal(status.due, true)
    assert.equal(status.prsSince, 30)
    assert.match(
      status.message,
      /time to analyse them for rule changes, on the Improve rules page or with `npm run update-rules` in `.ai\/pr-review`/
    )
  })

  it('says how many more PRs to wait for', () => {
    const status = rulesRunStatus({ lastRun, prsSince: 21, prsPerRun })

    assert.equal(status.due, false)
    assert.match(status.message, /analyse after 9 more PRs, /)
  })

  it('counts every PR reviewed before the first run', () => {
    const status = rulesRunStatus({
      lastRun: null,
      prsSince: 30,
      prsPerRun
    })

    assert.equal(status.due, true)
    assert.equal(status.lastRunDate, null)
  })
})

describe('prsReviewedSince', () => {
  const { reviews } = logsOf([
    loggedReview({ findings: [] }),
    loggedReview({ findings: [], date: nextDay }),
    loggedReview({ findings: [], date: nextDay, ref: otherPrRef }),
    loggedReview({ findings: [], date: nextDay, source: 'recheck' }),
    loggedReview({
      findings: [],
      date: nextDay,
      ref: branchRef,
      stage: 'coding',
      source: 'skill'
    })
  ])

  it('counts the PRs reviewed after the day of the last run, but not follow-up checks or reviews while coding', () => {
    assert.equal(
      prsReviewedSince({ reviews, lastRun: { date: reviewDate } }),
      2
    )
    assert.equal(prsReviewedSince({ reviews, lastRun: { date: nextDay } }), 0)
  })

  it('counts each PR once, however often it was reviewed, before the first run too', () => {
    assert.equal(prsReviewedSince({ reviews, lastRun: null }), 2)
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
