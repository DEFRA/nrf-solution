import assert from 'node:assert/strict'
import { describe, it, mock } from 'node:test'

import { failureOf, fetchFailedLog, setupFailureOf } from '../src/check-logs.js'
import {
  failedLog,
  pullRequest,
  secondForkLog,
  sonarIssue,
  unmergedDependencyLog
} from './fixtures.js'

const log = [
  `2026-12-17T09:45:15.5042918Z [\u001b[33mwarn\u001b[39m] ${sonarIssue.file}`,
  '2026-12-17T09:45:17.8571357Z ##[error]Process completed with exit code 1.',
  '2026-12-17T09:45:18.0000000Z Post job cleanup.'
].join('\n')

describe('failureOf', () => {
  it('ends at the last error, without timestamps or colour codes', () => {
    assert.equal(failureOf(log), failedLog)
  })

  it('keeps only the last lines before the failure', () => {
    const long = [
      ...Array.from({ length: 200 }, (_, i) => `line ${i}`),
      '##[error]x'
    ]

    const tail = failureOf(long.join('\n')).split('\n')

    assert.equal(tail.length, 150)
    assert.equal(tail.at(-1), '##[error]x')
  })

  it('keeps the end of a log with no error marked', () => {
    assert.equal(failureOf('one\ntwo'), 'one\ntwo')
  })
})

describe('fetchFailedLog', () => {
  it("reads the job's log from GitHub", async () => {
    const gh = mock.fn(async () => log)

    await fetchFailedLog({ pr: pullRequest, jobId: 42, gh })

    assert.deepEqual(gh.mock.calls[0].arguments, [
      {
        command: 'gh',
        args: [
          'api',
          `repos/${pullRequest.owner}/${pullRequest.repo}/actions/jobs/42/logs`
        ]
      }
    ])
  })
})

describe('setupFailureOf', () => {
  it('says when Depends-On has two PRs from one repo', () => {
    assert.match(setupFailureOf(secondForkLog), /same repo/)
  })

  it("names the repo whose Depends-On PR didn't merge with its main", () => {
    assert.match(
      setupFailureOf(unmergedDependencyLog),
      /merge nrf-frontend's main/
    )
  })

  it('leaves any other failure, including a later step failing after a merge', () => {
    const laterStep = unmergedDependencyLog.replace(
      'Command failed',
      '+ cd nrf-frontend && npm ci\nCommand failed'
    )

    assert.equal(setupFailureOf(failedLog), undefined)
    assert.equal(setupFailureOf(laterStep), undefined)
  })
})
