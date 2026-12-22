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

  it("leaves out follow-up checks and people's comments, as neither is a full review", () => {
    const logs = logsOf([
      loggedReview({ findings: [] }),
      loggedReview({ source: 'recheck', findings: [blockerFinding] }),
      loggedReview({ source: 'human', findings: [blockerFinding] })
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
  const update = ({ id, day }) => ({ id, at: `${day}T14:00:00.000Z`, day })

  before(async () => {
    dir = await mkdtemp(join(tmpdir(), 'applied-analyses-'))
    await writeFile(
      join(dir, 'b.md'),
      appliedReport({ ...savedAnalysis, reviews: 9, appliedOn: reviewDate })
    )
  })

  after(async () => {
    await rm(dir, { recursive: true, force: true })
  })

  it('lists each analysis merged to main since the first day, with how many PR reviews its report says it was made from', async () => {
    const merged = [
      update({ id: 'a', day: previousDay }),
      update({ id: 'b', day: reviewDate }),
      update({ id: 'c', day: nextDay })
    ]

    assert.deepEqual(
      await appliedAnalyses({ dir, merged, since: reviewDate }),
      [
        { at: merged[1].at, reviews: 9 },
        { at: merged[2].at, reviews: null }
      ]
    )
  })

  it('is empty with no reviews', async () => {
    assert.deepEqual(
      await appliedAnalyses({
        dir,
        merged: [update({ id: 'b', day: reviewDate })],
        since: undefined
      }),
      []
    )
  })
})
