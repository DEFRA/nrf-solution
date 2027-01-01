import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { insightsReport } from '../src/insights-report.js'
import {
  blockerFinding,
  branchRef,
  headSha,
  loggedReview,
  logsOf,
  nextDay,
  nitFinding,
  prRef,
  previousDay,
  reviewDate,
  rulesUpdate,
  staleAnalysisId
} from './fixtures.js'

const rulesRun = { due: false, message: 'Not due yet.' }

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
    appliedAnalyses: [],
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
  it('gives each applied analysis on the chart its link and the findings per review before and since it', () => {
    const report = reportOf({
      ...bothStages,
      appliedAnalyses: [{ ...rulesUpdate, day: previousDay, reviews: 9 }]
    })

    const [applied] = report.trend.appliedAnalyses
    assert.match(applied.reportUrl, new RegExp(`/${rulesUpdate.id}\\.md$`))
    assert.equal(applied.before, null)
    assert.equal(applied.since.reviews, 2)
  })

  it('sums up the findings and reviews at both stages, lists what the page counts of each finding, and adds when the rules are next due an update', () => {
    const report = reportOf(bothStages)

    assert.equal(report.reviews, 1)
    assert.equal(report.prs, 1)
    assert.equal(report.codingReviews, 1)
    assert.equal(report.findings, 3)
    assert.equal(report.by.stage.coding.count, 2)
    assert.equal(report.items.length, 3)
    assert.equal(report.items[0].repo, 'nrf-frontend')
    assert.equal(report.items[0].category, blockerFinding.category)
    assert.equal(report.rulesRun, rulesRun)
    assert.deepEqual(report.options.repos, ['nrf-frontend'])
    assert.deepEqual(
      report.trend.points.map(({ reviews }) => reviews),
      [2]
    )
  })

  it('counts what people raised, without counting it as a review', () => {
    const report = reportOf(
      logsOf([
        bothStages,
        loggedReview({ source: 'human', findings: [nitFinding] })
      ])
    )

    assert.equal(report.byReviewer.people.findings, 1)
    assert.equal(report.reviews, 1)
  })

  it('shows only the stage asked for, and how many findings each stage has', () => {
    const report = reportOf({ ...bothStages, filters: { stage: 'pr' } })

    assert.equal(report.findings, 1)
    assert.equal(report.codingReviews, 0)
    assert.deepEqual(report.stageCounts, { all: 3, coding: 2, pr: 1 })
    assert.deepEqual(
      report.items.map(({ stage }) => stage),
      ['pr']
    )
  })

  describe('counting since a rules update', () => {
    const earlier = { ...rulesUpdate, id: staleAnalysisId, day: previousDay }
    const latest = { ...rulesUpdate, day: reviewDate }
    const logs = logsOf([
      loggedReview({ findings: [blockerFinding], date: previousDay }),
      loggedReview({ findings: [blockerFinding] }),
      loggedReview({ findings: [], date: nextDay })
    ])
    /**
     * @param {{ asked?: string, updates?: import('../src/rules-updates.js').RulesUpdate[] }} counting - The update to count since, and those merged
     * @returns {import('../src/insights-report.js').InsightsReport} The report
     */
    const since = ({ asked, updates = [earlier, latest] }) =>
      reportOf({
        ...logs,
        filters: { stage: 'all', ...(asked && { since: asked }) },
        updates
      })

    it('counts only the reviews after the latest or the one asked for, but charts every review', () => {
      const sinceLatest = since({ asked: 'update' })
      const sinceEarlier = since({ asked: earlier.id })

      assert.equal(sinceLatest.countedSince, latest.id)
      assert.equal(sinceLatest.reviews, 1)
      assert.equal(sinceLatest.findings, 0)
      assert.equal(sinceLatest.trend.points.length, 3)
      assert.equal(sinceEarlier.countedSince, earlier.id)
      assert.equal(sinceEarlier.reviews, 2)
      assert.deepEqual(sinceEarlier.updates, [earlier, latest])
    })

    it('counts every review when none is asked for, none has merged or the one asked for is unknown', () => {
      for (const report of [
        since({}),
        since({ asked: 'update', updates: [] }),
        since({ asked: earlier.id, updates: [latest] })
      ]) {
        assert.equal(report.countedSince, null)
        assert.equal(report.reviews, 3)
      }
    })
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
