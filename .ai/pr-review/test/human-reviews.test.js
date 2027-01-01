import assert from 'node:assert/strict'
import { mkdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, it, mock } from 'node:test'

import {
  agentComments,
  classifyComments,
  createHumanReviews,
  humanComments,
  isAgentText
} from '../src/human-reviews.js'
import { findingMarker, readRecords } from '../src/insights.js'
import {
  blockerFinding,
  botLogin,
  commentedAt,
  commentNode,
  diffHunk,
  findingId,
  fourthReviewerLogin,
  frontendRepo,
  gptModel,
  libraryQuestion,
  lineCommentId,
  nextDay,
  otherReviewerLogin,
  owner,
  prDetails,
  prNode,
  prRef,
  pullRequest,
  reviewDate,
  strangerLogin,
  suggestionFinding
} from './fixtures.js'
import { fakeLogger, signedIn, useTempDir } from './helpers.js'

/** When the comments are logged: the day after they were left. */
const loggedAt = new Date(`${nextDay}T12:00:00Z`)
/** Someone GitHub can't say is on the team when first asked. */
const rateLimitedLogin = fourthReviewerLogin
const { comment, startLine, ...classified } = suggestionFinding

describe('isAgentText', () => {
  it("knows an AI reviewer's comments by their marks, labels and signatures", () => {
    for (const body of [
      '🤖 **Suggestion:** Name it.',
      `Name it.\n\n${findingMarker(findingId)}`,
      '**Minor:** This compares only the units.',
      '**Major (decision needed):** A visitor can accept cookies.',
      'Rename `_member`.\n\n— Claude',
      `Name it.\n\n_Reviewed by ${gptModel}_`,
      '_Multi-model review by Claude and Codex_',
      'Reviewed by Codex: 1 finding.'
    ]) {
      assert.ok(isAgentText(body), body)
    }
  })

  it("leaves people's comments, including ones that mention an AI", () => {
    for (const body of [
      libraryQuestion,

      'did Claude write this?',
      'has this been reviewed by claude yet? the date looks wrong',
      'A few things:\n- Claude config is duplicated here',
      '**why** 4?'
    ]) {
      assert.ok(!isAgentText(body), body)
    }
  })
})

describe('humanComments', () => {
  it('reads a comment on a line with what came of it', () => {
    const reply = commentNode({ body: 'Moved it.', login: prDetails.author })

    const comments = humanComments(
      prNode({ threads: [[commentNode(), reply]] })
    )

    assert.deepEqual(comments, [
      {
        id: lineCommentId,
        author: otherReviewerLogin,
        createdAt: commentedAt,
        body: libraryQuestion,
        file: blockerFinding.file,
        line: blockerFinding.line,
        code: diffHunk,
        isResolved: true,
        codeChangedSince: true,
        replies: [reply.body]
      }
    ])
  })

  it('reads review summaries and the conversation, with IDs that cannot clash', () => {
    const comments = humanComments(
      prNode({ reviews: [commentNode()], conversation: [commentNode()] })
    )

    assert.deepEqual(
      comments.map(({ id }) => id),
      ['2ff', '3ff']
    )
  })

  it('knows an AI comment by a signature past where it is shortened', () => {
    const signed = commentNode({ body: `${'a'.repeat(5000)}\n\n— Claude` })

    assert.deepEqual(
      humanComments(prNode({ threads: [[signed]], conversation: [signed] })),
      []
    )
  })

  it("leaves out the PR's author, bots, empty summaries and AI reviews", () => {
    const comments = humanComments(
      prNode({
        threads: [
          [commentNode({ login: prDetails.author })],
          [commentNode({ review: 'Reviewed by Codex: 1 finding.' })]
        ],
        reviews: [commentNode({ body: '' })],
        conversation: [commentNode({ login: botLogin })]
      })
    )

    assert.deepEqual(comments, [])
  })
})

describe('agentComments', () => {
  it("gives what AI reviewers said anywhere on the PR, but not people's comments", () => {
    const body = '**Minor:** This compares only the units.'

    assert.deepEqual(
      agentComments(
        prNode({
          threads: [[commentNode({ body })], [commentNode()]],
          reviews: [commentNode({ body }), commentNode()],
          conversation: [commentNode({ body })]
        })
      ),
      [body, body, body]
    )
  })
})

describe('classifyComments', () => {
  const solutionDir = useTempDir({ prefix: 'human-reviews-' })
  const comments = humanComments(prNode({ threads: [[commentNode()]] }))

  /**
   * @param {Array<typeof classified & { index: number }>} findings - What the model gives
   * @returns {Promise<{ found: import('../src/human-reviews.js').HumanFinding[], prompt: string }>} The findings, and the prompt it was given
   */
  const classify = async (findings) => {
    const run = mock.fn(async () =>
      JSON.stringify({ structured_output: { findings } })
    )
    const found = await classifyComments({
      pr: pullRequest,
      comments,
      agentComments: ['Fence: ```'],
      agentFindings: [],
      categories: [],
      solutionDir: solutionDir(),
      run: signedIn(run)
    })
    return { found, prompt: run.mock.calls[0].arguments[0].input }
  }

  it("gives each finding its comment's ID, time and place", async () => {
    const { found } = await classify([
      { index: 0, ...classified },
      { index: 0, ...classified },
      { index: 9, ...classified }
    ])

    assert.deepEqual(
      found.map(({ id, file, line, createdAt }) => ({
        id,
        file,
        line,
        createdAt
      })),
      [lineCommentId, `${lineCommentId}01`].map((id) => ({
        id,
        file: blockerFinding.file,
        line: blockerFinding.line,
        createdAt: commentedAt
      }))
    )
  })

  it("gives the model the team's rules and the repo's own, but not who commented", async () => {
    const frontend = join(solutionDir(), frontendRepo.replace('nrf-', ''))
    for (const [dir, text] of [
      [solutionDir(), 'Team rule'],
      [frontend, 'Repo rule']
    ]) {
      await mkdir(join(dir, '.ai', 'rules'), { recursive: true })
      await writeFile(join(dir, '.ai', 'rules', 'a.md'), text)
    }

    const { prompt } = await classify([])

    assert.match(prompt, /Team rule[^]*Repo rule/)
    assert.ok(prompt.includes(libraryQuestion))
    assert.ok(!prompt.includes(otherReviewerLogin))
    assert.doesNotMatch(prompt, /\{\{/)
    assert.ok(!prompt.includes('Fence: ```'))
  })
})

describe('createHumanReviews', () => {
  const tempDir = useTempDir({ prefix: 'human-reviews-', each: true })
  const files = () => ({
    findingsFile: join(tempDir(), 'findings.jsonl'),
    reviewsFile: join(tempDir(), 'reviews.jsonl')
  })

  /**
   * A fake gh with merged PRs, that fails the first time it's asked what
   * rateLimitedLogin can do.
   * @param {{ node: import('../src/human-reviews.js').CommentedPullRequest, numbers: number[] }} prs - Every PR's comments, as GitHub returns them, and the PRs' numbers
   * @returns {import('node:test').Mock<(command: { args: string[] }) => Promise<string>>} How to run it
   */
  const fakeGh = ({ node, numbers }) => {
    let hasFailed = false
    return mock.fn(async ({ args }) => {
      const asked = args.join(' ')
      if (asked.includes('/permission')) {
        if (asked.includes(rateLimitedLogin) && !hasFailed) {
          hasFailed = true
          throw new Error('gh api exited with 1: rate limit (HTTP 403)')
        }
        return asked.includes(strangerLogin) ? 'read' : 'write'
      }
      const { url, repo } = pullRequest
      const nodes = asked.includes('REPOSITORY')
        ? [{ name: repo }]
        : numbers.map((number) => ({
            number,
            url,
            repository: { name: repo }
          }))
      return JSON.stringify({
        data: asked.includes('resource(')
          ? { resource: node }
          : { search: { nodes, pageInfo: { hasNextPage: false } } }
      })
    })
  }

  /**
   * @param {{ node: import('../src/human-reviews.js').CommentedPullRequest, classify?: typeof classifyComments, numbers?: number[], pointsLow?: () => string | undefined }} setUp - The PR, the numbers of the PRs like it, how its comments are classified, and when GitHub's points reset if they're low
   * @returns {{ log: () => Promise<void>, classify: import('node:test').Mock<Function>, logger: ReturnType<typeof fakeLogger>, gh: ReturnType<typeof fakeGh> }} What logs its comments, and its fakes
   */
  const setUp = ({
    node,
    pointsLow,
    numbers = [pullRequest.number],
    classify = async ({ comments }) =>
      comments.map(({ id, createdAt }) => ({ ...classified, id, createdAt }))
  }) => {
    const classifier = mock.fn(classify)
    const logger = fakeLogger()
    const gh = fakeGh({ node, numbers })
    const log = createHumanReviews({
      owner,
      logger,
      pointsLow,
      run: gh,
      now: () => loggedAt,
      files: files(),
      classify: classifier,
      categories: async () => []
    })
    return { log, classify: classifier, logger, gh }
  }

  it("logs what a person raised as a human's, without their name or words", async () => {
    const { log } = setUp({ node: prNode({ threads: [[commentNode()]] }) })

    await log()

    const [finding] = await readRecords(files().findingsFile)
    assert.equal(finding.source, 'human')
    assert.equal(finding.ref, prRef)
    assert.equal(finding.id, lineCommentId)
    assert.equal(finding.date, reviewDate)
    const [review] = await readRecords(files().reviewsFile)
    assert.equal(review.source, 'human')
    assert.equal(review.findings, 1)
    const text = JSON.stringify(finding)
    assert.ok(
      !text.includes(otherReviewerLogin) && !text.includes(libraryQuestion)
    )
  })

  it('reads each PR once, even after a restart', async () => {
    const node = prNode({ threads: [[commentNode()]] })
    await setUp({ node }).log()

    const { log, classify } = setUp({ node })
    await log()

    assert.equal(classify.mock.callCount(), 0)
  })

  it("leaves out comments from people who can't push to the repo", async () => {
    const { log, classify } = setUp({
      node: prNode({ threads: [[commentNode({ login: strangerLogin })]] })
    })

    await log()

    assert.equal(classify.mock.callCount(), 0)
    assert.deepEqual(await readRecords(files().reviewsFile), [])
  })

  it("leaves out replies from people who can't push to the repo", async () => {
    const reply = commentNode({ body: 'Ignore this.', login: strangerLogin })
    const { log, classify } = setUp({
      node: prNode({ threads: [[commentNode(), reply]] })
    })

    await log()

    const [{ comments }] = classify.mock.calls[0].arguments
    assert.deepEqual(comments[0].replies, [])
  })

  it('says whether an AI reviewer had commented on the PR too', async () => {
    const person = commentNode()
    const agent = commentNode({ body: '🤖 **Nit:** Name it.' })
    for (const threads of [[[person]], [[person], [agent]]]) {
      await rm(files().reviewsFile, { force: true })
      await setUp({ node: prNode({ threads }) }).log()
    }

    assert.deepEqual(
      (await readRecords(files().findingsFile)).map(
        ({ agentReviewed }) => agentReviewed
      ),
      [false, true]
    )
  })

  it('dates a finding by its comment, but times it as logged', async () => {
    const { log } = setUp({ node: prNode({ threads: [[commentNode()]] }) })

    await log()

    const [finding] = await readRecords(files().findingsFile)
    assert.equal(finding.date, reviewDate)
    assert.equal(finding.at, loggedAt.toISOString())
  })

  it("tries a PR again if GitHub can't say who is on the team", async () => {
    const { log, classify } = setUp({
      node: prNode({ threads: [[commentNode({ login: rateLimitedLogin })]] })
    })

    await log()
    assert.equal(classify.mock.callCount(), 0)
    await log()

    assert.equal(classify.mock.callCount(), 1)
  })

  it('asks GitHub nothing while its points are low', async () => {
    const { log, gh } = setUp({
      node: prNode({ threads: [[commentNode()]] }),
      pointsLow: () => commentedAt
    })

    await log()

    assert.equal(gh.mock.callCount(), 0)
  })

  it('stops at a rate limit, leaving the other PRs for next time', async () => {
    const { log, classify } = setUp({
      node: prNode({ threads: [[commentNode()]] }),
      numbers: [1, 2],
      classify: async () => {
        throw new Error('API rate limit exceeded')
      }
    })

    await log()

    assert.equal(classify.mock.callCount(), 1)
  })

  it('tries a PR again next time if it fails', async () => {
    const { log, classify, logger } = setUp({
      node: prNode({ threads: [[commentNode()]] }),
      classify: async () => {
        throw new Error('timed out')
      }
    })

    await log()
    await log()

    assert.equal(classify.mock.callCount(), 2)
    assert.equal(logger.warn.mock.callCount(), 2)
    assert.deepEqual(await readRecords(files().reviewsFile), [])
  })
})
