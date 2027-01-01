import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, it, mock } from 'node:test'

import {
  analysisTools,
  analysisWindow,
  checkOutOtherRepos,
  earlierCounts,
  createPullRequestFinder,
  missingRules,
  uncoveredNits,
  raisedByPeople,
  wrongAssumptions,
  promptAudit,
  withPullRequestRefs
} from '../src/rules-analysis.js'
import { chooseHarness } from '../src/harness.js'
import { readAllRuleSections, ruleSections } from '../src/rule-sections.js'
import {
  blockerFinding,
  branchRef,
  frontendPath,
  frontendRepo,
  libraryRepo,
  loggedReview,
  logsOf,
  nextDay,
  nitFinding,
  otherPrRef,
  owner,
  previousDay,
  prRef,
  pullRequest,
  pythonRepoPath,
  renamedRule,
  reviewDate,
  rulesFile,
  rulesUpdate,
  suggestionFinding
} from './fixtures.js'
import { fakeLogger, useTempDir } from './helpers.js'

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

describe('checkOutOtherRepos', () => {
  it('goes ahead without a repo that fails, saying so', async () => {
    const logger = fakeLogger()

    const paths = await checkOutOtherRepos({
      repos: [libraryRepo, 'nrf-missing'],
      logger,
      checkOut: async ({ repo }) => {
        if (repo !== libraryRepo) throw new Error('Repository not found')
        return `repos/${repo}`
      }
    })

    assert.deepEqual(paths, ['repos/nrf-library'])
    assert.deepEqual(
      logger.warn.mock.calls.map(({ arguments: [message] }) => message),
      [
        "Couldn't check out nrf-missing, so the analysis goes without it: Repository not found"
      ]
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

describe('withPullRequestRefs', () => {
  it('names a branch by its PR where it has one, and keeps it where not', async () => {
    const withoutPr = `${frontendRepo}@spike`
    const pullRequestOf = mock.fn(async ({ branch }) =>
      branch === 'spike' ? null : pullRequest.number
    )

    const named = await withPullRequestRefs({
      records: [
        { ref: branchRef },
        { ref: branchRef },
        { ref: withoutPr },
        { ref: prRef },
        { ref: null }
      ],
      pullRequestOf
    })

    assert.deepEqual(
      named.map(({ ref }) => ref),
      [prRef, prRef, withoutPr, prRef, null]
    )
    assert.equal(pullRequestOf.mock.callCount(), 2)
  })
})

const logger = fakeLogger()

describe('createPullRequestFinder', () => {
  const [repo, branch] = branchRef.split('@')

  it("asks GitHub for the branch's latest PR, open or not, once", async () => {
    const gh = mock.fn(async () => `${pullRequest.number}\n`)
    const pullRequestOf = createPullRequestFinder({ owner, logger, gh })

    assert.equal(await pullRequestOf({ repo, branch }), pullRequest.number)
    assert.equal(await pullRequestOf({ repo, branch }), pullRequest.number)
    assert.equal(gh.mock.callCount(), 1)
    const { args } = gh.mock.calls[0].arguments[0]
    assert.deepEqual(args.slice(0, 8), [
      'pr',
      'list',
      '--repo',
      `${owner}/${repo}`,
      '--head',
      branch,
      '--state',
      'all'
    ])
  })

  it('gives none for a branch with no PR', async () => {
    const pullRequestOf = createPullRequestFinder({
      owner,
      logger,
      gh: async () => '\n'
    })

    assert.equal(await pullRequestOf({ repo, branch }), null)
  })

  it("gives none and warns when GitHub can't say", async () => {
    const warned = fakeLogger()
    const pullRequestOf = createPullRequestFinder({
      owner,
      logger: warned,
      gh: async () => {
        throw new Error('HTTP 502')
      }
    })

    assert.equal(await pullRequestOf({ repo, branch }), null)
    assert.equal(warned.warn.mock.callCount(), 1)
  })
})

describe('raisedByPeople', () => {
  it('lists each problem a person raised, one-offs too, and whether an agent reviewed the PR', () => {
    const oneOff = { ...suggestionFinding, ruleStatus: 'one-off' }
    const { findings, reviews } = logsOf([
      loggedReview({ findings: [blockerFinding] }),
      loggedReview({ source: 'human', findings: [oneOff] }),
      loggedReview({
        ref: otherPrRef,
        source: 'human',
        findings: [suggestionFinding]
      })
    ])

    const raised = raisedByPeople({ findings, reviews })

    assert.deepEqual(
      raised.map(({ ref, ruleStatus, agentReviewed }) => ({
        ref,
        ruleStatus,
        agentReviewed
      })),
      [
        { ref: prRef, ruleStatus: oneOff.ruleStatus, agentReviewed: true },
        {
          ref: otherPrRef,
          ruleStatus: suggestionFinding.ruleStatus,
          agentReviewed: false
        }
      ]
    )
    assert.equal(raised[0].summary, suggestionFinding.summary)
  })

  it("knows an agent reviewed the PR when its own review isn't logged here", () => {
    const { findings, reviews } = loggedReview({
      source: 'human',
      findings: [{ ...suggestionFinding, agentReviewed: true }]
    })

    assert.equal(raisedByPeople({ findings, reviews })[0].agentReviewed, true)
  })
})

describe('wrongAssumptions', () => {
  it('lists each finding a clearer spec would have prevented, and who raised it', () => {
    const assumption = { ...suggestionFinding, preventableBy: 'spec' }
    const { findings } = logsOf([
      loggedReview({ findings: [blockerFinding, assumption] }),
      loggedReview({ source: 'human', findings: [assumption] })
    ])

    assert.deepEqual(
      wrongAssumptions(findings).map(({ source, summary }) => ({
        source,
        summary
      })),
      ['review', 'human'].map((source) => ({
        source,
        summary: suggestionFinding.summary
      }))
    )
  })
})

describe('uncoveredNits', () => {
  it('lists the nits agents found that no rule covers, one-offs too, but not what people raised', () => {
    const nitsWith = (...statuses) =>
      statuses.map((ruleStatus) => ({ ...nitFinding, ruleStatus }))
    const { findings } = logsOf([
      loggedReview({
        findings: [
          ...nitsWith('one-off', 'missing', 'covered'),
          suggestionFinding
        ]
      }),
      loggedReview({ source: 'human', findings: nitsWith('one-off') })
    ])

    const { file, area, category, preventableBy, summary } = nitFinding
    const listed = { ref: prRef, file, area, category, preventableBy, summary }
    assert.deepEqual(uncoveredNits(findings), [listed, listed])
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

describe('promptAudit', () => {
  const audit = (ask) =>
    promptAudit({
      cwd: '.',
      tools: [],
      logger: fakeLogger(),
      onStep: () => {},
      ask
    })
  afterEach(() => chooseHarness('claude'))

  it("gives what Claude Code's audit found", async () => {
    assert.equal(
      await audit(async () => 'Two rules repeat'),
      'Two rules repeat'
    )
  })

  it('asks Codex for the same in full, as it has no such command', async () => {
    chooseHarness('codex')
    const ask = mock.fn(async () => '')

    await audit(ask)

    const [{ prompt, access }] = ask.mock.calls[0].arguments
    assert.match(prompt, /^Audit the instructions this checkout gives/)
    assert.deepEqual(access, {})
  })
})
