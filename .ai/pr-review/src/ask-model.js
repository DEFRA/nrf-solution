import {
  STREAMED_OUTPUT,
  describeTool,
  progressReader
} from './analysis-progress.js'
import { resultOf, runClaudeCode } from './claude.js'
import { config } from './config.js'
import { ALWAYS_DISALLOWED } from './review.js'

/**
 * Why a run of the model failed, short enough for the page. Its streamed
 * output is events holding whole files, too much to show, so this says
 * what stderr says, or the result event's message, or the error's own.
 * @param {Error & { reason?: string, stderr?: string, stdout?: string }} failure - The error `run` failed with
 * @returns {Error} An error saying why, with the run's error as its cause
 */
export function modelFailure(failure) {
  if (!failure.reason) return new Error(failure.message, { cause: failure })
  let said = failure.stderr?.trim()
  if (!said) {
    try {
      const { subtype, result } = resultOf(failure.stdout)
      said = [subtype, result].filter(Boolean).join(': ')
    } catch {
      // No result event: the reason alone will have to do.
    }
  }
  return new Error(
    `The model ${failure.reason}${said ? `: ${said.slice(-300)}` : '.'}`,
    { cause: failure }
  )
}

/**
 * Headless Claude Code's arguments: streamed, answering in a schema's shape
 * if given, using only the tools given, less those no run may use (such as
 * git's --output, which writes a file), without asking.
 * @param {{ schema?: Record<string, unknown>, tools: string[], effort?: string }} run - The answer's schema (none for a plain answer), the tools it may use, and how hard to think
 * @returns {string[]} The arguments
 */
const modelArgs = ({ schema, tools, effort }) => [
  '--print',
  ...STREAMED_OUTPUT,
  ...(schema ? ['--json-schema', JSON.stringify(schema)] : []),
  '--no-session-persistence',
  '--model',
  config.reviewModel,
  ...(effort ? ['--effort', effort] : []),
  '--permission-mode',
  'dontAsk',
  '--disallowedTools',
  ...ALWAYS_DISALLOWED,
  '--allowedTools',
  ...tools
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
 * Runs the model unattended on a prompt, saying each step it takes, and
 * returns its answer: in the shape a JSON schema gives, or as text without
 * one.
 * @param {{ prompt: string, cwd: string, schema?: Record<string, unknown>, tools: string[], onStep: import('./analysis-progress.js').OnStep, effort?: string, logger?: Pick<import('./types.js').Logger, 'warn'>, run?: typeof import('./run.js').run }} ask - The prompt, the folder to run in, the answer's schema (none for a text answer), the tools it may use (as --allowedTools takes them), what to call with each step it takes, how hard to think (as --effort takes it; Claude Code's default if not given), where to say which tool calls were refused, and how to run commands
 * @returns {Promise<any>} Its answer
 */
export async function askModel({
  prompt,
  cwd,
  schema,
  tools,
  onStep,
  effort,
  logger = console,
  run
}) {
  const stdout = await runClaudeCode({
    args: modelArgs({ schema, tools, effort }),
    cwd,
    input: prompt,
    timeoutMs: config.reviewTimeoutMs,
    onStdout: progressReader({ cwd, onStep }),
    run
  }).catch((failure) => {
    throw modelFailure(failure)
  })
  const output = resultOf(stdout)
  warnOfRefusals({ refused: output.permission_denials, logger })
  warnOfFailedTools({
    stdout,
    refused: output.permission_denials,
    cwd,
    logger
  })
  const said = String(output.result ?? '').slice(0, 500)
  if (output.is_error) {
    throw new Error(`The model failed (${output.subtype}): ${said}`)
  }
  if (!schema) return String(output.result ?? '')
  if (!output.structured_output) {
    throw new Error(`The model gave no answer in the shape asked for: ${said}`)
  }
  return output.structured_output
}
