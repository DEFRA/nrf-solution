import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { createJobStore, keptReadyAt } from '../src/jobs.js'
import {
  commentedAt,
  headSha,
  messageTs,
  prDetails,
  pullRequest,
  reviewTimes
} from './fixtures.js'

const details = { ...prDetails, messageTs }
const savedReport = {
  id: '2026-12-16-nrf-frontend-412-3f9c2a1',
  pr: pullRequest,
  title: details.title,
  author: details.author,
  headSha,
  outcome: 'speech_balloon',
  blockers: 1,
  suggestions: 2,
  ...reviewTimes,
  reportPath: '/reports/2026-12-16-nrf-frontend-412-3f9c2a1.md'
}
const createdAt = new Date(commentedAt)
const hours = (count) => count * 60 * 60 * 1000

describe('createJobStore', () => {
  it('lists and merges groups', () => {
    const store = createJobStore({ reports: [] })
    const first = store.add({ ...details, groupId: 'a' })
    const second = store.add({ ...details, groupId: 'b' })

    store.regroup({ from: 'b', to: 'a' })

    assert.deepEqual(store.inGroup('a'), [second, first])
    assert.deepEqual(store.inGroup('b'), [])
  })

  it("finds a PR's newest job with one of the given statuses", () => {
    const store = createJobStore({ reports: [savedReport] })
    const yours = store.add({ ...details, status: 'yours' })

    assert.equal(
      store.latestFor({ pr: pullRequest, statuses: ['yours', 'skipped'] }),
      yours
    )
    assert.equal(
      store.latestFor({ pr: pullRequest, statuses: ['skipped'] }),
      undefined
    )
  })

  it('adds a job with another status when given one', () => {
    const store = createJobStore({ reports: [] })

    const job = store.add({ ...details, status: 'reviewedByYou' })

    assert.equal(job.status, 'reviewedByYou')
    assert.equal(store.hasOpenJob(pullRequest), false)
  })

  it('lists saved reports as done', () => {
    const store = createJobStore({ reports: [savedReport] })

    assert.deepEqual(store.list(), [{ ...savedReport, status: 'done' }])
  })

  it('knows which commits have been reviewed', () => {
    const store = createJobStore({ reports: [savedReport] })

    assert.equal(store.isReviewed({ pr: pullRequest, headSha }), true)
    assert.equal(
      store.isReviewed({ pr: pullRequest, headSha: 'a'.repeat(40) }),
      false
    )
    assert.equal(store.isReviewed({ pr: pullRequest }), true)
  })

  it('adds a PR as waiting, newest first', () => {
    const store = createJobStore({ reports: [savedReport] })

    const job = store.add(details)

    assert.equal(job.status, 'pending')
    assert.equal(store.list()[0].id, job.id)
  })

  it('knows a PR already waiting or in progress', () => {
    const store = createJobStore({ reports: [] })
    const job = store.add(details)

    assert.equal(store.hasOpenJob(pullRequest), true)
    store.update({ id: job.id, status: 'skipped' })
    assert.equal(store.hasOpenJob(pullRequest), false)
  })

  it('expires PRs left waiting too long', () => {
    let now = createdAt
    const store = createJobStore({ reports: [], now: () => now })
    const job = store.add(details)

    now = new Date(createdAt.getTime() + hours(23))
    store.expirePending(hours(24))
    assert.equal(store.get(job.id).status, 'pending')

    now = new Date(createdAt.getTime() + hours(25))
    store.expirePending(hours(24))
    assert.equal(store.get(job.id).status, 'expired')
  })
})

describe('keptReadyAt', () => {
  const readyAt = '2026-12-21T10:00:00Z'

  it('takes when GitHub said the PR was ready, or that it is a draft', () => {
    assert.deepEqual(keptReadyAt({ view: { readyAt }, job: {} }), { readyAt })
    assert.deepEqual(
      keptReadyAt({ view: { readyAt: null }, job: { readyAt } }),
      {
        readyAt: null
      }
    )
  })

  it("keeps what the job knew when GitHub didn't say", () => {
    assert.deepEqual(keptReadyAt({ view: {}, job: { readyAt } }), { readyAt })
    assert.deepEqual(keptReadyAt({ view: {}, job: { readyAt: null } }), {
      readyAt: null
    })
    assert.deepEqual(keptReadyAt({ view: {} }), {})
  })
})
