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
 * @property {AbortSignal} [signal] - What stops it early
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

/** gh calls running at once, at most: GitHub's abuse limits trip on bursts. */
const GITHUB_CALLS_AT_ONCE = 3

/** How long gh calls pause after GitHub says a rate limit is exceeded, doubling each time it says so again, up to MAX_PAUSE_MS. */
const FIRST_PAUSE_MS = 60 * 1000
const MAX_PAUSE_MS = 10 * 60 * 1000

/** How long a gh call may run unless it says otherwise, so a stalled one doesn't hold a place for long. */
const GITHUB_CALL_TIMEOUT_MS = 2 * 60 * 1000

/** What gh prints when GitHub refuses a call for a rate limit, hourly or abuse. */
export const RATE_LIMITED = /rate limit/i

/** The longest a pause until GitHub's hourly reset can be, in case its reset time is wrong. */
const MAX_RESET_WAIT_MS = 60 * 60 * 1000

/**
 * When GitHub's hourly GraphQL allowance resets, if it's used up: read from
 * the headers of one small query, which GitHub sends even when it refuses
 * it. GitHub's rate_limit endpoint doesn't always match what it enforces.
 * @returns {Promise<number | undefined>} When it resets (ms since 1970), or undefined if it isn't used up or can't be read
 */
async function readGraphqlReset() {
  const output = await runProcess({
    command: 'gh',
    args: ['api', 'graphql', '-i', '-f', 'query={ viewer { login } }'],
    timeoutMs: 30 * 1000
  }).catch((error) => error.stdout ?? '')
  const header = (name) =>
    new RegExp(`^${name}: *(\\d+)`, 'im').exec(output)?.[1]
  return header('X-Ratelimit-Remaining') === '0' && header('X-Ratelimit-Reset')
    ? Number(header('X-Ratelimit-Reset')) * 1000
    : undefined
}

/**
 * Keeps the bridge's gh calls within GitHub's limits: at most
 * GITHUB_CALLS_AT_ONCE at a time, the rest waiting their turn, so a burst
 * such as the startup scan never trips GitHub's abuse limits. Once GitHub
 * refuses a call for a rate limit, every call fails straight away, without
 * asking GitHub, until a pause has passed, as calls made while GitHub is
 * limiting extend its block: until the hourly allowance resets if it's used
 * up, otherwise a minute, doubling each time GitHub refuses again.
 * @param {{ now?: () => number, atOnce?: number, readReset?: () => Promise<number | undefined> }} [options] - The clock, how many calls may run at once, and how to read when the hourly allowance resets if it's used up
 * @returns {{ through: <T>(call: () => Promise<T>) => Promise<T>, pausedUntil: () => number | undefined }} How to make a call through the gate, and until when calls are paused, if they are
 */
export function createGitHubGate({
  now = Date.now,
  atOnce = GITHUB_CALLS_AT_ONCE,
  readReset = readGraphqlReset
} = {}) {
  const waiting = []
  let running = 0
  let pause = 0
  let until = 0

  const next = () => {
    if (running < atOnce && waiting.length) {
      running += 1
      waiting.shift()()
    }
  }

  const refused = async () => {
    // Calls refused together count once: one longer pause, one look at the
    // reset.
    if (until > now()) return
    pause = Math.min(MAX_PAUSE_MS, pause ? pause * 2 : FIRST_PAUSE_MS)
    until = now() + pause
    const resetAt = await readReset()
    if (resetAt) {
      until = Math.max(until, Math.min(resetAt, now() + MAX_RESET_WAIT_MS))
    }
  }

  const through = async (call) => {
    await new Promise((resolve) => {
      waiting.push(resolve)
      next()
    })
    try {
      if (until > now()) {
        throw Object.assign(
          new Error(
            `GitHub rate limit: gh calls are paused for ${Math.ceil((until - now()) / 1000)} s, as GitHub said a limit was exceeded`
          ),
          { stdout: '', stderr: '', reason: 'rate limited' }
        )
      }
      const result = await call()
      // Only a call made after the pause shows GitHub has lifted its block:
      // one already under way when it began may still get through.
      if (now() >= until) pause = 0
      return result
    } catch (error) {
      if (error.reason !== 'rate limited' && RATE_LIMITED.test(error.message)) {
        await refused()
      }
      throw error
    } finally {
      running -= 1
      next()
    }
  }

  return { through, pausedUntil: () => (until > now() ? until : undefined) }
}

const gitHubGate = createGitHubGate()

/**
 * Runs a command without a shell and resolves with its stdout. Rejects with
 * the output's tail in the message if it exits non-zero or times out, the
 * whole of stdout and stderr on the error's stdout and stderr properties,
 * and why it failed on its reason property. gh calls go through the GitHub
 * gate (see createGitHubGate).
 * @param {RunOptions} command - What to run, and how
 * @returns {Promise<string>} stdout
 */
export const run = (command) =>
  command.command === 'gh'
    ? gitHubGate.through(() =>
        runProcess({ timeoutMs: GITHUB_CALL_TIMEOUT_MS, ...command })
      )
    : runProcess(command)

/**
 * Runs a command without a shell (see run).
 * @param {RunOptions} command - What to run, and how
 * @returns {Promise<string>} stdout
 */
function runProcess({
  command,
  args,
  cwd,
  input,
  timeoutMs = 10 * 60 * 1000,
  env = process.env,
  onStdout,
  signal: stopSignal
}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd,
      env,
      signal: stopSignal,
      stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe']
    })
    const output = collectOutput({ child, onStdout })
    const timeout = killAfter({ child, timeoutMs })
    child.on('error', (error) => {
      timeout.clear()
      // One stopped early has still to end, and may hold a port or be
      // changing files until it does.
      const isRunning =
        child.pid && child.exitCode === null && child.signalCode === null
      if (isRunning) child.once('exit', () => reject(error))
      else reject(error)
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
 * tokens, so coding agents' runs and git hooks never have them, and without the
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
