import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, describe, it } from 'node:test'

import { appliedAnalyses, findingsTrend } from '../src/insights-trend.js'
import { appliedReport } from '../src/rules-apply.js'
import {
  blockerFinding,
  branchRef,
  loggedReview,
  logsOf,
  nextDay,
  nitFinding,
  previousDay,
  reviewDate,
  savedAnalysis,
  suggestionFinding
} from './fixtures.js'

describe('findingsTrend', () => {
  it('gives blockers and suggestions per review for each day with a review, at both stages', () => {
    const logs = logsOf([
      loggedReview({ findings: [blockerFinding, suggestionFinding] }),
      loggedReview({
        ref: branchRef,
        stage: 'coding',
        source: 'skill',
        findings: [blockerFinding, nitFinding]
      }),
      loggedReview({ findings: [], date: nextDay })
    ])

    assert.deepEqual(findingsTrend(logs), {
      bucket: 'day',
      points: [
        {
          date: reviewDate,
          reviews: 2,
          blockersPerReview: 1,
          suggestionsPerReview: 0.5
        },
        {
          date: nextDay,
          reviews: 1,
          blockersPerReview: 0,
          suggestionsPerReview: 0
        }
      ]
    })
  })

  it('leaves out follow-up checks, as they only look at new commits', () => {
    const logs = logsOf([
      loggedReview({ findings: [] }),
      loggedReview({ source: 'recheck', findings: [blockerFinding] })
    ])

    assert.deepEqual(findingsTrend(logs).points, [
      {
        date: reviewDate,
        reviews: 1,
        blockersPerReview: 0,
        suggestionsPerReview: 0
      }
    ])
  })

  it('counts by week, from each Monday, once the reviews span more than 60 days', () => {
    const logs = logsOf([
      loggedReview({ findings: [blockerFinding], date: '2026-10-01' }),
      loggedReview({ findings: [], date: '2026-10-03' }),
      loggedReview({ findings: [], date: '2026-12-16' })
    ])

    const { bucket, points } = findingsTrend(logs)

    assert.equal(bucket, 'week')
    assert.deepEqual(
      points.map(({ date, reviews, blockersPerReview }) => [
        date,
        reviews,
        blockersPerReview
      ]),
      [
        ['2026-09-28', 2, 0.5],
        ['2026-12-14', 1, 0]
      ]
    )
  })

  it('has no points before any review', () => {
    assert.deepEqual(findingsTrend({ findings: [], reviews: [] }).points, [])
  })
})

describe('appliedAnalyses', () => {
  let dir

  before(async () => {
    dir = await mkdtemp(join(tmpdir(), 'applied-analyses-'))
    const reports = [
      { ...savedAnalysis, appliedOn: nextDay },
      { ...savedAnalysis, reviews: 9, appliedOn: reviewDate },
      { ...savedAnalysis, appliedOn: previousDay }
    ]
    await Promise.all(
      reports.map((analysis, index) =>
        writeFile(join(dir, `${index}.md`), appliedReport(analysis))
      )
    )
  })

  after(async () => {
    await rm(dir, { recursive: true, force: true })
  })

  it('lists each analysis applied since the first day, from the reports applying commits, oldest first', async () => {
    assert.deepEqual(await appliedAnalyses({ dir, since: reviewDate }), [
      { date: reviewDate, reviews: 9 },
      { date: nextDay, reviews: savedAnalysis.reviews }
    ])
  })

  it('is empty with no reviews, or before any analysis is applied', async () => {
    assert.deepEqual(await appliedAnalyses({ dir, since: undefined }), [])
    assert.deepEqual(
      await appliedAnalyses({ dir: join(dir, 'none'), since: reviewDate }),
      []
    )
  })
})
