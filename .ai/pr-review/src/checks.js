/**
 * @typedef {object} Checks
 * @property {'passing' | 'pending' | 'failing' | 'none'} state - All passed, some still running, any failed, or the PR has none
 * @property {string[]} failing - What's failed, such as "Run Journey Tests" or "SonarCloud: 2 new issues"
 * @property {string[]} pending - What's still running
 * @property {string[]} [warnings] - What passed checks still found, such as "SonarCloud: 2 new issues" when its quality gate passed; these don't hold a PR back
 * @property {SonarIssues} [sonar] - Where to read SonarCloud's new issues, when it found any
 * @property {FailedRun[]} [failedRuns] - The GitHub Actions jobs that failed, whose logs say why
 * @property {FailedAnalysis} [failedAnalysis] - SonarCloud's analysis, when it failed to run, so found nothing to read or fix
 */

/**
 * A SonarCloud analysis that failed on SonarCloud's side, as two of the same
 * commit at once can. Re-running the job that sent it analyses the commit
 * again.
 * @typedef {object} FailedAnalysis
 * @property {number} checkId - SonarCloud's check run
 * @property {number} [scanJobId] - The GitHub Actions job that sent it, if it was found
 */

/**
 * A GitHub Actions job that failed.
 * @typedef {object} FailedRun
 * @property {string} name - The check run's name
 * @property {number} jobId - The job's ID, whose log says why it failed
 * @property {string} [completedAt] - When it finished (ISO)
 */

/**
 * SonarCloud's new issues on a PR, and where to read them.
 * @typedef {object} SonarIssues
 * @property {string} project - SonarCloud's project key, e.g. DEFRA_nrf-frontend
 * @property {number} pullRequest - The PR's number in SonarCloud
 * @property {number} issues - How many new issues it found
 */

/** Fields for a PR's checks on its head commit, for the batched query. */
export const CHECK_FIELDS = `
  commits(last: 1) { nodes { commit { committedDate statusCheckRollup { contexts(first: 50) { pageInfo { hasNextPage } nodes {
    __typename
    ... on CheckRun { databaseId name status conclusion completedAt summary checkSuite { workflowRun { workflow { name } } } }
    ... on StatusContext { context state }
  } } } } } }`

/**
 * A check run or commit status, as CHECK_FIELDS reads it.
 * @typedef {object} CheckContext
 * @property {'CheckRun' | 'StatusContext'} __typename - Which it is
 * @property {number} [databaseId] - A check run's ID (its Actions job ID)
 * @property {string} [name] - A check run's name
 * @property {string} [status] - A check run's status, such as COMPLETED
 * @property {string | null} [conclusion] - A finished check run's result, such as SUCCESS
 * @property {string | null} [completedAt] - When a check run finished (ISO)
 * @property {string | null} [summary] - A check run's summary
 * @property {{ workflowRun?: { workflow?: { name: string } } | null } | null} [checkSuite] - The workflow a check run is in
 * @property {string} [context] - A commit status's name
 * @property {string} [state] - A commit status's state, such as SUCCESS
 */

/**
 * A head commit's checks, as CHECK_FIELDS reads them.
 * @typedef {object} StatusCheckRollup
 * @property {{ pageInfo: { hasNextPage: boolean }, nodes: CheckContext[] }} contexts - The first page of checks
 */

/** Check run results that don't hold a PR back, such as a job skipped on PRs. */
const PASSED_CONCLUSIONS = new Set(['SUCCESS', 'SKIPPED', 'NEUTRAL'])

/** Commit status states still waiting for a result. */
const PENDING_STATES = new Set(['PENDING', 'EXPECTED'])

/** "[2 New issues](…)": all the new issues, when the quality gate passes. */
const NEW_ISSUES = /\[(\d+) New issues?\]/i

/**
 * "[1 New Major Issues](…)": the new issues of one severity, which is how a
 * failed quality gate lists them, one condition per severity.
 */
const NEW_ISSUES_BY_SEVERITY = /\[(\d+) New [a-z]+ issues?\]/gi

/**
 * How many new issues SonarCloud's check run summary lists: the total when
 * it gives one, else the sum of the counts it gives per severity.
 * @param {string} summary - The check run's summary
 * @returns {number | null} How many, or null if the summary has neither
 */
function newIssueCount(summary) {
  const total = NEW_ISSUES.exec(summary)
  if (total) {
    return Number(total[1])
  }
  const bySeverity = [...summary.matchAll(NEW_ISSUES_BY_SEVERITY)]
  return bySeverity.length > 0
    ? bySeverity.reduce((sum, [, count]) => sum + Number(count), 0)
    : null
}

/** The project and PR in the summary's link to the new issues. */
const ISSUES_LINK = /[?&]id=([\w.:-]+)&pullRequest=(\d+)/

/** SonarCloud's check run, whose quality gate can pass with new issues. */
const SONAR_CHECK = /^SonarCloud/

/** SonarCloud's summary when the analysis itself failed, so has no results. */
const ANALYSIS_FAILED = /analysis has failed/i

/** The CI job that sends the code to SonarCloud, in every repo that does. */
const SCAN_JOB = 'Run Pull Request Checks'

/**
 * Reads how many new issues and security hotspots SonarCloud's check found,
 * from its summary ("[2 New issues](…)" or "[1 New Major Issues](…)", and
 * "[1 Security Hotspot](…)").
 * @param {string} [summary] - The check run's summary
 * @returns {string[]} What it found, such as "SonarCloud: 2 new issues", or that its analysis failed
 */
export function sonarProblems(summary = '') {
  if (ANALYSIS_FAILED.test(summary)) {
    return ['SonarCloud: analysis failed']
  }
  const issues = newIssueCount(summary)
  // Fails safe if SonarCloud changes its summary.
  if (issues === null) {
    return ['SonarCloud: new issues not read']
  }
  const hotspots = Number(
    /\[(\d+) Security Hotspots?\]/i.exec(summary)?.[1] ?? 0
  )
  return [
    ...(issues
      ? [`SonarCloud: ${issues} new issue${issues === 1 ? '' : 's'}`]
      : []),
    ...(hotspots
      ? [`SonarCloud: ${hotspots} security hotspot${hotspots === 1 ? '' : 's'}`]
      : [])
  ]
}

/**
 * Where to read SonarCloud's new issues, from its check run's summary.
 * @param {string} [summary] - The check run's summary
 * @returns {SonarIssues | null} The project, PR and how many new issues, or null with none or no link to them
 */
export function sonarIssuesOf(summary = '') {
  const issues = newIssueCount(summary) ?? 0
  const link = ISSUES_LINK.exec(summary)
  return issues > 0 && link
    ? { project: link[1], pullRequest: Number(link[2]), issues }
    : null
}

/**
 * @param {string} state - A commit status's state
 * @returns {'passed' | 'pending' | 'failed'} What it means for the PR
 */
function statusResult(state) {
  if (state === 'SUCCESS') {
    return 'passed'
  }
  return PENDING_STATES.has(state) ? 'pending' : 'failed'
}

/**
 * @param {CheckContext} context - A check run or commit status from the query
 * @returns {string} The workflow a check run is in, or '' for a commit status
 */
const workflowOf = (context) =>
  context.checkSuite?.workflowRun?.workflow?.name ?? ''

/**
 * Each check's newest run, per workflow. A workflow that runs again on the
 * same commit (re-run, or triggered twice) leaves a check run per attempt
 * with the same name; only the newest counts, so a passing re-run clears an
 * earlier failure.
 * @param {CheckContext[]} contexts - The check runs and commit statuses from the query
 * @returns {CheckContext[]} One per check
 */
function latestRuns(contexts) {
  const newest = new Map()
  for (const context of contexts) {
    // Two workflows can have a job with the same name.
    const key = `${context.__typename}:${workflowOf(context)}:${context.name ?? context.context}`
    const kept = newest.get(key)
    if (!kept || (context.databaseId ?? 0) > (kept.databaseId ?? 0)) {
      newest.set(key, context)
    }
  }
  return [...newest.values()]
}

/**
 * @typedef {object} CheckResult
 * @property {string} name - The check's name
 * @property {string} workflow - The workflow it's in, or '' for a commit status
 * @property {'passed' | 'pending' | 'failed'} result - Where it stands
 * @property {string[]} problems - Any SonarCloud findings
 * @property {SonarIssues | null} [sonar] - Where to read SonarCloud's new issues, if it found any
 * @property {number | null} [jobId] - A GitHub Actions job's ID, whose log says why it failed
 * @property {string} [completedAt] - When a check run finished (ISO)
 */

/**
 * Where one check stands.
 * @param {CheckContext} context - A check run or commit status from the query
 * @returns {CheckResult} Where it stands
 */
function checkResult(context) {
  if (context.__typename === 'StatusContext') {
    return {
      name: context.context,
      workflow: '',
      result: statusResult(context.state),
      problems: []
    }
  }
  const workflow = workflowOf(context)
  if (context.status !== 'COMPLETED') {
    return { name: context.name, workflow, result: 'pending', problems: [] }
  }
  const isSonar = SONAR_CHECK.test(context.name)
  const problems = isSonar ? sonarProblems(context.summary) : []
  const result = PASSED_CONCLUSIONS.has(context.conclusion)
    ? 'passed'
    : 'failed'
  const sonar = isSonar ? sonarIssuesOf(context.summary) : null
  // A check run in a workflow is a GitHub Actions job, with the same ID.
  const jobId = workflow ? (context.databaseId ?? null) : null
  return {
    name: context.name,
    workflow,
    result,
    problems,
    sonar,
    jobId,
    ...(context.completedAt && { completedAt: context.completedAt })
  }
}

/**
 * Names checks that share a name and are both listed (failing or running) by
 * their workflow too, such as "Check Pull Request / Run Journey Tests", so you
 * can tell them apart.
 * @param {CheckResult[]} results - Each check's result
 * @returns {CheckResult[]} The results, renamed where needed
 */
function withWorkflowNames(results) {
  const listed = results.filter(({ result }) => result !== 'passed')
  const shared = (name) =>
    listed.filter((result) => result.name === name).length > 1
  return results.map((result) =>
    result.workflow && result.result !== 'passed' && shared(result.name)
      ? { ...result, name: `${result.workflow} / ${result.name}` }
      : result
  )
}

/**
 * SonarCloud's analysis, if it failed to run.
 * @param {CheckContext[]} contexts - Each check's newest run
 * @returns {FailedAnalysis | null} The analysis, or null if it ran
 */
function failedAnalysisIn(contexts) {
  const analysis = contexts.find(
    ({ name, status, summary }) =>
      SONAR_CHECK.test(name ?? '') &&
      status === 'COMPLETED' &&
      ANALYSIS_FAILED.test(summary ?? '')
  )
  if (!analysis) {
    return null
  }
  const scanJob = contexts.find(
    (context) => context.name === SCAN_JOB && workflowOf(context)
  )
  return {
    checkId: analysis.databaseId,
    ...(scanJob && { scanJobId: scanJob.databaseId })
  }
}

/**
 * Where a PR's checks on its head commit stand: its PR checks, journey tests,
 * SonarCloud and any others. SonarCloud fails only when its quality gate
 * does; new issues or security hotspots on a passing gate are warnings.
 * @param {StatusCheckRollup | null | undefined} rollup - The head commit's statusCheckRollup, or null if it has no checks
 * @returns {Checks} Where they stand
 */
export function toChecks(rollup) {
  const contexts = latestRuns(rollup?.contexts?.nodes ?? [])
  const results = withWorkflowNames(contexts.map(checkResult))
  // A failed check with findings (SonarCloud's new issues) is named by them.
  const failing = results
    .filter(({ result }) => result === 'failed')
    .flatMap(({ name, problems }) => (problems.length > 0 ? problems : [name]))
  // Findings on a passed check (SonarCloud's quality gate passing with new
  // issues) are shown, and fixed with auto-fix on, but don't hold a PR back.
  const warnings = results
    .filter(({ result }) => result === 'passed')
    .flatMap(({ problems }) => problems)
  const pending = results
    .filter(({ result }) => result === 'pending')
    .map(({ name }) => name)
  // Checks past the first page aren't read, so they're treated as running.
  if (rollup?.contexts?.pageInfo?.hasNextPage) {
    pending.push('more checks')
  }
  let state = 'passing'
  if (results.length === 0) {
    state = 'none'
  } else if (failing.length > 0) {
    state = 'failing'
  } else if (pending.length > 0) {
    state = 'pending'
  }
  const sonar = results.find((result) => result.sonar)?.sonar
  const failedAnalysis = failedAnalysisIn(contexts)
  const failedRuns = results
    .filter(({ result, jobId }) => result === 'failed' && jobId)
    .map(({ name, jobId, completedAt }) => ({
      name,
      jobId,
      ...(completedAt && { completedAt })
    }))
  return {
    state,
    failing,
    pending,
    ...(warnings.length > 0 ? { warnings } : {}),
    ...(sonar ? { sonar } : {}),
    ...(failedRuns.length > 0 ? { failedRuns } : {}),
    ...(failedAnalysis ? { failedAnalysis } : {})
  }
}

/** Check states that don't hold a PR back: all passed, or it has none. */
const CHECKS_DONE = new Set(['passing', 'none'])

/**
 * @param {Checks | undefined} checks - A PR's checks, if they've been read
 * @returns {boolean} Whether they've all passed (or there are none); false until they've been read
 */
export const checksPassed = (checks) => CHECKS_DONE.has(checks?.state)
