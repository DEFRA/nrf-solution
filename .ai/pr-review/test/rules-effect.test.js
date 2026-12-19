import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { rulesEffect } from '../src/rules-effect.js'
import { versionTimeline } from '../src/rules-versions.js'
import {
  blockerFinding,
  branchRef,
  loggedReview,
  logsOf,
  nextDay,
  prRef,
  previousDay,
  suggestionFinding
} from './fixtures.js'

const oldRules = 'aaaaaaaaaaaa'
const newRules = 'bbbbbbbbbbbb'
const lintCategory = suggestionFinding.category

/**
 * @param {{ logs: import('../src/insights.js').InsightLogs, version?: string, changedRules?: string[] | null, lintCategories?: string[] }} measure - The logs, the version to measure (the latest by default), the rules it changed and the lint categories applied with it
 * @returns {import('../src/rules-effect.js').RulesEffect | null} The effect
 */
const effectOf = ({ logs, version, changedRules = null, lintCategories }) => {
  const timeline = versionTimeline(logs.reviews)
  return rulesEffect({
    ...logs,
    timeline,
    version: timeline.find((v) => v.version === version) ?? timeline.at(-1),
    changedRules,
    lintCategories
  })
}

describe('rulesEffect', () => {
  it('says nothing until a review has recorded the rules it read', () => {
    const logs = logsOf([loggedReview({ findings: [blockerFinding] })])

    assert.equal(effectOf({ logs }), null)
  })

  it("gives the only version's numbers as a baseline, with nothing to compare yet", () => {
    const logs = logsOf([
      loggedReview({ findings: [blockerFinding], rulesVersion: oldRules })
    ])

    const effect = effectOf({ logs })

    assert.equal(effect.previous, null)
    assert.equal(effect.stages.pr.before.perReview, null)
    assert.equal(effect.stages.pr.after.perReview, 1)
  })

  it('compares findings per review under earlier rules with those under the version, at each stage, overall, by severity and for each rule changed', () => {
    const logs = logsOf([
      loggedReview({
        findings: [blockerFinding, suggestionFinding],
        rulesVersion: oldRules,
        date: previousDay
      }),
      loggedReview({ findings: [blockerFinding], rulesVersion: oldRules }),
      loggedReview({
        findings: [suggestionFinding],
        rulesVersion: newRules,
        date: nextDay
      }),
      loggedReview({ findings: [], rulesVersion: newRules, date: nextDay }),
      loggedReview({
        ref: branchRef,
        stage: 'coding',
        source: 'skill',
        findings: [blockerFinding],
        rulesVersion: newRules,
        date: nextDay
      }),
      loggedReview({
        source: 'recheck',
        findings: [blockerFinding],
        rulesVersion: newRules,
        date: nextDay
      })
    ])

    const effect = effectOf({
      logs,
      changedRules: [blockerFinding.rule],
      lintCategories: [lintCategory]
    })

    assert.equal(effect.previous.version, oldRules)
    assert.deepEqual(effect.stages.pr.before, {
      reviews: 2,
      findings: 3,
      perReview: 1.5,
      per100Lines: null,
      perReviewBySeverity: { blocker: 1, suggestion: 0.5, nit: 0 }
    })
    assert.equal(effect.stages.pr.after.perReview, 0.5)
    assert.equal(effect.stages.coding.after.perReview, 1)
    assert.deepEqual(effect.targets, [
      {
        kind: 'rule',
        name: blockerFinding.rule,
        coding: { before: null, after: 1 },
        pr: { before: 1, after: 0 }
      },
      {
        kind: 'category',
        name: lintCategory,
        coding: { before: null, after: 0 },
        pr: { before: 0.5, after: 0.5 }
      }
    ])
  })

  it('rates findings per 100 lines changed, over the reviews that recorded their size', () => {
    const logs = logsOf([
      loggedReview({
        findings: [blockerFinding, suggestionFinding],
        rulesVersion: oldRules,
        headSha: 'a'.repeat(40),
        linesChanged: 400
      }),
      loggedReview({
        findings: [blockerFinding],
        rulesVersion: oldRules,
        headSha: 'b'.repeat(40)
      })
    ])

    assert.equal(effectOf({ logs }).stages.pr.after.per100Lines, 0.5)
  })

  it('leaves out PR reviews of PRs opened before the version, as their code was written under the old rules', () => {
    const logs = logsOf([
      loggedReview({ findings: [], rulesVersion: oldRules }),
      loggedReview({
        findings: [blockerFinding],
        rulesVersion: newRules,
        date: nextDay,
        prOpenedAt: `${previousDay}T09:00:00Z`
      })
    ])

    const effect = effectOf({ logs })

    assert.equal(effect.openedBefore, 1)
    assert.equal(effect.stages.pr.after.reviews, 0)
    assert.equal(effect.stages.pr.after.findings, 0)
  })

  it('measures an earlier version when asked, and says when there are too few PR reviews under it to judge', () => {
    const logs = logsOf([
      loggedReview({ findings: [], rulesVersion: oldRules }),
      loggedReview({ findings: [], rulesVersion: newRules, date: nextDay })
    ])

    const effect = effectOf({ logs, version: oldRules })

    assert.equal(effect.version.version, oldRules)
    assert.equal(effect.previous, null)
    assert.equal(effect.enough, false)
    assert.equal(effect.needed, 10)
  })

  it('compares with only the last 15 reviews under earlier rules', () => {
    const logs = logsOf([
      ...Array.from({ length: 5 }, () =>
        loggedReview({
          findings: [blockerFinding],
          rulesVersion: oldRules,
          date: previousDay
        })
      ),
      ...Array.from({ length: 15 }, () =>
        loggedReview({ findings: [], rulesVersion: oldRules })
      ),
      loggedReview({
        ref: prRef,
        findings: [],
        rulesVersion: newRules,
        date: nextDay
      })
    ])

    const { before } = effectOf({ logs }).stages.pr

    assert.equal(before.reviews, 15)
    assert.equal(before.findings, 0)
  })
})
