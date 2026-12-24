import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { run } from './run.js'

/** How much of a failed job's log the fix is given, ending at the failure. */
const TAIL_LINES = 150

/** The timestamp GitHub puts at the start of each log line. */
const TIMESTAMP = /^\d{4}-\d{2}-\d{2}T[\d:.]+Z /

/** Colour codes from the tools' output. */
// eslint-disable-next-line no-control-regex
const COLOUR = /\u001b\[[\d;]*m/g

/**
 * The end of a failed job's log, up to its last error, without timestamps
 * or colour codes. What comes after (post-job cleanup) is left out.
 * @param {string} log - The job's whole log
 * @returns {string} Its last TAIL_LINES lines up to the failure
 */
export function failureOf(log) {
  const lines = log
    .split('\n')
    .map((line) => line.replace(TIMESTAMP, '').replaceAll(COLOUR, ''))
  const lastError = lines.findLastIndex((line) => line.startsWith('##[error]'))
  const end = lastError === -1 ? lines.length : lastError + 1
  return lines.slice(Math.max(0, end - TAIL_LINES), end).join('\n')
}

/**
 * Reads the end of a failed GitHub Actions job's log, which GitHub has as
 * soon as the job finishes, even while the rest of its workflow runs.
 * @param {{ pr: import('./types.js').PullRequest, jobId: number, gh?: typeof run }} lookup - The PR, the job (its check run's ID), and how to run gh
 * @returns {Promise<string>} The end of its log, up to the failure
 */
export async function fetchFailedLog({ pr, jobId, gh = run }) {
  return failureOf(
    await gh({
      command: 'gh',
      args: ['api', `repos/${pr.owner}/${pr.repo}/actions/jobs/${jobId}/logs`]
    })
  )
}

/** The Depends-On action's message when it can't check two PRs out of one repo. */
const SECOND_FORK = 'error: remote fork already exists.'

/** The Depends-On action's message when a step checking the PRs out fails. */
const STAGE_FAILED = '##[error]stage 2 or 3 failed'

/** The Depends-On action merging a repo's main into the PR it checked out. */
const MERGE_MAIN = /^\+ cd (\S+) && git merge origin_main\b/

/**
 * The repo whose Depends-On PR wouldn't merge with its main, if that's where
 * the Depends-On action stopped: the last command it ran before failing.
 * @param {string[]} lines - A failed job's log lines
 * @returns {string | undefined} The repo's folder, e.g. nrf-frontend
 */
function unmergedDependency(lines) {
  const failed = lines.indexOf(STAGE_FAILED)
  const lastCommand = lines
    .slice(0, Math.max(failed, 0))
    .findLast((line) => line.startsWith('+ '))
  return failed === -1 ? undefined : lastCommand?.match(MERGE_MAIN)?.[1]
}

/**
 * Why a CI job failed while checking out its Depends-On PRs, before any test
 * ran, when it's one of the failures that's never the PR's code to fix: these
 * are left with the reason, without a Claude run guessing at them.
 * @param {string} log - The end of a failed job's log (see failureOf)
 * @returns {string | undefined} The reason, or undefined if it's not one of them
 */
export function setupFailureOf(log) {
  const lines = log.split('\n').map((line) => line.trim())
  if (lines.includes(SECOND_FORK)) {
    return "CI's Depends-On step can't check out two PRs from the same repo ('remote fork already exists'), so no tests ran. Keep only the top PR of each stack in the Depends-On lines."
  }
  const repo = unmergedDependency(lines)
  return repo
    ? `CI couldn't merge ${repo}'s main into the Depends-On PR there, so no tests ran. Update that PR with main, then re-run the tests; with auto-fix on, the bridge re-runs them when it's one of your PRs.`
    : undefined
}

/** The artifact the journey tests' CI action uploads the services' logs in. */
const SERVICE_LOGS_ARTIFACT = 'docker-compose-logs'

/** A docker compose log line from one of the team's services, e.g. `nrf-backend-1  | …`. */
const SERVICE_LINE = /^(nrf-[a-z-]+?)-\d+\s+\|\s?(.*)$/

/** A warning or error, as pino, ECS JSON or the impact assessor's JSON logs mark it. */
const PROBLEM_LEVEL =
  /\b(?:ERROR|WARN|WARNING)\b|"(?:log\.)?level":\s*"(?:error|warn|warning)"/

/** A UUID, so lines that differ only by ID count as one. */
const UUID = /[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}/gi

/** How many distinct warnings and errors the fix is given, and how much of each. */
const MAX_SERVICE_ERRORS = 40
const MAX_LINE_LENGTH = 300

/**
 * The distinct warnings and errors the team's services logged during a
 * journey test run, each once with how often it came up, in the order they
 * first did. Lines differing only by numbers or IDs (times, ports, tile
 * coordinates) count as one, so a noisy repeat doesn't crowd out the cause.
 * @param {string} logs - The run's docker compose logs
 * @returns {string} One line per warning or error, or empty if there were none
 */
export function serviceErrorsOf(logs) {
  const seen = new Map()
  for (const line of logs.split('\n')) {
    const [, service, message] = line.match(SERVICE_LINE) ?? []
    if (message && PROBLEM_LEVEL.test(message)) {
      const text = `${service}: ${message.trim()}`.slice(0, MAX_LINE_LENGTH)
      const key = text.replaceAll(UUID, 'ID').replaceAll(/\d+/g, 'N')
      const entry = seen.get(key) ?? { text, count: 0 }
      seen.set(key, { ...entry, count: entry.count + 1 })
    }
  }
  const entries = [...seen.values()]
  const lines = entries
    .slice(0, MAX_SERVICE_ERRORS)
    .map(({ text, count }) => (count > 1 ? `${text} (x${count})` : text))
  const more = entries.length - lines.length
  return [...lines, ...(more > 0 ? [`...and ${more} more`] : [])].join('\n')
}

/**
 * Reads the warnings and errors the services logged in a failed journey
 * tests job, from the logs its run uploaded. These name the cause, such as a
 * backend rejecting a request, that the job's own log only shows as a page
 * not loading. Empty if the run has no logs (yet).
 * @param {{ pr: import('./types.js').PullRequest, jobId: number, gh?: typeof run }} lookup - The PR, the job (its check run's ID), and how to run gh
 * @returns {Promise<string>} The warnings and errors (see serviceErrorsOf)
 */
export async function fetchServiceErrors({ pr, jobId, gh = run }) {
  const repo = `${pr.owner}/${pr.repo}`
  // Its own folder: the artifact is the PR's CI output, not to be mixed
  // with anything else.
  const dir = await mkdtemp(join(tmpdir(), 'pr-review-service-logs-'))
  try {
    const runId = await gh({
      command: 'gh',
      args: ['api', `repos/${repo}/actions/jobs/${jobId}`, '--jq', '.run_id']
    })
    await gh({
      command: 'gh',
      args: [
        'run',
        'download',
        runId.trim(),
        '-R',
        repo,
        '-n',
        SERVICE_LOGS_ARTIFACT,
        '-D',
        dir
      ],
      // An artifact can take longer than a gh call usually may.
      timeoutMs: 5 * 60 * 1000
    })
    return serviceErrorsOf(await readFile(join(dir, 'logs.txt'), 'utf8'))
  } catch {
    return ''
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}
