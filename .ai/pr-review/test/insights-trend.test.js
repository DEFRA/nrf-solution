import assert from 'node:assert/strict'
import { describe, it, mock } from 'node:test'

import { findingsTrend, ruleChanges } from '../src/insights-trend.js'
import {
  blockerFinding,
  branchRef,
  loggedReview,
  logsOf,
  nextDay,
  nitFinding,
  reviewDate,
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

describe('ruleChanges', () => {
  it('lists each commit to the rules since the first day, on the branch or main, oldest first', async () => {
    const git = mock.fn(
      async () =>
        'b2\t2026-12-18T14:00:00+00:00\tSay when to warn\na1\t2026-12-16T09:00:00+00:00\tAdd logging rules\n'
    )

    const changes = await ruleChanges({ cwd: '.', since: reviewDate, git })

    assert.deepEqual(changes, [
      {
        sha: 'a1',
        date: '2026-12-16T09:00:00+00:00',
        subject: 'Add logging rules'
      },
      {
        sha: 'b2',
        date: '2026-12-18T14:00:00+00:00',
        subject: 'Say when to warn'
      }
    ])
    assert.ok(
      git.mock.calls[0].arguments[0].args.includes(
        `--since=${reviewDate}T00:00:00`
      )
    )
  })

  it("is empty with no reviews, or when git can't say", async () => {
    const git = async () => {
      throw new Error('not a git repository')
    }

    assert.deepEqual(await ruleChanges({ cwd: '.', since: undefined, git }), [])
    assert.deepEqual(
      await ruleChanges({ cwd: '.', since: reviewDate, git }),
      []
    )
  })
})
