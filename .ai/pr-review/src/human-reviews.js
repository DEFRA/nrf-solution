import { existsSync } from 'node:fs'
import { readdir, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { config } from './config.js'
import { runClaudeCode } from './claude.js'
import { AGENT_MARK } from './github-reviews.js'
import {
  appendRecords,
  FINDING_PROPERTIES,
  findingRecords,
  isProductionRef,
  localDateOf,
  modelIn,
  prRefOf,
  readRecords,
  reviewRecord
} from './insights.js'
import { categoriesOf, currentPatterns } from './patterns.js'
import { graphql, nrfRepos } from './pr-timings.js'
import { loadPrompt } from './prompt.js'
import { classification, parseClaudeOutput } from './review.js'
import { RATE_LIMITED, run as runCommand } from './run.js'
import { hasPushAccess, loginOf } from './threads.js'

const DAY_MS = 24 * 60 * 60 * 1000

const MAX_BODY_CHARS = 3000
const MAX_CODE_CHARS = 1500
const MAX_AGENT_CHARS = 600

const MERGED_QUERY = `query($q: String!, $after: String) {
  search(type: ISSUE, query: $q, first: 100, after: $after) {
    pageInfo { hasNextPage endCursor }
    nodes { ... on PullRequest { number url repository { name } } }
  }
}`

const COMMENTS_QUERY = `query($url: URI!) {
  resource(url: $url) {
    ... on PullRequest {
      author { login __typename }
      headRefOid additions deletions
      reviewThreads(first: 100) {
        nodes {
          isResolved isOutdated path line originalLine
          comments(first: 20) {
            nodes { databaseId author { login __typename } body createdAt diffHunk pullRequestReview { body } }
          }
        }
      }
      reviews(first: 100) { nodes { databaseId author { login __typename } body createdAt } }
      comments(first: 100) { nodes { databaseId author { login __typename } body createdAt } }
    }
  }
}`

/**
 * A comment as COMMENTS_QUERY reads it.
 * @typedef {object} CommentNode
 * @property {number} databaseId - Its number
 * @property {import('./github-batch.js').GraphqlAuthor} author - Who left it
 * @property {string} body - What it says
 * @property {string} createdAt - When it was left (ISO)
 * @property {string} [diffHunk] - The diff it's on, for a line comment
 * @property {{ body: string } | null} [pullRequestReview] - The review it's part of, for a line comment
 */

/**
 * A thread on a line, as COMMENTS_QUERY reads it.
 * @typedef {object} CommentThreadNode
 * @property {boolean} isResolved - Whether it's resolved
 * @property {boolean} isOutdated - Whether the lines it's on have changed since
 * @property {string} path - The file it's on
 * @property {number | null} line - The line it's on now
 * @property {number | null} originalLine - The line it was left on
 * @property {{ nodes: CommentNode[] }} comments - Its comments, oldest first
 */

/**
 * A PR as COMMENTS_QUERY reads it.
 * @typedef {object} CommentedPullRequest
 * @property {import('./github-batch.js').GraphqlAuthor} author - Who opened it
 * @property {string} headRefOid - Its last commit
 * @property {number} additions - Lines it adds
 * @property {number} deletions - Lines it removes
 * @property {{ nodes: CommentThreadNode[] }} reviewThreads - The threads on its lines
 * @property {{ nodes: CommentNode[] }} reviews - Its reviews' summaries
 * @property {{ nodes: CommentNode[] }} comments - Its conversation
 */

/**
 * Text only an AI reviewer writes. It posts from a person's account, so the
 * author doesn't tell: these are the 🤖 and hidden markers of the team's
 * review skill and bridge, a bold severity label, and a signature. The line
 * naming the model that reviewed tells too: see modelIn.
 */
const AGENT_TEXT = [
  new RegExp(`^\\s*${AGENT_MARK}`, 'u'),
  /<!-- nrf-(?:finding|feedback):/,
  /^\s*\*\*(?:blocker|blocking|non-blocking|major|minor|suggestion|nit)\b[^*]*\*\*/i,
  /(?:^|\n)\s*[—–-]+\s*(?:claude|codex|copilot)(?: code)?\W*$/i,
  /(?:^|\n)\W*(?:[\w-]+ )?review(?:ed)? by (?:claude|codex|copilot)\b/i,
  /\bgenerated (?:with|by) \[?(?:claude|codex|copilot)\b/i
]

/**
 * @param {string} body - A comment or review summary
 * @returns {boolean} Whether it's plainly an AI reviewer's
 */
export const isAgentText = (body) =>
  Boolean(modelIn(body)) || AGENT_TEXT.some((pattern) => pattern.test(body))

/**
 * A comment a person seems to have left on a PR, with what shows whether it
 * led to a change.
 * @typedef {object} HumanComment
 * @property {string} id - Its finding ID: the same in every bridge that reads it, so it's counted once
 * @property {string} author - GitHub login; never logged or given to the model
 * @property {string} createdAt - When it was left (ISO)
 * @property {string} body - What it says, shortened
 * @property {string | null} file - The file it's on, if it's on one
 * @property {number | null} line - The line it's on
 * @property {string} [code] - The end of the diff it's on
 * @property {boolean} [isResolved] - Whether its thread was resolved
 * @property {boolean} [codeChangedSince] - Whether the lines it's on changed after it
 * @property {string[]} [replies] - The replies to it, shortened
 */

/**
 * A problem a person raised, classified as a review's findings are.
 * @typedef {Omit<import('./types.js').Finding, 'comment' | 'startLine' | 'inDoubt' | 'pr'> & { id: string, createdAt: string }} HumanFinding
 */

/**
 * What's needed to find the problems people raised on a PR.
 * @typedef {object} CommentsToClassify
 * @property {import('./types.js').PullRequest} pr - The PR
 * @property {HumanComment[]} comments - The comments people seem to have left
 * @property {string[]} agentComments - What AI reviewers' comments on it said
 * @property {import('./insights.js').LoggedFinding[]} agentFindings - What agents' reviews logged on it
 * @property {string[]} categories - The categories in use
 */

/** @typedef {Pick<typeof config, 'findingsFile' | 'reviewsFile'>} InsightFiles - The logs to read and add to */

/**
 * Finding IDs are hexadecimal. GitHub numbers line comments, reviews and
 * conversation comments separately, so the first digit says which it is.
 */
const ID_PREFIXES = { line: '1', review: '2', conversation: '3' }

/**
 * @param {{ kind: keyof typeof ID_PREFIXES, comment: CommentNode }} left - Where on the PR it was left, and the comment as GitHub returns it
 * @returns {Pick<HumanComment, 'id' | 'author' | 'createdAt' | 'body'>} What every kind of comment has
 */
const commentOf = ({ kind, comment }) => ({
  id: `${ID_PREFIXES[kind]}${comment.databaseId.toString(16)}`,
  author: loginOf(comment.author),
  createdAt: comment.createdAt,
  body: comment.body.slice(0, MAX_BODY_CHARS)
})

/**
 * @param {CommentThreadNode} thread - A thread a person started
 * @returns {HumanComment} The comment starting it, with what came of it
 */
function threadComment({ comments, ...thread }) {
  const [first, ...replies] = comments.nodes
  return {
    ...commentOf({ kind: 'line', comment: first }),
    file: thread.path,
    line: thread.line ?? thread.originalLine ?? null,
    code: (first.diffHunk ?? '').slice(-MAX_CODE_CHARS),
    isResolved: thread.isResolved,
    codeChangedSince: thread.isOutdated,
    replies: replies.map(({ body }) => body.slice(0, MAX_BODY_CHARS))
  }
}

/**
 * The comments on a PR that people other than its author seem to have left:
 * those starting a thread, review summaries, and the conversation. Bots and
 * what's plainly an AI reviewer's are left out, with every line comment of an
 * AI review.
 * @param {CommentedPullRequest} node - The PR
 * @returns {HumanComment[]} The comments
 */
export function humanComments(node) {
  const threads = node.reviewThreads.nodes
    .filter(({ comments }) => comments.nodes.length > 0)
    .filter((thread) => !isAgentThread(thread))
    .map(threadComment)
  const others = [
    ...node.reviews.nodes.map((comment) => ({ kind: 'review', comment })),
    ...node.comments.nodes.map((comment) => ({ kind: 'conversation', comment }))
  ]
    // Checked before it's shortened: a signature or marker comes at the end.
    .filter(({ comment: { body } }) => !isAgentText(body))
    .map((left) => ({ ...commentOf(left), file: null, line: null }))
  const prAuthor = loginOf(node.author)
  return [...threads, ...others].filter(
    ({ author, body }) =>
      author !== prAuthor && !author.endsWith('[bot]') && body.trim() !== ''
  )
}

/**
 * @param {CommentThreadNode} thread - A thread with at least one comment
 * @returns {boolean} Whether it's plainly an AI reviewer's: its first comment, or the review that's part of
 */
const isAgentThread = ({ comments: { nodes } }) =>
  isAgentText(nodes[0].body) ||
  isAgentText(nodes[0].pullRequestReview?.body ?? '')

/**
 * What AI reviewers said on a PR, on its lines, in review summaries (which
 * list findings with no line) and in the conversation, so a person raising
 * the same point isn't logged as something they missed.
 * @param {CommentedPullRequest} node - The PR
 * @returns {string[]} The comments, shortened
 */
export const agentComments = (node) =>
  [
    ...node.reviewThreads.nodes
      .filter(({ comments }) => comments.nodes.length > 0)
      .filter(isAgentThread)
      .map(({ comments }) => comments.nodes[0]),
    ...[...node.reviews.nodes, ...node.comments.nodes].filter(({ body }) =>
      isAgentText(body)
    )
  ].map(({ body }) => body.slice(0, MAX_AGENT_CHARS))

/**
 * Leaves out what anyone not on the team wrote: the repos are public, so
 * anyone can comment. A thread one of them started goes altogether.
 * @param {{ node: CommentedPullRequest, team: Set<string> }} pr - The PR, and the logins of those on the team
 * @returns {CommentedPullRequest} The PR with only the team's comments
 */
function onlyFromTeam({ node, team }) {
  const kept = (comments) =>
    comments.filter(({ author }) => team.has(loginOf(author)))
  return {
    ...node,
    reviewThreads: {
      nodes: node.reviewThreads.nodes
        .filter(({ comments }) => kept(comments.nodes.slice(0, 1)).length > 0)
        .map((thread) => ({
          ...thread,
          comments: { nodes: kept(thread.comments.nodes) }
        }))
    },
    reviews: { nodes: kept(node.reviews.nodes) },
    comments: { nodes: kept(node.comments.nodes) }
  }
}

/**
 * @param {CommentedPullRequest} node - The PR
 * @returns {string[]} Everyone who commented on it, bots aside, each once
 */
const commenters = (node) => [
  ...new Set(
    [
      ...node.reviewThreads.nodes.flatMap(({ comments }) => comments.nodes),
      ...node.reviews.nodes,
      ...node.comments.nodes
    ]
      .map(({ author }) => loginOf(author))
      .filter((login) => !login.endsWith('[bot]'))
  )
]

/** What the model gives for each problem a comment raises: a finding, less what only a posted one has. */
const { comment, startLine, inDoubt, ...CLASSIFICATION } = FINDING_PROPERTIES

const SCHEMA = {
  type: 'object',
  required: ['findings'],
  properties: {
    findings: {
      type: 'array',
      items: {
        type: 'object',
        required: ['index', ...Object.keys(CLASSIFICATION)],
        properties: { index: { type: 'integer' }, ...CLASSIFICATION }
      }
    }
  }
}

/**
 * The team's rules and the repo's own, as one text for a prompt.
 * @param {{ repo: string, solutionDir: string }} lookup - The PR's repo, e.g. nrf-impact-assessor, and the nrf-solution checkout
 * @returns {Promise<string>} Each rules file, under its name
 */
async function rulesText({ repo, solutionDir }) {
  const dirs = [solutionDir, join(solutionDir, repo.replace(/^nrf-/, ''))]
    .map((dir) => join(dir, '.ai', 'rules'))
    .filter((dir) => existsSync(dir))
  const files = await Promise.all(
    dirs.map(async (dir) =>
      (await readdir(dir))
        .filter((name) => name.endsWith('.md') && name !== 'index.md')
        .sort()
        .map((name) => ({ name, path: join(dir, name) }))
    )
  )
  const texts = await Promise.all(
    files
      .flat()
      .map(
        async ({ name, path }) =>
          `<rules file="${name}">\n${await readFile(path, 'utf8')}\n</rules>`
      )
  )
  return texts.join('\n\n')
}

/**
 * @param {unknown} value - Something with text from a PR in it
 * @returns {string} It as JSON that can't close the prompt's code fence
 */
const jsonBlock = (value) =>
  JSON.stringify(value, null, 2).replaceAll('`', '\\u0060')

/**
 * @param {CommentsToClassify & { solutionDir: string }} check - The comments, and the nrf-solution checkout
 * @returns {Promise<string>} The prompt asking which comments raise a problem, without saying who wrote them
 */
async function commentsPrompt({
  pr,
  comments,
  agentComments: said,
  agentFindings,
  categories,
  solutionDir
}) {
  return loadPrompt({
    name: 'human-comments',
    values: {
      rules: await rulesText({ repo: pr.repo, solutionDir }),
      classification: await classification(categories),
      repo: pr.repo,
      agentFindings: jsonBlock(
        agentFindings.map(({ file, line, summary }) => ({
          file,
          line,
          summary
        }))
      ),
      agentComments: jsonBlock(said),
      comments: jsonBlock(
        comments.map(({ id, author, createdAt, ...shown }, index) => ({
          index,
          ...shown
        }))
      )
    }
  })
}

/**
 * Asks a tool-free Claude run which comments are a person raising a problem
 * the agents' reviews hadn't, and to classify each as a review's findings are.
 * @param {CommentsToClassify & { solutionDir?: string, run?: typeof runCommand }} check - The comments, the nrf-solution checkout, and how to run claude
 * @returns {Promise<HumanFinding[]>} A finding for each problem, with when it was raised
 */
export async function classifyComments({
  pr,
  comments,
  agentComments: said,
  agentFindings,
  categories,
  solutionDir = config.solutionDir,
  run = runCommand
}) {
  const prompt = await commentsPrompt({
    pr,
    comments,
    agentComments: said,
    agentFindings,
    categories,
    solutionDir
  })
  const stdout = await runClaudeCode({
    args: [
      '--print',
      '--output-format',
      'json',
      '--json-schema',
      JSON.stringify(SCHEMA),
      '--no-session-persistence',
      '--model',
      config.humanCommentsModel,
      '--tools',
      ''
    ],
    // It has no tools, so any folder will do.
    cwd: tmpdir(),
    input: prompt,
    timeoutMs: config.humanCommentsTimeoutMs,
    run
  })
  return withCommentDetails({
    found: parseClaudeOutput(stdout).findings,
    comments
  })
}

/**
 * Gives each finding its comment's ID, time and place. A comment raising
 * several problems gives each after the first a longer ID.
 * @param {{ found: Array<Omit<HumanFinding, 'id' | 'createdAt'> & { index: number }>, comments: HumanComment[] }} classified - The model's findings, and the comments they're from
 * @returns {HumanFinding[]} The findings, leaving out any from a comment that isn't there
 */
function withCommentDetails({ found, comments }) {
  const seen = new Map()
  return found
    .filter(({ index }) => comments[index])
    .map(({ index, ...finding }) => {
      const from = comments[index]
      const earlier = seen.get(index) ?? 0
      seen.set(index, earlier + 1)
      return {
        ...finding,
        id: earlier === 0 ? from.id : `${from.id}${toHexPair(earlier)}`,
        createdAt: from.createdAt,
        ...(from.file && { file: from.file, line: from.line })
      }
    })
}

/**
 * @param {number} value - A small number
 * @returns {string} It as two hexadecimal digits
 */
const toHexPair = (value) => value.toString(16).padStart(2, '0')

/**
 * The team's PRs merged since a day, other than Dependabot's and the tooling
 * repos the insights leave out.
 * @param {{ owner: string, since: string, run: typeof runCommand }} lookup - The repos' owner, the first day (YYYY-MM-DD), and how to run gh
 * @returns {Promise<import('./types.js').PullRequest[]>} The PRs
 */
async function mergedPullRequests({ owner, since, run }) {
  const repos = await nrfRepos({ owner, run })
  const q = [
    'is:pr is:merged -author:app/dependabot',
    `merged:>=${since}`,
    ...repos.map((repo) => `repo:${owner}/${repo}`)
  ].join(' ')
  const found = []
  let after
  do {
    const { search } = await graphql({
      query: MERGED_QUERY,
      variables: { q, ...(after && { after }) },
      run
    })
    found.push(...search.nodes)
    after = search.pageInfo.hasNextPage ? search.pageInfo.endCursor : undefined
  } while (after)
  return found
    .map(({ number, url, repository }) => ({
      owner,
      repo: repository.name,
      number,
      url
    }))
    .filter((pr) => isProductionRef(prRefOf(pr)))
}

/**
 * Logs what people raised on a PR, and that it's been read, even if nothing
 * was found. Each finding is dated the day of its comment, so one about a rule
 * edited since isn't held against the new wording, but timed as logged now, so
 * the next analysis reads it however long the PR took to merge.
 * @param {{ ref: string, node: CommentedPullRequest, found: HumanFinding[], files: InsightFiles, at: Date }} read - The PR, as GitHub has it, the findings, the logs, and the time now
 */
async function saveFindings({ ref, node, found, files, at }) {
  const agentReviewed = agentComments(node).length > 0
  const context = {
    ref,
    stage: /** @type {const} */ ('pr'),
    source: /** @type {const} */ ('human'),
    headSha: node.headRefOid
  }
  await appendRecords({
    file: files.findingsFile,
    records: found.flatMap(({ createdAt, ...finding }) =>
      findingRecords({
        ...context,
        findings: [{ ...finding, agentReviewed }],
        date: localDateOf(new Date(createdAt)),
        at: at.toISOString()
      })
    )
  })
  await appendRecords({
    file: files.reviewsFile,
    records: [
      reviewRecord({
        ...context,
        findings: found,
        date: localDateOf(at),
        at: at.toISOString(),
        linesChanged: node.additions + node.deletions
      })
    ]
  })
}

/**
 * Logs the problems people raise in their reviews that the agents' reviews
 * missed, as findings with the source "human", so the rules analysis learns
 * from them too. Each call reads the PRs merged lately, each once: merged, so
 * the replies and later changes show which comments led to something.
 * @param {{ owner: string, logger: Pick<import('./types.js').Logger, 'info' | 'warn'>, pointsLow?: () => string | undefined, run?: typeof runCommand, now?: () => Date, files?: InsightFiles, classify?: typeof classifyComments, categories?: () => Promise<string[]> }} options - The repos' owner, a logger, when GitHub's points reset if they're low (otherwise undefined), how to run gh, the clock, the logs, how to classify comments, and the categories in use
 * @returns {() => Promise<void>} Logs what's new. Best effort: a PR that fails is tried again next time, and so are the rest if GitHub's limits are reached
 */
export function createHumanReviews({
  owner,
  logger,
  pointsLow = () => undefined,
  run = runCommand,
  now = () => new Date(),
  files = config,
  classify = classifyComments,
  categories = async () => categoriesOf(await currentPatterns())
}) {
  // PRs with nothing to log aren't in the logs, so are remembered here.
  const checked = new Set()

  /**
   * @param {{ pr: import('./types.js').PullRequest, node: CommentedPullRequest }} read - The PR, and it as GitHub has it
   * @returns {Promise<Set<string>>} Which commenters are on the team; fails if GitHub can't say, so the PR is tried again
   */
  const teamOf = async ({ pr, node }) => {
    const logins = commenters(node)
    const access = await Promise.all(
      logins.map((login) => hasPushAccess({ pr, login, run }))
    )
    return new Set(logins.filter((_, index) => access[index]))
  }

  /**
   * Reads a merged PR's comments and logs the problems people raised.
   * @param {import('./types.js').PullRequest} pr - The PR
   */
  const logPullRequest = async (pr) => {
    const { resource } = await graphql({
      query: COMMENTS_QUERY,
      variables: { url: pr.url },
      run
    })
    if (humanComments(resource).length === 0) return
    const node = onlyFromTeam({
      node: resource,
      team: await teamOf({ pr, node: resource })
    })
    const comments = humanComments(node)
    if (comments.length === 0) return
    const ref = prRefOf(pr)
    const logged = await readRecords(files.findingsFile)
    const found = await classify({
      pr,
      comments,
      agentComments: agentComments(node),
      agentFindings: logged.filter((finding) => finding.ref === ref),
      categories: await categories(),
      run
    })
    await saveFindings({ ref, node, found, files, at: now() })
    logger.info(
      `Read people's comments on ${pr.url}: ${found.length} raised something no agent's review had`
    )
  }

  /**
   * @param {import('./types.js').PullRequest} pr - The PR to log
   * @returns {Promise<boolean>} Whether to go on to the next: not once GitHub has refused a request for a rate limit, as it would refuse the rest
   */
  const tryPullRequest = async (pr) => {
    try {
      await logPullRequest(pr)
      checked.add(prRefOf(pr))
      return true
    } catch (error) {
      logger.warn(
        `Couldn't log people's comments on ${pr.url}, so will try again: ${error.message}`
      )
      return !RATE_LIMITED.test(error.message)
    }
  }

  return async () => {
    if (pointsLow()) return
    try {
      const since = localDateOf(
        new Date(now().getTime() - config.humanCommentsDays * DAY_MS)
      )
      const logged = (await readRecords(files.reviewsFile))
        .filter(({ source }) => source === 'human')
        .map(({ ref }) => ref)
      const done = new Set([...logged, ...checked])
      const merged = await mergedPullRequests({ owner, since, run })
      for (const pr of merged.filter((each) => !done.has(prRefOf(each)))) {
        if (pointsLow()) return
        if (!(await tryPullRequest(pr))) return
      }
    } catch (error) {
      logger.warn(
        `Couldn't look for people's comments on merged PRs: ${error.message}`
      )
    }
  }
}
