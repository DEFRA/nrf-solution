import { findPullRequests, prKey } from './pr-links.js'

/**
 * Where a PR was linked in Slack.
 * @typedef {object} SlackLink
 * @property {string} messageTs - The message that linked it
 * @property {string} threadTs - The Slack thread it's in: the message itself if it's top-level
 */

/**
 * A job, and where its PR was linked.
 * @typedef {object} LinkedJob
 * @property {import('./jobs.js').Job} job - The job
 * @property {SlackLink} link - Where its PR was linked
 */

/**
 * Links PRs with no Slack message (reviews restored from reports saved before
 * they kept it, and PRs found on GitHub) back to a message linking them, so
 * ✅ on approval and replies in the thread reach it. Links are kept, as a PR
 * can be found on GitHub after its message was read. The first message
 * remembered for a PR wins.
 * @param {{ jobs: Pick<import('./jobs.js').JobStore, 'list' | 'update'>, owner: string, saveLink: (linked: LinkedJob) => Promise<void> }} deps - The job store, the GitHub owner whose PRs to link, and how to save a job's link beyond the store
 * @returns {{ linkFor: (pr: import('./types.js').PullRequest) => SlackLink | undefined, linkJobs: () => Promise<void>, remember: (message: import('./channel.js').SlackMessage) => Promise<void> }} linkFor finds a PR's link, if it has one; linkJobs links every PR it can; remember keeps a message's links, then does the same
 */
export function createSlackLinks({ jobs, owner, saveLink }) {
  /** @type {Map<string, SlackLink>} */
  const links = new Map()

  const linkFor = (pr) => links.get(prKey(pr))

  const linkJobs = async () => {
    for (const job of jobs.list()) {
      const link = linkFor(job.pr)
      if (job.messageTs || !link) {
        continue
      }
      jobs.update({ id: job.id, ...link })
      await saveLink({ job, link })
    }
  }

  const remember = async (message) => {
    const { accepted } = findPullRequests({ event: message, owner })
    for (const pr of accepted) {
      if (!linkFor(pr)) {
        links.set(prKey(pr), {
          messageTs: message.ts,
          threadTs: message.thread_ts ?? message.ts
        })
      }
    }
    await linkJobs()
  }

  return { linkFor, linkJobs, remember }
}
