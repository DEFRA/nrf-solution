import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, it } from 'node:test'

import {
  appendRecords,
  findingIdOf,
  findingMarker,
  findingRecords,
  invalidFields,
  isProductionRef,
  localDateOf,
  outcomeRecords,
  readRecords,
  recordedIds,
  repeatRecords,
  reviewRecord,
  ruleFileOf,
  rulesVersionOf,
  summariseInsights,
  unrecordedFindings,
  withIds,
  withoutRepeatedFindings
} from '../src/insights.js'
import {
  agentThread,
  blockerFinding,
  branchRef,
  findingId,
  headSha,
  nitFinding,
  prRef,
  pullRequest,
  reviewDate,
  rulesFile,
  suggestionFinding
} from './fixtures.js'
import { useTempDir } from './helpers.js'

const date = reviewDate

describe('invalidFields', () => {
  it('accepts a classified finding without a comment', () => {
    const { comment, startLine, ...uncommented } = blockerFinding

    assert.deepEqual(invalidFields(uncommented), [])
  })

  it('names the fields that are missing or not one of their allowed values', () => {
    const { area, ...withoutArea } = blockerFinding

    assert.deepEqual(
      invalidFields({ ...withoutArea, severity: 'major', line: 'twelve' }),
      ['line', 'severity', 'area']
    )
  })
})

describe('reviewRecord', () => {
  const review = {
    date,
    ref: prRef,
    stage: /** @type {const} */ ('pr'),
    source: /** @type {const} */ ('review'),
    findings: [blockerFinding]
  }

  it('counts the findings, and notes how and what it reviewed', () => {
    const context = {
      model: 'opus',
      effort: 'low',
      rulesVersion: 'abc123def456',
      headSha,
      linesChanged: 40
    }

    assert.deepEqual(reviewRecord({ ...review, ...context }), {
      date,
      ref: prRef,
      stage: 'pr',
      source: 'review',
      findings: 1,
      ...context
    })
  })

  it('leaves out what it was not told', () => {
    assert.deepEqual(
      Object.keys(
        reviewRecord({ ...review, rulesVersion: null, model: undefined })
      ),
      ['date', 'ref', 'stage', 'source', 'findings']
    )
  })
})

describe('unrecordedFindings', () => {
  const recordsOn = (ref) =>
    findingRecords({
      findings: [blockerFinding],
      ref,
      stage: 'coding',
      headSha,
      rulesVersion: null,
      source: 'skill',
      date
    })

  it('leaves out a finding already recorded on the same branch, but not one on another', () => {
    const existing = recordsOn(branchRef)

    assert.deepEqual(
      unrecordedFindings({ records: recordsOn(branchRef), existing }),
      []
    )
    assert.equal(
      unrecordedFindings({ records: recordsOn(prRef), existing }).length,
      1
    )
  })
})

describe('recordedIds', () => {
  const recordOf = (finding) =>
    findingRecords({
      findings: [finding],
      ref: prRef,
      stage: 'pr',
      headSha,
      rulesVersion: null,
      source: 'skill',
      date
    })

  it("gives a finding recorded before the earlier record's ID, and a new one its own", () => {
    const existing = recordOf(blockerFinding)
    const records = [
      ...recordOf(blockerFinding),
      ...recordOf(suggestionFinding)
    ]

    assert.deepEqual(recordedIds({ records, existing }), [
      existing[0].id,
      records[1].id
    ])
  })
})

describe('withoutRepeatedFindings', () => {
  const recordOf = ({ finding, id }) =>
    findingRecords({
      findings: [{ ...finding, id }],
      ref: prRef,
      stage: 'pr',
      headSha,
      rulesVersion: null,
      source: 'review',
      date
    })[0]

  it('counts a repeat once, under the finding posted first, but keeps it when that one was never recorded', () => {
    const first = recordOf({ finding: blockerFinding, id: findingId })
    const repeat = recordOf({ finding: blockerFinding, id: 'f9e8d7' })
    const orphan = recordOf({ finding: suggestionFinding, id: 'c0ffee' })
    const repeats = repeatRecords({
      links: [
        { findingId: repeat.id, repeatOf: first.id },
        { findingId: orphan.id, repeatOf: 'not-recorded' },
        { findingId: first.id, repeatOf: first.id }
      ],
      pr: pullRequest,
      date
    })

    assert.equal(repeats.length, 2)
    assert.deepEqual(
      withoutRepeatedFindings({
        findings: [first, repeat, orphan],
        repeats
      }),
      [first, orphan]
    )
  })
})

describe('localDateOf', () => {
  it('gives the local date, padded', () => {
    assert.equal(localDateOf(new Date(2026, 8, 5, 0, 30)), '2026-09-05')
  })
})

describe('withIds', () => {
  it('gives each finding its own ID, keeping one it already has', () => {
    const [first, second, kept] = withIds([
      blockerFinding,
      suggestionFinding,
      { ...nitFinding, id: findingId }
    ])

    assert.match(first.id, /^[0-9a-f]{12}$/)
    assert.notEqual(first.id, second.id)
    assert.equal(kept.id, findingId)
  })
})

describe('findingIdOf', () => {
  it('reads the ID back from a comment ending in its marker', () => {
    assert.equal(
      findingIdOf(`${blockerFinding.comment}\n\n${findingMarker(findingId)}`),
      findingId
    )
  })

  it('finds none in a comment posted before findings had IDs', () => {
    assert.equal(findingIdOf(blockerFinding.comment), null)
  })
})

describe('findingRecords', () => {
  it('records each finding with where and against which rules it was found, but not its comment', () => {
    const [record] = findingRecords({
      findings: [{ ...blockerFinding, id: findingId }],
      ref: prRef,
      stage: 'pr',
      headSha,
      rulesVersion: '0123456789ab',
      source: 'review',
      date
    })

    assert.deepEqual(record, {
      id: findingId,
      date,
      ref: prRef,
      stage: 'pr',
      headSha,
      rulesVersion: '0123456789ab',
      source: 'review',
      file: blockerFinding.file,
      line: blockerFinding.line,
      severity: 'blocker',
      concern: 'correctness',
      ruleNotFollowed: true,
      area: 'javascript',
      preventableBy: 'rule',
      category: blockerFinding.category,
      rule: blockerFinding.rule,
      ruleFile: rulesFile,
      ruleStatus: 'covered',
      summary: blockerFinding.summary,
      proposedRule: null
    })
  })

  it('has no rule file for a finding no rule covers', () => {
    const [record] = findingRecords({
      findings: [suggestionFinding],
      ref: prRef,
      stage: 'pr',
      headSha,
      rulesVersion: null,
      source: 'recheck',
      date
    })

    assert.equal(record.ruleFile, null)
  })
})

describe('outcomeRecords', () => {
  it("records each thread's outcome against the finding it was posted from", () => {
    const outcomes = outcomeRecords({
      decisions: [
        { id: 'T1', status: 'resolved', reply: 'Fixed.', outcome: 'fixed' },
        {
          id: 'T2',
          status: 'not-addressed',
          reply: 'Still there.',
          outcome: 'disputed'
        }
      ],
      threads: [
        agentThread({ id: 'T1', findingId: 'f1' }),
        agentThread({ id: 'T2', findingId: 'f2' })
      ],
      pr: pullRequest,
      date
    })

    assert.deepEqual(outcomes, [
      {
        findingId: 'f1',
        date,
        pr: prRef,
        outcome: 'fixed',
        status: 'resolved'
      },
      {
        findingId: 'f2',
        date,
        pr: prRef,
        outcome: 'disputed',
        status: 'not-addressed'
      }
    ])
  })

  it('records an untouched thread as ignored once there are new commits', () => {
    const outcomes = outcomeRecords({
      decisions: [
        { id: 'T1', status: 'unchanged', reply: '', outcome: 'ignored' }
      ],
      threads: [agentThread({ id: 'T1', findingId: 'f1' })],
      pr: pullRequest,
      date
    })

    assert.deepEqual(outcomes, [
      {
        findingId: 'f1',
        date,
        pr: prRef,
        outcome: 'ignored',
        status: 'unchanged'
      }
    ])
  })

  it('skips threads with no outcome, threads without a finding ID, and a second decision on a thread', () => {
    const outcomes = outcomeRecords({
      decisions: [
        { id: 'T1', status: 'unchanged', reply: '', outcome: null },
        { id: 'T2', status: 'resolved', reply: 'Fixed.', outcome: 'fixed' },
        { id: 'T3', status: 'resolved', reply: 'Fixed.', outcome: 'fixed' },
        { id: 'T3', status: 'not-addressed', reply: '', outcome: 'ignored' }
      ],
      threads: [
        agentThread({ id: 'T1', findingId: 'f1' }),
        agentThread({ id: 'T2' }),
        agentThread({ id: 'T3', findingId: 'f3' })
      ],
      pr: pullRequest,
      date
    })

    assert.deepEqual(
      outcomes.map(({ findingId: id, outcome }) => ({ id, outcome })),
      [{ id: 'f3', outcome: 'fixed' }]
    )
  })
})

describe('summariseInsights', () => {
  const records = findingRecords({
    findings: [
      { ...blockerFinding, id: 'f1' },
      { ...suggestionFinding, id: 'f2' },
      { ...nitFinding, id: 'f3' }
    ],
    ref: prRef,
    stage: 'pr',
    headSha,
    rulesVersion: null,
    source: 'review',
    date
  })

  it("tallies findings by each classification, with each one's latest outcome", () => {
    const summary = summariseInsights({
      findings: records,
      outcomes: [
        { findingId: 'f1', outcome: 'ignored' },
        { findingId: 'f1', outcome: 'fixed' },
        { findingId: 'f3', outcome: 'disputed' }
      ]
    })

    assert.equal(summary.findings, 3)
    assert.equal(summary.withOutcome, 2)
    assert.deepEqual(summary.by.severity, {
      blocker: { count: 1, fixed: 1, disputed: 0, ignored: 0 },
      suggestion: { count: 1, fixed: 0, disputed: 0, ignored: 0 },
      nit: { count: 1, fixed: 0, disputed: 1, ignored: 0 }
    })
    assert.deepEqual(Object.keys(summary.by.category), [
      blockerFinding.category,
      suggestionFinding.category,
      nitFinding.category
    ])
    assert.deepEqual(summary.by.ruleFile, {
      [rulesFile]: { count: 1, fixed: 1, disputed: 0, ignored: 0 },
      none: { count: 2, fixed: 0, disputed: 1, ignored: 0 }
    })
    assert.deepEqual(summary.ruleNotFollowed, {
      count: 1,
      fixed: 1,
      disputed: 0,
      ignored: 0
    })
  })

  it('counts 0 for each value no finding has yet', () => {
    const summary = summariseInsights({ findings: records, outcomes: [] })
    const noFindings = { count: 0, fixed: 0, disputed: 0, ignored: 0 }

    assert.deepEqual(summary.by.concern.security, noFindings)
    assert.deepEqual(summary.by.stage.coding, noFindings)
  })
})

describe('insights files', () => {
  const tempDir = useTempDir({ prefix: 'insights-' })

  it('adds records to a JSON Lines file and reads them back', async () => {
    const file = join(tempDir(), 'findings.jsonl')

    await appendRecords({ file, records: [{ id: 'f1' }] })
    await appendRecords({ file, records: [] })
    await appendRecords({ file, records: [{ id: 'f2' }, { id: 'f3' }] })

    assert.deepEqual(await readRecords(file), [
      { id: 'f1' },
      { id: 'f2' },
      { id: 'f3' }
    ])
  })

  it('reads no records from a file that does not exist', async () => {
    assert.deepEqual(await readRecords(join(tempDir(), 'missing.jsonl')), [])
  })

  it('versions the rules by their content', async () => {
    const rulesDir = join(tempDir(), 'rules')
    await mkdir(rulesDir)
    await writeFile(join(rulesDir, 'tests.md'), '# Tests\n')
    const first = await rulesVersionOf(rulesDir)

    await writeFile(join(rulesDir, 'tests.md'), '# Tests\n\n- A new rule\n')
    const second = await rulesVersionOf(rulesDir)

    assert.match(first, /^[0-9a-f]{12}$/)
    assert.notEqual(first, second)
    assert.equal(await rulesVersionOf(join(tempDir(), 'no-rules')), null)
  })
})

describe('ruleFileOf', () => {
  it('gives the file a rule is in, without any folder a review names it with', () => {
    assert.equal(ruleFileOf('tests.md > Fixtures'), 'tests.md')
    assert.equal(
      ruleFileOf('impact-assessor .ai/rules/python-fastapi.md > Code Style'),
      'python-fastapi.md'
    )
  })

  it('gives none for a lint setting, or no rule', () => {
    assert.equal(ruleFileOf('lint: no-unused-vars'), null)
    assert.equal(ruleFileOf(null), null)
  })
})

describe('isProductionRef', () => {
  it("counts a product repo's PRs and branches, but not the tooling repo's", () => {
    assert.equal(isProductionRef(prRef), true)
    assert.equal(isProductionRef(branchRef), true)
    assert.equal(isProductionRef('nrf-solution#180'), false)
    assert.equal(isProductionRef('nrf-solution@pr-review-dashboard'), false)
  })
})
