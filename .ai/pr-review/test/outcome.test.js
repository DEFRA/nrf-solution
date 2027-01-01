import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { outcomeReaction } from '../src/outcome.js'
import { blockerFinding, suggestionFinding } from './fixtures.js'

describe('outcomeReaction', () => {
  it('is a tick when the review found nothing', () => {
    assert.equal(outcomeReaction([]), 'white_check_mark')
  })

  it('is a speech bubble when there are only suggestions', () => {
    assert.equal(outcomeReaction([suggestionFinding]), 'speech_balloon')
  })

  it('is a speech bubble when there are blockers', () => {
    assert.equal(
      outcomeReaction([blockerFinding, suggestionFinding]),
      'speech_balloon'
    )
  })
})
