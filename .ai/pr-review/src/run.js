import { spawn } from 'node:child_process'

/**
 * @typedef {object} RunOptions
 * @property {string} command - Executable, e.g. git
 * @property {string[]} args - Arguments, passed as-is
 * @property {string} [cwd] - Working directory
 * @property {string} [input] - stdin
 * @property {number} [timeoutMs] - How long it may run
 * @property {NodeJS.ProcessEnv} [env] - Environment
 * @property {(chunk: string) => void} [onStdout] - What to call with stdout as it arrives
 */

/**
 * Collects a child process's output as it arrives.
 * @param {{ child: import('node:child_process').ChildProcess, onStdout?: (chunk: string) => void }} process - The child, and what to call with stdout as it arrives
 * @returns {{ stdout: string, stderr: string }} The output so far, kept up to date
 */
function collectOutput({ child, onStdout }) {
  const output = { stdout: '', stderr: '' }
  child.stdout.setEncoding('utf8')
  child.stderr.setEncoding('utf8')
  child.stdout.on('data', (chunk) => {
    output.stdout += chunk
    onStdout?.(chunk)
  })
  child.stderr.on('data', (chunk) => {
    output.stderr += chunk
  })
  return output
}

/**
 * Stops a child process that runs too long.
 * @param {{ child: import('node:child_process').ChildProcess, timeoutMs: number }} limit - The child, and how long it may run
 * @returns {{ clear: () => void, fired: () => boolean }} How to cancel the limit, and whether it stopped the child
 */
function killAfter({ child, timeoutMs }) {
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    child.kill('SIGTERM')
  }, timeoutMs)
  return { clear: () => clearTimeout(timer), fired: () => timedOut }
}

/**
 * @param {{ command: string, args: string[], code: number | null, signal: NodeJS.Signals | null, timedOut: boolean, timeoutMs: number, output: { stdout: string, stderr: string } }} exit - What ran, how it ended, and its output
 * @returns {Error & { stdout: string, stderr: string, reason: string }} Why it failed, with the output's tail in the message
 */
function failureOf({
  command,
  args,
  code,
  signal,
  timedOut,
  timeoutMs,
  output
}) {
  const reason = timedOut
    ? `timed out after ${Math.round(timeoutMs / 60_000)} min`
    : (signal && `was stopped by ${signal}`) || `exited ${code}`
  const tail = (output.stderr.trim() || output.stdout.trim()).slice(-2000)
  return Object.assign(new Error(`${command} ${args[0]} ${reason}: ${tail}`), {
    stdout: output.stdout,
    stderr: output.stderr,
    reason
  })
}

/**
 * Runs a command without a shell and resolves with its stdout. Rejects with
 * the output's tail in the message if it exits non-zero or times out, the
 * whole of stdout and stderr on the error's stdout and stderr properties,
 * and why it failed on its reason property.
 * @param {RunOptions} command - What to run, and how
 * @returns {Promise<string>} stdout
 */
export function run({
  command,
  args,
  cwd,
  input,
  timeoutMs = 10 * 60 * 1000,
  env = process.env,
  onStdout
}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd,
      env,
      stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe']
    })
    const output = collectOutput({ child, onStdout })
    const timeout = killAfter({ child, timeoutMs })
    child.on('error', (error) => {
      timeout.clear()
      reject(error)
    })
    child.on('close', (code, signal) => {
      timeout.clear()
      if (code === 0) {
        resolve(output.stdout)
        return
      }
      const timedOut = timeout.fired()
      reject(
        failureOf({ command, args, code, signal, timedOut, timeoutMs, output })
      )
    })
    if (child.stdin) {
      // If the child exits before reading all its input, writing to it fails
      // with EPIPE. The close handler reports the real failure.
      child.stdin.on('error', () => {})
      child.stdin.end(input)
    }
  })
}

/**
 * What `npm start` adds to the bridge's environment for its own script. A
 * child that inherits these runs with the bridge's npm settings: with
 * npm_config_prefix set, `nvm use` in a repo's git hook refuses to run, so
 * the commit fails.
 */
const NPM_SCRIPT_ENV = /^(?:npm_|INIT_CWD$)/

/**
 * Copies an environment for the commands the bridge runs: without the Slack
 * tokens, so Claude runs and git hooks never have them, and without the
 * npm script variables (see NPM_SCRIPT_ENV).
 * @param {NodeJS.ProcessEnv} env - Environment to copy
 * @returns {NodeJS.ProcessEnv} The environment without SLACK_* or npm script variables
 */
export const childEnv = (env) =>
  Object.fromEntries(
    Object.entries(env).filter(
      ([name]) => !name.startsWith('SLACK_') && !NPM_SCRIPT_ENV.test(name)
    )
  )
