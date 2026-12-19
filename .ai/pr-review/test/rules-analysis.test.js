import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, describe, it } from 'node:test'

import { config } from '../src/config.js'
import {
  analysisWindow,
  earlierCounts,
  latestRulesAnalysis,
  missingRules,
  saveAnalysis
} from '../src/rules-analysis.js'
import { ruleSections } from '../src/rule-sections.js'
import {
  blockerFinding,
  branchRef,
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

describe('analysisWindow', () => {
  const uncoveredFinding = {
    ...blockerFinding,
    rule: null,
    ruleStatus: 'missing'
  }
  const logs = logsOf([
    loggedReview({
      findings: [blockerFinding, uncoveredFinding],
      date: dayBefore
    }),
    loggedReview({ findings: [blockerFinding, uncoveredFinding] }),
    loggedReview({ findings: [blockerFinding], date: nextDay })
  ])
  const datesOf = (findings) =>
    findings.map(({ date, rule }) => [date, rule === null ? null : 'rule'])

  it('keeps the findings and reviews after the last applied analysis, counting its day as before', () => {
    const window = analysisWindow({
      ...logs,
      since: dayBefore,
      lastChanged: new Map()
    })

    assert.deepEqual(datesOf(window.findings), [
      [reviewDate, 'rule'],
      [reviewDate, null],
      [nextDay, 'rule']
    ])
    assert.deepEqual(
      window.reviews.map(({ date }) => date),
      [reviewDate, nextDay]
    )
    assert.deepEqual(datesOf(window.earlier), [
      [dayBefore, 'rule'],
      [dayBefore, null]
    ])
  })

  it('leaves out findings from before a later edit to the rule they cite, as they were found against its old wording', () => {
    const window = analysisWindow({
      ...logs,
      since: dayBefore,
      lastChanged: new Map([[blockerFinding.rule, reviewDate]])
    })

    assert.deepEqual(datesOf(window.findings), [
      [reviewDate, null],
      [nextDay, 'rule']
    ])
    assert.equal(window.earlier.length, 3)
  })

  it('keeps every finding before an analysis has been applied, less those from before an edit to their rule', () => {
    const window = analysisWindow({
      ...logs,
      since: null,
      lastChanged: new Map([[blockerFinding.rule, dayBefore]])
    })

    assert.equal(window.findings.length, 4)
    assert.equal(window.reviews.length, 3)
    assert.deepEqual(datesOf(window.earlier), [[dayBefore, 'rule']])
  })
})

describe('earlierCounts', () => {
  it("counts each pattern's findings and PRs before the window, most findings first, leaving out one-offs", () => {
    const { findings } = logsOf([
      loggedReview({ findings: [blockerFinding] }),
      loggedReview({
        ref: branchRef,
        findings: [blockerFinding, { ...blockerFinding, ruleStatus: 'one-off' }]
      }),
      loggedReview({ findings: [{ ...blockerFinding, rule: null }] })
    ])

    assert.deepEqual(earlierCounts(findings), [
      {
        category: blockerFinding.category,
        rule: blockerFinding.rule,
        ruleStatus: blockerFinding.ruleStatus,
        findings: 2,
        prs: 2
      },
      {
        category: blockerFinding.category,
        rule: null,
        ruleStatus: blockerFinding.ruleStatus,
        findings: 1,
        prs: 1
      }
    ])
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
