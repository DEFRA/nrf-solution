/** How much of what a failed run said is shown, in characters. */
const MAX_SAID_CHARS = 300

/**
 * Why a run of a coding agent failed, short enough for the page. Its output
 * is events holding whole files, too much to show, so this says what the
 * agent itself gave as the reason, or the end of stderr, or the error's own
 * message.
 * @param {{ failure: Error & { reason?: string, stderr?: string }, said?: string, sayFirst?: boolean }} run - The error `run` failed with, what the agent's output gives as the reason, if anything, and whether that says more than stderr
 * @returns {Error} An error saying why, with the run's error as its cause
 */
export function runFailure({ failure, said, sayFirst = false }) {
  if (!failure.reason) return new Error(failure.message, { cause: failure })
  const stderr = failure.stderr?.trim()
  const why = sayFirst ? said || stderr : stderr || said
  return new Error(
    `The model ${failure.reason}${why ? `: ${why.slice(-MAX_SAID_CHARS)}` : '.'}`,
    { cause: failure }
  )
}
