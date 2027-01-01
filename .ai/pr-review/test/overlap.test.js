import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { after, beforeEach, describe, it, mock } from 'node:test'

import {
  compareLoggedPair,
  compareLoggedReviews,
  compareWithOthers,
  fetchOtherAgentReviews,
  overlapCounts,
  overlapSummary,
  uncomparedPairs
} from '../src/overlap.js'
import { config } from '../src/config.js'
import {
  appendRecords,
  findingMarker,
  modelLine,
  readRecords
} from '../src/insights.js'
import {
  approvalComment,
  blockerFinding,
  errorLoggingComment,
  findingId,
  haikuModel,
  headSha,
  loggedReview,
  logsOf,
  myLogin,
  nextDay,
  opusModel,
  otherReviewerLogin,
  prRef,
  pullRequest,
  pushedSha,
  reviewDate,
  reviewedAt,
  reviewTimes,
  suggestionFinding
} from './fixtures.js'
import { fakeLogger, signedIn, useTempDir } from './helpers.js'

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

/** @returns {import('node:test').Mock<() => Promise<string>>} A fake claude that says the first finding matches the first comment */
const matchingFirst = () =>
  mock.fn(async () =>
    JSON.stringify({
      structured_output: { repeats: [{ index: 0, comment: 0 }] }
    })
  )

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
  it('compares with each other review, with no run of the agent for a review that found nothing', async () => {
    const run = matchingFirst()

    const counts = await compareWithOthers({
      findings: [blockerFinding],
      others: [
        { model: opusModel, comments: [otherBlocker] },
        { comments: [] }
      ],
      run: signedIn(run)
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
        otherModel: haikuModel,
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

  it("counts a comparison from the log that two people's bridges recorded once, but each made while reviewing", () => {
    const record = {
      date: nextDay,
      ref: prRef,
      headSha,
      model: opusModel,
      otherModel: opusModel,
      blockers: 1,
      otherBlockers: 0,
      both: 0,
      onlyThis: 1,
      onlyOther: 0,
      severityDiffers: 0
    }
    const fromLog = {
      ...record,
      at: reviewedAt,
      otherAt: reviewTimes.startedAt
    }

    assert.equal(overlapSummary([fromLog, fromLog]).comparisons, 1)
    assert.equal(overlapSummary([record, record]).comparisons, 2)
  })
})

describe('comparing reviews in the log', () => {
  const first = {
    source: 'skill',
    at: reviewTimes.startedAt,
    model: opusModel,
    findings: [blockerFinding, suggestionFinding]
  }
  const second = { ...first, at: reviewedAt, findings: [blockerFinding] }
  const onCommit = { ref: prRef, headSha }

  /**
   * @param {{ logged: Parameters<typeof loggedReview>[0][], overlaps?: import('../src/overlap.js').OverlapRecord[] }} logs - The reviews in the log, and the comparisons recorded
   * @returns {Array<[string, string]>} When the later and earlier review of each pair ran
   */
  const pairTimes = ({ logged, overlaps = [] }) =>
    uncomparedPairs({
      reviews: logsOf(logged.map(loggedReview)).reviews,
      overlaps
    }).map(({ review, other }) => [review.at, other.at])

  it('pairs every two reviews of the same commit, the later with the earlier, even on the same model', () => {
    const third = { ...first, at: `${nextDay}T09:00:00.000Z` }

    assert.deepEqual(pairTimes({ logged: [second, third, first] }), [
      [second.at, first.at],
      [third.at, first.at],
      [third.at, second.at]
    ])
  })

  it('leaves out a pair already compared from the log', () => {
    const overlaps = [{ ...onCommit, at: second.at, otherAt: first.at }]

    assert.deepEqual(pairTimes({ logged: [first, second], overlaps }), [])
  })

  it('leaves out a review a bridge compared as it ran, but not one after it', () => {
    const bridge = { ...second, source: 'review' }
    const later = { ...first, at: `${nextDay}T09:00:00.000Z` }

    assert.deepEqual(
      pairTimes({ logged: [first, bridge, later], overlaps: [onCommit] }),
      [
        [later.at, first.at],
        [later.at, bridge.at]
      ]
    )
    assert.equal(pairTimes({ logged: [first, bridge] }).length, 1)
  })

  for (const [what, change] of [
    ['of another commit', { headSha: pushedSha }],
    ['that is a follow-up check', { source: 'recheck' }],
    ['while coding', { stage: 'coding' }],
    ['with no time', { at: undefined }]
  ]) {
    it(`leaves out a review ${what}`, () => {
      assert.deepEqual(
        pairTimes({ logged: [first, { ...second, ...change }] }),
        []
      )
    })
  }

  it('leaves out two reviews from bridges', () => {
    const logged = [first, second].map((each) => ({
      ...each,
      source: 'review'
    }))

    assert.deepEqual(pairTimes({ logged }), [])
  })

  it('counts a finding the later review raised again, though the log has it once', async () => {
    const { findings, reviews } = logsOf(
      [first, { ...second, findings: [] }].map(loggedReview)
    )
    const [pair] = uncomparedPairs({ reviews, overlaps: [] })
    const review = { ...pair.review, repeatedFindings: [findings[0].id] }

    const record = await compareLoggedPair({
      pair: { ...pair, review },
      findings,
      run: signedIn(matchingFirst())
    })

    assert.equal(record.both, 1)
    assert.equal(record.onlyOther, 0)
  })

  describe('recording them', () => {
    const tempDir = useTempDir({ prefix: 'overlaps-', each: true })
    const saved = { ...config }

    beforeEach(async () => {
      for (const name of ['findings', 'reviews', 'overlaps']) {
        config[`${name}File`] = join(tempDir(), `${name}.jsonl`)
      }
      const { findings, reviews } = logsOf([first, second].map(loggedReview))
      await appendRecords({ file: config.findingsFile, records: findings })
      await appendRecords({ file: config.reviewsFile, records: reviews })
    })

    after(() => Object.assign(config, saved))

    it("records each pair once, matched on the findings' summaries", async () => {
      const run = matchingFirst()
      const logger = fakeLogger()

      await compareLoggedReviews({ logger, run: signedIn(run) })
      await compareLoggedReviews({ logger, run: signedIn(run) })

      assert.deepEqual(await readRecords(config.overlapsFile), [
        {
          ...onCommit,
          date: reviewDate,
          at: second.at,
          otherAt: first.at,
          model: opusModel,
          otherModel: opusModel,
          blockers: 1,
          otherBlockers: 1,
          both: 1,
          onlyThis: 0,
          onlyOther: 0,
          severityDiffers: 0
        }
      ])
      assert.equal(run.mock.callCount(), 1)
      const [{ input }] = run.mock.calls[0].arguments
      assert.ok(input.includes(blockerFinding.summary))
    })

    it('only warns when a pair or the log cannot be read, and tries the pair again next time', async () => {
      const logger = fakeLogger()

      await compareLoggedReviews({
        logger,
        run: signedIn(async () => {
          throw new Error('claude exited 1')
        })
      })
      assert.match(logger.warn.mock.calls[0].arguments[0], /claude exited 1/)
      await compareLoggedReviews({ logger, run: signedIn(matchingFirst()) })
      assert.equal((await readRecords(config.overlapsFile)).length, 1)

      await writeFile(config.reviewsFile, '<<<<<<< HEAD\n')
      await compareLoggedReviews({ logger, run: signedIn(matchingFirst()) })
      assert.equal(logger.warn.mock.callCount(), 2)
    })
  })
})
