import assert from 'node:assert/strict'
import { describe, it, mock } from 'node:test'

import { createUnpulledCounter, unpulledCount } from '../src/unpulled.js'
import { nextDay } from './fixtures.js'

const review = (fields) =>
  JSON.stringify({
    date: nextDay,
    stage: 'pr',
    source: 'review',
    ...fields
  })
const log = (...lines) => `${lines.join('\n')}\n`

describe('unpulledCount', () => {
  it("counts reviews on main this checkout doesn't have, each extra copy once", () => {
    const shared = review({ ref: 'nrf-frontend#1' })
    const repeated = review({ ref: 'nrf-frontend#2' })

    assert.equal(
      unpulledCount({
        main: log(shared, repeated, repeated, review({ ref: 'nrf-backend#3' })),
        local: log(shared, repeated, review({ ref: 'mine#4' }))
      }),
      2
    )
  })

  it("leaves out follow-up checks and people's comments", () => {
    const partial = ['recheck', 'human'].map((source) => review({ source }))

    assert.equal(unpulledCount({ main: log(...partial), local: '' }), 0)
  })
})

describe('createUnpulledCounter', () => {
  it('fetches main at most every 10 minutes', async () => {
    const git = mock.fn(async () => '')
    let time = 0
    const count = createUnpulledCounter({ git, now: () => time })

    await count()
    await count()
    time = 10 * 60 * 1000 + 1
    await count()

    const fetches = git.mock.calls.filter(
      ({ arguments: [{ args }] }) => args[0] === 'fetch'
    )
    assert.equal(fetches.length, 2)
  })

  it("doesn't wait for main to be fetched", async () => {
    const git = async ({ args }) =>
      args[0] === 'fetch' ? new Promise(() => {}) : ''

    assert.equal(await createUnpulledCounter({ git })(), 0)
  })

  it("is unknown when main can't be read", async () => {
    const git = async () => {
      throw new Error('Could not resolve host')
    }

    assert.equal(await createUnpulledCounter({ git })(), null)
  })
})
