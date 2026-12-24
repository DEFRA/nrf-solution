import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { outcomeReaction, reviewedMessage } from '../src/outcome.js'
import {
  blockerFinding,
  myLogin,
  pullRequest,
  suggestionFinding
} from './fixtures.js'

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

describe('reviewedMessage', () => {
  const link = `<${pullRequest.url}|${pullRequest.repo}#${pullRequest.number}>`
  const cases = [
    {
      comments: 0,
      namePr: false,
      text: `Reviewed by ${myLogin}'s 🤖 - 0 comments`
    },
    {
      comments: 1,
      namePr: false,
      text: `Reviewed by ${myLogin}'s 🤖 - 1 comment`
    },
    {
      comments: 2,
      namePr: true,
      text: `Reviewed by ${myLogin}'s 🤖 - 2 comments on ${link}`
    }
  ]

  for (const { comments, namePr, text } of cases) {
    it(`says "${text}"`, () => {
      assert.equal(
        reviewedMessage({ login: myLogin, comments, pr: pullRequest, namePr }),
        text
      )
    })
  }
})
