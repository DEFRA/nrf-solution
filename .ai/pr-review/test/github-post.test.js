import assert from 'node:assert/strict'
import { describe, it, mock } from 'node:test'

import { buildReview, postReview } from '../src/github-post.js'
import { AGENT_REVIEW_PREFIX } from '../src/github-reviews.js'
import { modelIn } from '../src/insights.js'
import {
  blockerFinding,
  findingId,
  headSha,
  nitFinding,
  opusModel,
  pullRequest,
  suggestionFinding
} from './fixtures.js'

const findings = [blockerFinding, suggestionFinding]
const blockerLine = `\`${blockerFinding.file}:${blockerFinding.line}\`: 🤖 **Blocker:** ${blockerFinding.comment}`

describe('buildReview', () => {
  it('posts only a note in the body when there are no findings', () => {
    const review = buildReview({
      headSha: 'abcdef1234567890',
      findings: [],
      inline: true
    })

    assert.deepEqual(review, {
      commit_id: 'abcdef1234567890',
      event: 'COMMENT',
      body: '🤖 Review agent: nothing to raise at `abcdef1`.',
      comments: []
    })
  })

  it('posts a comment review marked as from your agent', () => {
    const review = buildReview({ headSha, findings, inline: true })

    assert.equal(review.commit_id, headSha)
    assert.equal(review.event, 'COMMENT')
    assert.ok(
      review.body.startsWith(`${AGENT_REVIEW_PREFIX}: 1 blocker, 1 suggestion`)
    )
  })

  it('counts nits only when there are some', () => {
    const review = buildReview({
      headSha,
      findings: [...findings, nitFinding],
      inline: true
    })

    assert.ok(
      review.body.startsWith(
        `${AGENT_REVIEW_PREFIX}: 1 blocker, 1 suggestion, 1 nit`
      )
    )
  })

  it('marks a nit as a nit', () => {
    const { comments } = buildReview({
      headSha,
      findings: [nitFinding],
      inline: true
    })

    assert.equal(comments[0].body, `🤖 **Nit:** ${nitFinding.comment}`)
  })

  it('hides the finding ID at the end of its comment', () => {
    const { comments } = buildReview({
      headSha,
      findings: [{ ...blockerFinding, id: findingId }],
      inline: true
    })

    assert.equal(
      comments[0].body,
      `🤖 **Blocker:** ${blockerFinding.comment}\n\n<!-- nrf-finding:${findingId} -->`
    )
  })

  it('ends the review with the model, even with nothing to raise', () => {
    for (const found of [findings, []]) {
      const { body } = buildReview({
        headSha,
        findings: found,
        inline: true,
        model: opusModel
      })

      assert.ok(body.endsWith(`\n\n_Reviewed by ${opusModel}_`))
      assert.equal(modelIn(body), opusModel)
    }
  })

  it('writes each comment as the review skill does: label, model, then hidden ID', () => {
    const { comments } = buildReview({
      headSha,
      findings: [{ ...blockerFinding, id: findingId }],
      inline: true,
      model: `${opusModel}[1m]`
    })

    assert.equal(
      comments[0].body,
      `🤖 **Blocker:** ${blockerFinding.comment}\n\n_Reviewed by ${opusModel}_\n\n<!-- nrf-finding:${findingId} -->`
    )
  })

  it('names the model once when findings are listed in the body', () => {
    const { body } = buildReview({
      headSha,
      findings,
      inline: false,
      model: opusModel
    })

    assert.equal(body.split('_Reviewed by ').length, 2)
  })

  it('puts a finding with a line on that line', () => {
    const { comments } = buildReview({ headSha, findings, inline: true })

    assert.deepEqual(comments, [
      {
        path: blockerFinding.file,
        line: blockerFinding.line,
        side: 'RIGHT',
        body: `🤖 **Blocker:** ${blockerFinding.comment}`
      }
    ])
  })

  it('lists a finding without a line in the review body', () => {
    const { body } = buildReview({ headSha, findings, inline: true })

    assert.ok(
      body.includes(
        `\`${suggestionFinding.file}\`: 🤖 **Suggestion:** ${suggestionFinding.comment}`
      )
    )
  })

  it('anchors a multi-line finding to its first line too', () => {
    const startLine = blockerFinding.line - 2
    const finding = { ...blockerFinding, startLine }

    const { comments } = buildReview({
      headSha,
      findings: [finding],
      inline: true
    })

    assert.equal(comments[0].start_line, startLine)
    assert.equal(comments[0].start_side, 'RIGHT')
  })

  it('lists every finding in the body when not posting inline', () => {
    const review = buildReview({ headSha, findings, inline: false })

    assert.deepEqual(review.comments, [])
    assert.ok(review.body.includes(blockerLine))
  })
})

describe('postReview', () => {
  const postedReviews = (run) =>
    run.mock.calls.map((call) => JSON.parse(call.arguments[0].input))

  it('says which model reviewed, on the lines and when posting again without them', async () => {
    const run = mock.fn(async () => '{}')
    run.mock.mockImplementationOnce(async () => {
      throw new Error('HTTP 422')
    })

    await postReview({
      pr: pullRequest,
      headSha,
      findings,
      model: opusModel,
      run
    })

    assert.deepEqual(
      postedReviews(run).map(({ body }) => modelIn(body)),
      [opusModel, opusModel]
    )
  })

  it("posts the comments on their lines to the PR's reviews", async () => {
    const run = mock.fn(async () => '{}')

    const result = await postReview({ pr: pullRequest, headSha, findings, run })

    assert.deepEqual(result, { inline: true })
    assert.equal(run.mock.callCount(), 1)
    const [{ command, args }] = run.mock.calls[0].arguments
    assert.deepEqual(
      [command, args],
      [
        'gh',
        [
          'api',
          `repos/${pullRequest.owner}/${pullRequest.repo}/pulls/${pullRequest.number}/reviews`,
          '--method',
          'POST',
          '--input',
          '-'
        ]
      ]
    )
    assert.equal(postedReviews(run)[0].comments.length, 1)
  })

  it('posts again with the comments in the body when GitHub rejects a line', async () => {
    const run = mock.fn(async () => '{}')
    run.mock.mockImplementationOnce(async () => {
      throw new Error('gh api exited with 1: HTTP 422: Unprocessable Entity')
    })

    const result = await postReview({ pr: pullRequest, headSha, findings, run })

    assert.deepEqual(result, { inline: false })
    const [, fallback] = postedReviews(run)
    assert.deepEqual(fallback.comments, [])
    assert.ok(fallback.body.includes(blockerLine))
  })

  it('posts on the latest commit when GitHub no longer has the one reviewed', async () => {
    let attempts = 0
    const run = mock.fn(async () => {
      attempts += 1
      if (attempts < 3) throw new Error('HTTP 422')
      return '{}'
    })

    await postReview({ pr: pullRequest, headSha, findings, run })

    assert.deepEqual(
      postedReviews(run).map((review) => review.commit_id),
      [headSha, headSha, undefined]
    )
  })

  it("doesn't post again after any other failure, which may have gone through", async () => {
    const run = mock.fn(async () => {
      throw new Error('gh api timed out after 1 min')
    })

    await assert.rejects(
      postReview({ pr: pullRequest, headSha, findings, run }),
      /timed out/
    )
    assert.equal(run.mock.callCount(), 1)
  })
})
