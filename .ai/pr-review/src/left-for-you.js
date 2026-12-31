import { createHash } from 'node:crypto'

/**
 * A finding the agent didn't post, for you to post or dismiss.
 * @typedef {import('./types.js').Finding & { headSha: string, model?: string, dismissed?: boolean }} LeftFinding
 */

/**
 * Whether the agent may post a finding itself: a blocker, or a suggestion a
 * coding rule clearly covers. Anything else, or in any doubt, is yours to
 * decide.
 * @param {import('./types.js').Finding} finding - A finding
 * @returns {boolean} Whether it can be posted without asking you
 */
export const isPostable = ({ severity, rule, ruleStatus, inDoubt }) =>
  severity === 'blocker' ||
  (severity === 'suggestion' &&
    Boolean(rule) &&
    ruleStatus === 'covered' &&
    inDoubt === false)

/**
 * @param {import('./types.js').Finding[]} findings - What a review found
 * @returns {{ postable: import('./types.js').Finding[], left: import('./types.js').Finding[] }} Those the agent may post, and those left for you
 */
export const splitFindings = (findings) => ({
  postable: findings.filter(isPostable),
  left: findings.filter((finding) => !isPostable(finding))
})

/**
 * @param {{ findings: import('./types.js').Finding[], headSha: string, model?: string }} left - Findings left for you, the commit reviewed, and the model
 * @returns {LeftFinding[]} Them with what's needed to post each later
 */
export const asLeft = ({ findings, headSha, model }) =>
  findings.map((finding) => ({ ...finding, headSha, ...(model && { model }) }))

/**
 * Splits the findings of reviews saved before any were left for you, so the
 * page can show and post them. Only each PR's latest review, as the page
 * shows no other, and only if it's still to post: otherwise they were all
 * posted.
 * @param {import('./reports.js').ReportSummary[]} reports - The saved reports, newest first
 * @returns {import('./reports.js').ReportSummary[]} Them, with those findings split
 */
export function withLeftForYou(reports) {
  const seen = new Set()
  return reports.map((report) => {
    const { pr, findings, headSha, model, posted, leftForYou } = report
    const isLatest = !seen.has(pr.url)
    seen.add(pr.url)
    if (!isLatest || posted !== false || leftForYou || !findings) return report
    const { postable, left } = splitFindings(findings)
    return {
      ...report,
      comments: postable.length,
      leftForYou: asLeft({ findings: left, headSha, model })
    }
  })
}

/**
 * Where a finding starts: for one on a whole test, its title, not its closing
 * brackets.
 * @param {Pick<LeftFinding, 'line' | 'startLine'>} finding - A finding
 * @returns {number | null} Its first line, or null if it has none
 */
const firstLineOf = ({ line, startLine }) => (line && startLine) || line

/**
 * GitHub names each file on a PR's Files changed page by its path's SHA-256.
 * It's the page as of the commit reviewed, as later commits can move the line.
 * A line the page doesn't show, being outside the diff, has nothing to jump to.
 * @param {{ pr: Pick<import('./types.js').PullRequest, 'url'>, finding: Pick<LeftFinding, 'file' | 'line' | 'startLine' | 'headSha'> }} place - The PR, and a finding on it
 * @returns {string} The link to the finding's first line, or to its file if it has no line
 */
const fileUrlOf = ({ pr, finding }) => {
  const fileHash = createHash('sha256').update(finding.file).digest('hex')
  const line = firstLineOf(finding)
  return `${pr.url}/files/${finding.headSha}#diff-${fileHash}${line ? `R${line}` : ''}`
}

/**
 * Adds a link to each finding left for you, for the page to show.
 * @param {import('./jobs.js').Job[]} jobs - The jobs
 * @returns {Array<import('./jobs.js').Job & { leftForYou?: Array<LeftFinding & { fileUrl: string, firstLine: number | null }> }>} Them, with each finding's place on its PR
 */
export const withFileLinks = (jobs) =>
  jobs.map((job) =>
    job.leftForYou
      ? {
          ...job,
          leftForYou: job.leftForYou.map((finding) => ({
            ...finding,
            firstLine: firstLineOf(finding),
            fileUrl: fileUrlOf({ pr: job.pr, finding })
          }))
        }
      : job
  )

/** @typedef {{ id: string, findingId: string }} LeftChoice - A PR's job, and the finding you chose */

/**
 * Keeps the findings left for you on each PR's job, and in its report, if it
 * has one, so a restart keeps them too (a PR reviewed outside the bridge has
 * none). A dismissed one is kept, so it isn't raised again; the page leaves
 * it out.
 * @param {{ jobs: Pick<import('./jobs.js').JobStore, 'get' | 'list' | 'update'>, saveFields: typeof import('./reports.js').setReportFields, post: ReturnType<typeof import('./post-findings.js').createPostFindings>['postChosen'], logger: Pick<import('./types.js').Logger, 'error'> }} deps - The jobs, how to save a report's fields, how to post a finding you chose, and a logger
 * @returns {{ add: (left: { id: string, findings: LeftFinding[] }) => Promise<void>, on: (pr: import('./types.js').PullRequest) => LeftFinding[], moveTo: (job: { id: string }) => Promise<void>, post: (choice: LeftChoice) => Promise<{ alreadyRaised: boolean }>, dismiss: (choice: LeftChoice) => Promise<void> }} How to add to them, read a PR's, move them to its latest review, and post or dismiss one
 */
export function createLeftForYou({ jobs, saveFields, post, logger }) {
  const save = async ({ id, fields }) => {
    const { reportPath } = jobs.update({ id, ...fields })
    if (!reportPath) return
    await saveFields({ reportPath, fields }).catch((error) =>
      logger.error("Couldn't save the findings left for you", error)
    )
  }
  const leftOn = (id) => jobs.get(id).leftForYou ?? []
  const jobsWithLeft = (pr) =>
    jobs
      .list()
      .filter((job) => job.pr.url === pr.url && job.leftForYou?.length > 0)
  // Points being posted, so clicking twice posts once: both wait for the
  // same post.
  const posting = new Map()

  const add = async ({ id, findings }) => {
    if (findings.length === 0) return
    await save({ id, fields: { leftForYou: [...leftOn(id), ...findings] } })
  }

  const moveTo = async ({ id }) => {
    const earlier = jobsWithLeft(jobs.get(id).pr).filter((job) => job.id !== id)
    const findings = earlier.flatMap(({ leftForYou }) => leftForYou)
    await add({ id, findings })
    for (const job of earlier) {
      await save({ id: job.id, fields: { leftForYou: [] } })
    }
  }

  // Takes a point off once it's on the PR. A review finishing meanwhile may
  // have moved it to another of the PR's jobs.
  const takeOff = async ({ id, findingId, alreadyRaised }) => {
    const holder =
      jobsWithLeft(jobs.get(id).pr).find(({ leftForYou }) =>
        leftForYou.some((each) => each.id === findingId)
      ) ?? jobs.get(id)
    const { comments, posted, postedByYou = 0, leftForYou = [] } = holder
    await save({
      id: holder.id,
      fields: {
        leftForYou: leftForYou.filter((each) => each.id !== findingId),
        ...(!alreadyRaised && { postedByYou: postedByYou + 1 }),
        // With nothing of its own to post, the review is now on the PR, so
        // it no longer needs a note that there's nothing to raise.
        ...(!alreadyRaised &&
          posted === false &&
          comments === 0 && { posted: true })
      }
    })
  }

  const postOne = async ({ id, findingId }) => {
    const { headSha, model, dismissed, ...finding } = leftOn(id).find(
      (each) => each.id === findingId
    )
    const { pr } = jobs.get(id)
    const result = await post({ pr, headSha, model, findings: [finding] })
    await takeOff({ id, findingId, ...result })
    return result
  }

  const postOnce = (choice) => {
    const { findingId } = choice
    if (!posting.has(findingId)) {
      posting.set(
        findingId,
        postOne(choice).finally(() => posting.delete(findingId))
      )
    }
    return posting.get(findingId)
  }

  const dismiss = ({ id, findingId }) =>
    save({
      id,
      fields: {
        leftForYou: leftOn(id).map((each) =>
          each.id === findingId ? { ...each, dismissed: true } : each
        )
      }
    })

  return {
    add,
    on: (pr) => jobsWithLeft(pr).flatMap(({ leftForYou }) => leftForYou),
    moveTo,
    post: postOnce,
    dismiss
  }
}
