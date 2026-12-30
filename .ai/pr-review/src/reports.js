import { existsSync } from 'node:fs'
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

import { localDateOf } from './insights.js'

const HEADER_PATTERN = /^<!-- pr-review (\{.*\}) -->\n/

/**
 * @typedef {object} ReportSummary
 * @property {string} id - Report file name without .md
 * @property {import('./types.js').PullRequest} pr - The PR
 * @property {string} title - PR title
 * @property {string} author - GitHub login of the PR's author
 * @property {string} headSha - Commit reviewed
 * @property {import('./outcome.js').ReviewOutcome} outcome - The reaction it got
 * @property {number} blockers - Blocker count
 * @property {number} suggestions - Suggestion count
 * @property {number} [nits] - Nit count (not in reports saved before nits)
 * @property {import('./types.js').Finding[]} [findings] - What the review found, kept so comments not yet posted can be posted later
 * @property {number} [comments] - How many findings the agent posts itself; not in reports saved before some were left for you
 * @property {number} [postedByYou] - How many of those left for you you've posted
 * @property {import('./left-for-you.js').LeftFinding[]} [leftForYou] - Findings the agent left for you to post or dismiss
 * @property {string} [model] - The exact model that reviewed, if known, to say so when the findings are posted later
 * @property {boolean} [posted] - Whether the findings, or the note that there are none, are on the PR; left out by reviews from before comments were posted
 * @property {number} [alreadyRaised] - How many findings weren't posted because someone had already raised them on the PR
 * @property {string} [checkedSha] - The commit a follow-up check last looked at
 * @property {string} [checkedAt] - When it did (ISO)
 * @property {string} startedAt - When the review started (ISO)
 * @property {string} finishedAt - When it finished (ISO)
 * @property {string} reportPath - Where the report is saved
 * @property {string} [messageTs] - The Slack message that linked the PR, for reactions; left out by reports saved before it was kept
 * @property {string} [threadTs] - The Slack thread it's in; left out likewise
 */

/**
 * Saves one review's report locally, for the review page and the "already
 * reviewed this commit" check. Reports aren't committed: the shared record is
 * the insights logs.
 * @param {Omit<ReportSummary, 'id' | 'reportPath'> & { reportsDir: string, review: import('./types.js').ReviewResult }} details - Where reports are kept, the review and what it was of
 * @returns {Promise<ReportSummary>} What was saved
 */
export async function saveReport({ reportsDir, review, ...details }) {
  await mkdir(reportsDir, { recursive: true })
  const { pr, headSha, finishedAt } = details
  const id = `${localDateOf(new Date(finishedAt))}-${pr.repo}-${pr.number}-${headSha.slice(0, 7)}`
  const reportPath = join(reportsDir, `${id}.md`)
  const header = `<!-- pr-review ${JSON.stringify(details)} -->\n`
  await writeFile(
    reportPath,
    `${header}# ${pr.repo}#${pr.number}: ${details.title}\n\n${pr.url} at \`${headSha.slice(0, 7)}\`\n\n${review.summary}\n\n${review.report}\n`
  )
  return { id, reportPath, ...details }
}

// Each report's latest header update, so updates to one report run one after
// another: read, change and rewrite at once, and one would be lost.
const reportWrites = new Map()

/**
 * Changes fields in a saved report's header, such as whether its findings are
 * on the PR, or the commit last checked in a follow-up. Changes to the same
 * report are made in turn.
 * @param {{ reportPath: string, fields: Partial<ReportSummary> }} change - The saved report, and the fields to set
 * @returns {Promise<void>} Once the change is saved
 */
export function setReportFields({ reportPath, fields }) {
  const write = (reportWrites.get(reportPath) ?? Promise.resolve())
    .catch(() => {})
    .then(() => rewriteHeader({ reportPath, fields }))
  reportWrites.set(reportPath, write)
  const forget = () => {
    if (reportWrites.get(reportPath) === write) {
      reportWrites.delete(reportPath)
    }
  }
  write.then(forget, forget)
  return write
}

/**
 * @param {{ reportPath: string, fields: Partial<ReportSummary> }} change - The saved report, and the fields to set
 */
async function rewriteHeader({ reportPath, fields }) {
  const text = await readFile(reportPath, 'utf8')
  const header = HEADER_PATTERN.exec(text)
  if (!header) {
    throw new Error(`${reportPath} has no pr-review header`)
  }
  const details = { ...JSON.parse(header[1]), ...fields }
  await writeFile(
    reportPath,
    // A function, so $ in a finding's text isn't read as a replacement pattern.
    text.replace(
      HEADER_PATTERN,
      () => `<!-- pr-review ${JSON.stringify(details)} -->\n`
    )
  )
}

/**
 * Reads the header of every saved report, newest first. Files without a
 * header are skipped.
 * @param {string} reportsDir - Where reports are kept
 * @returns {Promise<ReportSummary[]>} One summary per report
 */
export async function readReports(reportsDir) {
  if (!existsSync(reportsDir)) {
    return []
  }
  const names = (await readdir(reportsDir)).filter((name) =>
    name.endsWith('.md')
  )
  const reports = await Promise.all(
    names.map(async (name) => {
      const reportPath = join(reportsDir, name)
      const header = HEADER_PATTERN.exec(await readFile(reportPath, 'utf8'))
      return (
        header && {
          id: name.replace(/\.md$/, ''),
          reportPath,
          ...JSON.parse(header[1])
        }
      )
    })
  )
  return reports
    .filter(Boolean)
    .sort((a, b) => b.finishedAt.localeCompare(a.finishedAt))
}
