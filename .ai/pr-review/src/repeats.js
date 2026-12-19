import { tmpdir } from 'node:os'

import { config } from './config.js'
import { findingIdOf } from './insights.js'
import { loadPrompt } from './prompt.js'
import { parseClaudeOutput } from './review.js'
import { runClaudeCode } from './claude.js'
import { run as runCommand } from './run.js'

const MAX_COMMENT_CHARS = 1500

const REPEATS_SCHEMA = {
  type: 'object',
  required: ['repeats'],
  properties: {
    repeats: {
      type: 'array',
      items: {
        type: 'object',
        required: ['index', 'comment'],
        properties: {
          index: { type: 'integer' },
          comment: { type: 'integer' }
        }
      }
    }
  }
}

/**
 * @typedef {object} ExistingComment
 * @property {string} author - GitHub login
 * @property {string} where - The file and line it's on, or where on the PR it is
 * @property {string} body - What it says, shortened
 * @property {string | null} findingId - The finding it was posted from, read from its marker before it's shortened
 */

/**
 * Reads every item a GitHub API endpoint lists, across its pages.
 * @param {{ endpoint: string, jq: string, run: typeof runCommand }} query - The endpoint, what to pick from each item, and how to run gh
 * @returns {Promise<unknown[]>} One parsed object per item
 */
export const readApiLines = async ({ endpoint, jq, run }) =>
  (
    await run({
      command: 'gh',
      args: ['api', endpoint, '--paginate', '--jq', jq]
    })
  )
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line))

/**
 * Reads every comment on a PR as it is now: inline review comments, review
 * summaries, and the conversation.
 * @param {{ pr: import('./types.js').PullRequest, run?: typeof runCommand }} lookup - The PR, and how to run gh
 * @returns {Promise<ExistingComment[]>} The comments
 */
export async function fetchExistingComments({ pr, run = runCommand }) {
  const base = `repos/${pr.owner}/${pr.repo}`
  const lines = ({ endpoint, jq }) => readApiLines({ endpoint, jq, run })
  const [inline, reviews, conversation] = await Promise.all([
    lines({
      endpoint: `${base}/pulls/${pr.number}/comments`,
      jq: '.[] | {author: .user.login, where: "\\(.path):\\(.line // .original_line)", body}'
    }),
    lines({
      endpoint: `${base}/pulls/${pr.number}/reviews`,
      jq: '.[] | select(.body != "") | {author: .user.login, where: "review summary", body}'
    }),
    lines({
      endpoint: `${base}/issues/${pr.number}/comments`,
      jq: '.[] | {author: .user.login, where: "conversation", body}'
    })
  ])
  return [...inline, ...reviews, ...conversation].map((comment) => ({
    ...comment,
    body: comment.body.slice(0, MAX_COMMENT_CHARS),
    findingId: findingIdOf(comment.body)
  }))
}

/**
 * @param {{ findings: import('./types.js').Finding[], comments: ExistingComment[] }} check - The findings, and the PR's comments
 * @returns {Promise<string>} The prompt asking which findings repeat a comment, each numbered
 */
const repeatsPrompt = ({ findings, comments }) =>
  loadPrompt({
    name: 'repeats',
    values: {
      findings: JSON.stringify(
        findings.map(({ file, line, comment }, index) => ({
          index,
          where: `${file}:${line ?? 'no line'}`,
          comment
        })),
        null,
        2
      ),
      comments: JSON.stringify(
        comments.map(({ findingId, ...comment }, index) => ({
          index,
          ...comment
        })),
        null,
        2
      )
    }
  })

/**
 * @typedef {object} Repeat
 * @property {number} index - The finding's index
 * @property {number} comment - The index of the comment it repeats
 */

/**
 * Asks a quick, tool-free Claude run which findings repeat an existing
 * comment, and which comment each repeats.
 * @param {{ findings: import('./types.js').Finding[], comments: ExistingComment[], run?: typeof runCommand }} check - The findings, the PR's comments, and how to run claude
 * @returns {Promise<Repeat[]>} Each finding that repeats a comment, with that comment
 */
export async function matchFindings({ findings, comments, run = runCommand }) {
  const prompt = await repeatsPrompt({ findings, comments })
  const stdout = await runClaudeCode({
    args: [
      '--print',
      '--output-format',
      'json',
      '--json-schema',
      JSON.stringify(REPEATS_SCHEMA),
      '--no-session-persistence',
      '--model',
      config.repeatsModel,
      '--tools',
      ''
    ],
    // It has no tools, so any folder will do; the bridge's workspace isn't
    // there for a teammate running the review skill without the bridge.
    cwd: tmpdir(),
    input: prompt,
    timeoutMs: config.repeatsTimeoutMs,
    run
  })
  const { repeats } = parseClaudeOutput(stdout)
  return repeats.filter(
    ({ index, comment }) =>
      Number.isInteger(index) &&
      findings[index] &&
      Number.isInteger(comment) &&
      comments[comment]
  )
}

/**
 * @typedef {object} RepeatCheck
 * @property {import('./types.js').Finding[]} toPost - The findings raising something new
 * @property {import('./types.js').Finding[]} repeated - Those already raised
 * @property {{ findingId: string, repeatOf: string }[]} links - Each repeat of a comment posted from a recorded finding, with that finding's ID, so the problem is counted once
 */

/**
 * Leaves out findings that someone has already raised on the PR, checked
 * against its comments as they are just before posting. If the check can't
 * run, every finding is kept: posting a repeat is better than losing a point.
 * @param {{ pr: import('./types.js').PullRequest, findings: import('./types.js').Finding[], logger: Pick<import('./types.js').Logger, 'warn'>, run?: typeof runCommand }} check - The PR, the findings, a logger, and how to run commands
 * @returns {Promise<RepeatCheck>} The findings to post, those already raised, and the recorded findings they repeat
 */
export async function withoutRepeats({ pr, findings, logger, run }) {
  const none = { toPost: findings, repeated: [], links: [] }
  try {
    const comments = await fetchExistingComments({ pr, run })
    if (comments.length === 0) {
      return none
    }
    const repeats = await matchFindings({ findings, comments, run })
    const repeated = new Set(repeats.map(({ index }) => index))
    return {
      toPost: findings.filter((_, index) => !repeated.has(index)),
      repeated: findings.filter((_, index) => repeated.has(index)),
      links: repeats
        .map(({ index, comment }) => ({
          findingId: findings[index].id,
          repeatOf: comments[comment].findingId
        }))
        .filter(({ findingId, repeatOf }) => findingId && repeatOf)
    }
  } catch (error) {
    logger.warn(
      `Couldn't check ${pr.url} for comments already raised, so posting every finding: ${error.message}`
    )
    return none
  }
}
