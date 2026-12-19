import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { currentRuleOf, withCurrentRules } from '../src/rule-renames.js'
import { blockerFinding, loggedReview, reviewDate } from './fixtures.js'

const firstRename = 'javascript.md > Logs'
const secondRename = 'errors.md > Logging errors'
const renames = [
  { date: reviewDate, from: blockerFinding.rule, to: firstRename },
  { date: reviewDate, from: firstRename, to: secondRename }
]

describe('currentRuleOf', () => {
  it('follows a rule through every rename since', () => {
    assert.equal(
      currentRuleOf({ rule: blockerFinding.rule, renames }),
      secondRename
    )
  })

  it('gives null for a rule that was dropped, and a rule never renamed as it is', () => {
    const dropped = [{ date: reviewDate, from: blockerFinding.rule, to: null }]

    assert.equal(
      currentRuleOf({ rule: blockerFinding.rule, renames: dropped }),
      null
    )
    assert.equal(currentRuleOf({ rule: secondRename, renames }), secondRename)
  })

  it('stops at a rename back to an earlier name, instead of looping', () => {
    const circular = [
      ...renames,
      { date: reviewDate, from: secondRename, to: blockerFinding.rule }
    ]

    assert.equal(
      currentRuleOf({ rule: blockerFinding.rule, renames: circular }),
      blockerFinding.rule
    )
  })
})

describe('withCurrentRules', () => {
  it("moves each finding to its rule's current name and file, keeping the rest", () => {
    const { findings } = loggedReview({ findings: [blockerFinding] })

    const [moved] = withCurrentRules({ findings, renames })

    assert.deepEqual(moved, {
      ...findings[0],
      rule: secondRename,
      ruleFile: 'errors.md'
    })
  })
})
