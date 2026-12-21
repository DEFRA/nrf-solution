import assert from 'node:assert/strict'
import { describe, it, mock } from 'node:test'

import { readBankHolidays, workingHoursOf } from '../src/working-hours.js'

const hours = workingHoursOf(new Set(['2026-12-25', '2026-12-28']))

describe('workingHoursOf', () => {
  it('counts the hours between two times on the same working day', () => {
    assert.equal(
      hours({ start: '2026-12-15T10:00:00Z', end: '2026-12-15T12:30:00Z' }),
      2.5
    )
  })

  it('leaves out the evening and night', () => {
    // 17:00 to 17:30, then 09:00 to 10:00 the next day.
    assert.equal(
      hours({ start: '2026-12-15T17:00:00Z', end: '2026-12-16T10:00:00Z' }),
      1.5
    )
  })

  it('leaves out the weekend', () => {
    // Friday 17:00 to Monday 09:30.
    assert.equal(
      hours({ start: '2026-12-18T17:00:00Z', end: '2026-12-21T09:30:00Z' }),
      1
    )
  })

  it('leaves out bank holidays', () => {
    // Thursday 24 Dec 16:30 to Tuesday 29 Dec 10:00, past Christmas Day,
    // the weekend, and the Boxing Day holiday on the Monday.
    assert.equal(
      hours({ start: '2026-12-24T16:30:00Z', end: '2026-12-29T10:00:00Z' }),
      2
    )
  })

  it('counts nothing for a wait entirely outside working hours', () => {
    assert.equal(
      hours({ start: '2026-12-19T10:00:00Z', end: '2026-12-20T15:00:00Z' }),
      0
    )
    assert.equal(
      hours({ start: '2026-12-15T18:00:00Z', end: '2026-12-16T08:00:00Z' }),
      0
    )
  })

  it('counts the working day in UK summer time', () => {
    // 09:00 to 17:30 BST is 08:00 to 16:30 UTC.
    assert.equal(
      hours({ start: '2026-07-01T07:00:00Z', end: '2026-07-01T17:00:00Z' }),
      8.5
    )
  })

  it('counts the working days either side of the clocks changing', () => {
    // Friday 27 to Tuesday 31 March 2026, and Friday 23 to Tuesday 27
    // October: the Friday and Monday, around a weekend the clocks change.
    assert.equal(
      hours({ start: '2026-03-27T00:00:00Z', end: '2026-03-31T00:00:00Z' }),
      17
    )
    assert.equal(
      hours({ start: '2026-10-23T00:00:00Z', end: '2026-10-27T00:00:00Z' }),
      17
    )
  })

  it('counts a full week as five working days', () => {
    assert.equal(
      hours({ start: '2026-12-07T00:00:00Z', end: '2026-12-14T00:00:00Z' }),
      42.5
    )
  })

  it('counts nothing when the end comes first', () => {
    assert.equal(
      hours({ start: '2026-12-15T12:00:00Z', end: '2026-12-15T10:00:00Z' }),
      0
    )
  })
})

describe('readBankHolidays', () => {
  it("reads England and Wales' bank holidays from GOV.UK", async () => {
    const fetch = mock.fn(async () => ({
      ok: true,
      json: async () => ({
        'england-and-wales': {
          events: [{ date: '2026-12-25' }, { date: '2026-12-28' }]
        },
        scotland: { events: [{ date: '2026-11-30' }] }
      })
    }))

    const holidays = await readBankHolidays({ fetch })

    assert.deepEqual([...holidays], ['2026-12-25', '2026-12-28'])
    assert.equal(
      fetch.mock.calls[0].arguments[0],
      'https://www.gov.uk/bank-holidays.json'
    )
  })

  it('fails when GOV.UK does', async () => {
    const fetch = async () => ({ ok: false, status: 503 })

    await assert.rejects(readBankHolidays({ fetch }), /HTTP 503/)
  })
})
