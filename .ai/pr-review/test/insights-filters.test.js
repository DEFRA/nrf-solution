import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  filterOptions,
  filterRecords,
  isAfter,
  parseFilters,
  repoOf,
  UNKNOWN_MODEL
} from '../src/insights-filters.js'
import {
  blockerFinding,
  branchRef,
  loggedReview,
  logsOf,
  nextDay,
  prRef,
  previousDay,
  reviewDate,
  rulesUpdate
} from './fixtures.js'

const logs = logsOf([
  loggedReview({
    findings: [blockerFinding],
    model: 'opus',
    date: previousDay
  }),
  loggedReview({
    ref: branchRef,
    stage: 'coding',
    source: 'skill',
    findings: [blockerFinding],
    date: nextDay
  })
])

describe('parseFilters', () => {
  it('reads the stage, repo, model, dates and whether to count only since the last rules update', () => {
    const params = new URLSearchParams({
      stage: 'coding',
      repo: 'nrf-frontend',
      model: 'opus',
      from: previousDay,
      to: nextDay,
      since: 'update'
    })

    assert.deepEqual(parseFilters(params), {
      stage: 'coding',
      repo: 'nrf-frontend',
      model: 'opus',
      from: previousDay,
      to: nextDay,
      since: 'update'
    })
  })

  it('reads which rules update to count since', () => {
    const { since } = parseFilters(
      new URLSearchParams({ since: rulesUpdate.id })
    )

    assert.equal(since, rulesUpdate.id)
  })

  it('shows both stages, and ignores blank or unrecognised values', () => {
    const params = new URLSearchParams({
      stage: 'merged',
      repo: ' ',
      from: 'yesterday',
      since: 'always'
    })

    assert.deepEqual(parseFilters(params), { stage: 'all' })
  })
})

describe('repoOf', () => {
  it('gives the repo of a PR or branch, and nothing for a migrated review', () => {
    assert.equal(repoOf(prRef), 'nrf-frontend')
    assert.equal(repoOf(branchRef), 'nrf-frontend')
    assert.equal(repoOf(null), null)
  })
})

describe('filterRecords', () => {
  it('keeps findings and reviews at the stage asked for', () => {
    const kept = filterRecords({ ...logs, filters: { stage: 'coding' } })

    assert.deepEqual(
      [...kept.findings, ...kept.reviews].map(({ ref }) => ref),
      [branchRef, branchRef]
    )
  })

  it('keeps those from the model asked for, counting records without one as unknown', () => {
    const opus = filterRecords({
      ...logs,
      filters: { stage: 'all', model: 'opus' }
    })
    const unknown = filterRecords({
      ...logs,
      filters: { stage: 'all', model: UNKNOWN_MODEL }
    })

    assert.equal(opus.reviews[0].ref, prRef)
    assert.equal(unknown.reviews[0].ref, branchRef)
  })

  it('keeps those between the days asked for', () => {
    const kept = filterRecords({
      ...logs,
      filters: { stage: 'all', from: reviewDate, to: nextDay }
    })

    assert.deepEqual(
      kept.reviews.map(({ ref }) => ref),
      [branchRef]
    )
  })

  it('keeps those after a rules update', () => {
    const kept = filterRecords({
      ...logs,
      filters: {
        stage: 'all',
        afterUpdate: { ...rulesUpdate, day: previousDay }
      }
    })

    assert.deepEqual(
      kept.reviews.map(({ ref }) => ref),
      [branchRef]
    )
  })

  it('keeps those from the repo asked for', () => {
    const kept = filterRecords({
      ...logs,
      filters: { stage: 'all', repo: 'nrf-backend' }
    })

    assert.equal(kept.findings.length + kept.reviews.length, 0)
  })
})

describe('isAfter', () => {
  const earlier = '2026-12-16T13:59:00.000Z'
  const later = '2026-12-16T14:01:00.000Z'

  it('compares a record with a time by its time, so a review later on the day of an update counts after it', () => {
    assert.equal(
      isAfter({ record: { date: reviewDate, at: later }, update: rulesUpdate }),
      true
    )
    assert.equal(
      isAfter({
        record: { date: reviewDate, at: earlier },
        update: rulesUpdate
      }),
      false
    )
  })

  it("compares a record saved before records had a time by its day, counting the update's day as before it", () => {
    assert.equal(
      isAfter({ record: { date: reviewDate }, update: rulesUpdate }),
      false
    )
    assert.equal(
      isAfter({ record: { date: nextDay }, update: rulesUpdate }),
      true
    )
  })

  it('counts every record before any update', () => {
    assert.equal(isAfter({ record: { date: reviewDate }, update: null }), true)
  })
})

describe('filterOptions', () => {
  it('gives every repo, model and the days recorded', () => {
    assert.deepEqual(filterOptions(logs), {
      repos: ['nrf-frontend'],
      models: ['opus', UNKNOWN_MODEL],
      dates: { first: previousDay, last: nextDay }
    })
  })
})
