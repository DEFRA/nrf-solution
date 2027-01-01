/** SonarCloud's API, which answers for public projects without a token. */
const SONAR_API = 'https://sonarcloud.io/api'

/** The most issues read in one go; a PR with more is fixed a page at a time. */
const PAGE_SIZE = 100

/**
 * One of SonarCloud's open issues on a PR.
 * @typedef {object} SonarIssue
 * @property {string} key - SonarCloud's ID for it
 * @property {string} rule - The rule it breaks, e.g. javascript:S7776
 * @property {string} severity - BLOCKER, CRITICAL, MAJOR, MINOR or INFO
 * @property {string} type - CODE_SMELL, BUG or VULNERABILITY
 * @property {string} file - The file it's in, relative to the repo
 * @property {number | null} line - Its line
 * @property {string} message - What's wrong
 */

/**
 * Reads SonarCloud's open issues on a PR.
 * @param {{ sonar: import('./checks.js').SonarIssues, fetchFn?: typeof fetch }} lookup - Where to read them, and (for tests) how to fetch
 * @returns {Promise<SonarIssue[]>} The issues
 */
export async function fetchSonarIssues({ sonar, fetchFn = fetch }) {
  const query = new URLSearchParams({
    componentKeys: sonar.project,
    pullRequest: String(sonar.pullRequest),
    resolved: 'false',
    ps: String(PAGE_SIZE)
  })
  const response = await fetchFn(`${SONAR_API}/issues/search?${query}`)
  if (!response.ok) {
    throw new Error(
      `SonarCloud's issues couldn't be read: HTTP ${response.status}`
    )
  }
  const { issues } = await response.json()
  return issues.map(
    ({ key, rule, severity, type, component, line, message }) => ({
      key,
      rule,
      severity,
      type,
      file: component.slice(component.indexOf(':') + 1),
      line: line ?? null,
      message
    })
  )
}
