import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { findingRecords } from '../src/insights.js'
import { insightsReport } from '../src/insights-report.js'
import {
  blockerFinding,
  branchRef,
  headSha,
  nitFinding,
  prRef,
  reviewDate
} from './fixtures.js'

describe('insightsReport', () => {
  it('adds how many reviews the summary came from, and when the rules are next due an update', () => {
    const rulesRun = { due: false, message: 'Not due yet.' }
    const findings = findingRecords({
      findings: [blockerFinding, nitFinding],
      ref: branchRef,
      stage: 'coding',
      headSha,
      rulesVersion: null,
      source: 'skill',
      date: reviewDate
    })

    const report = insightsReport({
      patterns: { reviews: 3, codingReviews: 5 },
      findings,
      reviews: [],
      outcomes: [],
      rulesRun,
      lastRun: null
    })

    assert.equal(report.reviews, 3)
    assert.equal(report.codingReviews, 5)
    assert.equal(report.findings, 2)
    assert.equal(report.by.stage.coding.count, 2)
    assert.equal(report.rulesRun, rulesRun)
    assert.equal(report.effect, null)
  })

  it('sums up the comparisons of agent reviews of the same commit', () => {
    const report = insightsReport({
      patterns: { reviews: 0, codingReviews: 0 },
      findings: [],
      reviews: [],
      outcomes: [],
      rulesRun: { due: false, message: 'Not due yet.' },
      lastRun: null,
      overlaps: [
        {
          date: reviewDate,
          ref: prRef,
          headSha,
          blockers: 1,
          otherBlockers: 1,
          both: 0,
          onlyThis: 1,
          onlyOther: 1,
          severityDiffers: 0
        }
      ]
    })

    assert.deepEqual(report.overlap, {
      comparisons: 1,
      prs: 1,
      blockers: 2,
      caughtByOne: 2,
      both: 0,
      severityDiffers: 0
    })
  })

  it('adds how findings changed after the last applied changes', () => {
    const report = insightsReport({
      patterns: { reviews: 0, codingReviews: 0 },
      findings: [],
      reviews: [],
      outcomes: [],
      rulesRun: { due: false, message: 'Not due yet.' },
      lastRun: { date: reviewDate }
    })

    assert.equal(report.effect.appliedOn, reviewDate)
    assert.deepEqual(report.effect.targets, [])
  })
})
