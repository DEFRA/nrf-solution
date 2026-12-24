/**
 * @typedef {'white_check_mark' | 'speech_balloon'} ReviewOutcome
 */

/**
 * Reactions that mark a message as reviewed. A failed review gets none, so it
 * is offered again, even after a restart.
 */
export const OUTCOME_REACTIONS = [
  // Every PR the message linked is approved (or, from older reviews, there
  // was nothing to raise).
  'white_check_mark',
  'speech_balloon',
  // ❓ marked reviews with comments before 💬 did.
  'question'
]

/**
 * The outcome recorded for a finished review. In Slack, only 💬 goes on the
 * message as the review finishes; ✅ waits until the PR is approved.
 * @param {import('./types.js').Finding[]} findings - What the review found
 * @returns {ReviewOutcome} ✅ when there's nothing to raise, 💬 when there are comments
 */
export function outcomeReaction(findings) {
  return findings.length === 0 ? 'white_check_mark' : 'speech_balloon'
}

/**
 * The note in a PR's Slack thread once its review is on GitHub, such as
 * "Reviewed by octocat's 🤖 - 2 comments". When the Slack message linked more
 * than one PR, it says which PR it's about.
 * @param {{ login: string, comments: number, pr: import('./types.js').PullRequest, namePr: boolean }} review - Your GitHub login, how many comments were posted, the PR, and whether to name it
 * @returns {string} The message
 */
export function reviewedMessage({ login, comments, pr, namePr }) {
  const count = `${comments} comment${comments === 1 ? '' : 's'}`
  const which = namePr ? ` on <${pr.url}|${pr.repo}#${pr.number}>` : ''
  return `Reviewed by ${login}'s 🤖 - ${count}${which}`
}
