import assert from 'node:assert/strict'
import { describe, it, mock } from 'node:test'

import {
  compareWithOthers,
  fetchOtherAgentReviews,
  overlapCounts,
  overlapSummary
} from '../src/overlap.js'
import { findingMarker, modelLine } from '../src/insights.js'
import {
  approvalComment,
  blockerFinding,
  errorLoggingComment,
  findingId,
  headSha,
  myLogin,
  nextDay,
  opusModel,
  otherReviewerLogin,
  prRef,
  pullRequest,
  pushedSha,
  suggestionFinding
} from './fixtures.js'

const otherBlocker = {
  where: `${blockerFinding.file}:${blockerFinding.line}`,
  body: `🤖 **Blocker:** ${errorLoggingComment}`,
  blocker: true
}
const otherSuggestion = {
  where: 'src/server/quote/view.njk:4',
  body: '🤖 **Suggestion:** Use the shared heading macro',
  blocker: false
}
const agentSummary = '🤖 Review agent: 1 blocker, 0 suggestions'

/**
 * A fake gh: the reviews endpoint returns the given reviews, the comments
 * endpoint the given inline comments.
 * @param {{ reviews: import('../src/overlap.js').PostedReview[], comments?: import('../src/overlap.js').PostedComment[] }} answers - What each endpoint returns
 */
const fakeGh = ({ reviews, comments = [] }) =>
  mock.fn(async ({ args }) =>
    (args[1].endsWith('/reviews') ? reviews : comments)
      .map((item) => JSON.stringify(item))
      .join('\n')
  )

describe('fetchOtherAgentReviews', () => {
  it("reads other people's agent reviews of the same commit, with their findings", async () => {
    const run = fakeGh({
      reviews: [
        {
          id: 1,
          author: otherReviewerLogin,
          commit: headSha,
          body: `${agentSummary}\n\n- \`README.md\`: ${otherSuggestion.body}\n\n${modelLine(opusModel)}`
        },
        { id: 2, author: myLogin, commit: headSha, body: agentSummary },
        {
          id: 3,
          author: otherReviewerLogin,
          commit: pushedSha,
          body: agentSummary
        },
        {
          id: 4,
          author: otherReviewerLogin,
          commit: headSha,
          body: approvalComment
        }
      ],
      comments: [
        {
          review: 1,
          where: otherBlocker.where,
          body: `${otherBlocker.body}\n\n${modelLine(opusModel)}\n\n${findingMarker(findingId)}`
        },
        { review: 2, where: otherBlocker.where, body: otherBlocker.body }
      ]
    })

    const reviews = await fetchOtherAgentReviews({
      pr: pullRequest,
      headSha,
      myLogin,
      run
    })

    assert.deepEqual(reviews, [
      {
        model: opusModel,
        comments: [
          otherBlocker,
          {
            where: 'review summary',
            body: `- \`README.md\`: ${otherSuggestion.body}`,
            blocker: false
          }
        ]
      }
    ])
  })

  it("splits a review's listed findings, without their hidden IDs, and keeps each person's latest review", async () => {
    const listed = `- \`README.md\`: ${otherBlocker.body}\n\nA second paragraph.\n\n<!-- nrf-finding:a1b2c3 -->`
    const run = fakeGh({
      reviews: [
        {
          id: 1,
          author: otherReviewerLogin,
          commit: headSha,
          body: agentSummary
        },
        {
          id: 2,
          author: otherReviewerLogin,
          commit: headSha,
          body: `${agentSummary}\n\n${listed}`
        }
      ]
    })

    const reviews = await fetchOtherAgentReviews({
      pr: pullRequest,
      headSha,
      myLogin,
      run
    })

    assert.deepEqual(reviews, [
      {
        model: undefined,
        comments: [
          {
            where: 'review summary',
            body: `- \`README.md\`: ${otherBlocker.body}\n\nA second paragraph.`,
            blocker: true
          }
        ]
      }
    ])
  })

  it("doesn't read the comments when no other agent reviewed the commit", async () => {
    const run = fakeGh({ reviews: [] })

    assert.deepEqual(
      await fetchOtherAgentReviews({ pr: pullRequest, headSha, myLogin, run }),
      []
    )
    assert.equal(run.mock.callCount(), 1)
  })
})

describe('overlapCounts', () => {
  it('counts a blocker both reviews raised as caught by both', () => {
    const counts = overlapCounts({
      findings: [blockerFinding],
      comments: [otherBlocker],
      matches: [{ index: 0, comment: 0 }]
    })

    assert.deepEqual(counts, {
      blockers: 1,
      otherBlockers: 1,
      both: 1,
      onlyThis: 0,
      onlyOther: 0,
      severityDiffers: 0
    })
  })

  it('counts blockers neither review matched as caught by only one', () => {
    const counts = overlapCounts({
      findings: [blockerFinding],
      comments: [otherBlocker],
      matches: []
    })

    assert.deepEqual(counts, {
      blockers: 1,
      otherBlockers: 1,
      both: 0,
      onlyThis: 1,
      onlyOther: 1,
      severityDiffers: 0
    })
  })

  it('counts a blocker the other review rated lower, either way round, as rated differently', () => {
    const counts = overlapCounts({
      findings: [blockerFinding, suggestionFinding],
      comments: [otherSuggestion, otherBlocker],
      matches: [
        { index: 0, comment: 0 },
        { index: 1, comment: 1 }
      ]
    })

    assert.deepEqual(counts, {
      blockers: 1,
      otherBlockers: 1,
      both: 0,
      onlyThis: 0,
      onlyOther: 0,
      severityDiffers: 2
    })
  })
})

describe('compareWithOthers', () => {
  it('compares with each other review, with no Claude run for a review that found nothing', async () => {
    const run = mock.fn(async () =>
      JSON.stringify({
        structured_output: { repeats: [{ index: 0, comment: 0 }] }
      })
    )

    const counts = await compareWithOthers({
      findings: [blockerFinding],
      others: [
        { model: opusModel, comments: [otherBlocker] },
        { comments: [] }
      ],
      run
    })

    assert.deepEqual(
      counts.map(({ both, onlyThis, otherModel }) => ({
        both,
        onlyThis,
        otherModel
      })),
      [
        { both: 1, onlyThis: 0, otherModel: opusModel },
        { both: 0, onlyThis: 1, otherModel: undefined }
      ]
    )
    assert.equal(run.mock.callCount(), 1)
  })
})

describe('overlapSummary', () => {
  it('totals the blockers caught by only one review across every comparison', () => {
    const record = { date: nextDay, ref: prRef, headSha }
    const summary = overlapSummary([
      {
        ...record,
        blockers: 2,
        otherBlockers: 1,
        both: 1,
        onlyThis: 1,
        onlyOther: 0,
        severityDiffers: 0
      },
      {
        ...record,
        blockers: 0,
        otherBlockers: 1,
        both: 0,
        onlyThis: 0,
        onlyOther: 1,
        severityDiffers: 1
      }
    ])

    assert.deepEqual(summary, {
      comparisons: 2,
      prs: 1,
      blockers: 4,
      caughtByOne: 2,
      both: 1,
      severityDiffers: 1
    })
  })
})
