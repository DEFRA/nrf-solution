import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  filterOptions,
  filterRecords,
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
  reviewDate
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

  it('keeps those after a day, not counting it', () => {
    const kept = filterRecords({
      ...logs,
      filters: { stage: 'all', after: previousDay }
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

describe('filterOptions', () => {
  it('gives every repo, model and the days recorded', () => {
    assert.deepEqual(filterOptions(logs), {
      repos: ['nrf-frontend'],
      models: ['opus', UNKNOWN_MODEL],
      dates: { first: previousDay, last: nextDay }
    })
  })
})
