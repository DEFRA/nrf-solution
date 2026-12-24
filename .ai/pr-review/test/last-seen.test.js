import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { before, describe, it, mock } from 'node:test'

import {
  createScanQueue,
  readLastSeen,
  scanStart,
  scanStartAfterDrop,
  writeLastSeen
} from '../src/last-seen.js'
import { invalidJson, messageTs, refreshedAt } from './fixtures.js'
import { settle, useTempDir } from './helpers.js'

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

describe('scanStartAfterDrop', () => {
  const maxAgeMs = limits.maxAgeMs

  it('leaves out the last message seen, but not one just after it', () => {
    const lastSeen = Number(messageTs) * 1000
    const since = scanStartAfterDrop({
      lastSeen,
      now: lastSeen + hour,
      maxAgeMs
    }).getTime()

    assert.ok(since > lastSeen)
    assert.ok(since <= lastSeen + 1)
  })

  it('goes back at most a week', () => {
    assert.equal(
      scanStartAfterDrop({
        lastSeen: now - 30 * day,
        now,
        maxAgeMs
      }).getTime(),
      now - maxAgeMs
    )
  })

  it('offers nothing old when no message has been seen', () => {
    assert.ok(scanStartAfterDrop({ now, maxAgeMs }).getTime() >= now)
  })
})

describe('createScanQueue', () => {
  const earlier = new Date(now - hour)
  const later = new Date(now)
  const startsOf = (scan) =>
    scan.mock.calls.map(({ arguments: [since] }) => since)

  it('goes back to where a failed scan started, until one succeeds', async () => {
    const scan = mock.fn(async () => {})
    scan.mock.mockImplementationOnce(async () => {
      throw new Error('internal_error')
    })
    const scanFrom = createScanQueue(scan)

    await assert.rejects(scanFrom(earlier), /internal_error/)
    await scanFrom(later)
    await scanFrom(later)

    assert.deepEqual(startsOf(scan), [earlier, earlier, later])
  })

  it('runs one scan at a time', async () => {
    const first = Promise.withResolvers()
    const scan = mock.fn(async () => {})
    scan.mock.mockImplementationOnce(() => first.promise)
    const scanFrom = createScanQueue(scan)

    const scans = [scanFrom(earlier), scanFrom(later)]
    await settle()
    assert.equal(scan.mock.callCount(), 1)

    first.resolve()
    await Promise.all(scans)
    assert.deepEqual(startsOf(scan), [earlier, later])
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
