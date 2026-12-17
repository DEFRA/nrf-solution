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
