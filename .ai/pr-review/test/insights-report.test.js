import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { categoriesByConcern, insightsReport } from '../src/insights-report.js'
import {
  blockerFinding,
  branchRef,
  headSha,
  loggedReview,
  logsOf,
  nitFinding,
  prRef,
  reviewDate
} from './fixtures.js'

const rulesRun = { due: false, message: 'Not due yet.' }
const measured = { timeline: [], effect: null }

/**
 * @param {Partial<Parameters<typeof insightsReport>[0]>} insights - What to change from no findings, reviews or comparisons, for both stages
 * @returns {import('../src/insights-report.js').InsightsReport} The report
 */
const reportOf = (insights) =>
  insightsReport({
    findings: [],
    reviews: [],
    outcomes: [],
    filters: { stage: 'all' },
    measured,
    rulesRun,
    unpulled: null,
    ...insights
  })

const bothStages = logsOf([
  loggedReview({ findings: [blockerFinding] }),
  loggedReview({
    ref: branchRef,
    stage: 'coding',
    source: 'skill',
    findings: [blockerFinding, nitFinding]
  })
])

describe('insightsReport', () => {
  it('sums up the findings and reviews at both stages, lists each finding, and adds when the rules are next due an update', () => {
    const report = reportOf(bothStages)

    assert.equal(report.reviews, 1)
    assert.equal(report.codingReviews, 1)
    assert.equal(report.findings, 3)
    assert.equal(report.by.stage.coding.count, 2)
    assert.equal(report.items.length, 3)
    assert.equal(report.items[0].repo, 'nrf-frontend')
    assert.equal(report.items[0].summary, blockerFinding.summary)
    assert.equal(report.rulesRun, rulesRun)
    assert.deepEqual(report.options.repos, ['nrf-frontend'])
  })

  it('shows only the stage asked for, and how many findings each stage has', () => {
    const report = reportOf({ ...bothStages, filters: { stage: 'pr' } })

    assert.equal(report.findings, 1)
    assert.equal(report.codingReviews, 0)
    assert.deepEqual(report.stageCounts, { all: 3, coding: 2, pr: 1 })
    assert.deepEqual(
      report.items.map(({ ref }) => ref),
      [prRef]
    )
  })

  it('sums up the comparisons of agent reviews of the same commit', () => {
    const report = reportOf({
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
})

describe('categoriesByConcern', () => {
  it("counts each issue type's findings by category", () => {
    assert.deepEqual(categoriesByConcern(bothStages.findings), {
      [blockerFinding.concern]: { [blockerFinding.category]: 2 },
      [nitFinding.concern]: { [nitFinding.category]: 1 }
    })
  })
})
