import bolt from '@slack/bolt'

import {
  ALLOWED_CHANNEL_ID,
  createChannelClient,
  onlyAllowedChannel
} from './channel.js'
import { config } from './config.js'
import { postReview } from './github-post.js'
import {
  fetchMyLogin,
  fetchPullRequest,
  fetchPullRequestState,
  isReviewedByYou,
  searchTrackedPullRequests,
  withOpenThreads
} from './github-reviews.js'
import {
  fetchChangeMarks,
  fetchPullRequests,
  nextCheckDelay
} from './github-batch.js'
import {
  appendRecords,
  findingRecords,
  isProductionRef,
  localDateOf,
  outcomeRecords,
  prRefOf,
  repeatRecords,
  reviewRecord,
  severityCounts,
  withIds
} from './insights.js'
import { createHumanReviews } from './human-reviews.js'
import { createJobStore, keptReadyAt } from './jobs.js'
import { OUTCOME_REACTIONS, outcomeReaction } from './outcome.js'
import { categoriesOf, currentPatterns } from './patterns.js'
import {
  approvedMessages,
  findingsFor,
  groupFor,
  heldBackMessages,
  messagesWithFindings
} from './groups.js'
import {
  compareLoggedReviews,
  compareWithOthers,
  fetchOtherAgentReviews
} from './overlap.js'
import { createOwnPullRequests } from './own-prs.js'
import {
  asLeft,
  createLeftForYou,
  splitFindings,
  withLeftForYou
} from './left-for-you.js'
import { createPeople } from './people.js'
import { createPostFindings } from './post-findings.js'
import { findPullRequests } from './pr-links.js'
import { readReports, saveReport, setReportFields } from './reports.js'
import { followedJob } from './ready.js'
import { currentInsightsReport } from './insights-report.js'
import { createPullRequestTimings, TIMINGS_FRESH_MS } from './pr-timings.js'
import { createBankHolidays, workingHoursOf } from './working-hours.js'
import { chooseHarness, chosenHarness } from './harness.js'
import { harnessStatuses } from './harness-status.js'
import { pruneTokens, tokensInWindow } from './token-log.js'
import { chooseOllamaModel } from './ollama.js'
import { createSignIn } from './sign-in.js'
import { readSettings, writeSettings } from './saved-settings.js'
import { withoutRepeats } from './repeats.js'
import {
  agentThreads,
  fetchThreads,
  followUpActions,
  followUpReason,
  replyToThread,
  fetchYourOpenThreads,
  resolveThread,
  yourOpenThreads
} from './threads.js'
import { recheckPullRequest, reviewPullRequests } from './review.js'
import { createRulesAnalyser } from './rules-analyser.js'
import { INSIGHTS_PAGE_FILE, PAGE_FILE, startWebServer } from './web.js'
import {
  createScanQueue,
  readLastSeen,
  scanStart,
  scanStartAfterDrop,
  writeLastSeen
} from './last-seen.js'
import { createSlackReceiver, onReconnect } from './slack-connection.js'
import { createSlackLinks } from './slack-links.js'
import {
  checkOutMain,
  checkOutPullRequests,
  clearIdleRunMarks,
  createRepoLocator,
  ensureWorkspace,
  removeClosedWorktrees,
  removeOwnWorktree
} from './workspace.js'
import { createWorkQueue } from './work-queue.js'

const { App, LogLevel } = bolt

/**
 * A review that has finished, as it's summarised and recorded.
 * @typedef {object} FinishedReview
 * @property {import('./jobs.js').Job} job - The job
 * @property {string} startedAt - When it started (ISO)
 * @property {string} headSha - The commit reviewed
 * @property {import('./types.js').ReviewResult} review - The review
 * @property {boolean} [posted] - Whether its findings were posted
 * @property {number} [alreadyRaised] - How many were left out as already raised
 * @property {import('./types.js').Finding[]} left - Those left for you
 */

/**
 * A linked PR: where it was linked, and who by.
 * @typedef {object} PullRequestLink
 * @property {import('./types.js').PullRequest} pr - The PR
 * @property {string} [messageTs] - The message that linked it (none if it was found on GitHub)
 * @property {string} [threadTs] - The Slack thread it's in: the message itself if it's top-level
 * @property {boolean} isFromBot - Whether a bot posted it
 */

// bot_message is kept because the GitHub Slack app posts PR links that way,
// and thread_broadcast for a thread reply also sent to the channel.
const NEW_POST_SUBTYPES = new Set(['bot_message', 'thread_broadcast'])

/**
 * @param {{ subtype?: string }} event - Slack message event
 * @returns {boolean} Whether it's a new post rather than an edit, join or similar
 */
const isNewPost = (event) =>
  !event.subtype || NEW_POST_SUBTYPES.has(event.subtype)

const missingTokens = ['SLACK_BOT_TOKEN', 'SLACK_APP_TOKEN'].filter(
  (name) => !process.env[name]
)
if (missingTokens.length > 0) {
  console.error(
    `Missing ${missingTokens.join(' and ')}. Set them in .ai/pr-review/.env.`
  )
  process.exit(1)
}

const receiver = createSlackReceiver({
  appToken: process.env.SLACK_APP_TOKEN,
  logLevel: LogLevel.INFO
})
const app = new App({
  token: process.env.SLACK_BOT_TOKEN,
  receiver,
  socketMode: true,
  logLevel: LogLevel.INFO
})

// Runs before every listener, so nothing from another channel gets through.
app.use(onlyAllowedChannel(app.logger))

const slack = createChannelClient({ client: app.client, logger: app.logger })
const repoPaths = await ensureWorkspace()
await clearIdleRunMarks()
/** How often to look on GitHub for PRs to track that Slack didn't show. */
const TRACK_FROM_GITHUB_MS = 15 * 60 * 1000
// Where each PR's repo lives in the workspace, cloning any repo that isn't an
// nrf-solution submodule the first time it's linked.
const pathOf = createRepoLocator(repoPaths)
// Tells your agent's reviews and your own apart from everyone else's.
const myLogin = await fetchMyLogin()
const jobs = createJobStore({
  reports: withLeftForYou(await readReports(config.reportsDir))
})
await pruneTokens({ file: config.usageFile }).catch((error) =>
  app.logger.warn(`Couldn't tidy the token log: ${error.message}`)
)
// Until startup has scanned Slack, searched GitHub and refreshed every PR
// once, the review page says it's still loading rather than show a part list.
let loading = true
// PRs being looked up before they're added to the open PRs.
const offering = new Set()
// Changed from the review page, and saved so the bridge starts as you left
// it: PRs found in Slack at startup are auto-reviewed if that was on.
const settings = await readSettings(config.settingsFile)
chooseHarness(settings.harness)
chooseOllamaModel(settings.ollamaModel)
// Finds each one's models, which takes a few seconds the first time, before
// the page asks.
harnessStatuses().catch((error) =>
  app.logger.warn(`Couldn't check the coding agents: ${error.message}`)
)
app.logger.info(`Settings: ${JSON.stringify(settings)}`)

// Work that uses the workspace. Reviews check out code into its shared
// folders, so run on their own; work on your PRs runs in each PR's worktree,
// so several run at once.
const enqueue = createWorkQueue({
  atOnce: config.ownWorkAtOnce,
  prepare: checkOutMain,
  onError: (error) => app.logger.error('Queued work failed', error)
})

const ownPullRequests = createOwnPullRequests({
  jobs,
  slack,
  people: createPeople({
    listPeople: slack.listPeople,
    logger: app.logger
  }),
  settings,
  logger: app.logger,
  myLogin,
  pathOf,
  enqueue
})

// Open PRs in a reviewed PR's group that are given to the review as context,
// including ones reviewed before, so it can check the PRs fit together.
const CONTEXT_STATUSES = new Set([
  'pending',
  'queued',
  'done',
  'yours',
  'reviewedByYou',
  'skipped'
])

/**
 * @param {import('./jobs.js').Job[]} members - The PRs being reviewed
 * @returns {import('./jobs.js').Job[]} Other open PRs in their group, one job each
 */
function contextJobs(members) {
  const reviewedUrls = new Set(members.map((job) => job.pr.url))
  const byUrl = new Map()
  for (const job of members[0].groupId
    ? jobs.inGroup(members[0].groupId)
    : []) {
    const isContext =
      CONTEXT_STATUSES.has(job.status) &&
      !job.prState &&
      !reviewedUrls.has(job.pr.url)
    if (isContext && !byUrl.has(job.pr.url)) {
      byUrl.set(job.pr.url, job)
    }
  }
  return [...byUrl.values()]
}

/**
 * @param {import('./jobs.js').Job[]} group - Some jobs
 * @returns {string} Their PRs, for the log
 */
const describeJobs = (group) => group.map((job) => job.pr.url).join(', ')

/**
 * Checks out a group of PRs, with the other open PRs in their group for
 * context, and reviews them together.
 * @param {import('./jobs.js').Job[]} members - The PRs to review
 * @returns {Promise<{ checkouts: Map<string, import('./workspace.js').CheckedOut>, review: import('./types.js').ReviewResult }>} Where each PR was checked out and at which commit, and the review
 */
async function reviewGroup(members) {
  const listed = [
    ...members.map((job) => ({ job, isContext: false })),
    ...contextJobs(members).map((job) => ({ job, isContext: true }))
  ]
  // One at a time, so a repo linked twice is only cloned once.
  const located = []
  for (const { job, isContext } of listed) {
    located.push({ pr: job.pr, path: await pathOf(job.pr), isContext })
  }
  const checkouts = await checkOutPullRequests(located)
  app.logger.info(`Reviewing ${describeJobs(members)}`)
  const review = await reviewPullRequests({
    targets: located.map((target) => ({
      ...target,
      ...checkouts.get(target.pr.url)
    })),
    leftForYou: members.flatMap(({ pr }) => leftForYou.on(pr)),
    categories: categoriesOf(await currentPatterns())
  })
  return { checkouts, review }
}

const { postReviewed, postNew, postChosen } = createPostFindings({
  withoutRepeats,
  saveRepeats,
  postReview,
  logger: app.logger
})

const leftForYou = createLeftForYou({
  jobs,
  saveFields: setReportFields,
  post: postChosen,
  logger: app.logger
})

/**
 * Records which findings repeat one already posted on the PR, so each problem
 * is counted once in the insights. Best effort: it only logs a failure.
 * @param {{ pr: import('./types.js').PullRequest, links: import('./repeats.js').RepeatCheck['links'] }} found - The PR, and each repeat with the finding it repeats
 */
async function saveRepeats({ pr, links }) {
  try {
    await appendRecords({
      file: config.repeatsFile,
      records: repeatRecords({ links, pr, date: localDateOf(new Date()) })
    })
  } catch (error) {
    app.logger.error("Couldn't record the findings already raised", error)
  }
}

/**
 * Posts the findings, or the note that there's nothing to raise, straight
 * away if auto-review is on, since it posts too. A failure only leaves them
 * unposted, with Post comments to try again: other PRs in the group may
 * already have theirs.
 * @param {{ job: import('./jobs.js').Job, headSha: string, findings: import('./types.js').Finding[], model?: string }} review - The PR's job, the commit reviewed, the findings and the model
 * @returns {Promise<{ posted: boolean, alreadyRaised?: number, left: import('./types.js').Finding[] }>} Whether they were posted, how many were left out as already raised, and those left for you
 */
async function postIfAuto({ job, headSha, findings, model }) {
  const unposted = { posted: false, left: splitFindings(findings).left }
  if (!settings.autoReview) {
    return unposted
  }
  try {
    const sorted = await postReviewed({
      pr: job.pr,
      headSha,
      findings,
      model
    })
    return { posted: true, ...sorted }
  } catch (error) {
    app.logger.error(
      `Couldn't post the review on ${job.pr.url}. Use the Post button to try again`,
      error
    )
    return unposted
  }
}

/**
 * Posts a finished review's findings when you click Post comments. The saved
 * report is marked posted first, so a failure part-way can never bring the
 * button back after a restart and post them twice; it's put back if posting
 * fails.
 * @param {{ id: string }} request - Which job
 */
async function postSavedFindings({ id }) {
  const job = jobs.update({ id, posting: true })
  const { reportPath, comments } = job
  try {
    if (reportPath) {
      await setReportFields({
        reportPath,
        fields: { posted: true, comments, leftForYou: job.leftForYou }
      })
    }
    const { alreadyRaised } = await postReviewed({
      ...job,
      // The rest are left for you already.
      findings: splitFindings(job.findings).postable
    }).catch(async (error) => {
      app.logger.error(`Couldn't post the comments on ${job.pr.url}`, error)
      if (reportPath) {
        await setReportFields({ reportPath, fields: { posted: false } })
      }
      throw error
    })
    jobs.update({ id, posted: true, alreadyRaised })
  } finally {
    jobs.update({ id, posting: false })
  }
  await refreshReviews(job)
}

/**
 * Updates a job's GitHub reviews. Best effort: it only logs a failure.
 * @param {import('./jobs.js').Job} job - The job
 */
async function refreshReviews({ id, pr }) {
  try {
    const view = await fetchPullRequest({ url: pr.url, myLogin })
    jobs.update({ id, reviews: view.reviews, mergeDanger: view.mergeDanger })
  } catch (error) {
    app.logger.warn(`Couldn't refresh ${pr.url}: ${error.message}`)
  }
}

/**
 * @param {FinishedReview} reviewed - The job, when it started, the commit reviewed, its review, whether its findings were posted, how many were left out as already raised, and those left for you
 * @returns {Omit<import('./reports.js').ReportSummary, 'id' | 'reportPath'>} What the job and report record about the review
 */
function summarise({
  job,
  startedAt,
  headSha,
  review,
  posted,
  alreadyRaised,
  left
}) {
  const counts = severityCounts(review.findings)
  const { postable } = splitFindings(review.findings)
  const { model } = review
  return {
    pr: job.pr,
    title: job.title,
    author: job.author,
    messageTs: job.messageTs,
    threadTs: job.threadTs,
    headSha,
    outcome: outcomeReaction(postable),
    blockers: counts.blocker,
    suggestions: counts.suggestion,
    nits: counts.nit,
    findings: review.findings,
    comments: postable.length,
    leftForYou: [
      // Any a follow-up check left on this job before it was reviewed.
      ...(jobs.get(job.id).leftForYou ?? []),
      ...asLeft({ findings: left, headSha, model })
    ],
    ...(model && { model }),
    posted,
    alreadyRaised,
    startedAt,
    finishedAt: new Date().toISOString()
  }
}

/**
 * Marks one PR's review done, saves its report and refreshes the PR's
 * reviews. Never throws: findings may already be on GitHub, so failing here
 * would let a retry post them twice.
 * @param {FinishedReview} reviewed - The job, when it started, the commit reviewed, its review (with only its own findings), whether they were posted, how many were left out as already raised, and those left for you
 */
async function recordReview(reviewed) {
  const { job, review } = reviewed
  const summary = summarise(reviewed)
  jobs.update({ id: job.id, ...summary, status: 'done', error: undefined })
  try {
    const { reportPath } = await saveReport({
      reportsDir: config.reportsDir,
      ...summary,
      review
    })
    jobs.update({ id: job.id, reportPath })
  } catch (error) {
    app.logger.error(`Couldn't save the review of ${job.pr.url}`, error)
  }
  await refreshReviews(job)
  app.logger.info(`Reviewed ${job.pr.url}: ${review.findings.length} findings`)
}

/**
 * @param {{ job: import('./jobs.js').Job, findings: import('./types.js').Finding[], headSha: string, model?: string }} reviewed - The reviewed PR's job, its findings, the commit reviewed, and the exact model that reviewed it, if known
 * @returns {import('./types.js').PullRequestFindings} What the insights record of it
 */
const pullRequestFindings = ({ job, findings, headSha, model }) => ({
  pr: job.pr,
  messageTs: job.messageTs,
  findings,
  headSha,
  openedAt: job.openedAt,
  linesChanged: job.linesChanged,
  ...(model && { model })
})

/**
 * Records each PR's review and findings in the reviews and findings logs,
 * but not a tooling repo's (see isProductionRef). Both only grow, so nothing
 * anyone else recorded is overwritten. Best effort: it only logs a failure.
 * @param {{ results: import('./types.js').PullRequestFindings[], source: import('./insights.js').FindingSource }} found - Each PR's findings and commit, and which run found them
 */
async function saveInsights({ results: all, source }) {
  const now = new Date()
  const date = localDateOf(now)
  const at = now.toISOString()
  const results = all.filter(({ pr }) => isProductionRef(prRefOf(pr)))
  if (results.length === 0) return
  try {
    await appendRecords({
      file: config.findingsFile,
      records: results.flatMap(({ pr, headSha, findings, model }) =>
        findingRecords({
          findings,
          ref: prRefOf(pr),
          stage: 'pr',
          headSha,
          source,
          date,
          at,
          model: model ?? config.models.claude.review
        })
      )
    })
    await appendRecords({
      file: config.reviewsFile,
      records: results.map(
        ({ pr, findings, headSha, openedAt, linesChanged, model }) =>
          reviewRecord({
            date,
            at,
            ref: prRefOf(pr),
            stage: 'pr',
            source,
            findings,
            model: model ?? config.models.claude.review,
            headSha,
            linesChanged,
            prOpenedAt: openedAt
          })
      )
    })
  } catch (error) {
    app.logger.error("Couldn't update the shared insights", error)
  }
}

/** Commits already compared with other agent reviews, as `<PR URL>@<sha>`. */
const comparedCommits = new Set()

/**
 * Compares a review's blockers with other people's agent reviews of the same
 * commit, and records which blockers each caught, to learn whether more than
 * one AI review of a PR is worth it. Best effort: it only logs a failure.
 * Each commit is compared once, so reviewing it again adds no records.
 * @param {import('./types.js').ReviewToPost} reviewed - The PR, the commit reviewed, its findings and the model
 */
async function saveOverlaps({ pr, headSha, findings, model }) {
  const commit = `${pr.url}@${headSha}`
  if (comparedCommits.has(commit)) {
    return
  }
  comparedCommits.add(commit)
  try {
    const others = await fetchOtherAgentReviews({ pr, headSha, myLogin })
    if (others.length === 0) {
      return
    }
    const date = localDateOf(new Date())
    const ref = prRefOf(pr)
    const counts = await compareWithOthers({ findings, others })
    await appendRecords({
      file: config.overlapsFile,
      records: counts.map((compared) => ({
        date,
        ref,
        headSha,
        ...(model && { model }),
        ...compared
      }))
    })
  } catch (error) {
    app.logger.warn(
      `Couldn't compare ${pr.url} with other agent reviews: ${error.message}`
    )
  }
}

/**
 * Records what authors did about the agent's findings, as a follow-up check
 * judged it. Best effort: it only logs a failure.
 * @param {Parameters<typeof outcomeRecords>[0]} check - The check's decisions, the threads, the PR and the date
 */
async function saveOutcomes(check) {
  if (!isProductionRef(prRefOf(check.pr))) return
  try {
    await appendRecords({
      file: config.outcomesFile,
      records: outcomeRecords(check)
    })
  } catch (error) {
    app.logger.error("Couldn't record the findings' outcomes", error)
  }
}

/**
 * Posts each PR's findings (with auto-review on), records each PR's review and
 * updates the patterns. Nothing here throws.
 * @param {{ members: import('./jobs.js').Job[], startedAt: string, checkouts: Map<string, import('./workspace.js').CheckedOut>, review: import('./types.js').ReviewResult }} finished - The reviewed jobs, when they started, where each PR was checked out, and the group review
 * @returns {Promise<import('./types.js').PullRequestFindings[]>} Each PR's message and findings
 */
async function recordGroupReview({ members, startedAt, checkouts, review }) {
  const results = []
  for (const job of members) {
    const { path, headSha } = checkouts.get(job.pr.url)
    const findings = withIds(
      findingsFor({ findings: review.findings, url: job.pr.url, path })
    )
    const { posted, alreadyRaised, left } = await postIfAuto({
      job,
      headSha,
      findings,
      model: review.model
    })
    await recordReview({
      job,
      startedAt,
      headSha,
      review: { ...review, findings },
      posted,
      alreadyRaised,
      left
    })
    await leftForYou.moveTo(job)
    results.push(
      pullRequestFindings({ job, findings, headSha, model: review.model })
    )
    await saveOverlaps({
      pr: job.pr,
      headSha,
      findings,
      model: review.model
    })
  }
  await saveInsights({ results, source: 'review' })
  return results
}

/**
 * Reviews a group of approved PRs together and, with auto-review on, posts each
 * PR's findings on it as one GitHub review of inline comments. With it
 * off, they wait on the review page for you to post them. It then marks each
 * Slack message that linked them: 💬 if any of its PRs has comments, and no
 * reaction if there was nothing to post or the review failed. Nothing is said
 * in the thread: you do that once you've reviewed it yourself. A failed
 * review goes back to the open PRs, so it can be tried again; nothing has
 * been posted or saved by then.
 * @param {import('./jobs.js').Job[]} members - The approved jobs
 */
async function runGroupReview(members) {
  const messages = [
    ...new Set(members.map((job) => job.messageTs).filter(Boolean))
  ]
  const reactAll = ({ action, name }) =>
    Promise.all(
      messages.map((messageTs) => slack.react({ action, messageTs, name }))
    )
  const startedAt = new Date().toISOString()

  for (const job of members) {
    jobs.update({ id: job.id, status: 'running', startedAt })
  }
  await reactAll({ action: 'add', name: 'eyes' })
  try {
    const { checkouts, review } = await reviewGroup(members)
    const results = await recordGroupReview({
      members,
      startedAt,
      checkouts,
      review
    })
    // Clears the ❌ failed reviews were once marked with; drop after 30 Dec 2026 (catch-up window is a week).
    await reactAll({ action: 'remove', name: 'x' })
    const posted = results.map((result) => ({
      ...result,
      findings: splitFindings(result.findings).postable
    }))
    for (const messageTs of messagesWithFindings(posted)) {
      await slack.react({ action: 'add', messageTs, name: 'speech_balloon' })
    }
  } catch (error) {
    app.logger.error(`Review of ${describeJobs(members)} failed`, error)
    for (const job of members) {
      // Waits a full day again before expiring.
      jobs.update({
        id: job.id,
        status: 'pending',
        createdAt: new Date().toISOString(),
        error: error.message.slice(0, 500)
      })
    }
  } finally {
    await reactAll({ action: 'remove', name: 'eyes' })
  }
}

/**
 * Handles your answer from the review page for a PR and the other PRs in its
 * group waiting for you: queues one review of them all, or marks them
 * skipped. Auto-review passes only the PRs it was just offered, so PRs left
 * waiting for you aren't reviewed without your say.
 * @param {{ id: string, review: boolean, onlyIds?: Set<string> }} decision - Which job, whether to review it, and optionally which of its group's waiting jobs to include
 */
async function decide({ id, review, onlyIds }) {
  const job = jobs.get(id)
  const group = job.groupId ? jobs.inGroup(job.groupId) : [job]
  const members = group.filter(
    (member) =>
      member.status === 'pending' && (!onlyIds || onlyIds.has(member.id))
  )
  if (members.length === 0) {
    return
  }
  if (!review) {
    for (const member of members) {
      jobs.update({
        id: member.id,
        status: 'skipped',
        finishedAt: new Date().toISOString()
      })
    }
    app.logger.info(`Skipping ${describeJobs(members)}: not approved`)
    return
  }
  for (const member of members) {
    jobs.update({ id: member.id, status: 'queued' })
  }
  app.logger.info(`Queued ${describeJobs(members)}`)
  enqueue(() => runGroupReview(members))
}

/**
 * Decides whether a linked PR needs reviewing and, if so, adds it to the review
 * page. Nothing appears in Slack unless a review runs.
 * A link posted by a bot (such as the GitHub app, which posts on every comment,
 * push and merge) is only offered if the PR has never been reviewed; a person
 * posting it again is offered a review of any new commits.
 * @param {PullRequestLink} link - The PR, the message that linked it and the Slack thread it's in (the message itself if it's top-level; neither if it was found on GitHub), and who posted it
 * @returns {Promise<import('./jobs.js').Job | undefined>} Its job on the page, if it was added
 */
async function offerReview({ pr, messageTs, threadTs, isFromBot }) {
  if (jobs.hasOpenJob(pr) || offering.has(pr.url)) {
    app.logger.info(`Skipping ${pr.url}: already waiting or in progress`)
    return undefined
  }
  // Several messages can link the same PR at once, such as at startup.
  offering.add(pr.url)
  try {
    return await addOpenPullRequest({ pr, messageTs, threadTs, isFromBot })
  } finally {
    offering.delete(pr.url)
  }
}

// A PR linked again reuses its row in one of these, so the GitHub app's
// repeated links don't add a row each time. Finished reviews are kept: they're
// the record of which commits were reviewed.
const REUSED_STATUSES = [
  'yours',
  'reviewedByYou',
  'skipped',
  'expired',
  'closed'
]

/**
 * @param {{ view: { author: string, reviews: import('./github-reviews.js').PeerReview[], headSha: string }, isFromBot: boolean }} lookup - The PR as GitHub has it, and whether a bot linked it
 * @returns {'yours' | 'reviewedByYou' | 'pending'} yours if you opened it; reviewedByYou if you or your agent already reviewed it (any commit, for a bot's link, as with the bridge's own reviews); otherwise waiting for you
 */
function statusOf({ view, isFromBot }) {
  if (view.author === myLogin) {
    return 'yours'
  }
  return isReviewedByYou({ ...view, anyCommit: isFromBot })
    ? 'reviewedByYou'
    : 'pending'
}

/**
 * The group a linked PR joins: its message's, or that of a PR it's linked
 * to by Depends-On. Groups it links together are merged into it.
 * @param {{ pr: import('./types.js').PullRequest, messageTs?: string, dependsOn: string[] }} link - The PR, the message that linked it, and the PRs it depends on
 * @returns {string} The group's ID
 */
function joinGroup({ pr, messageTs, dependsOn }) {
  const { groupId, mergeFrom } = groupFor({
    pr,
    messageTs,
    dependsOn,
    jobs: jobs.list()
  })
  for (const from of mergeFrom) {
    jobs.regroup({ from, to: groupId })
  }
  return groupId
}

/**
 * What a linked PR's job records: the PR as GitHub has it, where it was
 * linked, and where it's listed. A job reused for it is reset as if new.
 * @param {{ view: import('./github-reviews.js').PullRequestView, groupId: string, messageTs?: string, threadTs?: string, status: import('./jobs.js').JobStatus }} link - The PR as GitHub has it, its group, the message that linked it and its thread, and where it's listed
 * @returns {Partial<import('./jobs.js').Job>} The job's fields
 */
const linkedJobDetails = ({ view, groupId, messageTs, threadTs, status }) => ({
  groupId,
  dependsOn: view.dependsOn,
  branch: view.branch,
  baseBranch: view.baseBranch,
  title: view.title,
  author: view.author,
  openedAt: view.openedAt,
  ...keptReadyAt({ view }),
  linesChanged: view.linesChanged,
  reviews: view.reviews,
  mergeDanger: view.mergeDanger,
  messageTs,
  threadTs,
  status,
  createdAt: new Date().toISOString(),
  finishedAt: undefined,
  error: undefined,
  // Open again, if it was closed.
  prState: undefined
})

/**
 * Lists a linked open PR on the review page, in its feature's group: under
 * Your PRs, under Reviewed if you've already reviewed it, or under
 * PRs others have opened, waiting for you.
 * @param {PullRequestLink} link - The PR, the message that linked it and the Slack thread it's in (the message itself if it's top-level; neither if it was found on GitHub), and who posted it
 * @returns {Promise<import('./jobs.js').Job | undefined>} Its job, if it was added
 */
async function addOpenPullRequest({ pr, messageTs, threadTs, isFromBot }) {
  const view = await fetchPullRequest({ url: pr.url, myLogin })
  if (view.state !== 'OPEN') {
    app.logger.info(`Skipping ${pr.url}: ${view.state}`)
    return undefined
  }
  const status = statusOf({ view, isFromBot })
  const isReviewed = jobs.isReviewed({
    pr,
    headSha: isFromBot ? undefined : view.headSha
  })
  if (status === 'pending' && isReviewed) {
    app.logger.info(`Skipping ${pr.url}: already reviewed`)
    return undefined
  }

  const details = linkedJobDetails({
    view,
    groupId: joinGroup({ pr, messageTs, dependsOn: view.dependsOn }),
    messageTs,
    threadTs,
    status
  })
  const existing = jobs.latestFor({ pr, statuses: REUSED_STATUSES })
  const job = existing
    ? jobs.update({ id: existing.id, ...details })
    : jobs.add({ pr, ...details })
  app.logger.info(
    status === 'pending'
      ? `Waiting for approval on the review page: ${pr.url}`
      : `Not offering ${pr.url}: ${status}`
  )
  return job
}

/**
 * A PR with too many threads for the batch query has them read in full, so
 * each reviewer's open threads are counted.
 * @param {{ snapshot: import('./github-batch.js').PullRequestSnapshot, pr: import('./types.js').PullRequest }} lookup - The PR as the batch read it, and which PR it is
 * @returns {Promise<{ view: import('./github-reviews.js').PullRequestView, threads: import('./threads.js').ReviewThread[] }>} The PR and all its threads
 */
async function withAllThreads({ snapshot, pr }) {
  if (snapshot.threads) {
    return { view: snapshot.view, threads: snapshot.threads }
  }
  const threads = await fetchThreads({ pr })
  return {
    view: {
      ...snapshot.view,
      reviews: withOpenThreads({
        reviews: snapshot.view.reviews,
        threads,
        myLogin
      })
    },
    threads
  }
}

/**
 * Updates one PR's jobs from what the batch read: its reviews, checks and
 * state, its follow-up, and if it's yours, its comments.
 * @param {{ snapshot: import('./github-batch.js').PullRequestSnapshot, group: import('./jobs.js').Job[] }} refresh - The PR as the batch read it, and its jobs
 */
async function refreshPullRequest({ snapshot, group }) {
  const { view, threads } = await withAllThreads({ snapshot, pr: group[0].pr })
  for (const job of group) {
    jobs.update({
      id: job.id,
      reviews: view.reviews,
      mergeDanger: view.mergeDanger,
      checks: view.checks,
      // Kept current for the review page's notes on PRs it depends on, and
      // on stacks.
      dependsOn: view.dependsOn,
      branch: view.branch,
      baseBranch: view.baseBranch,
      openedAt: view.openedAt,
      ...keptReadyAt({ view, job }),
      linesChanged: view.linesChanged,
      ...(view.state === 'OPEN'
        ? reviewedChanges({ job, view })
        : closedChanges({ job, state: view.state }))
    })
  }
  if (view.state === 'OPEN') {
    await checkForFollowUp({ group, headSha: view.headSha, threads })
    const own = group.find((job) => job.status === 'yours')
    if (own) {
      await ownPullRequests.refresh({ job: own, view, threads })
    }
  } else if (group.some((job) => job.status === 'yours')) {
    enqueue(() => removeWorktree(group[0].pr), { repo: group[0].pr.repo })
  }
}

/**
 * Removes a closed PR of yours' worktree, unless it holds work not on GitHub.
 * Best effort: it only logs.
 * @param {import('./types.js').PullRequest} pr - The PR
 */
async function removeWorktree(pr) {
  try {
    const kept = await removeOwnWorktree({ pr, repoPath: await pathOf(pr) })
    if (kept) {
      app.logger.warn(`${pr.url} is closed: ${kept}`)
    }
  } catch (error) {
    app.logger.warn(
      `Couldn't remove the worktree for ${pr.url}: ${error.message}`
    )
  }
}

// Each tracked PR's change mark when it was last read in full, by URL, and
// when every PR was last read in full.
const changeMarks = new Map()
let lastFullRefresh = 0
// What each check cost and when, over the last hour, oldest first, to pace
// checks; and what GitHub last said of its points, for the PR timings page.
const refreshSpend = []
let latestRateLimit

/**
 * Refreshes tracked PRs from GitHub: their reviews, their follow-up state
 * and, for your own PRs, their comments. A cheap check first finds which
 * have changed since they were last read, and only those are read in full,
 * except every config.fullRefreshMs, when all are. Drops PRs waiting for
 * you that have been merged or closed since they were linked. A reviewed PR
 * that's been merged keeps its last reviews and isn't looked up again.
 * @returns {Promise<import('./github-batch.js').QueryCost | undefined>} What the queries cost, if any ran
 */
async function refreshPullRequests() {
  const tracked = Map.groupBy(
    jobs
      .list()
      .filter((job) => REFRESHED_STATUSES.has(job.status) && !job.prState),
    (job) => job.pr.url
  )
  if (tracked.size === 0) {
    return undefined
  }
  const prs = [...tracked.values()].map(([job]) => job.pr)
  const checked = await fetchChangeMarks({ prs })
  const isFullDue = Date.now() - lastFullRefresh >= config.fullRefreshMs
  const finished = finishedLocalWork(prs)
  const changed = prs.filter(
    ({ url }) =>
      isFullDue ||
      finished.has(url) ||
      !checked.marks.has(url) ||
      checked.marks.get(url) !== changeMarks.get(url)
  )
  if (changed.length === 0) {
    return checked.rateLimit
  }
  const rateLimit = await readInFull({ prs: changed, tracked, checked })
  if (isFullDue) lastFullRefresh = Date.now()
  return rateLimit
    ? { ...rateLimit, cost: rateLimit.cost + (checked.rateLimit?.cost ?? 0) }
    : checked.rateLimit
}

/**
 * Reads PRs in full and acts on what's changed. Each PR's change mark is
 * kept once it's been acted on, so a failure is retried next check. PRs
 * that depend on one read are read next check too, as their failed journey
 * tests may need re-running now it's moved.
 * @param {{ prs: import('./types.js').PullRequest[], tracked: Map<string, import('./jobs.js').Job[]>, checked: { marks: Map<string, string> } }} read - The PRs to read, every tracked PR's jobs by URL, and the marks the change check read
 * @returns {Promise<import('./github-batch.js').QueryCost | undefined>} What the queries cost
 */
async function readInFull({ prs, tracked, checked }) {
  const { snapshots, errors, rateLimit } = await fetchPullRequests({
    prs,
    myLogin
  })
  for (const [url, error] of errors) {
    app.logger.warn(`Couldn't refresh ${url}: ${error}`)
  }
  if (snapshots.size === 0 && errors.size > 0) {
    throw new Error('No PR could be read from GitHub')
  }
  for (const [url, snapshot] of snapshots) {
    await refreshPullRequest({ snapshot, group: tracked.get(url) }).then(
      () => changeMarks.set(url, checked.marks.get(url)),
      (error) => app.logger.warn(`Couldn't refresh ${url}: ${error.message}`)
    )
    for (const [dependent, group] of tracked) {
      if (group.some((job) => job.dependsOn?.includes(url))) {
        changeMarks.delete(dependent)
      }
    }
  }
  await markApprovedMessages()
  return rateLimit
}

// PRs the bridge was working on at the last check: reviewing, checking,
// posting, addressing comments, fixing checks or merging main in.
let busyLastCheck = new Set()

/**
 * @param {import('./jobs.js').Job} job - A job
 * @returns {boolean} Whether the bridge is working on its PR, so a refresh holds back what it would do
 */
const isBusy = (job) =>
  ['queued', 'running'].includes(job.status) ||
  Boolean(
    job.rechecking ||
    job.pendingFollowUp ||
    job.posting ||
    job.addressing ||
    job.pendingAddress ||
    job.checksFixing ||
    job.branchUpdating
  )

/**
 * The PRs the bridge has finished working on since the last check. Work
 * that changes nothing on GitHub, such as a check that posts nothing, leaves
 * a PR's change mark as it was, but what a refresh held back while it ran,
 * such as a follow-up check or auto-fix, may be due now.
 * @param {import('./types.js').PullRequest[]} prs - The tracked PRs
 * @returns {Set<string>} Their URLs
 */
function finishedLocalWork(prs) {
  const busy = new Set(
    jobs
      .list()
      .filter(isBusy)
      .map((job) => job.pr.url)
  )
  const finished = new Set(
    prs
      .map(({ url }) => url)
      .filter((url) => busyLastCheck.has(url) && !busy.has(url))
  )
  busyLastCheck = busy
  return finished
}

// Messages already marked ✅, or had it taken off, since the bridge started.
// Doing either again after a restart does no harm: Slack keeps one reaction
// per person, and taking off one that isn't there is ignored.
const markedApproved = new Set()
const markedHeldBack = new Set()

/**
 * Marks each Slack message whose PRs have all been approved on GitHub with ✅,
 * in place of the bridge's 💬. A message whose PR was approved but then has
 * another reviewer's comments open, or a change request, goes back to 💬.
 */
async function markApprovedMessages() {
  const all = jobs.list()
  for (const messageTs of approvedMessages(all)) {
    if (!markedApproved.has(messageTs)) {
      markedApproved.add(messageTs)
      markedHeldBack.delete(messageTs)
      await slack.react({ action: 'add', messageTs, name: 'white_check_mark' })
      await slack.react({ action: 'remove', messageTs, name: 'speech_balloon' })
    }
  }
  for (const messageTs of heldBackMessages(all)) {
    if (!markedHeldBack.has(messageTs)) {
      markedHeldBack.add(messageTs)
      markedApproved.delete(messageTs)
      await slack.react({
        action: 'remove',
        messageTs,
        name: 'white_check_mark'
      })
      await slack.react({ action: 'add', messageTs, name: 'speech_balloon' })
    }
  }
}

const REFRESHED_STATUSES = new Set([
  'pending',
  'done',
  'yours',
  'reviewedByYou'
])

/**
 * @param {{ job: import('./jobs.js').Job, view: { reviews: import('./github-reviews.js').PeerReview[], headSha: string } }} pr - A job whose PR is open, and the PR's reviews and head commit
 * @returns {Partial<import('./jobs.js').Job>} A waiting PR you've since reviewed yourself, such as from a Claude session, moves to Reviewed
 */
const reviewedChanges = ({ job, view }) =>
  job.status === 'pending' && isReviewedByYou(view)
    ? { status: 'reviewedByYou', finishedAt: new Date().toISOString() }
    : {}

/**
 * @param {{ job: import('./jobs.js').Job, state: string }} pr - A job whose PR has been merged or closed, and its state: MERGED or CLOSED
 * @returns {Partial<import('./jobs.js').Job>} A waiting PR or one of yours drops off; every one records the state and isn't looked up again
 */
const closedChanges = ({ job, state }) =>
  job.status === 'pending' || job.status === 'yours'
    ? { status: 'closed', prState: state, finishedAt: new Date().toISOString() }
    : { prState: state }

/**
 * Clears what's recorded about follow-ups on a PR's older reviews: only the
 * followed one is checked, so anything left on the others is out of date.
 * @param {{ group: import('./jobs.js').Job[], job: import('./jobs.js').Job }} pr - The PR's jobs, and the one followed
 */
function clearOlderFollowUps({ group, job }) {
  for (const member of group) {
    if (
      member !== job &&
      (member.followUp || member.openThreads !== undefined)
    ) {
      jobs.update({
        id: member.id,
        followUp: undefined,
        followUpSeenHead: undefined,
        openThreads: undefined
      })
    }
  }
}

/**
 * Flags a PR your agent posted on for a follow-up check when its author has
 * pushed commits or replied in one of the agent's open threads since the last
 * check, or (for a PR reviewed here) pushed any new commits. Only the latest
 * review is followed up, and not while the PR is waiting for or having a
 * full review. With auto-review on, the check is queued straight away, unless
 * the last automatic check of this head commit failed: then it waits for
 * Review on the review page, so a failing check isn't run every few seconds.
 * @param {{ group: import('./jobs.js').Job[], headSha: string, threads: import('./threads.js').ReviewThread[] }} pr - The PR's jobs, newest first, its head commit now, and its review threads
 */
async function checkForFollowUp({ group, headSha, threads: allThreads }) {
  const job = followedJob(group)
  if (!job) {
    return
  }
  clearOlderFollowUps({ group, job })
  const isBeingReviewed = group.some((member) =>
    ['pending', 'queued', 'running'].includes(member.status)
  )
  const threads = allThreads
    ? yourOpenThreads({ threads: allThreads, myLogin })
    : await fetchYourOpenThreads({ pr: job.pr, myLogin })
  // For the review page's Ready to approve section, which waits for your
  // own comments too.
  jobs.update({ id: job.id, openThreads: threads.length })
  const baseline = followUpBaseline(job)
  if (!baseline || isBeingReviewed || job.rechecking || job.pendingFollowUp) {
    return
  }
  const followUp = followUpReason({
    threads: agentThreads(threads),
    headSha,
    myLogin,
    // Any new commits are reviewed on a PR your agent reviewed here; one you
    // reviewed yourself is only followed up for your agent's threads.
    watchCommits: job.status === 'done',
    ...baseline
  })
  jobs.update({ id: job.id, followUp, followUpSeenHead: followUp && headSha })
  const failedBefore = job.followUpError && job.followUpHead === headSha
  if (followUp && settings.autoReview && !failedBefore) {
    app.logger.info(`Auto-rechecking ${job.pr.url}: ${followUp}`)
    queueRecheck({ id: job.id, headSha })
  }
}

/**
 * What a follow-up check compares against: the commit first reviewed, and the
 * commit and time last checked. For a review the bridge posted, that's its
 * own record; for one posted elsewhere (such as from a Claude session), it's
 * the commit your latest review on GitHub was of.
 * @param {import('./jobs.js').Job} job - A reviewed PR's job
 * @returns {{ sinceSha: string, checkedSha: string, checkedAt: string } | undefined} The baseline, or undefined if there's no review to follow up
 */
function followUpBaseline(job) {
  const sinceSha =
    job.headSha ??
    job.reviews?.find((review) => review.kind !== 'human' && review.commit)
      ?.commit
  if (!sinceSha) {
    return undefined
  }
  return {
    sinceSha,
    checkedSha: job.checkedSha ?? sinceSha,
    // Any reply counts until the first check.
    checkedAt: job.checkedAt ?? job.finishedAt ?? new Date(0).toISOString()
  }
}

/**
 * Queues a follow-up check of a reviewed PR, one at a time with reviews.
 * @param {{ id: string, headSha?: string }} request - Which job, and the PR's head commit when it was flagged
 */
function queueRecheck({ id, headSha }) {
  const job = jobs.update({
    id,
    rechecking: 'queued',
    followUpError: undefined,
    followUpHead: headSha
  })
  enqueue(() => runRecheck(job))
}

/**
 * @param {{ pr: import('./types.js').PullRequest, path: string, found: import('./types.js').Finding[] }} check - The PR, where it's checked out, and what a follow-up check found
 * @returns {import('./types.js').Finding[]} The findings with IDs, their paths as GitHub has them
 */
const newFindings = ({ pr, path, found }) =>
  withIds(
    findingsFor({
      findings: found.map((finding) => ({ ...finding, pr: pr.url })),
      url: pr.url,
      path
    })
  )

/**
 * Checks the PR out at its head and asks about your agent's open
 * threads and the commits since the last check.
 * @param {import('./jobs.js').Job} job - The reviewed PR's job
 * @returns {Promise<import('./types.js').FollowUp>} What to post
 */
async function buildFollowUp(job) {
  const { pr } = job
  // Taken before the threads are read, so a reply posted during the check is
  // still new next time.
  const checkedAt = new Date().toISOString()
  const threads = agentThreads(await fetchYourOpenThreads({ pr, myLogin }))
  const checkouts = await checkOutPullRequests([{ pr, path: await pathOf(pr) }])
  const { path, headSha } = checkouts.get(pr.url)
  app.logger.info(`Rechecking ${pr.url} at ${headSha}`)
  const result = await recheckPullRequest({
    target: { pr, path, headSha, isContext: false },
    ...followUpBaseline(job),
    threads,
    leftForYou: leftForYou.on(pr),
    categories: categoriesOf(await currentPatterns())
  })
  const findings = newFindings({ pr, path, found: result.findings })
  await saveInsights({
    results: [
      pullRequestFindings({ job, findings, headSha, model: result.model })
    ],
    source: 'recheck'
  })
  await saveOutcomes({
    decisions: result.threads,
    threads,
    pr,
    date: localDateOf(new Date(checkedAt))
  })
  return {
    headSha,
    checkedAt,
    summary: result.summary,
    actions: followUpActions({ decisions: result.threads, threads }),
    findings,
    newComments: splitFindings(findings).postable.length,
    ...(result.model && { model: result.model })
  }
}

/**
 * Runs a follow-up check. With auto-review on, its replies, resolutions and new
 * comments are posted straight away; otherwise they wait for Post follow-up.
 * The check is only recorded once its results are posted, so a restart before
 * then flags the PR again rather than losing them.
 * @param {import('./jobs.js').Job} job - The reviewed PR's job
 */
async function runRecheck(job) {
  const { id, pr } = job
  jobs.update({ id, rechecking: 'running' })
  try {
    const followUp = await buildFollowUp(job)
    jobs.update({ id, pendingFollowUp: followUp, rechecking: undefined })
    const isEmpty = followUp.actions.length === 0 && followUp.newComments === 0
    if (settings.autoReview || isEmpty) {
      await postFollowUp({ id })
    }
  } catch (error) {
    app.logger.error(`Recheck of ${pr.url} failed`, error)
    jobs.update({ id, followUpError: error.message.slice(0, 500) })
  } finally {
    jobs.update({ id, rechecking: undefined })
  }
}

/**
 * Skips a follow-up check from the review page: the PR is treated as checked
 * at the commit it was flagged at, so it isn't flagged again until something
 * new happens.
 * @param {{ id: string }} request - Which job
 */
async function skipFollowUp({ id }) {
  const job = jobs.get(id)
  await recordCheck({
    job,
    headSha: job.followUpSeenHead ?? job.checkedSha ?? job.headSha,
    checkedAt: new Date().toISOString()
  })
  app.logger.info(`Skipping the follow-up on ${job.pr.url} (${job.followUp})`)
}

/**
 * Records which commit a follow-up check looked at, and when, so the PR isn't
 * flagged again until something new happens. Saved in the report too, for
 * restarts.
 * @param {{ job: import('./jobs.js').Job, headSha: string, checkedAt: string }} check - The job, the commit checked, and when the check read the threads
 */
async function recordCheck({ job, headSha, checkedAt }) {
  const fields = { checkedSha: headSha, checkedAt }
  jobs.update({ id: job.id, ...fields, followUp: undefined })
  if (job.reportPath) {
    await setReportFields({ reportPath: job.reportPath, fields }).catch(
      (error) =>
        app.logger.error(`Couldn't save the check of ${job.pr.url}`, error)
    )
  }
}

/**
 * Posts one thread's reply, then resolves it if it's fixed. The steps are
 * marked done as they go, so trying again after a failure never repeats one.
 * @param {{ pr: import('./types.js').PullRequest, action: import('./threads.js').ThreadAction }} post - The PR, and the reply to post
 */
async function postAction({ pr, action }) {
  if (!action.replied) {
    await replyToThread({ pr, thread: action.thread, body: action.body })
    action.replied = true
  }
  if (action.resolve) {
    await resolveThread({ thread: action.thread })
  }
}

/**
 * Posts a follow-up check's results: each reply (resolving the threads it
 * judged fixed), then any new findings the agent may post as a review, and
 * leaves the rest for you, then records the check.
 * Each reply is dropped from the waiting results once posted, and only one
 * post runs at a time, so nothing is ever posted twice.
 * @param {{ id: string }} request - Which job
 */
async function postFollowUp({ id }) {
  const job = jobs.update({ id, posting: true })
  const { pr, pendingFollowUp: followUp } = job
  followUp.done ??= { resolved: 0, notAddressed: 0 }
  const { done } = followUp
  try {
    while (followUp.actions.length > 0) {
      const [action] = followUp.actions
      await postAction({ pr, action })
      followUp.actions.shift()
      done[action.resolve ? 'resolved' : 'notAddressed']++
    }
    if (followUp.findings.length > 0) {
      const { headSha, findings, model } = followUp
      const { left } = await postNew({ pr, headSha, findings, model })
      followUp.findings = []
      await leftForYou.add({
        id,
        findings: asLeft({ findings: left, headSha, model })
      })
    }
    await recordCheck({ job, ...followUp })
    jobs.update({
      id,
      pendingFollowUp: undefined,
      followUpError: undefined,
      lastFollowUp: { ...done, at: new Date().toISOString() }
    })
    app.logger.info(
      `Followed up on ${pr.url}: ${done.resolved} resolved, ${done.notAddressed} still open`
    )
  } catch (error) {
    app.logger.error(`Couldn't post the follow-up on ${pr.url}`, error)
    jobs.update({ id, followUpError: error.message.slice(0, 500) })
    throw error
  } finally {
    jobs.update({ id, posting: false })
  }
  await refreshReviews(job)
}

/**
 * Offers a review of each PR a message links to. They're looked up together,
 * so with auto-review on, each group is queued once with all its PRs.
 * @param {import('./channel.js').SlackMessage} message - A message in the allowed channel
 */
async function offerLinkedPullRequests(message) {
  const { accepted, ignored } = findPullRequests({
    event: message,
    owner: config.githubOwner
  })
  for (const url of ignored) {
    app.logger.info(`Skipping ${url}: not a ${config.githubOwner} repo`)
  }
  const offered = await Promise.all(
    accepted.map((pr) =>
      offerReview({
        pr,
        messageTs: message.ts,
        threadTs: message.thread_ts ?? message.ts,
        isFromBot: Boolean(message.bot_id)
      }).catch((error) => {
        app.logger.error(`Couldn't offer a review of ${pr.url}`, error)
        return undefined
      })
    )
  )
  if (!settings.autoReview) {
    return
  }
  const waiting = offered.filter((job) => job?.status === 'pending')
  const onlyIds = new Set(waiting.map((job) => job.id))
  for (const groupId of new Set(waiting.map((job) => job.groupId))) {
    const first = waiting.find((job) => job.groupId === groupId)
    app.logger.info(`Auto-reviewing ${first.pr.url} and its group`)
    await decide({ id: first.id, review: true, onlyIds })
  }
}

/**
 * Offers a message's PRs without waiting: they show on the page even while
 * another review is running.
 * @param {{ ts: string }} message - A message in the allowed channel
 */
const offerAll = (message) => {
  offerLinkedPullRequests(message).catch((error) =>
    app.logger.error(`Couldn't offer the PRs in message ${message.ts}`, error)
  )
}

/**
 * Remembers the latest message seen, for the next startup's scan. Best
 * effort: it only logs a failure.
 * @param {string} ts - A Slack message's timestamp
 */
function recordSeen(ts) {
  // One write at a time, so a later message is never overwritten by an
  // earlier one.
  seenWrites = seenWrites
    .then(() => writeLastSeen({ file: config.lastSeenFile, ts }))
    .catch((error) =>
      app.logger.warn(`Couldn't save the last message seen: ${error.message}`)
    )
}
let seenWrites = Promise.resolve()

/**
 * Reads the latest message seen as of now: a message arriving during the read
 * waits its turn, so it can't hide those missed before it.
 * @returns {Promise<number | undefined>} When it was posted (ms), if known
 */
function lastSeenNow() {
  const reading = seenWrites.then(() => readLastSeen(config.lastSeenFile))
  seenWrites = reading
  return reading
}

/**
 * Makes the catch-up for each time Slack reconnects: it offers any PR linked
 * while disconnected. Unlike at startup, PRs skipped or failed before then
 * aren't offered again.
 * @param {string} botUserId - The bot's Slack user ID
 * @returns {() => Promise<void>} The catch-up
 */
function createReconnectCatchUp(botUserId) {
  const scanFrom = createScanQueue((since) =>
    offerUnfinishedLinks({
      botUserId,
      since,
      // Those that arrived live: their PRs may have been skipped since.
      handled: new Set(jobs.list().map((job) => job.messageTs))
    })
  )
  return async () =>
    scanFrom(
      scanStartAfterDrop({
        lastSeen: await lastSeenNow(),
        now: Date.now(),
        maxAgeMs: config.catchUpMaxAgeMs
      })
    )
}

/**
 * Offers any PR linked since a time, including in threads, that the bridge
 * hasn't reviewed, so a restart or a dropped connection loses nothing.
 * A message with 💬 from the bridge (or ❓ from older reviews), or ✅ because
 * its PRs are approved, is skipped; one with nothing to raise has no reaction, so its PRs are looked
 * up again, but already reviewed at that commit, they aren't offered. PRs
 * that were skipped or whose review failed are offered again too. Reviews
 * restored without their Slack message are linked back to it first.
 * @param {{ botUserId: string, since: Date, handled?: Set<string | undefined> }} scan - The bot's Slack user ID, when to scan from, and the timestamps of messages to leave out
 */
async function offerUnfinishedLinks({ botUserId, since, handled = new Set() }) {
  const { messages, isFinished } = await readWeekOfLinks({ botUserId, since })
  for (const message of messages) {
    if (
      Number(message.ts) * 1000 >= since.getTime() &&
      !handled.has(message.ts) &&
      !isFinished(message) &&
      isNewPost(message) &&
      message.user !== botUserId
    ) {
      offerAll(message)
    }
  }
  const latest = messages.at(-1)
  if (latest) {
    recordSeen(latest.ts)
  }
}

/**
 * Reads the last week of the channel, and links reviews restored without
 * their Slack message back to it: messages the bridge marked first, as those
 * are what its reviews were of.
 * @param {{ botUserId: string, since: Date }} scan - The bot's Slack user ID, and where the scan for links to offer starts
 * @returns {Promise<{ messages: import('./channel.js').SlackMessage[], isFinished: (message: import('./channel.js').SlackMessage) => boolean }>} The messages, and whether the bridge has marked one as reviewed
 */
async function readWeekOfLinks({ botUserId, since }) {
  app.logger.info(
    `Scanning the channel for PR links since ${since.toISOString()}`
  )
  // The whole week is read, so reviews restored without their Slack message
  // can be linked back to it, but only messages since then are offered.
  const weekAgo = new Date(Date.now() - config.catchUpMaxAgeMs)
  const messages = await slack.recentMessages({
    since: weekAgo,
    threadsSince: weekAgo
  })
  const isFinished = (message) =>
    message.reactions?.some(
      (reaction) =>
        OUTCOME_REACTIONS.includes(reaction.name) &&
        reaction.users?.includes(botUserId)
    )
  // Messages the bridge marked first, as those are what its reviews were of.
  for (const message of [
    ...messages.filter(isFinished),
    ...messages.filter((message) => !isFinished(message))
  ]) {
    await slackLinks.remember(message)
  }
  return { messages, isFinished }
}

/**
 * Saves a job's Slack message in its review's report, if it has one. Best
 * effort: it only logs a failure.
 * @param {import('./slack-links.js').LinkedJob} linked - The job, and where its PR was linked
 */
async function saveSlackLink({ job, link }) {
  if (!job.reportPath) {
    return
  }
  await setReportFields({ reportPath: job.reportPath, fields: link }).catch(
    (error) =>
      app.logger.warn(
        `Couldn't save the Slack message for ${job.pr.url}: ${error.message}`
      )
  )
}

const slackLinks = createSlackLinks({
  jobs,
  owner: config.githubOwner,
  saveLink: saveSlackLink
})

app.event('message', async ({ event, context }) => {
  const isOwnMessage =
    event.user === context.botUserId || event.bot_id === context.botId
  // Checked again here as well as in the middleware, in case it's ever removed.
  if (
    event.channel !== ALLOWED_CHANNEL_ID ||
    !isNewPost(event) ||
    isOwnMessage
  ) {
    return
  }
  recordSeen(event.ts)
  await slackLinks
    .remember(event)
    .catch((error) =>
      app.logger.warn(`Couldn't link ${event.ts} to its PRs: ${error.message}`)
    )
  offerAll(event)
})

// The bank holidays, for working hours on the dashboard and PR stats: read
// now, so they're known by the time a page asks.
const bankHolidays = createBankHolidays({ logger: app.logger })
bankHolidays.load()

/**
 * Whether other reads of GitHub should wait, as the bridge's own checks would
 * soon have to.
 * @returns {string | undefined} When GitHub's query points reset (ISO), if they're low
 */
const pointsLow = () =>
  latestRateLimit &&
  latestRateLimit.remaining < config.refreshPointsReserve &&
  Date.parse(latestRateLimit.resetAt) > Date.now()
    ? latestRateLimit.resetAt
    : undefined

// How long PRs take, for the PR timings page: read once the bridge has
// started, then again in the background once an hour, so the page doesn't
// wait for GitHub.
const pullRequestTimings = createPullRequestTimings({
  owner: config.githubOwner,
  isStarted: () => !loading,
  pointsLow,
  bankHolidays,
  logger: app.logger
})

await startWebServer({
  store: jobs,
  port: config.webPort,
  pageFile: PAGE_FILE,
  onDecision: decide,
  onPost: ({ id }) => {
    const job = jobs.get(id)
    if (job.pendingAddress) {
      return ownPullRequests.postAddress({ id })
    }
    return job.pendingFollowUp
      ? postFollowUp({ id })
      : postSavedFindings({ id })
  },
  onLeftForYou: async ({ id, findingId, action }) => {
    if (action === 'dismiss') return leftForYou.dismiss({ id, findingId })
    const { alreadyRaised } = await leftForYou.post({ id, findingId })
    await refreshReviews(jobs.get(id))
    return alreadyRaised
      ? "Someone has already raised that on the PR, so it wasn't posted again."
      : undefined
  },
  onRecheck: queueRecheck,
  onSkipFollowUp: skipFollowUp,
  onAddress: ({ id }) => ownPullRequests.queueAddress({ id }),
  settings,
  harnesses: harnessStatuses,
  signIn: createSignIn(),
  onSettingsChange: (changed) => {
    chooseHarness(changed.harness)
    chooseOllamaModel(changed.ollamaModel)
    // A setting such as auto-fix changes what a refresh does with PRs that
    // haven't changed, so the next check reads them all.
    lastFullRefresh = 0
    return writeSettings({ file: config.settingsFile, settings: changed })
  },
  recentTokens: () =>
    tokensInWindow({
      file: config.usageFile,
      windowMs: config.usageWindowMs,
      harness: chosenHarness().name
    }),
  tokenWindowHours: config.usageWindowMs / (60 * 60 * 1000),
  insightsPageFile: INSIGHTS_PAGE_FILE,
  insightsReport: currentInsightsReport,
  pullRequestTimings,
  rulesAnalysis: createRulesAnalyser({ enqueue, logger: app.logger }),
  isLoading: () => loading,
  // Weekends only until the bank holidays are read.
  workingHours: () => workingHoursOf(bankHolidays.known() ?? new Set()),
  logger: app.logger
})
setInterval(
  () => jobs.expirePending(config.pendingMaxAgeMs),
  60 * 60 * 1000
).unref()

/**
 * Starts tracking open PRs the bridge has no record of that you opened, have
 * reviewed or have been asked to review, such as one whose Slack link was too
 * old for the startup scan. Each is linked to its message from the last week
 * of the channel, if it has one. One you approved whose approval was
 * dismissed by new commits is waiting for your review again.
 */
async function trackPullRequestsFromGitHub() {
  try {
    const found = await searchTrackedPullRequests({
      owner: config.githubOwner,
      // The team's repos, including those outside the workspace such as
      // nrf-library.
      isWanted: (repo) => repo.startsWith('nrf-')
    })
    const isTracked = (pr) =>
      jobs
        .list()
        .some((job) => job.pr.repo === pr.repo && job.pr.number === pr.number)
    for (const pr of found.filter((candidate) => !isTracked(candidate))) {
      app.logger.info(`Found ${pr.url} on GitHub`)
      const job = await offerReview({
        pr,
        // Its message may be too old for the scan to have offered it. Known
        // now, it puts the PR in its message's group.
        ...slackLinks.linkFor(pr),
        isFromBot: false
      })
      // In case its message arrived while it was being added.
      await slackLinks.linkJobs()
      if (job?.status === 'pending' && settings.autoReview) {
        app.logger.info(`Auto-reviewing ${pr.url} and its group`)
        await decide({ id: job.id, review: true, onlyIds: new Set([job.id]) })
      }
    }
  } catch (error) {
    app.logger.warn(`Couldn't look for PRs on GitHub: ${error.message}`)
  }
}

setInterval(trackPullRequestsFromGitHub, TRACK_FROM_GITHUB_MS).unref()
/**
 * Refreshes every tracked PR from GitHub.
 * @returns {Promise<{ rateLimit?: import('./github-batch.js').QueryCost, failed: boolean }>} What the check cost, and whether it failed
 */
const refresh = () =>
  refreshPullRequests().then(
    (rateLimit) => ({ rateLimit, failed: false }),
    (error) => {
      app.logger.error("Couldn't refresh PRs from GitHub", error)
      return { failed: true }
    }
  )

/**
 * Checks GitHub again and again, each check starting once the last has
 * finished, paced to stay within the share of GitHub's hourly query points
 * set aside for it.
 * @param {number} [lastDelay] - How long it waited before this check
 */
async function keepRefreshing(lastDelay) {
  const { rateLimit, failed } = await refresh()
  const now = Date.now()
  if (rateLimit) {
    latestRateLimit = rateLimit
    refreshSpend.push({ at: now, cost: rateLimit.cost })
  }
  while (refreshSpend.length && now - refreshSpend[0].at >= 60 * 60 * 1000) {
    refreshSpend.shift()
  }
  const delay = nextCheckDelay({
    rateLimit,
    spent: refreshSpend,
    failed,
    lastDelay,
    minMs: config.refreshMinMs,
    maxMs: config.refreshMaxMs,
    budgetPerHour: config.refreshPointsPerHour,
    reserve: config.refreshPointsReserve,
    now
  })
  setTimeout(() => keepRefreshing(delay), delay).unref()
}

// Read before connecting, as a message arriving then would move it on.
const lastSeenBeforeStart = await readLastSeen(config.lastSeenFile)
await app.start()
app.logger.info(`Listening for PR links in channel ${ALLOWED_CHANNEL_ID} only`)
const { user_id: botUserId } = await app.client.auth.test()
onReconnect({
  receiver,
  catchUp: createReconnectCatchUp(botUserId),
  logger: app.logger
})
try {
  await offerUnfinishedLinks({
    botUserId,
    since: scanStart({
      lastSeen: lastSeenBeforeStart,
      now: Date.now(),
      minAgeMs: config.pendingMaxAgeMs,
      maxAgeMs: config.catchUpMaxAgeMs
    })
  })
  await trackPullRequestsFromGitHub()
  await keepRefreshing()
} finally {
  loading = false
}
// After startup's own GitHub calls, so it doesn't add to them. Each call
// reads GitHub again only once the timings are an hour old.
const readPullRequestTimings = () =>
  pullRequestTimings().catch((error) =>
    app.logger.warn(`Couldn't read PR timings from GitHub: ${error.message}`)
  )
readPullRequestTimings()
setInterval(readPullRequestTimings, TIMINGS_FRESH_MS / 4).unref()

/** How often to look for people's comments on newly merged PRs. */
const LOG_HUMAN_REVIEWS_MS = 60 * 60 * 1000

const logHumanReviews = createHumanReviews({
  owner: config.githubOwner,
  pointsLow,
  logger: app.logger
})
// Each look starts an hour after the last finished, so two never overlap: the
// first may have two weeks of PRs to read.
const keepLoggingHumanReviews = async () => {
  await logHumanReviews()
  await compareLoggedReviews({ logger: app.logger })
  setTimeout(keepLoggingHumanReviews, LOG_HUMAN_REVIEWS_MS).unref()
}
keepLoggingHumanReviews()

/** How often to look for your PRs' worktrees left after their PRs closed. */
const SWEEP_WORKTREES_MS = 60 * 60 * 1000

// Removes your PRs' worktrees left after their PRs merged or closed, which
// would otherwise stop you checking their branches out. Queued on its own,
// so it never runs beside work in a worktree. A PR GitHub can't find, such
// as a folder you named yourself, counts as open, so its worktree stays.
const sweepWorktrees = () =>
  enqueue(async () => {
    const { removed, kept } = await removeClosedWorktrees({
      repoPaths,
      isClosed: async ({ repo, number }) =>
        (await fetchPullRequestState({
          owner: config.githubOwner,
          repo,
          number
        }).catch((error) => {
          app.logger.debug(
            `Couldn't read ${repo}#${number}'s state, so its worktree stays: ${error.message}`
          )
          return 'OPEN'
        })) !== 'OPEN'
    })
    for (const name of removed) {
      app.logger.info(`Removed ${name}: its PR is merged or closed`)
    }
    for (const why of kept) {
      app.logger.warn(`A merged or closed PR's worktree was kept: ${why}`)
    }
  })
sweepWorktrees()
setInterval(sweepWorktrees, SWEEP_WORKTREES_MS).unref()
