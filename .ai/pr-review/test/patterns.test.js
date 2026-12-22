import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { prRefOf } from '../src/insights.js'
import { categoriesOf, collatePatterns } from '../src/patterns.js'
import {
  backendRepo,
  blockerFinding,
  branchRef,
  loggedReview,
  logsOf,
  nextDay,
  prRef,
  pullRequest,
  reviewDate,
  suggestionFinding
} from './fixtures.js'

const blockerBreakdown = {
  severity: { blocker: 1 },
  concern: { correctness: 1 },
  area: { javascript: 1 },
  preventableBy: { rule: 1 },
  stage: { pr: 1 },
  ruleNotFollowed: 1,
  fromPeople: 0
}
const otherPrRef = prRefOf({ ...pullRequest, repo: backendRepo, number: 99 })
const oneOff = {
  ...suggestionFinding,
  ruleStatus: 'one-off',
  category: 'naming'
}

describe('collatePatterns', () => {
  it('makes a pattern of each kind of finding, leaving out one-offs', () => {
    const collated = collatePatterns(
      loggedReview({ findings: [blockerFinding, oneOff] })
    )

    assert.equal(collated.reviews, 1)
    assert.equal(collated.oneOffs, 1)
    assert.deepEqual(collated.patterns, [
      {
        category: blockerFinding.category,
        rule: blockerFinding.rule,
        ruleStatus: blockerFinding.ruleStatus,
        count: 1,
        breakdown: blockerBreakdown,
        prs: [prRef],
        examples: [blockerFinding.summary],
        firstSeen: reviewDate,
        lastSeen: reviewDate
      }
    ])
  })

  it('breaks every finding down by its classifications, one-offs included', () => {
    const collated = collatePatterns(
      loggedReview({ findings: [blockerFinding, oneOff] })
    )

    assert.deepEqual(collated.totals, {
      findings: 2,
      severity: { blocker: 1, suggestion: 1 },
      concern: { correctness: 1, readability: 1 },
      area: { javascript: 1, tests: 1 },
      preventableBy: { rule: 2 },
      stage: { pr: 2 },
      ruleNotFollowed: 1,
      fromPeople: 0
    })
  })

  it('counts reviews that found nothing, reviews while coding apart from PR reviews, and no follow-up checks', () => {
    const collated = collatePatterns(
      logsOf([
        loggedReview({ findings: [] }),
        loggedReview({
          ref: branchRef,
          stage: 'coding',
          source: 'skill',
          findings: [blockerFinding]
        }),
        loggedReview({ source: 'recheck', findings: [] })
      ])
    )

    assert.equal(collated.reviews, 1)
    assert.equal(collated.codingReviews, 1)
    assert.deepEqual(collated.patterns[0].prs, [branchRef])
    assert.deepEqual(collated.patterns[0].breakdown.stage, { coding: 1 })
  })

  it("counts what people raised with the agents' findings, but not as a review", () => {
    const collated = collatePatterns(
      logsOf([
        loggedReview({ findings: [blockerFinding] }),
        loggedReview({ source: 'human', findings: [blockerFinding] })
      ])
    )

    assert.equal(collated.reviews, 1)
    assert.equal(collated.patterns[0].count, 2)
    assert.equal(collated.patterns[0].breakdown.fromPeople, 1)
  })

  it('adds findings of the same kind to one pattern, and ranks patterns by how many PRs show them', () => {
    const collated = collatePatterns(
      logsOf([
        loggedReview({ findings: [suggestionFinding, blockerFinding] }),
        loggedReview({
          ref: otherPrRef,
          findings: [blockerFinding],
          date: nextDay
        })
      ])
    )

    const [top] = collated.patterns
    assert.equal(top.category, blockerFinding.category)
    assert.equal(top.count, 2)
    assert.deepEqual(top.breakdown.severity, { blocker: 2 })
    assert.deepEqual(top.prs, [prRef, otherPrRef])
    assert.equal(top.firstSeen, reviewDate)
    assert.equal(top.lastSeen, nextDay)
  })

  it('finds the first and last dates seen when the log is out of order', () => {
    const collated = collatePatterns(
      logsOf([
        loggedReview({ findings: [blockerFinding], date: nextDay }),
        loggedReview({ ref: otherPrRef, findings: [blockerFinding] })
      ])
    )

    assert.equal(collated.patterns[0].firstSeen, reviewDate)
    assert.equal(collated.patterns[0].lastSeen, nextDay)
  })

  it('counts a finding with no PR or branch, without listing it', () => {
    const collated = collatePatterns(
      loggedReview({ ref: null, findings: [blockerFinding] })
    )

    assert.equal(collated.patterns[0].count, 1)
    assert.deepEqual(collated.patterns[0].prs, [])
  })

  it('counts migrated reviews as PR reviews', () => {
    const collated = collatePatterns(
      loggedReview({ source: 'migrated', findings: [] })
    )

    assert.equal(collated.reviews, 1)
    assert.equal(collated.codingReviews, 0)
  })

  it('collates nothing from empty logs', () => {
    const collated = collatePatterns({ findings: [], reviews: [] })

    assert.equal(collated.reviews, 0)
    assert.equal(collated.totals.findings, 0)
    assert.deepEqual(collated.patterns, [])
  })
})

describe('categoriesOf', () => {
  it('lists each category once, sorted', () => {
    const collated = collatePatterns(
      loggedReview({ findings: [suggestionFinding, blockerFinding] })
    )

    assert.deepEqual(
      categoriesOf(collated),
      [blockerFinding.category, suggestionFinding.category].sort()
    )
  })
})
