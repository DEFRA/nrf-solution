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
 * @param {import('./types.js').Finding[]} findings - What the agent posts
 * @returns {ReviewOutcome} ✅ when there's nothing to post, 💬 when there are comments
 */
export function outcomeReaction(findings) {
  return findings.length === 0 ? 'white_check_mark' : 'speech_balloon'
}
