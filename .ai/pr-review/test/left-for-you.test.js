import assert from 'node:assert/strict'
import { describe, it, mock } from 'node:test'

import { createJobStore } from '../src/jobs.js'
import {
  asLeft,
  createLeftForYou,
  isPostable,
  splitFindings,
  withFileLinks,
  withLeftForYou
} from '../src/left-for-you.js'
import {
  blockerFinding,
  findingId,
  headSha,
  nitFinding,
  opusModel,
  prDetails,
  pullRequest,
  ruleSuggestion,
  suggestionFinding
} from './fixtures.js'
import { fakeLogger } from './helpers.js'

describe('isPostable', () => {
  it('posts blockers, and suggestions a rule clearly covers', () => {
    assert.equal(isPostable(blockerFinding), true)
    assert.equal(isPostable(ruleSuggestion), true)
  })

  const left = [
    ['a nit, even one a rule covers', { ...ruleSuggestion, severity: 'nit' }],
    ['a suggestion no rule covers', { ...suggestionFinding, inDoubt: false }],
    [
      'a suggestion whose rule is unclear',
      { ...ruleSuggestion, ruleStatus: 'unclear' }
    ],
    ['a suggestion in doubt', { ...ruleSuggestion, inDoubt: true }],
    [
      "a suggestion that doesn't say if it's in doubt",
      { ...ruleSuggestion, inDoubt: undefined }
    ]
  ]
  for (const [what, finding] of left) {
    it(`leaves ${what} for you`, () => {
      assert.equal(isPostable(finding), false)
    })
  }
})

describe('splitFindings', () => {
  it('splits what the agent may post from what is left for you', () => {
    assert.deepEqual(
      splitFindings([nitFinding, blockerFinding, suggestionFinding]),
      { postable: [blockerFinding], left: [nitFinding, suggestionFinding] }
    )
  })
})

describe('withLeftForYou', () => {
  const findings = [blockerFinding, nitFinding]
  const old = { pr: pullRequest, headSha, posted: false, findings }

  it("splits the findings of a PR's latest review if they're still to post", () => {
    const [latest, earlier] = withLeftForYou([old, old])

    assert.equal(latest.comments, 1)
    assert.deepEqual(latest.leftForYou, [{ ...nitFinding, headSha }])
    assert.equal(earlier, old)
  })

  it('leaves alone one already posted, or already split', () => {
    for (const report of [
      { ...old, posted: true },
      { ...old, leftForYou: [] }
    ]) {
      assert.deepEqual(withLeftForYou([report]), [report])
    }
  })
})

describe('withFileLinks', () => {
  // The SHA-256 of README.md, which GitHub names the file by.
  const fileAnchor =
    'diff-b335630551682c19a781afebcf4d07bf978fb1f8ac04c6bf87428ed5106870f5'
  const linked = (lines) => {
    const finding = { ...nitFinding, file: 'README.md', ...lines, headSha }
    const [job] = withFileLinks([{ pr: pullRequest, leftForYou: [finding] }])
    return job.leftForYou[0]
  }

  it("links each finding to its line on the PR's Files changed page, as of the commit reviewed", () => {
    assert.equal(
      linked({ line: 12 }).fileUrl,
      `${pullRequest.url}/files/${headSha}#${fileAnchor}R12`
    )
  })

  it('links one on several lines to the first, such as the title of a test', () => {
    const { firstLine, fileUrl } = linked({ startLine: 5, line: 12 })

    assert.equal(firstLine, 5)
    assert.equal(fileUrl, `${pullRequest.url}/files/${headSha}#${fileAnchor}R5`)
  })

  it('links one with no line to its file', () => {
    const { firstLine, fileUrl } = linked({ line: null })

    assert.equal(firstLine, null)
    assert.equal(fileUrl, `${pullRequest.url}/files/${headSha}#${fileAnchor}`)
  })

  it('leaves alone a job with nothing left for you', () => {
    const job = { pr: pullRequest }
    assert.deepEqual(withFileLinks([job]), [job])
  })
})

describe('createLeftForYou', () => {
  const nit = { ...nitFinding, id: findingId }
  const [leftNit] = asLeft({ findings: [nit], headSha, model: opusModel })
  const reportPath = 'report.md'

  /**
   * @param {{ post?: () => Promise<{ alreadyRaised: boolean }>, fields?: Partial<import('../src/jobs.js').Job> }} [options] - What posting does, and what the job already has
   * @returns {Promise<{ jobs: import('../src/jobs.js').JobStore, id: string, job: () => import('../src/jobs.js').Job, saved: import('node:test').Mock<Function>, post: import('node:test').Mock<Function>, left: ReturnType<typeof createLeftForYou> }>} A reviewed PR with one nit left for you
   */
  const setUp = async ({
    post: posting = async () => ({ alreadyRaised: false }),
    fields = { posted: true, comments: 1 }
  } = {}) => {
    const jobs = createJobStore({ reports: [] })
    const { id } = jobs.add(prDetails)
    jobs.update({ id, reportPath, ...fields })
    const saved = mock.fn(async () => {})
    const post = mock.fn(posting)
    const left = createLeftForYou({
      jobs,
      saveFields: saved,
      post,
      logger: fakeLogger()
    })
    await left.add({ id, findings: [leftNit] })
    return { jobs, id, job: () => jobs.get(id), saved, post, left }
  }

  it('keeps them on the job and in its report', async () => {
    const { job, saved } = await setUp()

    assert.deepEqual(job().leftForYou, [leftNit])
    assert.deepEqual(saved.mock.calls[0].arguments[0], {
      reportPath,
      fields: { leftForYou: [leftNit] }
    })
  })

  it('posts one on the commit it was found at, and counts it apart', async () => {
    const { id, job, post, left } = await setUp()

    await left.post({ id, findingId })

    assert.deepEqual(post.mock.calls[0].arguments[0], {
      pr: pullRequest,
      headSha,
      model: opusModel,
      findings: [nit]
    })
    assert.deepEqual(job().leftForYou, [])
    assert.equal(job().comments, 1)
    assert.equal(job().postedByYou, 1)
  })

  it('takes one off without counting it if someone had already raised it', async () => {
    const { id, job, left } = await setUp({
      post: async () => ({ alreadyRaised: true })
    })

    assert.deepEqual(await left.post({ id, findingId }), {
      alreadyRaised: true
    })

    assert.deepEqual(job().leftForYou, [])
    assert.equal(job().postedByYou, undefined)
  })

  it('marks a review with nothing else to post as posted', async () => {
    const { id, job, left } = await setUp({
      fields: { posted: false, comments: 0 }
    })

    await left.post({ id, findingId })

    assert.equal(job().posted, true)
  })

  it('leaves a review with its own comments still to post', async () => {
    const { id, job, left } = await setUp({
      fields: { posted: false, comments: 1 }
    })

    await left.post({ id, findingId })

    assert.equal(job().posted, false)
  })

  it("keeps one that can't be posted, to try again", async () => {
    const { id, job, left } = await setUp({
      post: async () => {
        throw new Error('offline')
      }
    })

    await assert.rejects(left.post({ id, findingId }), /offline/)

    assert.deepEqual(job().leftForYou, [leftNit])
  })

  it('keeps a dismissed one, marked, so it is not raised again', async () => {
    const { id, post, left } = await setUp()

    await left.dismiss({ id, findingId })

    assert.deepEqual(left.on(pullRequest), [{ ...leftNit, dismissed: true }])
    assert.equal(post.mock.callCount(), 0)
  })

  it('posts once when clicked twice', async () => {
    const { id, job, post, left } = await setUp()

    await Promise.all([1, 2].map(() => left.post({ id, findingId })))

    assert.equal(post.mock.callCount(), 1)
    assert.equal(job().postedByYou, 1)
  })

  it('saves nothing about a post under way, so a restart can try it again', async () => {
    const { id, saved, left } = await setUp()
    const other = { ...leftNit, id: 'b2' }

    const posting = left.post({ id, findingId })
    await left.add({ id, findings: [other] })

    assert.deepEqual(saved.mock.calls[1].arguments[0].fields.leftForYou, [
      leftNit,
      other
    ])
    await posting
  })

  it('takes one off the review it moved to while being posted', async () => {
    const { promise, resolve } = Promise.withResolvers()
    const { jobs, id, left } = await setUp({ post: () => promise })
    const next = jobs.add(prDetails)

    const posting = left.post({ id, findingId })
    await left.moveTo(next)
    resolve({ alreadyRaised: false })
    await posting

    assert.deepEqual(left.on(pullRequest), [])
    assert.equal(jobs.get(next.id).postedByYou, 1)
  })

  it("moves them to the PR's next review", async () => {
    const { jobs, job, left } = await setUp()
    const next = jobs.add(prDetails)

    await left.moveTo(next)

    assert.deepEqual(jobs.get(next.id).leftForYou, [leftNit])
    assert.deepEqual(job().leftForYou, [])
  })
})
