import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { runFailure } from '../src/run-failure.js'
import { notLoggedIn, ranOutOfTurns } from './fixtures.js'
import { failedRun } from './helpers.js'

describe('runFailure', () => {
  it('says why the run failed and what stderr says, not the streamed output', () => {
    const failure = failedRun({ stderr: `${notLoggedIn}\n` })
    const error = runFailure({ failure, said: ranOutOfTurns })

    assert.equal(error.message, `The model exited 1: ${notLoggedIn}`)
    assert.equal(error.cause, failure)
  })

  it("gives the agent's own reason when stderr says nothing, or when asked to first", () => {
    const expected = `The model exited 1: ${ranOutOfTurns}`

    assert.equal(
      runFailure({ failure: failedRun(), said: ranOutOfTurns }).message,
      expected
    )
    assert.equal(
      runFailure({
        failure: failedRun({ stderr: notLoggedIn }),
        said: ranOutOfTurns,
        sayFirst: true
      }).message,
      expected
    )
  })

  it("gives the reason alone when nothing says more, and an error that isn't the run's as it is", () => {
    assert.equal(
      runFailure({ failure: failedRun() }).message,
      'The model exited 1.'
    )
    assert.equal(
      runFailure({ failure: new Error('spawn claude ENOENT') }).message,
      'spawn claude ENOENT'
    )
  })
})
