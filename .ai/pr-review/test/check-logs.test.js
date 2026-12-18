import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, it, mock } from 'node:test'

import {
  failureOf,
  fetchFailedLog,
  fetchServiceErrors,
  serviceErrorsOf,
  setupFailureOf
} from '../src/check-logs.js'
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

const serviceLogs = [
  'nrf-backend-1  | [23:10:01.796] INFO (7): Sending boundary check',
  'nrf-backend-1  | [23:10:52.757] WARN (7): "boundaryGeojson.boundaryFilename" is not allowed',
  'nrf-impact-assessor-1   | {"level": "ERROR", "message": "HTTP 502: GET /aerial_proxy/14/8248/5352"}',
  'nrf-impact-assessor-1   | {"level": "ERROR", "message": "HTTP 502: GET /aerial_proxy/8/128/83"}',
  'nrf-admin-frontend-1 | {"log.level":"error","message":"Response Error: 409"}',
  'cdp-uploader-1 | [23:10:06.084] WARN (7): connect ECONNREFUSED 0.0.0.0:25888'
].join('\n')

describe('serviceErrorsOf', () => {
  it("keeps each of the team's services' warnings and errors once, with how often", () => {
    assert.equal(
      serviceErrorsOf(serviceLogs),
      [
        'nrf-backend: [23:10:52.757] WARN (7): "boundaryGeojson.boundaryFilename" is not allowed',
        'nrf-impact-assessor: {"level": "ERROR", "message": "HTTP 502: GET /aerial_proxy/14/8248/5352"} (x2)',
        'nrf-admin-frontend: {"log.level":"error","message":"Response Error: 409"}'
      ].join('\n')
    )
  })

  it('keeps the first 40, saying how many more there were', () => {
    const many = Array.from(
      { length: 45 },
      (_, i) => `nrf-backend-1 | ERROR: failure ${'x'.repeat(i)}`
    ).join('\n')

    const lines = serviceErrorsOf(many).split('\n')

    assert.equal(lines.length, 41)
    assert.equal(lines.at(-1), '...and 5 more')
  })

  it('is empty when the services logged no problems', () => {
    assert.equal(serviceErrorsOf('nrf-backend-1 | INFO: fine'), '')
  })
})

describe('fetchServiceErrors', () => {
  it("reads the services' logs from the job's run", async () => {
    const gh = mock.fn(async ({ args }) => {
      if (args[0] === 'api') {
        return '987\n'
      }
      await writeFile(join(args.at(-1), 'logs.txt'), serviceLogs)
      return ''
    })

    const errors = await fetchServiceErrors({ pr: pullRequest, jobId: 42, gh })

    const repo = `${pullRequest.owner}/${pullRequest.repo}`
    assert.deepEqual(gh.mock.calls[0].arguments[0].args, [
      'api',
      `repos/${repo}/actions/jobs/42`,
      '--jq',
      '.run_id'
    ])
    assert.deepEqual(gh.mock.calls[1].arguments[0].args.slice(0, -1), [
      'run',
      'download',
      '987',
      '-R',
      repo,
      '-n',
      'docker-compose-logs',
      '-D'
    ])
    assert.equal(errors, serviceErrorsOf(serviceLogs))
  })

  it('is empty when the run has no logs', async () => {
    const gh = mock.fn(async ({ args }) => {
      if (args[0] === 'api') {
        return '987'
      }
      throw new Error('no artifact matches any of the names provided')
    })

    assert.equal(
      await fetchServiceErrors({ pr: pullRequest, jobId: 42, gh }),
      ''
    )
  })
})
