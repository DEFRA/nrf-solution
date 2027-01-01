import assert from 'node:assert/strict'
import { describe, it, mock } from 'node:test'

import { createRulesAnalyser } from '../src/rules-analyser.js'
import { AnalysisRefused } from '../src/rules-apply.js'
import {
  heldQueue,
  newerOpus,
  refusedWith,
  savedAnalysis,
  silentLogger
} from './fixtures.js'
import { settle } from './helpers.js'

const logger = silentLogger
const { snapshot, ...shownAnalysis } = savedAnalysis
const minuteAndAHalf = 90_000
const uses = { model: newerOpus, effort: 'high' }
const model = async () => uses.model

describe('createRulesAnalyser', () => {
  it('queues one analysis at a time, and shows the latest without its snapshot, keeping it only in memory', async () => {
    const { tasks, enqueue } = heldQueue()
    const analyse = mock.fn(async () => savedAnalysis)
    // A clock that moves on a minute and a half each time it's read.
    let ticks = 0
    const now = () =>
      new Date(Date.UTC(2026, 11, 16) + ticks++ * minuteAndAHalf)
    const analyser = createRulesAnalyser({
      model,
      enqueue,
      logger,
      analyse,
      now
    })

    assert.equal(analyser.start(), true)
    assert.equal(analyser.start(), false)
    assert.equal((await analyser.state()).status, 'queued')
    await tasks[0]()

    assert.deepEqual(await analyser.state(), {
      status: 'idle',
      error: null,
      since: null,
      step: null,
      analysis: { ...shownAnalysis, durationMs: minuteAndAHalf },
      uses
    })
    assert.equal(tasks.length, 1)
    assert.equal(analyse.mock.callCount(), 1)
  })

  it('says what failed last time and why, and lets another start', async () => {
    const { tasks, enqueue } = heldQueue()
    const analyser = createRulesAnalyser({
      model,
      enqueue,
      logger,
      analyse: async () => {
        throw new Error('No reviews collated yet.')
      }
    })

    analyser.start()
    await tasks[0]()

    assert.deepEqual(await analyser.state(), {
      status: 'failed',
      error:
        "Couldn't analyse the findings for rule changes: No reviews collated yet.",
      since: null,
      step: null,
      analysis: null,
      uses
    })
    assert.equal(analyser.start(), true)
  })

  it('says when the analysis waiting was queued, and when the one running started, for the timer', async () => {
    const queuedAt = new Date(2026, 11, 16, 10, 0)
    const startedAt = new Date(2026, 11, 16, 10, 2)
    const clock = [queuedAt, startedAt]
    const { tasks, enqueue } = heldQueue()
    let running
    const analyser = createRulesAnalyser({
      model,
      enqueue,
      logger,
      analyse: async () => {
        running = await analyser.state()
        return savedAnalysis
      },
      now: () => clock.shift()
    })

    analyser.start()
    const queued = await analyser.state()
    await tasks[0]()

    assert.equal(queued.since, queuedAt.toISOString())
    assert.equal(running.since, startedAt.toISOString())
  })

  it('shows the latest step of the work running, then none once it finishes', async () => {
    const { tasks, enqueue } = heldQueue()
    let running
    const analyser = createRulesAnalyser({
      model,
      enqueue,
      logger,
      analyse: async ({ onStep }) => {
        onStep('Reading the rules')
        onStep('Writing the report')
        running = await analyser.state()
        return savedAnalysis
      }
    })

    analyser.start()
    await tasks[0]()

    assert.equal(running.step, 'Writing the report')
    assert.equal((await analyser.state()).step, null)
  })

  it('applies the analysis the person read in the background, and starts nothing else until it finishes', async () => {
    // Work the test finishes when it's ready, to see the state while it runs.
    const work = Promise.withResolvers()
    const prepare = mock.fn(async () => savedAnalysis)
    const apply = mock.fn(() => work.promise)
    const { tasks, enqueue } = heldQueue()
    const analyser = createRulesAnalyser({
      model,
      enqueue,
      logger,
      prepare,
      apply
    })

    await analyser.apply({ id: savedAnalysis.id })

    assert.deepEqual(prepare.mock.calls[0].arguments, [
      { analysis: null, id: savedAnalysis.id }
    ])
    assert.equal(apply.mock.calls[0].arguments[0].analysis, savedAnalysis)
    assert.equal((await analyser.state()).status, 'applying')
    assert.equal(analyser.start(), false)
    await assert.rejects(
      analyser.apply({ id: savedAnalysis.id }),
      refusedWith(/wait for it first/)
    )
    work.resolve()
    await work.promise
    await settle()

    assert.equal((await analyser.state()).status, 'idle')
    assert.equal(tasks.length, 0)
  })

  it('passes a refusal on and stays as it was, so another can start', async () => {
    const analyser = createRulesAnalyser({
      model,
      enqueue: heldQueue().enqueue,
      logger,
      prepare: async () => {
        throw new AnalysisRefused('Commit or stash them first.')
      }
    })

    await assert.rejects(
      analyser.apply({ id: savedAnalysis.id }),
      refusedWith(/stash them first/)
    )
    assert.equal((await analyser.state()).status, 'idle')
    assert.equal(analyser.start(), true)
  })

  it('says why applying failed', async () => {
    const analyser = createRulesAnalyser({
      model,
      enqueue: heldQueue().enqueue,
      logger,
      prepare: async () => savedAnalysis,
      apply: async () => {
        throw new Error('The model timed out after 10 min.')
      }
    })

    await analyser.apply({ id: savedAnalysis.id })
    await settle()

    const { status, error } = await analyser.state()
    assert.equal(status, 'failed')
    assert.equal(
      error,
      "Couldn't apply the rule changes the analysis proposed: The model timed out after 10 min."
    )
  })

  it('discards the analysis the person read, but not a newer one, and not while work runs', async () => {
    const { tasks, enqueue } = heldQueue()
    const analyser = createRulesAnalyser({
      model,
      enqueue,
      logger,
      analyse: async () => savedAnalysis
    })
    analyser.start()
    await tasks[0]()

    analyser.discard({ id: 'an-older-analysis' })
    assert.equal((await analyser.state()).analysis?.id, savedAnalysis.id)
    analyser.start()
    assert.throws(
      () => analyser.discard({ id: savedAnalysis.id }),
      refusedWith(/wait for it first/)
    )
    await tasks[1]()
    analyser.discard({ id: savedAnalysis.id })

    assert.equal((await analyser.state()).analysis, null)
  })
})
