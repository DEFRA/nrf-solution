import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { before, describe, it } from 'node:test'

import { readLastSeen, scanStart, writeLastSeen } from '../src/last-seen.js'
import { invalidJson, messageTs, refreshedAt } from './fixtures.js'
import { useTempDir } from './helpers.js'

const hour = 60 * 60 * 1000
const day = 24 * hour
const now = Date.parse(refreshedAt)
const limits = { now, minAgeMs: day, maxAgeMs: 7 * day }

describe('scanStart', () => {
  it('goes back to the last message seen when the bridge was off for days', () => {
    const lastSeen = now - 3 * day

    assert.equal(scanStart({ lastSeen, ...limits }).getTime(), lastSeen)
  })

  it('goes back at least a day after a short restart', () => {
    assert.equal(
      scanStart({ lastSeen: now - hour, ...limits }).getTime(),
      now - day
    )
  })

  it('goes back at most a week', () => {
    assert.equal(
      scanStart({ lastSeen: now - 30 * day, ...limits }).getTime(),
      now - 7 * day
    )
  })

  it('goes back a day on the first run', () => {
    assert.equal(scanStart(limits).getTime(), now - day)
  })
})

describe('readLastSeen and writeLastSeen', () => {
  const tempDir = useTempDir({ prefix: 'last-seen-' })
  let file

  before(() => {
    file = join(tempDir(), 'last-seen.json')
  })

  it('reads nothing before anything is saved', async () => {
    assert.equal(await readLastSeen(file), undefined)
  })

  it('saves a message time, and never moves it back', async () => {
    const later = String(Number(messageTs) + 60)
    await writeLastSeen({ file, ts: later })
    await writeLastSeen({ file, ts: messageTs })

    assert.equal(await readLastSeen(file), Number(later) * 1000)
  })

  it('reads nothing from a damaged file', async () => {
    await writeFile(file, invalidJson)

    assert.equal(await readLastSeen(file), undefined)
  })
})
