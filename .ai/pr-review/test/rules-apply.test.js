import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { after, before, describe, it, mock } from 'node:test'

import { config } from '../src/config.js'
import { readRecords } from '../src/insights.js'
import {
  appliedReport,
  applyRuleChanges,
  changesOutsideRules,
  checkRulesCheckout,
  editRules,
  prepareToApply
} from '../src/rules-apply.js'
import {
  backendPath,
  blockerFinding,
  frontendPath,
  nextDay,
  nextLibraryVersion,
  pullRequest,
  refusedWith,
  renamedRule,
  savedAnalysis,
  solutionRepo,
  staleAnalysisId,
  whySection
} from './fixtures.js'
import { useTempDir } from './helpers.js'

const changes = {
  made: '- Merged two rules',
  notDone: '- A lint setting',
  why: [{ repo: solutionRepo, section: whySection }],
  targets: { rules: [renamedRule], categories: ['import-order'] }
}
const { snapshot } = savedAnalysis

/**
 * A git that answers each command by its first argument, as `run` does:
 * resolving with its output, or rejecting as a non-zero exit.
 * @param {Record<string, string | Error>} answers - What each git command answers
 * @returns {import('node:test').Mock<(command: string, args: string[]) => Promise<string>>} The git
 */
const gitAnswering = (answers) =>
  mock.fn(async ({ args: [subcommand] }) => {
    const answer = answers[subcommand] ?? ''
    if (answer instanceof Error) throw answer
    return answer
  })

describe('checkRulesCheckout', () => {
  it('passes rules with nothing uncommitted that match the commit of main the analysis read', async () => {
    const git = gitAnswering({})
    const readSha = 'abc123'

    await checkRulesCheckout({ readSha, cwd: '.', git })

    assert.deepEqual(
      git.mock.calls.map(
        ({
          arguments: [
            {
              args: [subcommand]
            }
          ]
        }) => subcommand
      ),
      ['status', 'fetch', 'diff']
    )
    const [status, , diff] = git.mock.calls.map(
      ({ arguments: [{ args }] }) => args
    )
    assert.ok(diff.includes(readSha))
    // Everything it edits must be committed; only the rules and AGENTS.md
    // must match main, as a branch can carry its own skills and docs.
    for (const path of ['.ai/rules', '.ai/skills', 'docs', 'README.md']) {
      assert.ok(status.includes(path), path)
    }
    assert.ok(diff.includes('AGENTS.md') && !diff.includes('.ai/skills'))
  })

  it("refuses when it can't fetch main to compare with", async () => {
    await assert.rejects(
      checkRulesCheckout({
        cwd: '.',
        git: gitAnswering({ fetch: new Error('git fetch exited 128') })
      }),
      refusedWith(/Couldn't fetch main/)
    )
  })

  it('refuses rules with uncommitted changes, so the edits can be reviewed alone', async () => {
    await assert.rejects(
      checkRulesCheckout({
        cwd: '.',
        git: gitAnswering({ status: ' M .ai/rules/tests.md\n' })
      }),
      refusedWith(/uncommitted changes/)
    )
  })

  it('refuses rules that differ from main, which the analysis read', async () => {
    await assert.rejects(
      checkRulesCheckout({
        cwd: '.',
        git: gitAnswering({ diff: new Error('git diff exited 1') })
      }),
      refusedWith(/differ from what the analysis read/)
    )
  })
})

describe('changesOutsideRules', () => {
  it("lists what's uncommitted and untracked, leaving out the rules, the insights logs and submodules", async () => {
    const git = gitAnswering({
      diff: 'diff --git a/x',
      'ls-files': 'new.md\n'
    })

    assert.equal(
      await changesOutsideRules({ cwd: '.', git }),
      'diff --git a/xnew.md\n'
    )
    for (const {
      arguments: [{ args }]
    } of git.mock.calls) {
      for (const path of [
        '.ai/rules',
        '.ai/skills',
        'docs',
        '.claude/CLAUDE.md'
      ]) {
        assert.ok(args.includes(`:(exclude)${path}`), path)
      }
      assert.ok(args.includes(':(exclude).ai/pr-review/insights'))
    }
    assert.ok(
      git.mock.calls[0].arguments[0].args.includes('--ignore-submodules')
    )
  })
})

describe('editRules', () => {
  const onStep = () => {}
  const frontend = {
    path: frontendPath,
    lint: ['Bash(npm --prefix frontend run lint*)']
  }
  const busyRepo = backendPath
  const skipped = [
    { path: busyRepo, reason: 'it has uncommitted changes on main' }
  ]
  const repos = async () => ({ clean: [frontend], skipped })
  const nothing = async () => ''

  it('asks the model in this checkout, editing the rules and the submodules on the latest main, and says which it changed and which it left alone, and the Why section for each PR', async () => {
    const ask = mock.fn(async () => changes)
    const changed = mock.fn(async () => [frontend.path])

    assert.deepEqual(
      await editRules({
        analysis: savedAnalysis,
        onStep,
        ask,
        repos,
        outside: nothing,
        inRepos: nothing,
        changed,
        categories: async () => ['import-order']
      }),
      {
        ...changes,
        harness: 'claude',
        repos: [frontend.path],
        onMain: [frontend.path],
        skipped
      }
    )
    const [{ cwd, tools, access, prompt, schema }] = ask.mock.calls[0].arguments
    assert.equal(cwd, config.solutionDir)
    assert.ok(schema.required.includes('why'))
    // A contract with the Claude CLI: editing only the rules, skills, agents,
    // docs and agent files here and the clean submodule, and running only its
    // lint. Not the bridge itself.
    assert.deepEqual(tools.allowed, [
      'Read(./**)',
      'Grep(./**)',
      'Glob(./**)',
      'Edit(./.ai/rules/**)',
      'Write(./.ai/rules/**)',
      'Edit(./.ai/skills/**)',
      'Write(./.ai/skills/**)',
      'Edit(./.ai/agents/**)',
      'Write(./.ai/agents/**)',
      'Edit(./docs/**)',
      'Write(./docs/**)',
      'Edit(./AGENTS.md)',
      'Edit(./.claude/CLAUDE.md)',
      'Edit(./README.md)',
      'Edit(./frontend/**)',
      'Write(./frontend/**)',
      'Bash(npm --prefix frontend run lint*)'
    ])
    // The same, for Codex's sandbox.
    assert.deepEqual(access, {
      write: [
        '.ai/rules',
        '.ai/skills',
        '.ai/agents',
        'docs',
        'AGENTS.md',
        '.claude/CLAUDE.md',
        'README.md',
        'frontend'
      ]
    })
    assert.ok(prompt.includes(savedAnalysis.report))
    assert.ok(prompt.includes('`npm --prefix frontend run lint*`'))
    assert.ok(prompt.includes('chosen from these: `import-order`'))
    assert.ok(prompt.includes(`\`${busyRepo}\` (${skipped[0].reason})`))
    assert.deepEqual(changed.mock.calls[0].arguments, [
      { paths: [frontend.path] }
    ])
  })

  it("fails if anything it may not change changed while the model ran: outside the rules, or in a submodule it couldn't switch to main", async () => {
    for (const [outside, inRepos] of [
      [
        ['', ' M package.json'],
        ['', '']
      ],
      [
        ['', ''],
        ['', `${busyRepo}\n M src/index.js`]
      ]
    ]) {
      await assert.rejects(
        editRules({
          analysis: savedAnalysis,
          onStep,
          ask: async () => changes,
          repos,
          outside: async () => outside.shift(),
          inRepos: async () => inRepos.shift(),
          changed: async () => [],
          categories: async () => []
        }),
        /it may not change changed/
      )
    }
  })
})

describe('applying an analysis', () => {
  const saved = {}
  const tempDir = useTempDir({ prefix: 'rules-apply-' })

  before(() => {
    const dir = tempDir()
    for (const key of ['ruleRenamesFile', 'appliedAnalysesDir']) {
      saved[key] = config[key]
    }
    config.ruleRenamesFile = join(dir, 'rule-renames.jsonl')
    config.appliedAnalysesDir = join(dir, 'applied-analyses')
  })

  after(() => {
    Object.assign(config, saved)
  })

  const check = async () => {}

  it('refuses before there is an analysis', async () => {
    await assert.rejects(
      prepareToApply({ analysis: null, id: savedAnalysis.id, check }),
      refusedWith(/no analysis to apply/)
    )
  })

  it("refuses one that's no longer the latest, and checks the checkout's rules for the latest", async () => {
    const checked = mock.fn(check)

    await assert.rejects(
      prepareToApply({ analysis: savedAnalysis, id: staleAnalysisId, check }),
      refusedWith(/newer analysis has finished/)
    )
    assert.deepEqual(
      await prepareToApply({
        analysis: savedAnalysis,
        id: savedAnalysis.id,
        check: checked
      }),
      savedAnalysis
    )
    assert.equal(checked.mock.callCount(), 1)
  })

  // Stand-ins, as the real ones push to GitHub from this checkout.
  const repoPr = { repo: frontendPath, url: pullRequest.url }
  const solutionPr = { repo: solutionRepo, problem: 'git push exited 1' }
  const release = { version: nextLibraryVersion, services: [frontendPath] }
  const openInRepos = async () => ({ prs: [repoPr], release })

  it('makes the rule changes, opens the PRs in the repos, saves the renames, and the report and the snapshot dated today beside each other, then opens the PR with them', async () => {
    const edit = mock.fn(async () => changes)
    const openInSolution = mock.fn(async () => solutionPr)
    const onStep = () => {}

    const applied = await applyRuleChanges({
      analysis: savedAnalysis,
      onStep,
      edit,
      openInRepos,
      openInSolution,
      now: new Date(2026, 11, 17, 9)
    })

    assert.deepEqual(edit.mock.calls[0].arguments, [
      { analysis: savedAnalysis, onStep }
    ])
    assert.deepEqual(await readRecords(config.ruleRenamesFile), [
      { date: nextDay, from: blockerFinding.rule, to: renamedRule }
    ])
    assert.equal(applied.appliedOn, nextDay)
    assert.deepEqual(applied.changes, {
      ...changes,
      prs: [repoPr, solutionPr]
    })
    assert.deepEqual(openInSolution.mock.calls[0].arguments[0].release, release)
    assert.equal(
      await readFile(
        join(config.appliedAnalysesDir, `${savedAnalysis.id}.md`),
        'utf8'
      ),
      appliedReport({ ...applied, changes: { ...changes, prs: [repoPr] } })
    )
    assert.deepEqual(
      JSON.parse(
        await readFile(
          join(config.appliedAnalysesDir, `${savedAnalysis.id}.json`),
          'utf8'
        )
      ),
      { ...snapshot, date: nextDay, targets: changes.targets }
    )
  })

  it("doesn't save the renames in a submodule it left alone, whose rules keep their old names", async () => {
    config.ruleRenamesFile = join(tempDir(), 'skipped-renames.jsonl')
    const inRepo = (repo) => ({
      from: `${repo}.md > Old`,
      to: `${repo}.md > New`,
      repo
    })

    await applyRuleChanges({
      analysis: {
        ...savedAnalysis,
        renames: [inRepo(frontendPath), inRepo(backendPath)]
      },
      onStep: () => {},
      edit: async () => ({
        ...changes,
        skipped: [{ path: frontendPath, reason: 'it has uncommitted changes' }]
      }),
      openInRepos,
      openInSolution: async () => solutionPr,
      now: new Date(2026, 11, 17, 9)
    })

    assert.deepEqual(await readRecords(config.ruleRenamesFile), [
      { date: nextDay, from: 'backend.md > Old', to: 'backend.md > New' }
    ])
  })

  it('refuses one applied already', async () => {
    await assert.rejects(
      prepareToApply({
        analysis: { ...savedAnalysis, appliedOn: nextDay },
        id: savedAnalysis.id,
        check
      }),
      refusedWith(/was applied on/)
    )
  })
})

describe('appliedReport', () => {
  it('gives what was changed, where and what was left, the renames, the Why section for each PR, then the report under its own heading', () => {
    const report = appliedReport({
      ...savedAnalysis,
      report: '## Themes\n\nTests repeat literals.\n\n### Fixtures',
      mainSha: 'abc123',
      appliedOn: nextDay,
      changes: {
        ...changes,
        repos: [backendPath],
        prs: [
          { repo: backendPath, url: pullRequest.url },
          { repo: '../nrf-library', problem: '2 tests failed\nmore output' }
        ],
        skipped: [
          { path: frontendPath, reason: 'it has uncommitted changes on main' }
        ]
      }
    })

    assert.equal(
      report,
      [
        '# Reviews analysis of 2026-12-16',
        '',
        `- Made ${savedAnalysis.generatedAt}, from 15 PR reviews`,
        '- Read the rules at main abc123',
        `- Applied on ${nextDay}`,
        '- Lint or rule changes in backend, each in its own PR',
        `- Draft PR for backend: ${pullRequest.url}`,
        '- No PR opened for ../nrf-library: 2 tests failed',
        '- Left frontend alone: it has uncommitted changes on main',
        '',
        '## Changes made',
        '',
        changes.made,
        '',
        '## Not done',
        '',
        changes.notDone,
        '',
        '## Rule renames',
        '',
        `- \`${blockerFinding.rule}\` → \`${renamedRule}\``,
        '',
        '## Why sections for the PRs',
        '',
        '### nrf-solution',
        '',
        '- Fixtures: 27 findings',
        '',
        '## Analysis recommendations',
        '',
        '### Themes',
        '',
        'Tests repeat literals.',
        '',
        '#### Fixtures',
        ''
      ].join('\n')
    )
  })

  it('gives how long it took after the review count, and ends with its notes and the issues while it ran', () => {
    const report = appliedReport({
      ...savedAnalysis,
      appliedOn: nextDay,
      changes,
      durationMs: 774_484,
      notes: "- I couldn't run ESLint\n",
      issues: ['A Bash call was refused']
    })

    assert.match(report, /from 15 PR reviews\n- Took 13 minutes\n/)
    assert.ok(
      report.endsWith(
        [
          '## Notes from the analysis',
          '',
          "- I couldn't run ESLint",
          '',
          '## Issues while it ran',
          '',
          '- A Bash call was refused',
          ''
        ].join('\n')
      )
    )
  })

  it('says a run under a minute took one minute, and leaves the line out when the time is unknown', () => {
    const reportTaking = (durationMs) =>
      appliedReport({
        ...savedAnalysis,
        appliedOn: nextDay,
        changes,
        durationMs
      })

    assert.match(reportTaking(20_000), /\n- Took 1 minute\n/)
    assert.doesNotMatch(reportTaking(undefined), /- Took/)
  })
})
