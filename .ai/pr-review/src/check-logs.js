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
