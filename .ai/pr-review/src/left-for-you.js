/**
 * A finding the agent didn't post, for you to post or dismiss.
 * @typedef {import('./types.js').Finding & { headSha: string, model?: string, dismissed?: boolean, posting?: boolean }} LeftFinding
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
 * A report of a review saved before any findings were left for you, given
 * what the page needs to show and post them. One already posted had them all
 * posted, so is left alone.
 * @param {import('./reports.js').ReportSummary} report - A saved report
 * @returns {import('./reports.js').ReportSummary} It, with its findings split if they're still to post
 */
export function withLeftForYou(report) {
  const { findings, headSha, model, posted, leftForYou } = report
  if (posted !== false || leftForYou || !findings) return report
  const { postable, left } = splitFindings(findings)
  return {
    ...report,
    comments: postable.length,
    leftForYou: asLeft({ findings: left, headSha, model })
  }
}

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
  // Marked while it's posted, so clicking twice can't post it twice. Only
  // held in memory: after a restart part way it's still listed, and posting
  // it again checks whether it's on the PR.
  const markPosting = ({ id, findingId, posting }) =>
    jobs.update({
      id,
      leftForYou: leftOn(id).map((each) =>
        each.id === findingId ? { ...each, posting } : each
      )
    })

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

  const postOne = async ({ id, findingId }) => {
    const { headSha, model, posting, dismissed, ...finding } = leftOn(id).find(
      (each) => each.id === findingId
    )
    markPosting({ id, findingId, posting: true })
    let result
    try {
      const { pr } = jobs.get(id)
      result = await post({ pr, headSha, model, findings: [finding] })
    } catch (error) {
      markPosting({ id, findingId, posting: undefined })
      throw error
    }
    const { comments, posted, postedByYou = 0 } = jobs.get(id)
    await save({
      id,
      fields: {
        leftForYou: leftOn(id).filter((each) => each.id !== findingId),
        ...(!result.alreadyRaised && { postedByYou: postedByYou + 1 }),
        // With nothing of its own to post, the review is now on the PR, so
        // it no longer needs a note that there's nothing to raise.
        ...(!result.alreadyRaised &&
          posted === false &&
          comments === 0 && { posted: true })
      }
    })
    return result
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
    post: postOne,
    dismiss
  }
}
