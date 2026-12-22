import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { familyOf, reviewerBreakdown } from '../src/by-reviewer.js'
import {
  blockerFinding,
  findingId,
  gptModel,
  haikuModel,
  loggedReview,
  logsOf,
  nitFinding,
  opusModel,
  prRef,
  reviewDate
} from './fixtures.js'

const olderOpus = 'claude-opus-5-1'

/**
 * @param {Parameters<typeof loggedReview>[0]} review - A review
 * @returns {import('../src/insights.js').InsightLogs} Its lines in each log, each finding with its model as the bridge logs it
 */
const reviewBy = ({ model, ...review }) => {
  const { findings, reviews } = loggedReview({ ...review, model })
  return { reviews, findings: findings.map((each) => ({ ...each, model })) }
}

describe('familyOf', () => {
  it("names a model's family, whoever makes it and whatever its version", () => {
    const families = {
      [opusModel]: 'Claude Opus',
      opus: 'Claude Opus',
      [haikuModel]: 'Claude Haiku',
      [gptModel]: 'GPT',
      'glm-5': 'GLM',
      'gemini-4-pro': 'Gemini',
      'qwen4-coder': 'Qwen'
    }

    for (const [model, family] of Object.entries(families)) {
      assert.equal(familyOf(model), family)
    }
  })

  it("gives a model it doesn't know as it is, and says when none was recorded", () => {
    assert.equal(familyOf('new-model-1'), 'new-model-1')
    assert.equal(familyOf(undefined), 'Not recorded')
  })
})

describe('reviewerBreakdown', () => {
  it("gives each family's blockers per review, and its versions'", () => {
    const { models } = reviewerBreakdown({
      ...logsOf([
        reviewBy({ model: opusModel, findings: [blockerFinding, nitFinding] }),
        reviewBy({ model: opusModel, findings: [] }),
        reviewBy({ model: olderOpus, findings: [blockerFinding] })
      ]),
      outcomes: []
    })

    assert.equal(models.length, 1)
    const [{ versions, ...opus }] = models
    assert.deepEqual(opus, {
      name: 'Claude Opus',
      reviews: 3,
      blockers: 2,
      blockersPerReview: 0.7,
      fixed: 0,
      disputed: 0,
      tooFew: true
    })
    assert.deepEqual(
      versions.map(({ name, blockersPerReview }) => [name, blockersPerReview]),
      [
        [opusModel, 0.5],
        [olderOpus, 1]
      ]
    )
  })

  it('counts a model run with the larger context window as the same version', () => {
    const { models } = reviewerBreakdown({
      ...logsOf([
        reviewBy({ model: opusModel, findings: [] }),
        reviewBy({ model: `${opusModel}[1m]`, findings: [] })
      ]),
      outcomes: []
    })

    assert.deepEqual(
      models[0].versions.map(({ name, reviews }) => [name, reviews]),
      [[opusModel, 2]]
    )
  })

  it("lists reviews whose model wasn't recorded last, however many", () => {
    const { models } = reviewerBreakdown({
      ...logsOf([
        reviewBy({ findings: [] }),
        reviewBy({ findings: [] }),
        reviewBy({ model: opusModel, findings: [] })
      ]),
      outcomes: []
    })

    assert.deepEqual(
      models.map(({ name }) => name),
      ['Claude Opus', 'Not recorded']
    )
  })

  it('counts what authors did about blockers by the latest outcome', () => {
    const logs = reviewBy({
      model: opusModel,
      findings: [{ ...blockerFinding, id: findingId }]
    })
    const outcomes = ['disputed', 'fixed'].map((outcome) => ({
      findingId,
      date: reviewDate,
      pr: prRef,
      outcome,
      status: 'resolved'
    }))

    const { models } = reviewerBreakdown({ ...logs, outcomes })

    assert.equal(models[0].fixed, 1)
    assert.equal(models[0].disputed, 0)
  })

  it('leaves out follow-up checks, and counts what people raised apart', () => {
    const { models, people } = reviewerBreakdown({
      ...logsOf([
        reviewBy({
          model: opusModel,
          source: 'recheck',
          findings: [blockerFinding]
        }),
        reviewBy({ source: 'human', findings: [blockerFinding, nitFinding] })
      ]),
      outcomes: []
    })

    assert.deepEqual(models, [])
    assert.deepEqual(people, { findings: 2, blockers: 1, prs: 1 })
  })
})
