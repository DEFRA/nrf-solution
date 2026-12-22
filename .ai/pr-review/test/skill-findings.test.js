import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { parseSkillReview } from '../src/skill-findings.js'
import {
  blockerFinding,
  branchRef,
  headSha,
  prRef,
  pullRequest
} from './fixtures.js'

const branch = branchRef.slice(branchRef.indexOf('@') + 1)
const { comment, startLine, ...classified } = blockerFinding

/**
 * @param {Record<string, unknown>} input - What the review skill sends
 * @returns {import('../src/skill-findings.js').ParsedSkillReview} The parsed review
 */
const parse = (input) =>
  parseSkillReview({ json: JSON.stringify(input), owner: pullRequest.owner })

describe('parseSkillReview', () => {
  it('records a review of a branch against the branch, as caught while coding', () => {
    const { review, problems } = parse({
      repo: pullRequest.repo,
      branch,
      pr: null,
      headSha,
      findings: [classified]
    })

    assert.deepEqual(problems, [])
    assert.deepEqual(review, {
      ref: branchRef,
      stage: 'coding',
      headSha,
      pullRequest: null,
      findings: [classified]
    })
  })

  it('records a review of a PR against the PR, as the bridge does', () => {
    const { review } = parse({
      repo: pullRequest.repo,
      branch,
      pr: pullRequest.url.replace(pullRequest.repo, 'NRF-Frontend'),
      headSha,
      findings: []
    })

    assert.equal(review.ref, prRef)
    assert.equal(review.stage, 'pr')
    assert.equal(review.pullRequest.number, pullRequest.number)
  })

  it('keeps the model and effort the review ran on, to compare what each finds', () => {
    const { review } = parse({
      repo: pullRequest.repo,
      branch,
      headSha,
      model: 'opus',
      effort: 'low',
      linesChanged: 120,
      findings: []
    })

    assert.equal(review.model, 'opus')
    assert.equal(review.effort, 'low')
    assert.equal(review.linesChanged, 120)
  })

  it('rejects input that is not JSON', () => {
    const { review, problems } = parseSkillReview({
      json: '{ repo:',
      owner: pullRequest.owner
    })

    assert.equal(review, null)
    assert.match(problems[0], /isn't valid JSON/)
  })

  it('asks for the repo, commit and branch or PR', () => {
    const { problems } = parse({ repo: pullRequest.repo, findings: [] })

    assert.deepEqual(problems, [
      'Give "repo", "headSha", and "branch" or "pr".'
    ])
  })

  it('rejects findings that are not an array', () => {
    const { problems } = parse({
      repo: pullRequest.repo,
      branch,
      headSha,
      findings: classified
    })

    assert.match(problems[0], /"findings" should be an array/)
  })

  it('rejects a review with no findings key, rather than recording it as clean', () => {
    const { problems } = parse({ repo: pullRequest.repo, branch, headSha })

    assert.match(problems[0], /"findings" should be an array/)
  })

  it("rejects a PR URL that isn't one of the owner's PRs", () => {
    const { problems } = parse({
      repo: pullRequest.repo,
      pr: 'https://github.com/someone-else/repo/pull/1',
      headSha,
      findings: []
    })

    assert.match(problems[0], /"pr" should be a URL of a DEFRA GitHub PR/)
  })

  it('names each finding with missing or invalid fields', () => {
    const { review, problems } = parse({
      repo: pullRequest.repo,
      branch,
      headSha,
      findings: [classified, { ...classified, category: '', area: 'css' }]
    })

    assert.equal(review, null)
    assert.deepEqual(problems, [
      `findings[1] (${classified.file}): area, category`
    ])
  })
})
