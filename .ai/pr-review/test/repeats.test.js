import assert from 'node:assert/strict'
import { describe, it, mock } from 'node:test'

import { findingMarker } from '../src/insights.js'
import { fetchExistingComments, withoutRepeats } from '../src/repeats.js'
import {
  blockerFinding,
  errorLoggingComment,
  findingId,
  pullRequest,
  suggestionFinding
} from './fixtures.js'
import { fakeLogger, signedIn } from './helpers.js'

const findings = [blockerFinding, suggestionFinding]
const logger = fakeLogger()
const inlineComment = {
  author: 'alanplatt',
  where: `${blockerFinding.file}:${blockerFinding.line}`,
  body: errorLoggingComment
}

/**
 * A fake runner: gh api returns the given comments for the inline endpoint
 * and none for the others; claude returns the given repeats.
 * @param {{ comments: Array<typeof inlineComment>, repeats?: Array<{ index: number, comment: number }> }} answers - What gh and claude return
 */
const fakeRun = ({ comments, repeats = [] }) =>
  mock.fn(async ({ command, args }) => {
    if (command === 'claude') {
      return JSON.stringify({ structured_output: { repeats } })
    }
    const isInline =
      args[1].endsWith('/comments') && args[1].includes('/pulls/')
    return isInline
      ? comments.map((comment) => JSON.stringify(comment)).join('\n')
      : ''
  })

describe('fetchExistingComments', () => {
  it('reads inline comments, review summaries and the conversation', async () => {
    const run = fakeRun({ comments: [inlineComment] })

    const comments = await fetchExistingComments({ pr: pullRequest, run })

    assert.deepEqual(comments, [{ ...inlineComment, findingId: null }])
    assert.deepEqual(
      run.mock.calls.map((call) => call.arguments[0].args[1]).sort(),
      [
        `repos/${pullRequest.owner}/${pullRequest.repo}/issues/${pullRequest.number}/comments`,
        `repos/${pullRequest.owner}/${pullRequest.repo}/pulls/${pullRequest.number}/comments`,
        `repos/${pullRequest.owner}/${pullRequest.repo}/pulls/${pullRequest.number}/reviews`
      ]
    )
  })
})

describe('withoutRepeats', () => {
  it('leaves out findings that repeat an existing comment', async () => {
    const run = fakeRun({
      comments: [inlineComment],
      repeats: [{ index: 0, comment: 0 }]
    })

    const result = await withoutRepeats({
      pr: pullRequest,
      findings,
      logger,
      run: signedIn(run)
    })

    assert.deepEqual(result, {
      toPost: [suggestionFinding],
      repeated: [blockerFinding],
      links: []
    })
  })

  it('links a repeat to the finding the comment it repeats was posted from', async () => {
    const run = fakeRun({
      comments: [
        {
          ...inlineComment,
          body: `${'x'.repeat(2000)}\n\n${findingMarker(findingId)}`
        }
      ],
      repeats: [{ index: 0, comment: 0 }]
    })

    const { links } = await withoutRepeats({
      pr: pullRequest,
      findings: [{ ...blockerFinding, id: 'f9e8d7' }],
      logger,
      run: signedIn(run)
    })

    assert.deepEqual(links, [{ findingId: 'f9e8d7', repeatOf: findingId }])
  })

  it('ignores a repeat that names no real finding', async () => {
    const run = fakeRun({
      comments: [inlineComment],
      repeats: [{ index: 7, comment: 0 }]
    })

    const { toPost } = await withoutRepeats({
      pr: pullRequest,
      findings,
      logger,
      run: signedIn(run)
    })

    assert.deepEqual(toPost, findings)
  })

  it("doesn't ask the agent when the PR has no comments", async () => {
    const run = fakeRun({ comments: [] })

    const { toPost } = await withoutRepeats({
      pr: pullRequest,
      findings,
      logger,
      run: signedIn(run)
    })

    assert.deepEqual(toPost, findings)
    assert.ok(
      !run.mock.calls.some((call) => call.arguments[0].command === 'claude')
    )
  })

  it('posts every finding when the check fails', async () => {
    const run = mock.fn(async () => {
      throw new Error('gh api failed')
    })

    const { toPost } = await withoutRepeats({
      pr: pullRequest,
      findings,
      logger,
      run: signedIn(run)
    })

    assert.deepEqual(toPost, findings)
    assert.match(logger.warn.mock.calls.at(-1).arguments[0], /gh api failed/)
  })
})
