import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { sonarIssuesOf, sonarProblems, toChecks } from '../src/checks.js'
import {
  analysisFailed,
  checksCompletedAt,
  failedAnalysis,
  journeyTestsCheck,
  passingChecks,
  pullRequestChecks,
  sonarProject,
  staticChecks
} from './fixtures.js'

const SONAR = 'SonarCloud Code Analysis'
const FAILURE = 'FAILURE'
const sonarSummary = ({ issues, hotspots }) =>
  `Issues  \n![](passed.svg '') [${issues} New issues](https://sonarcloud.io/x)  \n` +
  `Measures  \n![](passed.svg '') [${hotspots} Security Hotspots](https://sonarcloud.io/y)`

/**
 * @param {{ name: string } & Record<string, unknown>} fields - The check run's name, and any fields that differ from a passed run
 * @returns {Record<string, unknown>} The check run, as GitHub's GraphQL has it
 */
const run = ({ name, ...fields }) => ({
  __typename: 'CheckRun',
  name,
  status: 'COMPLETED',
  conclusion: 'SUCCESS',
  summary: null,
  ...fields
})
const rollup = (...nodes) => ({ contexts: { nodes } })

/** Puts a check run in a workflow. */
const inWorkflow = (name) => ({
  checkSuite: { workflowRun: { workflow: { name } } }
})

describe('sonarProblems', () => {
  it('finds nothing when there are no new issues or hotspots', () => {
    assert.deepEqual(
      sonarProblems(sonarSummary({ issues: 0, hotspots: 0 })),
      []
    )
  })

  it('names new issues and security hotspots', () => {
    assert.deepEqual(sonarProblems(sonarSummary({ issues: 2, hotspots: 1 })), [
      'SonarCloud: 2 new issues',
      'SonarCloud: 1 security hotspot'
    ])
  })

  it('reads the new issues a failed quality gate lists by severity', () => {
    assert.deepEqual(
      sonarProblems(
        `Failed conditions  \n[1 New Major Issues](https://sonarcloud.io/x) (required ≤ 0)  \n` +
          `[2 New Critical Issues](https://sonarcloud.io/y) (required ≤ 0)`
      ),
      ['SonarCloud: 3 new issues']
    )
  })

  it("fails safe when the summary can't be read", () => {
    assert.deepEqual(sonarProblems('Quality Gate passed'), [
      'SonarCloud: new issues not read'
    ])
  })
})

describe('failed GitHub Actions jobs', () => {
  it('lists each failed job in a workflow with its ID, for its log', () => {
    const checks = toChecks(
      rollup(
        run({
          name: staticChecks,
          databaseId: 154203527654,
          conclusion: FAILURE,
          completedAt: checksCompletedAt,
          ...inWorkflow('Check Pull Request')
        }),
        run({
          name: SONAR,
          conclusion: FAILURE,
          summary: 'Quality Gate failed'
        })
      )
    )

    assert.deepEqual(checks.failedRuns, [
      {
        name: staticChecks,
        jobId: 154203527654,
        completedAt: checksCompletedAt
      }
    ])
  })
})

describe('a SonarCloud analysis that failed to run', () => {
  const analysis = run({
    name: SONAR,
    databaseId: failedAnalysis.checkId,
    conclusion: 'CANCELLED',
    summary:
      '❌ The last analysis has failed.\n\n[See analysis details on SonarQube Cloud](https://sonarcloud.io/dashboard?id=DEFRA_nrf-frontend&pullRequest=685)'
  })
  const scan = run({
    name: pullRequestChecks,
    databaseId: failedAnalysis.scanJobId,
    ...inWorkflow('Check Pull Request')
  })

  it('says so, with the job to re-run', () => {
    const checks = toChecks(rollup(scan, analysis))

    assert.deepEqual(checks.failing, [analysisFailed])
    assert.deepEqual(checks.failedAnalysis, failedAnalysis)
  })

  it("has no job to re-run when the scan's job isn't there", () => {
    const checks = toChecks(rollup(analysis))

    assert.deepEqual(checks.failedAnalysis, {
      checkId: failedAnalysis.checkId
    })
  })

  it('is cleared by a later analysis that worked', () => {
    const checks = toChecks(
      rollup(
        scan,
        analysis,
        run({
          name: SONAR,
          databaseId: failedAnalysis.checkId + 1,
          summary: sonarSummary({ issues: 0, hotspots: 0 })
        })
      )
    )

    assert.deepEqual(checks, passingChecks)
  })
})

describe('sonarIssuesOf', () => {
  const linkedSummary = ({ issues, label = 'New issues' }) =>
    `[${issues} ${label}](https://sonarcloud.io/project/issues?id=DEFRA_nrf-frontend&pullRequest=673&issueStatuses=OPEN)`

  it("reads the project and PR from the link to SonarCloud's new issues", () => {
    assert.deepEqual(sonarIssuesOf(linkedSummary({ issues: 2 })), {
      project: sonarProject,
      pullRequest: 673,
      issues: 2
    })
  })

  it('reads the link from a failed quality gate, which lists the new issues by severity', () => {
    assert.deepEqual(
      sonarIssuesOf(
        `${linkedSummary({ issues: 1, label: 'New Major Issues' })} (required ≤ 0)`
      ),
      { project: sonarProject, pullRequest: 673, issues: 1 }
    )
  })

  it('finds nothing to read with no new issues, or no link to them', () => {
    assert.equal(sonarIssuesOf(linkedSummary({ issues: 0 })), null)
    assert.equal(sonarIssuesOf(sonarSummary({ issues: 2, hotspots: 0 })), null)
  })

  it("says where to read SonarCloud's new issues alongside the checks", () => {
    const checks = toChecks(
      rollup(run({ name: SONAR, summary: linkedSummary({ issues: 2 }) }))
    )

    assert.equal(checks.sonar.pullRequest, 673)
  })
})

describe('toChecks', () => {
  it('passes when every check passed or was skipped', () => {
    const checks = toChecks(
      rollup(
        run({ name: pullRequestChecks }),
        run({ name: journeyTestsCheck }),
        run({ name: 'Auto-merge npm updates', conclusion: 'SKIPPED' }),
        run({ name: SONAR, summary: sonarSummary({ issues: 0, hotspots: 0 }) })
      )
    )

    assert.deepEqual(checks, passingChecks)
  })

  it('is pending while a check is running', () => {
    const checks = toChecks(
      rollup(
        run({ name: pullRequestChecks }),
        run({
          name: journeyTestsCheck,
          status: 'IN_PROGRESS',
          conclusion: null
        })
      )
    )

    assert.deepEqual(checks, {
      ...passingChecks,
      state: 'pending',
      pending: [journeyTestsCheck]
    })
  })

  it('fails when a check fails, even with others still running', () => {
    const checks = toChecks(
      rollup(
        run({ name: journeyTestsCheck, conclusion: FAILURE }),
        run({
          name: pullRequestChecks,
          status: 'QUEUED',
          conclusion: null
        })
      )
    )

    assert.equal(checks.state, 'failing')
    assert.deepEqual(checks.failing, [journeyTestsCheck])
  })

  it("warns of SonarCloud's new issues when its quality gate passed, without failing", () => {
    const checks = toChecks(
      rollup(
        run({ name: SONAR, summary: sonarSummary({ issues: 3, hotspots: 0 }) })
      )
    )

    assert.deepEqual(checks, {
      state: 'passing',
      failing: [],
      pending: [],
      warnings: ['SonarCloud: 3 new issues']
    })
  })

  it('names a failed SonarCloud check by its findings, not twice', () => {
    const checks = toChecks(
      rollup(
        run({
          name: SONAR,
          conclusion: FAILURE,
          summary: sonarSummary({ issues: 2, hotspots: 0 })
        })
      )
    )

    assert.deepEqual(checks.failing, ['SonarCloud: 2 new issues'])
  })

  it("counts only a check's newest run when its workflow ran more than once", () => {
    const failed = run({
      name: journeyTestsCheck,
      databaseId: 1,
      conclusion: FAILURE
    })
    const rerun = run({ name: journeyTestsCheck, databaseId: 2 })

    assert.deepEqual(toChecks(rollup(failed, rerun)), passingChecks)
  })

  it("keeps a failing check when another workflow's job of the same name passes", () => {
    const failed = run({
      name: journeyTestsCheck,
      databaseId: 1,
      conclusion: FAILURE,
      ...inWorkflow('Check Pull Request')
    })
    const other = run({
      name: journeyTestsCheck,
      databaseId: 2,
      ...inWorkflow('Warm journey test caches')
    })

    assert.deepEqual(toChecks(rollup(failed, other)).failing, [
      journeyTestsCheck
    ])
  })

  it('names checks that share a name by their workflow', () => {
    const failed = ({ workflow, databaseId }) =>
      run({
        name: journeyTestsCheck,
        databaseId,
        conclusion: FAILURE,
        ...inWorkflow(workflow)
      })

    assert.deepEqual(
      toChecks(
        rollup(
          failed({ workflow: 'Check Pull Request', databaseId: 1 }),
          failed({ workflow: 'Warm journey test caches', databaseId: 2 })
        )
      ).failing,
      [
        `Check Pull Request / ${journeyTestsCheck}`,
        `Warm journey test caches / ${journeyTestsCheck}`
      ]
    )
  })

  it('lists a check that failed twice once', () => {
    const checks = toChecks(
      rollup(
        run({ name: journeyTestsCheck, databaseId: 1, conclusion: FAILURE }),
        run({ name: journeyTestsCheck, databaseId: 2, conclusion: FAILURE })
      )
    )

    assert.deepEqual(checks.failing, [journeyTestsCheck])
  })

  it('reads commit statuses as well as check runs', () => {
    const status = (state) => ({
      __typename: 'StatusContext',
      context: 'ci',
      state
    })

    assert.equal(toChecks(rollup(status('SUCCESS'))).state, 'passing')
    assert.equal(toChecks(rollup(status('PENDING'))).state, 'pending')
    assert.equal(toChecks(rollup(status('ERROR'))).state, 'failing')
  })

  it('treats checks past the first page as still running', () => {
    const checks = toChecks({
      contexts: {
        pageInfo: { hasNextPage: true },
        nodes: [run({ name: 'ci' })]
      }
    })

    assert.equal(checks.state, 'pending')
  })

  it('has none when the commit has no checks', () => {
    assert.deepEqual(toChecks(null), {
      state: 'none',
      failing: [],
      pending: []
    })
  })
})
