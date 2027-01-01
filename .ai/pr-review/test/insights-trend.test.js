import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, describe, it } from 'node:test'

import {
  appliedAnalyses,
  findingsTrend,
  updateEffects
} from '../src/insights-trend.js'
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
  rulesUpdate,
  savedAnalysis,
  suggestionFinding
} from './fixtures.js'

describe('findingsTrend', () => {
  it('gives findings of each severity per review for each day with a review, at both stages', () => {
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
          suggestionsPerReview: 0.5,
          nitsPerReview: 0.5
        },
        {
          date: nextDay,
          reviews: 1,
          blockersPerReview: 0,
          suggestionsPerReview: 0,
          nitsPerReview: 0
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
        suggestionsPerReview: 0,
        nitsPerReview: 0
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

/**
 * @param {{ id: string, day: string }} merged - Its ID and the day it merged
 * @returns {import('../src/rules-updates.js').RulesUpdate} A rules update merged at the fixture's time that day
 */
const update = ({ id, day }) => ({
  id,
  at: rulesUpdate.at.replace(rulesUpdate.day, day),
  day
})

describe('appliedAnalyses', () => {
  let dir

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
        { ...merged[1], reviews: 9 },
        { ...merged[2], reviews: null }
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

describe('updateEffects', () => {
  const applied = ({ id, day }) => ({ ...update({ id, day }), reviews: 9 })

  it('gives findings per review before each update, back to the one before it, and since, up to the one after, with a link to its report on main', () => {
    const updates = [
      applied({ id: 'a', day: reviewDate }),
      applied({ id: 'b', day: nextDay })
    ]
    const logs = logsOf([
      loggedReview({ findings: [blockerFinding], date: previousDay }),
      loggedReview({ findings: [suggestionFinding], date: nextDay }),
      loggedReview({ findings: [], date: '2026-12-20' })
    ])

    const [first, second] = updateEffects({ applied: updates, ...logs })

    assert.equal(
      first.reportUrl,
      'https://github.com/DEFRA/nrf-solution/blob/main/.ai/pr-review/insights/applied-analyses/a.md'
    )
    assert.deepEqual(
      [first.before, first.since, second.before, second.since],
      [
        {
          reviews: 1,
          blockersPerReview: 1,
          suggestionsPerReview: 0,
          nitsPerReview: 0
        },
        {
          reviews: 1,
          blockersPerReview: 0,
          suggestionsPerReview: 1,
          nitsPerReview: 0
        },
        {
          reviews: 1,
          blockersPerReview: 0,
          suggestionsPerReview: 1,
          nitsPerReview: 0
        },
        {
          reviews: 1,
          blockersPerReview: 0,
          suggestionsPerReview: 0,
          nitsPerReview: 0
        }
      ]
    )
  })

  it('gives null for a stretch with no reviews', () => {
    const [only] = updateEffects({
      applied: [applied({ id: 'a', day: reviewDate })],
      ...logsOf([loggedReview({ findings: [], date: previousDay })])
    })

    assert.equal(only.since, null)
  })
})
