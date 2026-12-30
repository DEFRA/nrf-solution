import assert from 'node:assert/strict'
import { describe, it, mock } from 'node:test'

import { createJobStore } from '../src/jobs.js'
import {
  asLeft,
  createLeftForYou,
  isPostable,
  splitFindings,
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

  it('splits the findings of an old review still to post', () => {
    const report = withLeftForYou({ headSha, posted: false, findings })

    assert.equal(report.comments, 1)
    assert.deepEqual(report.leftForYou, [{ ...nitFinding, headSha }])
  })

  it('leaves alone one already posted, or already split', () => {
    for (const report of [
      { headSha, posted: true, findings },
      { headSha, posted: false, findings, leftForYou: [] }
    ]) {
      assert.equal(withLeftForYou(report), report)
    }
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

    assert.deepEqual(job().leftForYou, [{ ...leftNit, posting: undefined }])
  })

  it('keeps a dismissed one, marked, so it is not raised again', async () => {
    const { id, post, left } = await setUp()

    await left.dismiss({ id, findingId })

    assert.deepEqual(left.on(pullRequest), [{ ...leftNit, dismissed: true }])
    assert.equal(post.mock.callCount(), 0)
  })

  it("moves them to the PR's next review", async () => {
    const { jobs, job, left } = await setUp()
    const next = jobs.add(prDetails)

    await left.moveTo(next)

    assert.deepEqual(jobs.get(next.id).leftForYou, [leftNit])
    assert.deepEqual(job().leftForYou, [])
  })
})
