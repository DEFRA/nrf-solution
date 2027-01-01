import { existsSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'

/**
 * Reads when the latest Slack message the bridge saw was posted.
 * @param {string} file - Where it's saved
 * @returns {Promise<number | undefined>} The time in milliseconds, or undefined if nothing's been saved or it can't be read
 */
export async function readLastSeen(file) {
  if (!existsSync(file)) {
    return undefined
  }
  try {
    const { ts } = JSON.parse(await readFile(file, 'utf8'))
    const ms = Number(ts) * 1000
    return Number.isFinite(ms) ? ms : undefined
  } catch {
    return undefined
  }
}

/**
 * Saves a Slack message's timestamp as the latest seen, unless a later one is
 * already saved.
 * @param {{ file: string, ts: string }} seen - Where to save it, and the message's Slack timestamp, such as 1765880000.000100
 */
export async function writeLastSeen({ file, ts }) {
  const saved = await readLastSeen(file)
  if (saved !== undefined && saved >= Number(ts) * 1000) {
    return
  }
  await mkdir(dirname(file), { recursive: true })
  await writeFile(file, JSON.stringify({ ts }))
}

/**
 * Where a startup scan of the channel starts: the last message seen before the
 * bridge stopped, so nothing posted while it was off is missed, but at least
 * minAgeMs back (to offer again PRs skipped or failed since) and at most
 * maxAgeMs.
 * @param {{ lastSeen?: number, now: number, minAgeMs: number, maxAgeMs: number }} scan - When the last message seen was posted (ms), the time now, and the shortest and longest look-back
 * @returns {Date} When to scan from
 */
export function scanStart({ lastSeen, now, minAgeMs, maxAgeMs }) {
  const from = Math.min(lastSeen ?? now, now - minAgeMs)
  return new Date(Math.max(from, now - maxAgeMs))
}

/**
 * Where a scan after a dropped connection starts: just after the last message
 * seen, so that message's PRs aren't offered again, and at most maxAgeMs back.
 * @param {{ lastSeen?: number, now: number, maxAgeMs: number }} scan - When the last message seen was posted (ms), the time now, and the longest look-back
 * @returns {Date} When to scan from
 */
export const scanStartAfterDrop = ({ now, lastSeen = now, maxAgeMs }) =>
  // Dates drop the fraction of a millisecond that Slack's timestamps have.
  new Date(Math.max(Math.floor(lastSeen) + 1, now - maxAgeMs))

/**
 * Runs scans one at a time. One that fails has its messages scanned by the
 * next, however many have arrived since.
 * @param {(since: Date) => Promise<void>} scan - Scans from a time
 * @returns {(since: Date) => Promise<void>} Queues a scan, and fails if it does
 */
export function createScanQueue(scan) {
  let lastRun = Promise.resolve()
  let failedSince
  const runFrom = async (since) => {
    const from = failedSince && failedSince < since ? failedSince : since
    failedSince = from
    await scan(from)
    failedSince = undefined
  }
  return (since) => {
    const run = lastRun.then(() => runFrom(since))
    lastRun = run.catch(() => {})
    return run
  }
}
