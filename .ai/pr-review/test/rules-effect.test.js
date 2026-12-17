import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { rulesEffect } from '../src/rules-effect.js'
import {
  blockerFinding,
  branchRef,
  loggedReview,
  logsOf,
  nextDay,
  previousDay,
  reviewDate,
  suggestionFinding
} from './fixtures.js'

const dayBefore = previousDay
const dayAfter = '2026-12-18'
const lintCategory = suggestionFinding.category
const lastRun = {
  date: reviewDate,
  targets: { rules: [blockerFinding.rule], categories: [lintCategory] }
}

describe('rulesEffect', () => {
  it('says nothing before any changes have been applied', () => {
    assert.equal(
      rulesEffect({ findings: [], reviews: [], lastRun: null }),
      null
    )
  })

  it('compares findings per PR review before the changes, counting their day, with those after, overall, by severity and for each target', () => {
    const { findings, reviews } = logsOf([
      loggedReview({
        findings: [blockerFinding, suggestionFinding],
        date: dayBefore
      }),
      loggedReview({ findings: [blockerFinding] }),
      loggedReview({ findings: [suggestionFinding], date: nextDay }),
      loggedReview({ findings: [], date: dayAfter }),
      loggedReview({
        source: 'recheck',
        findings: [blockerFinding],
        date: nextDay
      })
    ])

    const effect = rulesEffect({ findings, reviews, lastRun })

    assert.deepEqual(effect.pr, {
      before: {
        reviews: 2,
        findings: 3,
        perReview: 1.5,
        perReviewBySeverity: { blocker: 1, suggestion: 0.5, nit: 0 }
      },
      after: {
        reviews: 2,
        findings: 1,
        perReview: 0.5,
        perReviewBySeverity: { blocker: 0, suggestion: 0.5, nit: 0 }
      }
    })
    assert.deepEqual(effect.targets, [
      { kind: 'rule', name: blockerFinding.rule, before: 1, after: 0 },
      { kind: 'category', name: lintCategory, before: 0.5, after: 0.5 }
    ])
    assert.equal(effect.appliedOn, reviewDate)
  })

  it('says when there are too few PR reviews since to judge', () => {
    const { findings, reviews } = loggedReview({ findings: [], date: nextDay })

    const effect = rulesEffect({ findings, reviews, lastRun })

    assert.equal(effect.enough, false)
    assert.equal(effect.needed, 10)
  })

  it('compares reviews while coding apart from PR reviews, and shows no rate with no reviews', () => {
    const { findings, reviews } = logsOf([
      loggedReview({
        ref: branchRef,
        stage: 'coding',
        source: 'skill',
        findings: [blockerFinding]
      }),
      loggedReview({
        ref: branchRef,
        stage: 'coding',
        source: 'skill',
        findings: [],
        date: nextDay
      })
    ])

    const effect = rulesEffect({ findings, reviews, lastRun })

    assert.equal(effect.coding.before.perReview, 1)
    assert.equal(effect.coding.after.perReview, 0)
    assert.equal(effect.pr.after.perReview, null)
    assert.deepEqual(effect.targets[0], {
      kind: 'rule',
      name: blockerFinding.rule,
      before: null,
      after: null
    })
  })

  it('compares with only the last 15 PR reviews before the changes', () => {
    const earlier = Array.from({ length: 16 }, (_, day) =>
      loggedReview({
        findings: day === 0 ? [blockerFinding] : [],
        date: `2026-11-${String(day + 1).padStart(2, '0')}`
      })
    )
    const { findings, reviews } = logsOf(earlier)

    const effect = rulesEffect({ findings, reviews, lastRun })

    assert.equal(effect.pr.before.reviews, 15)
    assert.equal(effect.pr.before.findings, 0)
  })
})
