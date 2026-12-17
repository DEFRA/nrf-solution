import { progressReader } from './analysis-progress.js'
import { resultOf, runClaudeCode } from './claude.js'
import { config } from './config.js'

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
 * Runs the model unattended on a prompt, saying each step it takes, and
 * returns its answer in the shape a JSON schema gives.
 * @param {{ prompt: string, cwd: string, schema: Record<string, unknown>, tools: string[], onStep: (step: string) => void, run?: typeof import('./run.js').run }} ask - The prompt, the folder to run in, the answer's schema, the tools it may use (as --allowedTools takes them), what to call with each step it takes, and how to run commands
 * @returns {Promise<any>} Its answer
 */
export async function askModel({ prompt, cwd, schema, tools, onStep, run }) {
  const stdout = await runClaudeCode({
    args: [
      '--print',
      // Streams each step as the model takes it, for the page to show.
      '--output-format',
      'stream-json',
      '--verbose',
      // Also when it starts thinking or writing, between tool calls.
      '--include-partial-messages',
      '--json-schema',
      JSON.stringify(schema),
      '--no-session-persistence',
      '--model',
      config.reviewModel,
      '--permission-mode',
      'dontAsk',
      '--allowedTools',
      ...tools
    ],
    cwd,
    input: prompt,
    timeoutMs: config.reviewTimeoutMs,
    onStdout: progressReader({ cwd, onStep }),
    run
  }).catch((failure) => {
    throw modelFailure(failure)
  })
  const output = resultOf(stdout)
  const said = String(output.result ?? '').slice(0, 500)
  if (output.is_error) {
    throw new Error(`The model failed (${output.subtype}): ${said}`)
  }
  if (!output.structured_output) {
    throw new Error(`The model gave no answer in the shape asked for: ${said}`)
  }
  return output.structured_output
}
