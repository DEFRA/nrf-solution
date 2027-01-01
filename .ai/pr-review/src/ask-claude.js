import {
  STREAMED_OUTPUT,
  describeTool,
  progressReader,
  stepsOf
} from './analysis-progress.js'
import { isOnClaudePlan, modelOf, resultOf, runClaudeCode } from './claude.js'
import { config } from './config.js'
import { runFailure } from './run-failure.js'

/**
 * Tools no Claude Code run may use: the web, notebooks and agents, and editing git's own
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

/** How much of what the model said an error quotes, in characters. */
const MAX_SAID_CHARS = 500

/**
 * Claude Code's own account of why a run failed: its result event's message.
 * @param {string | undefined} stdout - The run's stdout
 * @returns {string | undefined} It, if there is one
 */
function saidInResult(stdout) {
  try {
    const { subtype, result } = resultOf(stdout)
    return [subtype, result].filter(Boolean).join(': ')
  } catch {
    return undefined
  }
}

/**
 * The arguments saying what a run may use: only the tools given, less those
 * no run may use (such as git's --output, which writes a file), without
 * asking; or none at all.
 * @param {import('./types.js').ClaudeTools} [tools] - The tools, if it may use any
 * @returns {string[]} The arguments
 */
const toolArgs = (tools) =>
  tools
    ? [
        '--permission-mode',
        'dontAsk',
        ...(tools.dirs ?? []).flatMap((dir) => ['--add-dir', dir]),
        '--disallowedTools',
        ...(tools.disallowed ?? ALWAYS_DISALLOWED),
        '--allowedTools',
        ...tools.allowed
      ]
    : ['--tools', '']

/**
 * Headless Claude Code's arguments. Those for tools come last, as they end
 * with a list; the prompt goes on stdin, as the list would swallow it.
 * @param {import('./types.js').ModelRequest} request - What's asked
 * @returns {string[]} The arguments
 */
const claudeArgs = ({ task, schema, effort, onStep, tools }) => [
  '--print',
  ...(onStep ? STREAMED_OUTPUT : ['--output-format', 'json']),
  ...(schema ? ['--json-schema', JSON.stringify(schema)] : []),
  '--no-session-persistence',
  '--model',
  config.models.claude[task],
  ...(effort ? ['--effort', effort] : []),
  ...toolArgs(tools)
]

/**
 * Says which tool calls the model was refused, to see what to allow.
 * @param {{ refused?: Array<{ tool_use_id?: string, tool_name?: string, tool_input?: Record<string, unknown> }>, logger: Pick<import('./types.js').Logger, 'warn'> }} run - The tool calls refused, from the result event, and where to say so
 */
function warnOfRefusals({ refused = [], logger }) {
  for (const { tool_name: tool, tool_input: input = {} } of refused) {
    const detail =
      input.command ??
      input.file_path ??
      [input.pattern, input.path].filter(Boolean).join(' in ')
    logger.warn(
      `The model wasn't allowed to use ${tool}${detail ? `: ${detail}` : ''}`
    )
  }
}

/**
 * @param {unknown} content - A tool result's content: text, or text blocks
 * @returns {string} Its first line, cut short
 */
const firstLineOf = (content) => {
  const text = Array.isArray(content)
    ? content.map((block) => block?.text ?? '').join('\n')
    : String(content ?? '')
  return text.trim().split('\n')[0].slice(0, 200)
}

/**
 * Says which tool calls ran but failed, such as a git command given a commit
 * that doesn't exist, to see what got in the model's way. Refused calls are
 * said already.
 * @param {{ stdout: string, refused?: Array<{ tool_use_id?: string }>, cwd: string, logger: Pick<import('./types.js').Logger, 'warn'> }} run - What the run streamed, the calls refused, the folder it ran in, and where to say so
 */
function warnOfFailedTools({ stdout, refused = [], cwd, logger }) {
  const skipped = new Set(refused.map(({ tool_use_id: id }) => id))
  const called = new Map()
  for (const line of stdout.split('\n')) {
    let event
    try {
      event = JSON.parse(line)
    } catch {
      continue
    }
    for (const block of event?.message?.content ?? []) {
      if (block?.type === 'tool_use') called.set(block.id, block)
      const failed =
        block?.type === 'tool_result' &&
        block.is_error &&
        !skipped.has(block.tool_use_id)
      if (!failed) continue
      const tool = called.get(block.tool_use_id)
      const what = tool ? describeTool({ tool, cwd }) : 'A tool call'
      logger.warn(`${what} failed: ${firstLineOf(block.content)}`)
    }
  }
}

/**
 * Reads a run's answer out of its output.
 * @param {{ output: any, schema?: Record<string, unknown> }} finished - The run's result, and the answer's schema, if it was given one
 * @returns {any} The answer, in the schema's shape, or as text without one
 */
function answerIn({ output, schema }) {
  const said = String(output.result ?? '')
  if (output.is_error) {
    throw new Error(
      `The model failed (${output.subtype}): ${said.slice(0, MAX_SAID_CHARS)}`
    )
  }
  if (!schema) return said
  if (!output.structured_output) {
    throw new Error(
      `The model gave no answer in the shape asked for: ${said.slice(0, MAX_SAID_CHARS)}`
    )
  }
  return output.structured_output
}

/**
 * Asks headless Claude Code, on your login.
 * @param {import('./types.js').ModelRequest} request - What to ask, and how
 * @returns {Promise<import('./types.js').ModelAnswer>} Its answer
 */
export async function askClaude(request) {
  const { prompt, cwd, schema, timeoutMs, onStep, logger, run, usageFile } =
    request
  const stepsCwd = request.stepsCwd ?? cwd
  if (!(await isOnClaudePlan(run))) {
    throw new Error(
      "Claude Code isn't signed in to your Claude plan. In a terminal, run: claude auth login"
    )
  }
  const stdout = await runClaudeCode({
    args: claudeArgs(request),
    cwd,
    input: prompt,
    timeoutMs,
    onStdout: onStep && progressReader({ cwd: stepsCwd, onStep, stepsOf }),
    usageFile,
    run
  }).catch((failure) => {
    throw runFailure({ failure, said: saidInResult(failure.stdout) })
  })
  const output = resultOf(stdout)
  if (logger) {
    const refused = output.permission_denials
    warnOfRefusals({ refused, logger })
    warnOfFailedTools({ stdout, refused, cwd: stepsCwd, logger })
  }
  return { answer: answerIn({ output, schema }), model: modelOf(output) }
}
