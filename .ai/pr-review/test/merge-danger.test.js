import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { awaitsSignOff, parseMergeDanger } from '../src/merge-danger.js'
import {
  approvedReview,
  riskyMergeDanger,
  riskyMergeDangerBody,
  signedOffReview
} from './fixtures.js'

const section = (lines) => `## Merge Danger\n${lines}\n\n## Summary\n- Done`

describe('parseMergeDanger', () => {
  it('reads whether the change is reversible and its blast radius', () => {
    assert.deepEqual(parseMergeDanger(riskyMergeDangerBody), riskyMergeDanger)
  })

  it('needs no sign-off for a reversible change with a low or medium blast radius', () => {
    for (const radius of ['Low', 'Medium']) {
      const body = section(
        `**Reversible change:** yes\n**Blast Radius:** ${radius}`
      )

      assert.equal(parseMergeDanger(body).needsSignOff, false)
    }
  })

  it('needs a sign-off for any other blast radius, even a reversible change', () => {
    const body = section('**Reversible change:** yes\n**Blast Radius:** Wide')

    assert.equal(parseMergeDanger(body).needsSignOff, true)
  })

  it('accepts the colon outside the bold', () => {
    const body = section('**Reversible change**: Yes\n**Blast Radius**: low')

    assert.deepEqual(parseMergeDanger(body), {
      reversible: true,
      blastRadius: 'low',
      needsSignOff: false
    })
  })

  it('needs a sign-off when a field is missing or unreadable', () => {
    for (const lines of [
      '**Blast Radius:** Low',
      '**Reversible change:** yes',
      '**Reversible change:** N/A\n**Blast Radius:** Low',
      '**Reversible change:** yes\n**Blast Radius:** **Low**'
    ]) {
      assert.equal(parseMergeDanger(section(lines)).needsSignOff, true)
    }
  })

  it('reads only the Merge Danger section', () => {
    const body = `## Merge Danger\n**Reversible change:** yes\n\n## Notes\n**Blast Radius:** Low`

    assert.deepEqual(parseMergeDanger(body), {
      reversible: true,
      needsSignOff: true
    })
  })

  it('is undefined for a description without the section', () => {
    assert.equal(parseMergeDanger('## Summary\n- Done'), undefined)
    assert.equal(parseMergeDanger(undefined), undefined)
  })
})

describe('awaitsSignOff', () => {
  it('waits for an approval with a comment on a PR that needs a sign-off', () => {
    const awaits = (reviews) =>
      awaitsSignOff({ reviews, mergeDanger: riskyMergeDanger })

    assert.equal(awaits([approvedReview]), true)
    assert.equal(awaits([signedOffReview]), false)
  })

  it("doesn't wait on a PR that needs no sign-off or has no Merge Danger", () => {
    const reviews = [approvedReview]

    assert.equal(
      awaitsSignOff({
        reviews,
        mergeDanger: { ...riskyMergeDanger, needsSignOff: false }
      }),
      false
    )
    assert.equal(awaitsSignOff({ reviews }), false)
  })
})
