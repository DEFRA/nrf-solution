import { isAbsolute } from 'node:path'

import { config } from './config.js'
import { STREAMED_OUTPUT, progressReader } from './analysis-progress.js'
import { loadPrompt } from './prompt.js'
import { requirementsPrompt } from './requirements.js'
import { SOLUTION_PATH } from './workspace.js'
import { modelOf, resultOf, runClaudeCode } from './claude.js'
import { FINDING_PROPERTIES } from './insights.js'

/** A follow-up check's JSON schema: a decision per open thread, and new findings. */
const RECHECK_SCHEMA = {
  type: 'object',
  required: ['summary', 'threads', 'findings'],
  properties: {
    summary: { type: 'string' },
    threads: {
      type: 'array',
      items: {
        type: 'object',
        required: ['id', 'status', 'reply', 'outcome'],
        properties: {
          id: { type: 'string' },
          status: { enum: ['resolved', 'not-addressed', 'unchanged'] },
          reply: { type: 'string' },
          outcome: { enum: ['fixed', 'disputed', 'ignored', null] }
        }
      }
    },
    findings: {
      type: 'array',
      items: {
        type: 'object',
        required: Object.keys(FINDING_PROPERTIES),
        properties: FINDING_PROPERTIES
      }
    }
  }
}

/**
 * The review's JSON schema. Each finding names the PR it's on, from the PRs
 * being reviewed.
 * @param {string[]} urls - The reviewed PRs' URLs
 * @returns {Record<string, unknown>} JSON schema for claude --json-schema
 */
const reviewSchema = (urls) => ({
  type: 'object',
  required: ['summary', 'report', 'findings'],
  properties: {
    summary: { type: 'string' },
    report: { type: 'string' },
    findings: {
      type: 'array',
      items: {
        type: 'object',
        required: ['pr', ...Object.keys(FINDING_PROPERTIES)],
        properties: { pr: { enum: urls }, ...FINDING_PROPERTIES }
      }
    }
  }
})

/**
 * Tools the reviewer may use. With --permission-mode dontAsk, anything not
 * listed is refused, so the reviewer can read the code and run the fixture
 * check but can't edit files, run the PRs' code, read outside the workspace,
 * reach Slack or call other GitHub commands.
 * @param {string[]} paths - Where the PRs' repos live, e.g. frontend, or . for nrf-solution
 * @returns {string[]} Allowed tool patterns
 */
export function allowedTools(paths) {
  return [
    // Scoped to the workspace, so planted text in a PR can't get the model to
    // read secrets elsewhere on disk (such as this bridge's .env) into a report.
    'Read(./**)',
    'Grep(./**)',
    'Glob(./**)',
    'Skill',
    'Bash(gh pr diff:*)',
    'Bash(gh pr view:*)',
    ...paths.flatMap((path) => [
      `Bash(git -C ${path} diff:*)`,
      `Bash(git -C ${path} log:*)`,
      `Bash(git -C ${path} show:*)`
    ]),
    ...paths
      .filter((path) => path !== SOLUTION_PATH)
      .map(
        (path) =>
          `Bash(node .ai/skills/tools/check-fixture-literals.mjs ${path}:*)`
      )
  ]
}

/**
 * The instructions for classifying each finding, shared by reviews and
 * follow-up checks.
 * @param {string[]} categories - Categories already in use
 * @returns {Promise<string>} The instructions
 */
export const classification = (categories) =>
  loadPrompt({
    name: 'classify',
    values: {
      categories: categories.length > 0 ? categories.join(', ') : 'none yet'
    }
  })

/** @returns {Promise<string>} How to say whether a finding is in doubt, shared by reviews and follow-up checks */
const inDoubt = async () =>
  (await loadPrompt({ name: 'in-doubt', values: {} })).trimEnd()

/**
 * @param {import('./types.js').ReviewTarget} target - A checked-out PR
 * @returns {string} Its line in the prompt's list of PRs
 */
const describeTarget = ({ pr, path, headSha, isContext }) => {
  const folder = path === SOLUTION_PATH ? './' : `${path}/`
  const note = isContext
    ? " (context only: read it, but don't review it or raise findings on it)"
    : ''
  return `- ${pr.url}: \`${pr.repo}\`, checked out at \`${folder}\`, detached at \`${headSha}\`${note}`
}

/**
 * Reviews a group of checked-out PRs together with a fresh, headless Claude
 * Code run in the workspace, so it picks up nrf-solution's rules and skills
 * and can check the PRs fit together.
 * @param {{ targets: import('./types.js').ReviewTarget[], leftForYou: import('./left-for-you.js').LeftFinding[], categories: string[] }} review - The checked-out PRs, the findings already left for you on them, and the categories already in use
 * @returns {Promise<import('./types.js').ReviewResult>} The review, with each finding's PR
 */
export async function reviewPullRequests({ targets, leftForYou, categories }) {
  const reviewed = targets.filter((target) => !target.isContext)
  const prompt = await loadPrompt({
    name: 'review',
    values: {
      prs: targets.map(describeTarget).join('\n'),
      fixturePaths:
        reviewed
          .map(({ path }) => path)
          .filter((path) => path !== SOLUTION_PATH)
          .join(', ') || 'none',
      requirements: await requirementsPrompt({
        urls: reviewed.map(({ pr }) => pr.url)
      }),
      leftForYou: describeLeft(leftForYou),
      inDoubt: await inDoubt(),
      classification: await classification(categories)
    }
  })
  return runReviewer({
    prompt,
    schema: reviewSchema(reviewed.map(({ pr }) => pr.url)),
    paths: targets.map(({ path }) => path)
  })
}

/**
 * Tools no run may use: the web, notebooks and agents, and editing git's own
 * files, where a planted hook or remote would run or be used when the bridge
 * pushes.
 */
export const ALWAYS_DISALLOWED = [
  'NotebookEdit',
  'WebFetch',
  'WebSearch',
  'Agent',
  'Edit(./**/.git/**)',
  'Write(./**/.git/**)',
  'Edit(./.git/**)',
  'Write(./.git/**)',
  // git diff, log and show write anywhere with --output=<file> (or an
  // abbreviation of it, such as --outp), so text planted in a PR could get
  // the read-only reviewer to overwrite files.
  'Bash(git * --out*)',
  // git blame reads any file on disk with these, in full or in its error
  // message, such as this bridge's .env. Only for blame, as --con* is also
  // how a merge continues.
  'Bash(git *blame* --con*)',
  'Bash(git *blame* --ignore-revs*)',
  'Bash(git *blame* -S*)',
  // The same -S, grouped with other short options, such as -wS.
  'Bash(git *blame* -*S *)',
  'Bash(git *blame* -*S/*)',
  // Commits run the repo's hooks. git takes a shortened --no-verify, and a
  // grouped -n (-an) can't be told apart here from a message, so the bridge
  // also runs the pre-commit checks itself before pushing your PR.
  'Bash(git * --no-v*)',
  'Bash(git * commit -n*)',
  'Bash(git * commit * -n*)'
]

/**
 * The tools refused to a run that edits a PR's repo: as always, plus its git
 * files when it's your PR's worktree, outside the workspace the ./ rules
 * cover. A worktree's .git is a file pointing at the repo; rewriting it could
 * point the bridge's own git commands at a planted config. Its git hooks are
 * refused too, since they run on its commits and the bridge's push.
 * @param {string} path - Where the PR's repo lives
 * @returns {string[]} Refused tool patterns
 */
export const disallowedFor = (path) => [
  ...ALWAYS_DISALLOWED,
  // Its hook files can't be deleted or moved with git either, though the
  // check before pushing refuses that too.
  ...['rm', 'mv'].map((command) => `Bash(git -C ${path} ${command} *.husky*)`),
  ...(isAbsolute(path)
    ? ['Edit', 'Write'].flatMap((tool) => [
        `${tool}(/${path}/.git)`,
        `${tool}(/${path}/**/.git)`,
        `${tool}(/${path}/**/.git/**)`,
        // Its hook files; the scripts they run are in package.json, which the
        // bridge refuses to push changes to the scripts of.
        `${tool}(/${path}/.husky/**)`
      ])
    : [])
]

/**
 * Runs a fresh, headless Claude Code reviewer in the workspace with the
 * read-only tool allowlist.
 * @param {{ prompt: string, schema: Record<string, unknown>, paths: string[] }} run - What to ask, the JSON schema to answer in, and where the PRs' repos are checked out
 * @returns {Promise<any>} The structured answer, with the exact model that gave it, if the run said
 */
const runReviewer = async ({ prompt, schema, paths }) => {
  const { answer, model } = await runClaudeForModel({
    prompt,
    schema,
    allowed: allowedTools(paths),
    disallowed: ['Edit', 'Write', ...ALWAYS_DISALLOWED]
  })
  return { ...answer, ...(model && { model }) }
}

/**
 * Runs a fresh, headless Claude Code session in the workspace. With
 * --permission-mode dontAsk, any tool not allowed is refused.
 * @param {{ prompt: string, schema: Record<string, unknown>, allowed: string[], disallowed: string[], dirs?: string[], onStep?: import('./analysis-progress.js').OnStep }} run - What to ask, the JSON schema to answer in, the tools allowed and refused, any folders outside the workspace it works in, and what to call with each step it takes, to show progress
 * @returns {Promise<{ answer: any, model?: string }>} The structured answer, and the exact model that gave it, if the run said
 */
async function runClaudeForModel({
  prompt,
  schema,
  allowed,
  disallowed,
  dirs = [],
  onStep
}) {
  const args = [
    '--print',
    ...(onStep ? STREAMED_OUTPUT : ['--output-format', 'json']),
    '--json-schema',
    JSON.stringify(schema),
    '--no-session-persistence',
    '--permission-mode',
    'dontAsk',
    ...dirs.flatMap((dir) => ['--add-dir', dir]),
    '--model',
    config.reviewModel,
    '--allowedTools',
    ...allowed,
    '--disallowedTools',
    ...disallowed
  ]
  // The prompt goes on stdin: a trailing argument would be swallowed by the
  // variadic --disallowedTools.
  const stdout = await runClaudeCode({
    args,
    cwd: config.workspaceDir,
    input: prompt,
    timeoutMs: config.reviewTimeoutMs,
    // Steps name files relative to where the work is: your PR's worktree,
    // if it's in one.
    ...(onStep
      ? {
          onStdout: progressReader({
            cwd: dirs[0] ?? config.workspaceDir,
            onStep
          })
        }
      : {})
  })
  return answerOf(stdout)
}

/**
 * @param {string} stdout - A run's stdout
 * @returns {{ answer: any, model?: string }} Its structured answer, and the exact model that gave it, if it said
 */
export const answerOf = (stdout) => {
  const output = resultOf(stdout)
  return {
    answer: parseClaudeOutput(JSON.stringify(output)),
    model: modelOf(output)
  }
}

/**
 * Runs a fresh, headless Claude Code session (see runClaudeForModel).
 * @param {Parameters<typeof runClaudeForModel>[0]} run - What to run
 * @returns {Promise<any>} The structured answer
 */
const runClaude = async (run) => (await runClaudeForModel(run)).answer

const ADDRESS_STATUS = { enum: ['fixed', 'answered', 'needs-you'] }

/** Addressing comments' JSON schema: what was done about each thread and review finding. */
const ADDRESS_SCHEMA = {
  type: 'object',
  required: ['summary', 'threads', 'findings'],
  properties: {
    summary: { type: 'string' },
    threads: {
      type: 'array',
      items: {
        type: 'object',
        required: ['id', 'status', 'reply'],
        properties: {
          id: { type: 'string' },
          status: ADDRESS_STATUS,
          reply: { type: 'string' }
        }
      }
    },
    findings: {
      type: 'array',
      items: {
        type: 'object',
        required: ['review', 'number', 'status', 'reply'],
        properties: {
          review: { type: 'string' },
          number: { type: 'integer' },
          status: ADDRESS_STATUS,
          reply: { type: 'string' }
        }
      }
    }
  }
}

/**
 * @param {string} path - Where a PR's repo lives: in the workspace (e.g. frontend, or . for nrf-solution), or the full path of your PR's worktree
 * @returns {string} The glob for its files, as Claude Code's permission rules take it (// starts a full path)
 */
const filesIn = (path) => {
  if (isAbsolute(path)) {
    return `/${path}/**`
  }
  return path === SOLUTION_PATH ? './**' : `./${path}/**`
}

/**
 * @param {string} path - Where a PR's repo lives
 * @returns {string[]} The folders outside the workspace Claude needs to work in: your PR's worktree, if that's where it is
 */
const dirsFor = (path) => (isAbsolute(path) ? [path] : [])

/**
 * @param {string} path - Where a PR's repo lives
 * @returns {string} The command that installs the Node version its .nvmrc names
 */
const installNodeCommand = (path) => `node ${config.installNodeScript} ${path}`

/**
 * Tools for addressing comments on your own PR: as a review's, plus editing
 * and committing in the PR's repo and running its npm scripts. Never pushing:
 * the bridge pushes once the run is done. gh pr view is limited to the PR's
 * title and description, so the run can't read PR comments from people
 * outside the team that way.
 * @param {{ path: string, url: string }} pr - Where the PR's repo lives (e.g. frontend), and its URL
 * @returns {string[]} Allowed tool patterns
 */
export function addressTools({ path, url }) {
  return [
    ...allowedTools([path]).filter((tool) => tool !== 'Bash(gh pr view:*)'),
    `Bash(gh pr view ${url} --json title,body)`,
    // Your PR's worktree is outside the workspace, which Read(./**) covers.
    ...(isAbsolute(path)
      ? ['Read', 'Grep', 'Glob'].map((tool) => `${tool}(${filesIn(path)})`)
      : []),
    `Edit(${filesIn(path)})`,
    `Write(${filesIn(path)})`,
    // rm and mv, to delete or rename files: git only touches files the repo
    // tracks, so never outside it or its .git. Its hook files (.husky) are
    // refused in disallowedFor, as Edit and Write of them are.
    ...['add', 'commit', 'status', 'rm', 'mv'].map(
      (command) => `Bash(git -C ${path} ${command}:*)`
    ),
    `Bash(${installNodeCommand(path)})`,
    `Bash(npm --prefix ${path} ci:*)`,
    `Bash(npm --prefix ${path} test:*)`,
    // No colon, so lint:fix, format:check and the like are covered too;
    // chained commands are refused.
    // run build covers a client build (build:frontend), which some tests
    // and the pre-commit hook need in a fresh worktree.
    ...['run lint', 'run test', 'run format', 'run build'].map(
      (script) => `Bash(npm --prefix ${path} ${script}*)`
    )
  ]
}

/** @typedef {'fixed' | 'answered' | 'needs-you'} AddressStatus - Fixed, answered without a change, or left for you */

/**
 * @typedef {object} AddressDecision
 * @property {string} id - The thread's ID
 * @property {AddressStatus} status - What was done about it
 * @property {string} reply - The reply to post, or for needs-you, what you need to decide
 */

/**
 * @typedef {object} FindingDecision
 * @property {string} review - The review's ID
 * @property {number} number - The finding's number in it
 * @property {AddressStatus} status - What was done about it
 * @property {string} reply - The reply to post, or for needs-you, what you need to decide
 */

/**
 * @typedef {object} AddressResult
 * @property {string} summary - What was changed, and which checks ran
 * @property {AddressDecision[]} threads - What was done about each thread
 * @property {FindingDecision[]} [findings] - What was done about each numbered finding in a review's summary
 */

/**
 * Addresses the unanswered comments on one of your PRs, checked out on its
 * branch: changes and commits the code (but doesn't push), and drafts a reply
 * for each thread and each point of feedback outside threads.
 * @param {{ pr: import('./types.js').PullRequest, path: string, branch: string, headSha: string, threads: import('./threads.js').AgentThread[], reviews?: import('./github-reviews.js').Feedback[], onStep?: import('./analysis-progress.js').OnStep }} address - The PR, where it's checked out, its branch and commit, the threads and feedback (review summaries and conversation comments) to address, and what to call with each step it takes
 * @returns {Promise<AddressResult>} What was done
 */
export async function addressComments({
  pr,
  path,
  branch,
  headSha,
  threads,
  reviews = [],
  onStep
}) {
  const prompt = await loadPrompt({
    name: 'address',
    values: {
      url: pr.url,
      repo: pr.repo,
      path,
      installNode: installNodeCommand(path),
      branch,
      sha: headSha,
      threads: describeThreads(threads),
      reviews: describeReviews(reviews)
    }
  })
  return runClaude({
    prompt,
    schema: ADDRESS_SCHEMA,
    allowed: addressTools({ path, url: pr.url }),
    disallowed: disallowedFor(path),
    dirs: dirsFor(path),
    onStep
  })
}

/** Fixing failed checks' JSON schema: what was fixed and what wasn't. */
const CHECKS_FIX_SCHEMA = {
  type: 'object',
  required: ['summary', 'fixed', 'notFixed'],
  properties: {
    summary: { type: 'string' },
    fixed: { type: 'array', items: { type: 'string' } },
    dependsOn: { type: 'array', items: { type: 'string' } },
    notFixed: {
      type: 'array',
      items: {
        type: 'object',
        required: ['id', 'reason'],
        properties: { id: { type: 'string' }, reason: { type: 'string' } }
      }
    }
  }
}

/**
 * @typedef {object} ChecksFixResult
 * @property {string} summary - What was changed, and which checks ran
 * @property {string[]} fixed - The IDs of the problems fixed
 * @property {Array<{ id: string, reason: string }>} notFixed - The problems left, and why
 * @property {string[]} [dependsOn] - PRs to add to the description as Depends-On
 */

/**
 * Fixes the failed checks and SonarCloud issues on one of your PRs, checked
 * out on its branch: changes and commits the code, but doesn't push.
 * @param {{ pr: import('./types.js').PullRequest, path: string, branch: string, headSha: string, problems: import('./own-prs.js').CheckProblem[], dependsOn: string[], related: Array<{ url: string, title: string }>, onStep?: import('./analysis-progress.js').OnStep }} fix - The PR, where it's checked out, its branch and commit, the problems, the PRs its description depends on, other open PRs it might need to, and what to call with each step it takes
 * @returns {Promise<ChecksFixResult>} What was done
 */
export async function fixChecks({
  pr,
  path,
  branch,
  headSha,
  problems,
  dependsOn,
  related,
  onStep
}) {
  const prompt = await loadPrompt({
    name: 'fix-checks',
    values: {
      url: pr.url,
      repo: pr.repo,
      path,
      installNode: installNodeCommand(path),
      branch,
      sha: headSha,
      // Escaped as for threads: logs and messages quote the PR's code.
      problems: JSON.stringify(
        problems.map(({ id, source, details }) => ({ id, source, ...details })),
        null,
        2
      ).replaceAll('`', String.raw`\u0060`),
      dependsOn: dependsOn.length
        ? dependsOn.map((url) => `- ${url}`).join('\n')
        : '- none',
      related: related.length
        ? related
            .map(({ url, title }) => `- ${url}: ${title.replaceAll('`', "'")}`)
            .join('\n')
        : '- none'
    }
  })
  return runClaude({
    prompt,
    schema: CHECKS_FIX_SCHEMA,
    allowed: addressTools({ path, url: pr.url }),
    disallowed: disallowedFor(path),
    dirs: dirsFor(path),
    onStep
  })
}

/** Resolving merge conflicts' JSON schema: whether they were, and how. */
const CONFLICTS_SCHEMA = {
  type: 'object',
  required: ['summary', 'resolved'],
  properties: {
    summary: { type: 'string' },
    resolved: { type: 'boolean' }
  }
}

/**
 * @typedef {object} ConflictsResult
 * @property {string} summary - How the conflicts were resolved and which checks ran, or why they weren't
 * @property {boolean} resolved - Whether the merge was resolved and committed
 */

/**
 * Resolves the conflicts left by merging a PR's base branch into it, checked
 * out with the merge in progress: commits the merge, but doesn't push.
 * @param {{ pr: import('./types.js').PullRequest, path: string, branch: string, base: string, files: string[], onStep?: import('./analysis-progress.js').OnStep }} merge - The PR, where it's checked out, its branch and base branch, the files that conflict, and what to call with each step it takes
 * @returns {Promise<ConflictsResult>} What was done
 */
export async function resolveConflicts({
  pr,
  path,
  branch,
  base,
  files,
  onStep
}) {
  const prompt = await loadPrompt({
    name: 'resolve-conflicts',
    values: {
      url: pr.url,
      repo: pr.repo,
      path,
      installNode: installNodeCommand(path),
      branch,
      base,
      files: files.map((file) => `- \`${file}\``).join('\n')
    }
  })
  return runClaude({
    prompt,
    schema: CONFLICTS_SCHEMA,
    allowed: [
      ...addressTools({ path, url: pr.url }),
      `Bash(git -C ${path} merge --abort)`
    ],
    dirs: dirsFor(path),
    disallowed: disallowedFor(path),
    onStep
  })
}

/**
 * Writes threads as JSON for a prompt, with backticks escaped so a comment
 * can't close the code fence they sit in and pass as instructions.
 * @param {import('./threads.js').AgentThread[]} threads - Comment threads
 * @returns {string} Them as JSON
 */
export const describeThreads = (threads) =>
  JSON.stringify(
    threads.map(({ id, path, line, comments }) => ({
      id,
      file: path,
      line,
      comments: comments.map(({ author, body, createdAt }) => ({
        author,
        createdAt,
        body
      }))
    })),
    null,
    2
  ).replaceAll('`', String.raw`\u0060`)

/**
 * Writes feedback outside threads (review summaries and conversation
 * comments) as JSON for a prompt, with backticks escaped as describeThreads
 * does. Feedback with your decision on it gives only the points you decided,
 * with the bridge's answer and your decision.
 * @param {import('./github-reviews.js').Feedback[]} reviews - The feedback
 * @returns {string} It as JSON
 */
export const describeReviews = (reviews) =>
  JSON.stringify(
    reviews.map(
      ({
        id,
        kind,
        reviewer,
        submittedAt,
        findings,
        body,
        decided,
        answer,
        decision
      }) => ({
        id,
        kind,
        reviewer,
        submittedAt,
        findings: decided ?? findings,
        body,
        ...(decision ? { answer, decision } : {})
      })
    ),
    null,
    2
  ).replaceAll('`', String.raw`\u0060`)

/**
 * Writes the findings already left for you as JSON for a prompt, escaped as
 * describeThreads does.
 * @param {import('./left-for-you.js').LeftFinding[]} left - The findings, dismissed ones included
 * @returns {string} Them as JSON
 */
export const describeLeft = (left) =>
  JSON.stringify(
    left.map(({ file, line, comment }) => ({ file, line, comment })),
    null,
    2
  ).replaceAll('`', String.raw`\u0060`)

/**
 * @typedef {object} RecheckResult
 * @property {string} summary - Where the PR stands now
 * @property {import('./threads.js').ThreadDecision[]} threads - A decision for each open thread
 * @property {import('./types.js').Finding[]} findings - New problems in the commits since the last check
 * @property {string} [model] - The exact model that checked, such as claude-opus-5-5
 */

/**
 * Follows up on the agent's open threads on a checked-out PR: whether each is
 * now fixed, and any new problems in the commits since it last checked.
 * @param {{ target: import('./types.js').ReviewTarget, sinceSha: string, checkedSha: string, threads: import('./threads.js').AgentThread[], leftForYou: import('./left-for-you.js').LeftFinding[], categories: string[] }} recheck - The checked-out PR, the commit first reviewed, the commit last checked, the open threads, the findings already left for you, and the categories already in use
 * @returns {Promise<RecheckResult>} The decisions and new findings
 */
export async function recheckPullRequest({
  target,
  sinceSha,
  checkedSha,
  threads,
  leftForYou,
  categories
}) {
  const prompt = await loadPrompt({
    name: 'recheck',
    values: {
      url: target.pr.url,
      repo: target.pr.repo,
      path: target.path,
      sha: target.headSha,
      sinceSha,
      checkedSha,
      threads: describeThreads(threads),
      leftForYou: describeLeft(leftForYou),
      inDoubt: await inDoubt(),
      requirements: await requirementsPrompt({ urls: [target.pr.url] }),
      classification: await classification(categories)
    }
  })
  return runReviewer({
    prompt,
    schema: RECHECK_SCHEMA,
    paths: [target.path]
  })
}

/**
 * Reads the structured result out of claude --output-format json.
 * @param {string} stdout - claude's stdout
 * @returns {import('./types.js').ReviewResult} The review
 */
export function parseClaudeOutput(stdout) {
  const output = JSON.parse(stdout)
  if (output.is_error || !output.structured_output) {
    throw new Error(
      `Review run failed (${output.subtype ?? 'no structured output'}): ${String(output.result ?? '').slice(0, 500)}`
    )
  }
  return output.structured_output
}
