import { parseDependsOn } from './groups.js'
import { parseMergeDanger } from './merge-danger.js'
import { run } from './run.js'
import { fetchThreads } from './threads.js'

const COUNTED_STATES = new Set(['APPROVED', 'CHANGES_REQUESTED', 'COMMENTED'])

/** Starts every review the agent posts, so it can be told apart from yours. */
export const AGENT_REVIEW_PREFIX = '🤖 Review agent'

/** Starts the review the agent posts when it finds nothing to raise. */
export const AGENT_NOTHING_RAISED = `${AGENT_REVIEW_PREFIX}: nothing to raise`

/**
 * @typedef {'agent' | 'me' | 'human'} ReviewerKind - Your review agent, you, or someone else
 */

/**
 * @typedef {object} PeerReview
 * @property {string} reviewer - GitHub login
 * @property {ReviewerKind} kind - Whose review it is
 * @property {'APPROVED' | 'CHANGES_REQUESTED' | 'COMMENTED'} state - Their latest review
 * @property {string} [commit] - The commit their latest review was of
 * @property {number} comments - How many comments they've left on the PR: on lines, in its conversation, and as numbered findings in their review summaries
 * @property {boolean} [commentsOnly] - Set when they've only commented in the conversation, with no review
 * @property {boolean} [nothingRaised] - Set when it's your agent's review saying it found nothing to raise
 * @property {number} [openThreads] - How many unresolved threads they started on the PR, once its threads are read
 * @property {boolean} [signedOff] - Set when a person's approval has a comment, which a PR whose Merge Danger needs a sign-off waits for
 */

/**
 * @typedef {{ id?: string, author?: { login?: string }, state: string, body?: string, commit?: { oid: string }, submittedAt?: string }} GitHubReview - A review as GitHub returns it
 */

/**
 * @typedef {{ author?: { login?: string }, body?: string, createdAt: string, url?: string }} ConversationComment - A comment in a PR's conversation, as GitHub returns it
 */

/**
 * A person's review whose summary lists numbered findings. They have no
 * threads, so where they stand is read from what came after: the PR's author
 * tagging the reviewer in its conversation answers them, and the reviewer
 * approving settles them.
 * @typedef {object} SummaryReview
 * @property {string} id - The review's GraphQL ID
 * @property {string} reviewer - Who wrote it
 * @property {string} submittedAt - When (ISO)
 * @property {string} body - Its summary
 * @property {number[]} findings - The numbers of its findings, as written
 * @property {'open' | 'replied' | 'settled'} status - Not answered yet; answered, waiting for the reviewer; or settled by the reviewer approving since
 * @property {string} [answer] - The author's latest comment tagging the reviewer since, if any
 * @property {string} [answerUrl] - Where that comment is on GitHub
 */

/**
 * @typedef {object} InlineComment
 * @property {string} login - Who wrote it
 * @property {string} body - How it starts
 */

/** Starts every inline comment and reply the agent posts. */
const AGENT_MARK = '🤖'

/**
 * Each reviewer's latest review of a PR, leaving out the PR's author, bots and
 * dismissed or unsubmitted reviews. Reviews from your account are split into
 * your agent's (they start with AGENT_REVIEW_PREFIX) and your own. A later
 * comment doesn't hide an earlier approval or change request: GitHub treats
 * those as standing. Each carries how many inline comments that reviewer has
 * left, with your account's split the same way (the agent's start with 🤖),
 * plus the numbered findings a person wrote in their review summaries.
 * @param {{ reviews: GitHubReview[], comments?: InlineComment[], author: string, myLogin: string }} pr - The PR's reviews, oldest first, its inline comments, its author's login, and yours
 * @returns {PeerReview[]} One entry per reviewer
 */
export function peerReviews({ reviews, comments = [], author, myLogin }) {
  const counts = commentCounts({ comments, myLogin })
  const isPeer = (reviewer) =>
    Boolean(reviewer) && reviewer !== author && !reviewer.endsWith('[bot]')
  const summaryFindings = summaryFindingCounts({ reviews, myLogin })
  const latest = new Map()
  for (const { author: reviewAuthor, state, body = '', commit } of reviews) {
    const reviewer = reviewAuthor?.login
    if (!isPeer(reviewer) || !COUNTED_STATES.has(state)) {
      continue
    }
    const kind = kindOf({ reviewer, body, myLogin })
    const key = `${kind}:${reviewer}`
    const previous = latest.get(key)?.state
    const keepsStanding =
      previous && previous !== 'COMMENTED' && state === 'COMMENTED'
    if (!keepsStanding) {
      latest.set(key, {
        reviewer,
        kind,
        state,
        commit: commit?.oid,
        comments: 0,
        ...(state === 'APPROVED' && kind !== 'agent' && body.trim()
          ? { signedOff: true }
          : {}),
        ...(kind === 'agent' && body.startsWith(AGENT_NOTHING_RAISED)
          ? { nothingRaised: true }
          : {})
      })
    }
  }
  for (const [key, review] of latest) {
    review.comments = (counts.get(key) ?? 0) + (summaryFindings.get(key) ?? 0)
  }
  return [
    ...latest.values(),
    ...commentersOnly({ counts, isPeer, reviewed: latest })
  ]
}

/**
 * How many numbered findings each person wrote in their review summaries,
 * across all their submitted reviews of the PR. Your agent's are left out: its
 * findings are inline comments, counted already.
 * @param {{ reviews: GitHubReview[], myLogin: string }} pr - The PR's reviews, and your login
 * @returns {Map<string, number>} How many, keyed by kind:login
 */
function summaryFindingCounts({ reviews, myLogin }) {
  const counts = new Map()
  for (const { author: reviewAuthor, state, body = '' } of reviews) {
    const reviewer = reviewAuthor?.login
    const kind = kindOf({ reviewer, body, myLogin })
    if (reviewer && kind !== 'agent' && COUNTED_STATES.has(state)) {
      const key = `${kind}:${reviewer}`
      counts.set(key, (counts.get(key) ?? 0) + numberedFindings(body))
    }
  }
  return counts
}

/**
 * How many findings a review's summary lists: its top-level numbered items,
 * such as "1. **The levy is priced from an unverified id**". Numbered steps
 * indented under one aren't counted.
 * @param {string} body - The review's summary
 * @returns {number} How many there are
 */
function numberedFindings(body) {
  return findingNumbers(body).length
}

/**
 * The numbers of a review summary's top-level numbered findings, as written.
 * If it numbers two lists from 1, each finding is numbered by its place
 * instead, so no two share a number.
 * @param {string} body - A review's summary
 * @returns {number[]} The numbers
 */
const findingNumbers = (body) => {
  const written = [...body.matchAll(/^(\d+)\.\s+\S/gm)].map(([, number]) =>
    Number(number)
  )
  return new Set(written).size === written.length
    ? written
    : written.map((_, index) => index + 1)
}

/**
 * Whether a review is a person's, on someone else's PR, with numbered
 * findings in its summary: not a bot's, the author's or your agent's.
 * @param {{ review: GitHubReview, author: string }} candidate - The review, and the PR's author
 * @returns {boolean} Whether it is
 */
const isSummaryReview = ({
  review: { author: reviewAuthor, state, body = '', id, submittedAt },
  author
}) =>
  Boolean(id && submittedAt && reviewAuthor?.login) &&
  reviewAuthor.login !== author &&
  !reviewAuthor.login.endsWith('[bot]') &&
  !body.startsWith(AGENT_REVIEW_PREFIX) &&
  COUNTED_STATES.has(state) &&
  findingNumbers(body).length > 0

/**
 * Whether something on a PR came after a time.
 * @param {{ item: { submittedAt?: string, createdAt?: string }, time: string }} when - A review or comment, and the time
 * @returns {boolean} Whether it came later
 */
const isAfter = ({ item, time }) =>
  Date.parse(item.submittedAt ?? item.createdAt) > Date.parse(time)

/**
 * People's reviews of a PR whose summaries list numbered findings, and where
 * each stands. An approval's findings are settled from the start; another
 * review's are settled once its reviewer approves, and answered once the
 * PR's author tags them in its conversation, as the bridge's answer does.
 * @param {{ reviews: GitHubReview[], conversation?: ConversationComment[], author: string }} pr - The PR's reviews (oldest first), its conversation comments, and its author's login
 * @returns {SummaryReview[]} The reviews, oldest first
 */
export function summaryReviews({ reviews, conversation = [], author }) {
  const found = reviews.filter((review) => isSummaryReview({ review, author }))
  return found.map(
    ({ id, author: { login: reviewer }, state, submittedAt, body }, index) => {
      const settled =
        state === 'APPROVED' ||
        reviews.some(
          (later) =>
            later.author?.login === reviewer &&
            later.state === 'APPROVED' &&
            isAfter({ item: later, time: submittedAt })
        )
      const nextReview = found
        .slice(index + 1)
        .find((later) => later.author?.login === reviewer)
      const answer = answerTo({
        conversation,
        author,
        reviewer,
        from: submittedAt,
        until: nextReview?.submittedAt
      })
      return {
        id,
        reviewer,
        submittedAt,
        body,
        findings: findingNumbers(body),
        status: settled ? 'settled' : answer ? 'replied' : 'open',
        ...(answer ? { answer: answer.body, answerUrl: answer.url } : {})
      }
    }
  )
}

/**
 * The author's latest comment tagging a reviewer between one of their reviews
 * and their next, so each review is matched with its own answer.
 * @param {{ conversation: ConversationComment[], author: string, reviewer: string, from: string, until?: string }} search - The PR's conversation comments, its author, the reviewer, when the review was submitted, and when their next review was, if any
 * @returns {ConversationComment | undefined} The answer, if there is one
 */
const answerTo = ({ conversation, author, reviewer, from, until }) =>
  conversation.findLast(
    (comment) =>
      comment.author?.login === author &&
      comment.body?.includes(`@${reviewer}`) &&
      isAfter({ item: comment, time: from }) &&
      !(until && isAfter({ item: comment, time: until }))
  )

/**
 * People who've only commented, with no review: they still show, but don't
 * count as a review.
 * @param {{ counts: Map<string, number>, isPeer: (reviewer: string) => boolean, reviewed: Map<string, PeerReview> }} pr - How many comments each reviewer left (keyed by kind:login), which logins count as peers, and the reviews already listed
 * @returns {PeerReview[]} One entry each
 */
function commentersOnly({ counts, isPeer, reviewed }) {
  return [...counts]
    .map(([key, count]) => {
      const [kind, reviewer] = key.split(/:(.*)/s)
      return { key, kind, reviewer, count }
    })
    .filter(({ key, reviewer }) => isPeer(reviewer) && !reviewed.has(key))
    .map(({ kind, reviewer, count }) => ({
      reviewer,
      kind,
      state: 'COMMENTED',
      comments: count,
      commentsOnly: true
    }))
}

/**
 * @param {{ comments: InlineComment[], myLogin: string }} pr - A PR's comments, and your login
 * @returns {Map<string, number>} How many each reviewer left, keyed by kind:login, with your agent's (they start with 🤖) apart from yours
 */
function commentCounts({ comments, myLogin }) {
  const counts = new Map()
  for (const { login, body } of comments) {
    const key = `${kindOf({ reviewer: login, body, myLogin, mark: AGENT_MARK })}:${login}`
    counts.set(key, (counts.get(key) ?? 0) + 1)
  }
  return counts
}

/**
 * Adds to each review how many unresolved threads its reviewer started, with
 * your account's split between your agent (its comments start with 🤖) and
 * you, as peerReviews splits them.
 * @param {{ reviews: PeerReview[], threads: import('./threads.js').ReviewThread[], myLogin: string }} pr - The PR's reviews and threads, and your login
 * @returns {PeerReview[]} The reviews, each with openThreads
 */
export function withOpenThreads({ reviews, threads, myLogin }) {
  const open = new Map()
  for (const { isResolved, comments } of threads) {
    const [first] = comments
    if (!isResolved && first) {
      const key = `${kindOf({ reviewer: first.author, body: first.body, myLogin, mark: AGENT_MARK })}:${first.author}`
      open.set(key, (open.get(key) ?? 0) + 1)
    }
  }
  return reviews.map((review) => ({
    ...review,
    openThreads: open.get(`${review.kind}:${review.reviewer}`) ?? 0
  }))
}

/**
 * Whether you or your agent have already reviewed a PR, so it doesn't need
 * offering: at its head commit, or at any commit if anyCommit is set.
 * @param {{ reviews: PeerReview[], headSha: string, anyCommit?: boolean }} pr - The PR's reviews and head commit, and whether any commit counts
 * @returns {boolean} Whether there's a review from your account
 */
export const isReviewedByYou = ({ reviews, headSha, anyCommit = false }) =>
  reviews.some(
    (review) =>
      review.kind !== 'human' &&
      !review.commentsOnly &&
      (anyCommit || review.commit === headSha)
  )

/**
 * @param {{ reviewer: string, body: string, myLogin: string, mark?: string }} review - Who wrote it, what it says, your login, and what your agent's text starts with
 * @returns {ReviewerKind} Whose review or comment it is
 */
function kindOf({ reviewer, body, myLogin, mark = AGENT_REVIEW_PREFIX }) {
  if (reviewer !== myLogin) {
    return 'human'
  }
  return body.startsWith(mark) ? 'agent' : 'me'
}

/**
 * @param {string} url - A PR's URL
 * @returns {{ owner: string, repo: string, number: string }} Its owner, repo and number
 */
function pullRequestOf(url) {
  const [, owner, repo, number] =
    /github\.com\/([^/]+)\/([^/]+)\/pull\/(\d+)/.exec(url)
  return { owner, repo, number }
}

/**
 * Reads who wrote each comment on a PR, and how each starts: comments on
 * lines of code, and in the PR's conversation.
 * @param {string} url - The PR's URL
 * @returns {Promise<InlineComment[]>} The comments
 */
async function fetchInlineComments(url) {
  const { owner, repo, number } = pullRequestOf(url)
  const read = async (endpoint) =>
    (
      await run({
        command: 'gh',
        args: [
          'api',
          '--paginate',
          endpoint,
          '--jq',
          '.[] | { login: .user.login, body: .body[0:8] }'
        ]
      })
    )
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line))
  const [onLines, inConversation] = await Promise.all([
    read(`repos/${owner}/${repo}/pulls/${number}/comments`),
    read(`repos/${owner}/${repo}/issues/${number}/comments`)
  ])
  return [...onLines, ...inConversation]
}

/**
 * @returns {Promise<string>} The GitHub login gh is signed in as
 */
export async function fetchMyLogin() {
  return (
    await run({ command: 'gh', args: ['api', 'user', '--jq', '.login'] })
  ).trim()
}

/**
 * @typedef {object} PullRequestView
 * @property {string} state - OPEN, MERGED or CLOSED
 * @property {string} headSha - Its head commit
 * @property {string} branch - Its head branch
 * @property {string} baseBranch - The branch it merges into
 * @property {boolean} isFromFork - Whether its branch is in another repo
 * @property {string} title - Its title
 * @property {string} author - Its author's login
 * @property {string} [openedAt] - When it was opened (ISO)
 * @property {PeerReview[]} reviews - Each reviewer's latest review
 * @property {string[]} dependsOn - PR URLs its description depends on
 * @property {import('./merge-danger.js').MergeDanger} [mergeDanger] - Its description's Merge Danger section, if it has one
 * @property {SummaryReview[]} summaryReviews - People's reviews whose summaries list numbered findings
 * @property {string} [reviewDecision] - APPROVED, CHANGES_REQUESTED or REVIEW_REQUIRED
 * @property {string} [mergeStateStatus] - CLEAN when it can be merged with checks passing
 * @property {import('./checks.js').Checks} [checks] - Where its checks stand, when read in a batch
 */

/**
 * Looks up a PR's state, head commit, title, author, reviews (with each
 * reviewer's open threads) and the PRs it depends on.
 * @param {{ url: string, myLogin: string }} lookup - PR URL, and your GitHub login
 * @returns {Promise<PullRequestView>} What the bridge needs to know about it
 */
export async function fetchPullRequest({ url, myLogin }) {
  const view = JSON.parse(
    await run({
      command: 'gh',
      args: [
        'pr',
        'view',
        url,
        '--json',
        'state,headRefOid,headRefName,baseRefName,isCrossRepository,title,author,reviews,comments,body,reviewDecision,mergeStateStatus,createdAt'
      ]
    })
  )
  return toPullRequestView({
    view,
    comments: await fetchInlineComments(url),
    myLogin,
    threads: await fetchThreads({ pr: pullRequestOf(url) })
  })
}

/**
 * Builds what the bridge needs to know about a PR from GitHub's fields.
 * @param {{ view: { state: string, headRefOid: string, headRefName: string, baseRefName: string, isCrossRepository?: boolean, title: string, author?: { login?: string }, reviews?: GitHubReview[], comments?: ConversationComment[], body?: string, reviewDecision?: string | null, mergeStateStatus?: string | null, createdAt?: string }, comments: InlineComment[], myLogin: string, threads?: import('./threads.js').ReviewThread[] }} pr - The PR's fields, who wrote each of its comments, your login, and its review threads if read (to count each reviewer's open ones)
 * @returns {PullRequestView} The PR
 */
export function toPullRequestView({ view, comments, myLogin, threads }) {
  const author = view.author?.login ?? 'unknown'
  const reviews = peerReviews({
    reviews: view.reviews ?? [],
    comments,
    author,
    myLogin
  })
  return {
    state: view.state,
    headSha: view.headRefOid,
    branch: view.headRefName,
    baseBranch: view.baseRefName,
    isFromFork: Boolean(view.isCrossRepository),
    reviewDecision: view.reviewDecision,
    mergeStateStatus: view.mergeStateStatus,
    title: view.title,
    author,
    openedAt: view.createdAt,
    reviews: threads ? withOpenThreads({ reviews, threads, myLogin }) : reviews,
    dependsOn: parseDependsOn(view.body),
    mergeDanger: parseMergeDanger(view.body),
    summaryReviews: summaryReviews({
      reviews: view.reviews ?? [],
      conversation: view.comments,
      author
    })
  }
}

/**
 * Has GitHub merge a PR's base branch into it, as its Update branch button
 * does. Refused if the PR's head has moved on, or the merge would conflict.
 * @param {{ pr: import('./types.js').PullRequest, headSha: string }} update - The PR, and the head commit it's expected at
 */
export async function updateBranch({ pr, headSha }) {
  await run({
    command: 'gh',
    args: [
      'api',
      '--method',
      'PUT',
      `repos/${pr.owner}/${pr.repo}/pulls/${pr.number}/update-branch`,
      '-f',
      `expected_head_sha=${headSha}`
    ]
  })
}

/**
 * Adds Depends-On lines to the end of a PR's description, as the team writes
 * them, so CI checks the PRs it needs out with it.
 * @param {{ pr: import('./types.js').PullRequest, urls: string[] }} change - The PR, and the PRs it depends on
 */
export async function addDependsOn({ pr, urls }) {
  const body = await run({
    command: 'gh',
    args: ['pr', 'view', pr.url, '--json', 'body', '--jq', '.body']
  })
  const lines = urls.map((url) => `Depends-On: ${url}`).join('\n')
  await run({
    command: 'gh',
    args: ['pr', 'edit', pr.url, '--body-file', '-'],
    input: `${body.trimEnd()}\n\n${lines}\n`
  })
}

/**
 * Re-runs one failed GitHub Actions job, such as journey tests once a
 * Depends-On is added.
 * @param {{ pr: import('./types.js').PullRequest, jobId: number }} rerun - The PR, and the job
 */
export async function rerunJob({ pr, jobId }) {
  await run({
    command: 'gh',
    args: [
      'api',
      '--method',
      'POST',
      `repos/${pr.owner}/${pr.repo}/actions/jobs/${jobId}/rerun`
    ]
  })
}

/** Searches for the open PRs to keep track of: yours, and those you've reviewed or been asked to. */
const TRACKED_SEARCHES = [
  ['--author', '@me'],
  ['--reviewed-by', '@me'],
  ['--review-requested', '@me']
]

/**
 * Finds open PRs in some repos that you opened, have reviewed or have been
 * asked to review, so PRs aren't lost when their Slack link is too old for
 * the startup scan.
 * @param {{ owner: string, isWanted: (repo: string) => boolean, gh?: typeof run }} search - The owner, which of its repos to look in, and how to run gh
 * @returns {Promise<import('./types.js').PullRequest[]>} The PRs, each once
 */
export async function searchTrackedPullRequests({ owner, isWanted, gh = run }) {
  const byUrl = new Map()
  for (const filter of TRACKED_SEARCHES) {
    const found = JSON.parse(
      await gh({
        command: 'gh',
        args: [
          'search',
          'prs',
          '--owner',
          owner,
          '--state',
          'open',
          ...filter,
          '--json',
          'url,number,repository',
          '--limit',
          '100'
        ]
      })
    )
    for (const { url, number, repository } of found) {
      if (isWanted(repository.name)) {
        byUrl.set(url, { owner, repo: repository.name, number, url })
      }
    }
  }
  return [...byUrl.values()]
}
