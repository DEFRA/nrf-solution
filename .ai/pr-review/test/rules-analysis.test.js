import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, it } from 'node:test'

import {
  analysisTools,
  analysisWindow,
  earlierCounts,
  missingRules
} from '../src/rules-analysis.js'
import { readAllRuleSections, ruleSections } from '../src/rule-sections.js'
import {
  blockerFinding,
  branchRef,
  frontendPath,
  loggedReview,
  logsOf,
  nextDay,
  previousDay,
  pythonRepoPath,
  renamedRule,
  reviewDate,
  rulesFile,
  rulesUpdate
} from './fixtures.js'
import { useTempDir } from './helpers.js'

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
const updateDayBefore = {
  ...rulesUpdate,
  at: `${dayBefore}T18:00:00.000Z`,
  day: dayBefore
}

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

describe('readAllRuleSections', () => {
  const tempDir = useTempDir({ prefix: 'rule-sections-' })

  it("finds a submodule's own rules by file alone or by path, nrf-solution's coming first", async () => {
    const cwd = tempDir()
    /**
     * @param {{ repo: string, files: Record<string, string> }} rules - The repo's folder, and its rules files' text by name
     * @returns {Promise<void>}
     */
    const writeRules = async ({ repo, files }) => {
      const dir = join(cwd, repo, 'rules')
      await mkdir(dir, { recursive: true })
      for (const [file, text] of Object.entries(files)) {
        await writeFile(join(dir, file), text)
      }
    }
    await writeRules({ repo: '', files: { 'index.md': '# Rules' } })
    await writeRules({
      repo: pythonRepoPath,
      files: { 'index.md': '# Rules', 'python.md': '# Testing' }
    })

    const sections = await readAllRuleSections({
      cwd,
      rulesPath: 'rules',
      submodules: [pythonRepoPath, 'no-rules']
    })

    assert.equal(sections.get('python.md > Testing').repo, pythonRepoPath)
    assert.equal(
      sections.get(`${pythonRepoPath}/rules/python.md > Testing`).repo,
      pythonRepoPath
    )
    assert.equal(sections.get('index.md > Rules').repo, undefined)
  })
})

describe('analysisTools', () => {
  it("reads history in nrf-solution and each submodule, and can't change either", () => {
    const tools = analysisTools([frontendPath])

    assert.ok(tools.includes('Bash(git show:*)'))
    assert.ok(tools.includes('Bash(git -C frontend show:*)'))
    assert.ok(
      tools.every((tool) =>
        /^(Read|Grep|Glob)\(\.\/|^Bash\(git (-C frontend )?(show|log|diff|blame|ls-files):/.test(
          tool
        )
      )
    )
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

  it('keeps the findings and reviews after the last rules update, counting its day as before for records without a time', () => {
    const window = analysisWindow({
      ...logs,
      update: updateDayBefore,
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
      update: updateDayBefore,
      lastChanged: new Map([[blockerFinding.rule, reviewDate]])
    })

    assert.deepEqual(datesOf(window.findings), [
      [reviewDate, null],
      [nextDay, 'rule']
    ])
    assert.equal(window.earlier.length, 3)
  })

  it('keeps every finding before any rules update, less those from before an edit to their rule', () => {
    const window = analysisWindow({
      ...logs,
      update: null,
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
