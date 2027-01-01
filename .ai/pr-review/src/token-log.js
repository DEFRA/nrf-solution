import { appendFile, mkdir, readFile, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { dirname } from 'node:path'

/** How long run records are kept: more than the page's 5-hour window. */
const KEEP_MS = 24 * 60 * 60 * 1000

/**
 * Reads the runs recorded since a time.
 * @param {{ file: string, since: number }} read - Where runs are recorded, and the earliest time (ms) to count
 * @returns {Promise<Array<{ at: number, tokens: number, harness?: string }>>} The runs
 */
async function runsSince({ file, since }) {
  if (!existsSync(file)) {
    return []
  }
  return (await readFile(file, 'utf8'))
    .split('\n')
    .filter(Boolean)
    .flatMap((line) => {
      try {
        const entry = JSON.parse(line)
        return Number.isFinite(entry.at) && Number.isFinite(entry.tokens)
          ? [entry]
          : []
      } catch {
        return []
      }
    })
    .filter(({ at }) => at >= since)
}

/**
 * Adds up the tokens a coding agent's runs used in a recent window: one
 * agent's, as each counts against its own plan.
 * @param {{ file: string, windowMs: number, harness: import('./types.js').HarnessName, now?: number }} window - Where runs are recorded, how far back to count, the agent, and the time now
 * @returns {Promise<number>} The tokens
 */
export async function tokensInWindow({
  file,
  windowMs,
  harness,
  now = Date.now()
}) {
  const runs = await runsSince({ file, since: now - windowMs })
  return runs
    .filter((run) => run.harness === harness)
    .reduce((total, { tokens }) => total + tokens, 0)
}

/**
 * Records a run's tokens.
 * @param {{ file: string, tokens: number, harness: import('./types.js').HarnessName, now?: number }} entry - Where runs are recorded, the tokens, the coding agent that used them, and the time now
 */
export async function recordTokens({
  file,
  tokens,
  harness,
  now = Date.now()
}) {
  await mkdir(dirname(file), { recursive: true })
  await appendFile(file, `${JSON.stringify({ at: now, tokens, harness })}\n`)
}

/**
 * Drops records older than a day, so the file stays small. Run at startup.
 * @param {{ file: string, now?: number }} prune - Where runs are recorded, and the time now
 */
export async function pruneTokens({ file, now = Date.now() }) {
  if (!existsSync(file)) {
    return
  }
  const kept = await runsSince({ file, since: now - KEEP_MS })
  await writeFile(
    file,
    kept.map((entry) => `${JSON.stringify(entry)}\n`).join('')
  )
}
