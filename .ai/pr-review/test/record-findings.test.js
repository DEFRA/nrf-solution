import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { cp, mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { beforeEach, describe, it } from 'node:test'

import { readRecords } from '../src/insights.js'
import { blockerFinding, branchRef, headSha, pullRequest } from './fixtures.js'
import { useTempDir } from './helpers.js'

const packageDir = join(import.meta.dirname, '..')
const branchReview = {
  repo: pullRequest.repo,
  branch: branchRef.slice(branchRef.indexOf('@') + 1),
  pr: null,
  headSha,
  findings: [blockerFinding]
}

describe('record-findings', () => {
  const tempDir = useTempDir({ prefix: 'record-findings-', each: true })
  let dir

  /**
   * @param {{ input?: Record<string, unknown>, args?: string[] }} given - The review to pipe in, and any arguments
   * @returns {import('node:child_process').SpawnSyncReturns<string>} How the script finished
   */
  const record = ({ input = {}, args = [] }) =>
    spawnSync('node', [join(dir, 'scripts', 'record-findings.js'), ...args], {
      input: JSON.stringify(input),
      encoding: 'utf8'
    })
  const logged = async () => ({
    findings: await readRecords(join(dir, 'insights', 'findings.jsonl')),
    reviews: await readRecords(join(dir, 'insights', 'reviews.jsonl'))
  })

  // The script logs beside itself, so each test runs a copy with empty logs.
  beforeEach(async () => {
    dir = tempDir()
    await mkdir(join(dir, 'insights'))
    for (const name of ['package.json', 'scripts', 'src']) {
      await cp(join(packageDir, name), join(dir, name), { recursive: true })
    }
  })

  it('logs the review and its findings, and prints their IDs', async () => {
    const { stdout } = record({ input: branchReview })

    const { findings, reviews } = await logged()
    assert.equal(reviews.length, 1)
    assert.equal(findings.length, 1)
    assert.equal(findings[0].ref, branchRef)
    assert.match(stdout, new RegExp(findings[0].id))
  })

  it('counts a rerun as a review, without logging its findings again', async () => {
    record({ input: branchReview })
    record({ input: branchReview })

    const { findings, reviews } = await logged()
    assert.equal(reviews.length, 2)
    assert.equal(findings.length, 1)
  })

  it('logs nothing for a review of tooling', async () => {
    record({ input: { ...branchReview, repo: 'nrf-solution' } })

    assert.deepEqual(await logged(), { findings: [], reviews: [] })
  })

  it('logs nothing and fails if the review is invalid', async () => {
    const { status } = record({
      input: { ...branchReview, findings: undefined }
    })

    assert.equal(status, 1)
    assert.deepEqual(await logged(), { findings: [], reviews: [] })
  })

  it('lists the categories already in use', () => {
    record({ input: branchReview })

    const { stdout } = record({ args: ['--categories'] })
    assert.equal(stdout.trim(), blockerFinding.category)
  })
})
