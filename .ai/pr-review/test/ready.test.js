import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  followedJob,
  isReadyToApprove,
  markReadyToApprove
} from '../src/ready.js'
import { myLogin, passingChecks, pullRequest } from './fixtures.js'

const reviewed = (fields = {}) => ({
  id: 'reviewed',
  pr: pullRequest,
  status: 'done',
  posted: true,
  openThreads: 0,
  checks: passingChecks,
  reviews: [],
  ...fields
})

describe('followedJob', () => {
  it("follows your agent's latest posted review", () => {
    const older = reviewed({ id: 'older' })
    const unposted = reviewed({ id: 'unposted', posted: false })

    assert.equal(followedJob([unposted, older]), older)
  })

  it('follows a review saved before reviews with nothing to raise were posted', () => {
    const saved = reviewed({ posted: undefined })

    assert.equal(followedJob([saved]), saved)
  })

  it('falls back to a review you posted elsewhere', () => {
    const elsewhere = reviewed({ status: 'reviewedByYou', posted: undefined })

    assert.equal(followedJob([elsewhere]), elsewhere)
  })
})

describe('isReadyToApprove', () => {
  it('is ready when none of your threads are open', () => {
    assert.equal(isReadyToApprove([reviewed()]), true)
  })

  it('is not ready while a thread is open', () => {
    assert.equal(isReadyToApprove([reviewed({ openThreads: 1 })]), false)
  })

  it('is not ready until the threads have been counted', () => {
    assert.equal(
      isReadyToApprove([reviewed({ openThreads: undefined })]),
      false
    )
  })

  it("ignores an older review's count when the latest hasn't been counted", () => {
    const latest = reviewed({ id: 'latest', openThreads: undefined })

    assert.equal(isReadyToApprove([latest, reviewed({ id: 'older' })]), false)
  })

  it('is not ready while checks are running or failing', () => {
    for (const state of ['pending', 'failing']) {
      const checks = { ...passingChecks, state }

      assert.equal(isReadyToApprove([reviewed({ checks })]), false)
    }
  })

  it('is not ready until the checks have been read', () => {
    assert.equal(isReadyToApprove([reviewed({ checks: undefined })]), false)
  })

  it('is ready in a repo with no checks', () => {
    const checks = { ...passingChecks, state: 'none' }

    assert.equal(isReadyToApprove([reviewed({ checks })]), true)
  })

  it('is not ready once you have approved it', () => {
    const reviews = [{ reviewer: myLogin, kind: myLogin, state: 'APPROVED' }]

    assert.equal(isReadyToApprove([reviewed({ reviews })]), false)
  })

  it("is not ready once approved, even with an older skipped job's reviews", () => {
    const approval = { reviewer: myLogin, kind: myLogin, state: 'APPROVED' }
    const skipped = reviewed({ id: 'skipped', status: 'skipped' })

    assert.equal(
      isReadyToApprove([skipped, reviewed({ reviews: [approval] })]),
      false
    )
  })

  it('is not ready while the latest review waits to be posted', () => {
    const unposted = reviewed({ id: 'unposted', posted: false })

    assert.equal(isReadyToApprove([unposted, reviewed({ id: 'older' })]), false)
  })

  it('is not ready while a follow-up is waiting or running', () => {
    for (const fields of [
      { followUp: 'new-commits' },
      { rechecking: 'running' },
      { pendingFollowUp: { actions: [], findings: [] } }
    ]) {
      assert.equal(isReadyToApprove([reviewed(fields)]), false)
    }
  })

  it('is not ready once merged or closed', () => {
    assert.equal(isReadyToApprove([reviewed({ prState: 'MERGED' })]), false)
  })

  it('is not ready while a new review is waiting', () => {
    const waiting = reviewed({ id: 'waiting', status: 'pending' })

    assert.equal(isReadyToApprove([waiting, reviewed()]), false)
  })
})

describe('markReadyToApprove', () => {
  it('flags only the followed job of a ready PR', () => {
    const latest = reviewed({ id: 'latest' })
    const older = reviewed({ id: 'older' })

    assert.deepEqual(
      markReadyToApprove([latest, older]).map((job) => job.readyToApprove),
      [true, undefined]
    )
  })
})
