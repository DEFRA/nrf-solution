import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, describe, it } from 'node:test'

import { config } from '../src/config.js'
import { collatePatterns } from '../src/patterns.js'
import {
  latestRulesAnalysis,
  missingRules,
  ruleHistory,
  saveAnalysis,
  sinceRulesChanged
} from '../src/rules-analysis.js'
import { ruleSections } from '../src/rule-sections.js'
import {
  blockerFinding,
  loggedReview,
  logsOf,
  nextDay,
  previousDay,
  renamedRule,
  reviewDate,
  rulesFile,
  savedAnalysis,
  staleAnalysisId
} from './fixtures.js'

const rulesText = [
  '# JavaScript',
  '',
  '## Logging',
  '',
  '```sh',
  '# not a heading',
  '```',
  '',
  '### Errors',
  '',
  '## Naming',
  ''
].join('\n')
const dayBefore = previousDay

describe('ruleSections', () => {
  const sections = ruleSections([{ file: rulesFile, text: rulesText }])

  it("ends each heading's section before the next heading at its level or higher, taking in those below it", () => {
    assert.deepEqual(sections.get(blockerFinding.rule), {
      file: rulesFile,
      start: 3,
      end: 10
    })
    assert.deepEqual(sections.get(`${rulesFile} > Errors`), {
      file: rulesFile,
      start: 9,
      end: 10
    })
  })

  it('runs the last section to the end of the file, and skips lines in code blocks', () => {
    assert.equal(sections.get(`${rulesFile} > Naming`).end, 12)
    assert.equal(sections.has(`${rulesFile} > not a heading`), false)
  })
})

describe('missingRules', () => {
  it('lists rules findings cite that no heading matches, with how many cite each', () => {
    const renamedAway = { ...blockerFinding, rule: renamedRule }
    const { findings } = loggedReview({
      findings: [blockerFinding, renamedAway, renamedAway]
    })

    assert.deepEqual(
      missingRules({
        findings,
        sections: ruleSections([{ file: rulesFile, text: rulesText }])
      }),
      [{ rule: renamedAway.rule, findings: 2 }]
    )
  })
})

describe('ruleHistory', () => {
  const { findings } = logsOf([
    loggedReview({ findings: [blockerFinding], date: dayBefore }),
    loggedReview({ findings: [blockerFinding] }),
    loggedReview({ findings: [blockerFinding], date: nextDay })
  ])

  it("splits a rule's findings at its last change, counting the same day as before", () => {
    const [history] = ruleHistory({
      findings,
      lastChanged: new Map([[blockerFinding.rule, reviewDate]])
    })

    assert.deepEqual(history, {
      rule: blockerFinding.rule,
      lastChanged: reviewDate,
      before: { findings: 2, prs: 1 },
      after: { findings: 1, prs: 1 }
    })
  })

  it("counts every finding as before when the rule's last change isn't known", () => {
    const [history] = ruleHistory({ findings, lastChanged: new Map() })

    assert.deepEqual(history.after, { findings: 0, prs: 0 })
    assert.deepEqual(history.before, { findings: 3, prs: 1 })
  })

  it('leaves out findings no rule covers', () => {
    const { findings: uncovered } = loggedReview({
      findings: [{ ...blockerFinding, rule: null }]
    })

    assert.deepEqual(
      ruleHistory({ findings: uncovered, lastChanged: new Map() }),
      []
    )
  })
})

describe('sinceRulesChanged', () => {
  const uncoveredFinding = {
    ...blockerFinding,
    rule: null,
    ruleStatus: 'missing'
  }
  const { findings, reviews } = logsOf([
    loggedReview({
      findings: [blockerFinding, uncoveredFinding],
      date: dayBefore
    }),
    loggedReview({ findings: [blockerFinding, uncoveredFinding] }),
    loggedReview({ findings: [blockerFinding], date: nextDay })
  ])
  const { patterns } = collatePatterns({ findings, reviews })
  const sinceOf = ({ counted, rule }) =>
    counted.find((pattern) => pattern.rule === rule).sinceRulesChanged

  it("counts a pattern's findings after its rule last changed, and an uncovered pattern's after any rule last changed", () => {
    const counted = sinceRulesChanged({
      patterns,
      findings,
      lastChanged: new Map([[blockerFinding.rule, reviewDate]]),
      rulesLastChanged: dayBefore
    })

    assert.deepEqual(sinceOf({ counted, rule: blockerFinding.rule }), {
      since: reviewDate,
      findings: 1,
      prs: 1
    })
    assert.deepEqual(sinceOf({ counted, rule: null }), {
      since: dayBefore,
      findings: 1,
      prs: 1
    })
  })

  it('counts every finding when no change date is known', () => {
    const counted = sinceRulesChanged({
      patterns,
      findings,
      lastChanged: new Map(),
      rulesLastChanged: null
    })

    assert.deepEqual(sinceOf({ counted, rule: blockerFinding.rule }), {
      since: null,
      findings: 3,
      prs: 1
    })
    assert.deepEqual(sinceOf({ counted, rule: null }), {
      since: null,
      findings: 2,
      prs: 1
    })
  })
})

describe('latestRulesAnalysis', () => {
  const saved = config.rulesAnalysesDir
  let dir

  before(async () => {
    dir = await mkdtemp(join(tmpdir(), 'rules-analysis-'))
    config.rulesAnalysesDir = join(dir, 'analyses')
  })

  after(async () => {
    config.rulesAnalysesDir = saved
    await rm(dir, { recursive: true, force: true })
  })

  it('reads none before there has been one, then the latest saved', async () => {
    assert.equal(await latestRulesAnalysis(), null)

    await saveAnalysis({ ...savedAnalysis, id: staleAnalysisId })
    await saveAnalysis(savedAnalysis)

    assert.deepEqual(await latestRulesAnalysis(), savedAnalysis)
  })
})
