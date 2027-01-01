// Run with: node --test ".ai/skills/review-nrf-code/scripts/*.test.mjs"

import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, it } from 'node:test'

const finding = {
  file: 'src/server/quote/controller.js',
  line: 12,
  severity: 'blocker',
  concern: 'correctness',
  ruleNotFollowed: true,
  area: 'javascript',
  preventableBy: 'rule',
  category: 'error-logging',
  rule: 'javascript.md > Logging',
  ruleStatus: 'covered',
  summary: 'logger.error is given a string instead of an error'
}
const review = {
  repo: 'nrf-frontend',
  branch: 'NRF2-123-quote-email',
  pr: null,
  headSha: '3f9c2a1',
  findings: [finding]
}

describe('record-findings', () => {
  let root

  /**
   * @param {{ input?: Record<string, unknown>, args?: string[] }} run - The review to pipe in, and any arguments
   * @returns {import('node:child_process').SpawnSyncReturns<string>} How the script finished
   */
  const record = ({ input = {}, args = [] }) =>
    spawnSync(
      'node',
      [
        join(root, '.ai/skills/review-nrf-code/scripts/record-findings.mjs'),
        ...args
      ],
      { input: JSON.stringify(input), encoding: 'utf8' }
    )
  const log = (name) => {
    const file = join(root, '.ai/pr-review/insights', `${name}.jsonl`)
    return existsSync(file)
      ? readFileSync(file, 'utf8')
          .split('\n')
          .filter(Boolean)
          .map((line) => JSON.parse(line))
      : []
  }

  // The script finds the logs from its own path, so run a copy.
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'record-findings-'))
    cpSync(
      import.meta.dirname,
      join(root, '.ai/skills/review-nrf-code/scripts'),
      { recursive: true }
    )
  })
  afterEach(() => rmSync(root, { recursive: true, force: true }))

  it('logs a branch review and its findings, and prints their IDs', () => {
    const { stdout } = record({ input: review })

    const [logged] = log('findings')
    assert.equal(logged.ref, 'nrf-frontend@NRF2-123-quote-email')
    assert.equal(logged.stage, 'coding')
    assert.equal(logged.ruleFile, 'javascript.md')
    assert.equal(log('reviews')[0].findings, 1)
    assert.match(stdout, new RegExp(logged.id))
  })

  it('logs a PR review against the PR, even with no findings', () => {
    const pr = 'https://github.com/DEFRA/nrf-backend/pull/42'
    record({ input: { ...review, pr, findings: [] } })

    const [logged] = log('reviews')
    assert.equal(logged.ref, 'nrf-backend#42')
    assert.equal(logged.stage, 'pr')
    assert.equal(logged.findings, 0)
  })

  it('logs a wrong assumption a clearer spec would have prevented', () => {
    const assumption = {
      ...finding,
      ruleNotFollowed: false,
      preventableBy: 'spec',
      category: 'wrong-assumption',
      rule: null,
      ruleStatus: 'missing',
      summary:
        'assumes a committed quote can be repriced, but its levy is fixed'
    }
    record({ input: { ...review, findings: [assumption] } })

    assert.equal(log('findings')[0].preventableBy, 'spec')
  })

  it('keeps the IDs of findings already logged when run again, and lists them on the review', () => {
    const twoAlike = { ...review, findings: [finding, finding] }
    record({ input: twoAlike })
    const { stdout } = record({ input: twoAlike })

    const ids = log('findings').map(({ id }) => id)
    assert.equal(ids.length, 2)
    assert.match(stdout, new RegExp(ids.join(', ')))
    const [first, second] = log('reviews')
    assert.equal(first.repeatedFindings, undefined)
    assert.equal(second.findings, 0)
    assert.deepEqual(second.repeatedFindings, ids)
  })

  it('names invalid fields and logs nothing', () => {
    const { status, stderr } = record({
      input: { ...review, findings: [{ ...finding, severity: 'major' }] }
    })

    assert.equal(status, 1)
    assert.match(stderr, /findings\[0\]: severity/)
    assert.deepEqual(log('reviews'), [])
  })

  it('rejects a review with no findings key', () => {
    assert.equal(
      record({ input: { ...review, findings: undefined } }).status,
      1
    )
    assert.deepEqual(log('reviews'), [])
  })

  it('does not log reviews of nrf-solution', () => {
    record({ input: { ...review, repo: 'nrf-solution' } })

    assert.deepEqual(log('reviews'), [])
  })

  it('lists the categories already used', () => {
    record({ input: review })

    assert.equal(
      record({ args: ['--categories'] }).stdout.trim(),
      finding.category
    )
  })
})
