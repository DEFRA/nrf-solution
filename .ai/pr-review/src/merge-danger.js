/**
 * What a PR's author says could go wrong if it's merged, from the
 * `## Merge Danger` section of its description.
 * @typedef {object} MergeDanger
 * @property {boolean} [reversible] - Whether the change can be undone, if the section says yes or no
 * @property {string} [blastRadius] - Its one-word blast radius, in lower case, if the section gives one
 * @property {boolean} needsSignOff - Not marked reversible with a low or medium blast radius: a person must approve it with a comment saying they reviewed the code
 */

/**
 * @typedef {object} ApprovalState
 * @property {import('./github-reviews.js').PeerReview[]} reviews - A PR's reviews
 * @property {MergeDanger} [mergeDanger] - Its description's Merge Danger section, if it has one
 */

const SECTION_PATTERN = /^##\s*Merge Danger\s*$([\s\S]*?)(?=^##\s|(?![\s\S]))/im
// The colon may be inside or outside the bold.
const REVERSIBLE_PATTERN = /\*\*Reversible change:?\*\*:?\s*(yes|no)\b/i
const BLAST_RADIUS_PATTERN = /\*\*Blast Radius:?\*\*:?\s*([a-z-]+)/i
// Anything else, or a field left out or unreadable, needs a sign-off, so
// nothing unexpected is waved through.
const CONTAINED_RADII = new Set(['low', 'medium'])

/**
 * Reads the Merge Danger section of a PR's description.
 * @param {string} [body] - The PR's description
 * @returns {MergeDanger | undefined} What it says, or undefined if it has no such section
 */
export function parseMergeDanger(body = '') {
  const section = SECTION_PATTERN.exec(body)?.[1]
  if (section === undefined) {
    return undefined
  }
  const reversible = REVERSIBLE_PATTERN.exec(section)?.[1].toLowerCase()
  const blastRadius = BLAST_RADIUS_PATTERN.exec(section)?.[1].toLowerCase()
  return {
    ...(reversible ? { reversible: reversible === 'yes' } : {}),
    ...(blastRadius ? { blastRadius } : {}),
    needsSignOff: reversible !== 'yes' || !CONTAINED_RADII.has(blastRadius)
  }
}

/**
 * Whether a PR still needs a person's sign-off: its Merge Danger says it does,
 * and nobody has approved it with a comment.
 * @param {ApprovalState} pr - The PR's reviews and Merge Danger
 * @returns {boolean} Whether it's waiting for a sign-off
 */
export const awaitsSignOff = ({ reviews, mergeDanger }) =>
  Boolean(mergeDanger?.needsSignOff) &&
  !reviews.some(({ state, signedOff }) => state === 'APPROVED' && signedOff)
