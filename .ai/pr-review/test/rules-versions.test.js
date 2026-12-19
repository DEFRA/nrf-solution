import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, describe, it } from 'node:test'

import { rulesVersionOf } from '../src/insights.js'
import {
  changedRules,
  measureRulesVersion,
  ruleCommits,
  versionTimeline
} from '../src/rules-versions.js'
import {
  blockerFinding,
  loggedReview,
  logsOf,
  nextDay,
  previousDay
} from './fixtures.js'
import { git } from './git.js'

const firstRules = '# Logging\n\nPass the error.\n\n## Levels\n\nUse warn.\n'
const secondRules =
  '# Logging\n\nPass the error.\n\n## Levels\n\nUse warn for retries.\n'

describe('versionTimeline', () => {
  it('gives each rules version reviews read, in the order first read, with how many read it', () => {
    const { reviews } = logsOf([
      loggedReview({ findings: [], date: previousDay }),
      loggedReview({ findings: [], rulesVersion: 'aaa', date: previousDay }),
      loggedReview({ findings: [], rulesVersion: 'bbb', date: nextDay }),
      loggedReview({ findings: [], rulesVersion: 'aaa', date: nextDay })
    ])

    assert.deepEqual(versionTimeline(reviews), [
      { version: 'aaa', firstSeen: previousDay, reviews: 2 },
      { version: 'bbb', firstSeen: nextDay, reviews: 1 }
    ])
  })
})

describe('rules versions in git', () => {
  let cwd
  let cacheFile
  const versions = []
  const commits = []

  /** Commits the rules as they are, noting their version and commit. */
  const commitRules = async ({ text, subject }) => {
    writeFileSync(join(cwd, '.ai/rules/logging.md'), text)
    git({ cwd, args: ['add', '.'] })
    git({ cwd, args: ['commit', '-m', subject] })
    versions.push(await rulesVersionOf(join(cwd, '.ai/rules')))
    commits.push(git({ cwd, args: ['rev-parse', '--short', 'HEAD'] }))
  }

  before(async () => {
    cwd = mkdtempSync(join(tmpdir(), 'rules-versions-'))
    cacheFile = join(cwd, 'cache', 'rules-commits.json')
    mkdirSync(join(cwd, 'cache'))
    git({ cwd, args: ['init', '--initial-branch=main'] })
    git({ cwd, args: ['config', 'user.email', 'test@example.com'] })
    git({ cwd, args: ['config', 'user.name', 'Test'] })
    writeFileSync(join(cwd, 'README.md'), 'No rules yet.\n')
    git({ cwd, args: ['add', '.'] })
    git({ cwd, args: ['commit', '-m', 'Start'] })
    mkdirSync(join(cwd, '.ai/rules'), { recursive: true })
    await commitRules({ text: firstRules, subject: 'Add logging rules' })
    await commitRules({ text: secondRules, subject: 'Say when to warn' })
  })

  after(() => rmSync(cwd, { recursive: true, force: true }))

  it('finds the commit that made each version, and none for a version never committed', async () => {
    const found = await ruleCommits({
      cwd,
      versions: [...versions, 'local'],
      cacheFile
    })

    assert.equal(found.get(versions[0]).subject, 'Add logging rules')
    assert.equal(found.get(versions[1]).sha, commits[1])
    assert.equal(found.has('local'), false)
  })

  it("remembers each commit's version, so it's worked out once", async () => {
    const remembered = join(cwd, 'cache', 'remembered.json')
    const head = git({ cwd, args: ['rev-parse', 'HEAD'] })
    writeFileSync(
      remembered,
      JSON.stringify({ versions: { [head]: 'remembered' }, changes: {} })
    )

    const found = await ruleCommits({
      cwd,
      versions: ['remembered'],
      cacheFile: remembered
    })

    assert.equal(found.get('remembered').sha, commits[1])
  })

  it('remembers the rules changed between two commits', async () => {
    const remembered = join(cwd, 'cache', 'changes.json')
    writeFileSync(
      remembered,
      JSON.stringify({
        versions: {},
        changes: { [`${commits[0]}..${commits[1]}`]: ['remembered.md > Rule'] }
      })
    )

    assert.deepEqual(
      await changedRules({
        cwd,
        from: commits[0],
        to: commits[1],
        cacheFile: remembered
      }),
      ['remembered.md > Rule']
    )
  })

  it('names only the sections whose own text changed, not their parents', async () => {
    assert.deepEqual(
      await changedRules({ cwd, from: commits[0], to: commits[1], cacheFile }),
      ['logging.md > Levels']
    )
  })

  it('measures the latest version reviews read against the one before, with the rules it changed', async () => {
    const logs = logsOf([
      loggedReview({
        findings: [blockerFinding],
        rulesVersion: versions[0],
        date: previousDay
      }),
      loggedReview({ findings: [], rulesVersion: versions[1], date: nextDay })
    ])

    const { timeline, effect } = await measureRulesVersion({
      ...logs,
      cwd,
      lastRun: null,
      cacheFile
    })

    assert.equal(timeline[1].commit.subject, 'Say when to warn')
    assert.equal(effect.version.version, versions[1])
    assert.equal(effect.previous.version, versions[0])
    assert.deepEqual(effect.changedRules, ['logging.md > Levels'])
    assert.equal(effect.stages.pr.before.perReview, 1)
    assert.equal(effect.stages.pr.after.perReview, 0)
  })
})
