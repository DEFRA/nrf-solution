import { readFile } from 'node:fs/promises'
import { relative } from 'node:path'

import { config } from './config.js'
import { isFullReview } from './insights.js'
import { run } from './run.js'

/** How long origin's main is trusted before it's fetched again. */
const FETCH_MAX_AGE_MS = 10 * 60 * 1000

/**
 * @param {string} text - A log, one JSON record a line
 * @returns {string[]} Its reviews of PRs and while coding, leaving out follow-up checks and people's comments
 */
const reviewLines = (text) =>
  text
    .split('\n')
    .filter(Boolean)
    .filter((line) => isFullReview(JSON.parse(line)))

/**
 * How many reviews main's log holds that this checkout's doesn't. Reviews
 * have no ID, so lines are compared as they are, and a line main repeats
 * more often than this checkout counts once for each extra copy.
 * @param {{ main: string, local: string }} logs - The reviews log on main, and in this checkout
 * @returns {number} The reviews not pulled
 */
export function unpulledCount({ main, local }) {
  const here = Map.groupBy(reviewLines(local), (line) => line)
  return [...Map.groupBy(reviewLines(main), (line) => line)].reduce(
    (count, [line, copies]) =>
      count + Math.max(0, copies.length - (here.get(line)?.length ?? 0)),
    0
  )
}

/**
 * Counts the reviews merged to main that this checkout hasn't pulled, so the
 * Improve rules & skills page can say to pull before analysing. It reads origin's main
 * in this checkout as it is, and fetches it in the background at most every
 * FETCH_MAX_AGE_MS, so a page never waits on the network: the next count
 * includes what was fetched.
 * @param {{ cwd?: string, git?: typeof run, now?: () => number }} [options] - The checkout, how to run git, and the clock
 * @returns {() => Promise<number | null>} What counts them; null if main can't be read
 */
export function createUnpulledCounter({
  cwd = config.solutionDir,
  git = run,
  now = Date.now
} = {}) {
  let fetchedAt = -Infinity
  const logPath = relative(cwd, config.reviewsFile)
  const fetchInBackground = () => {
    if (now() - fetchedAt <= FETCH_MAX_AGE_MS) return
    // Counted from the attempt, so a fetch that fails isn't retried on
    // every page.
    fetchedAt = now()
    git({
      command: 'git',
      args: ['fetch', '--quiet', 'origin', 'main'],
      cwd
    }).catch(() => {})
  }
  return async () => {
    fetchInBackground()
    try {
      const main = await git({
        command: 'git',
        args: ['show', `origin/main:${logPath}`],
        cwd
      })
      const local = await readFile(config.reviewsFile, 'utf8').catch(() => '')
      return unpulledCount({ main, local })
    } catch {
      return null
    }
  }
}
