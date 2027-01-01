import assert from 'node:assert/strict'
import { beforeEach, describe, it, mock } from 'node:test'

import { createPostFindings } from '../src/post-findings.js'
import { blockerFinding, headSha, nitFinding, pullRequest } from './fixtures.js'
import { fakeLogger } from './helpers.js'

describe('createPostFindings', () => {
  const postReview = mock.fn(async () => ({ inline: true }))
  const saveRepeats = mock.fn(async () => {})
  beforeEach(() => {
    postReview.mock.resetCalls()
    saveRepeats.mock.resetCalls()
  })

  /**
   * @param {import('../src/types.js').Finding[]} [raised] - Findings already on the PR
   * @returns {ReturnType<typeof createPostFindings>} How to post
   */
  const posting = (raised = []) =>
    createPostFindings({
      withoutRepeats: async ({ findings }) => ({
        toPost: findings.filter((finding) => !raised.includes(finding)),
        repeated: findings.filter((finding) => raised.includes(finding)),
        links: []
      }),
      saveRepeats,
      postReview,
      logger: fakeLogger()
    })
  const reviewOf = (findings) => ({ pr: pullRequest, headSha, findings })
  const posted = () =>
    postReview.mock.calls.map((call) => call.arguments[0].findings)

  it('posts a review without what is left for you', async () => {
    const result = await posting().postReviewed(
      reviewOf([blockerFinding, nitFinding])
    )

    assert.deepEqual(posted(), [[blockerFinding]])
    assert.deepEqual(result, { left: [nitFinding], alreadyRaised: 0 })
  })

  it('says there is nothing to raise when all it found is left for you', async () => {
    await posting().postReviewed(reviewOf([nitFinding]))

    assert.deepEqual(posted(), [[]])
  })

  it('posts nothing when it was all raised already', async () => {
    const result = await posting([blockerFinding]).postReviewed(
      reviewOf([blockerFinding])
    )

    assert.deepEqual(posted(), [])
    assert.deepEqual(result, { left: [], alreadyRaised: 1 })
  })

  it("doesn't leave you a point someone has already raised", async () => {
    const { left } = await posting([nitFinding]).postReviewed(
      reviewOf([nitFinding])
    )

    assert.deepEqual(left, [])
  })

  it('posts no note after a follow-up check with nothing to post', async () => {
    const { left } = await posting().postNew(reviewOf([nitFinding]))

    assert.deepEqual(posted(), [])
    assert.deepEqual(left, [nitFinding])
  })

  it('posts a nit you chose', async () => {
    const result = await posting().postChosen(reviewOf([nitFinding]))

    assert.deepEqual(posted(), [[nitFinding]])
    assert.deepEqual(result, { alreadyRaised: false })
  })

  it("doesn't post one you chose that's been raised since", async () => {
    const result = await posting([nitFinding]).postChosen(
      reviewOf([nitFinding])
    )

    assert.deepEqual(posted(), [])
    assert.deepEqual(result, { alreadyRaised: true })
    assert.equal(saveRepeats.mock.callCount(), 1)
  })
})
