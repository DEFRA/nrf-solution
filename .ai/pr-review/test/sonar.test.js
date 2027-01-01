import assert from 'node:assert/strict'
import { describe, it, mock } from 'node:test'

import { fetchSonarIssues } from '../src/sonar.js'
import { sonarIssue, sonarProject } from './fixtures.js'

const sonar = { project: sonarProject, pullRequest: 673, issues: 1 }

describe('fetchSonarIssues', () => {
  it("reads a PR's open issues, with each file relative to the repo", async () => {
    const fetchFn = mock.fn(async () => ({
      ok: true,
      json: async () => ({
        issues: [
          {
            key: sonarIssue.key,
            rule: sonarIssue.rule,
            severity: sonarIssue.severity,
            type: sonarIssue.type,
            component: `${sonarProject}:${sonarIssue.file}`,
            line: sonarIssue.line,
            message: sonarIssue.message
          }
        ]
      })
    }))

    const issues = await fetchSonarIssues({ sonar, fetchFn })

    assert.deepEqual(issues, [sonarIssue])
    const url = new URL(fetchFn.mock.calls[0].arguments[0])
    assert.equal(url.searchParams.get('componentKeys'), sonarProject)
    assert.equal(url.searchParams.get('pullRequest'), '673')
    assert.equal(url.searchParams.get('resolved'), 'false')
  })

  it("fails when SonarCloud won't answer", async () => {
    const fetchFn = async () => ({ ok: false, status: 503 })

    await assert.rejects(fetchSonarIssues({ sonar, fetchFn }), /HTTP 503/)
  })
})
