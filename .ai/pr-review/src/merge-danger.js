/**
 * What a PR's author says could go wrong if it's merged, from the
 * `## Merge Danger` section of its description.
 * @typedef {object} MergeDanger
 * @property {boolean} [reversible] - Whether the change can be undone, if the section says yes or no
 * @property {string} [blastRadius] - Its one-word blast radius, in lower case, if the section gives one
 * @property {boolean} needsSignOff - Marked not reversible, or with a high blast radius: a person must approve it with a comment saying they reviewed the code
 */

/**
 * @typedef {object} ApprovalState
 * @property {import('./github-reviews.js').PeerReview[]} reviews - A PR's reviews
 * @property {MergeDanger} [mergeDanger] - Its description's Merge Danger section, if it has one
 */

const SECTION_PATTERN = /^##\s*Merge Danger\s*$([\s\S]*?)(?=^##\s|(?![\s\S]))/im
// The colon may be inside or outside the bold. Older PRs say "Door: two-way"
// (reversible) or "one-way" (not).
const REVERSIBLE_PATTERN =
  /\*\*(?:Reversible change|Door):?\*\*:?\s*(yes|no|two-way|one-way)\b/i
const BLAST_RADIUS_PATTERN = /\*\*Blast Radius:?\*\*:?\s*([a-z-]+)/i
const REVERSIBLE_ANSWERS = new Set(['yes', 'two-way'])
// Only a section that says the change is risky holds a PR back: one that
// leaves a field out, or uses a word not listed here, is left alone, as its
// risk isn't known.
const NOT_REVERSIBLE_ANSWERS = new Set(['no', 'one-way'])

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
    ...(reversible ? { reversible: REVERSIBLE_ANSWERS.has(reversible) } : {}),
    ...(blastRadius ? { blastRadius } : {}),
    needsSignOff:
      NOT_REVERSIBLE_ANSWERS.has(reversible) || blastRadius === 'high'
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
