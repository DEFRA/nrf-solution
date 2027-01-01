import { splitFindings } from './left-for-you.js'

/**
 * Findings sorted just before posting.
 * @typedef {object} SortedFindings
 * @property {import('./types.js').Finding[]} postable - Those the agent may post
 * @property {import('./types.js').Finding[]} left - Those left for you
 * @property {number} alreadyRaised - How many it would have posted were already raised on the PR
 */

/**
 * Posts findings on PRs, leaving out any already raised there and any left
 * for you.
 * @param {{ withoutRepeats: typeof import('./repeats.js').withoutRepeats, saveRepeats: (found: { pr: import('./types.js').PullRequest, links: import('./repeats.js').RepeatCheck['links'] }) => Promise<void>, postReview: typeof import('./github-post.js').postReview, logger: Pick<import('./types.js').Logger, 'info' | 'warn'> }} deps - How to check for points already raised, record them and post a review, and a logger
 * @returns {{ postReviewed: (review: import('./types.js').ReviewToPost) => Promise<Omit<SortedFindings, 'postable'>>, postNew: (review: import('./types.js').ReviewToPost) => Promise<Omit<SortedFindings, 'postable'>>, postChosen: (review: import('./types.js').ReviewToPost) => Promise<{ alreadyRaised: boolean }> }} How to post a full review, a follow-up check's new findings, and a finding you chose to post
 */
export function createPostFindings({
  withoutRepeats,
  saveRepeats,
  postReview,
  logger
}) {
  // Checked against the PR's comments as they are now.
  const dropRepeats = async ({ pr, findings }) => {
    if (findings.length === 0) return { toPost: [], repeated: [] }
    const { toPost, repeated, links } = await withoutRepeats({
      pr,
      findings,
      logger
    })
    await saveRepeats({ pr, links })
    if (repeated.length > 0) {
      logger.info(
        `Leaving out ${repeated.length} of the findings on ${pr.url}: already raised on the PR`
      )
    }
    return { toPost, repeated }
  }

  /** @returns {Promise<SortedFindings>} The findings, sorted */
  const sort = async ({ pr, findings }) => {
    const { toPost, repeated } = await dropRepeats({ pr, findings })
    return {
      ...splitFindings(toPost),
      alreadyRaised: splitFindings(repeated).postable.length
    }
  }

  const post = async (review) => {
    const { inline } = await postReview(review)
    logger.info(
      `Posted the review on ${review.pr.url}${inline ? '' : ' (comments in the review body: GitHub rejected the line numbers)'}`
    )
  }

  return {
    // With nothing to post, a full review says so on the PR, unless its
    // points had all been raised already.
    async postReviewed(review) {
      const { postable, left, alreadyRaised } = await sort(review)
      if (postable.length > 0 || alreadyRaised === 0) {
        await post({ ...review, findings: postable })
      }
      return { left, alreadyRaised }
    },

    async postNew(review) {
      const { postable, left, alreadyRaised } = await sort(review)
      if (postable.length > 0) await post({ ...review, findings: postable })
      return { left, alreadyRaised }
    },

    async postChosen(review) {
      const { toPost } = await dropRepeats(review)
      if (toPost.length > 0) await post({ ...review, findings: toPost })
      return { alreadyRaised: toPost.length === 0 }
    }
  }
}
